import { denyWithdrawalKey, lockWithdrawalKey } from './settlement-withdrawal';
import { carryOrdinaryReturnInTx } from './settlement-reviewed-points';
import { ActivityTimeSettlementService } from './activity-time-settlement.service';
import {
  reviseContributionInTx,
  type ContributionChange,
  type ContributionRevisionAudit,
} from './settlement-review-revision';
import { Injectable, Optional } from '@nestjs/common';
import {
  ActivityContributionSettlementService,
  frozenContributionRegime,
} from './activity-contribution-settlement.service';
import { ActivityWorkflowGate } from '../../common/activity-workflow/activity-workflow.gate';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { lockAttendanceReviewerIdentityInTx } from './attendance-review-eligibility';
import { SettlementNotificationProducer } from './settlement-notification-producer';
import { freezeResponsibility } from './activity-recipient-freeze';
import { ParticipationTimeLedgerAccessService } from './participation-time-ledger-access.service';
import { ParticipationTimeLedgerService } from './participation-time-ledger.service';
import { SettlementReviewAuditRecorder } from './settlement-review-audit-recorder';
import { readSettlementFirstReviewerUserId } from './settlement-review-query.service';
import {
  compareSettlementReviewSnapshot,
  type SettlementReviewExpectation,
  type SettlementReviewMismatch,
} from './settlement-review-comparison';
import {
  evaluateSettlementReviewSeparation,
  type SettlementReviewSeparationViolation,
  type SettlementReviewStage,
} from './settlement-review-separation';

// ===== 活动改造 v1.1 第 2 批第四刀:一审 / 终审(合同 §5.11 + §3.19)=====
//
// 🔴 **这一刀决定"谁有资格说这份结算算数"。** 隔离漏一条,自提自审就成立;
//    并发漏一条,同一版本会有两个互相矛盾的生效决定。故本文件每一处判据都走
//    **拒绝**,没有一处走"警告后放行"。宁可多拒,不可少拒。
//
// ## 锁序(§10.1;与前三刀逐字同序,不得倒置)
//
// ① `Activity` `FOR UPDATE` → ② `AttendanceSettlementRun` `FOR UPDATE`
// → ③ `AttendanceSettlementVersion` `FOR UPDATE`。
//
// 第三把是本刀新加的,因为本刀的并发单位是**版本**:§5.11 明写「与 approve 并发
// 通过 SettlementVersion／Batch row lock 只能一个成功」。
//
// ❌ **不取 member advisory lock**:本刀仍不写任何队员维度的事实(账本分录、日上限
//    归第五刀 commit),取了只会凭空多一条死锁边(沿 concurrency-review-m1-m6 的判断)。
//
// ## 🔴 终审 approve **不把 run 标 `posted`**(本刀红线)
//
// §5.11 逐字:「approve 只创建／恢复 LedgerPostingBatch 准备,**不立即把 run 标
// posted**」。run 走到 `posted` 是**第五刀 `commitBatch` 成功之后**的事(§5.13 ⑦)。
// 本刀把 run 推到 `posting`(§3.19 九值闭集里"正在入账"的那一格),批次留在
// `preparing` —— 账还没记,不能宣布记完了。
//
// ⇒ 判据在 `activity-settlement-review.e2e-spec.ts`:终审通过后断言
//    `run.statusCode === 'posting'`、`batch.statusCode === 'preparing'`、
//    `batch.committedAt === null`、且 `ParticipationLedgerEntry` 零行。
//
// ## 判据的分层(为什么校验顺序是这个)
//
//   ④ 幂等(operationKey)—— 必须**排在所有状态闸之前**。重放请求打过来时,run 早已
//      被第一次审核推走了;先判状态会把一次合法重放判成非法(第三刀同一处置)。
//   ⑤ 一版本一阶段一个生效决定 —— 排在 run 状态闸**之前**。ReviewAction 行是**事实**,
//      run.statusCode 只是**投影**(§3.19 原话「是页面投影和流程根」)。并发败者因此
//      恒收 20072(而不是"运气好收 20072、运气差收 20065"),错误面才是确定的。
//   ⑥⑦ run / version 状态闸。
//   ⑧ **三方分离(锁后复判)** —— 见 `settlement-review-separation.ts` 文件头。
//   ⑨ 四项比对 —— 见 `settlement-review-comparison.ts` 文件头。
//
// ## 责任边界
//
// HTTP 端点已由第 ⑧b 刀接线；第 ⑩ 刀又在入口层以 ActionConstraint 先判一次三方
// 分离。这里仍只负责事务内、行锁之后的 authoritative 复判，入口快照绝不能替代它。
// ❌ 零 schema 变更;❌ 零 Punch 写路径;一审调整时校验原摘要并为新版本重新计算摘要。
// ❌ 不 update / 不软删 `SettlementReviewAction`(append-only,表上本就没有 updatedAt)。

type PrismaTx = Prisma.TransactionClient;
type ReauthorizeReview = (tx: PrismaTx, ordinary: boolean) => Promise<CurrentUserPayload>;

export type SettlementReviewActionCode = 'approve' | 'return';

