import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { BindingScopeType, PrincipalType, Prisma, Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { BizException } from '../../src/common/exceptions/biz.exception';
import { PrismaService } from '../../src/database/prisma.service';
import {
  ACTIVITY_BATCH_MAX_ATTEMPTS,
  ACTIVITY_BATCH_RETRY_BACKOFF_MS,
  ActivityBatchWorker,
} from '../../src/modules/activities/activity-batch.worker';
import { AppMyActivityBatchJobsService } from '../../src/modules/activities/app-my-activity-batch-jobs.service';
import {
  LEDGER_BASELINE_EXPIRED,
  LEDGER_BASELINE_PAYLOAD_KEY,
  LEDGER_BASELINE_REPREPARED,
  LEDGER_PREPARE_JOB_TYPE,
  LedgerPreparationService,
  ledgerBaselineDigest,
  ledgerBaselineKey,
  ledgerBaselineValue,
} from '../../src/modules/activities/ledger-preparation.service';
import { ACTIVITY_TIME_CUTOVER_RECEIPT_ID } from '../../src/modules/activities/activity-time-cutover-command';
import { LedgerReadyBatchCommitter } from '../../src/modules/activities/ledger-ready-batch-committer.service';
import * as ordinaryTimeRoot from '../../src/modules/activities/ordinary-time-root';
import { LedgerPostingAuditRecorder } from '../../src/modules/activities/ledger-posting-audit-recorder';
import { LedgerPostingService } from '../../src/modules/activities/ledger-posting.service';
import { ParticipationTimeTruthQueryService } from '../../src/modules/activities/participation-time-truth-query.service';
import { LedgerQueryService } from '../../src/modules/activities/ledger-query.service';
import { ContributionMilestoneRecorder } from '../../src/modules/activities/contribution-milestone-recorder';
import { NotificationOutboxService } from '../../src/modules/notifications/notification-outbox.service';
import { NotificationOutboxWorker } from '../../src/modules/notifications/notification-outbox.worker';
import { NotificationOutboxHandlers } from '../../src/modules/notifications/notification-outbox.handlers';
import { runMemberLinearizedTransaction } from '../../src/common/prisma/member-advisory-lock.util';
import { createTestUser } from '../fixtures/users.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// ===== 活动改造 v1.1 第 2 批第五刀:账本分块准备 + 短事务统一生效 =====
// (合同 §5.12 + §5.13 + §3.22 / §3.23 / §3.24)
//
// 🔴🔴 **这一刀的失败模式是"账悄悄错了",不是"报错"。** 部分生效、日合计超限、
//    基线漂移未察觉 —— 每一种都会产出一个看起来正常的账本。
//    因此本 spec 的每条判据都写成「**只由它对应的那一处实现触发**」:
//    卸掉哪一处,就只有那一段红(红集不重叠,读数见 PR 报告的判据绑定矩阵)。
//
// ⭐ 全 spec 最重要的五段:
//    ③ commit 前后可见性各一次读数(§3.22 / §5.13 ⑧);
//    ⑤ ⭐ baseline 漂移 ⇒ 拒绝,且**零部分生效**(§5.13 ⑤⑥)—— 本刀最核心的判据;
//    ⑥ ⭐ 日合计 0..3(§3.24 末句)—— 全仓唯一执行位;
//    ⑦ ⭐ 原子切换:最后一步抛错 ⇒ 全部回滚(§5.13 ⑦);
//    ⑨ 结构断言:准备路径零 `pg_advisory`(§5.12 末句)。
//
// 时间口径:全部用 2020 年的固定过去时刻(沿前四刀 spec;不耦合墙钟,无定时炸弹)。
// 北京日界 = UTC 16:00,下面的样本刻意分别落在界内与跨界两侧。

/** 北京 2020-03-01 09:00 → 13:00(= UTC 01:00 → 05:00),整块落在北京 03-01。 */
const SESSION_START = new Date('2020-03-01T01:00:00.000Z');
const SESSION_END = new Date('2020-03-01T05:00:00.000Z');
const SEAL_AT = new Date('2020-03-01T09:00:00.000Z');
const LEDGER_DATE = '2020-03-01';

interface PostingFixture {
  activityId: string;
  sessionIds: string[];
  runId: string;
  versionId: string;
  batchId: string;
  ownerMemberId: string;
  memberIds: string[];
  /** 与 `memberIds` 同序,每人一条(单场次夹具)或两条(双场次夹具)。 */
  identityIds: string[];
  resultRevisionIds: string[];
  /** 每条 result revision 对应的 memberId。 */
  memberIdByRevision: string[];
}

describe('ledger posting —— 分块准备 + 统一生效 (合同 §5.12 / §5.13)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let worker: ActivityBatchWorker;
  let preparation: LedgerPreparationService;
  let posting: LedgerPostingService;
  let ledgerQuery: LedgerQueryService;
  let auditRecorder: LedgerPostingAuditRecorder;

  let actor: CurrentUserPayload;
  let organizationId: string;
  let sequence = 0;

  const auditMeta = { requestId: 'ledger-posting-e2e', ip: null, ua: null };

  beforeAll(async () => {
    // 第 7 批第 ③ 刀 —— 活动 v1.1 单一 cutover gate(合同 §16.2)。本 spec 驱动的是
    // **结算真相链**(打卡 / 封场 / 结算 / 账本 / 关账 / 更正),那条链按定义只在闸开时存在;
    // 闸关(默认 = 今天的行为)时这些写入口一律回 20153。故此处显式置真,
    // **断言一字未改** —— 改的只是这个 spec 声明自己跑在哪一侧闸。
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    worker = app.get(ActivityBatchWorker);
    preparation = app.get(LedgerPreparationService);
    posting = app.get(LedgerPostingService);
    ledgerQuery = app.get(LedgerQueryService);
    auditRecorder = app.get(LedgerPostingAuditRecorder);
    await seedPostingActor();
  });

  async function seedPostingActor() {
    const user = await createTestUser(app, {
      username: 'ledger-posting-actor',
      role: Role.SUPER_ADMIN,
    });
    actor = {
      id: user.id,
      username: user.username,
      role: user.role,
      status: UserStatus.ACTIVE,
      memberId: null,
    };

    const organization = await prisma.organization.create({
      data: { name: '账本入账测试组织', nodeTypeCode: 'ledger-posting-team' },
      select: { id: true },
    });
    organizationId = organization.id;
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    await app.close();
  });

  // =========================================================================
  // 夹具:一个"终审已通过、批次 preparing"的活动 —— 正是第四刀交出来的形态。
  //
  // 直接构造而不是跑完前四刀:本刀的判据要造的形态里有一半是前四刀**永远不会产出**的
  // (基线被改、日合计超限、准备结果被动过),只能直接写。与第四刀的真实衔接
  // 由第四刀自己的 spec 覆盖(它断言终审后 run=posting / batch=preparing / 零分录)。
  // =========================================================================
  async function createPostingFixture(
    options: {
      memberCount?: number;
      /** 复用既有队员，专用于跨活动 member-lock / overlap 判据。 */
      memberIds?: readonly string[];
      /** 每人在同一天参加几场(用于造"同一人同一日多条服务")。 */
      sessionsPerMember?: number;
      /** 每条 result revision 的认定贡献值。 */
      recognizedPoints?: number;
      recognizedHours?: number;
      remainingDraft?: boolean;
      /**
       * 整体时间平移(毫秒)。**默认 0 ⇒ 既有全部调用方逐字保持原时刻**,
       * 本参数不改动任何既有用例的被测对象。两处用途:
       *   ① 造**同一北京日的第二场活动**时错开时间 —— 否则两场的服务段完全重叠,
       *      `assertNoCrossActivitySegmentOverlap` 会在日上限被算到之前先抛 ATTENDANCE_TIME_OVERLAP;
       *   ② 把服务段推过北京日界(UTC 16:00)造**跨零点**样本。
       */
      startOffsetMs?: number;
      /** 单条服务段的时长(小时),默认 2。跨零点样本要更长的段才能落到两个自然日。 */
      segmentHours?: number;
      /** 逐场次覆盖认定贡献值(索引 = sessionIndex);未给的场次沿用 `recognizedPoints`。 */
      recognizedPointsBySession?: readonly number[];
      /**
       * 把指定索引的队员写成**零时长结果**:`resultCode` 取本表给的值(absent / leave /
       * early_departure_zero …),认定时长与认定贡献值恒 0,且**不建**打卡事件与服务段。
       * 这正是缺席者在真实链路上的形状 —— 没签到就没有段,没有段就没有权重。
       */
      zeroResultByMemberIndex?: Readonly<Record<number, string>>;
    } = {},
  ): Promise<PostingFixture> {
    const memberCount = options.memberIds?.length ?? options.memberCount ?? 2;
    const sessionCount = options.sessionsPerMember ?? 1;
    const recognizedPoints = options.recognizedPoints ?? 1.2;
    const recognizedHours = options.recognizedHours ?? 4;
    const startOffsetMs = options.startOffsetMs ?? 0;
    const segmentHours = options.segmentHours ?? 2;
    const zeroResultByMemberIndex = options.zeroResultByMemberIndex ?? {};
    /** 场次之间的步长:默认与段等长(2h),不让加长的段把下一场盖住。 */
    const sessionStrideMs = Math.max(2, segmentHours) * 3600_000;
    const sessionStartAt = (index: number): Date =>
      new Date(SESSION_START.getTime() + startOffsetMs + index * sessionStrideMs);
    const segmentEndAt = (index: number): Date =>
      new Date(sessionStartAt(index).getTime() + segmentHours * 3600_000);
    const pointsForSession = (index: number): number =>
      options.recognizedPointsBySession?.[index] ?? recognizedPoints;
    // 封场时刻必须晚于最后一段服务;默认参数下 max() 恒取 SEAL_AT,读数与本刀之前逐字相同。
    const lastSegmentEnd = segmentEndAt(sessionCount - 1);
    const sealAt = new Date(Math.max(SEAL_AT.getTime(), lastSegmentEnd.getTime() + 3600_000));
    sequence += 1;
    const tag = `posting-${sequence}`;

    const activity = await prisma.activity.create({
      data: {
        title: `账本入账活动 ${sequence}`,
        activityTypeCode: `ledger-posting-type-${sequence}`,
        organizationId,
        startAt: new Date(SESSION_START.getTime() + startOffsetMs),
        endAt: new Date(Math.max(SESSION_END.getTime() + startOffsetMs, lastSegmentEnd.getTime())),
        location: '深圳',
        statusCode: 'published',
      },
      select: { id: true },
    });

    const sessionIds: string[] = [];
    for (let index = 0; index < sessionCount; index += 1) {
      // 同一北京日内的多场次:第二场往后挪一个步长,默认仍在 UTC 16:00 日界之前。
      const startAt = sessionStartAt(index);
      const endAt = segmentEndAt(index);
      const session = await prisma.activitySession.create({
        data: {
          activityId: activity.id,
          code: `${tag}-s${index}`,
          name: `${tag} 场次 ${index}`,
          startAt,
          endAt,
          locationText: '深圳',
          checkInOpenAt: new Date(startAt.getTime() - 3600_000),
          checkInCloseAt: new Date(startAt.getTime() + 3600_000),
          checkOutOpenAt: startAt,
          checkOutCloseAt: new Date(endAt.getTime() + 3600_000),
          locationRequired: false,
          locationPolicySourceCode: 'session',
          statusCode: 'scheduled',
        },
        select: { id: true },
      });
      sessionIds.push(session.id);
    }

    const memberIds = options.memberIds
      ? [...options.memberIds]
      : Array.from({ length: memberCount }, () => randomUUID());
    if (options.memberIds === undefined) {
      await prisma.member.createMany({
        data: memberIds.map((id, index) => ({
          id,
          memberNo: `${tag}-m${index}`,
          ...memberIdentityData(`${tag} 队员 ${index}`),
          gradeCode: 'level-2',
        })),
      });
    }
    const registrationIds = memberIds.map(() => randomUUID());
    await prisma.activityRegistration.createMany({
      data: registrationIds.map((id, index) => ({
        id,
        activityId: activity.id,
        memberId: memberIds[index],
        statusCode: 'approved',
      })),
    });

    const ownerMember = await prisma.member.create({
      data: {
        memberNo: `${tag}-owner`,
        ...memberIdentityData(`${tag} 负责人`),
        gradeCode: 'level-2',
      },
      select: { id: true },
    });
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId: activity.id,
        memberId: ownerMember.id,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: actor.id,
        source: 'publish',
      },
    });

    const seal = await prisma.evidenceSeal.create({
      data: {
        activityId: activity.id,
        sealRevision: 1,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        allWindowsClosedAt: sealAt,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
        populationCountDistinct: memberCount,
        populationCountBySession: {},
        contentHash: `seal-hash-${tag}`,
        statusCode: 'active',
        sealedByUserId: actor.id,
        sealedAt: sealAt,
      },
      select: { id: true },
    });

    const run = await prisma.attendanceSettlementRun.create({
      data: {
        activityId: activity.id,
        // 第四刀终审通过之后的形态:run 已在 `posting`,账还没记。
        statusCode: 'posting',
        currentDraftVersion: 1,
        currentSubmittedVersion: options.remainingDraft ? 2 : 1,
      },
      select: { id: true },
    });

    const versionFacts = {
      settlementRunId: run.id,
      evidenceSealId: seal.id,
      evidenceRevision: 0,
      populationRevision: 0,
      workflowRevision: 0,
      personCount: memberCount,
      sessionParticipationCount: memberCount * sessionCount,
      serviceSegmentCount: memberCount * sessionCount,
      createdByUserId: actor.id,
    };
    if (options.remainingDraft) {
      await prisma.attendanceSettlementVersion.create({
        data: { ...versionFacts, version: 1, statusCode: 'draft', contentHash: 'd'.repeat(64) },
      });
    }
    const version = await prisma.attendanceSettlementVersion.create({
      data: {
        ...versionFacts,
        version: options.remainingDraft ? 2 : 1,
        contentHash: options.remainingDraft ? 'a'.repeat(64) : `content-hash-${tag}`,
        submittedAt: sealAt,
        statusCode: 'approved',
        operationKey: `${tag}-submit-key`,
        requestHash: `${tag}-submit-hash`,
      },
      select: { id: true },
    });

    const identityIds: string[] = [];
    const resultRevisionIds: string[] = [];
    const memberIdByRevision: string[] = [];
    for (let memberIndex = 0; memberIndex < memberCount; memberIndex += 1) {
      for (let sessionIndex = 0; sessionIndex < sessionCount; sessionIndex += 1) {
        const identity = await prisma.activityParticipationIdentity.create({
          data: {
            activityId: activity.id,
            sessionId: sessionIds[sessionIndex],
            registrationId: registrationIds[memberIndex],
            memberId: memberIds[memberIndex],
            currentStatusCode: 'pass',
            populationIncluded: true,
          },
          select: { id: true },
        });
        identityIds.push(identity.id);

        // 零时长结果的队员**没有打卡、没有服务段** —— 缺席者在真实链路上就是这个形状。
        const zeroResultCode = zeroResultByMemberIndex[memberIndex];
        const sessionStart = sessionStartAt(sessionIndex);
        if (zeroResultCode === undefined) {
          const checkIn = await prisma.attendancePunchEvent.create({
            data: {
              activityId: activity.id,
              sessionId: sessionIds[sessionIndex],
              participationIdentityId: identity.id,
              memberId: memberIds[memberIndex],
              eventTypeCode: 'check_in',
              sourceCode: 'self_qr',
              occurredAt: sessionStart,
              receivedAt: sessionStart,
              operatorUserId: actor.id,
              eventKey: `${tag}-in-${memberIndex}-${sessionIndex}`,
              requestHash: `${tag}-in-hash-${memberIndex}-${sessionIndex}`,
              evidenceRevision: 0,
            },
            select: { id: true },
          });
          await prisma.participantServiceSegmentRevision.create({
            data: {
              participationIdentityId: identity.id,
              segmentKey: 'seg-0',
              revision: 0,
              sourceCheckInEventId: checkIn.id,
              resultCode: 'valid',
              statusCode: 'draft',
              checkInAt: sessionStart,
              checkOutAt: segmentEndAt(sessionIndex),
              serviceHours: segmentHours,
            },
          });
        }

        const revision = await prisma.participantSettlementResultRevision.create({
          data: {
            settlementVersionId: version.id,
            participationIdentityId: identity.id,
            revision: 0,
            resultCode: zeroResultCode ?? 'present',
            recognizedServiceHours: zeroResultCode === undefined ? recognizedHours : 0,
            recognizedContributionPoints:
              zeroResultCode === undefined ? pointsForSession(sessionIndex) : 0,
            calculatedServiceHours: zeroResultCode === undefined ? recognizedHours : 0,
            calculatedContributionPoints:
              zeroResultCode === undefined ? pointsForSession(sessionIndex) : 0,
            statusCode: 'draft',
          },
          select: { id: true },
        });
        resultRevisionIds.push(revision.id);
        memberIdByRevision.push(memberIds[memberIndex]);
      }
    }

    const batch = await prisma.ledgerPostingBatch.create({
      data: {
        settlementRunId: run.id,
        settlementVersionId: version.id,
        batchRevision: 1,
        statusCode: 'preparing',
        requestKey: `settlement-final-approve:${version.id}:${tag}`,
        requestHash: `${tag}-approve-hash`,
        totalCount: memberCount,
        preparedByUserId: actor.id,
      },
      select: { id: true },
    });

    return {
      activityId: activity.id,
      sessionIds,
      runId: run.id,
      versionId: version.id,
      batchId: batch.id,
      ownerMemberId: ownerMember.id,
      memberIds,
      identityIds,
      resultRevisionIds,
      memberIdByRevision,
    };
  }

  /** 走真实准备路径(建任务 → 逐块 → 收口),不经 worker 的取活层。 */
  async function prepareBatch(fixture: PostingFixture): Promise<void> {
    const { jobId } = await preparation.ensurePrepareJob(fixture.batchId);
    const items = await prisma.activityBatchJobItem.findMany({
      where: { jobId },
      select: { id: true },
      orderBy: { itemKey: 'asc' },
    });
    for (const item of items) {
      await preparation.prepareChunk(jobId, item.id);
    }
    await preparation.finalize(jobId);
  }

  /**
   * **手工**造一个 `ready` 批次(绕过准备器的算术)。
   *
   * 为什么需要它:日上限判定(⑥)在**准备器正确**时是够不到的 —— 准备器已经先把
   * 超额的部分截成 cappedOut 了。要让"生效时的日上限复判"这道闸自己变红,
   * 就必须造出一个"基线自洽、但 credited 合计超过 3"的批次,即准备器**出错时**
   * 会产出的那种批次。这与第四刀 spec 直接构造 submitted 版本是同一手法。
   */
  async function craftReadyBatch(
    fixture: PostingFixture,
    rows: ReadonlyArray<{
      revisionIndex: number;
      ledgerDate: string;
      serviceHours: number;
      recognizedPoints: number;
      creditedPoints: number;
      cappedOutPoints: number;
    }>,
  ): Promise<void> {
    for (const row of rows) {
      const resultRevisionId = fixture.resultRevisionIds[row.revisionIndex];
      const memberId = fixture.memberIdByRevision[row.revisionIndex];
      const identityId = fixture.identityIds[row.revisionIndex];
      const sessionId = (
        await prisma.activityParticipationIdentity.findUniqueOrThrow({
          where: { id: identityId },
          select: { sessionId: true },
        })
      ).sessionId;

      await prisma.participantSettlementDay.create({
        data: {
          resultRevisionId,
          memberId,
          ledgerDate: new Date(`${row.ledgerDate}T00:00:00.000Z`),
          serviceHours: row.serviceHours,
          recognizedPoints: row.recognizedPoints,
          creditedPoints: row.creditedPoints,
          cappedOutPoints: row.cappedOutPoints,
          sequenceStartAt: SESSION_START,
          stableOrderKey: `${sessionId}:${identityId}`,
        },
      });

      for (const entry of [
        {
          entryTypeCode: 'service_credit',
          serviceHoursDelta: row.serviceHours,
          recognizedPointsDelta: 0,
          creditedPointsDelta: 0,
          cappedOutPointsDelta: 0,
        },
        {
          entryTypeCode: 'contribution_credit',
          serviceHoursDelta: 0,
          recognizedPointsDelta: row.recognizedPoints,
          creditedPointsDelta: row.creditedPoints,
          cappedOutPointsDelta: row.cappedOutPoints,
        },
      ]) {
        const entryKey = `${fixture.batchId}:${resultRevisionId}:${row.ledgerDate}:${entry.entryTypeCode}`;
        await prisma.participationLedgerEntry.create({
          data: {
            postingBatchId: fixture.batchId,
            entryKey,
            operationKey: `ledger-prepare:${entryKey}`,
            memberId,
            activityId: fixture.activityId,
            sessionId,
            participationIdentityId: identityId,
            resultRevisionId,
            ledgerDate: new Date(`${row.ledgerDate}T00:00:00.000Z`),
            ...entry,
          },
        });
      }
    }

    // 基线:按当前 day-state 真值算(⇒ ⑤ 的基线比对必然通过,只留 ⑥ 那一条会红)。
    const baseline: Record<string, string> = {};
    for (const key of new Set(
      rows.map((row) =>
        ledgerBaselineKey(fixture.memberIdByRevision[row.revisionIndex], row.ledgerDate),
      ),
    )) {
      const [memberId, ledgerDate] = key.split('|');
      const state = await prisma.memberContributionDayState.findUnique({
        where: {
          memberId_ledgerDate: { memberId, ledgerDate: new Date(`${ledgerDate}T00:00:00.000Z`) },
        },
        select: { version: true, committedCreditedPoints: true },
      });
      baseline[key] = ledgerBaselineValue(
        state?.version ?? 0,
        Math.round(Number(state?.committedCreditedPoints ?? 0) * 100),
      );
    }

    await prisma.activityBatchJob.create({
      data: {
        jobTypeCode: LEDGER_PREPARE_JOB_TYPE,
        activityId: fixture.activityId,
        settlementVersionId: fixture.versionId,
        postingBatchId: fixture.batchId,
        statusCode: 'succeeded',
        operationKey: `${LEDGER_PREPARE_JOB_TYPE}:${fixture.batchId}`,
        payloadVersion: 1,
        payload: { postingBatchId: fixture.batchId, [LEDGER_BASELINE_PAYLOAD_KEY]: baseline },
        total: 1,
        succeeded: 1,
      },
    });
    await prisma.ledgerPostingBatch.update({
      where: { id: fixture.batchId },
      data: {
        statusCode: 'ready',
        preparedAt: SEAL_AT,
        preparedCount: fixture.memberIds.length,
        baselineJsonHash: ledgerBaselineDigest(baseline),
      },
    });
  }

  function commitInput(fixture: PostingFixture) {
    sequence += 1;
    return { postingBatchId: fixture.batchId, operationKey: `ledger-commit-${sequence}` };
  }

  async function expectBiz(
    promise: Promise<unknown>,
    code: (typeof BizCode)[keyof typeof BizCode],
  ): Promise<void> {
    await expect(promise).rejects.toBeInstanceOf(BizException);
    await promise.catch((error: unknown) => {
      expect((error as BizException).biz).toBe(code);
    });
  }

  /** 🔴 「零部分生效」的完整取证:七件事**一件都不许**发生。 */
  async function expectNothingTookEffect(fixture: PostingFixture): Promise<void> {
    const batch = await prisma.ledgerPostingBatch.findUniqueOrThrow({
      where: { id: fixture.batchId },
      select: { statusCode: true, committedAt: true, committedByUserId: true },
    });
    expect(batch).toStrictEqual({
      statusCode: 'ready',
      committedAt: null,
      committedByUserId: null,
    });
    await expect(
      prisma.attendanceSettlementRun.findUniqueOrThrow({
        where: { id: fixture.runId },
        select: { statusCode: true, currentPostedVersion: true },
      }),
    ).resolves.toStrictEqual({ statusCode: 'posting', currentPostedVersion: null });
    // 读面一行都看不到(§3.22)。
    await expect(
      ledgerQuery.listCommittedEntriesForActivity(fixture.activityId),
    ).resolves.toStrictEqual([]);
    // 结果修订 / 服务段仍是 draft。
    await expect(
      prisma.participantSettlementResultRevision.count({
        where: { settlementVersionId: fixture.versionId, statusCode: { not: 'draft' } },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.participantServiceSegmentRevision.count({
        where: {
          participationIdentityId: { in: fixture.identityIds },
          OR: [{ statusCode: { not: 'draft' } }, { effectiveBatchId: { not: null } }],
        },
      }),
    ).resolves.toBe(0);
    // day-state 没有被本批次动过。
    await expect(
      prisma.memberContributionDayState.count({
        where: { latestBatchId: fixture.batchId },
      }),
    ).resolves.toBe(0);
    // 通知 intent 没有产生。
    await expect(
      prisma.notificationOutboxIntent.count({
        where: { eventKey: `settlement-ledger-commit:${fixture.batchId}` },
      }),
    ).resolves.toBe(0);
  }

  // =========================================================================
  // ① §5.12 分块准备:worker 建任务 → 逐块 → 批次进 ready
  // =========================================================================
  describe('A9 新入账达标事实', () => {
    async function atFour(protocol: 1 | null = 1, precisionBoundary = false) {
      const member = await prisma.member.create({
        data: {
          memberNo: `milestone-${sequence}-${protocol}`,
          ...memberIdentityData('达标申请人'),
          gradeCode: 'volunteer',
        },
      });
      const memberId = member.id;
      const first = await createPostingFixture({ memberIds: [memberId], recognizedPoints: 3 });
      const cycle = await prisma.teamJoinCycle.create({
        data: { year: 2020, name: `milestone-${sequence}`, statusCode: 'closed' },
      });
      const application = await prisma.teamJoinApplication.create({
        data: {
          cycleId: cycle.id,
          memberId,
          statusCode: 'joining',
          targetOrganizationIds: [organizationId],
          contributionNoticeProtocol: protocol,
        },
      });
      await prepareBatch(first);
      await posting.commitBatch(commitInput(first), actor, auditMeta);
      const second = await createPostingFixture({
        memberIds: [memberId],
        recognizedPoints: precisionBoundary ? 1.99 : 1,
        startOffsetMs: 86_400_000,
      });
      await prepareBatch(second);
      await posting.commitBatch(commitInput(second), actor, auditMeta);
      const crossing = await createPostingFixture({
        memberIds: [memberId],
        recognizedPoints: precisionBoundary ? 0.01 : 1,
        startOffsetMs: 2 * 86_400_000,
      });
      await prepareBatch(crossing);
      const eventKey = `team-join-contribution-met:${application.id}:5`;
      expect(
        await prisma.teamJoinContributionMilestone.count({
          where: { applicationId: application.id },
        }),
      ).toBe(0);
      expect(await prisma.notificationOutboxIntent.count({ where: { eventKey } })).toBe(0);
      return { application, crossing, memberId, eventKey };
    }

    it('准备不触发；4→5 正式入账一次，重放和已清理 outbox 不再登记', async () => {
      const f = await atFour();
      const input = commitInput(f.crossing);
      await posting.commitBatch(input, actor, auditMeta);
      const receipt = await prisma.teamJoinContributionMilestone.findUniqueOrThrow({
        where: { applicationId_threshold: { applicationId: f.application.id, threshold: 5 } },
      });
      expect(receipt).toMatchObject({
        memberId: f.memberId,
        postingBatchId: f.crossing.batchId,
        outcomeCode: 'notice_registered',
        beforePoints: new Prisma.Decimal(4),
        afterPoints: new Prisma.Decimal(5),
      });
      const intent = await prisma.notificationOutboxIntent.findUniqueOrThrow({
        where: { eventKey: f.eventKey },
      });
      expect(intent.id).toBe(receipt.intentId);
      expect(intent.id).toMatch(/^c[a-z0-9]{24}$/u);
      expect(intent.destinationRef).toBe(f.memberId);
      expect((await posting.commitBatch(input, actor, auditMeta)).replayed).toBe(true);
      const recipient = await createTestUser(app, { username: `milestone-recipient-${sequence}` });
      await prisma.user.update({ where: { id: recipient.id }, data: { memberId: f.memberId } });
      expect((await app.get(NotificationOutboxWorker).drainEventKey(f.eventKey)).succeeded).toBe(1);
      expect(
        await prisma.notificationOutboxIntent.findUnique({
          where: { eventKey: f.eventKey },
          select: { status: true },
        }),
      ).toEqual({ status: 'succeeded' });
      await prisma.notificationOutboxIntent.delete({ where: { id: intent.id } });
      await posting.commitBatch(input, actor, auditMeta);
      expect(await prisma.notificationOutboxIntent.count({ where: { eventKey: f.eventKey } })).toBe(
        0,
      );
      expect(
        await prisma.teamJoinContributionMilestone.findUnique({
          where: { id: receipt.id },
        }),
      ).toEqual(receipt);
      await expect(
        prisma.teamJoinContributionMilestone.update({
          where: { id: receipt.id },
          data: { afterPoints: 6 },
        }),
      ).rejects.toThrow('immutable contribution milestone fact');
      await expect(
        prisma.teamJoinContributionMilestone.delete({
          where: { id: receipt.id },
        }),
      ).rejects.toThrow('immutable contribution milestone fact');
      await expect(
        prisma.$executeRaw`TRUNCATE TABLE "TeamJoinContributionMilestone"`,
      ).rejects.toThrow('immutable contribution milestone fact');
    });

    it('4.99→5.00 使用既有 Decimal 积分核，不因浮点转换错过精确门槛', async () => {
      const f = await atFour(1, true);
      await posting.commitBatch(commitInput(f.crossing), actor, auditMeta);
      const fact = await prisma.teamJoinContributionMilestone.findFirstOrThrow({
        where: { applicationId: f.application.id },
      });
      expect(fact.beforePoints.toString()).toBe('4.99');
      expect(fact.afterPoints.toString()).toBe('5');
    });

    it.each(['source-anchor', 'invalid-outcome'] as const)(
      'DB %s 拒绝伪造事实，正式账与通知零部分生效',
      async (kind) => {
        const f = await atFour(null);
        jest
          .spyOn(app.get(ContributionMilestoneRecorder), 'recordAfter')
          .mockImplementationOnce(async (tx, batchId) => {
            const entry = await tx.participationLedgerEntry.findFirstOrThrow({
              where: {
                memberId: f.memberId,
                postingBatchId: kind === 'source-anchor' ? { not: batchId } : batchId,
              },
            });
            await tx.teamJoinContributionMilestone.create({
              data: {
                applicationId: f.application.id,
                memberId: f.memberId,
                cycleId: f.application.cycleId,
                cycleYear: 2020,
                threshold: 5,
                sourceEntryId: entry.id,
                postingBatchId: batchId,
                beforePoints: 4,
                afterPoints: 5,
                outcomeCode: kind === 'source-anchor' ? 'history_pending' : 'unknown',
                payloadVersion: 1,
              },
            });
          });
        const operation = posting.commitBatch(commitInput(f.crossing), actor, auditMeta);
        if (kind === 'source-anchor') {
          await expect(operation).rejects.toMatchObject({ code: 'P2003' });
        } else {
          await expect(operation).rejects.toThrow('team_join_contribution_milestone_shape');
        }
        await expectNothingTookEffect(f.crossing);
        expect(
          await prisma.teamJoinContributionMilestone.count({
            where: { applicationId: f.application.id },
          }),
        ).toBe(0);
      },
    );

    it('历史未知申请正常入账，只留待判定跨线事实；不能把旧申请改成新协议', async () => {
      const f = await atFour(null);
      await posting.commitBatch(commitInput(f.crossing), actor, auditMeta);
      const fact = await prisma.teamJoinContributionMilestone.findFirstOrThrow({
        where: { applicationId: f.application.id },
      });
      expect(fact).toMatchObject({
        outcomeCode: 'history_pending',
        intentId: null,
        payloadHash: null,
        beforePoints: new Prisma.Decimal(4),
        afterPoints: new Prisma.Decimal(5),
      });
      expect(await prisma.notificationOutboxIntent.count({ where: { eventKey: f.eventKey } })).toBe(
        0,
      );
      await expect(
        prisma.teamJoinApplication.update({
          where: { id: f.application.id },
          data: { contributionNoticeProtocol: 1 },
        }),
      ).rejects.toThrow('immutable application contribution notice protocol');
      expect(
        (
          await prisma.ledgerPostingBatch.findUniqueOrThrow({
            where: { id: f.crossing.batchId },
          })
        ).statusCode,
      ).toBe('committed');
    });

    it.each(['outbox', 'fact', 'audit', 'outer-step'] as const)(
      '%s 实际写入后故障，账本、事实、意图、审计整笔回滚',
      async (stage) => {
        const f = await atFour();
        const auditsBefore = await prisma.auditLog.count();
        const fault = new Error(`milestone-${stage}-failure`);
        if (stage === 'outbox') {
          const outbox = app.get(NotificationOutboxService);
          const original = outbox.enqueueMany.bind(outbox);
          jest.spyOn(outbox, 'enqueueMany').mockImplementationOnce(async (...args) => {
            await original(...args);
            throw fault;
          });
        } else if (stage === 'fact') {
          const recorder = app.get(ContributionMilestoneRecorder);
          const original = recorder.recordAfter.bind(recorder);
          jest.spyOn(recorder, 'recordAfter').mockImplementationOnce(async (...args) => {
            await original(...args);
            expect(
              await args[0].teamJoinContributionMilestone.count({
                where: { applicationId: f.application.id },
              }),
            ).toBe(1);
            throw fault;
          });
        } else if (stage === 'audit') {
          const original = auditRecorder.log.bind(auditRecorder);
          jest.spyOn(auditRecorder, 'log').mockImplementationOnce(async (...args) => {
            await original(...args);
            throw fault;
          });
        }
        const input = commitInput(f.crossing);
        const operation =
          stage === 'outer-step'
            ? runMemberLinearizedTransaction(prisma, async (tx) => {
                await posting.commitBatchWithin(tx, f.crossing.activityId, input, actor, auditMeta);
                throw fault;
              })
            : posting.commitBatch(input, actor, auditMeta);
        await expect(operation).rejects.toThrow(fault);
        await expectNothingTookEffect(f.crossing);
        expect(
          await prisma.teamJoinContributionMilestone.count({
            where: { applicationId: f.application.id },
          }),
        ).toBe(0);
        expect(
          await prisma.notificationOutboxIntent.count({ where: { eventKey: f.eventKey } }),
        ).toBe(0);
        expect(await prisma.auditLog.count()).toBe(auditsBefore);
      },
    );

    it('新协议遇到先存的同 key 意图不能吞掉冲突认证成功，整笔拒绝', async () => {
      const f = await atFour();
      const outbox = app.get(NotificationOutboxService);
      const original = outbox.enqueueMany.bind(outbox);
      jest.spyOn(outbox, 'enqueueMany').mockImplementationOnce(async (inputs, tx, ids) => {
        // A same-payload race still must fail: it is not this fresh logical intent.
        await original(inputs, tx);
        return original(inputs, tx, ids);
      });
      await expect(
        posting.commitBatch(commitInput(f.crossing), actor, auditMeta),
      ).rejects.toThrow();
      await expectNothingTookEffect(f.crossing);
      expect(
        await prisma.teamJoinContributionMilestone.count({
          where: { applicationId: f.application.id },
        }),
      ).toBe(0);
      expect(await prisma.notificationOutboxIntent.count({ where: { eventKey: f.eventKey } })).toBe(
        0,
      );
    });

    it('投递暂态失败沿原 intent 重试；收据不代表投递已成功', async () => {
      const f = await atFour();
      const recipient = await createTestUser(app, { username: `milestone-retry-${sequence}` });
      await prisma.user.update({ where: { id: recipient.id }, data: { memberId: f.memberId } });
      await posting.commitBatch(commitInput(f.crossing), actor, auditMeta);
      const stored = await prisma.notificationOutboxIntent.findUniqueOrThrow({
        where: { eventKey: f.eventKey },
      });
      jest
        .spyOn(app.get(NotificationOutboxHandlers), 'execute')
        .mockRejectedValueOnce(new Error('temporary delivery failure'));
      const delivery = app.get(NotificationOutboxWorker);
      expect((await delivery.drainEventKey(f.eventKey)).failed).toBe(1);
      expect(
        await prisma.notificationOutboxIntent.findUnique({
          where: { id: stored.id },
          select: { status: true, attempts: true },
        }),
      ).toEqual({ status: 'pending', attempts: 1 });
      await prisma.notificationOutboxIntent.update({
        where: { id: stored.id },
        data: { availableAt: new Date(0) },
      });
      expect((await delivery.drainEventKey(f.eventKey)).succeeded).toBe(1);
      expect((await delivery.drainEventKey(f.eventKey)).claimed).toBe(0);
      expect(
        await prisma.teamJoinContributionMilestone.count({
          where: { applicationId: f.application.id, intentId: stored.id },
        }),
      ).toBe(1);
    });
  });

  describe('AUD terminal ordinary settlement recovery', () => {
    // drainOnce claims the oldest eligible job in the entire database. The milestone
    // rollback case intentionally leaves a ready batch. Do not process it in this fixture.
    beforeEach(async () => {
      await resetDb(app);
      await seedPostingActor();
    });

    async function reviewedFixture(options: Parameters<typeof createPostingFixture>[0] = {}) {
      const fixture = await createPostingFixture({
        memberCount: 1,
        remainingDraft: true,
        ...options,
      });
      const final = await createTestUser(app, {
        username: `aud-tail-approver-${sequence}`,
        role: Role.SUPER_ADMIN,
      });
      const decision = await prisma.settlementReviewAction.create({
        data: {
          settlementVersionId: fixture.versionId,
          stageCode: 'final',
          actionCode: 'approve',
          actorUserId: final.id,
          actedAt: SEAL_AT,
          operationKey: `aud-tail-approve:${fixture.versionId}`,
        },
      });
      return { ...fixture, decision };
    }

    async function expectReopened(
      fixture: Awaited<ReturnType<typeof reviewedFixture>>,
      reason: RegExp,
    ) {
      const [run, version, batch, decisions] = await Promise.all([
        prisma.attendanceSettlementRun.findUniqueOrThrow({ where: { id: fixture.runId } }),
        prisma.attendanceSettlementVersion.findUniqueOrThrow({ where: { id: fixture.versionId } }),
        prisma.ledgerPostingBatch.findUniqueOrThrow({ where: { id: fixture.batchId } }),
        prisma.settlementReviewAction.findMany({
          where: { settlementVersionId: fixture.versionId },
        }),
      ]);
      expect(run).toMatchObject({
        statusCode: 'drafting',
        currentDraftVersion: 1,
        currentSubmittedVersion: 2,
      });
      expect(version).toMatchObject({
        statusCode: 'returned',
        returnFromStage: null,
        returnReason: expect.stringMatching(reason),
      });
      expect(batch).toMatchObject({ statusCode: 'failed', committedAt: null });
      expect(decisions).toEqual([fixture.decision]);
      expect(await ledgerQuery.listCommittedEntriesForActivity(fixture.activityId)).toEqual([]);
    }

    it('BE-010 closes terminal overlap with a recoverable return and leaves the committed ledger intact', async () => {
      const earlier = await createPostingFixture({ memberCount: 1 });
      await prepareBatch(earlier);
      await posting.commitBatch(commitInput(earlier), actor, auditMeta);
      const committed = await ledgerQuery.listCommittedEntriesForActivity(earlier.activityId);
      expect(committed.length).toBeGreaterThan(0);

      const overlap = await reviewedFixture({ memberIds: earlier.memberIds, recognizedPoints: 1 });
      await prepareBatch(overlap);
      await expectBiz(
        posting.commitBatch(commitInput(overlap), actor, auditMeta),
        BizCode.ATTENDANCE_TIME_OVERLAP,
      );
      await expectNothingTookEffect(overlap);

      // The ordinary browser trial already observed exactly this exhausted job after five attempts.
      // Reproduce the durable state to exercise the next real worker tick without waiting for backoff.
      await prisma.activityBatchJob.update({
        where: { operationKey: `${LEDGER_PREPARE_JOB_TYPE}:${overlap.batchId}` },
        data: {
          statusCode: 'dead',
          attempts: 5,
          lastErrorCode: `BizException:${BizCode.ATTENDANCE_TIME_OVERLAP.code}`,
          leaseOwner: null,
          leaseExpiresAt: null,
          completedAt: new Date(),
        },
      });
      const worker = new ActivityBatchWorker(
        prisma,
        preparation,
        app.get(LedgerReadyBatchCommitter),
        true,
      );
      await worker.drainOnce({ now: new Date() });

      await expectReopened(overlap, /出勤时段.*重叠/);
      expect(await ledgerQuery.listCommittedEntriesForActivity(earlier.activityId)).toEqual(
        committed,
      );
    });

    it.each([false, true])(
      'AUD-0258 returns late attendance and never publishes the stale approval (already prepared=%s)',
      async (prepared) => {
        const fixture = await reviewedFixture();
        if (prepared) await prepareBatch(fixture);
        // Isolate the activity-serialized revision movement made by attendance import.
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${fixture.activityId} FOR UPDATE`;
          await tx.activityEvidenceState.upsert({
            where: { activityId: fixture.activityId },
            create: { activityId: fixture.activityId, evidenceRevision: 1 },
            update: { evidenceRevision: { increment: 1 } },
          });
        });
        const committer = app.get(LedgerReadyBatchCommitter);
        if (prepared) {
          await expect(committer.commitReadyBatch(fixture.batchId)).rejects.toMatchObject({
            name: 'LEDGER_APPROVED_SNAPSHOT_CHANGED',
          });
          expect(await ledgerQuery.listCommittedEntriesForActivity(fixture.activityId)).toEqual([]);
        }
        const worker = new ActivityBatchWorker(prisma, preparation, committer, true);
        const now = new Date();
        await worker.drainOnce({ now });
        if (!prepared) await worker.drainOnce({ now: new Date(now.getTime() + 30_000) });
        await expectReopened(fixture, /重新封场/);
      },
    );

    it.each([false, true])(
      'AUD-0076 非出席非零已审结果明确退回，不发生成账（旧版已准备=%s）',
      async (prepared) => {
        const fixture = await reviewedFixture();
        if (prepared) await prepareBatch(fixture);
        await prisma.participantSettlementResultRevision.update({
          where: { id: fixture.resultRevisionIds[0] },
          data: { resultCode: 'early_departure_zero' },
        });
        const committer = app.get(LedgerReadyBatchCommitter);
        if (prepared) {
          await expectBiz(
            committer.commitReadyBatch(fixture.batchId),
            BizCode.SETTLEMENT_RESULT_TOTALS_INCONSISTENT,
          );
        }
        const worker = new ActivityBatchWorker(prisma, preparation, committer, true);
        const now = new Date();
        await worker.drainOnce({ now });
        await worker.drainOnce({ now: new Date(now.getTime() + 30_000) });
        await expectReopened(fixture, /非出席但仍计入时长或贡献分/);
        const job = await prisma.activityBatchJob.findUniqueOrThrow({
          where: { operationKey: `${LEDGER_PREPARE_JOB_TYPE}:${fixture.batchId}` },
        });
        expect(job).toMatchObject({
          statusCode: 'dead',
          lastErrorCode: 'LEDGER_RESULT_TOTALS_INCONSISTENT',
        });
      },
    );

    it('AUD-0257 returns a deterministic unsplittable service day without inventing a ledger date', async () => {
      const fixture = await reviewedFixture({ zeroResultByMemberIndex: { 0: 'absent' } });
      await prisma.participantSettlementResultRevision.update({
        where: { id: fixture.resultRevisionIds[0] },
        data: { resultCode: 'present', recognizedServiceHours: 1, calculatedServiceHours: 1 },
      });
      const worker = new ActivityBatchWorker(
        prisma,
        preparation,
        app.get(LedgerReadyBatchCommitter),
        true,
      );
      const now = new Date();
      await worker.drainOnce({ now });
      await worker.drainOnce({ now: new Date(now.getTime() + 30_000) });
      const job = await prisma.activityBatchJob.findUniqueOrThrow({
        where: { operationKey: `${LEDGER_PREPARE_JOB_TYPE}:${fixture.batchId}` },
      });
      expect(job).toMatchObject({
        statusCode: 'dead',
        lastErrorCode: 'LEDGER_PREPARE_DAY_SPLIT_UNRESOLVED',
        attempts: 1,
      });
      expect(
        await prisma.participationLedgerEntry.count({ where: { postingBatchId: fixture.batchId } }),
      ).toBe(0);
      await expectReopened(fixture, /无法归属到服务日/);
    });

    it('AUD-0257 recovers durable count mismatch without a second terminal approval', async () => {
      const fixture = await reviewedFixture();
      const job = await preparation.ensurePrepareJob(fixture.batchId);
      const item = await prisma.activityBatchJobItem.findFirstOrThrow({
        where: { jobId: job.jobId },
      });
      await preparation.prepareChunk(job.jobId, item.id);
      await prisma.ledgerPostingBatch.update({
        where: { id: fixture.batchId },
        data: { totalCount: { increment: 1 } },
      });
      expect((await preparation.finalize(job.jobId)).batchStatus).toBe('failed');
      const worker = new ActivityBatchWorker(
        prisma,
        preparation,
        app.get(LedgerReadyBatchCommitter),
        true,
      );
      await worker.drainOnce();
      await expectReopened(fixture, /准备数量/);
      // Another worker tick sees the retained failure but cannot reopen the same version again.
      await worker.drainOnce();
      await expectReopened(fixture, /准备数量/);
    });
  });

  describe('① 分块准备(§5.12)', () => {
    it('worker 用 SKIP LOCKED + lease 领活,准备完成后批次进 ready', async () => {
      const fixture = await createPostingFixture({ memberCount: 3 });

      const rounds = await worker.drainUntilIdle(10);
      expect(rounds[0].jobsEnqueued).toBeGreaterThanOrEqual(1);

      const batch = await prisma.ledgerPostingBatch.findUniqueOrThrow({
        where: { id: fixture.batchId },
        select: {
          statusCode: true,
          preparedCount: true,
          totalCount: true,
          preparedAt: true,
          baselineJsonHash: true,
          committedAt: true,
        },
      });
      expect(batch.statusCode).toBe('ready');
      // §5.12 ⑧「数量一致」。
      expect(batch.preparedCount).toBe(3);
      expect(batch.totalCount).toBe(3);
      expect(batch.preparedAt).not.toBeNull();
      expect(batch.baselineJsonHash).not.toBeNull();
      // 🔴 准备完成 ≠ 入账:committedAt 恒空。
      expect(batch.committedAt).toBeNull();

      // 任务与逐项进度都落了库(§3.27)。
      const job = await prisma.activityBatchJob.findUniqueOrThrow({
        where: { operationKey: `${LEDGER_PREPARE_JOB_TYPE}:${fixture.batchId}` },
        select: { statusCode: true, total: true, succeeded: true, leaseGeneration: true },
      });
      expect(job.statusCode).toBe('succeeded');
      expect(job.total).toBe(1);
      expect(job.succeeded).toBe(1);
      // 租约代际递增过 ⇒ 确实走了取活层,不是被谁直接调进去的。
      expect(job.leaseGeneration).toBeGreaterThanOrEqual(1);
    });

    it('§3.21 day rows 按北京日拆出,并写出 preparing 分录(每对两条)', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      await prepareBatch(fixture);

      const days = await prisma.participantSettlementDay.findMany({
        where: { resultRevisionId: { in: fixture.resultRevisionIds } },
        select: {
          memberId: true,
          ledgerDate: true,
          serviceHours: true,
          recognizedPoints: true,
          creditedPoints: true,
          cappedOutPoints: true,
        },
        orderBy: { memberId: 'asc' },
      });
      expect(days).toHaveLength(2);
      for (const day of days) {
        expect(day.ledgerDate.toISOString().slice(0, 10)).toBe(LEDGER_DATE);
        expect(Number(day.serviceHours)).toBe(4);
        expect(Number(day.recognizedPoints)).toBe(1.2);
        // 额度充足 ⇒ 全额计入,零截断。
        expect(Number(day.creditedPoints)).toBe(1.2);
        expect(Number(day.cappedOutPoints)).toBe(0);
      }

      const entries = await prisma.participationLedgerEntry.findMany({
        where: { postingBatchId: fixture.batchId },
        select: { entryTypeCode: true },
      });
      expect(entries).toHaveLength(4);
      expect(entries.filter((e) => e.entryTypeCode === 'service_credit')).toHaveLength(2);
      expect(entries.filter((e) => e.entryTypeCode === 'contribution_credit')).toHaveLength(2);
    });

    it('结果修订不是 draft ⇒ 拒绝准备(20079),不照着已入账的版本再记一遍', async () => {
      const fixture = await createPostingFixture({ memberCount: 1 });
      await prisma.participantSettlementResultRevision.updateMany({
        where: { settlementVersionId: fixture.versionId },
        data: { statusCode: 'committed' },
      });

      const { jobId } = await preparation.ensurePrepareJob(fixture.batchId);
      const item = await prisma.activityBatchJobItem.findFirstOrThrow({
        where: { jobId },
        select: { id: true },
      });
      await expectBiz(
        preparation.prepareChunk(jobId, item.id),
        BizCode.LEDGER_PREPARE_RESULT_REVISION_STATUS_INVALID,
      );
    });

    it('AUD-0076 已终审的非出席非零结果有服务段也不准备分录', async () => {
      const fixture = await createPostingFixture({ memberCount: 1 });
      await prisma.participantSettlementResultRevision.update({
        where: { id: fixture.resultRevisionIds[0] },
        data: { resultCode: 'absent' },
      });
      const { jobId } = await preparation.ensurePrepareJob(fixture.batchId);
      const item = await prisma.activityBatchJobItem.findFirstOrThrow({
        where: { jobId },
        select: { id: true },
      });
      const error = await preparation.prepareChunk(jobId, item.id).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect({
        code: error instanceof BizException ? error.biz.code : null,
        entries: await prisma.participationLedgerEntry.count({
          where: { postingBatchId: fixture.batchId },
        }),
      }).toEqual({ code: 20257, entries: 0 });
    });

    it('有认定值却一天都归不上 ⇒ 拒绝准备(20078),不猜一个日期', async () => {
      const fixture = await createPostingFixture({ memberCount: 1 });
      // 把唯一那条服务段作废 ⇒ 权重清零,而认定值仍是 1.2 分。
      await prisma.participantServiceSegmentRevision.updateMany({
        where: { participationIdentityId: { in: fixture.identityIds } },
        data: { resultCode: 'voided' },
      });

      const { jobId } = await preparation.ensurePrepareJob(fixture.batchId);
      const item = await prisma.activityBatchJobItem.findFirstOrThrow({
        where: { jobId },
        select: { id: true },
      });
      await expectBiz(
        preparation.prepareChunk(jobId, item.id),
        BizCode.LEDGER_PREPARE_DAY_SPLIT_UNRESOLVED,
      );
      await expect(
        prisma.participationLedgerEntry.count({ where: { postingBatchId: fixture.batchId } }),
      ).resolves.toBe(0);
    });
  });

  // =========================================================================
  // ② ⭐ §3.22 可见性:preparing 分录对读面不可见(**而库里确实有行**)
  // =========================================================================
  describe('⭐ ② preparing 分录不可见(§3.22)', () => {
    it('读面查不到,但直查表能查到 —— 证明"看不见"不是"没写"', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      await prepareBatch(fixture);

      // 直查:分录**真的在库里**。
      await expect(
        prisma.participationLedgerEntry.count({ where: { postingBatchId: fixture.batchId } }),
      ).resolves.toBe(4);
      // 读面:一行都看不到。
      await expect(
        ledgerQuery.listCommittedEntriesForActivity(fixture.activityId),
      ).resolves.toStrictEqual([]);
      await expect(
        ledgerQuery.listCommittedEntriesForMember(fixture.memberIds[0]),
      ).resolves.toStrictEqual([]);
      await expect(
        ledgerQuery.sumCommittedByDayForMember(fixture.memberIds[0]),
      ).resolves.toStrictEqual([]);
    });
  });

  // =========================================================================
  // ③ ⭐ §5.13 统一生效 + §5.13 ⑧ commit 前后各一次可见性读数
  // =========================================================================
  describe('⭐ ③ 统一生效(§5.13)', () => {
    it('commit 前不可见、commit 后可见;八项状态一次切换到位', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      await prepareBatch(fixture);

      // —— commit 前的读数 ——
      const before = await ledgerQuery.listCommittedEntriesForActivity(fixture.activityId);
      expect(before).toHaveLength(0);

      const result = await posting.commitBatch(commitInput(fixture), actor, auditMeta);

      // —— commit 后的读数 ——
      const after = await ledgerQuery.listCommittedEntriesForActivity(fixture.activityId);
      expect(after).toHaveLength(4);

      expect(result.batchStatus).toBe('committed');
      expect(result.runStatus).toBe('posted');
      expect(result.memberCount).toBe(2);
      expect(result.dayStateCount).toBe(2);
      expect(result.entryCount).toBe(4);
      expect(result.replayed).toBe(false);
      expect(
        await prisma.participationTimeLedgerManifest.count({
          where: { postingBatchId: fixture.batchId },
        }),
      ).toBe(0);

      // ① 批次 committed
      const batch = await prisma.ledgerPostingBatch.findUniqueOrThrow({
        where: { id: fixture.batchId },
        select: { statusCode: true, committedAt: true, committedByUserId: true },
      });
      expect(batch.statusCode).toBe('committed');
      expect(batch.committedAt).not.toBeNull();
      expect(batch.committedByUserId).toBe(actor.id);
      // ② run posted
      await expect(
        prisma.attendanceSettlementRun.findUniqueOrThrow({
          where: { id: fixture.runId },
          select: { statusCode: true, currentPostedVersion: true },
        }),
      ).resolves.toStrictEqual({ statusCode: 'posted', currentPostedVersion: 1 });
      // ③ result revisions committed
      await expect(
        prisma.participantSettlementResultRevision.count({
          where: { settlementVersionId: fixture.versionId, statusCode: 'committed' },
        }),
      ).resolves.toBe(2);
      // ④ segment revisions committed + 指回本批次
      const segments = await prisma.participantServiceSegmentRevision.findMany({
        where: { participationIdentityId: { in: fixture.identityIds } },
        select: { statusCode: true, effectiveBatchId: true },
      });
      expect(segments).toHaveLength(2);
      for (const segment of segments) {
        expect(segment.statusCode).toBe('committed');
        expect(segment.effectiveBatchId).toBe(fixture.batchId);
      }
      // ⑤ day-state 版本递增 + 日合计更新
      const dayStates = await prisma.memberContributionDayState.findMany({
        where: { memberId: { in: fixture.memberIds } },
        select: { version: true, committedCreditedPoints: true, latestBatchId: true },
      });
      expect(dayStates).toHaveLength(2);
      for (const state of dayStates) {
        expect(state.version).toBe(1);
        expect(Number(state.committedCreditedPoints)).toBe(1.2);
        expect(state.latestBatchId).toBe(fixture.batchId);
      }
      // ⑥ audit
      const audits = await prisma.auditLog.findMany({
        where: { resourceType: 'activity', resourceId: fixture.activityId },
        select: { context: true },
      });
      const commitAudit = audits.filter(
        (row) =>
          (row.context as { extra?: { operation?: string } } | null)?.extra?.operation ===
          'settlement-ledger-commit',
      );
      expect(commitAudit).toHaveLength(1);
      // ⑦ 通知 intent(同事务内)
      await expect(
        prisma.notificationOutboxIntent.count({
          where: { eventKey: `settlement-ledger-commit:${fixture.batchId}` },
        }),
      ).resolves.toBe(1);
      // ⑧ 🔴 本刀不产生 reversal(§3.23.5;goal DoD 15)
      await expect(prisma.ledgerEntryReversalClaim.count()).resolves.toBe(0);
      await expect(
        prisma.participationLedgerEntry.count({
          where: { entryTypeCode: { in: ['service_reversal', 'contribution_reversal'] } },
        }),
      ).resolves.toBe(0);
    });

    it('物化的日合计与"从分录求和"逐分相等 —— 两条路互为对拍', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      await prepareBatch(fixture);
      await posting.commitBatch(commitInput(fixture), actor, auditMeta);

      for (const memberId of fixture.memberIds) {
        const fromEntries = await ledgerQuery.sumCommittedByDayForMember(memberId);
        expect(fromEntries).toHaveLength(1);
        const state = await prisma.memberContributionDayState.findUniqueOrThrow({
          where: {
            memberId_ledgerDate: {
              memberId,
              ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
            },
          },
          select: { committedCreditedPoints: true },
        });
        expect(Number(state.committedCreditedPoints)).toBe(fromEntries[0].creditedPoints);
      }
    });

    it('重放:批次已 committed ⇒ 原样返回上一次的结论,不写第二遍', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      await prepareBatch(fixture);
      const first = await posting.commitBatch(commitInput(fixture), actor, auditMeta);
      const replay = await posting.commitBatch(commitInput(fixture), actor, auditMeta);

      expect(replay.replayed).toBe(true);
      expect(replay.batchStatus).toBe('committed');
      expect(replay.committedAt).toStrictEqual(first.committedAt);
      // day-state 只递增过一次。
      const states = await prisma.memberContributionDayState.findMany({
        where: { memberId: { in: fixture.memberIds } },
        select: { version: true, committedCreditedPoints: true },
      });
      for (const state of states) {
        expect(state.version).toBe(1);
        expect(Number(state.committedCreditedPoints)).toBe(1.2);
      }
    });

    it('AC-058 rejects a cross-activity service-time overlap inside the member commit lock', async () => {
      const first = await createPostingFixture({ memberCount: 1 });
      await prepareBatch(first);
      await posting.commitBatch(commitInput(first), actor, auditMeta);

      const overlapping = await createPostingFixture({
        memberIds: first.memberIds,
        recognizedPoints: 1,
      });
      await prepareBatch(overlapping);
      await expectBiz(
        posting.commitBatch(commitInput(overlapping), actor, auditMeta),
        BizCode.ATTENDANCE_TIME_OVERLAP,
      );
      await expectNothingTookEffect(overlapping);
    });

    it('matches the original overlap relation across status, NULL, interval and duplicate-identity cases', async () => {
      const candidate = await createPostingFixture({ memberCount: 1, sessionsPerMember: 2 });
      const existing = await createPostingFixture({
        memberIds: candidate.memberIds,
        sessionsPerMember: 2,
      });
      const other = await createPostingFixture({ memberCount: 1 });
      const identities = [...candidate.identityIds, ...existing.identityIds, ...other.identityIds];
      const segments = await prisma.participantServiceSegmentRevision.findMany({
        where: { participationIdentityId: { in: identities } },
        orderBy: { id: 'asc' },
      });
      const byIdentity = (identityId: string) => {
        const segment = segments.find((row) => row.participationIdentityId === identityId);
        if (!segment) throw new Error('missing overlap equivalence fixture segment');
        return segment;
      };
      const c = byIdentity(candidate.identityIds[0]);
      const c2 = byIdentity(candidate.identityIds[1]);
      const e = byIdentity(existing.identityIds[0]);
      const e2 = byIdentity(existing.identityIds[1]);
      const unrelated = byIdentity(other.identityIds[0]);
      const at = (hours: number) => new Date(SESSION_START.getTime() + hours * 3600_000);
      const cases: Array<{
        name: string;
        conflict: boolean;
        activityId?: string;
        extra?: 'candidate' | 'existing';
        changes?: Array<{ id: string; data: Prisma.ParticipantServiceSegmentRevisionUpdateInput }>;
      }> = [
        { name: 'empty candidate activity', conflict: false, activityId: 'no-such-activity' },
        { name: 'same member and overlapping activities', conflict: true },
        {
          name: 'no committed existing segment',
          conflict: false,
          changes: [{ id: e.id, data: { statusCode: 'draft' } }],
        },
        {
          name: 'different member only',
          conflict: false,
          changes: [
            { id: e.id, data: { statusCode: 'draft' } },
            { id: unrelated.id, data: { statusCode: 'committed' } },
          ],
        },
        {
          name: 'same activity only',
          conflict: false,
          changes: [
            { id: e.id, data: { statusCode: 'draft' } },
            { id: c2.id, data: { statusCode: 'committed', checkInAt: at(0), checkOutAt: at(2) } },
          ],
        },
        {
          name: 'candidate committed',
          conflict: false,
          changes: [{ id: c.id, data: { statusCode: 'committed' } }],
        },
        {
          name: 'candidate superseded',
          conflict: false,
          changes: [{ id: c.id, data: { statusCode: 'superseded' } }],
        },
        {
          name: 'existing superseded',
          conflict: false,
          changes: [{ id: e.id, data: { statusCode: 'superseded' } }],
        },
        ...(['voided', 'replaced', 'early_departure_zero', 'valid'] as const).flatMap(
          (resultCode) =>
            [c, e].map((segment) => ({
              name: `${segment.id === c.id ? 'candidate' : 'existing'} result ${resultCode}`,
              conflict: resultCode !== 'voided' && resultCode !== 'replaced',
              changes: [{ id: segment.id, data: { resultCode } }],
            })),
        ),
        ...[c, e].map((segment) => ({
          name: `${segment.id === c.id ? 'candidate' : 'existing'} open segment`,
          conflict: false,
          changes: [{ id: segment.id, data: { checkOutAt: null, serviceHours: null } }],
        })),
        ...[
          { name: 'left touch', start: -2, end: 0, conflict: false },
          { name: 'right touch', start: 2, end: 4, conflict: false },
          { name: 'left disjoint', start: -3, end: -1, conflict: false },
          { name: 'right disjoint', start: 3, end: 5, conflict: false },
          { name: 'left crossing', start: -1, end: 1, conflict: true },
          { name: 'right crossing', start: 1, end: 3, conflict: true },
          { name: 'existing contains candidate', start: -1, end: 3, conflict: true },
          { name: 'candidate contains existing', start: 0.5, end: 1.5, conflict: true },
          { name: 'zero length inside', start: 1, end: 1, conflict: true },
          { name: 'zero length at endpoint', start: 0, end: 0, conflict: false },
        ].flatMap(({ name, start, end, conflict }) =>
          [c, e].map((segment) => ({
            name: `${segment.id === c.id ? 'candidate' : 'existing'} ${name}`,
            conflict,
            changes: [
              {
                id: segment.id,
                data: {
                  checkInAt: at(start),
                  checkOutAt: at(end),
                  serviceHours: Math.max(0, end - start),
                },
              },
            ],
          })),
        ),
        {
          name: 'later existing identity conflicts',
          conflict: true,
          changes: [
            { id: e.id, data: { checkInAt: at(3), checkOutAt: at(5) } },
            { id: e2.id, data: { statusCode: 'committed', checkInAt: at(0), checkOutAt: at(2) } },
          ],
        },
        {
          name: 'later candidate identity conflicts',
          conflict: true,
          changes: [
            { id: c.id, data: { checkInAt: at(3), checkOutAt: at(5) } },
            { id: c2.id, data: { statusCode: 'draft', checkInAt: at(0), checkOutAt: at(2) } },
          ],
        },
        {
          name: 'later existing segment conflicts',
          conflict: true,
          extra: 'existing',
          changes: [{ id: e.id, data: { checkInAt: at(3), checkOutAt: at(5) } }],
        },
        {
          name: 'later candidate segment conflicts',
          conflict: true,
          extra: 'candidate',
          changes: [{ id: c.id, data: { checkInAt: at(3), checkOutAt: at(5) } }],
        },
      ];
      const rollback = new Error('rollback overlap equivalence matrix');
      await expect(
        prisma.$transaction(
          async (tx) => {
            for (const scenario of cases) {
              await tx.$executeRaw`SAVEPOINT overlap_case`;
              await tx.participantServiceSegmentRevision.updateMany({
                where: { id: { in: segments.map((row) => row.id) } },
                data: { statusCode: 'superseded' },
              });
              await tx.participantServiceSegmentRevision.update({
                where: { id: c.id },
                data: { statusCode: 'draft' },
              });
              await tx.participantServiceSegmentRevision.update({
                where: { id: e.id },
                data: { statusCode: 'committed' },
              });
              for (const change of scenario.changes ?? []) {
                await tx.participantServiceSegmentRevision.update({
                  where: { id: change.id },
                  data: change.data,
                });
              }
              if (scenario.extra) {
                const base = scenario.extra === 'candidate' ? c : e;
                await tx.participantServiceSegmentRevision.create({
                  data: {
                    participationIdentityId: base.participationIdentityId,
                    sourceCheckInEventId: base.sourceCheckInEventId,
                    segmentKey: 'overlap-extra',
                    revision: 0,
                    resultCode: base.resultCode,
                    checkInAt: base.checkInAt,
                    checkOutAt: base.checkOutAt,
                    serviceHours: base.serviceHours,
                    statusCode: scenario.extra === 'candidate' ? 'draft' : 'committed',
                  },
                });
              }
              const activityId = scenario.activityId ?? candidate.activityId;
              // Frozen pre-fix relation; the candidate is the actual service call below.
              const original = await tx.$queryRaw<Array<{ conflict: number }>>`
              SELECT 1 AS conflict
              FROM "ParticipantServiceSegmentRevision" existing
              JOIN "ActivityParticipationIdentity" existing_identity
                ON existing_identity.id = existing."participationIdentityId"
              JOIN "ActivityParticipationIdentity" candidate_identity
                ON candidate_identity."memberId" = existing_identity."memberId"
                  AND candidate_identity."activityId" = ${activityId}
              JOIN "ParticipantServiceSegmentRevision" candidate
                ON candidate."participationIdentityId" = candidate_identity.id
              WHERE existing_identity."activityId" <> ${activityId}
                AND existing."statusCode" = 'committed'
                AND existing."resultCode" NOT IN ('voided', 'replaced')
                AND existing."checkOutAt" IS NOT NULL
                AND candidate."statusCode" = 'draft'
                AND candidate."resultCode" NOT IN ('voided', 'replaced')
                AND candidate."checkOutAt" IS NOT NULL
                AND candidate."checkInAt" < existing."checkOutAt"
                AND existing."checkInAt" < candidate."checkOutAt"
              LIMIT 1
            `;
              expect({ name: scenario.name, conflict: original.length > 0 }).toEqual({
                name: scenario.name,
                conflict: scenario.conflict,
              });
              const snapshot = () =>
                tx.participantServiceSegmentRevision.findMany({
                  where: { participationIdentityId: { in: identities } },
                  orderBy: { id: 'asc' },
                });
              const before = await snapshot();
              const result = posting['assertNoCrossActivitySegmentOverlap'](tx, activityId);
              if (scenario.conflict)
                await expect(result).rejects.toMatchObject({
                  biz: BizCode.ATTENDANCE_TIME_OVERLAP,
                });
              else await expect(result).resolves.toBe(false);
              expect(await snapshot()).toEqual(before);
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT overlap_case`;
              await tx.$executeRaw`RELEASE SAVEPOINT overlap_case`;
            }
            console.info(`[ledger-overlap-equivalence] ${cases.length} cases passed`);
            throw rollback;
          },
          { timeout: 7_000 },
        ),
      ).rejects.toBe(rollback);
      expect(
        await prisma.participantServiceSegmentRevision.findMany({
          where: { participationIdentityId: { in: identities } },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(segments);
    });
  });

  // =========================================================================
  // ④ ⭐ §5.12 ⑦ 崩溃可重入:同一 item 重放两次,分录不翻倍
  // =========================================================================
  describe('⭐ ④ 崩溃可重入(§5.12 ⑦)', () => {
    it('把 item 打回 pending 再跑一次 ⇒ 分录、day rows 都不翻倍', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      const { jobId } = await preparation.ensurePrepareJob(fixture.batchId);
      const item = await prisma.activityBatchJobItem.findFirstOrThrow({
        where: { jobId },
        select: { id: true },
      });

      const first = await preparation.prepareChunk(jobId, item.id);
      expect(first.skipped).toBe(false);
      expect(first.entriesInserted).toBe(4);

      // 同一 item 直接重放(item 仍是 succeeded)⇒ 走跳过分支。
      const replaySkipped = await preparation.prepareChunk(jobId, item.id);
      expect(replaySkipped.skipped).toBe(true);

      // 更狠的一次:把 item 打回 pending —— 模拟"业务写成功但 item 状态没落地"。
      // 这时整块会**重新算一遍并重新写一遍**,靠 entryKey/operationKey 的单列 unique
      // + ON CONFLICT DO NOTHING 兜住。
      await prisma.activityBatchJobItem.update({
        where: { id: item.id },
        data: { statusCode: 'pending' },
      });
      const replayReRun = await preparation.prepareChunk(jobId, item.id);
      expect(replayReRun.skipped).toBe(false);
      expect(replayReRun.entriesInserted).toBe(0);

      await expect(
        prisma.participationLedgerEntry.count({ where: { postingBatchId: fixture.batchId } }),
      ).resolves.toBe(4);
      await expect(
        prisma.participantSettlementDay.count({
          where: { resultRevisionId: { in: fixture.resultRevisionIds } },
        }),
      ).resolves.toBe(2);
    });
  });

  // =========================================================================
  // ⑤ ⭐⭐ §5.13 ⑤⑥ baseline 比对 —— 本刀最核心的判据
  // =========================================================================
  describe('⭐⭐ ⑤ baseline 比对(§5.13 ⑤⑥)', () => {
    it('准备完成后有人动了某个 member/date 的 day-state ⇒ 20084,且**零部分生效**', async () => {
      const fixture = await createPostingFixture({ memberCount: 3 });
      await prepareBatch(fixture);

      // 从**另一条连接**(本事务之外)动一个人的 day-state:模拟另一场活动的批次
      // 在这中间生效过。三个人里**只动一个** —— 判据必须是"一条都没生效",
      // 而不是"大部分没生效"。
      await prisma.memberContributionDayState.upsert({
        where: {
          memberId_ledgerDate: {
            memberId: fixture.memberIds[1],
            ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
          },
        },
        create: {
          memberId: fixture.memberIds[1],
          ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
          version: 1,
          committedCreditedPoints: 0.5,
        },
        update: { version: { increment: 1 }, committedCreditedPoints: 0.5 },
      });

      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_BASELINE_CHANGED,
      );

      // 🔴 零部分生效:七项逐条。
      await expectNothingTookEffect(fixture);
      // 未被漂移的那两个人也**一分钱都没记**(这才是"零部分生效"而不是"大部分")。
      for (const memberId of [fixture.memberIds[0], fixture.memberIds[2]]) {
        const state = await prisma.memberContributionDayState.findUnique({
          where: {
            memberId_ledgerDate: {
              memberId,
              ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
            },
          },
          select: { version: true, committedCreditedPoints: true },
        });
        // 生效路径会为缺失的 day-state 建行 —— 回滚之后连那一行都不该留下。
        expect(state).toBeNull();
      }
    });

    it('基线明细被动过(摘要对不上)⇒ 20085,与"世界变了"分码', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      await prepareBatch(fixture);

      const job = await prisma.activityBatchJob.findUniqueOrThrow({
        where: { operationKey: `${LEDGER_PREPARE_JOB_TYPE}:${fixture.batchId}` },
        select: { id: true, payload: true },
      });
      const payload = job.payload as Record<string, unknown>;
      const baseline = { ...(payload[LEDGER_BASELINE_PAYLOAD_KEY] as Record<string, string>) };
      const firstKey = Object.keys(baseline)[0];
      baseline[firstKey] = ledgerBaselineValue(7, 250);
      await prisma.activityBatchJob.update({
        where: { id: job.id },
        data: { payload: { ...payload, [LEDGER_BASELINE_PAYLOAD_KEY]: baseline } },
      });

      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_BASELINE_DIGEST_MISMATCH,
      );
      await expectNothingTookEffect(fixture);
    });
  });

  // =========================================================================
  // ⑥ ⭐⭐ §3.24 日合计 0..3 —— 全仓唯一执行位
  // =========================================================================
  describe('⭐⭐ ⑥ 日合计 0..3(§3.24 末句)', () => {
    it('准备器**正确**时:同一人同一日两场共 4.0 分会被截成 3.0(正对照)', async () => {
      const fixture = await createPostingFixture({
        memberCount: 1,
        sessionsPerMember: 2,
        recognizedPoints: 2,
        recognizedHours: 2,
      });
      await prepareBatch(fixture);
      await posting.commitBatch(commitInput(fixture), actor, auditMeta);

      const state = await prisma.memberContributionDayState.findUniqueOrThrow({
        where: {
          memberId_ledgerDate: {
            memberId: fixture.memberIds[0],
            ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
          },
        },
        select: { committedCreditedPoints: true },
      });
      expect(Number(state.committedCreditedPoints)).toBe(3);

      const days = await prisma.participantSettlementDay.findMany({
        where: { resultRevisionId: { in: fixture.resultRevisionIds } },
        select: { creditedPoints: true, cappedOutPoints: true },
        orderBy: { sequenceStartAt: 'asc' },
      });
      // 先到的服务先拿额度:2.0 全额 + 1.0 计入 / 1.0 截掉。
      expect(days.map((row) => Number(row.creditedPoints)).sort()).toStrictEqual([1, 2]);
      expect(days.map((row) => Number(row.cappedOutPoints)).sort()).toStrictEqual([0, 1]);
    });

    it('⭐ 手工造一个"合计将超 3"的 ready 批次 ⇒ commit 被拒 20086,且零部分生效', async () => {
      const fixture = await createPostingFixture({
        memberCount: 1,
        sessionsPerMember: 2,
        recognizedPoints: 2,
        recognizedHours: 2,
      });
      // 两条都按"全额计入"造(= 准备器漏做日上限时会产出的形态):2.0 + 2.0 = 4.0 > 3。
      await craftReadyBatch(fixture, [
        {
          revisionIndex: 0,
          ledgerDate: LEDGER_DATE,
          serviceHours: 2,
          recognizedPoints: 2,
          creditedPoints: 2,
          cappedOutPoints: 0,
        },
        {
          revisionIndex: 1,
          ledgerDate: LEDGER_DATE,
          serviceHours: 2,
          recognizedPoints: 2,
          creditedPoints: 2,
          cappedOutPoints: 0,
        },
      ]);

      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_DAILY_CAP_EXCEEDED,
      );
      await expectNothingTookEffect(fixture);
    });

    it('⭐ 基线里已有 2.5 分、本批再来 1.0 分 ⇒ 合计 3.5 被拒(跨活动的那一半)', async () => {
      const fixture = await createPostingFixture({ memberCount: 1, recognizedPoints: 1 });
      // 先让这一天已经有 2.5 分(别的活动记的),再按"基线自洽"造批次。
      await prisma.memberContributionDayState.create({
        data: {
          memberId: fixture.memberIds[0],
          ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
          version: 3,
          committedCreditedPoints: 2.5,
        },
      });
      await craftReadyBatch(fixture, [
        {
          revisionIndex: 0,
          ledgerDate: LEDGER_DATE,
          serviceHours: 2,
          recognizedPoints: 1,
          creditedPoints: 1,
          cappedOutPoints: 0,
        },
      ]);

      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_DAILY_CAP_EXCEEDED,
      );
      await expectNothingTookEffect(fixture);
      // 既有的那 2.5 分一分没动。
      await expect(
        prisma.memberContributionDayState.findUniqueOrThrow({
          where: {
            memberId_ledgerDate: {
              memberId: fixture.memberIds[0],
              ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
            },
          },
          select: { version: true, committedCreditedPoints: true },
        }),
      ).resolves.toStrictEqual({ version: 3, committedCreditedPoints: expect.anything() });
    });
  });

  // =========================================================================
  // ⑥bis ⭐ 验收编号 AC-049 / AC-056 / AC-057(2026-08 补写)
  //
  // 三条合同原句各自对应下面一个 describe,**逐句拆成格**再写断言:
  //   AC-049「每个有效队员×场次都有且只有一个当前人员结果;缺席等零时长结果不进入有效服务明细。」
  //   AC-056「北京时间同日多活动认定超过 3 分时,最终计入恰好 3 分,并显示未计入部分和稳定分配顺序。」
  //   AC-057「跨北京时间零点的服务按两个自然日拆分并分别执行每日 3 分上限。」
  //
  // ⚠️ 本段**只新增**用例,既有断言一字未改;夹具新增的四个可选参数默认值
  //    (`startOffsetMs=0` / `segmentHours=2` / 两张覆盖表为空)使既有调用方的
  //    时刻与数值逐字保持原样。
  // =========================================================================
  describe('⭐ AC-049 每人每场恰一个当前结果 + 零时长结果不进有效服务明细', () => {
    it('缺席 / 早退零时长 ⇒ 零 day 行、零分录、读面查不到;出勤那位照常入账(正对照)', async () => {
      // 三个人同一场:0 号出勤 2.00 分,1 号缺席,2 号早退零时长。
      // 后两位**没有打卡也没有服务段** —— 这正是他们在真实链路上的形状。
      const fixture = await createPostingFixture({
        memberCount: 3,
        recognizedPoints: 2,
        recognizedHours: 4,
        zeroResultByMemberIndex: { 1: 'absent', 2: 'early_departure_zero' },
      });
      await prepareBatch(fixture);
      await posting.commitBatch(commitInput(fixture), actor, auditMeta);

      const [present, absent, earlyZero] = fixture.memberIds;

      // ① 正对照:出勤那位有 1 条 day 行 + 2 条分录(时长 / 贡献各一),日合计 2.00。
      //    没有这一格,下面的「零」可能只是整条链根本没跑起来。
      await expect(
        prisma.participantSettlementDay.count({ where: { memberId: present } }),
      ).resolves.toBe(1);
      await expect(
        prisma.participationLedgerEntry.count({ where: { memberId: present } }),
      ).resolves.toBe(2);
      const presentState = await prisma.memberContributionDayState.findUniqueOrThrow({
        where: {
          memberId_ledgerDate: {
            memberId: present,
            ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
          },
        },
        select: { committedCreditedPoints: true },
      });
      expect(Number(presentState.committedCreditedPoints)).toBe(2);

      // ② 零时长的两位:day 行、分录、day-state 三处**都**是零 —— 不是"记了 0",是"没记"。
      for (const memberId of [absent, earlyZero]) {
        await expect(prisma.participantSettlementDay.count({ where: { memberId } })).resolves.toBe(
          0,
        );
        await expect(prisma.participationLedgerEntry.count({ where: { memberId } })).resolves.toBe(
          0,
        );
        await expect(
          prisma.memberContributionDayState.count({ where: { memberId } }),
        ).resolves.toBe(0);
      }

      // ③ 读面(= 三个 participation-ledger 端点共用的那条已生效投影):只出现出勤那位。
      const visible = await ledgerQuery.listCommittedEntriesForActivity(fixture.activityId);
      expect([...new Set(visible.map((entry) => entry.memberId))]).toStrictEqual([present]);
      expect(visible.map((entry) => entry.entryTypeCode).sort()).toStrictEqual([
        'contribution_credit',
        'service_credit',
      ]);
    });

    it('「有且只有一个当前结果」是 DB 执行位:同版本同身份再插一条 ⇒ P2002', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });

      // 正向:两个身份各恰有 1 条结果行 —— "有且只有一个"当下成立。
      const perIdentity = await Promise.all(
        fixture.identityIds.map(async (identityId) =>
          prisma.participantSettlementResultRevision.count({
            where: { settlementVersionId: fixture.versionId, participationIdentityId: identityId },
          }),
        ),
      );
      expect(perIdentity).toStrictEqual([1, 1]);

      // 反向:再插第二条(哪怕 revision 号不同)当场被唯一索引咬住,
      // 而不是"多一条也无所谓、由后面某处取最新" —— 那正是账悄悄错的形状。
      const duplicate = prisma.participantSettlementResultRevision.create({
        data: {
          settlementVersionId: fixture.versionId,
          participationIdentityId: fixture.identityIds[0],
          revision: 1,
          resultCode: 'present',
          recognizedServiceHours: 1,
          recognizedContributionPoints: 1,
          calculatedServiceHours: 1,
          calculatedContributionPoints: 1,
          statusCode: 'draft',
        },
      });
      await expect(duplicate).rejects.toMatchObject({ code: 'P2002' });
    });
  });

  describe('⭐ AC-056 同一北京日跨活动:计入恰好 3 分 + 显示未计入部分 + 稳定分配顺序', () => {
    it('同日**两场不同活动**各认定 2.00 ⇒ 第二场只计 1.00、截掉 1.00,日合计恰好 3.00', async () => {
      const first = await createPostingFixture({
        memberCount: 1,
        recognizedPoints: 2,
        recognizedHours: 2,
      });
      await prepareBatch(first);
      await posting.commitBatch(commitInput(first), actor, auditMeta);

      // 同一队员、同一北京日、**另一个活动**;时间往后错 6 小时(07:00Z→09:00Z),
      // 仍在 UTC 16:00 日界之前 —— 错开是为了绕过跨活动服务时间重叠闸,
      // 让本条真正被测的那一维(日上限)单独暴露。
      const second = await createPostingFixture({
        memberIds: first.memberIds,
        recognizedPoints: 2,
        recognizedHours: 2,
        startOffsetMs: 6 * 3600_000,
      });
      expect(second.activityId).not.toBe(first.activityId);
      await prepareBatch(second);
      await posting.commitBatch(commitInput(second), actor, auditMeta);

      const memberId = first.memberIds[0];

      // ①「最终计入恰好 3 分」:day-state 停在 3.00,两次 commit 各推进一版。
      const dayState = await prisma.memberContributionDayState.findUniqueOrThrow({
        where: {
          memberId_ledgerDate: {
            memberId,
            ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
          },
        },
        select: { version: true, committedCreditedPoints: true },
      });
      expect(dayState.version).toBe(2);
      expect(Number(dayState.committedCreditedPoints)).toBe(3);

      // ② 反向对照:先到的那场**没有**被截 —— 证明判据不是"一律截成 3"。
      const firstDay = await prisma.participantSettlementDay.findFirstOrThrow({
        where: { resultRevisionId: { in: first.resultRevisionIds } },
        select: { recognizedPoints: true, creditedPoints: true, cappedOutPoints: true },
      });
      expect([
        Number(firstDay.recognizedPoints),
        Number(firstDay.creditedPoints),
        Number(firstDay.cappedOutPoints),
      ]).toStrictEqual([2, 2, 0]);

      // ③「显示未计入部分」:后到的那场认定 2.00 = 计入 1.00 + 未计入 1.00,
      //    并且这个数**在对外读面上真的看得见**(cappedOutPointsDelta,不是只躺在内部表里)。
      const secondDay = await prisma.participantSettlementDay.findFirstOrThrow({
        where: { resultRevisionId: { in: second.resultRevisionIds } },
        select: { recognizedPoints: true, creditedPoints: true, cappedOutPoints: true },
      });
      expect([
        Number(secondDay.recognizedPoints),
        Number(secondDay.creditedPoints),
        Number(secondDay.cappedOutPoints),
      ]).toStrictEqual([2, 1, 1]);

      const visible = await ledgerQuery.listCommittedEntriesForMember(memberId);
      const contribution = visible
        .filter((entry) => entry.entryTypeCode === 'contribution_credit')
        .map((entry) => ({
          activityId: entry.activityId,
          credited: entry.creditedPointsDelta,
          cappedOut: entry.cappedOutPointsDelta,
        }));
      expect(contribution).toEqual(
        expect.arrayContaining([
          { activityId: first.activityId, credited: 2, cappedOut: 0 },
          { activityId: second.activityId, credited: 1, cappedOut: 1 },
        ]),
      );
      expect(contribution).toHaveLength(2);
    });

    it('「稳定分配顺序」= 按 sequenceStartAt:早的那条先拿额度,与认定值大小无关', async () => {
      // 早的一场只认定 1.00、晚的一场认定 2.50(合计 3.50 > 3)。
      // ⭐ 顺序**反过来**会得到 [0.50/0.50, 2.50/0.00] —— 与下面断言的
      //    [1.00/0.00, 2.00/0.50] 完全不同 ⇒ 这条断言真的在测顺序,不是恒真。
      const fixture = await createPostingFixture({
        memberCount: 1,
        sessionsPerMember: 2,
        recognizedHours: 2,
        recognizedPointsBySession: [1, 2.5],
      });
      await prepareBatch(fixture);
      await posting.commitBatch(commitInput(fixture), actor, auditMeta);

      const days = await prisma.participantSettlementDay.findMany({
        where: { resultRevisionId: { in: fixture.resultRevisionIds } },
        select: {
          sequenceStartAt: true,
          recognizedPoints: true,
          creditedPoints: true,
          cappedOutPoints: true,
        },
        orderBy: { sequenceStartAt: 'asc' },
      });
      expect(
        days.map((row) => [
          Number(row.recognizedPoints),
          Number(row.creditedPoints),
          Number(row.cappedOutPoints),
        ]),
      ).toStrictEqual([
        [1, 1, 0],
        [2.5, 2, 0.5],
      ]);
      // 顺序键本身也钉住:第二条确实晚于第一条(否则上面的"早/晚"是空话)。
      expect(days[0].sequenceStartAt.getTime()).toBeLessThan(days[1].sequenceStartAt.getTime());
    });
  });

  describe('⭐ AC-057 跨北京零点:拆成两个自然日,且**每日各自**跑 3 分上限', () => {
    it('段 2020-03-01T15:00Z→03-02T03:00Z、认定 4.00 分 ⇒ 两日 0.33 / 3.00,合计计入 3.33', async () => {
      // 北京日界 = UTC 16:00。这段 12 小时里 1 小时落在 03-01、11 小时落在 03-02,
      // 认定值按毫秒权重拆成 0.33 / 3.67(最大余额法,逐日求和恒等于 4.00)。
      const fixture = await createPostingFixture({
        memberCount: 1,
        recognizedPoints: 4,
        recognizedHours: 12,
        startOffsetMs: 14 * 3600_000,
        segmentHours: 12,
      });
      await prepareBatch(fixture);
      await posting.commitBatch(commitInput(fixture), actor, auditMeta);

      const days = await prisma.$queryRaw<
        Array<{ ledgerDate: string; h: string; r: string; c: string; o: string }>
      >`
        SELECT to_char("ledgerDate", 'YYYY-MM-DD') AS "ledgerDate",
               "serviceHours"::text AS h, "recognizedPoints"::text AS r,
               "creditedPoints"::text AS c, "cappedOutPoints"::text AS o
        FROM "ParticipantSettlementDay"
        WHERE "memberId" = ${fixture.memberIds[0]}
        ORDER BY "ledgerDate" ASC
      `;

      // ①「按两个自然日拆分」:恰好两行,日期是相邻的两个北京自然日。
      expect(days.map((row) => row.ledgerDate)).toStrictEqual(['2020-03-01', '2020-03-02']);
      // 逐日求和恒等于认定总量(时长 1+11 = 12,贡献 0.33+3.67 = 4.00)。
      expect(days.map((row) => row.h)).toStrictEqual(['1.00', '11.00']);
      expect(days.map((row) => row.r)).toStrictEqual(['0.33', '3.67']);

      // ②「分别执行每日 3 分上限」——
      //   反向格:03-01 那天只有 0.33 分,**没有**被截(cappedOut = 0);
      //   边界格:03-02 那天恰好停在上限 3.00,余下的 0.67 进未计入。
      expect(days.map((row) => row.c)).toStrictEqual(['0.33', '3.00']);
      expect(days.map((row) => row.o)).toStrictEqual(['0.00', '0.67']);

      // ③ ⭐ 决定性的一格:两日**计入合计 = 3.33 > 3.00**。
      //    只有"按日分别设限"才可能出现这个数;若哪天有人把上限改成对整段服务的
      //    总量设限(或忘了拆日),这个和会被压回 3.00,本行当场变红。
      const creditedTotal = days.reduce((sum, row) => sum + Number(row.c), 0);
      expect(Number(creditedTotal.toFixed(2))).toBe(3.33);

      // ④ day-state 也是**两行**(每个北京自然日一行),不是合成一行。
      const states = await prisma.$queryRaw<Array<{ ledgerDate: string; credited: string }>>`
        SELECT to_char("ledgerDate", 'YYYY-MM-DD') AS "ledgerDate",
               "committedCreditedPoints"::text AS credited
        FROM "MemberContributionDayState"
        WHERE "memberId" = ${fixture.memberIds[0]}
        ORDER BY "ledgerDate" ASC
      `;
      expect(states).toStrictEqual([
        { ledgerDate: '2020-03-01', credited: '0.33' },
        { ledgerDate: '2020-03-02', credited: '3.00' },
      ]);
    });
  });

  // =========================================================================
  // ⑦ ⭐⭐ §5.13 ⑦ 原子切换:最后一步抛错 ⇒ 全部回滚
  // =========================================================================
  describe('⭐⭐ ⑦ 原子切换(§5.13 ⑦)', () => {
    it('让 audit 抛错 ⇒ 批次仍 ready、run 仍 posting、分录仍不可见、day-state 一行未动', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      await prepareBatch(fixture);

      jest.spyOn(auditRecorder, 'log').mockRejectedValueOnce(new Error('audit down'));

      await expect(posting.commitBatch(commitInput(fixture), actor, auditMeta)).rejects.toThrow(
        'audit down',
      );

      await expectNothingTookEffect(fixture);
      // 连"生效路径会补建的 day-state 行"都不该留下。
      await expect(
        prisma.memberContributionDayState.count({ where: { memberId: { in: fixture.memberIds } } }),
      ).resolves.toBe(0);
    });
  });

  // =========================================================================
  // ⑧ 状态闸:三条各判各的 + 一版本至多一个 committed 批次
  // =========================================================================
  describe('⑧ 状态闸(§5.13 前置)', () => {
    it('批次还在 preparing ⇒ 20080', async () => {
      const fixture = await createPostingFixture({ memberCount: 1 });
      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_BATCH_STATUS_INVALID,
      );
    });

    it('run 不在 posting ⇒ 20081', async () => {
      const fixture = await createPostingFixture({ memberCount: 1 });
      await prepareBatch(fixture);
      await prisma.attendanceSettlementRun.update({
        where: { id: fixture.runId },
        data: { statusCode: 'drafting' },
      });
      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_RUN_STATUS_INVALID,
      );
    });

    it('版本不是 approved ⇒ 20082', async () => {
      const fixture = await createPostingFixture({ memberCount: 1 });
      await prepareBatch(fixture);
      await prisma.attendanceSettlementVersion.update({
        where: { id: fixture.versionId },
        data: { statusCode: 'returned' },
      });
      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_VERSION_STATUS_INVALID,
      );
    });

    it('同一版本已有另一条 committed 批次 ⇒ 20083', async () => {
      const fixture = await createPostingFixture({ memberCount: 1 });
      await prepareBatch(fixture);
      await prisma.ledgerPostingBatch.create({
        data: {
          settlementRunId: fixture.runId,
          settlementVersionId: fixture.versionId,
          batchRevision: 99,
          statusCode: 'committed',
          requestKey: `other-committed-${fixture.batchId}`,
          totalCount: 1,
          committedAt: SEAL_AT,
        },
      });
      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_VERSION_ALREADY_POSTED,
      );
    });

    it('批次里混进 reversal 分录 ⇒ 20089(第六刀写 reversal 时这条会当场变红)', async () => {
      const fixture = await createPostingFixture({ memberCount: 1 });
      await prepareBatch(fixture);
      const existing = await prisma.participationLedgerEntry.findFirstOrThrow({
        where: { postingBatchId: fixture.batchId, entryTypeCode: 'contribution_credit' },
      });
      await prisma.participationLedgerEntry.create({
        data: {
          postingBatchId: fixture.batchId,
          entryKey: `${existing.entryKey}:reversal`,
          operationKey: `${existing.operationKey}:reversal`,
          memberId: existing.memberId,
          activityId: existing.activityId,
          sessionId: existing.sessionId,
          participationIdentityId: existing.participationIdentityId,
          resultRevisionId: existing.resultRevisionId,
          ledgerDate: existing.ledgerDate,
          entryTypeCode: 'contribution_reversal',
          serviceHoursDelta: 0,
          recognizedPointsDelta: -1.2,
          creditedPointsDelta: -1.2,
          cappedOutPointsDelta: 0,
          reversesEntryId: existing.id,
        },
      });
      await expectBiz(
        posting.commitBatch(commitInput(fixture), actor, auditMeta),
        BizCode.LEDGER_COMMIT_ENTRY_SET_MISMATCH,
      );
    });
  });

  // =========================================================================
  // ⑨ ⭐ 结构断言:§5.12 末句「准备阶段不持有一万人 member locks 长事务」
  // =========================================================================
  describe('⭐ ⑨ 准备路径零 advisory lock(§5.12 末句)', () => {
    it('准备侧源码里 `pg_advisory` 命中数 = 0;生效侧恰恰必须有', () => {
      const read = (relative: string): string =>
        readFileSync(join(__dirname, '..', '..', 'src', 'modules', 'activities', relative), 'utf8');

      // ⚠️ 必须**先剥注释再判**。初版直接 grep 全文,被这两个文件自己的文件头
      //    (逐字写着「零 `pg_advisory`」)打红 —— 那不是发现了违规,是仪器在读散文。
      //    剥掉块注释与整行 `//` 注释之后,剩下的才是"代码里有没有真的取锁"。
      const codeOnly = (source: string): string =>
        source
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .split('\n')
          .filter((line) => !/^\s*(\/\/|\*)/.test(line))
          .join('\n');

      // 正对照:仪器本身是好的 —— 这两个文件的**散文里**确实提到过这个词。
      expect(read('ledger-preparation.service.ts')).toMatch(/pg_advisory/);

      // 准备路径的两个文件:代码里一处 advisory 锁都不许有。
      expect(codeOnly(read('ledger-preparation.service.ts'))).not.toMatch(/pg_advisory/);
      expect(codeOnly(read('activity-batch.worker.ts'))).not.toMatch(/pg_advisory/);

      // 反向对照:生效路径**必须**取队员锁,否则这条断言就只是"两个文件恰好没写"。
      expect(codeOnly(read('ledger-posting.service.ts'))).toMatch(/lockMembersForWrite/);
      // 🔴 死线:不得新建 member+date advisory lock —— 全刀只允许经既有 util 取键。
      expect(codeOnly(read('ledger-posting.service.ts'))).not.toMatch(
        /pg_advisory_xact_lock\(hashtext/,
      );
      // 恒串行闸用的是**双参数**空间且与队员无关 —— 它在生效侧,不在准备侧。
      expect(codeOnly(read('ledger-commit-lock-budget.ts'))).toMatch(/pg_try_advisory_xact_lock/);
    });

    it('准备过程中数据库里确实没有本进程持有的队员 advisory 锁', async () => {
      const fixture = await createPostingFixture({ memberCount: 2 });
      await prepareBatch(fixture);
      // 准备已结束,任何事务级 advisory 锁都应随事务结束释放;这里只是正面确认
      // 没有遗留(若准备路径改成持锁长事务且忘了释放,这条会红)。
      const [row] = await prisma.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count
        FROM pg_locks
        WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      `;
      expect(row?.count ?? 0).toBe(0);
    });
  });

  describe('post-cutover E4-off ordinary posting', () => {
    beforeEach(async () => {
      await resetDb(app);
      await seedPostingActor();
      await prisma.activityTimeCutoverReceipt.create({
        data: {
          id: ACTIVITY_TIME_CUTOVER_RECEIPT_ID,
          operationKey: 'ordinary-posting-cutover',
          requestHash: '1'.repeat(64),
          evidenceBundleHash: '2'.repeat(64),
          deployedMainSha: '3'.repeat(40),
          contentHash: '0'.repeat(64),
          actorUserId: actor.id,
        },
      });
    });

    async function approvedFixture(options: Parameters<typeof createPostingFixture>[0] = {}) {
      const fixture = await createPostingFixture({
        recognizedHours: 1.16,
        memberCount: 1,
        remainingDraft: true,
        ...options,
      });
      const reviewer = await createTestUser(app, {
        username: `ordinary-final-reviewer-${sequence}`,
        role: Role.SUPER_ADMIN,
      });
      await prisma.settlementReviewAction.create({
        data: {
          settlementVersionId: fixture.versionId,
          stageCode: 'final',
          actionCode: 'approve',
          actorUserId: reviewer.id,
          actedAt: SEAL_AT,
          operationKey: `ordinary-approve:${fixture.versionId}`,
        },
      });
      return { ...fixture, reviewerId: reviewer.id };
    }

    async function expectRoot(fixture: PostingFixture, expectedActorId: string) {
      const manifest = await prisma.participationTimeLedgerManifest.findUniqueOrThrow({
        where: { postingBatchId: fixture.batchId },
        include: { timeRevision: { include: { buckets: true, sourceDraftTimeRevision: true } } },
      });
      expect(manifest).toMatchObject({
        settlementVersionId: fixture.versionId,
        expectedEntryCount: 4,
        recognizedSecondsTotal: 4176n,
        timeRevision: {
          settlementVersionId: fixture.versionId,
          createdByUserId: expectedActorId,
          kindCode: 'submitted',
          draftContentHash: 'a'.repeat(64),
          sourceCount: 0,
          sourceDraftTimeRevision: { settlementVersionId: fixture.versionId, kindCode: 'draft' },
        },
      });
      expect(manifest.timeRevision.buckets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ categoryCode: 'volunteer_service', recognizedSeconds: 4176 }),
          ...['training', 'organization', 'non_creditable'].map((categoryCode) =>
            expect.objectContaining({ categoryCode, recognizedSeconds: 0 }),
          ),
        ]),
      );
      expect(
        await prisma.participationTimeLedgerEntry.count({
          where: { manifestId: manifest.id },
        }),
      ).toBe(4);
      return manifest.id;
    }

    async function expectBinding(fixture: PostingFixture, manifestId: string) {
      expect(
        await prisma.participationTimeCutoverBinding.findMany({
          where: { postingBatchId: fixture.batchId },
        }),
      ).toMatchObject([
        { cutoverReceiptId: ACTIVITY_TIME_CUTOVER_RECEIPT_ID, rootManifestId: manifestId },
      ]);
    }

    it('prepares an approved legacy version and binds its classified root at commit', async () => {
      const fixture = await approvedFixture();
      await prepareBatch(fixture);
      const manifestId = await expectRoot(fixture, actor.id);
      expect(await prisma.participationTimeCutoverBinding.count()).toBe(0);
      const committer = app.get(LedgerReadyBatchCommitter);
      await expect(committer.commitReadyBatch(fixture.batchId)).resolves.toMatchObject({
        batchStatus: 'committed',
        replayed: false,
      });
      await expectBinding(fixture, manifestId);
      const official = await prisma.$transaction((tx) =>
        app
          .get(ParticipationTimeTruthQueryService)
          .readOfficialTotalsInTx(tx, { activityIds: [fixture.activityId] }),
      );
      expect(official?.totals).toEqual([
        {
          activityId: fixture.activityId,
          memberId: fixture.memberIds[0],
          eligibleSeconds: 4176,
        },
      ]);
    });

    it('repairs an already-ready batch atomically and binds exactly once across retries', async () => {
      const fixture = await approvedFixture();
      // Simulate an older preparation worker against the same live cutover constraints.
      const oldWorker = jest.spyOn(ordinaryTimeRoot, 'hasTimeCutover').mockResolvedValue(false);
      await prepareBatch(fixture);
      oldWorker.mockRestore();
      expect(
        await prisma.ledgerPostingBatch.findUnique({ where: { id: fixture.batchId } }),
      ).toMatchObject({ statusCode: 'ready' });
      expect(await prisma.activitySettlementTimeRevision.count()).toBe(0);
      expect(await prisma.participationTimeLedgerManifest.count()).toBe(0);

      const committer = app.get(LedgerReadyBatchCommitter);
      const autoCommit = new ActivityBatchWorker(prisma, preparation, committer, true);
      const failure = new Error('rollback after binding');
      const audit = jest.spyOn(auditRecorder, 'log').mockRejectedValueOnce(failure);
      await expect(autoCommit.drainOnce()).resolves.toMatchObject({
        batchStatus: 'ready',
        commitAttempted: true,
        commitErrorCode: 'Error',
      });
      audit.mockRestore();
      expect(await prisma.activitySettlementTimeRevision.count()).toBe(0);
      expect(await prisma.participationTimeLedgerManifest.count()).toBe(0);
      expect(await prisma.participationTimeCutoverBinding.count()).toBe(0);
      expect(
        await prisma.ledgerPostingBatch.findUnique({ where: { id: fixture.batchId } }),
      ).toMatchObject({ statusCode: 'ready' });

      const deferred = await prisma.activityBatchJob.findUniqueOrThrow({
        where: { operationKey: `${LEDGER_PREPARE_JOB_TYPE}:${fixture.batchId}` },
      });
      expect(deferred.statusCode).toBe('pending');
      await expect(autoCommit.drainOnce({ now: deferred.availableAt })).resolves.toMatchObject({
        batchStatus: 'committed',
        commitAttempted: true,
        commitErrorCode: null,
      });
      const manifestId = await expectRoot(fixture, fixture.reviewerId);
      await expect(committer.commitReadyBatch(fixture.batchId)).resolves.toMatchObject({
        batchStatus: 'committed',
        replayed: true,
      });
      expect(await prisma.activitySettlementTimeRevision.count()).toBe(2);
      await expectBinding(fixture, manifestId);
    });

    async function prepareTwoActivitiesForSameDay() {
      const first = await approvedFixture({ recognizedPoints: 2 });
      const second = await approvedFixture({
        memberIds: first.memberIds,
        recognizedPoints: 2,
        startOffsetMs: 3 * 60 * 60_000,
      });
      const unit = await prisma.organization.create({
        data: { name: '处理结算的正式组织', nodeTypeCode: 'group', parentId: organizationId },
      });
      await prisma.activity.updateMany({
        where: { id: { in: [first.activityId, second.activityId] } },
        data: { organizationId: unit.id },
      });
      const permission = await prisma.permission.upsert({
        where: { code: 'activity.settlement-final-review.record' },
        update: {},
        create: {
          code: 'activity.settlement-final-review.record',
          module: 'activity',
          action: 'record',
          resourceType: 'settlement-final-review',
        },
      });
      const reviewerRole = await prisma.rbacRole.create({
        data: { code: 'reprepare-final-reviewer', displayName: '结算终审' },
      });
      await prisma.rolePermission.create({
        data: { roleId: reviewerRole.id, permissionId: permission.id },
      });
      await prisma.roleBinding.create({
        data: {
          principalType: PrincipalType.USER,
          principalId: second.reviewerId,
          roleId: reviewerRole.id,
          scopeType: BindingScopeType.ORGANIZATION,
          scopeOrgId: unit.id,
        },
      });
      await prepareBatch(first);
      await prepareBatch(second);
      const committer = app.get(LedgerReadyBatchCommitter);
      await expect(committer.commitReadyBatch(first.batchId)).resolves.toMatchObject({
        batchStatus: 'committed',
      });
      await expect(committer.commitReadyBatch(second.batchId)).rejects.toMatchObject({
        biz: BizCode.LEDGER_COMMIT_BASELINE_CHANGED,
      });
      const oldJob = await prisma.activityBatchJob.findUniqueOrThrow({
        where: { operationKey: `${LEDGER_PREPARE_JOB_TYPE}:${second.batchId}` },
      });
      return { first, second, oldJob, committer };
    }

    it('reprepares a stale same-day batch under the original approval and never posts it twice', async () => {
      const { first, second, oldJob, committer } = await prepareTwoActivitiesForSameDay();
      const originalManifest = await prisma.participationTimeLedgerManifest.findUniqueOrThrow({
        where: { postingBatchId: second.batchId },
      });
      const autoCommit = new ActivityBatchWorker(prisma, preparation, committer, true);
      await expect(autoCommit.drainOnce()).resolves.toMatchObject({
        jobId: oldJob.id,
        batchStatus: 'failed',
        commitErrorCode: `BizException:${BizCode.LEDGER_COMMIT_BASELINE_CHANGED.code}`,
      });
      const [expired, replacement] = await prisma.ledgerPostingBatch.findMany({
        where: { settlementVersionId: second.versionId },
        orderBy: { batchRevision: 'asc' },
      });
      expect(expired).toMatchObject({
        id: second.batchId,
        statusCode: 'failed',
        batchRevision: 1,
        failureCount: 1,
      });
      expect(replacement).toMatchObject({
        statusCode: 'preparing',
        batchRevision: 2,
        preparedByUserId: second.reviewerId,
      });
      await expect(
        app.get(AppMyActivityBatchJobsService).detail(second.ownerMemberId, oldJob.id),
      ).resolves.toMatchObject({
        statusCode: 'dead',
        retryFailedAllowed: false,
        retryStateText: '本批次的日累计已变化，系统已创建新批次并将重新准备',
      });
      await expect(
        prisma.activityBatchJob.findUniqueOrThrow({ where: { id: oldJob.id } }),
      ).resolves.toMatchObject({
        payload: oldJob.payload,
        lastErrorCode: LEDGER_BASELINE_REPREPARED,
      });

      const now = new Date();
      await autoCommit.drainOnce({ now });
      await expect(
        autoCommit.drainOnce({ now: new Date(now.getTime() + 10) }),
      ).resolves.toMatchObject({
        batchStatus: 'committed',
        commitAttempted: true,
      });
      await expect(committer.commitReadyBatch(replacement.id)).resolves.toMatchObject({
        batchStatus: 'committed',
        replayed: true,
      });
      await expect(committer.commitReadyBatch(second.batchId)).rejects.toMatchObject({
        biz: BizCode.LEDGER_COMMIT_BATCH_STATUS_INVALID,
      });
      const balance = await prisma.memberContributionDayState.findUniqueOrThrow({
        where: {
          memberId_ledgerDate: {
            memberId: first.memberIds[0],
            ledgerDate: new Date(`${LEDGER_DATE}T00:00:00.000Z`),
          },
        },
      });
      expect(balance.committedCreditedPoints.toString()).toBe('3');
      const committedCredits = await prisma.participationLedgerEntry.findMany({
        where: {
          memberId: first.memberIds[0],
          postingBatch: { statusCode: 'committed' },
          entryTypeCode: 'contribution_credit',
        },
        orderBy: { creditedPointsDelta: 'desc' },
      });
      expect(
        committedCredits.map((entry) => [
          entry.postingBatchId,
          entry.creditedPointsDelta.toString(),
        ]),
      ).toEqual([
        [first.batchId, '2'],
        [replacement.id, '1'],
      ]);
      const newManifest = await prisma.participationTimeLedgerManifest.findUniqueOrThrow({
        where: { postingBatchId: replacement.id },
      });
      expect(newManifest.timeRevisionId).toBe(originalManifest.timeRevisionId);
      const official = await prisma.$transaction((tx) =>
        app.get(ParticipationTimeTruthQueryService).readOfficialTotalsInTx(tx, {
          activityIds: [first.activityId, second.activityId],
        }),
      );
      expect(official?.totals).toHaveLength(2);
      expect(official?.totals.map((row) => row.eligibleSeconds)).toEqual([4176, 4176]);
      expect(
        await prisma.auditLog.count({
          where: {
            resourceId: second.activityId,
            context: { path: ['extra', 'operation'], equals: 'settlement-ledger-reprepare' },
          },
        }),
      ).toBe(1);
    });

    it('does not reprepare after the approved evidence changes and returns the failed review immediately', async () => {
      const { second, oldJob, committer } = await prepareTwoActivitiesForSameDay();
      const autoCommit = new ActivityBatchWorker(prisma, preparation, committer, true);
      await prisma.activityEvidenceState.upsert({
        where: { activityId: second.activityId },
        create: { activityId: second.activityId, evidenceRevision: 1 },
        update: { evidenceRevision: { increment: 1 } },
      });

      // A changed approval now requires a fresh review before any baseline retry.
      await expect(autoCommit.drainOnce({ now: new Date() })).resolves.toMatchObject({
        jobId: oldJob.id,
        batchStatus: 'ready',
        commitErrorCode: 'LEDGER_APPROVED_SNAPSHOT_CHANGED',
      });
      await expect(
        prisma.activityBatchJob.findUniqueOrThrow({ where: { id: oldJob.id } }),
      ).resolves.toMatchObject({
        statusCode: 'dead',
        attempts: 1,
        lastErrorCode: 'LEDGER_APPROVED_SNAPSHOT_CHANGED',
        leaseOwner: null,
      });
      await expect(
        prisma.attendanceSettlementVersion.findUniqueOrThrow({ where: { id: second.versionId } }),
      ).resolves.toMatchObject({
        statusCode: 'returned',
        returnFromStage: null,
        returnReason: expect.stringContaining('重新封场'),
      });
      await expect(
        prisma.attendanceSettlementRun.findUniqueOrThrow({ where: { id: second.runId } }),
      ).resolves.toMatchObject({
        statusCode: 'drafting',
        currentPostedVersion: null,
      });
      expect(
        await prisma.ledgerPostingBatch.findMany({
          where: { settlementVersionId: second.versionId },
          select: { id: true, statusCode: true, committedAt: true },
        }),
      ).toEqual([{ id: second.batchId, statusCode: 'failed', committedAt: null }]);
      expect(await ledgerQuery.listCommittedEntriesForActivity(second.activityId)).toEqual([]);
      await expect(
        app.get(AppMyActivityBatchJobsService).detail(second.ownerMemberId, oldJob.id),
      ).resolves.toMatchObject({
        statusCode: 'dead',
        retryFailedAllowed: false,
        cancelAllowed: false,
      });
    });

    it('retains the exhausted baseline failure when the approved evidence is intact but the replacement limit is reached', async () => {
      const { second, oldJob, committer } = await prepareTwoActivitiesForSameDay();
      const autoCommit = new ActivityBatchWorker(prisma, preparation, committer, true);
      // Represent a chain of already spent replacements. The current job is still
      // eligible for all its retries. No changed evidence should pre-empt that path.
      const count = ACTIVITY_BATCH_MAX_ATTEMPTS;
      await prisma.ledgerPostingBatch.update({
        where: { id: second.batchId },
        data: { batchRevision: count },
      });
      const earlier: string[] = [];
      for (let i = 1; i < count; i++) {
        const row = await prisma.ledgerPostingBatch.create({
          data: {
            settlementRunId: second.runId,
            settlementVersionId: second.versionId,
            batchRevision: i,
            statusCode: 'failed',
            failedAt: SEAL_AT,
            failureCount: 1,
            totalCount: 1,
            requestKey:
              i === 1
                ? 'initial-attempt:' + second.versionId
                : 'ledger-baseline-reprepare:' + earlier[i - 2],
          },
        });
        earlier.push(row.id);
      }
      await prisma.ledgerPostingBatch.update({
        where: { id: second.batchId },
        data: { requestKey: 'ledger-baseline-reprepare:' + earlier[count - 2] },
      });
      const now = Date.now();
      for (let round = 0; round < ACTIVITY_BATCH_MAX_ATTEMPTS; round += 1) {
        await expect(
          autoCommit.drainOnce({
            now: new Date(now + round * (ACTIVITY_BATCH_RETRY_BACKOFF_MS + 1)),
          }),
        ).resolves.toMatchObject({
          jobId: oldJob.id,
          batchStatus: 'ready',
          commitErrorCode: `BizException:${BizCode.LEDGER_COMMIT_BASELINE_CHANGED.code}`,
        });
        const job = await prisma.activityBatchJob.findUniqueOrThrow({
          where: { id: oldJob.id },
          select: { availableAt: true, completedAt: true },
        });
        const tick = now + round * (ACTIVITY_BATCH_RETRY_BACKOFF_MS + 1);
        if (round < ACTIVITY_BATCH_MAX_ATTEMPTS - 1) {
          expect(job.completedAt).toBeNull();
          expect(job.availableAt.getTime()).toBe(tick + ACTIVITY_BATCH_RETRY_BACKOFF_MS);
        } else {
          expect(job.completedAt?.getTime()).toBe(tick);
        }
      }
      await expect(
        app.get(AppMyActivityBatchJobsService).detail(second.ownerMemberId, oldJob.id),
      ).resolves.toMatchObject({
        statusCode: 'dead',
        retryFailedAllowed: false,
        retryStateText: '本批次的日累计已变化且自动恢复未完成，请联系管理员',
      });
      await expect(
        prisma.activityBatchJob.findUniqueOrThrow({ where: { id: oldJob.id } }),
      ).resolves.toMatchObject({ lastErrorCode: LEDGER_BASELINE_EXPIRED });
      expect(
        await prisma.ledgerPostingBatch.count({
          where: { settlementVersionId: second.versionId, id: { notIn: earlier } },
        }),
      ).toBe(1);
      expect(
        await prisma.ledgerPostingBatch.count({ where: { settlementVersionId: second.versionId } }),
      ).toBe(count);
      await expectNothingTookEffect(second);
    });

    it('does not overwrite the requeued job when the prior commit lease has expired', async () => {
      const { second, oldJob, committer } = await prepareTwoActivitiesForSameDay();
      const oldWorker = new ActivityBatchWorker(prisma, preparation, committer, true);
      const recoveryWorker = new ActivityBatchWorker(prisma, preparation, committer, true);
      const now = new Date();
      const requeueAt = new Date(now.getTime() - 50);
      const requeue = recoveryWorker as unknown as {
        enqueuePreparingBatches(at: Date): Promise<number>;
      };
      const reprepare = committer.reprepareAfterBaselineDrift.bind(committer);
      const interleave = jest
        .spyOn(committer, 'reprepareAfterBaselineDrift')
        .mockImplementationOnce(async (command) => {
          expect(command.jobId).toBe(oldJob.id);
          // Let the other worker recover the durable "succeeded but ready" job,
          // then pause before it can claim a new generation.
          await prisma.activityBatchJob.update({
            where: { id: command.jobId },
            data: { leaseExpiresAt: new Date(requeueAt.getTime() - 1) },
          });
          await requeue.enqueuePreparingBatches(requeueAt);
          return reprepare(command);
        });
      try {
        await expect(oldWorker.drainOnce({ now })).resolves.toMatchObject({
          jobId: oldJob.id,
          batchStatus: 'ready',
        });
      } finally {
        interleave.mockRestore();
      }
      await expect(
        prisma.activityBatchJob.findUniqueOrThrow({ where: { id: oldJob.id } }),
      ).resolves.toMatchObject({
        statusCode: 'pending',
        availableAt: requeueAt,
        lastErrorCode: null,
      });
      expect(
        await prisma.ledgerPostingBatch.count({
          where: { settlementVersionId: second.versionId },
        }),
      ).toBe(1);

      await expect(recoveryWorker.drainOnce({ now })).resolves.toMatchObject({
        jobId: oldJob.id,
        batchStatus: 'failed',
      });
      await expect(
        prisma.activityBatchJob.findUniqueOrThrow({ where: { id: oldJob.id } }),
      ).resolves.toMatchObject({ statusCode: 'dead', lastErrorCode: LEDGER_BASELINE_REPREPARED });
      const replacement = await prisma.ledgerPostingBatch.findFirstOrThrow({
        where: { settlementVersionId: second.versionId, statusCode: 'preparing' },
      });
      await recoveryWorker.drainOnce();
      await recoveryWorker.drainOnce({ now: new Date(Date.now() + 100) });
      await expect(
        prisma.ledgerPostingBatch.findUniqueOrThrow({ where: { id: replacement.id } }),
      ).resolves.toMatchObject({ statusCode: 'committed' });
      expect(
        await prisma.ledgerPostingBatch.count({
          where: { settlementVersionId: second.versionId, statusCode: 'committed' },
        }),
      ).toBe(1);
    });

    it('rejects a ready batch whose frozen result has a blocker and rolls the repair back', async () => {
      const fixture = await approvedFixture();
      const oldWorker = jest.spyOn(ordinaryTimeRoot, 'hasTimeCutover').mockResolvedValue(false);
      await prepareBatch(fixture);
      oldWorker.mockRestore();
      await prisma.participantSettlementResultRevision.update({
        where: { id: fixture.resultRevisionIds[0] },
        data: { exceptionFlagsJson: { blockers: ['missing_rule'] } },
      });

      await expect(
        app.get(LedgerReadyBatchCommitter).commitReadyBatch(fixture.batchId),
      ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY });
      expect(
        await prisma.ledgerPostingBatch.findUnique({ where: { id: fixture.batchId } }),
      ).toMatchObject({ statusCode: 'ready' });
      expect(await prisma.activitySettlementTimeRevision.count()).toBe(0);
      expect(await prisma.participationTimeLedgerManifest.count()).toBe(0);
      expect(await prisma.participationTimeCutoverBinding.count()).toBe(0);
    });
  });
});
