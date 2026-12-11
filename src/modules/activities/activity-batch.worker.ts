import { HumanCorrectionItemAuthority } from './human-correction-item-authority';
import { ActivityTimeCorrectionBackgroundService } from './activity-time-correction-background.service';
import { HUMAN_CORRECTION_JOB_TYPE } from './correction-background-job';
import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import {
  ONSITE_BULK_PUNCH_JOB_ACTION,
  ONSITE_BULK_PUNCH_JOB_TYPE,
  AttendanceOnsiteBatchJobService,
  OnsiteBulkPunchLeaseLostError,
  type OnsiteBulkPunchLeaseFence,
} from '../attendances/attendance-onsite-batch-job.service';
import {
  ATTENDANCE_IMPORT_EXECUTE_ACTION,
  ATTENDANCE_IMPORT_EXECUTE_JOB_TYPE,
  AttendanceImportExecuteLeaseLostError,
  AttendanceImportPreviewService,
  type AttendanceImportExecuteLeaseFence,
} from '../attendances/attendance-import-preview.service';
import {
  ACTIVITY_RECONCILIATION_JOB_TYPE,
  ActivityReconciliationLeaseLostError,
  RegistrationReconciliationService,
  type ActivityReconciliationLeaseFence,
} from '../activity-registrations/registration-reconciliation.service';
import {
  LEDGER_BASELINE_EXPIRED,
  LEDGER_PREPARE_JOB_TYPE,
  LedgerPrepareLeaseLostError,
  LedgerPreparationService,
  type LedgerPrepareLeaseFence,
} from './ledger-preparation.service';
import { LedgerReadyBatchCommitter } from './ledger-ready-batch-committer.service';
import {
  LEDGER_APPROVED_SNAPSHOT_CHANGED,
  LEDGER_PREPARE_COUNT_MISMATCH,
  LEDGER_PREPARE_DAY_SPLIT_UNRESOLVED,
  LEDGER_RESULT_TOTALS_INCONSISTENT,
  LedgerPostingSnapshotDriftError,
} from './ledger-posting.service';
import {
  SettlementDraftBatchService,
  SettlementDraftLeaseLostError,
} from './settlement-draft-batch.service';
import {
  SETTLEMENT_DRAFT_GENERATE_JOB_ACTION,
  SETTLEMENT_DRAFT_GENERATE_JOB_TYPE,
} from './settlement-draft-dispatch.service';

import { ACTIVITY_BATCH_LEASE_MS } from './activity-batch-lease';

export { ACTIVITY_BATCH_LEASE_MS } from './activity-batch-lease';

export const ACTIVITY_BATCH_AUTO_COMMIT_ENABLED = Symbol('ACTIVITY_BATCH_AUTO_COMMIT_ENABLED');

// ===== 活动改造 v1.1 第 2 批第五刀:`ActivityBatchWorker`(合同 §3.27)=====
//
// §3.27 worker 协议逐字:「复用现有 PostgreSQL `SKIP LOCKED + lease/fencing` 模式,
// 在现有 worker 进程注册 ActivityBatchWorker,**不新增 cron 和外部队列**。」
//
// ## 与既有两个 worker 的形状对齐
//
// `notification-outbox` / `storage-consistency` 两条既有链路的取活方式被逐条镜像:
//   - `FOR UPDATE SKIP LOCKED` 取候选(多实例并行不互相阻塞);
//   - `leaseOwner + leaseGeneration + leaseExpiresAt` 三列构成**租约与围栏**;
//   - `attempts` 上限 + `availableAt` 退避;
//   - 每次真正写业务之前**重新校验围栏**(见 `LedgerPreparationService.prepareChunk`)。
//
// 🔴 **零新增基础设施**:没有 Redis、没有队列、没有新 cron(全仓 cron 终态仍恰 2)、
//    没有新进程。`ActivityBatchJob` 的五列 lease/fencing 是第 1 批第四刀建表时
//    就照既有两张表的形状留好的。
//
// ## 第 ⑧a 刀补齐进程注册与 ready 自动提交
//
// `ActivityBatchWorkerModule` 已被两个既有 worker application context import,两个入口
// 都把本类的 `run()` 与原循环并行启动。它仍没有 cron、Redis、外部 queue 或新进程。
//
// prepare 收口到 `ready` 后,本类只调用 `LedgerReadyBatchCommitter`；后者从
// `SettlementReviewAction(final/approve)` 取 actor,再调用第五刀唯一的 `commitBatch`。
// commit 失败仍保留 ready 批次和原 baseline；同一任务用尽重试后进入 dead。
//
// ## 本 worker 现认 `settlement_prepare`、`reconciliation` 与 B6 的受控 `bulk_proxy` / `import_execute` 任务
//
// `reconciliation` 只用于活动开始后的 canonical pending/waitlisted/invitation expiry。
// B6 的 bulk 以 `payload.action='onsite_bulk_punch'` 与既有结算草稿的 legacy `bulk_proxy`
// 严格区分；`import_execute` 只认 `payload.action='onsite_import_execute'`，preview 本身绝不被
// worker 领取。其余 export / notification_expand 仍无空壳分支。

/** 单个任务的最大尝试次数。用尽仍未成功 ⇒ `dead`,不再自动重试。 */
export const ACTIVITY_BATCH_MAX_ATTEMPTS = 5;

/** 失败重试退避(与既有 outbox 的固定退避同形,不引入指数退避这类新机制)。 */
export const ACTIVITY_BATCH_RETRY_BACKOFF_MS = 30_000;

/** 一次 `drainOnce` 最多为多少个 `preparing` 批次补建任务。 */
const ENQUEUE_SCAN_LIMIT = 20;

export interface ActivityBatchDrainResult {
  /** 本轮新建的后台任务数。 */
  jobsEnqueued: number;
  /** 本轮是否领到了任务(false = 队列空,调用方可以停)。 */
  jobClaimed: boolean;
  jobId: string | null;
  itemsProcessed: number;
  itemsSkipped: number;
  itemsFailed: number;
  /** 收口后的批次状态(未收口时 null)。 */
  batchStatus: string | null;
  /** 本轮是否进入过 ready → committed 自动提交。 */
  commitAttempted: boolean;
  /** 自动提交失败的脱敏错误类名;成功或未尝试为 null。 */
  commitErrorCode: string | null;
}