export interface SettlementReviewInput {
  activityId: string;
  /** §5.11「只允许 approve 或 return」——**第三种动作不存在**。 */
  actionCode: SettlementReviewActionCode;
  /** §3.19 `SettlementReviewAction.operationKey`(DB 上单列 unique)。 */
  operationKey: string;
  /** 与 `operationKey` 成对,决定"是重放还是撞键"。 */
  requestHash: string;
  /** 审核备注(可选);退回时缺省取 `returnReason`,免得 append-only 的动作行说不清原因。 */
  note?: string | null;
  /** §5.11「return 写原因」。approve 时忽略;return 时必填(空白也算没填)。 */
  returnReason?: string | null;
  /** 审核人看到的那一版。四项比对的 `expected` 侧,见 comparison 文件头。 */
  expectation: SettlementReviewExpectation;
  /**
   * §6.11 路径中的 `settlementVersionId` 作为 HTTP 版本锚点传入。缺省时保持既有内部调用
   * 的审核语义;比较必须在 Activity → Run → Version 三把既有锁之后。
   */
  expectedSettlementVersionId?: string;
  contributionChanges?: ContributionChange[];
}

export interface SettlementReviewResult {
  activityId: string;
  settlementRunId: string;
  settlementVersionId: string;
  settlementVersion: number;
  stageCode: SettlementReviewStage;
  actionCode: SettlementReviewActionCode;
  reviewActionId: string;
  runStatusBefore: string;
  runStatusAfter: string;
  versionStatusAfter: string;
  /** 终审通过时创建/恢复的账本批次;其余情形恒 null。 */
  ledgerPostingBatchId: string | null;
  /** 🔴 恒不为 `committed` —— 本刀只做准备,入账是第五刀。 */
  ledgerPostingBatchStatus: string | null;
  /** true = 同 key 同 payload 的重放,没有产生第二条决定。 */
  replayed: boolean;
}

interface LockedActivity {
  title: string;
  workflowRevision: number;
}

interface LockedRun {
  id: string;
  statusCode: string;
  currentSubmittedVersion: number | null;
}

interface LockedVersion {
  ordinaryKeyScope?: boolean;
  id: string;
  version: number;
  statusCode: string;
  createdByUserId: string | null;
  evidenceSealId: string;
  evidenceRevision: number;
  populationRevision: number;
  workflowRevision: number;
  contentHash: string;
  personCount: number;
  contributionRegimeCode?: string;
  priorVersionId?: string | null;
}

/** 三条分离判据 → 具名码。**一一对应,没有一条落到兜底码上**(那等于没具名)。 */
const SEPARATION_TO_BIZ_CODE: Record<
  SettlementReviewSeparationViolation,
  (typeof BizCode)[keyof typeof BizCode]
> = {
  self_first_review: BizCode.SETTLEMENT_SELF_FIRST_REVIEW_FORBIDDEN,
  self_final_review: BizCode.SETTLEMENT_SELF_FINAL_REVIEW_FORBIDDEN,
  same_reviewer: BizCode.SETTLEMENT_SAME_REVIEWER_FORBIDDEN,
};

/** 四项比对 → 具名码。同上,一一对应。 */
const MISMATCH_TO_BIZ_CODE: Record<
  SettlementReviewMismatch,
  (typeof BizCode)[keyof typeof BizCode]
> = {
  evidence_seal: BizCode.SETTLEMENT_REVIEW_EVIDENCE_SEAL_STALE,
  evidence_population_revision: BizCode.SETTLEMENT_REVIEW_EVIDENCE_REVISION_CHANGED,
  workflow_revision: BizCode.SETTLEMENT_REVIEW_WORKFLOW_REVISION_CHANGED,
  content_hash: BizCode.SETTLEMENT_REVIEW_CONTENT_HASH_CHANGED,
};

/** 各阶段唯一合法的 run 前置状态(§4.7 的链)。 */
const REQUIRED_RUN_STATUS: Record<SettlementReviewStage, string> = {
  first: 'pending_first_review',
  final: 'pending_final_review',
};

/**
 * 审核事务的显式预算。
 *
 * E4 加入后，审核事务包含随来源／评价规模增长的完整校验；原15s依据的
 * 「没有与人数相关步骤」前提已失效。首审、终审及其重放统一使用60s工程预算，
 * 包含事务内等锁、完整守卫、决定／通知／审计与提交，不是HTTP响应时间或SLA。
 * 不改锁序、原子性、校验或账本提交的独立7s／取锁4s限制；超限仍整笔回滚。
 */
export const SETTLEMENT_REVIEW_TX_TIMEOUT_MS = 60_000;