@Injectable()
export class ActivityBatchWorker implements OnApplicationShutdown, OnModuleDestroy {
  private readonly logger = new Logger(ActivityBatchWorker.name);
  private stopping = false;
  private wakeIdle: (() => void) | null = null;
  private activeRound: Promise<ActivityBatchDrainResult> | null = null;
  private shutdownPromise: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly preparation: LedgerPreparationService,
    private readonly committer: LedgerReadyBatchCommitter,
    @Inject(ACTIVITY_BATCH_AUTO_COMMIT_ENABLED)
    private readonly autoCommitEnabled: boolean,
    // HTTP application context 保留 worker probe，但不 import registration 的 worker-only
    // reconciliation handler；真实两个 worker context 由 ActivityBatchWorkerModule 提供它。
    @Optional() private readonly reconciliation?: RegistrationReconciliationService,
    // B6 只注入统一 PunchCommand 的 bulk handler；它不接管既有 settlement 的 `bulk_proxy`。
    @Optional() private readonly onsiteBulkPunches?: AttendanceOnsiteBatchJobService,
    // B6 import execute 复用同一个 ActivityBatchJob lease/fence，不允许直接从 controller 写 event。
    @Optional() private readonly importPreviews?: AttendanceImportPreviewService,
    @Optional() private readonly settlementDrafts?: SettlementDraftBatchService,
    @Optional() private readonly humanCorrections?: ActivityTimeCorrectionBackgroundService,
    @Optional() private readonly humanItems?: HumanCorrectionItemAuthority,
  ) {}

  /** A configured protected Human connection owns only that durable family.
   * The two existing process loops use the same selection via drainOnce; this
   * is not a caller/HTTP-selected test filter or a new scheduler/process. */
  get executionScope(): 'human-correction' | 'general' {
    return this.humanItems?.hasConnectionBinding ? 'human-correction' : 'general';
  }

  onApplicationShutdown(): Promise<void> {
    return this.stopAndDrain();
  }

  onModuleDestroy(): Promise<void> {
    return this.stopAndDrain();
  }

  /** 现有两个进程共同启动的守护循环；空队列时短轮询，不新增 cron / queue。 */
  async run(): Promise<void> {
    this.logger.log('activity batch worker started');
    while (!this.stopping) {
      try {
        this.activeRound = this.drainOnce();
        const result = await this.activeRound;
        if (!result.jobClaimed && result.jobsEnqueued === 0) await this.waitForNextPoll(500);
      } catch (error) {
        this.logger.warn(`activity batch drain failed error=${errorName(error)}`);
        await this.waitForNextPoll(500);
      } finally {
        this.activeRound = null;
      }
    }
  }

  /**
   * 跑一轮:补建任务 → 领一个任务 → 逐块处理 → 收口。
   *
   * `run()` 的每轮与测试显式调用都复用这里；本方法本身不睡眠,一次只做一轮。
   */
  async drainOnce(options: { now?: Date } = {}): Promise<ActivityBatchDrainResult> {
    const now = options.now ?? new Date();
    if (this.executionScope === 'human-correction') return this.drainHumanCorrection(now);
    await this.importPreviews?.expireInterruptedPreviews();
    // Preserve the existing settlement worker's two-round protocol: `ensurePrepareJob` stamps
    // `availableAt = now + 1ms` off **this** round's clock, so a job created here is claimed on
    // the next immediate round rather than this one.  (It used to rely on the database clock
    // landing after the application clock — an accident, not a protocol.)  Create reconciliation
    // jobs only after this round's claim, rather than letting a newly created expiry job steal
    // that deterministic first turn.
    const ledgerJobsEnqueued = await this.enqueuePreparingBatches(now);
    const claimed = await this.claimJob(now);
    const reconciliationJobsEnqueued =
      this.reconciliation === undefined
        ? 0
        : await this.reconciliation.enqueueDueActivityStartExpiryJobs(now);
    const jobsEnqueued = ledgerJobsEnqueued + reconciliationJobsEnqueued;
    if (claimed === null) {
      return {
        jobsEnqueued,
        jobClaimed: false,
        jobId: null,
        itemsProcessed: 0,
        itemsSkipped: 0,
        itemsFailed: 0,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: null,
      };
    }

    const fence: LedgerPrepareLeaseFence = {
      leaseOwner: claimed.leaseOwner,
      leaseGeneration: claimed.leaseGeneration,
    };
    if (
      claimed.jobTypeCode === SETTLEMENT_DRAFT_GENERATE_JOB_TYPE &&
      claimed.action === SETTLEMENT_DRAFT_GENERATE_JOB_ACTION
    ) {
      if (!this.settlementDrafts) throw new Error('SettlementDraftHandlerUnavailable');
      try {
        const result = await this.settlementDrafts.process({
          jobId: claimed.id,
          activityId: claimed.activityId,
          ...fence,
          maxAttempts: ACTIVITY_BATCH_MAX_ATTEMPTS,
          retryBackoffMs: ACTIVITY_BATCH_RETRY_BACKOFF_MS,
        });
        return {
          jobsEnqueued,
          jobClaimed: true,
          jobId: claimed.id,
          itemsProcessed: result.succeeded ? 1 : 0,
          itemsSkipped: 0,
          itemsFailed: result.succeeded ? 0 : 1,
          batchStatus: null,
          commitAttempted: false,
          commitErrorCode: null,
        };
      } catch (error) {
        if (!(error instanceof SettlementDraftLeaseLostError)) throw error;
        return {
          jobsEnqueued,
          jobClaimed: true,
          jobId: claimed.id,
          itemsProcessed: 0,
          itemsSkipped: 0,
          itemsFailed: 0,
          batchStatus: null,
          commitAttempted: false,
          commitErrorCode: null,
        };
      }
    }
    if (claimed.jobTypeCode === ACTIVITY_RECONCILIATION_JOB_TYPE) {
      return await this.processReconciliationJob(claimed, fence, now, jobsEnqueued);
    }
    if (claimed.jobTypeCode === ONSITE_BULK_PUNCH_JOB_TYPE) {
      return await this.processOnsiteBulkPunchJob(claimed, fence, now, jobsEnqueued);
    }
    if (claimed.jobTypeCode === ATTENDANCE_IMPORT_EXECUTE_JOB_TYPE) {
      return await this.processImportExecuteJob(claimed, fence, now, jobsEnqueued);
    }
    const items = await this.prisma.activityBatchJobItem.findMany({
      where: { jobId: claimed.id, statusCode: { not: 'succeeded' } },
      select: { id: true },
      orderBy: { itemKey: 'asc' },
    });

    let itemsProcessed = 0;
    let itemsSkipped = 0;
    let itemsFailed = 0;
    let terminalFailure: string | null = null;
    for (const item of items) {
      try {
        const result = await this.preparation.prepareChunk(claimed.id, item.id, fence);
        if (result.skipped) itemsSkipped += 1;
        else itemsProcessed += 1;
      } catch (error) {
        if (error instanceof LedgerPrepareLeaseLostError) {
          // 围栏失效 ⇒ 本轮整体作废,**不写任何收尾状态**(那是新持有者的事)。
          this.logger.warn(`activity batch job ${claimed.id} lease lost, aborting round`);
          return {
            jobsEnqueued,
            jobClaimed: true,
            jobId: claimed.id,
            itemsProcessed,
            itemsSkipped,
            itemsFailed,
            batchStatus: null,
            commitAttempted: false,
            commitErrorCode: null,
          };
        }
        itemsFailed += 1;
        if (
          error instanceof BizException &&
          error.biz === BizCode.LEDGER_PREPARE_DAY_SPLIT_UNRESOLVED
        ) {
          terminalFailure = LEDGER_PREPARE_DAY_SPLIT_UNRESOLVED;
        } else if (
          error instanceof BizException &&
          error.biz === BizCode.SETTLEMENT_RESULT_TOTALS_INCONSISTENT
        ) {
          terminalFailure = LEDGER_RESULT_TOTALS_INCONSISTENT;
        }
        await this.markItemFailed(item.id, fence, error);
        break;
      }
    }

    if (itemsFailed > 0) {
      await this.releaseForRetry(claimed.id, fence, claimed.attempts, now, terminalFailure);
      if (terminalFailure && this.autoCommitEnabled) {
        await this.tryReturnTerminalOrdinaryBatch(claimed);
      }
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed,
        itemsSkipped,
        itemsFailed,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: null,
      };
    }

    const finalized = await this.preparation.finalize(claimed.id, fence).catch((error: unknown) => {
      if (error instanceof LedgerPrepareLeaseLostError) return null;
      throw error;
    });
    if (finalized === null) {
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed,
        itemsSkipped,
        itemsFailed,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: null,
      };
    }
    if (finalized.batchStatus === 'failed' && this.autoCommitEnabled) {
      await this.tryReturnTerminalOrdinaryBatch(claimed);
    }
    if (finalized.batchStatus === 'ready' && this.autoCommitEnabled) {
      try {
        // `commitBatch` 会把成功的 settlement_prepare job 当作 baseline 明细真源。
        // 重试领取会把 job 暂时改成 processing,故调用统一生效协议前先恢复 succeeded;
        // lease 仍保留到 commit ack,崩溃后由下一轮的过期 lease 恢复器重新排队。
        if (!(await this.markReadyForCommit(claimed.id, fence))) {
          // 围栏已失效 ⇒ 新持有者接管,本轮**不写任何收尾状态、也不替它跑 commit**。
          this.logger.warn(`activity batch job ${claimed.id} lease lost before commit, aborting`);
          return {
            jobsEnqueued,
            jobClaimed: true,
            jobId: claimed.id,
            itemsProcessed,
            itemsSkipped,
            itemsFailed,
            batchStatus: null,
            commitAttempted: false,
            commitErrorCode: null,
          };
        }
        const committed = await this.committer.commitReadyBatch(finalized.postingBatchId);
        await this.markCommitSucceeded(claimed.id, fence);
        return {
          jobsEnqueued,
          jobClaimed: true,
          jobId: claimed.id,
          itemsProcessed,
          itemsSkipped,
          itemsFailed,
          batchStatus: committed.batchStatus,
          commitAttempted: true,
          commitErrorCode: null,
        };
      } catch (error) {
        // commitBatch has rolled back. Only verified day baseline drift can replace a batch.
        const baselineExpired =
          error instanceof BizException && error.biz === BizCode.LEDGER_COMMIT_BASELINE_CHANGED;
        const reprepared = baselineExpired
          ? await this.tryReprepareAfterBaselineDrift(finalized.postingBatchId, claimed.id, fence)
          : false;
        const inconsistentTotals =
          error instanceof BizException &&
          error.biz === BizCode.SETTLEMENT_RESULT_TOTALS_INCONSISTENT;
        const failureCode = baselineExpired
          ? LEDGER_BASELINE_EXPIRED
          : inconsistentTotals
            ? LEDGER_RESULT_TOTALS_INCONSISTENT
            : errorName(error);
        if (!reprepared) {
          const terminal = inconsistentTotals || error instanceof LedgerPostingSnapshotDriftError;
          await this.releaseCommitForRetry(
            claimed.id,
            fence,
            claimed.attempts,
            now,
            failureCode,
            terminal,
          );
          if (terminal) await this.tryReturnTerminalOrdinaryBatch(claimed);
        }
        this.logger.warn(
          `activity ledger auto commit deferred job=${claimed.id} error=${failureCode}`,
        );
        return {
          jobsEnqueued,
          jobClaimed: true,
          jobId: claimed.id,
          itemsProcessed,
          itemsSkipped,
          itemsFailed,
          batchStatus: reprepared ? 'failed' : finalized.batchStatus,
          commitAttempted: true,
          commitErrorCode: errorName(error),
        };
      }
    }
    if (finalized.batchStatus === 'committed' && this.autoCommitEnabled) {
      // commit 已成功、但上一任在 ack job 前崩溃时,过期 lease 会重领到这里。
      // 批次本身就是幂等真源,只需把同一 job 收口,绝不再次写账。
      await this.markCommitSucceeded(claimed.id, fence);
    }
    return {
      jobsEnqueued,
      jobClaimed: true,
      jobId: claimed.id,
      itemsProcessed,
      itemsSkipped,
      itemsFailed,
      batchStatus: finalized.batchStatus,
      commitAttempted: false,
      commitErrorCode: null,
    };
  }

  private async tryReturnTerminalOrdinaryBatch(job: {
    id: string;
    activityId: string;
  }): Promise<void> {
    try {
      await this.committer.returnTerminalOrdinaryBatch(job.id, job.activityId);
    } catch (error) {
      // Terminal jobs remain durable. A later worker tick can reopen after a transient failure.
      this.logger.warn(`activity ledger return deferred job=${job.id} error=${errorName(error)}`);
    }
  }

  private async tryReprepareAfterBaselineDrift(
    postingBatchId: string,
    jobId: string,
    fence: LedgerPrepareLeaseFence,
  ): Promise<boolean> {
    try {
      return await this.committer.reprepareAfterBaselineDrift({
        postingBatchId,
        jobId,
        ...fence,
        maxReplacements: ACTIVITY_BATCH_MAX_ATTEMPTS - 1,
      });
    } catch (error) {
      this.logger.warn(`activity ledger recovery deferred job=${jobId} error=${errorName(error)}`);
      return false;
    }
  }

  /**
   * 反复 `drainOnce` 直到队列空。**有界**(`maxRounds`),不是守护进程循环 ——
   * 没有定时器,也不会在没活干的时候空转。
   */
  async drainUntilIdle(maxRounds = 100): Promise<ActivityBatchDrainResult[]> {
    const rounds: ActivityBatchDrainResult[] = [];
    for (let index = 0; index < maxRounds; index += 1) {
      const result = await this.drainOnce();
      rounds.push(result);
      if (!result.jobClaimed && result.jobsEnqueued === 0) break;
    }
    return rounds;
  }

  /**
   * §5.12 的入口:给每个还没有准备任务的 `preparing` 批次补一条任务。
   *
   * 幂等靠 `ActivityBatchJob.operationKey` 单列 unique(`settlement_prepare:{batchId}`)——
   * 这里的 `none` 过滤只是省掉无谓的事务,不是正确性来源。
   */
  private async enqueuePreparingBatches(now: Date): Promise<number> {
    // commit 前已把准备 job 收成 succeeded,若进程在真正 commit / ack 前崩溃,
    // batch 会保持 ready。等原 lease 过期后把**同一 job**恢复 pending,不新建、不重算。
    if (this.autoCommitEnabled) {
      const terminal = await this.prisma.activityBatchJob.findMany({
        where: {
          jobTypeCode: LEDGER_PREPARE_JOB_TYPE,
          statusCode: { in: ['failed', 'dead'] },
          leaseOwner: null,
          lastErrorCode: {
            in: [
              LEDGER_PREPARE_COUNT_MISMATCH,
              LEDGER_PREPARE_DAY_SPLIT_UNRESOLVED,
              LEDGER_RESULT_TOTALS_INCONSISTENT,
              LEDGER_APPROVED_SNAPSHOT_CHANGED,
            ],
          },
          postingBatch: {
            statusCode: { in: ['preparing', 'ready', 'failed'] },
            settlementRun: { statusCode: 'posting' },
            settlementVersion: { statusCode: 'approved', contributionRegimeCode: 'legacy' },
            correctionApplied: { none: {} },
          },
        },
        select: { id: true, activityId: true },
        orderBy: { createdAt: 'asc' },
        take: ENQUEUE_SCAN_LIMIT,
      });
      for (const job of terminal) await this.tryReturnTerminalOrdinaryBatch(job);
      await this.prisma.activityBatchJob.updateMany({
        where: {
          jobTypeCode: LEDGER_PREPARE_JOB_TYPE,
          statusCode: 'succeeded',
          postingBatch: {
            statusCode: 'ready',
            correctionApplied: {
              none: {
                correctionRequest: {
                  OR: [
                    { requestedChangeJson: { path: ['schemaVersion'], equals: 2 } },
                    { requestedChangeJson: { path: ['schemaVersion'], equals: 3 } },
                  ],
                },
              },
            },
          },
          OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
        },
        data: {
          statusCode: 'pending',
          availableAt: now,
          completedAt: null,
        },
      });
    }
    const batches = await this.prisma.ledgerPostingBatch.findMany({
      where: {
        statusCode: 'preparing',
        correctionApplied: {
          none: {
            correctionRequest: {
              OR: [
                { requestedChangeJson: { path: ['schemaVersion'], equals: 2 } },
                { requestedChangeJson: { path: ['schemaVersion'], equals: 3 } },
              ],
            },
          },
        },
        batchJobs: { none: { jobTypeCode: LEDGER_PREPARE_JOB_TYPE } },
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: ENQUEUE_SCAN_LIMIT,
    });
    let enqueued = 0;
    for (const batch of batches) {
      try {
        await this.preparation.ensurePrepareJob(batch.id, { now });
        enqueued += 1;
      } catch (error) {
        // 批次刚被别的路径改走(退回作废 / 已被另一实例建过任务)是正常竞态,
        // 不该让整轮取活失败。
        this.logger.warn(
          `enqueue settlement prepare job failed batch=${batch.id} error=${errorName(error)}`,
        );
      }
    }
    return enqueued;
  }

  /**
   * `FOR UPDATE SKIP LOCKED` 取一个可跑的任务并盖上租约。
   *
   * 可取条件与既有 outbox 逐条同形:
   *   - 未开跑(`pending`)且 `availableAt` 已到;或
   *   - 跑了一半但**租约已过期**(`processing` + `leaseExpiresAt <= now`)—— 持有者已经死了。
   * `attempts` 用尽的任务不再取(由 `sweepDead` 收成 `dead`)。
   */
  private async claimJob(
    now: Date,
    humanOnly = false,
  ): Promise<{
    id: string;
    activityId: string;
    jobTypeCode: string;
    leaseOwner: string;
    leaseGeneration: number;
    attempts: number;
    action: string | null;
  } | null> {
    const leaseOwner = `activity-batch-worker:${randomUUID()}`;
    const leaseExpiresAt = new Date(now.getTime() + ACTIVITY_BATCH_LEASE_MS);

    return await this.prisma.$transaction(async (tx) => {
      if (humanOnly) {
        if (!this.humanItems) throw new Error('HumanCorrectionAuthorityUnavailable');
        await this.humanItems.assertCallerInTx(tx);
      } else await this.sweepDead(tx, now);

      const family = humanOnly
        ? Prisma.sql`"jobTypeCode" = ${HUMAN_CORRECTION_JOB_TYPE}`
        : Prisma.sql`
          "jobTypeCode" IN (${LEDGER_PREPARE_JOB_TYPE}, ${ACTIVITY_RECONCILIATION_JOB_TYPE})
          OR ("jobTypeCode" = ${ONSITE_BULK_PUNCH_JOB_TYPE} AND "payload"->>'action' = ${ONSITE_BULK_PUNCH_JOB_ACTION})
          OR ("jobTypeCode" = ${SETTLEMENT_DRAFT_GENERATE_JOB_TYPE}
            AND "payload"->>'action' = ${SETTLEMENT_DRAFT_GENERATE_JOB_ACTION} AND "payload"->>'executionMode' = 'async')
          OR ("jobTypeCode" = ${ATTENDANCE_IMPORT_EXECUTE_JOB_TYPE} AND "payload"->>'action' = ${ATTENDANCE_IMPORT_EXECUTE_ACTION})`;

      const candidates = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id
        FROM "ActivityBatchJob"
        WHERE (${family})
          AND NOT ("jobTypeCode" = ${LEDGER_PREPARE_JOB_TYPE}
            AND EXISTS (SELECT 1 FROM "CorrectionApplication" app
              JOIN "AttendanceCorrectionRequest" request ON request.id=app."correctionRequestId"
              WHERE app."newPostingBatchId" = "ActivityBatchJob"."postingBatchId"
                AND request."requestedChangeJson"->>'schemaVersion' IN ('2','3')))
          AND ("attempts" < ${ACTIVITY_BATCH_MAX_ATTEMPTS}
            OR "jobTypeCode" = ${HUMAN_CORRECTION_JOB_TYPE})
          AND (
            ("statusCode" = 'pending' AND "availableAt" <= ${now})
            OR ("statusCode" = 'processing'
                AND "leaseExpiresAt" IS NOT NULL
                AND "leaseExpiresAt" <= ${now})
          )
        -- Settlement keeps its established priority when both durable job families are due.  A
        -- reconciliation job created in the preceding round must not change ledger's observable
        -- prepare/commit turn order.
        ORDER BY
          CASE
            WHEN "jobTypeCode" = ${LEDGER_PREPARE_JOB_TYPE} THEN 0
            WHEN "jobTypeCode" = ${ACTIVITY_RECONCILIATION_JOB_TYPE} THEN 1
            ELSE 2
          END ASC,
          "availableAt" ASC,
          "createdAt" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      `);
      const candidate = candidates[0];
      if (candidate === undefined) return null;

      const updated = await tx.activityBatchJob.update({
        where: { id: candidate.id },
        data: {
          statusCode: 'processing',
          leaseOwner,
          leaseGeneration: { increment: 1 },
          leaseExpiresAt,
          attempts: { increment: 1 },
          startedAt: now,
          lastErrorCode: null,
        },
        select: {
          id: true,
          activityId: true,
          jobTypeCode: true,
          leaseGeneration: true,
          attempts: true,
          payload: true,
        },
      });
      if ((updated.jobTypeCode === HUMAN_CORRECTION_JOB_TYPE) !== humanOnly)
        throw new Error('ActivityBatchClaimScopeMismatch');
      return {
        id: updated.id,
        activityId: updated.activityId,
        jobTypeCode: updated.jobTypeCode,
        leaseOwner,
        leaseGeneration: updated.leaseGeneration,
        attempts: updated.attempts,
        action:
          updated.payload &&
          typeof updated.payload === 'object' &&
          !Array.isArray(updated.payload) &&
          typeof updated.payload.action === 'string'
            ? updated.payload.action
            : null,
      };
    });
  }

  /** Human acceptance already created Job+protected Item atomically. It needs
   * neither ledger job synthesis, unrelated expiry scans nor another family's
   * dead sweep. Original lease recovery, identity qualification and the whole
   * Human marker/authorization/native commit/reconciliation handler remain. */
  private async drainHumanCorrection(now: Date): Promise<ActivityBatchDrainResult> {
    if (!this.humanCorrections || !this.humanItems?.hasConnectionBinding)
      throw new Error('HumanCorrectionHandlerUnavailable');
    this.humanItems.assertClient(this.prisma);
    const claimed = await this.claimJob(now, true);
    const empty: ActivityBatchDrainResult = {
      jobsEnqueued: 0,
      jobClaimed: false,
      jobId: null,
      itemsProcessed: 0,
      itemsSkipped: 0,
      itemsFailed: 0,
      batchStatus: null,
      commitAttempted: false,
      commitErrorCode: null,
    };
    if (claimed === null) return empty;
    const applied = await this.humanCorrections.process({
      jobId: claimed.id,
      activityId: claimed.activityId,
      leaseOwner: claimed.leaseOwner,
      leaseGeneration: claimed.leaseGeneration,
    });
    return {
      ...empty,
      jobClaimed: true,
      jobId: claimed.id,
      itemsProcessed: applied ? 1 : 0,
      batchStatus: applied ? 'committed' : null,
    };
  }

  /**
   * 租约到期但尝试次数已用尽 ⇒ 原子标 `dead`。
   *
   * 与既有 outbox 同一理由:不这么做的话,一个"已经试到上限"的任务会永远卡在
   * `processing` + 过期租约上,既不被取走也不被判死,运维看不出它已经放弃了。
   */
  private async sweepDead(tx: Prisma.TransactionClient, now: Date): Promise<void> {
    // Expired final attempts must finish the item as well, so the existing retry endpoint works.
    const draftSweep = Prisma.sql`
      WITH expired AS (
        UPDATE "ActivityBatchJob" SET "statusCode" = 'dead', "failed" = 1,
          "succeeded" = 0, "skipped" = 0, "completedAt" = ${now},
          "leaseOwner" = NULL, "leaseExpiresAt" = NULL, "lastErrorCode" = 'DraftJobAttemptsExhausted'
        WHERE "jobTypeCode" = ${SETTLEMENT_DRAFT_GENERATE_JOB_TYPE}
          AND "payload"->>'action' = ${SETTLEMENT_DRAFT_GENERATE_JOB_ACTION}
          AND "payload"->>'executionMode' = 'async'
          AND "statusCode" = 'processing' AND "attempts" >= ${ACTIVITY_BATCH_MAX_ATTEMPTS}
          AND "leaseExpiresAt" <= ${now} RETURNING id
      ) UPDATE "ActivityBatchJobItem" SET "statusCode" = 'failed',
        "lastErrorCode" = 'DraftJobAttemptsExhausted', "safeMessage" = '草稿生成重试次数已用尽'
        WHERE "jobId" IN (SELECT id FROM expired) AND "itemKey" = 'generate' AND "statusCode" <> 'succeeded'
    `;
    if (this.humanItems?.hasConnectionBinding) {
      await this.humanItems.sweepDraftGenerateDeadInTx(
        this.prisma,
        tx,
        now,
        ACTIVITY_BATCH_MAX_ATTEMPTS,
        draftSweep,
      );
    } else {
      // Existing seven-family permissions, never an admin fallback for Human.
      await tx.$executeRaw(Prisma.sql`
      WITH expired AS (
        UPDATE "ActivityBatchJob" SET "statusCode" = 'dead', "failed" = 1,
          "succeeded" = 0, "skipped" = 0, "completedAt" = ${now},
          "leaseOwner" = NULL, "leaseExpiresAt" = NULL, "lastErrorCode" = 'DraftJobAttemptsExhausted'
        WHERE "jobTypeCode" = ${SETTLEMENT_DRAFT_GENERATE_JOB_TYPE}
          AND "payload"->>'action' = ${SETTLEMENT_DRAFT_GENERATE_JOB_ACTION}
          AND "payload"->>'executionMode' = 'async'
          AND "statusCode" = 'processing' AND "attempts" >= ${ACTIVITY_BATCH_MAX_ATTEMPTS}
          AND "leaseExpiresAt" <= ${now} RETURNING id
      ) UPDATE "ActivityBatchJobItem" SET "statusCode" = 'failed',
        "lastErrorCode" = 'DraftJobAttemptsExhausted', "safeMessage" = '草稿生成重试次数已用尽'
        WHERE "jobId" IN (SELECT id FROM expired) AND "itemKey" = 'generate' AND "statusCode" <> 'succeeded'
    `);
    }
    for (const [jobTypeCode, lastErrorCode] of [
      [LEDGER_PREPARE_JOB_TYPE, 'LEDGER_PREPARE_MAX_ATTEMPTS_EXHAUSTED'],
      [ACTIVITY_RECONCILIATION_JOB_TYPE, 'ACTIVITY_RECONCILIATION_MAX_ATTEMPTS_EXHAUSTED'],
    ] as const) {
      await tx.activityBatchJob.updateMany({
        where: {
          jobTypeCode,
          attempts: { gte: ACTIVITY_BATCH_MAX_ATTEMPTS },
          OR: [
            { statusCode: 'pending' },
            { statusCode: 'processing', leaseExpiresAt: { not: null, lte: now } },
          ],
        },
        data: {
          statusCode: 'dead',
          completedAt: now,
          leaseOwner: null,
          leaseExpiresAt: null,
          lastErrorCode,
        },
      });
    }
    await tx.$executeRaw(Prisma.sql`
      UPDATE "ActivityBatchJob"
      SET
        "statusCode" = 'dead',
        "completedAt" = ${now},
        "leaseOwner" = NULL,
        "leaseExpiresAt" = NULL,
        "lastErrorCode" = 'ONSITE_BULK_PUNCH_MAX_ATTEMPTS_EXHAUSTED'
      WHERE "jobTypeCode" = ${ONSITE_BULK_PUNCH_JOB_TYPE}
        AND "payload"->>'action' = ${ONSITE_BULK_PUNCH_JOB_ACTION}
        AND "statusCode" = 'processing'
        AND "attempts" >= ${ACTIVITY_BATCH_MAX_ATTEMPTS}
        AND "leaseExpiresAt" IS NOT NULL
        AND "leaseExpiresAt" <= ${now}
    `);
    await tx.$executeRaw(Prisma.sql`
      UPDATE "ActivityBatchJob"
      SET
        "statusCode" = 'dead',
        "completedAt" = ${now},
        "leaseOwner" = NULL,
        "leaseExpiresAt" = NULL,
        "lastErrorCode" = 'ATTENDANCE_IMPORT_EXECUTE_MAX_ATTEMPTS_EXHAUSTED'
      WHERE "jobTypeCode" = ${ATTENDANCE_IMPORT_EXECUTE_JOB_TYPE}
        AND "payload"->>'action' = ${ATTENDANCE_IMPORT_EXECUTE_ACTION}
        AND "statusCode" = 'processing'
        AND "attempts" >= ${ACTIVITY_BATCH_MAX_ATTEMPTS}
        AND "leaseExpiresAt" IS NOT NULL
        AND "leaseExpiresAt" <= ${now}
    `);
  }

  private async processOnsiteBulkPunchJob(
    claimed: {
      id: string;
      activityId: string;
      leaseOwner: string;
      leaseGeneration: number;
    },
    fence: OnsiteBulkPunchLeaseFence,
    now: Date,
    jobsEnqueued: number,
  ): Promise<ActivityBatchDrainResult> {
    if (this.onsiteBulkPunches === undefined) {
      await this.releaseOnsiteBulkForRetry(
        claimed.id,
        fence,
        now,
        new Error('AttendanceOnsiteBatchJobHandlerUnavailable'),
      );
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed: 0,
        itemsSkipped: 0,
        itemsFailed: 1,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: 'AttendanceOnsiteBatchJobHandlerUnavailable',
      };
    }
    try {
      const result = await this.onsiteBulkPunches.processBulkPunchJob({
        jobId: claimed.id,
        activityId: claimed.activityId,
        fence,
      });
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed: result.itemsProcessed,
        itemsSkipped: result.itemsSkipped,
        itemsFailed: result.itemsFailed,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: null,
      };
    } catch (error) {
      if (error instanceof OnsiteBulkPunchLeaseLostError) {
        this.logger.warn(`onsite bulk punch job ${claimed.id} lease lost, aborting round`);
        return {
          jobsEnqueued,
          jobClaimed: true,
          jobId: claimed.id,
          itemsProcessed: 0,
          itemsSkipped: 0,
          itemsFailed: 0,
          batchStatus: null,
          commitAttempted: false,
          commitErrorCode: null,
        };
      }
      await this.releaseOnsiteBulkForRetry(claimed.id, fence, now, error);
      this.logger.warn(`onsite bulk punch deferred job=${claimed.id} error=${errorName(error)}`);
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed: 0,
        itemsSkipped: 0,
        itemsFailed: 1,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: errorName(error),
      };
    }
  }

  private async processImportExecuteJob(
    claimed: {
      id: string;
      activityId: string;
      leaseOwner: string;
      leaseGeneration: number;
    },
    fence: AttendanceImportExecuteLeaseFence,
    now: Date,
    jobsEnqueued: number,
  ): Promise<ActivityBatchDrainResult> {
    if (this.importPreviews === undefined) {
      await this.releaseImportExecuteForRetry(
        claimed.id,
        fence,
        now,
        new Error('AttendanceImportExecuteHandlerUnavailable'),
      );
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed: 0,
        itemsSkipped: 0,
        itemsFailed: 1,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: 'AttendanceImportExecuteHandlerUnavailable',
      };
    }
    try {
      const result = await this.importPreviews.processImportExecuteJob({
        jobId: claimed.id,
        activityId: claimed.activityId,
        fence,
      });
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed: result.itemsProcessed,
        itemsSkipped: result.itemsSkipped,
        itemsFailed: result.itemsFailed,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: null,
      };
    } catch (error) {
      if (error instanceof AttendanceImportExecuteLeaseLostError) {
        this.logger.warn(`attendance import execute job ${claimed.id} lease lost, aborting round`);
        return {
          jobsEnqueued,
          jobClaimed: true,
          jobId: claimed.id,
          itemsProcessed: 0,
          itemsSkipped: 0,
          itemsFailed: 0,
          batchStatus: null,
          commitAttempted: false,
          commitErrorCode: null,
        };
      }
      await this.releaseImportExecuteForRetry(claimed.id, fence, now, error);
      this.logger.warn(
        `attendance import execute deferred job=${claimed.id} error=${errorName(error)}`,
      );
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed: 0,
        itemsSkipped: 0,
        itemsFailed: 1,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: errorName(error),
      };
    }
  }

  private async processReconciliationJob(
    claimed: {
      id: string;
      activityId: string;
      leaseOwner: string;
      leaseGeneration: number;
    },
    fence: ActivityReconciliationLeaseFence,
    now: Date,
    jobsEnqueued: number,
  ): Promise<ActivityBatchDrainResult> {
    if (this.reconciliation === undefined) {
      await this.releaseReconciliationForRetry(
        claimed.id,
        fence,
        now,
        new Error('ActivityReconciliationHandlerUnavailable'),
      );
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed: 0,
        itemsSkipped: 0,
        itemsFailed: 1,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: 'ActivityReconciliationHandlerUnavailable',
      };
    }
    try {
      const result = await this.reconciliation.expireAtActivityStart({
        jobId: claimed.id,
        activityId: claimed.activityId,
        fence,
      });
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed:
          result.kind === 'succeeded'
            ? result.expiredIdentityCount + result.expiredInvitationCount
            : 0,
        itemsSkipped: result.kind === 'succeeded' ? 0 : 1,
        itemsFailed: 0,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: null,
      };
    } catch (error) {
      if (error instanceof ActivityReconciliationLeaseLostError) {
        this.logger.warn(`activity reconciliation job ${claimed.id} lease lost, aborting round`);
        return {
          jobsEnqueued,
          jobClaimed: true,
          jobId: claimed.id,
          itemsProcessed: 0,
          itemsSkipped: 0,
          itemsFailed: 0,
          batchStatus: null,
          commitAttempted: false,
          commitErrorCode: null,
        };
      }
      await this.releaseReconciliationForRetry(claimed.id, fence, now, error);
      this.logger.warn(
        `activity reconciliation deferred job=${claimed.id} error=${errorName(error)}`,
      );
      return {
        jobsEnqueued,
        jobClaimed: true,
        jobId: claimed.id,
        itemsProcessed: 0,
        itemsSkipped: 0,
        itemsFailed: 1,
        batchStatus: null,
        commitAttempted: false,
        commitErrorCode: errorName(error),
      };
    }
  }

  /**
   * 一个块失败 ⇒ 任务退回 `pending` 并退避。
   *
   * 自动重试从失败块恢复。无法归属服务日是已审输入错误，保留原因后进入终态，
   * 交回工作台核对原事实、重新生成并提交。
   *
   * 🔴 围栏与 `releaseReconciliationForRetry` 同款:过期持有者绝不能把**新一代**
   * 持有者手上的 job 清回 pending —— 那会让同一条 job 同时被两个 worker 跑。
   * 落空(0 行)= 我已不是当前持有者,**安静退出**:清尾是新持有者的事。
   */
  private async releaseForRetry(
    jobId: string,
    fence: LedgerPrepareLeaseFence,
    attempts: number,
    now: Date,
    terminalFailure: string | null,
  ): Promise<void> {
    const exhausted = terminalFailure !== null || attempts >= ACTIVITY_BATCH_MAX_ATTEMPTS;
    const { count } = await this.prisma.activityBatchJob.updateMany({
      where: {
        id: jobId,
        leaseOwner: fence.leaseOwner,
        leaseGeneration: fence.leaseGeneration,
      },
      data: {
        statusCode: exhausted ? 'dead' : 'pending',
        lastErrorCode: terminalFailure ?? undefined,
        leaseOwner: null,
        leaseExpiresAt: null,
        availableAt: exhausted
          ? undefined
          : new Date(now.getTime() + ACTIVITY_BATCH_RETRY_BACKOFF_MS),
        completedAt: exhausted ? now : null,
      },
    });
    if (count === 0) {
      this.logger.warn(`activity batch job ${jobId} release skipped, lease no longer held`);
    }
  }

  /** A failed commit can only release the still-active lease on its succeeded prepare job. */
  private async releaseCommitForRetry(
    jobId: string,
    fence: LedgerPrepareLeaseFence,
    attempts: number,
    now: Date,
    failureCode: string,
    terminalFailure = false,
  ): Promise<void> {
    const exhausted = terminalFailure || attempts >= ACTIVITY_BATCH_MAX_ATTEMPTS;
    const retryAt = exhausted ? null : new Date(now.getTime() + ACTIVITY_BATCH_RETRY_BACKOFF_MS);
    const count = await this.prisma.$executeRaw`
      UPDATE "ActivityBatchJob" SET
        "statusCode" = ${exhausted ? 'dead' : 'pending'},
        "leaseOwner" = NULL,
        "leaseExpiresAt" = NULL,
        "availableAt" = COALESCE(${retryAt}::timestamptz, "availableAt"),
        "completedAt" = ${exhausted ? now : null},
        "lastErrorCode" = ${failureCode},
        "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE id = ${jobId}
        AND "jobTypeCode" = ${LEDGER_PREPARE_JOB_TYPE}
        AND "statusCode" = 'succeeded'
        AND "leaseOwner" = ${fence.leaseOwner}
        AND "leaseGeneration" = ${fence.leaseGeneration}
        AND "leaseExpiresAt" > clock_timestamp()
    `;
    if (count === 0) {
      this.logger.warn(`activity ledger commit release skipped job=${jobId}, lease no longer held`);
    }
  }

  /** Reconciliation must never release a newer holder's lease after its own transaction failed. */
  private async releaseReconciliationForRetry(
    jobId: string,
    fence: ActivityReconciliationLeaseFence,
    now: Date,
    error: unknown,
  ): Promise<void> {
    await this.prisma.activityBatchJob.updateMany({
      where: {
        id: jobId,
        jobTypeCode: ACTIVITY_RECONCILIATION_JOB_TYPE,
        statusCode: 'processing',
        leaseOwner: fence.leaseOwner,
        leaseGeneration: fence.leaseGeneration,
      },
      data: {
        statusCode: 'pending',
        leaseOwner: null,
        leaseExpiresAt: null,
        availableAt: new Date(now.getTime() + ACTIVITY_BATCH_RETRY_BACKOFF_MS),
        completedAt: null,
        lastErrorCode: errorName(error),
      },
    });
  }

  /** B6 bulk must never release a newer holder or touch legacy settlement `bulk_proxy` jobs. */
  private async releaseOnsiteBulkForRetry(
    jobId: string,
    fence: OnsiteBulkPunchLeaseFence,
    now: Date,
    error: unknown,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`
        UPDATE "ActivityBatchJob"
        SET
          "statusCode" = 'pending',
          "leaseOwner" = NULL,
          "leaseExpiresAt" = NULL,
          "availableAt" = ${new Date(now.getTime() + ACTIVITY_BATCH_RETRY_BACKOFF_MS)},
          "completedAt" = NULL,
          "lastErrorCode" = ${errorName(error)}
        WHERE "id" = ${jobId}
          AND "jobTypeCode" = ${ONSITE_BULK_PUNCH_JOB_TYPE}
          AND "payload"->>'action' = ${ONSITE_BULK_PUNCH_JOB_ACTION}
          AND "statusCode" = 'processing'
          AND "leaseOwner" = ${fence.leaseOwner}
          AND "leaseGeneration" = ${fence.leaseGeneration}
      `);
    });
  }

  /** B6 import execute must never release a newer holder or touch future import job families. */
  private async releaseImportExecuteForRetry(
    jobId: string,
    fence: AttendanceImportExecuteLeaseFence,
    now: Date,
    error: unknown,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`
        UPDATE "ActivityBatchJob"
        SET
          "statusCode" = 'pending',
          "leaseOwner" = NULL,
          "leaseExpiresAt" = NULL,
          "availableAt" = ${new Date(now.getTime() + ACTIVITY_BATCH_RETRY_BACKOFF_MS)},
          "completedAt" = NULL,
          "lastErrorCode" = ${errorName(error)}
        WHERE "id" = ${jobId}
          AND "jobTypeCode" = ${ATTENDANCE_IMPORT_EXECUTE_JOB_TYPE}
          AND "payload"->>'action' = ${ATTENDANCE_IMPORT_EXECUTE_ACTION}
          AND "statusCode" = 'processing'
          AND "leaseOwner" = ${fence.leaseOwner}
          AND "leaseGeneration" = ${fence.leaseGeneration}
      `);
    });
  }

  /**
   * §3.27 明写「**不存异常堆栈、SQL 和敏感原值**」⇒ 只落
   * `lastErrorCode`(错误类名)与 `safeMessage`(BizCode 的对外文案,已是脱敏产物)。
   *
   * 🔴 围栏经 `job` 关系过滤:item 表本身没有租约列,租约恒挂在父 job 上。
   * 过期持有者把新一代**已经跑成功**的 item 改回 `failed`,不是「多写一次日志」——
   * 该 item 会被下一轮重跑,而 `LedgerPostingBatch.preparedCount` 是**累加式**投影
   * (`preparedCount: { increment: chunkMemberIds.length }`),账目分录靠 `entryKey`
   * 唯一键 `ON CONFLICT DO NOTHING` 不会重复,计数却会再加一遍 ⇒ `preparedCount >
   * totalCount` ⇒ `finalize` 判 `LEDGER_PREPARE_COUNT_MISMATCH`,把一个业务上其实
   * 已经准备完成的批次判 `failed`。
   */
  private async markItemFailed(
    itemId: string,
    fence: LedgerPrepareLeaseFence,
    error: unknown,
  ): Promise<void> {
    const { count } = await this.prisma.activityBatchJobItem.updateMany({
      where: {
        id: itemId,
        job: { leaseOwner: fence.leaseOwner, leaseGeneration: fence.leaseGeneration },
      },
      data: {
        statusCode: 'failed',
        attempts: { increment: 1 },
        lastErrorCode: errorName(error),
        safeMessage: safeMessageOf(error),
      },
    });
    if (count === 0) {
      this.logger.warn(`activity batch item ${itemId} fail mark skipped, lease no longer held`);
    }
  }

  /** 围栏同上:过期持有者不得替新一代持有者把 job 收成 `succeeded`。 */
  private async markCommitSucceeded(jobId: string, fence: LedgerPrepareLeaseFence): Promise<void> {
    const { count } = await this.prisma.activityBatchJob.updateMany({
      where: {
        id: jobId,
        leaseOwner: fence.leaseOwner,
        leaseGeneration: fence.leaseGeneration,
      },
      data: {
        statusCode: 'succeeded',
        leaseOwner: null,
        leaseExpiresAt: null,
        completedAt: new Date(),
        lastErrorCode: null,
      },
    });
    if (count === 0) {
      this.logger.warn(`activity batch job ${jobId} commit ack skipped, lease no longer held`);
    }
  }

  /**
   * 围栏同上。**返回是否生效**:落空 ⇒ 我已不是持有者,调用方必须放弃本轮而不是
   * 接着替新持有者跑 `commitReadyBatch` —— 与既有 `LedgerPrepareLeaseLostError`
   * 的处置同一形状(安静退出,不抛错、不重试、不写任何收尾状态)。
   */
  private async markReadyForCommit(
    jobId: string,
    fence: LedgerPrepareLeaseFence,
  ): Promise<boolean> {
    const { count } = await this.prisma.activityBatchJob.updateMany({
      where: {
        id: jobId,
        leaseOwner: fence.leaseOwner,
        leaseGeneration: fence.leaseGeneration,
      },
      data: {
        statusCode: 'succeeded',
        completedAt: new Date(),
        lastErrorCode: null,
      },
    });
    return count > 0;
  }

  private stopAndDrain(): Promise<void> {
    if (this.shutdownPromise !== null) return this.shutdownPromise;
    this.stopping = true;
    this.wakeIdle?.();
    this.shutdownPromise = (async () => {
      if (this.activeRound !== null) await Promise.allSettled([this.activeRound]);
    })();
    return this.shutdownPromise;
  }

  private async waitForNextPoll(ms: number): Promise<void> {
    if (this.stopping) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.wakeIdle === finish) this.wakeIdle = null;
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.wakeIdle = finish;
      if (this.stopping) finish();
    });
  }
}

function errorName(error: unknown): string {
  const bizCode = (error as { biz?: { code?: unknown } } | null)?.biz?.code;
  if (typeof bizCode === 'number') return `BizException:${bizCode}`;
  if (error instanceof Error && error.name.length > 0) return error.name;
  return 'UnknownError';
}

/**
 * 只有 `BizException` 才有对外可展示的文案(它本来就是给用户看的);其余一律 null ——
 * 原始 `error.message` 可能带 SQL 片段或值,正是 §3.27 明禁的东西。
 */
function safeMessageOf(error: unknown): string | null {
  const biz = (error as { biz?: { message?: unknown } } | null)?.biz;
  return typeof biz?.message === 'string' ? biz.message : null;
}