@Injectable()
export class SettlementReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: SettlementReviewAuditRecorder,
    private readonly notifications: SettlementNotificationProducer,
    // 活动 v1.1 cutover gate —— 新结算真相链的判闸依据(合同 §16.2 单轨)。
    private readonly activityWorkflowGate: ActivityWorkflowGate,
    private readonly timeLedger: ParticipationTimeLedgerService,
    private readonly timeLedgerAccess: ParticipationTimeLedgerAccessService,
    @Optional() private readonly contributions?: ActivityContributionSettlementService,
    @Optional() private readonly times?: ActivityTimeSettlementService,
  ) {}

  /** §5.11 一审。approve ⇒ 推进 `pending_final_review`;return ⇒ 版本转 `returned`。 */
  async firstReview(
    input: SettlementReviewInput,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    reauthorizeInTx?: ReauthorizeReview,
  ): Promise<SettlementReviewResult> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    return await this.review('first', input, currentUser, auditMeta, reauthorizeInTx);
  }

  /**
   * §5.11 终审。
   *
   * 🔴 approve **只创建／恢复 `LedgerPostingBatch` 准备**,run 推到 `posting`,
   *    **不标 `posted`** —— 那是第五刀 `commitBatch` 之后的事。
   */
  async finalReview(
    input: SettlementReviewInput,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    reauthorizeInTx?: ReauthorizeReview,
  ): Promise<SettlementReviewResult> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    return await this.review('final', input, currentUser, auditMeta, reauthorizeInTx);
  }

  // ===== ① Activity FOR UPDATE(锁序第一层)=====
  private async lockActivity(tx: PrismaTx, activityId: string): Promise<LockedActivity> {
    const rows = await tx.$queryRaw<Array<LockedActivity>>`
      SELECT title, "workflowRevision"
      FROM "Activity"
      WHERE id = ${activityId} AND "deletedAt" IS NULL
      FOR UPDATE
    `;
    const row = rows[0];
    if (row === undefined) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    return row;
  }

  // ===== ② AttendanceSettlementRun FOR UPDATE(锁序第二层)=====
  //
  // ⚠️ **只加锁、不判状态**:状态闸必须排在幂等判定之后(见 `review` 里的注释)。
  private async lockRun(tx: PrismaTx, activityId: string): Promise<LockedRun> {
    const rows = await tx.$queryRaw<Array<LockedRun>>`
      SELECT id, "statusCode", "currentSubmittedVersion"
      FROM "AttendanceSettlementRun"
      WHERE "activityId" = ${activityId}
      FOR UPDATE
    `;
    const run = rows[0];
    // 连 run 行都没有 ⇒ 从来没生成过草稿,没有任何可审核的东西。
    if (run === undefined) throw new BizException(BizCode.SETTLEMENT_REVIEW_RUN_STATUS_INVALID);
    return run;
  }

  // ===== ③ AttendanceSettlementVersion FOR UPDATE(锁序第三层;本刀的并发单位)=====
  //
  // §5.11「与 approve 并发通过 SettlementVersion／Batch row lock 只能一个成功」——
  // 就是这一把。它把同一版本上的一切审核动作串行化,⑤ 的"锁后再查一次已有决定"
  // 才是可靠的(否则两条并发都会读到"还没有决定")。
  private async lockSubmittedVersion(tx: PrismaTx, run: LockedRun): Promise<LockedVersion> {
    // run 指针没有指向任何提交版本 ⇒ 没有审核对象。
    if (run.currentSubmittedVersion === null) {
      throw new BizException(BizCode.SETTLEMENT_REVIEW_VERSION_MISSING);
    }
    const rows = await tx.$queryRaw<Array<LockedVersion>>`
      SELECT
        "contributionRegimeCode" = 'legacy' AND NOT EXISTS (
          SELECT 1 FROM "ActivitySettlementTimeRevision" t
          LEFT JOIN "ActivitySettlementTimeRevision" src ON src.id = t."sourceDraftTimeRevisionId"
          WHERE t."settlementVersionId" = "AttendanceSettlementVersion".id
            AND t."kindCode" = 'submitted'
            AND src."settlementVersionId" IS DISTINCT FROM t."settlementVersionId"
        ) AS "ordinaryKeyScope",
        id, version, "statusCode", "createdByUserId",
        "evidenceSealId", "evidenceRevision", "populationRevision", "workflowRevision",
        "contentHash", "personCount", "contributionRegimeCode", "priorVersionId"
      FROM "AttendanceSettlementVersion"
      WHERE "settlementRunId" = ${run.id} AND version = ${run.currentSubmittedVersion}
      FOR UPDATE
    `;
    const version = rows[0];
    if (version === undefined) {
      throw new BizException(BizCode.SETTLEMENT_REVIEW_VERSION_MISSING);
    }
    return version;
  }

  // ===== ④ 幂等:`operationKey + requestHash` =====
  //
  // `SettlementReviewAction.operationKey` 在 DB 上**是单列 unique**(§3.19 点名),
  // 所以这里"先查后写"有唯一约束兜底;P2002 在 `createReviewAction` 里也翻成同一个码。
  //
  // ⚠️ 查询**不按版本/阶段收窄**:同一个 operationKey 被用在**另一个版本或另一阶段**
  //    上,同样算撞键(与第三刀同一立场 —— 复合收窄恰好放行"同 key 不同 payload")。
  private async resolveIdempotency(
    tx: PrismaTx,
    input: {
      settlementVersionId: string;
      stageCode: SettlementReviewStage;
      actionCode: SettlementReviewActionCode;
      operationKey: string;
      requestHash: string;
    },
  ): Promise<{ id: string; actedAt: Date } | null> {
    const existing = await tx.settlementReviewAction.findUnique({
      where: { operationKey: input.operationKey },
      select: {
        id: true,
        actedAt: true,
        settlementVersionId: true,
        stageCode: true,
        actionCode: true,
        requestHash: true,
      },
    });
    if (existing === null) return null;
    if (
      existing.settlementVersionId !== input.settlementVersionId ||
      existing.stageCode !== input.stageCode ||
      existing.actionCode !== input.actionCode ||
      existing.requestHash !== input.requestHash
    ) {
      throw new BizException(BizCode.SETTLEMENT_REVIEW_OPERATION_KEY_CONFLICT);
    }
    return { id: existing.id, actedAt: existing.actedAt };
  }

  // ===== ⑤ §3.19「一版本一阶段只允许一个生效决定」=====
  //
  // ⚠️ DB 上**没有** `(settlementVersionId, stageCode)` 唯一 —— §3.19 只给 operationKey
  //    点了 unique。正确性来自 ③ 的版本行锁把并发串行化之后的这一次重查。
  private async assertNoEffectiveDecision(
    tx: PrismaTx,
    settlementVersionId: string,
    stageCode: SettlementReviewStage,
  ): Promise<void> {
    const decided = await tx.settlementReviewAction.findFirst({
      where: { settlementVersionId, stageCode },
      select: { id: true },
    });
    if (decided !== null) throw new BizException(BizCode.SETTLEMENT_REVIEW_ALREADY_DECIDED);
  }

  /** 四项比对的 `live` 侧:当前 active seal + 当前证据/人口版本 + 当前流程版本。 */
  private async readLiveFacts(
    tx: PrismaTx,
    activityId: string,
    workflowRevision: number,
  ): Promise<{
    activeEvidenceSealId: string | null;
    evidenceRevision: number;
    populationRevision: number;
    workflowRevision: number;
  }> {
    const seal = await tx.evidenceSeal.findFirst({
      where: { activityId, statusCode: 'active' },
      orderBy: { sealRevision: 'desc' },
      select: { id: true },
    });
    // 真源与前三刀一致:evidence / population 在 `ActivityEvidenceState`(行不存在 = 0/0),
    // workflow 在**已加锁的** Activity 行上。
    const state = await tx.activityEvidenceState.findUnique({
      where: { activityId },
      select: { evidenceRevision: true, populationRevision: true },
    });
    return {
      activeEvidenceSealId: seal?.id ?? null,
      evidenceRevision: state?.evidenceRevision ?? 0,
      populationRevision: state?.populationRevision ?? 0,
      workflowRevision,
    };
  }

  /** 活动当前 active owner 的 memberId(通知收件人;没有则 null)。 */
  private async readOwnerMemberId(tx: PrismaTx, activityId: string): Promise<string | null> {
    const owner = await tx.activityResponsibilityAssignment.findFirst({
      where: { activityId, responsibilityType: 'owner', status: 'active' },
      orderBy: { startedAt: 'desc' },
      select: { memberId: true },
    });
    return owner?.memberId ?? null;
  }

  // ===== 🔴 终审 approve:创建／恢复账本发布批次准备(§5.11 + §3.22)=====
  //
  // **只准备,不入账**:`statusCode='preparing'`、`committedAt=null`、零 LedgerEntry。
  // 分块准备(§5.12)与统一生效(§5.13)都归第五刀。
  //
  // 「恢复」的语义:本版本已有一条**未 committed**的批次时原样复用,不再开第二条 ——
  // §3.22 明写「一个 SettlementVersion 至多一个 committed posting batch」,开第二条
  // 准备批次只会让第五刀面对两份互相矛盾的基线。
  private async prepareLedgerPostingBatch(
    tx: PrismaTx,
    input: {
      settlementRunId: string;
      settlementVersionId: string;
      operationKey: string;
      requestHash: string;
      actorUserId: string;
      totalCount: number;
    },
  ): Promise<{ id: string; statusCode: string }> {
    await this.assertNoCommittedBatch(tx, input.settlementVersionId);

    const restorable = await tx.ledgerPostingBatch.findFirst({
      where: {
        settlementVersionId: input.settlementVersionId,
        statusCode: { in: ['preparing', 'ready'] },
      },
      orderBy: { batchRevision: 'asc' },
      select: { id: true, statusCode: true },
    });
    if (restorable !== null) return restorable;

    // §3.22「batchRevision 同一 run 单调递增」——**按 run 取最大值**,不是按 version。
    const maxRevision = await tx.ledgerPostingBatch.aggregate({
      where: { settlementRunId: input.settlementRunId },
      _max: { batchRevision: true },
    });

    try {
      return await tx.ledgerPostingBatch.create({
        data: {
          settlementRunId: input.settlementRunId,
          settlementVersionId: input.settlementVersionId,
          batchRevision: (maxRevision._max.batchRevision ?? 0) + 1,
          statusCode: 'preparing',
          // requestKey 单列 unique(§3.22)。用审核动作的 operationKey 派生 ⇒
          // 同一次终审无论被重放几次,都只会有一条批次。
          requestKey: `settlement-final-approve:${input.settlementVersionId}:${input.operationKey}`,
          requestHash: input.requestHash,
          totalCount: input.totalCount,
          preparedByUserId: input.actorUserId,
        },
        select: { id: true, statusCode: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BizException(BizCode.SETTLEMENT_REVIEW_OPERATION_KEY_CONFLICT);
      }
      throw error;
    }
  }

  // §5.11「return 只能在 batch 未 committed 前执行」。
  //
  // ⚠️ 诚实说明:在**只有本刀**的世界里,⑤「一版本一阶段一个生效决定」已经先一步挡住了
  //    "终审通过之后又来退回"——所以这条闸的主路径此刻是够不到的,它守的是另外两种
  //    形态:(a) 更正流程(§5.14)给同一版本挂上 committed 批次之后;(b) 第五刀
  //    `commitBatch` 与本刀并发。**是防御位,不是主闸**,报告里逐字列明。
  private async assertNoCommittedBatch(tx: PrismaTx, settlementVersionId: string): Promise<void> {
    const committed = await tx.ledgerPostingBatch.findFirst({
      where: { settlementVersionId, statusCode: 'committed' },
      select: { id: true },
    });
    if (committed !== null) {
      throw new BizException(BizCode.SETTLEMENT_REVIEW_BATCH_ALREADY_COMMITTED);
    }
  }

  // 终审退回时,把本版本上尚未 committed 的批次作废。
  //
  // 不作废会留下一条"挂在已退回版本上的 preparing 批次"—— 第五刀照着它入账,
  // 记的就是一份被退回的账。`voided` 与 `voidedAt` 都是 §3.22 已有的闭集取值/列,
  // 不发明字段。
  private async voidPendingBatches(
    tx: PrismaTx,
    settlementVersionId: string,
    now: Date,
  ): Promise<number> {
    const result = await tx.ledgerPostingBatch.updateMany({
      where: { settlementVersionId, statusCode: { in: ['preparing', 'ready'] } },
      data: { statusCode: 'voided', voidedAt: now, version: { increment: 1 } },
    });
    return result.count;
  }

  // append-only(§3.19):只 create,永不 update / 软删。表上本就没有 `updatedAt`。
  private async createReviewAction(
    tx: PrismaTx,
    input: {
      settlementVersionId: string;
      stageCode: SettlementReviewStage;
      actionCode: SettlementReviewActionCode;
      actorUserId: string;
      actedAt: Date;
      note: string | null;
      operationKey: string;
      requestHash: string;
    },
  ): Promise<{ id: string }> {
    try {
      return await tx.settlementReviewAction.create({
        data: {
          settlementVersionId: input.settlementVersionId,
          stageCode: input.stageCode,
          actionCode: input.actionCode,
          actorUserId: input.actorUserId,
          actedAt: input.actedAt,
          note: input.note,
          operationKey: input.operationKey,
          requestHash: input.requestHash,
        },
        select: { id: true },
      });
    } catch (error) {
      // 本表能撞的唯一约束只有 `operationKey`。持有版本行锁时 ④ 已经查过一次,
      // 所以这条正常不可达 —— 但"Prisma 异常裸奔成 500"是明令禁止的形态,兜底不能省。
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BizException(BizCode.SETTLEMENT_REVIEW_OPERATION_KEY_CONFLICT);
      }
      throw error;
    }
  }

  private async review(
    stageCode: SettlementReviewStage,
    input: SettlementReviewInput,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    reauthorizeInTx?: ReauthorizeReview,
  ): Promise<SettlementReviewResult> {
    const { activityId, actionCode, operationKey, requestHash } = input;
    if (input.contributionChanges !== undefined && actionCode !== 'approve')
      throw new BizException(BizCode.SETTLEMENT_REVIEW_ACTION_INVALID);

    // §5.11「只允许 approve 或 return」的**运行期兜底**。类型联合是编译期闸,
    // 但调用方 `as any` 绕过时不得裸奔成未映射 500。
    if (actionCode !== 'approve' && actionCode !== 'return') {
      throw new BizException(BizCode.SETTLEMENT_REVIEW_ACTION_INVALID);
    }
    // §5.11「return 写原因」。空白字符串也算没填。
    const returnReason = (input.returnReason ?? '').trim();
    if (actionCode === 'return' && returnReason.length === 0) {
      throw new BizException(BizCode.SETTLEMENT_REVIEW_RETURN_REASON_REQUIRED);
    }

    return await this.prisma.$transaction(
      async (tx) => {
        // ①②③ 锁序固定 Activity → Run → Version,不得倒置。
        const activity = await this.lockActivity(tx, activityId);
        const run = await this.lockRun(tx, activityId);

        // ④ 幂等**排在所有状态闸之前**:重放打过来时 run 早已被第一次审核推走。
        //    这里要先拿到版本 id 才能判"是不是同一条决定",所以版本行必须先锁上 ——
        //    锁序不变(版本本来就是第三把)。
        let version = await this.lockSubmittedVersion(tx, run);
        // 改分换版和原链接重放均沿用锁定版本的业务类别，不从请求推断。
        const ordinary = version.ordinaryKeyScope === true;
        if (ordinary) {
          await lockWithdrawalKey(tx, operationKey);
          if (reauthorizeInTx) await lockAttendanceReviewerIdentityInTx(tx, currentUser);
        }
        const reauthorize = async () => {
          const live = reauthorizeInTx ? await reauthorizeInTx(tx, ordinary) : currentUser;
          if (ordinary && live.memberId !== currentUser.memberId)
            throw new BizException(BizCode.RBAC_FORBIDDEN);
          return live;
        };
        let actor = await reauthorize();
        if (version.ordinaryKeyScope) await denyWithdrawalKey(tx, operationKey, true);
        // 仅普通考勤终审可改分。分类时长和 E4 继续拒绝，省略时走原通过路径。
        const finalAdjustment = stageCode === 'final' && input.contributionChanges !== undefined;
        if (finalAdjustment && !version.ordinaryKeyScope)
          throw new BizException(BizCode.BAD_REQUEST);

        // §6.11 路径 `:settlementVersionId` 的 HTTP 锚点。此处已经持有 Activity → Run
        // → Version 三把既有锁；锁外“看过 v1”不能替代对当前指针实际锁到版本的复核。
        // 缺省时不进入分支，既有内部调用的幂等、状态闸与审核语义保持不变。
        const switched =
          input.expectedSettlementVersionId !== undefined &&
          version.id !== input.expectedSettlementVersionId;
        // 终审改分后，一审决定仍在紧邻的上一版。只回读同一轮、同一人的原决定。
        // switched 始终为真，原操作号和请求摘要不匹配时不能继续办理新动作。
        if (
          switched &&
          stageCode === 'first' &&
          actionCode === 'approve' &&
          version.ordinaryKeyScope &&
          version.statusCode === 'approved' &&
          version.priorVersionId
        ) {
          const first = await tx.attendanceSettlementVersion.findFirst({
            where: {
              id: version.priorVersionId,
              settlementRunId: run.id,
              version: version.version - 1,
              statusCode: 'voided',
              createdByUserId: version.createdByUserId,
              evidenceSealId: version.evidenceSealId,
              reviewActions: {
                some: { stageCode: 'first', actionCode: 'approve', actorUserId: actor.id },
              },
              derivedVersions: {
                some: {
                  id: version.id,
                  operationKey: null,
                  correctionApplied: { none: {} },
                  reviewActions: { some: { stageCode: 'final', actionCode: 'approve' } },
                },
              },
            },
          });
          if (first) version = first;
        }
        // Only an exact replay can cross the old URL → new reviewed version boundary.
        if (
          switched &&
          version.id !== input.expectedSettlementVersionId &&
          (!input.contributionChanges ||
            version.priorVersionId !== input.expectedSettlementVersionId)
        ) {
          throw new BizException(BizCode.SETTLEMENT_REVIEW_EXPECTED_VERSION_MISMATCH);
        }

        const replay = await this.resolveIdempotency(tx, {
          settlementVersionId: version.id,
          stageCode,
          actionCode,
          operationKey,
          requestHash,
        });
        if (switched && replay === null)
          throw new BizException(BizCode.SETTLEMENT_REVIEW_EXPECTED_VERSION_MISMATCH);
        if (replay !== null) {
          const batch = await tx.ledgerPostingBatch.findFirst({
            where: { settlementVersionId: version.id },
            orderBy: { batchRevision: 'desc' },
            select: { id: true, statusCode: true },
          });
          const result: SettlementReviewResult = {
            activityId,
            settlementRunId: run.id,
            settlementVersionId: version.id,
            settlementVersion: version.version,
            stageCode,
            actionCode,
            reviewActionId: replay.id,
            // 重放不改状态 ⇒ 前后同值(取此刻锁后重读的真值,不臆造历史)。
            runStatusBefore: run.statusCode,
            runStatusAfter: run.statusCode,
            versionStatusAfter: version.statusCode,
            ledgerPostingBatchId: batch?.id ?? null,
            ledgerPostingBatchStatus: batch?.statusCode ?? null,
            replayed: true,
          };
          await this.audit.log({
            ...result,
            firstReviewerUserId: await readSettlementFirstReviewerUserId(
              tx,
              finalAdjustment && version.priorVersionId ? version.priorVersionId : version.id,
            ),
            contentHash: version.contentHash,
            operationKey,
            requestHash,
            actorUserId: actor.id,
            actorRoleSnap: actor.role,
            auditMeta,
            tx,
          });
          return result;
        }

        // ⑤ 一版本一阶段一个生效决定(排在 run 状态闸之前 —— 见文件头「判据的分层」)。
        await this.assertNoEffectiveDecision(tx, version.id, stageCode);

        // ⑥ run 状态闸。
        if (run.statusCode !== REQUIRED_RUN_STATUS[stageCode]) {
          throw new BizException(BizCode.SETTLEMENT_REVIEW_RUN_STATUS_INVALID);
        }
        // ⑦ version 状态闸。审核对象必须还是那个"已提交待审"的版本。
        if (version.statusCode !== 'submitted') {
          throw new BizException(BizCode.SETTLEMENT_REVIEW_VERSION_STATUS_INVALID);
        }

        // ⑧ 🔴 三方分离 —— **锁后复判**,事实全部取自本事务内、行锁之后的重读。
        const firstReviewerUserId = await readSettlementFirstReviewerUserId(
          tx,
          version.id,
          finalAdjustment,
        );
        if (finalAdjustment && !firstReviewerUserId)
          throw new BizException(BizCode.SETTLEMENT_REVIEW_RUN_STATUS_INVALID);
        const violation = evaluateSettlementReviewSeparation(
          stageCode,
          {
            submittedByUserId: version.createdByUserId,
            firstReviewerUserId,
          },
          actor.id,
        );
        if (violation !== null) throw new BizException(SEPARATION_TO_BIZ_CODE[violation]);

        // ⑨ 四项比对(seal / evidence+population revision / workflowRevision / contentHash)。
        // 现场新增事实时仍可退回已锁定的同一版，以便重新封场。通过继续要求现场版本一致。
        const live = await this.readLiveFacts(tx, activityId, activity.workflowRevision);
        const mismatch = compareSettlementReviewSnapshot({
          expected: input.expectation,
          version: {
            evidenceSealId: version.evidenceSealId,
            evidenceRevision: version.evidenceRevision,
            populationRevision: version.populationRevision,
            workflowRevision: version.workflowRevision,
            contentHash: version.contentHash,
          },
          live,
          allowStaleLiveFacts:
            actionCode === 'return' &&
            frozenContributionRegime(version.contributionRegimeCode) === 'legacy',
        });
        if (mismatch !== null) throw new BizException(MISMATCH_TO_BIZ_CODE[mismatch]);

        let versionUpdatedAtFirstReviewBarrier = false;
        if (frozenContributionRegime(version.contributionRegimeCode) === 'policy_v1') {
          if (!this.contributions)
            throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY);
          this.contributions.assertNativeWriteAllowed();
          const anchor = {
            activityId,
            settlementRunId: run.id,
            settlementVersionId: version.id,
            evidenceSealId: version.evidenceSealId,
            evidenceRevision: version.evidenceRevision,
            populationRevision: version.populationRevision,
            workflowRevision: version.workflowRevision,
          };
          const candidate =
            stageCode === 'first' && actionCode === 'approve' && !input.contributionChanges
              ? await this.contributions.readFirstReviewBarrierCandidateInTx(tx, anchor)
              : null;
          if (candidate !== null) {
            // Preserve the original Prisma UPDATE/@updatedAt, but consume its real full guard here.
            await tx.attendanceSettlementVersion.update({
              where: { id: version.id },
              data: { statusCode: 'submitted', returnFromStage: null, returnReason: null },
            });
            await this.contributions.assertFirstReviewBarrierInTx(tx, anchor, candidate);
            versionUpdatedAtFirstReviewBarrier = true;
          } else if (!input.contributionChanges)
            await this.contributions.assertVersionInTx(tx, version.id);
        }

        let revision: ContributionRevisionAudit | undefined;
        if (input.contributionChanges !== undefined) {
          const revised = await reviseContributionInTx(tx, {
            activityId,
            versionId: version.id,
            changes: input.contributionChanges,
            requestHash,
            contributions: this.contributions,
            times: this.times,
            reauthorize,
          });
          version = revised.target;
          revision = revised.audit;
        }
        if (reauthorizeInTx) actor = await reauthorize();
        const actedAt = new Date();

        // ⑩ 状态推进 + 批次准备。
        let runStatusAfter: string;
        let versionStatusAfter: string;
        let batch: { id: string; statusCode: string } | null = null;

        if (actionCode === 'approve') {
          if (stageCode === 'first') {
            // §5.11「approve 写 ReviewAction 并推进 pending_final_review」。
            runStatusAfter = 'pending_final_review';
            versionStatusAfter = 'submitted';
          } else {
            // 🔴 §5.11「approve 只创建／恢复 LedgerPostingBatch 准备,**不立即把 run
            //    标 posted**」。run → `posting`(正在入账),批次留 `preparing`。
            batch = await this.prepareLedgerPostingBatch(tx, {
              settlementRunId: run.id,
              settlementVersionId: version.id,
              operationKey,
              requestHash,
              actorUserId: actor.id,
              totalCount: version.personCount,
            });
            runStatusAfter = 'posting';
            versionStatusAfter = 'approved';
          }
        } else {
          // §5.11「return 写原因并推进 returned」。`returned` 是**版本**的状态
          // (§3.19 五值闭集里有它);run 的九值闭集里没有 `returned`,只能回
          // `drafting` —— 那正是 §5.10 末句「修改必须从 returned 状态创建新 version」
          // 所需的前置(第二刀重生成草稿、第三刀再提交,都只认 `drafting`)。
          if (stageCode === 'final') {
            // §5.11「return 只能在 batch 未 committed 前执行」。
            await this.assertNoCommittedBatch(tx, version.id);
            // 已退回的版本不能再留着可入账的批次。
            await this.voidPendingBatches(tx, version.id, actedAt);
          }
          runStatusAfter = 'drafting';
          versionStatusAfter = 'returned';
        }

        const reviewAction = await this.createReviewAction(tx, {
          settlementVersionId: version.id,
          stageCode,
          actionCode,
          actorUserId: actor.id,
          actedAt,
          // 退回时缺省把原因也落进 append-only 的动作行 —— 否则单看审核流水
          // 说不清为什么退。
          note: input.note ?? (actionCode === 'return' ? returnReason : null),
          operationKey,
          requestHash,
        });

        // 分类时长入账只认本版的终审人。此时本事务已经能读到该决定，若不符合
        // 入账条件，决定和批次一并回滚。工作器仍须在入账当时重新判权。
        if (
          batch &&
          (await this.timeLedger.sourceKind(tx, {
            id: batch.id,
            settlementRunId: run.id,
            settlementVersionId: version.id,
          })) === 'policy'
        ) {
          try {
            await this.timeLedgerAccess.authorize(tx, actor.id, activityId, version.id);
          } catch (error) {
            if (error instanceof BizException && error.biz === BizCode.FORBIDDEN)
              throw new BizException(BizCode.RBAC_FORBIDDEN);
            throw error;
          }
        }

        // 版本行:只写审核结论相关的三列。**append-only 的是 ReviewAction,不是 Version**
        // ——版本的 `statusCode / returnFromStage / returnReason` 本就是 §3.19 给版本行
        // 定义的审核结论列(第三刀提交时写 `submitted`,本刀写审核结果)。
        // 核分产生的版本初始为 submitted。一审保持原状，终审须把新版本置为
        // approved，保证决定、当前指针和待入账批次都锚定同一版。
        if (!versionUpdatedAtFirstReviewBarrier && (!revision || finalAdjustment)) {
          await tx.attendanceSettlementVersion.update({
            where: { id: version.id },
            data: {
              statusCode: versionStatusAfter,
              returnFromStage: actionCode === 'return' ? stageCode : null,
              returnReason: actionCode === 'return' ? returnReason : null,
            },
          });
        }

        // ⚠️ `currentSubmittedVersion` **退回时也不清空**。这一条写反过一次,是实测
        //    推翻的:清空之后,approve/return 真并发里 return 先赢的那一半,败者会在
        //    ③ 取不到版本行而收 20067(VERSION_MISSING),而不是 ⑤ 的 20072 ——
        //    "一版本一阶段一个生效决定"这条判据就只在一半的交错顺序上说得通,
        //    败者错误面变成掷骰子。
        //
        //    不清空也**不留洞**:§3.19 原话「快速指针,不是真相源」;真正挡住
        //    "拿已退回的版本再审一次"的是 ⑥(run 已回 `drafting`)与 ⑦(版本已是
        //    `returned`)两道闸,而第三刀的下一次提交会把指针整体覆盖。
        await tx.attendanceSettlementRun.update({
          where: { id: run.id },
          data: {
            statusCode: runStatusAfter,
            ...(revision ? { currentSubmittedVersion: version.version } : {}),
            version: { increment: 1 },
          },
        });

        if (
          stageCode === 'final' &&
          actionCode === 'return' &&
          version.priorVersionId &&
          frozenContributionRegime(version.contributionRegimeCode) === 'legacy'
        ) {
          await carryOrdinaryReturnInTx(tx, activityId, run.id, version);
        }

        // ⑪ 通知 intent —— **必须在本事务内**(本仓 Outbox 铁律)。
        await this.notifications.enqueueReviewed(tx, {
          activityId,
          activityTitle: activity.title,
          settlementVersionId: version.id,
          settlementVersion: version.version,
          stageCode,
          actionCode,
          returnReason: actionCode === 'return' ? returnReason : null,
          cohort: await freezeResponsibility(tx, {
            cohortKey: `settlement-review:${version.id}:${stageCode}`,
            aggregateType: 'activity',
            aggregateIds: [activityId],
            basisRef: [`settlementVersion:${version.id}`, `stage:${stageCode}`],
            memberIds: [await this.readOwnerMemberId(tx, activityId)],
            at: actedAt,
          }),
        });

        const result: SettlementReviewResult = {
          activityId,
          settlementRunId: run.id,
          settlementVersionId: version.id,
          settlementVersion: version.version,
          stageCode,
          actionCode,
          reviewActionId: reviewAction.id,
          runStatusBefore: run.statusCode,
          runStatusAfter,
          versionStatusAfter,
          ledgerPostingBatchId: batch?.id ?? null,
          ledgerPostingBatchStatus: batch?.statusCode ?? null,
          replayed: false,
        };

        await this.audit.log({
          ...result,
          ...(revision ? { revision } : {}),
          firstReviewerUserId,
          contentHash: version.contentHash,
          operationKey,
          requestHash,
          actorUserId: actor.id,
          actorRoleSnap: actor.role,
          auditMeta,
          tx,
        });

        return result;
      },
      { timeout: SETTLEMENT_REVIEW_TX_TIMEOUT_MS },
    );
  }
}
