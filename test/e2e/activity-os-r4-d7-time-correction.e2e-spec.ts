import {
  assertPostedRoots,
  assertCorrectionPairs,
} from '../helpers/classified-time-ledger-assertions';
import {
  assertFactAllocationHistory,
  REGULAR_PARTICIPANTS,
  SETTLEMENT_SAMPLE_SIZES,
  timeSample,
} from '../helpers/classified-time-sample';
import { countResolvedDraftItems } from '../helpers/resolved-draft-items';
import { AttachmentStorageOrchestrator } from '../../src/modules/attachments/attachment-storage-orchestrator';
import { PrismaService } from '../../src/database/prisma.service';
import { BindingScopeType, PrincipalType, Role, UserStatus, Prisma } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ParticipationTimeLedgerAccessService } from '../../src/modules/activities/participation-time-ledger-access.service';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import {
  activityTimeAllocationRequestHash,
  buildActivityTimeAllocationManifest,
  type ActivityTimeAllocationCommand,
  type ActivityTimeAllocationSliceInput,
} from '../../src/modules/activities/activity-time-allocation-command';
import { ActivityTimeAllocationService } from '../../src/modules/activities/activity-time-allocation.service';
import { ActivityTimeSettlementService } from '../../src/modules/activities/activity-time-settlement.service';
import { ActivityTimeSettlementQueryService } from '../../src/modules/activities/activity-time-settlement-query.service';
import { ActivityTimeSettlementAccessService } from '../../src/modules/activities/activity-time-settlement-access.service';
import { ActivityContributionSettlementService } from '../../src/modules/activities/activity-contribution-settlement.service';
import { E4PreparePhaseDiagnostic } from '../helpers/e4-prepare-phase-diagnostic';
import request from 'supertest';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import type { AppActivityTimeCorrectionPrepareResultDto } from '../../src/modules/activities/dto/app/app-activity-time-correction.dto';
import {
  applyForCorrection,
  checkGrant,
  correctionSubmission,
  createReviewFixture,
  decrease,
  decreaseFromSeven,
  expectPreflightRefusal,
  finalApproval,
  finalPermission,
  firstPermission,
  firstReview,
  newlyLate,
  observePrepare,
  official,
  originallyLate,
  prepareCommit,
  reviewDepartmentId,
  transferPrimary,
  verifyPosting,
  type ReviewFixture,
} from '../helpers/activity-ordinary-correction-review.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { CorrectionApplicationService } from '../../src/modules/activities/correction-application.service';
import { HumanCorrectionItemAuthority } from '../../src/modules/activities/human-correction-item-authority';
import { ActivityTimeCorrectionCommandService } from '../../src/modules/activities/activity-time-correction-command.service';
import { probeOpenCorrectionCommit } from '../helpers/r5-open-phase-guard-probe';
import { CorrectionAuditRecorder } from '../../src/modules/activities/correction-audit-recorder';
import { CorrectionTimeAllocationService } from '../../src/modules/activities/correction-time-allocation.service';
import { AttendanceCorrectionWriteService } from '../../src/modules/attendances/attendance-correction-write.service';
import { ParticipationTimeCorrectionService } from '../../src/modules/activities/participation-time-correction.service';
import { LedgerQueryService } from '../../src/modules/activities/ledger-query.service';
import { LedgerPreparationService } from '../../src/modules/activities/ledger-preparation.service';
import { LedgerPostingService } from '../../src/modules/activities/ledger-posting.service';
import { LedgerReadyBatchCommitter } from '../../src/modules/activities/ledger-ready-batch-committer.service';
import { EvidenceSealService } from '../../src/modules/activities/evidence-seal.service';
import {
  SettlementDraftService,
  type SettlementDraftResult,
} from '../../src/modules/activities/settlement-draft.service';
import { ActivityBatchWorker } from '../../src/modules/activities/activity-batch.worker';
import type { TimePolicyDefinition } from '../../src/modules/activities/activity-time-policy-definition';
import {
  D13_APP,
  createD13Fixture,
  closeD13Fixture,
  createD13Draft,
  createD13ActivePolicy,
  explicitTimePolicyChange,
  type D13Fixture,
} from '../helpers/activity-time-policy.fixture';
import { httpServer } from '../helpers/http-server';
import { loadTestEnv } from '../setup/load-env';
import { assertTestDatabaseUrl } from '../setup/test-db';
import { r5CiAuthenticated, r5CiTestDatabaseUrl } from '../setup/r5-ci-instance-scope';
import {
  humanCorrectionTestApp,
  humanCorrectionTestService,
  humanCorrectionTestClient,
  r5CiOwnerClient,
} from '../helpers/r5-ci-authenticated-runtime';
import { deriveTestDbName } from '../setup/worktree-db';

import { installScratchDatabaseLease } from '../helpers/scratch-database-lease';
import { runD7GuardPlanDiagnostic } from '../helpers/d7-guard-plan-diagnostic';
import { D7CommitTiming, observeD7Span, d7ObservedMethod } from '../helpers/d7-commit-timing';
import {
  D7FixtureTiming,
  observeD7FixtureAsync,
  observeD7FixtureSync,
} from '../helpers/d7-fixture-timing';
import {
  D7SetupObservation,
  observeD7Setup,
  observeD7Receipt,
  preserveD7Prepare,
  safeD7Diagnostic,
  observeD7SetupRejection,
  type D7SetupBatch,
} from '../helpers/d7-setup-observation';
let activeSetupObservation: D7SetupObservation | undefined;
const deferredD7Diagnostics: Array<() => unknown> = [];
function deferD7Diagnostic(work: () => unknown): void {
  try {
    deferredD7Diagnostics.push(work);
  } catch {
    activeSetupObservation?.fault();
  }
}

const scratchLifecycle = installScratchDatabaseLease(process.env.SRVF_D7_2_W98 === '1');

type DiagnosticRow = { label: string; elapsedMs: number; outcome: string; code: string };
function createCommitQueryTiming() {
  const bucket = () => ({ count: 0, durationMs: 0, maxDurationMs: 0 });
  return {
    transactionControl: bucket(),
    postingBatchStateWrite: bucket(),
    settlementRunStateWrite: bucket(),
    resultRevisionStateWrite: bucket(),
    segmentRevisionStateWrite: bucket(),
    auditWrite: bucket(),
    notificationWrite: bucket(),
    authorizationRead: bucket(),
    identityRead: bucket(),
    pendingMaterialization: bucket(),
    timeAllocationMaterialization: bucket(),
    segmentMaterialization: bucket(),
    correctionReceipt: bucket(),
    ledgerDeltas: bucket(),
    draftSegmentMembers: bucket(),
    memberLocks: bucket(),
    dayStates: bucket(),
    other: bucket(),
  };
}
type CommitQueryTiming = ReturnType<typeof createCommitQueryTiming>;
function classifyCommitQuery(query: string): keyof CommitQueryTiming {
  if (/^\s*(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|SET\s+TRANSACTION)(?:\s|;|$)/i.test(query))
    return 'transactionControl';
  if (query.includes('pg_advisory_xact_lock')) return 'memberLocks';
  const stateWrites = [
    ['LedgerPostingBatch', 'postingBatchStateWrite'],
    ['AttendanceSettlementRun', 'settlementRunStateWrite'],
    ['ParticipantSettlementResultRevision', 'resultRevisionStateWrite'],
    ['ParticipantServiceSegmentRevision', 'segmentRevisionStateWrite'],
  ] as const;
  if (query.includes('"statusCode"')) {
    for (const [table, label] of stateWrites) {
      if (new RegExp('\\bUPDATE\\s+(?:"public"\\.)?"' + table + '"', 'i').test(query)) return label;
    }
  }
  const writesTable = (table: string) =>
    new RegExp(
      '\\b(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+(?:"public"\\.)?"' + table + '"',
      'i',
    ).test(query);
  if (writesTable('audit_logs')) return 'auditWrite';
  if (writesTable('notification_outbox_intents')) return 'notificationWrite';
  if (query.includes('"CorrectionPendingSegmentRevision"')) return 'pendingMaterialization';
  if (
    [
      'CorrectionTimeSourceProof',
      'CorrectionPendingTimeAllocation',
      'ParticipantTimeAllocationRevision',
      'ParticipantTimeAllocationSlice',
      'ParticipantTimeAllocationEvidence',
      'ParticipantTimeAllocationCommandReceipt',
      'CorrectionTimeAllocationBinding',
    ].some((table) => query.includes('"' + table + '"'))
  )
    return 'timeAllocationMaterialization';
  if (
    query.includes('"ParticipationTimeCorrectionManifest"') ||
    query.includes('"ParticipationTimeCorrectionCommitReceipt"')
  )
    return 'correctionReceipt';
  if (query.includes('"ParticipationLedgerEntry"') && query.includes('GROUP BY'))
    return 'ledgerDeltas';
  if (query.includes('"ParticipantServiceSegmentRevision"') && query.includes('SELECT DISTINCT'))
    return 'draftSegmentMembers';
  if (query.includes('"ParticipantServiceSegmentRevision"')) return 'segmentMaterialization';
  if (query.includes('"MemberContributionDayState"')) return 'dayStates';
  if (/^\s*(?:SELECT|WITH)\b/i.test(query)) {
    if (
      [
        'permissions',
        'role_permissions',
        'role_bindings',
        'roles',
        'Organization',
        'organization_closure',
        'organization_position_assignments',
        'organization_supervision_assignments',
      ].some((table) => query.includes('"' + table + '"'))
    )
      return 'authorizationRead';
    if (['User', 'Member'].some((table) => query.includes('"' + table + '"')))
      return 'identityRead';
  }
  return 'other';
}
function recordCommitQueryTiming(timing: CommitQueryTiming, query: string, durationMs: number) {
  const bucket = timing[classifyCommitQuery(query)];
  const roundedDuration = Math.round(durationMs);
  bucket.count++;
  bucket.durationMs += roundedDuration;
  bucket.maxDurationMs = Math.max(bucket.maxDurationMs, roundedDuration);
}

type CommitCallbackState = 'NOT_ENTERED' | 'RUNNING' | 'RETURNED' | 'THREW';

// Observability must not replace the original business value or rejection.
function collectCommitDiagnostic<T>(work: () => T, fallback: T, onFailure: () => void): T {
  try {
    return work();
  } catch {
    try {
      onFailure();
    } catch {
      // A broken diagnostic reporter is also isolated from the business path.
    }
    return fallback;
  }
}

function createCommitTransactionObservation() {
  return {
    transactionState: 'NOT_STARTED' as 'NOT_STARTED' | 'STARTED' | 'RESOLVED' | 'REJECTED',
    callbackState: 'NOT_ENTERED' as CommitCallbackState,
    callbackMs: null as number | null,
    transactionMs: null as number | null,
    settlementAfterCallbackMs: null as number | null,
  };
}

// Observe the existing interactive transaction without changing its options,
// callback count, return value, or thrown error. A returned callback is not a commit.
async function observeCommitTransaction<T>(
  body: (tx: Prisma.TransactionClient) => Promise<T>,
  run: (callback: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>,
  observation: ReturnType<typeof createCommitTransactionObservation>,
): Promise<T> {
  const startedAt = performance.now();
  let callbackEndedAt: number | null = null;
  observation.transactionState = 'STARTED';
  try {
    const result = await run(async (tx) => {
      const callbackStartedAt = performance.now();
      observation.callbackState = 'RUNNING';
      try {
        const value = await body(tx);
        observation.callbackState = 'RETURNED';
        return value;
      } catch (error) {
        observation.callbackState = 'THREW';
        throw error;
      } finally {
        callbackEndedAt = performance.now();
        observation.callbackMs = Math.round(callbackEndedAt - callbackStartedAt);
      }
    });
    observation.transactionState = 'RESOLVED';
    return result;
  } catch (error) {
    observation.transactionState = 'REJECTED';
    throw error;
  } finally {
    const endedAt = performance.now();
    observation.transactionMs = Math.round(endedAt - startedAt);
    observation.settlementAfterCallbackMs =
      callbackEndedAt === null ? null : Math.round(endedAt - callbackEndedAt);
  }
}

function classifyCommitControl(query: string) {
  const fixedShapes = [
    ['BEGIN', /^\s*(?:BEGIN|START\s+TRANSACTION)(?:\s|;|$)/iu],
    ['SET_TRANSACTION', /^\s*SET\s+TRANSACTION(?:\s|;|$)/iu],
    ['SET_LOCAL_LOCK_TIMEOUT', /^\s*SET\s+LOCAL\s+lock_timeout(?:\s|=|;|$)/iu],
    ['COMMIT', /^\s*COMMIT(?:\s|;|$)/iu],
    ['ROLLBACK', /^\s*ROLLBACK(?:\s|;|$)/iu],
    ['SAVEPOINT', /^\s*SAVEPOINT(?:\s|;|$)/iu],
    ['RELEASE', /^\s*RELEASE(?:\s|;|$)/iu],
    ['OTHER_CONTROL', /^\s*SET(?:\s|;|$)/iu],
  ] as const;
  return fixedShapes.find(([, pattern]) => pattern.test(query))?.[0] ?? null;
}

function commitErrorLocation(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const expiredOperation =
    message
      .match(/\b(query|commit|rollback) cannot be executed on an expired transaction\b/iu)?.[1]
      ?.toUpperCase() ?? 'UNKNOWN';
  const model =
    error instanceof Prisma.PrismaClientKnownRequestError ? error.meta?.modelName : null;
  const allowedModels = [
    'Activity',
    'AttendanceSettlementRun',
    'AttendanceCorrectionRequest',
    'CorrectionApplication',
    'LedgerPostingBatch',
    'ParticipantSettlementResultRevision',
    'ParticipantServiceSegmentRevision',
    'ParticipationTimeCorrectionCommitReceipt',
    'AuditLog',
  ];
  const allowedFiles = new Set([
    'src/modules/activities/correction-application.service.ts',
    'src/modules/activities/correction-time-allocation.service.ts',
    'src/modules/activities/participation-time-correction.service.ts',
    'src/modules/activities/ledger-posting.service.ts',
    'src/modules/activities/correction-audit-recorder.ts',
    'src/modules/activities/activity-time-settlement.service.ts',
    'src/modules/activities/activity-time-settlement-query.service.ts',
    'src/modules/attendances/attendance-correction-write.service.ts',
    'src/common/prisma/member-advisory-lock.util.ts',
  ]);
  const sourceFrames: Array<{ file: string; line: number; column: number }> = [];
  for (const frame of error instanceof Error ? (error.stack ?? '').split('\n').slice(1) : []) {
    const match = frame.match(/(?:^|\/)(src\/[^():\s]+):(\d+):(\d+)\)?$/u);
    if (match && allowedFiles.has(match[1])) {
      sourceFrames.push({ file: match[1], line: Number(match[2]), column: Number(match[3]) });
      if (sourceFrames.length === 8) break;
    }
  }
  return {
    expiredOperation,
    prismaModel: typeof model === 'string' && allowedModels.includes(model) ? model : null,
    sourceFrames,
  };
}

function diagnosticCode(error: unknown): string {
  const kind =
    error instanceof Error &&
    [
      'Error',
      'TypeError',
      'RangeError',
      'BizException',
      'PrismaClientKnownRequestError',
      'PrismaClientUnknownRequestError',
      'PrismaClientValidationError',
      'PrismaClientInitializationError',
    ].includes(error.name)
      ? error.name
      : 'other';
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return kind;
  const prismaCode = [
    'P1001',
    'P1002',
    'P1008',
    'P1017',
    'P2028',
    'P2010',
    'P2002',
    'P2003',
    'P2024',
    'P2034',
  ].includes(error.code)
    ? error.code
    : 'other';
  const state = error.meta?.code;
  const sqlState =
    typeof state === 'string' &&
    [
      '57014',
      '55P03',
      '23503',
      '23505',
      '23514',
      '40001',
      '40P01',
      '53200',
      '53100',
      '53400',
      '54001',
      '08003',
      '08006',
      '57P01',
      '57P02',
      '57P03',
      '58030',
    ].includes(state)
      ? state
      : 'unavailable';
  return [kind, prismaCode, sqlState].join(':');
}
type DiagnosticSettled = DiagnosticRow & { enteredMs: number; settledMs: number };
function diagnosticTx<T extends object>(
  target: T,
  rows: DiagnosticRow[],
  prefix = '',
  settled?: (row: DiagnosticSettled) => void,
): T {
  const notify = (row: DiagnosticSettled) => {
    if (!settled) return;
    try {
      settled(row);
    } catch {
      try {
        activeSetupObservation?.fault();
      } catch {
        /* preserve the original result/error */
      }
    }
  };
  return new Proxy(target, {
    get(object, key) {
      const value: unknown = Reflect.get(object, key);
      if (typeof key !== 'string') return value;
      if (typeof value === 'object' && value !== null && !prefix && /^[a-z][a-zA-Z]+$/.test(key))
        return diagnosticTx(value, rows, key, settled);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        let label = prefix ? prefix + '.' + key : key;
        if (['$queryRaw', '$executeRaw', '$queryRawUnsafe', '$executeRawUnsafe'].includes(key)) {
          const first = args[0];
          const literal =
            typeof first === 'string'
              ? first
              : Array.isArray(first)
                ? first.filter((part) => typeof part === 'string').join(' ')
                : first &&
                    typeof first === 'object' &&
                    'strings' in first &&
                    Array.isArray(first.strings)
                  ? first.strings.filter((part) => typeof part === 'string').join(' ')
                  : '';
          const table = [
            'ContributionShadowMappingApplication',
            'ContributionShadowComparisonReceipt',
            'ParticipantSettlementTimeBucketSource',
            'ParticipantSettlementTimeBucket',
            'ParticipantTimeAllocationRevision',
            'ActivityParticipationIdentity',
            'ParticipantServiceSegmentRevision',
            'ActivityRuleSnapshot',
            'TimePolicyVersion',
            'AttendanceSettlementVersion',
            'EvidenceSeal',
            'ActivityEvidenceState',
            'AttendanceSettlementRun',
          ].find((name) => literal.includes('"' + name + '"'));
          label +=
            '.' + (table ?? (literal.includes('pg_advisory_xact_lock') ? 'advisoryLock' : 'other'));
        }
        const result: unknown = Reflect.apply(value, object, args);
        if (
          !result ||
          typeof result !== 'object' ||
          !('then' in result) ||
          typeof result.then !== 'function'
        )
          return result;
        return new Proxy(result, {
          get(promise, property) {
            if (property === 'then')
              return (
                fulfilled?: (output: unknown) => unknown,
                rejected?: (error: unknown) => unknown,
              ) => {
                const began = performance.now();
                const then: unknown = Reflect.get(promise, 'then');
                if (typeof then !== 'function') throw new Error('diagnostic promise contract');
                return Reflect.apply(then, promise, [
                  (output: unknown) => {
                    const ended = performance.now();
                    try {
                      rows.push({
                        label,
                        elapsedMs: ended - began,
                        outcome: 'ok',
                        code: '',
                      });
                    } catch {
                      try {
                        activeSetupObservation?.fault();
                      } catch {
                        /* preserve business result */
                      }
                    }
                    notify({
                      label,
                      elapsedMs: ended - began,
                      enteredMs: began,
                      settledMs: ended,
                      outcome: 'ok',
                      code: '',
                    });
                    return fulfilled ? fulfilled(output) : output;
                  },
                  (error: unknown) => {
                    const ended = performance.now();
                    let code = 'unavailable';
                    try {
                      code = diagnosticCode(error);
                    } catch {
                      try {
                        activeSetupObservation?.fault();
                      } catch {
                        /* preserve rejection identity */
                      }
                    }
                    try {
                      rows.push({
                        label,
                        elapsedMs: ended - began,
                        outcome: 'error',
                        code,
                      });
                    } catch {
                      try {
                        activeSetupObservation?.fault();
                      } catch {
                        /* preserve business result */
                      }
                    }
                    notify({
                      label,
                      elapsedMs: ended - began,
                      enteredMs: began,
                      settledMs: ended,
                      outcome: 'error',
                      code,
                    });
                    if (rejected) return rejected(error);
                    throw error;
                  },
                ]);
              };
            const member: unknown = Reflect.get(promise, property);
            return typeof member === 'function' ? member.bind(promise) : member;
          },
        });
      };
    },
  });
}

async function optionalNativeObservation(
  tx: Prisma.TransactionClient,
  work: () => Promise<void>,
): Promise<boolean> {
  let open = false;
  try {
    await tx.$executeRawUnsafe('SAVEPOINT r5_d7_native_observation');
    open = true;
    await work();
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT r5_d7_native_observation');
    return true;
  } catch {
    if (open) {
      try {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT r5_d7_native_observation');
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT r5_d7_native_observation');
      } catch {
        /* The original business call still owns the transaction outcome. */
      }
    }
    return false;
  }
}

function nativeFailureRecord(error: unknown) {
  const text = (value: unknown) =>
    String(value).replace(/postgres(?:ql)?:\/\/\S+/gu, '<redacted-connection>');
  const object = error as {
    name?: string;
    code?: string;
    message?: string;
    stack?: string;
    meta?: unknown;
  };
  return {
    name: text(object?.name),
    nativeCode: object?.code ?? null,
    nativeMessage: text(object?.message),
    nativeStack: text(object?.stack),
    meta:
      object?.meta === undefined
        ? null
        : JSON.parse(
            JSON.stringify(object.meta, (_key, value: unknown) =>
              typeof value === 'string'
                ? text(value)
                : typeof value === 'bigint'
                  ? value.toString()
                  : value,
            ),
          ),
  };
}

function summarizeDiagnostics(rows: DiagnosticRow[]) {
  const grouped = new Map<
    string,
    {
      label: string;
      calls: number;
      totalMs: number;
      maxMs: number;
      failures: number;
      codes: Set<string>;
    }
  >();
  for (const row of rows) {
    const group = grouped.get(row.label) ?? {
      label: row.label,
      calls: 0,
      totalMs: 0,
      maxMs: 0,
      failures: 0,
      codes: new Set<string>(),
    };
    group.calls += 1;
    group.totalMs += row.elapsedMs;
    group.maxMs = Math.max(group.maxMs, row.elapsedMs);
    if (row.outcome === 'error') group.failures += 1;
    if (row.code) group.codes.add(row.code);
    grouped.set(row.label, group);
  }
  return [...grouped.values()].map((row) => ({
    ...row,
    totalMs: Math.round(row.totalMs * 1000) / 1000,
    maxMs: Math.round(row.maxMs * 1000) / 1000,
    codes: [...row.codes],
  }));
}

const PLAN_KEYS = new Set([
  'Plan',
  'Plans',
  'Node Type',
  'Parent Relationship',
  'Subplan Name',
  'Relation Name',
  'Index Name',
  'Join Type',
  'Strategy',
  'Scan Direction',
  'Startup Cost',
  'Total Cost',
  'Plan Rows',
  'Plan Width',
  'Actual Startup Time',
  'Actual Total Time',
  'Actual Rows',
  'Actual Loops',
  'Rows Removed by Filter',
  'Rows Removed by Join Filter',
  'Shared Hit Blocks',
  'Shared Read Blocks',
  'Shared Dirtied Blocks',
  'Shared Written Blocks',
  'Temp Read Blocks',
  'Temp Written Blocks',
  'Planning Time',
  'Execution Time',
  'JIT',
  'Functions',
  'Options',
  'Inlining',
  'Optimization',
  'Expressions',
  'Deforming',
  'Timing',
  'Generation',
  'Emission',
  'Total',
  'Hash Batches',
  'Hash Buckets',
  'Peak Memory Usage',
  'Heap Fetches',
  'Sort Method',
  'Sort Space Used',
  'Sort Space Type',
]);
function safeReceiptPlan(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeReceiptPlan);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => PLAN_KEYS.has(key))
        .map(([key, member]) => [key, safeReceiptPlan(member)]),
    );
  return value;
}
function receiptEvidence(label: string, value: object) {
  safeD7Diagnostic(
    () =>
      deferD7Diagnostic(() =>
        console.info('[d7-receipt-evidence] ' + JSON.stringify({ label, ...value })),
      ),
    () => activeSetupObservation?.fault(),
  );
}
async function observeReceiptOnce<T>(
  original: () => Promise<T>,
  observe: () => Promise<void>,
  report: (error: unknown) => void,
  onFault: () => void = () => activeSetupObservation?.fault(),
): Promise<T> {
  return await observeD7Receipt(original, observe, report, onFault);
}
async function preservePrepareFailure<T>(
  original: () => Promise<T>,
  eligible: () => Promise<boolean>,
  probe: () => Promise<void>,
  report: (error: unknown) => void,
  onFault: () => void = () => activeSetupObservation?.fault(),
): Promise<T> {
  return await preserveD7Prepare(original, eligible, probe, report, onFault);
}
type ReceiptPlanQuery = { label: string; sql: string; values: unknown[] };
async function collectReceiptPlans(
  queries: ReceiptPlanQuery[],
  maximum: number,
  expired: () => boolean,
  execute: (query: ReceiptPlanQuery) => Promise<unknown>,
  emit: (label: string, value: object) => void,
) {
  let collected = 0;
  for (const query of queries.slice(0, maximum)) {
    if (expired()) break;
    const started = performance.now();
    try {
      const plan = await execute(query);
      collected += 1;
      emit(query.label, { elapsedMs: performance.now() - started, plan: safeReceiptPlan(plan) });
    } catch (error) {
      emit(query.label, { elapsedMs: performance.now() - started, error: diagnosticCode(error) });
      // A failed query may abort this transaction. Never try another group after it.
      throw error;
    }
  }
  emit('collection', { collected, maximum, complete: collected === queries.length });
}
function receiptSqlAuthority() {
  const migration = readFileSync(
    'prisma/migrations/20260913090000_activity_os_r4_d4_time_bucket_settlement/migration.sql',
    'utf8',
  );
  const scalarMigration = readFileSync(
    'prisma/migrations/20261012000000_activity_canonical_json_scalar_fast_path/migration.sql',
    'utf8',
  );
  const scalarBody = scalarMigration
    .split('CREATE OR REPLACE FUNCTION astr_canonical_json(')[1]
    ?.split('AS $$')[1]
    ?.split('$$;')[0];
  if (!scalarBody) throw new Error('current canonical SQL authority unavailable');
  const names = [
    'astr_canonical_json',
    'astr_source_set_document',
    'astr_source_set_hash',
    'astr_bucket_content_hash',
    'astr_receipt_complete_guard',
  ];
  const bodies = new Map(
    names.map((name) => {
      const body =
        name === 'astr_canonical_json'
          ? scalarBody
          : migration
              .split('CREATE FUNCTION ' + name + '(')[1]
              ?.split('AS $$')[1]
              ?.split('$$;')[0];
      if (!body) throw new Error('receipt SQL authority unavailable');
      return [name, body] as const;
    }),
  );
  const guard = bodies.get('astr_receipt_complete_guard')!;
  const checks = [
    ...guard.matchAll(
      / {2}IF EXISTS \(\n([\s\S]*?)\n {2}\) THEN\n {4}RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = '([^']+)'/g,
    ),
  ];
  if (
    checks.map((row) => row[2]).join(',') !==
    'astcr_source_ready_guard,astcr_overlap_guard,astcr_bucket_source_guard,astcr_bucket_total_guard'
  )
    throw new Error('receipt guard extraction mismatch');
  const population = guard.match(
    /OR EXISTS \((SELECT 1 FROM "ActivityParticipationIdentity" i[\s\S]*?)\n {4}OR EXISTS/,
  );
  if (!population || !population[1].trimEnd().endsWith(')'))
    throw new Error('receipt population extraction mismatch');
  return { bodies, checks, population: population[1].trimEnd().slice(0, -1) };
}
function receiptInstalledBodiesMatch(
  authority: ReturnType<typeof receiptSqlAuthority>,
  installed: Array<{ name: string; body: string }>,
) {
  return (
    installed.length === authority.bodies.size &&
    [...authority.bodies].every(
      ([name, body]) =>
        installed.filter((row) => row.name === name && row.body === body).length === 1,
    )
  );
}
function receiptQueries(
  authority: ReturnType<typeof receiptSqlAuthority>,
  parent: Record<string, unknown>,
  analyze: boolean,
): ReceiptPlanQuery[] {
  const bind = (label: string, sql: string): ReceiptPlanQuery => {
    const values: unknown[] = [];
    const parameterized = sql.replace(
      /parent_row\.(?:"([^"]+)"|([a-z_]+))|\b(activity_id|draft_id|revision_id)\b/g,
      (
        _token: string,
        quoted: string | undefined,
        plain: string | undefined,
        argument: string | undefined,
      ) => {
        const field =
          quoted ??
          plain ??
          { activity_id: 'activityId', draft_id: 'settlementVersionId', revision_id: 'id' }[
            argument ?? ''
          ];
        if (!field || parent[field] === undefined) throw new Error('receipt anchor unavailable');
        values.push(parent[field]);
        return '$' + values.length + (argument ? '::text' : '');
      },
    );
    return { label, sql: parameterized, values };
  };
  const guards = [
    bind('population', 'SELECT EXISTS (' + authority.population + ')'),
    ...authority.checks.map((row) =>
      bind(row[2].replace('astcr_', '').replace('_guard', ''), 'SELECT EXISTS (' + row[1] + ')'),
    ),
  ];
  const body = (name: string, label: string) => bind(label, authority.bodies.get(name)!);
  const sourceDocument = body('astr_source_set_document', 'source_document_body');
  const bucketBody = body('astr_bucket_content_hash', 'bucket_hash_body');
  return analyze
    ? [
        ...guards,
        bind('source_hash_call', 'SELECT public.astr_source_set_hash(activity_id, draft_id)'),
        bind('bucket_hash_call', 'SELECT public.astr_bucket_content_hash(revision_id)'),
        sourceDocument,
        bucketBody,
        body('astr_source_set_hash', 'source_hash_body'),
      ]
    : [...guards, sourceDocument, bucketBody];
}

// Instrument positive controls never contact a database or log exception text.
async function assertDiagnosticObserver() {
  const selfTestObservation = new D7SetupObservation();
  const selfTestFault = () => selfTestObservation.fault();
  const rows: DiagnosticRow[] = [];
  let executed = 0;
  const failure = new Error('synthetic private detail must not be logged');
  const original = {
    value: 17,
    read() {
      const value = this.value;
      return {
        then(resolve: (value: number) => unknown) {
          executed += 1;
          return Promise.resolve(value).then(resolve);
        },
      };
    },
    fail() {
      return Promise.reject(failure);
    },
  };
  const observed = diagnosticTx(original, rows);
  const lazy = observed.read();
  expect(executed).toBe(0);
  expect(rows).toHaveLength(0);
  expect(await lazy).toBe(17);
  expect(executed).toBe(1);
  await expect(observed.fail()).rejects.toBe(failure);
  expect(rows.map(({ label, outcome, code }) => ({ label, outcome, code }))).toEqual([
    { label: 'read', outcome: 'ok', code: '' },
    { label: 'fail', outcome: 'error', code: 'Error' },
  ]);
  const databaseFailure = new Prisma.PrismaClientKnownRequestError('synthetic private detail', {
    code: 'P2010',
    clientVersion: 'diagnostic',
    meta: { code: '23514', message: 'not logged' },
  });
  expect(diagnosticCode(databaseFailure)).toBe('PrismaClientKnownRequestError:P2010:23514');
  const unknownFailure = new Prisma.PrismaClientKnownRequestError('not logged', {
    code: 'PRIVATE',
    clientVersion: 'diagnostic',
    meta: { code: 'PRIVATE' },
  });
  expect(diagnosticCode(unknownFailure)).toBe('PrismaClientKnownRequestError:other:unavailable');
  const privatePlan = {
    Plan: {
      'Node Type': 'Index Scan',
      'Actual Rows': 5,
      'Index Cond': 'private-bind',
      Output: ['private-column'],
      Plans: [{ 'Node Type': 'Seq Scan', Filter: 'private-detail', 'Actual Loops': 8 }],
    },
    'Query Text': 'private-query',
  };
  expect(safeReceiptPlan(privatePlan)).toEqual({
    Plan: {
      'Node Type': 'Index Scan',
      'Actual Rows': 5,
      Plans: [{ 'Node Type': 'Seq Scan', 'Actual Loops': 8 }],
    },
  });
  let calls = 0;
  let observedErrors = 0;
  await expect(
    observeReceiptOnce(
      async () => {
        calls += 1;
        throw failure;
      },
      async () => {
        throw unknownFailure;
      },
      () => {
        observedErrors += 1;
      },
      selfTestFault,
    ),
  ).rejects.toBe(failure);
  expect(calls).toBe(1);
  expect(observedErrors).toBe(1);
  await expect(
    observeReceiptOnce(
      async () => 17,
      async () => undefined,
      () => undefined,
      selfTestFault,
    ),
  ).resolves.toBe(17);
  let probes = 0;
  await expect(
    preservePrepareFailure(
      async () => 17,
      async () => true,
      async () => {
        probes += 1;
      },
      () => undefined,
      selfTestFault,
    ),
  ).resolves.toBe(17);
  expect(probes).toBe(0);
  const sentinel = new Error('synthetic rollback sentinel');
  await expect(
    preservePrepareFailure(
      async () => {
        throw failure;
      },
      async () => true,
      async () => {
        probes += 1;
        throw sentinel;
      },
      () => undefined,
      selfTestFault,
    ),
  ).rejects.toBe(failure);
  expect(probes).toBe(1);
  await expect(
    preservePrepareFailure(
      async () => {
        throw failure;
      },
      async () => false,
      async () => {
        probes += 1;
      },
      () => undefined,
      selfTestFault,
    ),
  ).rejects.toBe(failure);
  expect(probes).toBe(1);
  expect(selfTestObservation.report().faults).toBe(2);
  const authority = receiptSqlAuthority();
  const parent = {
    id: 'private',
    activityId: 'private',
    settlementVersionId: 'private',
    evidenceSealId: 'private',
    evidenceRevision: 1,
    populationRevision: 1,
    workflowRevision: 1,
    draftContentHash: 'private',
  };
  const seven = receiptQueries(authority, parent, false);
  const ten = receiptQueries(authority, parent, true);
  expect(seven).toHaveLength(7);
  expect(ten).toHaveLength(10);
  expect(seven.every((query) => !query.sql.includes('parent_row.'))).toBe(true);
  let collected = 0;
  const quiet = () => undefined;
  await collectReceiptPlans(
    ten,
    7,
    () => false,
    async () => {
      collected += 1;
      return privatePlan;
    },
    quiet,
  );
  expect(collected).toBe(7);
  let elapsed = 0;
  collected = 0;
  await collectReceiptPlans(
    seven,
    7,
    () => elapsed >= 200,
    async () => {
      collected += 1;
      elapsed = 201;
      return privatePlan;
    },
    quiet,
  );
  expect(collected).toBe(1);
  collected = 0;
  await expect(
    collectReceiptPlans(
      ten,
      10,
      () => false,
      async () => {
        collected += 1;
        throw failure;
      },
      quiet,
    ),
  ).rejects.toBe(failure);
  expect(collected).toBe(1);
}

describe('D7 receipt SQL authority pure controls', () => {
  it('matches the current scalar replacement and unchanged receipt definitions', () => {
    const authority = receiptSqlAuthority();
    const installed = [...authority.bodies].map(([name, body]) => ({ name, body }));
    expect(receiptInstalledBodiesMatch(authority, installed)).toBe(true);
    const scalarMigration = readFileSync(
      'prisma/migrations/20261012000000_activity_canonical_json_scalar_fast_path/migration.sql',
      'utf8',
    );
    expect(authority.bodies.get('astr_canonical_json')).toBe(
      scalarMigration.split('AS $$')[1].split('$$;')[0],
    );
    const original = readFileSync(
      'prisma/migrations/20260913090000_activity_os_r4_d4_time_bucket_settlement/migration.sql',
      'utf8',
    );
    for (const [name, body] of authority.bodies) {
      const oldBody = original
        .split('CREATE FUNCTION ' + name + '(')[1]
        .split('AS $$')[1]
        .split('$$;')[0];
      if (name === 'astr_canonical_json') expect(body).not.toBe(oldBody);
      else expect(body).toBe(oldBody);
    }
  });

  it('rejects stale, drifted, missing, duplicate and extra installed definitions', () => {
    const authority = receiptSqlAuthority();
    const installed = [...authority.bodies].map(([name, body]) => ({ name, body }));
    const original = readFileSync(
      'prisma/migrations/20260913090000_activity_os_r4_d4_time_bucket_settlement/migration.sql',
      'utf8',
    );
    const oldCanonical = original
      .split('CREATE FUNCTION astr_canonical_json(')[1]
      .split('AS $$')[1]
      .split('$$;')[0];
    expect(
      receiptInstalledBodiesMatch(
        authority,
        installed.map((row) =>
          row.name === 'astr_canonical_json' ? { ...row, body: oldCanonical } : row,
        ),
      ),
    ).toBe(false);
    expect(
      receiptInstalledBodiesMatch(
        authority,
        installed.map((row, index) => (index === 1 ? { ...row, body: row.body + ' ' } : row)),
      ),
    ).toBe(false);
    expect(receiptInstalledBodiesMatch(authority, installed.slice(1))).toBe(false);
    expect(
      receiptInstalledBodiesMatch(authority, [installed[0], installed[0], ...installed.slice(2)]),
    ).toBe(false);
    expect(receiptInstalledBodiesMatch(authority, [...installed, installed[0]])).toBe(false);
  });
});

describe('D7 commit transaction observer pure controls', () => {
  it('isolates throwing error getters and output without replacing the original rejection', () => {
    const original = new Error('private original error');
    Object.defineProperty(original, 'stack', {
      get: () => {
        throw new Error('private getter');
      },
    });
    let errors = 0;
    const fallback = { expiredOperation: 'UNKNOWN', prismaModel: null, sourceFrames: [] };
    try {
      try {
        throw original;
      } catch (error) {
        expect(
          collectCommitDiagnostic(
            () => commitErrorLocation(error),
            fallback,
            () => {
              errors++;
            },
          ),
        ).toBe(fallback);
        collectCommitDiagnostic(
          () => {
            throw new Error('private output failure');
          },
          undefined,
          () => {
            errors++;
          },
        );
        throw error;
      }
    } catch (error) {
      expect(error).toBe(original);
    }
    expect(errors).toBe(2);
    expect(
      collectCommitDiagnostic(
        () => {
          throw original;
        },
        17,
        () => {
          throw original;
        },
      ),
    ).toBe(17);
  });

  it('preserves a returned callback value and records resolved settlement', async () => {
    const tx = {} as Prisma.TransactionClient;
    const value = { unchanged: true };
    const body = jest.fn(async (received: Prisma.TransactionClient) => {
      expect(received).toBe(tx);
      return value;
    });
    const run = jest.fn((callback: (client: Prisma.TransactionClient) => Promise<typeof value>) =>
      callback(tx),
    );
    const observation = createCommitTransactionObservation();
    await expect(observeCommitTransaction(body, run, observation)).resolves.toBe(value);
    expect(body).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(observation).toMatchObject({ transactionState: 'RESOLVED', callbackState: 'RETURNED' });
    expect(observation.callbackMs).toEqual(expect.any(Number));
    expect(observation.settlementAfterCallbackMs).toEqual(expect.any(Number));
  });

  it.each(['CALLBACK', 'AFTER_CALLBACK', 'BEFORE_CALLBACK'] as const)(
    'preserves the original rejection at %s without inventing commit success',
    async (at) => {
      const failure = new Error('synthetic-private-error');
      const body = jest.fn(async () => {
        if (at === 'CALLBACK') throw failure;
        return 17;
      });
      const run = jest.fn(async (callback: (tx: Prisma.TransactionClient) => Promise<number>) => {
        if (at === 'BEFORE_CALLBACK') throw failure;
        await callback({} as Prisma.TransactionClient);
        throw failure;
      });
      const observation = createCommitTransactionObservation();
      await expect(observeCommitTransaction(body, run, observation)).rejects.toBe(failure);
      expect(run).toHaveBeenCalledTimes(1);
      expect(body).toHaveBeenCalledTimes(at === 'BEFORE_CALLBACK' ? 0 : 1);
      expect(observation).toMatchObject({
        transactionState: 'REJECTED',
        callbackState:
          at === 'CALLBACK' ? 'THREW' : at === 'AFTER_CALLBACK' ? 'RETURNED' : 'NOT_ENTERED',
      });
      expect(JSON.stringify(observation)).not.toContain('synthetic-private-error');
    },
  );

  it.each([
    ['BEGIN', 'BEGIN'],
    ['SET TRANSACTION ISOLATION LEVEL READ COMMITTED', 'SET_TRANSACTION'],
    ['SET LOCAL lock_timeout = 4000', 'SET_LOCAL_LOCK_TIMEOUT'],
    ['COMMIT', 'COMMIT'],
    ['ROLLBACK', 'ROLLBACK'],
    ['SAVEPOINT private_name', 'SAVEPOINT'],
    ['RELEASE SAVEPOINT private_name', 'RELEASE'],
    ['SET private_setting = private_value', 'OTHER_CONTROL'],
    ['SELECT $1 /* COMMIT private_value */', null],
  ])('records only the fixed transaction-control kind %#', (query, expected) => {
    expect(classifyCommitControl(query)).toBe(expected);
  });

  it.each(['query', 'commit', 'rollback'])(
    'redacts error details while retaining explicit expired %s evidence',
    (operation) => {
      const failure = new Prisma.PrismaClientKnownRequestError(
        `private detail: A ${operation} cannot be executed on an expired transaction.`,
        { code: 'P2028', clientVersion: 'diagnostic', meta: { modelName: 'private_model' } },
      );
      failure.stack = [
        failure.message,
        '    at privateLabel (/private/root/src/modules/activities/correction-application.service.ts:1438:7)',
        '    at privateLabel (/private/root/src/private-data.ts:10:20)',
      ].join('\n');
      const result = commitErrorLocation(failure);
      expect(result).toEqual({
        expiredOperation: operation.toUpperCase(),
        prismaModel: null,
        sourceFrames: [
          {
            file: 'src/modules/activities/correction-application.service.ts',
            line: 1438,
            column: 7,
          },
        ],
      });
      expect(JSON.stringify(result)).not.toContain('private');
    },
  );

  it('leaves ambiguous expiry and untrusted source frames unknown', () => {
    const failure = new Error('Transaction already closed: private query detail');
    failure.stack = failure.message + '\n    at /private/query.ts:2:3';
    expect(commitErrorLocation(failure)).toEqual({
      expiredOperation: 'UNKNOWN',
      prismaModel: null,
      sourceFrames: [],
    });
  });
});

describe('D7 commit query observer pure controls', () => {
  it.each([
    ['BEGIN', 'transactionControl'],
    ['COMMIT', 'transactionControl'],
    ['ROLLBACK', 'transactionControl'],
    ['SELECT pg_advisory_xact_lock($1)', 'memberLocks'],
    ['UPDATE "public"."LedgerPostingBatch" SET "statusCode"=$1', 'postingBatchStateWrite'],
    ['UPDATE "AttendanceSettlementRun" SET "statusCode"=$1', 'settlementRunStateWrite'],
    [
      'UPDATE "ParticipantSettlementResultRevision" SET "statusCode"=$1',
      'resultRevisionStateWrite',
    ],
    [
      'WITH target AS (SELECT $1) UPDATE "ParticipantServiceSegmentRevision" SET "statusCode"=$2',
      'segmentRevisionStateWrite',
    ],
    ['INSERT INTO "public"."audit_logs" VALUES ($1)', 'auditWrite'],
    ['INSERT INTO "public"."notification_outbox_intents" VALUES ($1)', 'notificationWrite'],
    ['SELECT * FROM "public"."role_bindings" WHERE "principalId"=$1', 'authorizationRead'],
    ['SELECT * FROM "User" WHERE id=$1', 'identityRead'],
    ['SELECT * FROM "CorrectionPendingSegmentRevision"', 'pendingMaterialization'],
    ['INSERT INTO "CorrectionTimeAllocationBinding" VALUES ($1)', 'timeAllocationMaterialization'],
    ['INSERT INTO "ParticipationTimeCorrectionCommitReceipt" VALUES ($1)', 'correctionReceipt'],
    ['SELECT * FROM "ParticipationLedgerEntry" GROUP BY "memberId"', 'ledgerDeltas'],
    ['SELECT DISTINCT "memberId" FROM "ParticipantServiceSegmentRevision"', 'draftSegmentMembers'],
    [
      'UPDATE "ParticipantServiceSegmentRevision" SET "effectiveBatchId"=$1',
      'segmentMaterialization',
    ],
    ['SELECT * FROM "MemberContributionDayState"', 'dayStates'],
    ['SELECT $1 FROM "unregistered_private_table"', 'other'],
  ])('classifies fixed statement shape %#', (query, label) => {
    expect(classifyCommitQuery(query)).toBe(label);
  });

  it('aggregates counts, total and maximum without retaining query or private input', () => {
    const timing = createCommitQueryTiming();
    const privateDetail = 'synthetic-private-value-not-for-output';
    recordCommitQueryTiming(timing, 'SELECT $1 /* ' + privateDetail + ' */', 1.2);
    recordCommitQueryTiming(timing, 'SELECT $1 /* ' + privateDetail + ' */', 4.4);
    recordCommitQueryTiming(timing, 'COMMIT', 2.3);
    expect(timing.other).toEqual({ count: 2, durationMs: 5, maxDurationMs: 4 });
    expect(timing.transactionControl).toEqual({ count: 1, durationMs: 2, maxDurationMs: 2 });
    expect(Object.values(timing).reduce((total, bucket) => total + bucket.count, 0)).toBe(3);
    expect(JSON.stringify(timing)).not.toContain(privateDetail);
    expect(JSON.stringify(timing)).not.toContain('SELECT');
  });
});

const START = new Date('2020-03-01T08:00:00.000Z');
const END = new Date('2020-03-01T09:00:00.000Z');
const WORKER = 98;
const USE_DEDICATED_W98 = process.env.SRVF_D7_2_W98 === '1';
const DEFINITION: TimePolicyDefinition = {
  defaultCategory: 'volunteer_service',
  roleMappings: [],
  allowSplit: true,
  specialIntervals: {
    preparation: { mode: 'exclude' },
    duty: { mode: 'exclude' },
    travel: { mode: 'exclude' },
  },
  rounding: { mode: 'floor', quantumSeconds: 60 },
  evidence: { requiredSources: [], requireManualRecognition: false },
  manualAdjustment: { enabled: true, reasonRequired: true, evidenceRequired: false },
};

describe('D7-1 recognition correction real transaction', () => {
  let f: D13Fixture;
  let actor: CurrentUserPayload;
  const meta = { requestId: 'd5-e2e', ip: null, ua: null };
  async function probePreparedCommitPhase(
    activityId: string,
    requestId: string,
    baseVersionId: string,
    prepared: { applicationId: string; postingBatchId: string },
    probe: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    const reviewer = await f.db.user.findUniqueOrThrow({
      where: { id: f.reviewer.id },
      select: { id: true, memberId: true, username: true, role: true, status: true },
    });
    await probeOpenCorrectionCommit(
      prepared.applicationId,
      () =>
        humanCorrectionTestService(f, ActivityTimeCorrectionCommandService).commit(
          activityId,
          requestId,
          {
            expectedBaseSettlementVersionId: baseVersionId,
            correctionApplicationId: prepared.applicationId,
            postingBatchId: prepared.postingBatchId,
            operationKey: f.key('guard_probe_commit'),
          },
          reviewer,
          meta,
        ),
      probe,
    );
  }
  const previousGate = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
  const originalEnvironment = {
    worker: process.env.JEST_WORKER_ID,
    databaseUrl: process.env.DATABASE_URL,
    storageRoot: process.env.STORAGE_LOCAL_ROOT,
  };
  beforeAll(async () => {
    // Direct maintenance validation uses only the approved w98 clone. CI keeps
    // its assigned worker and its existing lifecycle unchanged.
    if (USE_DEDICATED_W98) {
      process.env.JEST_WORKER_ID = String(WORKER);
      loadTestEnv();
      process.env.STORAGE_LOCAL_ROOT = `./tmp/storage-w${WORKER}`;
      assertTestDatabaseUrl(r5CiTestDatabaseUrl());
      await scratchLifecycle.drop(WORKER);
      await scratchLifecycle.create(deriveTestDbName());
      execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
        env: process.env,
        stdio: 'pipe',
      });
    }
    assertTestDatabaseUrl(r5CiTestDatabaseUrl());
  }, 120000);
  beforeEach(async () => {
    // Test-process configuration only. Never changes an application instance or deployment Gate.
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    f = await createD13Fixture();
    actor = {
      id: f.creator.id,
      memberId: f.creator.memberId,
      role: Role.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      username: 'd4-fixture',
    };
    const codes = [
      'activity.time-settlement.read',
      'activity.time-settlement.prepare',
      'activity.time-allocation.recognize',
      'activity.settlement-submit.record',
    ];
    const role = await f.db.rbacRole.create({
      data: { code: f.key('d4_role'), displayName: 'D4 explicit fixture' },
    });
    for (const code of codes) {
      const permission = await f.db.permission.upsert({
        where: { code },
        update: {},
        create: {
          code,
          module: 'activity',
          action: code.split('.')[1],
          resourceType: code.split('.')[2],
        },
      });
      await f.db.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    }
    await f.db.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: actor.id,
        roleId: role.id,
        scopeType: BindingScopeType.ORGANIZATION,
        scopeOrgId: f.organizationId,
      },
    });
    await f.db.contributionRule.create({
      data: {
        activityTypeCode: 'event_support',
        attendanceRoleCode: 'service',
        pointsBelow: 2,
        status: 'ACTIVE',
      },
    });
  }, 120000);
  afterEach(async () => {
    try {
      jest.restoreAllMocks();
      await closeD13Fixture(f);
      if (previousGate === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
      else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = previousGate;
    } finally {
      for (const work of deferredD7Diagnostics.splice(0))
        safeD7Diagnostic(work, () => activeSetupObservation?.fault());
      activeSetupObservation?.emit();
      activeSetupObservation = undefined;
    }
  });
  afterAll(async () => {
    if (!USE_DEDICATED_W98) return;
    try {
      await scratchLifecycle.drop(WORKER);
    } finally {
      restoreEnvironment('JEST_WORKER_ID', originalEnvironment.worker);
      restoreEnvironment('DATABASE_URL', originalEnvironment.databaseUrl);
      restoreEnvironment('STORAGE_LOCAL_ROOT', originalEnvironment.storageRoot);
    }
  }, 120000);

  function restoreEnvironment(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  async function prepareSource(
    options: {
      noEvents?: boolean;
      definition?: TimePolicyDefinition;
      batch?: boolean;
      beforeSeal?: (draft: {
        activityId: string;
        sessionId: string;
        positionId: string;
      }) => Promise<void>;
    } = {},
  ) {
    const draft = await createD13Draft(f, { withPosition: true });
    if (!draft.positionId) throw new Error('source position required');
    const pointer = await createD13ActivePolicy(f, options.definition ?? DEFINITION, {
      effectiveFrom: '1900-01-01T00:00:00.000Z',
      effectiveUntil: '2101-01-01T00:00:00.000Z',
    });
    const selectionResponse = await request(httpServer(f.app))
      .patch(`${D13_APP}/${draft.activityId}/time-policy-selection`)
      .set('Authorization', f.creator.auth)
      .send({
        operationKey: f.key('selection'),
        expectedRevision: 0,
        changes: [
          explicitTimePolicyChange(pointer, {
            layerCode: 'activity',
            sessionId: null,
            positionId: null,
          }),
        ],
      })
      .expect(200);
    const selection = await f.db.activityTimePolicySelectionRevision.findUniqueOrThrow({
      where: { id: selectionResponse.body.data.selectionRevisionId as string },
    });
    // Keep creation HTTP's future-time checks; afterwards construct a fixed historical event fixture.
    await f.db.activity.update({
      where: { id: draft.activityId },
      data: { startAt: START, endAt: END, statusCode: 'published' },
    });
    await f.db.activitySession.update({
      where: { id: draft.sessionId },
      data: {
        startAt: START,
        endAt: END,
        checkInOpenAt: START,
        checkInCloseAt: END,
        checkOutOpenAt: START,
        checkOutCloseAt: END,
      },
    });
    await f.db.activitySessionPosition.update({
      where: { id: draft.positionId },
      data: { startAt: START, endAt: END },
    });
    await f.db.activityResponsibilityAssignment.create({
      data: {
        activityId: draft.activityId,
        memberId: f.creator.memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: actor.id,
        source: 'publish',
      },
    });
    const review = await f.db.activityPublishReview.create({
      data: {
        activityId: draft.activityId,
        requestType: 'initial',
        requestVersion: 1,
        baseRevision: 0,
        status: 'approved',
        snapshot: {},
        directPublish: true,
        submittedByUserId: actor.id,
        submittedAt: START,
        reviewedByUserId: actor.id,
        reviewedAt: START,
      },
    });
    await f.db.activityRuleSnapshot.create({
      data: {
        activityId: draft.activityId,
        workflowRevision: 0,
        timePolicySelectionRevisionId: selection.id,
        resolvedConfig: {
          sessions: [
            {
              sessionId: draft.sessionId,
              positions: [{ positionId: draft.positionId, attendanceRoleCode: 'service' }],
            },
          ],
          timePolicyPointers: {
            selectionRevisionId: selection.id,
            selectionRevision: selection.revision,
            selectionHash: selection.selectionHash,
            selection: selection.selectionJson,
          },
        },
        snapshotHash: 'a'.repeat(64),
        createdByReviewId: review.id,
        createdAt: new Date('2019-12-01T00:00:00.000Z'),
      },
    });
    const registration = await f.db.activityRegistration.create({
      data: { activityId: draft.activityId, memberId: f.creator.memberId, statusCode: 'pass' },
    });
    const identity = await f.db.activityParticipationIdentity.create({
      data: {
        activityId: draft.activityId,
        sessionId: draft.sessionId,
        registrationId: registration.id,
        memberId: f.creator.memberId,
        currentStatusCode: 'pass',
        currentPositionId: draft.positionId,
        populationIncluded: true,
      },
    });
    if (!options.noEvents) {
      const eventIds: string[] = [];
      for (const [type, at] of [
        ['check_in', START],
        ['check_out', END],
      ] as const) {
        const event = await f.db.attendancePunchEvent.create({
          data: {
            activityId: draft.activityId,
            sessionId: draft.sessionId,
            positionId: draft.positionId,
            participationIdentityId: identity.id,
            memberId: f.creator.memberId,
            eventTypeCode: type,
            sourceCode: 'self_qr',
            occurredAt: at,
            receivedAt: at,
            operatorUserId: actor.id,
            eventKey: f.key(type),
            requestHash: 'b'.repeat(64),
            evidenceRevision: 0,
          },
        });
        eventIds.push(event.id);
      }
      await f.db.participantServiceSegmentRevision.create({
        data: {
          participationIdentityId: identity.id,
          segmentKey: '0001',
          revision: 1,
          sourceCheckInEventId: eventIds[0],
          sourceCloseEventId: eventIds[1],
          resultCode: 'valid',
          statusCode: 'draft',
          checkInAt: START,
          checkOutAt: END,
          serviceHours: 1,
          lateFlag: false,
          earlyLeaveFlag: false,
        },
      });
    }
    await options.beforeSeal?.({ ...draft, positionId: draft.positionId });
    await observeD7Setup(activeSetupObservation, 'seal', null, () =>
      f.app.get(EvidenceSealService).seal(draft.activityId, actor, meta),
    );
    let generated: Pick<
      SettlementDraftResult,
      | 'settlementRunId'
      | 'settlementVersionId'
      | 'settlementVersion'
      | 'evidenceSealId'
      | 'contentHash'
      | 'blockedItemCount'
    >;
    if (options.batch) {
      const response = await observeD7Setup(activeSetupObservation, 'generate', null, () =>
        post(`${D13_APP}/${draft.activityId}/settlement/generate`, {
          operationKey: f.key('capacity_generate'),
        }),
      );
      expect(response.outcome).toBe('job');
      const processed = await observeD7Setup(activeSetupObservation, 'generateDrain', null, () =>
        f.app.get(ActivityBatchWorker).drainOnce(),
      );
      expect(processed).toMatchObject({ jobId: response.jobId, itemsProcessed: 1, itemsFailed: 0 });
      const job = await f.db.activityBatchJob.findUniqueOrThrow({
        where: { id: response.jobId as string },
      });
      expect({ status: job.statusCode, error: job.lastErrorCode }).toEqual({
        status: 'succeeded',
        error: null,
      });
      if (!job.settlementVersionId) throw new Error('batch draft result required');
      const version = await f.db.attendanceSettlementVersion.findUniqueOrThrow({
        where: { id: job.settlementVersionId },
      });
      const resolved = await countResolvedDraftItems(f.db, version.id);
      generated = {
        settlementRunId: version.settlementRunId,
        settlementVersionId: version.id,
        settlementVersion: version.version,
        evidenceSealId: version.evidenceSealId,
        contentHash: version.contentHash,
        blockedItemCount: version.sessionParticipationCount - resolved,
      };
    } else
      generated = await f.app.get(SettlementDraftService).generate(draft.activityId, actor, meta);
    if (options.noEvents) {
      await f.app.get(SettlementDraftService).updateItem({
        activityId: draft.activityId,
        participationIdentityId: identity.id,
        expectedDraftVersion: generated.settlementVersion,
        resultCode: 'absent',
        recognizedServiceHours: 0,
        recognizedContributionPoints: 0,
        reason: '明确无参与证据',
      });
      const version = await f.db.attendanceSettlementVersion.findFirstOrThrow({
        where: { settlementRunId: generated.settlementRunId, statusCode: 'draft' },
        orderBy: { version: 'desc' },
      });
      generated = {
        ...generated,
        settlementVersion: version.version,
        settlementVersionId: version.id,
        contentHash: version.contentHash,
      };
    } else expect(generated.blockedItemCount).toBe(0);
    const seal = await f.db.evidenceSeal.findUniqueOrThrow({
      where: { id: generated.evidenceSealId },
    });
    const source = await f.db.participantServiceSegmentRevision.findFirst({
      where: { participationIdentityId: identity.id, statusCode: 'draft' },
    });
    const proof = {
      expectedDraftVersion: generated.settlementVersion,
      expectedEvidenceSealId: seal.id,
      expectedEvidenceRevision: seal.evidenceRevision,
      expectedPopulationRevision: seal.populationRevision,
      expectedWorkflowRevision: seal.workflowRevision,
    };
    return {
      ...draft,
      identityId: identity.id,
      source,
      generated,
      proof,
      url: `${D13_APP}/${draft.activityId}/time-settlement`,
    };
  }

  async function post(url: string, payload: object) {
    const response = await request(httpServer(f.app))
      .post(url)
      .set('Authorization', f.creator.auth)
      .send(payload);
    expect({
      status: response.status,
      code: response.body.code,
      message: response.body.message,
    }).toEqual({ status: 200, code: 0, message: expect.any(String) });
    return response.body.data;
  }
  function prepareCommand(p: Awaited<ReturnType<typeof prepareSource>>, expectedTimeRevision = 0) {
    return {
      operationKey: f.key('prepare'),
      expectedDraftVersion: p.proof.expectedDraftVersion,
      expectedEvidenceSealId: p.proof.expectedEvidenceSealId,
      expectedTimeRevision,
    };
  }
  async function recognize(p: Awaited<ReturnType<typeof prepareSource>>) {
    if (!p.source) throw new Error('expected source');
    return post(`${p.url}/allocations`, {
      ...p.proof,
      operationKey: f.key('recognize'),
      sourceSegmentId: p.source.id,
      expectedRevision: 0,
      recognitionModeCode: 'automatic',
      evidenceAttachmentIds: [],
    });
  }

  async function createCapacitySource(population: number) {
    const members = new Map<string, string>();
    const sources: Array<{
      id: string;
      identityId: string;
      memberId: string;
      segmentKey: string;
      revision: number;
      start: Date;
      end: Date;
    }> = [];
    const p = await prepareSource({
      batch: population === REGULAR_PARTICIPANTS,
      beforeSeal: async (draft) => {
        // All evidence exists BEFORE the real seal and legacy draft generation.
        for (let offset = 0; offset < population - 1; offset += 100) {
          const people = Array.from({ length: Math.min(100, population - 1 - offset) }, (_, i) => ({
            index: offset + i,
            memberId: f.key('capacity_member'),
            registrationId: f.key('capacity_registration'),
            identityId: f.key('capacity_identity'),
          }));
          for (const person of people) members.set(person.identityId, person.memberId);
          const events: Prisma.AttendancePunchEventCreateManyInput[] = [];
          const segments: Prisma.ParticipantServiceSegmentRevisionCreateManyInput[] = [];
          for (const person of people) {
            for (let j = 0; j < (person.index === 0 ? 9 : 5); j++) {
              // Distinct instants avoid relying on random event IDs to order close/open ties.
              const start = new Date(START.getTime() + j * 60001);
              const end = new Date(start.getTime() + 60000);
              const eventIds = [f.key('capacity_in'), f.key('capacity_out')];
              for (const [k, at] of [start, end].entries())
                events.push({
                  id: eventIds[k],
                  activityId: draft.activityId,
                  sessionId: draft.sessionId,
                  positionId: draft.positionId,
                  participationIdentityId: person.identityId,
                  memberId: person.memberId,
                  eventTypeCode: k === 0 ? 'check_in' : 'check_out',
                  sourceCode: 'self_qr',
                  occurredAt: at,
                  receivedAt: at,
                  operatorUserId: actor.id,
                  eventKey: f.key('capacity_event'),
                  requestHash: 'b'.repeat(64),
                  evidenceRevision: 0,
                });
              const source = {
                id: f.key('capacity_segment'),
                identityId: person.identityId,
                memberId: person.memberId,
                segmentKey: String(j + 1).padStart(4, '0'),
                revision: 1,
                start,
                end,
              };
              sources.push(source);
              segments.push({
                id: source.id,
                participationIdentityId: person.identityId,
                segmentKey: source.segmentKey,
                revision: 1,
                sourceCheckInEventId: eventIds[0],
                sourceCloseEventId: eventIds[1],
                resultCode: 'valid',
                statusCode: 'draft',
                checkInAt: start,
                checkOutAt: end,
                serviceHours: 0.02,
                lateFlag: false,
                earlyLeaveFlag: false,
              });
            }
          }
          const fixtureTiming =
            population === REGULAR_PARTICIPANTS
              ? new D7FixtureTiming(offset, people.length)
              : undefined;
          try {
            await observeD7FixtureAsync(fixtureTiming, 'transaction', () =>
              f.db.$transaction(
                (tx) =>
                  observeD7FixtureAsync(fixtureTiming, 'callback', async () => {
                    await observeD7FixtureAsync(fixtureTiming, 'member', () =>
                      tx.member.createMany({
                        data: observeD7FixtureSync(fixtureTiming, 'memberArgs', () =>
                          people.map((person) => ({
                            id: person.memberId,
                            memberNo: person.memberId,
                            ...memberIdentityData('D4 capacity fixture'),
                          })),
                        ),
                      }),
                    );
                    await observeD7FixtureAsync(fixtureTiming, 'registration', () =>
                      tx.activityRegistration.createMany({
                        data: observeD7FixtureSync(fixtureTiming, 'registrationArgs', () =>
                          people.map((person) => ({
                            id: person.registrationId,
                            activityId: draft.activityId,
                            memberId: person.memberId,
                            statusCode: 'pass',
                          })),
                        ),
                      }),
                    );
                    await observeD7FixtureAsync(fixtureTiming, 'identity', () =>
                      tx.activityParticipationIdentity.createMany({
                        data: observeD7FixtureSync(fixtureTiming, 'identityArgs', () =>
                          people.map((person) => ({
                            id: person.identityId,
                            activityId: draft.activityId,
                            sessionId: draft.sessionId,
                            registrationId: person.registrationId,
                            memberId: person.memberId,
                            currentStatusCode: 'pass',
                            populationIncluded: true,
                            currentPositionId: draft.positionId,
                          })),
                        ),
                      }),
                    );
                    await observeD7FixtureAsync(fixtureTiming, 'punch', () =>
                      tx.attendancePunchEvent.createMany({ data: events }),
                    );
                    await observeD7FixtureAsync(fixtureTiming, 'segment', () =>
                      tx.participantServiceSegmentRevision.createMany({ data: segments }),
                    );
                  }),
                { timeout: 30000 },
              ),
            );
          } finally {
            deferD7Diagnostic(() => fixtureTiming?.emit());
          }
        }
      },
    });
    if (!p.source) throw new Error('capacity source required');
    // Generation may supersede pre-seal fixture rows; use its actual current truth, never stale IDs.
    const currentSources = await f.db.participantServiceSegmentRevision.findMany({
      where: {
        identity: { activityId: p.activityId },
        statusCode: 'draft',
        participationIdentityId: { not: p.identityId },
      },
      select: {
        id: true,
        participationIdentityId: true,
        segmentKey: true,
        revision: true,
        checkInAt: true,
        checkOutAt: true,
        identity: { select: { memberId: true } },
      },
    });
    sources.length = 0;
    for (const source of currentSources) {
      if (!source.checkInAt || !source.checkOutAt)
        throw new Error('closed current source required');
      sources.push({
        id: source.id,
        identityId: source.participationIdentityId,
        memberId: source.identity.memberId,
        segmentKey: source.segmentKey,
        revision: source.revision,
        start: source.checkInAt,
        end: source.checkOutAt,
      });
    }
    expect(sources).toHaveLength(population === 1 ? 0 : (population - 1) * 5 + 4);
    const slicesFor = (start: Date, end: Date, extra = false): ActivityTimeAllocationSliceInput[] =>
      (
        [
          'volunteer_service',
          'training',
          'organization',
          'non_creditable',
          'volunteer_service',
          ...(extra ? ['training' as const] : []),
        ] as const
      ).map((categoryCode, i) => ({
        categoryCode,
        intervalKindCode: 'service_segment',
        startAt: new Date(
          start.getTime() + ((end.getTime() - start.getTime()) * i) / (extra ? 6 : 5),
        ).toISOString(),
        endAt: new Date(
          start.getTime() + ((end.getTime() - start.getTime()) * (i + 1)) / (extra ? 6 : 5),
        ).toISOString(),
      }));
    const recognition = await post(`${p.url}/allocations`, {
      ...p.proof,
      operationKey: f.key('capacity_manual'),
      sourceSegmentId: p.source.id,
      expectedRevision: 0,
      recognitionModeCode: 'manual',
      manualReason: '多段分配来源验证',
      evidenceAttachmentIds: [],
      slices: slicesFor(START, END).map(({ categoryCode, startAt, endAt }) => ({
        categoryCode,
        startAt,
        endAt,
      })),
    });
    const prototype = await f.db.participantTimeAllocationRevision.findUniqueOrThrow({
      where: { id: recognition.allocationRevisionId as string },
    });
    const receipt = await f.db.participantTimeAllocationCommandReceipt.findFirstOrThrow({
      where: { allocationRevisionId: prototype.id },
    });
    for (let offset = 0; offset < sources.length; offset += 100) {
      const parents: Prisma.ParticipantTimeAllocationRevisionCreateManyInput[] = [];
      const slices: Prisma.ParticipantTimeAllocationSliceCreateManyInput[] = [];
      const receipts: Prisma.ParticipantTimeAllocationCommandReceiptCreateManyInput[] = [];
      for (const source of sources.slice(offset, offset + 100)) {
        const id = f.key('capacity_allocation');
        const input = slicesFor(source.start, source.end, false);
        const { manifest, allocationHash } = buildActivityTimeAllocationManifest(input);
        parents.push({
          ...prototype,
          id,
          sliceCount: input.length,
          participationIdentityId: source.identityId,
          memberId: source.memberId,
          segmentKey: source.segmentKey,
          sourceSegmentId: source.id,
          sourceSegmentRevision: source.revision,
          allocationJson: {
            schemaVersion: manifest.schemaVersion,
            slices: Object.fromEntries(
              Object.entries(manifest.slices).map(([key, value]) => [key, { ...value }]),
            ),
          },
          allocationHash,
        });
        input.forEach((slice, ordinal) =>
          slices.push({
            id: f.key('capacity_slice'),
            allocationRevisionId: id,
            activityId: p.activityId,
            ordinal,
            categoryCode: slice.categoryCode,
            intervalKindCode: slice.intervalKindCode,
            startAt: new Date(slice.startAt),
            endAt: new Date(slice.endAt),
          }),
        );
        receipts.push({
          ...receipt,
          id: f.key('capacity_receipt'),
          allocationRevisionId: id,
          operationKey: f.key('capacity_operation'),
          resultJson: {
            schemaVersion: 1,
            activityId: p.activityId,
            allocationRevisionId: id,
            revision: 1,
            sourceSegmentId: source.id,
            sourceSegmentRevision: source.revision,
            recognitionModeCode: 'manual',
            allocationHash,
            sliceCount: input.length,
            evidenceCount: 0,
            createdAt: prototype.createdAt.toISOString(),
          },
        });
      }
      // Parent, complete children and receipt commit together; all database guards remain enabled.
      const setupBatch: D7SetupBatch = {
        family: 'draftAllocations',
        offset,
        total: sources.length,
        parents: parents.length,
        slices: slices.length,
        evidence: 0,
        receipts: receipts.length,
      };
      await observeD7Setup(activeSetupObservation, 'batchTransaction', setupBatch, () =>
        f.db.$transaction(
          async (tx) =>
            observeD7Setup(activeSetupObservation, 'batchCallback', setupBatch, () =>
              (async () => {
                await observeD7Setup(activeSetupObservation, 'batchParents', setupBatch, () =>
                  tx.participantTimeAllocationRevision.createMany({ data: parents }),
                );
                await observeD7Setup(activeSetupObservation, 'batchSlices', setupBatch, () =>
                  tx.participantTimeAllocationSlice.createMany({ data: slices }),
                );
                await observeD7Setup(activeSetupObservation, 'batchReceipt', setupBatch, () =>
                  tx.participantTimeAllocationCommandReceipt.createMany({ data: receipts }),
                );
              })(),
            ),
          { timeout: 30000 },
        ),
      );
    }
    // Preserve the input bindings from registration, before any allocation readback.
    const sample = timeSample(population, p.identityId, [...members.keys()]);
    members.set(p.identityId, f.creator.memberId);
    return { ...p, sample: { ...sample, members } };
  }

  async function createClassifiedPostingFixture(timeRevisionId: string, totalCount: number) {
    const timeRevision = await f.db.activitySettlementTimeRevision.findUniqueOrThrow({
      where: { id: timeRevisionId },
    });
    const finalActor: CurrentUserPayload = {
      id: f.reviewer.id,
      memberId: f.reviewer.memberId,
      role: Role.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      username: 'd6-final-reviewer',
    };
    const permission = await f.db.permission.upsert({
      where: { code: 'activity.settlement-final-review.record' },
      update: {},
      create: {
        code: 'activity.settlement-final-review.record',
        module: 'activity',
        action: 'record',
        resourceType: 'settlement-final-review',
      },
    });
    const finalRole = await f.db.rbacRole.create({
      data: { code: f.key('final'), displayName: 'D6 final fixture' },
    });
    await f.db.rolePermission.create({
      data: { roleId: finalRole.id, permissionId: permission.id },
    });
    await f.db.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: finalActor.id,
        roleId: finalRole.id,
        scopeType: BindingScopeType.ORGANIZATION,
        scopeOrgId: f.organizationId,
      },
    });
    // Reviewed source fixture; review commands themselves remain covered by their unchanged suites.
    await f.db.settlementReviewAction.create({
      data: {
        settlementVersionId: timeRevision.settlementVersionId,
        stageCode: 'final',
        actionCode: 'approve',
        actorUserId: finalActor.id,
        actedAt: END,
        operationKey: f.key('final_review'),
      },
    });
    await f.db.attendanceSettlementVersion.update({
      where: { id: timeRevision.settlementVersionId },
      data: { statusCode: 'approved' },
    });
    await f.db.attendanceSettlementRun.update({
      where: { id: timeRevision.settlementRunId },
      data: { statusCode: 'posting' },
    });
    const batch = await f.db.ledgerPostingBatch.create({
      data: {
        settlementRunId: timeRevision.settlementRunId,
        settlementVersionId: timeRevision.settlementVersionId,
        batchRevision: 1,
        statusCode: 'preparing',
        requestKey: f.key('batch'),
        totalCount,
        preparedByUserId: finalActor.id,
      },
    });
    return { timeRevision, finalActor, finalRole, batch };
  }

  /**
   * A D4 sealed-draft allocation proves a draft calculation, while D7-2 deliberately accepts
   * only the later committed-source allocation chain.  Build that real D3-shaped predecessor
   * after the initial ledger commit: the creator goes through its service command, and the
   * remaining scale fixture rows copy their already-validated allocation/slice/evidence facts
   * into a new immutable revision with a matching committed-source receipt.
   */
  async function materializeCommittedAllocationFacts(p: Awaited<ReturnType<typeof prepareSource>>) {
    const sources = await f.db.participantServiceSegmentRevision.findMany({
      where: {
        identity: { activityId: p.activityId },
        statusCode: 'committed',
        resultCode: 'valid',
      },
      select: { id: true, participationIdentityId: true },
      orderBy: [{ participationIdentityId: 'asc' }, { segmentKey: 'asc' }],
    });
    const sourceIds = sources.map((row) => row.id);
    const readDraftAllocations = (sourceSegmentIds: string[]) =>
      f.db.participantTimeAllocationRevision.findMany({
        where: {
          activityId: p.activityId,
          sourceSegmentId: { in: sourceSegmentIds },
          settlementDraftVersionId: { not: null },
        },
        include: {
          slices: { orderBy: { ordinal: 'asc' } },
          evidence: { orderBy: { ordinal: 'asc' } },
        },
        orderBy: [{ participationIdentityId: 'asc' }, { segmentKey: 'asc' }, { revision: 'asc' }],
      });
    const draftAllocations: Awaited<ReturnType<typeof readDraftAllocations>> = [];
    // 1000 人有 5000 个来源段。保留分批读取，避免大批 IN 触发数据库栈深限制。
    // 读取的仍是同一冻结来源集合。
    for (let offset = 0; offset < sourceIds.length; offset += 500) {
      draftAllocations.push(...(await readDraftAllocations(sourceIds.slice(offset, offset + 500))));
    }
    const bySourceId = new Map(draftAllocations.map((row) => [row.sourceSegmentId, row]));
    if (sources.length === 0 || bySourceId.size !== sources.length)
      throw new Error('complete sealed-draft allocation source set required');
    if (sources.length > 1) {
      expect(draftAllocations).toHaveLength(sources.length);
      expect(draftAllocations.every((row) => row.sliceCount === 5 && row.slices.length === 5)).toBe(
        true,
      );
    }
    const creatorSource = sources.find((row) => row.participationIdentityId === p.identityId);
    if (!creatorSource) throw new Error('creator committed source required');
    const creatorDraftAllocation = bySourceId.get(creatorSource.id);
    if (!creatorDraftAllocation) throw new Error('creator sealed-draft allocation required');

    const creatorCommitted = await f.app.get(ActivityTimeAllocationService).recognize(
      p.activityId,
      {
        operationKey: f.key('committed_allocation'),
        sourceSegmentId: creatorSource.id,
        expectedRevision: creatorDraftAllocation.revision,
        recognitionModeCode: 'automatic',
        evidenceAttachmentIds: [],
      },
      actor,
      meta,
    );
    if (creatorCommitted.revision !== creatorDraftAllocation.revision + 1)
      throw new Error('creator committed allocation revision required');

    const remaining = draftAllocations.filter((row) => row.id !== creatorDraftAllocation.id);
    for (let offset = 0; offset < remaining.length; offset += 100) {
      const parents: Prisma.ParticipantTimeAllocationRevisionCreateManyInput[] = [];
      const slices: Prisma.ParticipantTimeAllocationSliceCreateManyInput[] = [];
      const evidence: Prisma.ParticipantTimeAllocationEvidenceCreateManyInput[] = [];
      const receipts: Prisma.ParticipantTimeAllocationCommandReceiptCreateManyInput[] = [];
      const createdAt = new Date();
      for (const row of remaining.slice(offset, offset + 100)) {
        const id = f.key('committed_allocation');
        const operationKey = f.key('committed_allocation_command');
        const evidenceAttachmentIds = row.evidence.map((item) => item.attachmentId).sort();
        const manualSlices: ActivityTimeAllocationSliceInput[] = row.slices.map((slice) => {
          if (
            slice.intervalKindCode !== 'service_segment' ||
            !['volunteer_service', 'training', 'organization', 'non_creditable'].includes(
              slice.categoryCode,
            )
          ) {
            throw new Error('canonical committed allocation slice required');
          }
          return {
            categoryCode: slice.categoryCode as ActivityTimeAllocationSliceInput['categoryCode'],
            intervalKindCode: 'service_segment',
            startAt: slice.startAt.toISOString(),
            endAt: slice.endAt.toISOString(),
          };
        });
        const command: ActivityTimeAllocationCommand =
          row.recognitionModeCode === 'automatic'
            ? {
                operationKey,
                sourceSegmentId: row.sourceSegmentId,
                expectedRevision: row.revision,
                recognitionModeCode: 'automatic',
                manualReason: null,
                slices: [],
                evidenceAttachmentIds,
              }
            : row.recognitionModeCode === 'manual' && row.manualReason !== null
              ? {
                  operationKey,
                  sourceSegmentId: row.sourceSegmentId,
                  expectedRevision: row.revision,
                  recognitionModeCode: 'manual',
                  manualReason: row.manualReason,
                  slices: manualSlices,
                  evidenceAttachmentIds,
                }
              : (() => {
                  throw new Error('valid committed allocation recognition mode required');
                })();
        parents.push({
          id,
          createdAt,
          activityId: row.activityId,
          sessionId: row.sessionId,
          memberId: row.memberId,
          participationIdentityId: row.participationIdentityId,
          segmentKey: row.segmentKey,
          revision: row.revision + 1,
          previousAllocationRevisionId: row.id,
          sourceSegmentId: row.sourceSegmentId,
          sourceSegmentRevision: row.sourceSegmentRevision,
          sourcePositionId: row.sourcePositionId,
          ruleSnapshotId: row.ruleSnapshotId,
          ruleSnapshotHash: row.ruleSnapshotHash,
          timePolicySelectionRevisionId: row.timePolicySelectionRevisionId,
          selectionHash: row.selectionHash,
          policyId: row.policyId,
          policyVersionId: row.policyVersionId,
          definitionHash: row.definitionHash,
          evaluatorVersion: row.evaluatorVersion,
          settlementDraftVersionId: null,
          settlementEvidenceSealId: null,
          settlementEvidenceRevision: null,
          settlementPopulationRevision: null,
          settlementWorkflowRevision: null,
          settlementDraftContentHash: null,
          correctionPendingAllocationId: null,
          recognitionModeCode: row.recognitionModeCode,
          manualReason: row.manualReason,
          allocationJson: row.allocationJson as Prisma.InputJsonValue,
          allocationHash: row.allocationHash,
          sliceCount: row.sliceCount,
          createdByUserId: row.createdByUserId,
        });
        slices.push(
          ...row.slices.map((slice) => ({
            id: f.key('committed_allocation_slice'),
            allocationRevisionId: id,
            activityId: row.activityId,
            ordinal: slice.ordinal,
            categoryCode: slice.categoryCode,
            intervalKindCode: slice.intervalKindCode,
            startAt: slice.startAt,
            endAt: slice.endAt,
          })),
        );
        evidence.push(
          ...row.evidence.map((item) => ({
            id: f.key('committed_allocation_evidence'),
            allocationRevisionId: id,
            activityId: row.activityId,
            attachmentId: item.attachmentId,
            ordinal: item.ordinal,
          })),
        );
        receipts.push({
          id: f.key('committed_allocation_receipt'),
          actorUserId: row.createdByUserId,
          activityId: row.activityId,
          operationCode: 'recognize_time_allocation',
          operationKey,
          requestHash: activityTimeAllocationRequestHash(
            row.activityId,
            row.createdByUserId,
            command,
          ),
          allocationRevisionId: id,
          resultJson: {
            schemaVersion: 1,
            activityId: row.activityId,
            allocationRevisionId: id,
            revision: row.revision + 1,
            sourceSegmentId: row.sourceSegmentId,
            sourceSegmentRevision: row.sourceSegmentRevision,
            recognitionModeCode: row.recognitionModeCode,
            allocationHash: row.allocationHash,
            sliceCount: row.sliceCount,
            evidenceCount: evidenceAttachmentIds.length,
            createdAt: createdAt.toISOString(),
          },
          createdAt,
        });
      }
      const setupBatch: D7SetupBatch = {
        family: 'committedAllocations',
        offset,
        total: remaining.length,
        parents: parents.length,
        slices: slices.length,
        evidence: evidence.length,
        receipts: receipts.length,
      };
      await observeD7Setup(activeSetupObservation, 'batchTransaction', setupBatch, () =>
        f.db.$transaction(
          async (tx) =>
            observeD7Setup(activeSetupObservation, 'batchCallback', setupBatch, () =>
              (async () => {
                await observeD7Setup(activeSetupObservation, 'batchParents', setupBatch, () =>
                  tx.participantTimeAllocationRevision.createMany({ data: parents }),
                );
                await observeD7Setup(activeSetupObservation, 'batchSlices', setupBatch, () =>
                  tx.participantTimeAllocationSlice.createMany({ data: slices }),
                );
                if (evidence.length > 0)
                  await observeD7Setup(activeSetupObservation, 'batchEvidence', setupBatch, () =>
                    tx.participantTimeAllocationEvidence.createMany({ data: evidence }),
                  );
                await observeD7Setup(activeSetupObservation, 'batchReceipt', setupBatch, () =>
                  tx.participantTimeAllocationCommandReceipt.createMany({ data: receipts }),
                );
              })(),
            ),
          { timeout: 30000 },
        ),
      );
    }
  }

  async function diagnoseInitialPrepare<T>(
    run: () => Promise<T>,
    rollbackPrepare: () => Promise<unknown>,
    deadline: number,
    operation: 'prepare' | 'submit' = 'prepare',
  ): Promise<T> {
    assertTestDatabaseUrl(r5CiTestDatabaseUrl());
    await assertDiagnosticObserver();
    // Keep pure observer controls; extra database diagnostics require explicit opt-in.
    if (process.env.SRVF_D7_NATIVE_CHAIN_DIAGNOSTIC !== '1') return run();
    const chainMode = process.env.SRVF_D7_NATIVE_CHAIN_DIAGNOSTIC === '1';
    const chainEvents: Array<DiagnosticSettled & { ordinal: number }> = [];
    let chainFaults = 0;
    const nativeFailures: Array<{ label: string; error: unknown }> = [];
    let backendObservation: Record<string, unknown> | undefined;
    const calibration = {
      beforeMs: performance.now(),
      utcMs: Date.now(),
      afterMs: performance.now(),
      timeOriginMs: performance.timeOrigin,
    };
    const record = (row: DiagnosticSettled) => {
      if (!chainMode) return;
      try {
        if (chainEvents.length >= 4096) {
          chainFaults++;
          return;
        }
        chainEvents.push({ ...row, ordinal: chainEvents.length + 1 });
      } catch {
        chainFaults++;
      }
    };
    const rows: DiagnosticRow[] = [];
    const stages: DiagnosticRow[] = [];
    const measured = async <R>(label: string, work: () => Promise<R>): Promise<R> => {
      const started = performance.now();
      let outcome = 'ok';
      let code = '';
      try {
        return await work();
      } catch (error) {
        outcome = 'error';
        try {
          if (chainMode) nativeFailures.push({ label, error });
          code = diagnosticCode(error);
        } catch {
          code = 'unavailable';
          chainFaults++;
        }
        throw error;
      } finally {
        const ended = performance.now();
        try {
          stages.push({ label, elapsedMs: ended - started, outcome, code });
        } catch {
          chainFaults++;
        }
        record({
          label: 'phase.' + label,
          enteredMs: started,
          settledMs: ended,
          elapsedMs: ended - started,
          outcome,
          code,
        });
      }
    };
    const service = f.app.get(ActivityTimeSettlementService);
    const queries = f.app.get(ActivityTimeSettlementQueryService);
    const access = f.app.get(ActivityTimeSettlementAccessService);
    const prepare = service[operation].bind(service);
    const readDraft = queries.readDraftContextInTx.bind(queries);
    const readSources = queries.readSourceSetInTx.bind(queries);
    const evaluate = queries.evaluateInTx.bind(queries);
    const authorize = access.authorize.bind(access);
    type ReceiptHost = {
      receipt: (
        tx: Prisma.TransactionClient,
        actorId: string,
        operation: string,
        key: string,
        hash: string,
        result: Awaited<ReturnType<typeof service.prepare>>,
        createdAt: Date,
      ) => Promise<void>;
    };
    const receiptHost = service as unknown as ReceiptHost;
    const originalReceipt = receiptHost.receipt.bind(receiptHost);
    let reachedReceipt = false;
    let failedReceipt = false;
    let sqlMatches = false;
    let parentId: string | undefined;
    const report = (error: unknown) =>
      receiptEvidence('observer_error', { error: diagnosticCode(error) });
    const readAnchor = async (tx: Prisma.TransactionClient, id: string) => {
      const parent = await tx.activitySettlementTimeRevision.findUniqueOrThrow({ where: { id } });
      if (parent.kindCode !== 'draft') throw new Error('diagnostic requires draft anchor');
      return parent as unknown as Record<string, unknown>;
    };
    const plansInTx = async (tx: Prisma.TransactionClient, id: string, analyze: boolean) => {
      const authority = receiptSqlAuthority();
      const began = performance.now();
      try {
        const parent = await readAnchor(tx, id);
        if (!analyze) {
          if (performance.now() - began >= 200) {
            receiptEvidence('collection', {
              analyze,
              collected: 0,
              complete: false,
              reason: 'soft_stop',
            });
            return;
          }
          const installed = await tx.$queryRaw<Array<{ name: string; body: string }>>`
          SELECT p.proname AS name, p.prosrc AS body FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname IN (
            'astr_canonical_json', 'astr_source_set_document', 'astr_source_set_hash',
            'astr_bucket_content_hash', 'astr_receipt_complete_guard')`;
          const matches = receiptInstalledBodiesMatch(authority, installed);
          receiptEvidence('installed_body', {
            referenceKind: 'historical_121_138',
            currentSqlValidation: 'UNKNOWN',
            matches,
            functions: installed.map((row) => ({
              name: authority.bodies.has(row.name) ? row.name : 'other',
              matches: row.body === authority.bodies.get(row.name),
              digest: createHash('sha256').update(row.body).digest('hex'),
            })),
          });
          if (!matches) {
            receiptEvidence('collection', {
              analyze: false,
              collected: 0,
              complete: false,
              reason: 'historical_121_138_reference_mismatch',
              currentSqlPlanEvidence: 'UNKNOWN',
            });
            return;
          }
          sqlMatches = true;
          if (performance.now() - began < 200) {
            const snapshot = await tx.$queryRaw<Array<{ snapshot: unknown }>>`
            SELECT jsonb_build_object('settings', jsonb_build_object(
              'jit', current_setting('jit'), 'jit_above_cost', current_setting('jit_above_cost'),
              'jit_inline_above_cost', current_setting('jit_inline_above_cost'),
              'jit_optimize_above_cost', current_setting('jit_optimize_above_cost'),
              'work_mem', current_setting('work_mem'), 'plan_cache_mode', current_setting('plan_cache_mode')),
              'tables', (SELECT jsonb_agg(jsonb_build_object('table', c.relname,
                'estimatedRows', c.reltuples, 'pages', c.relpages, 'liveRows', s.n_live_tup,
                'modifiedSinceAnalyze', s.n_mod_since_analyze, 'hasAnalyze', s.last_analyze IS NOT NULL,
                'hasAutoAnalyze', s.last_autoanalyze IS NOT NULL))
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
                WHERE n.nspname = 'public' AND c.relname IN (
                  'ActivityParticipationIdentity', 'ParticipantServiceSegmentRevision',
                  'ParticipantTimeAllocationRevision', 'ParticipantTimeAllocationSlice',
                  'ParticipantSettlementResultRevision', 'ParticipantSettlementTimeBucket',
                  'ParticipantSettlementTimeBucketSource'))) AS snapshot`;
            receiptEvidence('snapshot', { snapshot: snapshot[0]?.snapshot });
          }
        }
        await collectReceiptPlans(
          receiptQueries(authority, parent, analyze),
          analyze ? 10 : 7,
          () => !analyze && performance.now() - began >= 200,
          async (query) => {
            const result = await tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': unknown }>>(
              'EXPLAIN (' + (analyze ? 'ANALYZE, BUFFERS, ' : '') + 'FORMAT JSON) ' + query.sql,
              ...query.values,
            );
            return result[0]?.['QUERY PLAN'];
          },
          (label, value) => receiptEvidence(label, { analyze, ...value }),
        );
      } finally {
        receiptEvidence('observation_total', { analyze, elapsedMs: performance.now() - began });
      }
    };
    const receiptProbe = jest.spyOn(receiptHost, 'receipt').mockImplementation(async (...args) => {
      reachedReceipt = true;
      parentId = args[5].timeRevisionId;
      try {
        if (chainMode) {
          await measured('receipt.method', () => originalReceipt(...args));
          return;
        }
        await observeReceiptOnce(
          () => originalReceipt(...args),
          () => plansInTx(args[0], args[5].timeRevisionId, false),
          report,
        );
      } catch (error) {
        failedReceipt = true;
        throw error;
      }
    });
    const probes = [
      jest
        .spyOn(service, operation)
        .mockImplementation((...args: Parameters<typeof service.prepare>) =>
          measured(operation + '.service', () => prepare(...args)),
        ),
      jest
        .spyOn(queries, 'readDraftContextInTx')
        .mockImplementation((...args) =>
          measured(operation + '.readDraft', () => readDraft(...args)),
        ),
      jest
        .spyOn(queries, 'readSourceSetInTx')
        .mockImplementation((...args) =>
          measured(operation + '.readSources', () => readSources(...args)),
        ),
      jest
        .spyOn(queries, 'evaluateInTx')
        .mockImplementation((...args) =>
          measured(operation + '.evaluate', () => evaluate(...args)),
        ),
      jest
        .spyOn(access, 'authorize')
        .mockImplementation((...args) =>
          measured(operation + '.authorize', () => authorize(...args)),
        ),
    ];
    const transaction = f.db.$transaction.bind(f.db);
    const began = performance.now();
    f.db.$transaction = new Proxy(transaction, {
      apply(original, receiver, args: unknown[]) {
        const callback = args[0];
        if (typeof callback !== 'function') return Reflect.apply(original, receiver, args);
        const invoke = () =>
          Reflect.apply(original, receiver, [
            (tx: Prisma.TransactionClient) => {
              const execute = () =>
                Reflect.apply(callback, undefined, [
                  diagnosticTx(
                    tx,
                    rows,
                    '',
                    chainMode
                      ? (row) => record({ ...row, label: 'delegate.' + row.label })
                      : undefined,
                  ),
                ]);
              if (!chainMode) return execute();
              return measured('transaction.callback', async () => {
                await measured('diagnostic.configure', async () => {
                  const configured = await optionalNativeObservation(tx, async () => {
                    const observed = await tx.$queryRaw<
                      Array<{ observation: Record<string, unknown> }>
                    >`
                  SELECT jsonb_build_object(
                    'database',current_database(),'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
                    'backendPid',pg_backend_pid(),'backendStart',backend_start,'xactStart',xact_start,'at',clock_timestamp(),
                    'snapshot',pg_current_snapshot()::text,'role',current_user,
                    'statementTimeout',current_setting('statement_timeout'),'lockTimeout',current_setting('lock_timeout'),
                    'workMem',current_setting('work_mem'),'jit',current_setting('jit'),'planCacheMode',current_setting('plan_cache_mode'),
                    'minDuration',current_setting('auto_explain.log_min_duration',true),
                    'protocolMin',current_setting('log_min_duration_statement'),
                    'protocolDuration',current_setting('log_duration'),
                    'protocolStatement',current_setting('log_statement'),
                    'sharedPreload',current_setting('shared_preload_libraries'),
                    'parameterMax',current_setting('log_parameter_max_length'),
                    'parameterErrorMax',current_setting('log_parameter_max_length_on_error'),
                    'tables',(SELECT jsonb_agg(jsonb_build_object('table',c.relname,'estimatedRows',c.reltuples,
                      'lastAnalyze',s.last_analyze,'lastAutoAnalyze',s.last_autoanalyze,'live',s.n_live_tup,'dead',s.n_dead_tup) ORDER BY c.relname)
                      FROM pg_class c JOIN pg_stat_all_tables s ON s.relid=c.oid
                      WHERE c.relnamespace='public'::regnamespace AND c.relname IN (
                        'ParticipantSettlementResultRevision','ParticipantSettlementTimeBucket','ParticipantSettlementTimeBucketSource'))
                    ) AS observation
                  FROM pg_stat_activity WHERE pid=pg_backend_pid()`;
                    backendObservation = observed[0]?.observation;
                    if (
                      !backendObservation ||
                      backendObservation.database !== deriveTestDbName() ||
                      !Number.isInteger(backendObservation.backendPid) ||
                      typeof backendObservation.backendStart !== 'string' ||
                      (backendObservation.minDuration !== null &&
                        backendObservation.minDuration !== '-1') ||
                      backendObservation.protocolMin !== '-1' ||
                      backendObservation.protocolDuration !== 'off' ||
                      backendObservation.protocolStatement !== 'none'
                    )
                      chainFaults++;
                  });
                  if (!configured) chainFaults++;
                });
                return await execute();
              });
            },
            ...args.slice(1),
          ]);
        return chainMode ? measured('transaction.request', invoke) : invoke();
      },
    });
    const originalRun = async () => {
      try {
        return await (chainMode ? measured('http.run', run) : run());
      } finally {
        f.db.$transaction = transaction;
        for (const probe of probes) probe.mockRestore();
        receiptProbe.mockRestore();
        const prepareElapsedMs = performance.now() - began;
        if (chainMode)
          safeD7Diagnostic(
            () =>
              deferD7Diagnostic(() =>
                console.info(
                  '[d7-native-chain] ' +
                    JSON.stringify({
                      schemaVersion: 1,
                      calibration,
                      operation,
                      nativeFailures: nativeFailures.map(({ label, error }) => ({
                        label,
                        error: nativeFailureRecord(error),
                      })),
                      faults: chainFaults,
                      events: chainEvents,
                      backend: backendObservation,
                      semantics:
                        'inclusive original Promise-consumption and method spans; no sum or CPU partition; settings consume original transaction budget',
                    }),
                ),
              ),
            () => activeSetupObservation?.fault(),
          );
        safeD7Diagnostic(
          () =>
            deferD7Diagnostic(() =>
              console.info(
                '[d7-prepare-diagnostic] ' +
                  JSON.stringify({
                    elapsedMs: prepareElapsedMs,
                    queryCount: rows.length,
                    rows: summarizeDiagnostics(rows),
                    stages: summarizeDiagnostics(stages),
                  }),
              ),
            ),
          () => activeSetupObservation?.fault(),
        );
      }
    };
    if (chainMode) return await originalRun();
    return preservePrepareFailure(
      originalRun,
      async () => {
        const rollbackConfirmed =
          reachedReceipt &&
          failedReceipt &&
          parentId !== undefined &&
          (await f.db.activitySettlementTimeRevision.count({ where: { id: parentId } })) === 0;
        const remainingMs = deadline - performance.now();
        receiptEvidence('rollback_probe_eligibility', {
          reachedReceipt,
          failedReceipt,
          sqlMatches,
          rollbackConfirmed,
          enoughTime: remainingMs >= 200_000,
        });
        return rollbackConfirmed && sqlMatches && remainingMs >= 200_000;
      },
      async () => {
        // No second population or business-chain rerun: same source and command, always rollback.
        const sentinel = new Error('receipt diagnostic rollback sentinel');
        let probeParentId: string | undefined;
        let sentinelReached = false;
        const fallback = jest
          .spyOn(receiptHost, 'receipt')
          .mockImplementation(async (tx, _actor, _operation, _key, _hash, result) => {
            probeParentId = result.timeRevisionId;
            await plansInTx(tx, result.timeRevisionId, true);
            sentinelReached = true;
            throw sentinel;
          });
        let sentinelMatched = false;
        let code = '';
        try {
          await rollbackPrepare();
          throw new Error('rollback probe unexpectedly returned');
        } catch (error) {
          sentinelMatched = error === sentinel;
          code = diagnosticCode(error);
        } finally {
          fallback.mockRestore();
        }
        const rollbackConfirmed =
          probeParentId !== undefined &&
          (await f.db.activitySettlementTimeRevision.count({ where: { id: probeParentId } })) === 0;
        receiptEvidence('rollback_probe', {
          sentinelReached,
          sentinelMatched,
          rollbackConfirmed,
          error: code,
        });
        if (!rollbackConfirmed || (sentinelReached && !sentinelMatched))
          throw new Error('rollback diagnostic verification failed');
      },
      report,
    );
  }

  /**
   * D7-2 deliberately starts from the same committed, classified source as
   * D7-1.  This keeps the Human HTTP contract tied to real settlement, ledger,
   * allocation and final-review facts instead of creating a partial shortcut.
   */
  async function createCommittedFactCorrectionBase(population = 1, diagnosticDeadline?: number) {
    const p =
      population === 1
        ? { ...(await prepareSource()), sample: null }
        : await observeD7Setup(activeSetupObservation, 'capacity', null, () =>
            createCapacitySource(population),
          );
    if (population === 1) await recognize(p);
    const initialCommand = prepareCommand(p);
    const preparedTime =
      population === REGULAR_PARTICIPANTS
        ? await observeD7Setup(activeSetupObservation, 'timePrepare', null, () =>
            diagnoseInitialPrepare(
              () => post(p.url + '/prepare', initialCommand),
              () =>
                f.app
                  .get(ActivityTimeSettlementService)
                  .prepare(p.activityId, initialCommand, actor, meta),
              diagnosticDeadline ?? performance.now(),
            ),
          )
        : await post(p.url + '/prepare', initialCommand);
    const submitInitialTime = () =>
      post(p.url + '/submit', {
        operationKey: f.key('submit_time'),
        expectedDraftVersion: p.proof.expectedDraftVersion,
        expectedEvidenceSealId: p.proof.expectedEvidenceSealId,
        timeRevisionId: preparedTime.timeRevisionId,
        expectedBucketContentHash: preparedTime.bucketContentHash,
      });
    const submittedTime = await observeD7Setup(activeSetupObservation, 'timeSubmit', null, () =>
      population === REGULAR_PARTICIPANTS && process.env.SRVF_D7_NATIVE_CHAIN_DIAGNOSTIC === '1'
        ? diagnoseInitialPrepare(
            submitInitialTime,
            async () => undefined,
            diagnosticDeadline ?? performance.now(),
            'submit',
          )
        : submitInitialTime(),
    );
    const { timeRevision, finalActor, finalRole, batch } = await observeD7Setup(
      activeSetupObservation,
      'postingFixture',
      null,
      () => createClassifiedPostingFixture(submittedTime.timeRevisionId as string, population),
    );
    const preparation = f.app.get(LedgerPreparationService);
    const job = await observeD7Setup(activeSetupObservation, 'ledgerEnsure', null, () =>
      preparation.ensurePrepareJob(batch.id),
    );
    const items = await f.db.activityBatchJobItem.findMany({ where: { jobId: job.jobId } });
    for (const item of items)
      await observeD7Setup(activeSetupObservation, 'ledgerChunk', null, () =>
        preparation.prepareChunk(job.jobId, item.id),
      );
    await observeD7Setup(activeSetupObservation, 'ledgerFinalize', null, () =>
      preparation.finalize(job.jobId),
    );
    await observeD7Setup(activeSetupObservation, 'initialCommit', null, () =>
      f.app
        .get(LedgerPostingService)
        .commitBatch(
          { postingBatchId: batch.id, operationKey: f.key('initial_commit') },
          finalActor,
          meta,
        ),
    );
    await observeD7Setup(activeSetupObservation, 'committedFacts', null, () =>
      materializeCommittedAllocationFacts(p),
    );
    await f.db.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: finalActor.id,
        roleId: finalRole.id,
        scopeType: BindingScopeType.GLOBAL,
      },
    });
    const root = await f.db.participationTimeLedgerManifest.findUniqueOrThrow({
      where: { postingBatchId: batch.id },
    });
    const roots = await f.db.participationTimeLedgerEntry.findMany({
      where: { manifestId: root.id },
      orderBy: { id: 'asc' },
    });
    const sources = await f.db.participantServiceSegmentRevision.findMany({
      where: {
        identity: { activityId: p.activityId },
        statusCode: 'committed',
        resultCode: 'valid',
      },
      select: {
        id: true,
        participationIdentityId: true,
        segmentKey: true,
        revision: true,
        checkInAt: true,
        checkOutAt: true,
        resultCode: true,
        serviceHours: true,
      },
      orderBy: [{ participationIdentityId: 'asc' }, { segmentKey: 'asc' }],
    });
    const allocations = await f.db.participantTimeAllocationRevision.findMany({
      where: {
        activityId: p.activityId,
        sourceSegmentId: { in: sources.map((row) => row.id) },
        settlementDraftVersionId: null,
      },
      select: {
        id: true,
        sourceSegmentId: true,
        sourceSegmentRevision: true,
        participationIdentityId: true,
        segmentKey: true,
        sliceCount: true,
      },
    });
    const source = sources.find((row) => row.participationIdentityId === p.identityId);
    if (!source) throw new Error('creator source required');
    const allocation = allocations.find(
      (row) =>
        row.sourceSegmentId === source.id &&
        row.sourceSegmentRevision === source.revision &&
        row.participationIdentityId === source.participationIdentityId &&
        row.segmentKey === source.segmentKey,
    );
    if (!allocation) throw new Error('creator source allocation required');
    return { p, timeRevision, root, roots, source, allocation, sources, allocations };
  }

  it('runs the Human V3 submit, returned-resubmit, review, prepare and commit chain', async () => {
    const { p, timeRevision, root, roots, source, allocation } =
      await createCommittedFactCorrectionBase();
    if (source.checkOutAt === null) throw new Error('closed source segment required');
    expect(roots.map((entry) => entry.categoryCode).sort()).toEqual([
      'non_creditable',
      'organization',
      'training',
      'volunteer_service',
    ]);

    const correctedCheckOutAt = new Date(source.checkOutAt.getTime() - 60_000);
    const correctionUrl = `${D13_APP}/${p.activityId}/time-corrections`;
    const requestBody = (operationKey: string, reason: string) => ({
      participationIdentityId: source.participationIdentityId,
      requestTypeCode: 'time',
      requestedChangeJson: {
        schemaVersion: 3,
        results: [],
        segments: [
          {
            participationIdentityId: source.participationIdentityId,
            segmentKey: source.segmentKey,
            checkInAt: source.checkInAt.toISOString(),
            checkOutAt: correctedCheckOutAt.toISOString(),
            resultCode: source.resultCode,
            serviceHours: '0.98',
          },
        ],
        timeCorrection: {
          baseSettlementVersionId: timeRevision.settlementVersionId,
          baseTimeLedgerHash: root.contentHash,
          reason: '核验后更正服务段终止时刻',
          items: roots.map((entry) => ({
            rootEntryId: entry.id,
            recognizedSeconds:
              entry.categoryCode === 'volunteer_service' ? 3540 : entry.recognizedSeconds,
          })),
        },
        allocations: [
          {
            participationIdentityId: source.participationIdentityId,
            segmentKey: source.segmentKey,
            baseSegmentRevisionId: source.id,
            baseAllocationRevisionId: allocation.id,
            recognitionModeCode: 'automatic',
            manualReason: null,
            slices: [],
            evidenceAttachmentIds: [],
          },
        ],
      },
      reason,
      operationKey,
    });

    const first = await request(httpServer(humanCorrectionTestApp(f)))
      .post(correctionUrl)
      .set('Authorization', f.creator.auth)
      .send(requestBody(f.key('human_submit'), '发现服务段结束时刻需核实'))
      .expect(201);
    expect(first.body).toMatchObject({
      code: 0,
      data: {
        activityId: p.activityId,
        baseSettlementVersionId: timeRevision.settlementVersionId,
        statusCode: 'pending',
        replayed: false,
      },
    });
    const firstData = first.body.data as { requestId: string; requestVersion: number };

    const wrongActivityId = p.activityId.slice(0, -1) + (p.activityId.endsWith('0') ? '1' : '0');
    const wrongRouteReview = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${D13_APP}/${wrongActivityId}/time-corrections/${firstData.requestId}/review`)
      .set('Authorization', f.reviewer.auth)
      .send({
        actionCode: 'approve',
        expectedRequestVersion: firstData.requestVersion,
        note: '错误活动路径不得处理该申请',
      });
    expect({ status: wrongRouteReview.status, code: wrongRouteReview.body.code }).toEqual({
      status: BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE.httpStatus,
      code: BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE.code,
    });
    await expect(
      f.db.attendanceCorrectionRequest.findUniqueOrThrow({ where: { id: firstData.requestId } }),
    ).resolves.toMatchObject({ statusCode: 'pending' });

    const initialDetail = await request(httpServer(humanCorrectionTestApp(f)))
      .get(`${correctionUrl}/${firstData.requestId}`)
      .set('Authorization', f.creator.auth)
      .query({ page: 1, pageSize: 1 })
      .expect(200);
    expect(initialDetail.body.data).toMatchObject({
      requestId: firstData.requestId,
      evidenceStatusCode: 'not_frozen',
      sourceProofHash: null,
      sourcePage: null,
    });

    const returned = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${correctionUrl}/${firstData.requestId}/review`)
      .set('Authorization', f.reviewer.auth)
      .send({
        actionCode: 'return',
        expectedRequestVersion: firstData.requestVersion,
        note: '请补齐核验说明后重提',
      })
      .expect(200);
    expect(returned.body.data).toMatchObject({
      outcome: 'reviewed',
      requestId: firstData.requestId,
      statusCode: 'returned',
      replayed: false,
    });

    const wrongRouteResubmit = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${D13_APP}/${wrongActivityId}/time-corrections/${firstData.requestId}/resubmit`)
      .set('Authorization', f.creator.auth)
      .send(requestBody(f.key('human_resubmit_wrong_activity'), '错误活动路径不得重提该申请'));
    expect({ status: wrongRouteResubmit.status, code: wrongRouteResubmit.body.code }).toEqual({
      status: BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE.httpStatus,
      code: BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE.code,
    });
    await expect(
      f.db.attendanceCorrectionRequest.findUniqueOrThrow({ where: { id: firstData.requestId } }),
    ).resolves.toMatchObject({ statusCode: 'returned' });

    const resubmitted = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${correctionUrl}/${firstData.requestId}/resubmit`)
      .set('Authorization', f.creator.auth)
      .send(requestBody(f.key('human_resubmit'), '已补齐服务段时间核验依据'))
      .expect(201);
    expect(resubmitted.body.data).toMatchObject({
      outcome: 'resubmitted',
      statusCode: 'pending',
      replayed: false,
    });
    const resubmittedData = resubmitted.body.data as { requestId: string; requestVersion: number };
    const oldRequest = await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
      where: { id: firstData.requestId },
    });
    expect(oldRequest).toMatchObject({
      statusCode: 'voided',
      reviewNote: '请补齐核验说明后重提',
    });
    expect(
      await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
        where: { id: resubmittedData.requestId },
      }),
    ).toMatchObject({ resubmittedFromRequestId: firstData.requestId, statusCode: 'pending' });

    const approved = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${correctionUrl}/${resubmittedData.requestId}/review`)
      .set('Authorization', f.reviewer.auth)
      .send({
        actionCode: 'approve',
        expectedRequestVersion: resubmittedData.requestVersion,
        note: '复核通过',
      })
      .expect(200);
    expect(approved.body.data).toMatchObject({
      outcome: 'reviewed',
      requestId: resubmittedData.requestId,
      statusCode: 'approved',
    });

    const prepared = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${correctionUrl}/${resubmittedData.requestId}/prepare`)
      .set('Authorization', f.reviewer.auth)
      .send({
        expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
        operationKey: f.key('human_prepare'),
      })
      .expect(200);
    expect(prepared.body).toMatchObject({
      code: 0,
      data: {
        requestId: resubmittedData.requestId,
        replayed: false,
        sourceProofHash: expect.stringMatching(/^[a-f0-9]{64}$/u),
      },
    });
    const preparedData = prepared.body.data as {
      applicationId: string;
      postingBatchId: string;
      settlementVersionId: string;
      sourceProofHash: string;
    };

    // The guard must reject an otherwise FK-valid binding when it claims the
    // changed pending allocation with the source's unchanged base allocation.
    // This exercises the statement-level path before normal materialization
    // creates any binding.
    const sourceProof = await f.db.correctionTimeSourceProof.findUniqueOrThrow({
      where: { applicationId: preparedData.applicationId },
    });
    const pendingAllocation = await f.db.correctionPendingTimeAllocation.findFirstOrThrow({
      where: { applicationId: preparedData.applicationId },
    });
    const snapshots = sourceProof.sourceSnapshotJson;
    if (!Array.isArray(snapshots)) throw new Error('source proof snapshots required');
    const sourceSnapshot = snapshots.find((value): value is Prisma.JsonObject => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
      return (
        value.participationIdentityId === source.participationIdentityId &&
        value.segmentKey === source.segmentKey &&
        value.baseSegmentRevisionId === source.id &&
        value.baseAllocationRevisionId === allocation.id &&
        value.pendingAllocationId === pendingAllocation.id
      );
    });
    const sourceHash = sourceSnapshot?.sourceHash;
    if (typeof sourceHash !== 'string') throw new Error('base source hash required');
    const insertMismatchedBinding = (tx: Prisma.TransactionClient) =>
      tx.$executeRaw(
        Prisma.sql`
          INSERT INTO "CorrectionTimeAllocationBinding" (
            "id", "proofId", "activityId", "participationIdentityId", "segmentKey",
            "allocationRevisionId", "sourceSegmentId", "sourceSegmentRevision",
            "pendingAllocationId", "sourceHash"
          ) VALUES (
            ${f.key('binding_guard_mismatch')}, ${sourceProof.id}, ${p.activityId},
            ${source.participationIdentityId}, ${source.segmentKey},
            ${allocation.id}, ${source.id}, ${source.revision},
            ${pendingAllocation.id}, ${sourceHash}
          )
        `,
      );
    await expect(insertMismatchedBinding(f.db)).rejects.toThrow(
      'write requires this transaction and actor open phase',
    );
    await probePreparedCommitPhase(
      p.activityId,
      resubmittedData.requestId,
      timeRevision.settlementVersionId,
      preparedData,
      async (tx) => {
        await expect(insertMismatchedBinding(tx)).rejects.toThrow(
          'binding does not match its pending allocation fact',
        );
      },
    );
    expect(
      await f.db.correctionTimeAllocationBinding.count({ where: { proofId: sourceProof.id } }),
    ).toBe(0);

    // The allocation counterpart must fail closed through the new AFTER
    // statement guard as well.  It is FK-valid but deliberately retains the
    // base allocation anchors instead of the pending V3 target anchors.
    const baseAllocation = await f.db.participantTimeAllocationRevision.findUniqueOrThrow({
      where: { id: allocation.id },
    });
    const insertMismatchedAllocation = (tx: Prisma.TransactionClient) =>
      tx.participantTimeAllocationRevision.create({
        data: {
          ...baseAllocation,
          id: f.key('allocation_guard_mismatch'),
          revision: pendingAllocation.targetAllocationRevision,
          previousAllocationRevisionId: baseAllocation.id,
          correctionPendingAllocationId: pendingAllocation.id,
          settlementDraftVersionId: null,
          settlementEvidenceSealId: null,
          settlementEvidenceRevision: null,
          settlementPopulationRevision: null,
          settlementWorkflowRevision: null,
          settlementDraftContentHash: null,
          allocationJson: baseAllocation.allocationJson as Prisma.InputJsonValue,
        },
      });
    await expect(insertMismatchedAllocation(f.db)).rejects.toThrow(
      'write requires this transaction and actor open phase',
    );
    await probePreparedCommitPhase(
      p.activityId,
      resubmittedData.requestId,
      timeRevision.settlementVersionId,
      preparedData,
      async (tx) => {
        await expect(insertMismatchedAllocation(tx)).rejects.toThrow(
          'correction allocation differs from its pending fact',
        );
      },
    );
    expect(
      await f.db.participantTimeAllocationRevision.count({
        where: { correctionPendingAllocationId: pendingAllocation.id },
      }),
    ).toBe(0);

    const frozenDetail = await request(httpServer(humanCorrectionTestApp(f)))
      .get(`${correctionUrl}/${resubmittedData.requestId}`)
      .set('Authorization', f.creator.auth)
      .query({ page: 1, pageSize: 1 })
      .expect(200);
    expect(frozenDetail.body.data).toMatchObject({
      requestId: resubmittedData.requestId,
      evidenceStatusCode: 'frozen',
      sourceProofHash: preparedData.sourceProofHash,
      sourcePage: { total: 1, page: 1, pageSize: 1 },
    });
    expect(frozenDetail.body.data.sourcePage.items).toHaveLength(1);

    const commitPayload = {
      expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
      correctionApplicationId: preparedData.applicationId,
      postingBatchId: preparedData.postingBatchId,
      operationKey: f.key('human_commit'),
    };
    const committed = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${correctionUrl}/${resubmittedData.requestId}/commit`)
      .set('Authorization', f.reviewer.auth)
      .send(commitPayload)
      .expect(200);
    expect(committed.body.data).toMatchObject({
      requestId: resubmittedData.requestId,
      applicationId: preparedData.applicationId,
      postingBatchId: preparedData.postingBatchId,
      settlementVersionId: preparedData.settlementVersionId,
      correctionStatus: 'applied',
      applicationStatus: 'committed',
      replayed: false,
    });

    // A same-task replay must report the same immutable target IDs, without
    // adding a second audit/ledger result or substituting placeholder values.
    const replayed = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${correctionUrl}/${resubmittedData.requestId}/commit`)
      .set('Authorization', f.reviewer.auth)
      .send(commitPayload)
      .expect(200);
    expect(replayed.body.data).toMatchObject({
      requestId: resubmittedData.requestId,
      applicationId: preparedData.applicationId,
      postingBatchId: preparedData.postingBatchId,
      settlementVersionId: preparedData.settlementVersionId,
      replayed: true,
    });

    const proof = await f.db.correctionTimeSourceProof.findUniqueOrThrow({
      where: { applicationId: preparedData.applicationId },
    });
    const [pending, bindings, materialized, receipt, manifest, currentRoot] = await Promise.all([
      f.db.correctionPendingTimeAllocation.findMany({
        where: { applicationId: preparedData.applicationId },
      }),
      f.db.correctionTimeAllocationBinding.findMany({ where: { proofId: proof.id } }),
      f.db.participantTimeAllocationRevision.findMany({
        where: { correctionPendingAllocationId: { not: null } },
      }),
      f.db.participantTimeAllocationCommandReceipt.findMany({
        where: { operationCode: 'recognize_correction_time_allocation' },
      }),
      f.db.participationTimeCorrectionManifest.findUniqueOrThrow({
        where: { postingBatchId: preparedData.postingBatchId },
      }),
      f.db.participationTimeLedgerManifest.findUniqueOrThrow({ where: { id: root.id } }),
    ]);
    expect(proof.sourceSetHash).toBe(preparedData.sourceProofHash);
    expect(pending).toHaveLength(1);
    expect(bindings).toHaveLength(1);
    expect(materialized).toHaveLength(1);
    expect(receipt).toHaveLength(1);
    expect(materialized[0].correctionPendingAllocationId).toBe(pending[0].id);
    expect(bindings[0].pendingAllocationId).toBe(pending[0].id);
    expect(manifest).toMatchObject({
      sourceProofId: proof.id,
      sourceProofHash: proof.sourceSetHash,
      formatVersion: 2,
    });
    expect(currentRoot.contentHash).toBe(root.contentHash);
  }, 120000);

  // The authenticated file has 575 s usable across all cases. These are individual
  // fail-safes, not additive allowances or a change to the file deadline.
  const largeCaseMs = 360_000;
  it.each([100, REGULAR_PARTICIPANTS])(
    'runs the Human V3 write chain against a complete %i-identity source proof',
    async (population) => {
      activeSetupObservation =
        population === REGULAR_PARTICIPANTS ? new D7SetupObservation() : undefined;

      const started = performance.now();
      const diagnosticDeadline = started + largeCaseMs;
      const { p, timeRevision, root, roots, sources, allocations } = await observeD7Setup(
        activeSetupObservation,
        'base',
        null,
        () => createCommittedFactCorrectionBase(population, diagnosticDeadline),
      );
      console.info('D7 facts base ms', population, Math.round(performance.now() - started));
      expect(sources).toHaveLength(population * 5);
      expect(allocations).toHaveLength(population * 5);
      // The committed creator uses a new automatic allocation. The other people
      // retain all five manual slices from each sealed-draft segment.
      expect(
        allocations.filter((row) => row.participationIdentityId === p.identityId),
      ).toHaveLength(1);
      expect(
        allocations.every(
          (row) => row.sliceCount === (row.participationIdentityId === p.identityId ? 1 : 5),
        ),
      ).toBe(true);
      expect(allocations.reduce((sum, row) => sum + row.sliceCount, 0)).toBe(population * 25 - 4);
      if (!p.sample) throw new Error('full correction source population required');
      await assertPostedRoots(f.db, roots, p.sample, timeRevision, root);
      const bySegment = new Map(allocations.map((row) => [row.sourceSegmentId, row]));
      expect(bySegment.size).toBe(population * 5);
      for (const row of sources) {
        const original = bySegment.get(row.id);
        if (
          !original ||
          original.participationIdentityId !== row.participationIdentityId ||
          original.segmentKey !== row.segmentKey ||
          original.sourceSegmentRevision !== row.revision
        )
          throw new Error('missing or mismatched original segment binding');
      }
      const source =
        sources.find((row) => row.participationIdentityId !== p.identityId) ?? sources[0];
      if (
        !source ||
        source.checkInAt === null ||
        source.checkOutAt === null ||
        source.serviceHours === null
      ) {
        throw new Error('closed correction source required');
      }
      const allocation = allocations.find(
        (row) =>
          row.sourceSegmentId === source.id &&
          row.sourceSegmentRevision === source.revision &&
          row.participationIdentityId === source.participationIdentityId &&
          row.segmentKey === source.segmentKey,
      );
      if (!allocation) throw new Error('source allocation required');
      const sourceServiceHours = source.serviceHours;
      const correctedCheckOutAt = new Date(source.checkOutAt.getTime() - 1_000);
      const correctionUrl = `${D13_APP}/${p.activityId}/time-corrections`;
      const submitted = await observeD7Setup(activeSetupObservation, 'humanSubmit', null, () =>
        request(httpServer(humanCorrectionTestApp(f)))
          .post(correctionUrl)
          .set('Authorization', f.creator.auth)
          .send({
            participationIdentityId: source.participationIdentityId,
            requestTypeCode: 'time',
            requestedChangeJson: {
              schemaVersion: 3,
              results: [],
              segments: [
                {
                  participationIdentityId: source.participationIdentityId,
                  segmentKey: source.segmentKey,
                  checkInAt: source.checkInAt.toISOString(),
                  checkOutAt: correctedCheckOutAt.toISOString(),
                  resultCode: source.resultCode,
                  // This one-second source correction stays within the existing
                  // two-decimal service-hour representation, so it exercises a
                  // real V3 fact change without fabricating a rounded value.
                  serviceHours: sourceServiceHours.toString(),
                },
              ],
              timeCorrection: {
                baseSettlementVersionId: timeRevision.settlementVersionId,
                baseTimeLedgerHash: root.contentHash,
                reason: '完整来源集合中的一条服务段经核验后更正',
                items: roots.map((entry) => ({
                  rootEntryId: entry.id,
                  // V3 的事实变化即使落在同一量化桶，也不得被当作空更正拒绝。
                  recognizedSeconds: entry.recognizedSeconds,
                })),
              },
              allocations: [
                {
                  participationIdentityId: source.participationIdentityId,
                  segmentKey: source.segmentKey,
                  baseSegmentRevisionId: source.id,
                  baseAllocationRevisionId: allocation.id,
                  recognitionModeCode: 'automatic',
                  manualReason: null,
                  slices: [],
                  evidenceAttachmentIds: [],
                },
              ],
            },
            reason: '多段事实更正验收',
            operationKey: f.key(`human_capacity_${population}_submit`),
          })
          .expect(201),
      );
      const submittedData = submitted.body.data as { requestId: string; requestVersion: number };
      await observeD7Setup(activeSetupObservation, 'humanReview', null, () =>
        request(httpServer(humanCorrectionTestApp(f)))
          .post(`${correctionUrl}/${submittedData.requestId}/review`)
          .set('Authorization', f.reviewer.auth)
          .send({
            actionCode: 'approve',
            expectedRequestVersion: submittedData.requestVersion,
            note: '多段事实来源复核通过',
          })
          .expect(200),
      );
      const prepared = await observeD7Setup(activeSetupObservation, 'humanPrepare', null, () =>
        request(httpServer(humanCorrectionTestApp(f)))
          .post(`${correctionUrl}/${submittedData.requestId}/prepare`)
          .set('Authorization', f.reviewer.auth)
          .send({
            expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
            operationKey: f.key(`human_capacity_${population}_prepare`),
          })
          .expect(200),
      );
      const preparedData = prepared.body.data as {
        applicationId: string;
        postingBatchId: string;
        settlementVersionId: string;
      };
      const sourceProof = await observeD7Setup(activeSetupObservation, 'proofRead', null, () =>
        f.db.correctionTimeSourceProof.findUniqueOrThrow({
          where: { applicationId: preparedData.applicationId },
        }),
      );
      const pendingAllocations = await observeD7Setup(
        activeSetupObservation,
        'proofRead',
        null,
        () =>
          f.db.correctionPendingTimeAllocation.findMany({
            where: { applicationId: preparedData.applicationId },
          }),
      );
      expect(pendingAllocations).toHaveLength(1);
      const pending = pendingAllocations[0];
      expect(pending).toMatchObject({
        participationIdentityId: source.participationIdentityId,
        segmentKey: source.segmentKey,
        baseAllocationRevisionId: allocation.id,
        sliceCount: 1,
      });
      expect(allocation.sliceCount).toBe(5);
      const expectedSliceCount = population * 25 - 8;
      expect(sourceProof).toMatchObject({
        expectedSegmentCount: sources.length,
        expectedPendingCount: 1,
        expectedBindingCount: sources.length,
        expectedSliceCount,
      });
      if (population === 100) {
        // The application optimization below never becomes the only complete-set
        // guard.  Before materialization and its immutable receipt exist, the
        // database visibility trigger must reject the final status transition
        // and leave the batch ready for the real atomic commit.
        await expect(
          f.db.ledgerPostingBatch.update({
            where: { id: preparedData.postingBatchId },
            data: { statusCode: 'committed', committedAt: new Date() },
          }),
        ).rejects.toThrow('write requires this transaction and actor open phase');
        await probePreparedCommitPhase(
          p.activityId,
          submittedData.requestId,
          timeRevision.settlementVersionId,
          preparedData,
          async (tx) => {
            let finalGuardError: unknown;
            try {
              await tx.ledgerPostingBatch.update({
                where: { id: preparedData.postingBatchId },
                data: { statusCode: 'committed', committedAt: new Date() },
              });
            } catch (error) {
              finalGuardError = error;
            }
            expect(finalGuardError).toBeInstanceOf(Prisma.PrismaClientUnknownRequestError);
            expect((finalGuardError as Error).message).toContain('code: "23514"');
            expect((finalGuardError as Error).message).toContain(
              'V3 correction proof bindings are incomplete or mismatched',
            );
          },
        );
        expect(
          await f.db.ledgerPostingBatch.findUniqueOrThrow({
            where: { id: preparedData.postingBatchId },
          }),
        ).toMatchObject({ statusCode: 'ready', committedAt: null });
      }
      let commitFailure = 'none';
      // CI-only failure diagnosis: retain only fixed stage names and numeric timing
      // aggregates.  Never print SQL, IDs, request bodies, URLs or raw errors.
      const commitPhaseMs = {
        correctionCommit: null as number | null,
        timeAllocationMaterialization: null as number | null,
        correctionReceipt: null as number | null,
        ledgerCommit: null as number | null,
        applicationCommitted: null as number | null,
        requestApplied: null as number | null,
        finalAudit: null as number | null,
      };
      const commitPhaseState: Partial<
        Record<keyof typeof commitPhaseMs, 'ENTERED' | 'RETURNED' | 'THREW'>
      > = {};
      activeSetupObservation?.complete();
      const queryTiming = createCommitQueryTiming();
      let diagnosticErrorCount = 0;
      const safelyObserve = <T>(work: () => T, fallback: T): T =>
        collectCommitDiagnostic(work, fallback, () => {
          diagnosticErrorCount++;
        });
      const transactionObservation = createCommitTransactionObservation();
      const timing = population === REGULAR_PARTICIPANTS ? new D7CommitTiming() : undefined;
      type QueryEvent = {
        category: keyof CommitQueryTiming;
        control: ReturnType<typeof classifyCommitControl>;
        durationMs: number;
        callbackState: CommitCallbackState;
      };
      // Query events have no success flag. Keep only fixed categories and a
      // bounded tail; an observed COMMIT event alone is not a successful commit.
      const queryEventTail: QueryEvent[] = [];
      const controlEvents: QueryEvent[] = [];
      let commitHttpStatus: number | null = null;
      let commitResponseCode: number | null = null;
      let commitRequestRejected = false;
      let commitRequestFailure: unknown;
      let observerDisconnectFailure: unknown;
      let observerDisconnectState:
        | 'NOT_STARTED'
        | 'RETURNED'
        | 'THREW'
        | 'APPLICATION_OWNS_TRANSPORT' = 'NOT_STARTED';
      const measureCommitPhase = async <T>(
        phase: keyof typeof commitPhaseMs,
        work: () => Promise<T>,
      ): Promise<T> => {
        const startedAt = performance.now();
        commitPhaseState[phase] = 'ENTERED';
        try {
          const value = await observeD7Span(timing, phase, work);
          commitPhaseState[phase] = 'RETURNED';
          return value;
        } catch (error) {
          commitPhaseState[phase] = 'THREW';
          throw error;
        } finally {
          commitPhaseMs[phase] = Math.round(performance.now() - startedAt);
        }
      };
      const observed =
        population === REGULAR_PARTICIPANTS
          ? r5CiAuthenticated()
            ? humanCorrectionTestClient(f)
            : r5CiOwnerClient({ log: [{ emit: 'event', level: 'query' }] })
          : null;
      if (observed) {
        await observed.$connect();
        observed.$on('query', (event) =>
          safelyObserve(() => {
            const existingListener = () => {
              recordCommitQueryTiming(queryTiming, event.query, event.duration);
              const fixedEvent: QueryEvent = {
                category: classifyCommitQuery(event.query),
                control: classifyCommitControl(event.query),
                durationMs: Math.round(event.duration),
                callbackState: transactionObservation.callbackState,
              };
              queryEventTail.push(fixedEvent);
              if (queryEventTail.length > 16) queryEventTail.shift();
              if (fixedEvent.control !== null) {
                controlEvents.push(fixedEvent);
                if (controlEvents.length > 32) controlEvents.shift();
              }
            };
            if (timing) timing.query(event.query, event.duration, existingListener);
            else existingListener();
          }, undefined),
        );
      }
      // Observe the actual P method; never redirect its callback to an owner pool.
      const observedTransaction = observed?.$transaction.bind(observed);
      const transactionClient = r5CiAuthenticated()
        ? (humanCorrectionTestClient(f) as unknown as PrismaService)
        : f.db;
      const transactionSpy = observed
        ? jest.spyOn(transactionClient, '$transaction').mockImplementation((body, options) =>
            observeCommitTransaction(
              (tx) => observeD7Span(timing, 'callback', () => body(tx)),
              (callback) =>
                observeD7Span(timing, 'transaction', () => observedTransaction!(callback, options)),
              transactionObservation,
            ),
          )
        : undefined;
      const correction = humanCorrectionTestService(f, CorrectionApplicationService);
      const commit = correction.commit.bind(correction);
      const correctionTimeAllocation = humanCorrectionTestService(
        f,
        CorrectionTimeAllocationService,
      );
      const materializeTimeAllocations =
        correctionTimeAllocation.materialize.bind(correctionTimeAllocation);
      const timeAllocationSpy = observed
        ? jest
            .spyOn(correctionTimeAllocation, 'materialize')
            .mockImplementation((...args) =>
              measureCommitPhase('timeAllocationMaterialization', () =>
                materializeTimeAllocations(...args),
              ),
            )
        : undefined;
      const timeCorrection = humanCorrectionTestService(f, ParticipationTimeCorrectionService);
      const createCommitReceipt = timeCorrection.createCommitReceipt.bind(timeCorrection);
      const receiptSpy = observed
        ? jest
            .spyOn(timeCorrection, 'createCommitReceipt')
            .mockImplementation((...args) =>
              measureCommitPhase('correctionReceipt', () => createCommitReceipt(...args)),
            )
        : undefined;
      let lockedCompleteCalls = 0;
      const assertComplete = timeCorrection.assertComplete.bind(timeCorrection);
      const assertCompleteSpy = jest
        .spyOn(timeCorrection, 'assertComplete')
        .mockImplementation((...args) => {
          lockedCompleteCalls++;
          return assertComplete(...args);
        });
      const ledgerPosting = humanCorrectionTestService(f, LedgerPostingService);
      type LedgerReadMethod = 'readBatchDayDeltas' | 'assertPreparedSetConsistent';
      const timedLedger = ledgerPosting as unknown as Record<
        LedgerReadMethod,
        (this: unknown, ...args: unknown[]) => Promise<unknown>
      >;
      const readBatchDayDeltas = timedLedger.readBatchDayDeltas;
      const assertPreparedSetConsistent = timedLedger.assertPreparedSetConsistent;
      const deltasSpy = observed
        ? jest
            .spyOn(timedLedger, 'readBatchDayDeltas')
            .mockImplementation(d7ObservedMethod(timing, 'readBatchDayDeltas', readBatchDayDeltas))
        : undefined;
      const shapeSpy = observed
        ? jest
            .spyOn(timedLedger, 'assertPreparedSetConsistent')
            .mockImplementation(
              d7ObservedMethod(timing, 'assertPreparedSetConsistent', assertPreparedSetConsistent),
            )
        : undefined;
      const commitBatchWithin = ledgerPosting.commitBatchWithin.bind(ledgerPosting);
      const ledgerSpy = observed
        ? jest
            .spyOn(ledgerPosting, 'commitBatchWithin')
            .mockImplementation((...args) =>
              measureCommitPhase('ledgerCommit', () => commitBatchWithin(...args)),
            )
        : undefined;
      const correctionWrites = humanCorrectionTestService(f, AttendanceCorrectionWriteService);
      const markApplicationCommitted =
        correctionWrites.markApplicationCommitted.bind(correctionWrites);
      const applicationCommittedSpy = observed
        ? jest
            .spyOn(correctionWrites, 'markApplicationCommitted')
            .mockImplementation((...args) =>
              measureCommitPhase('applicationCommitted', () => markApplicationCommitted(...args)),
            )
        : undefined;
      const markRequestApplied = correctionWrites.markRequestApplied.bind(correctionWrites);
      const requestAppliedSpy = observed
        ? jest
            .spyOn(correctionWrites, 'markRequestApplied')
            .mockImplementation((...args) =>
              measureCommitPhase('requestApplied', () => markRequestApplied(...args)),
            )
        : undefined;
      const correctionAudit = humanCorrectionTestService(f, CorrectionAuditRecorder);
      const logCommit = correctionAudit.logCommit.bind(correctionAudit);
      const finalAuditSpy = observed
        ? jest
            .spyOn(correctionAudit, 'logCommit')
            .mockImplementation((...args) =>
              measureCommitPhase('finalAudit', () => logCommit(...args)),
            )
        : undefined;
      const correctionCommitSpy = jest
        .spyOn(correction, 'commit')
        .mockImplementation(async (...args) => {
          const startedAt = performance.now();
          try {
            return await measureCommitPhase('correctionCommit', () => commit(...args));
          } catch (error) {
            if (population === REGULAR_PARTICIPANTS) {
              commitPhaseMs.correctionCommit = Math.round(performance.now() - startedAt);
              // Fixed diagnostic fields only; never expose SQL, IDs, URLs or raw error messages.
              commitFailure = safelyObserve(
                () =>
                  JSON.stringify({
                    prismaCode:
                      error instanceof Prisma.PrismaClientKnownRequestError &&
                      /^P\d{4}$/u.test(error.code)
                        ? error.code
                        : null,
                    expiredTransaction:
                      error instanceof Error &&
                      /expired transaction|Transaction already closed/u.test(error.message),
                    transactionTimeoutMs:
                      error instanceof Error
                        ? Number(
                            error.message.match(/timeout for this transaction was (\d+) ms/u)?.[1],
                          ) || null
                        : null,
                    transactionElapsedMs:
                      error instanceof Error
                        ? Number(error.message.match(/however (\d+) ms passed/u)?.[1]) || null
                        : null,
                    knownPrisma: error instanceof Prisma.PrismaClientKnownRequestError,
                    unknownPrisma: error instanceof Prisma.PrismaClientUnknownRequestError,
                    ...commitErrorLocation(error),
                    commitPhaseMs,
                    commitPhaseState,
                    transactionObservation,
                    controlEvents,
                    queryEventTail,
                    queryTiming,
                  }),
                '{"diagnostic":"UNAVAILABLE"}',
              );
            }
            throw error;
          } finally {
            if (commitPhaseMs.correctionCommit === null)
              commitPhaseMs.correctionCommit = Math.round(performance.now() - startedAt);
          }
        });
      const committed = await (async () => {
        let commitResponse: request.Response | undefined;
        try {
          commitResponse = await request(httpServer(humanCorrectionTestApp(f)))
            .post(`${correctionUrl}/${submittedData.requestId}/commit`)
            .set('Authorization', f.reviewer.auth)
            .send({
              expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
              correctionApplicationId: preparedData.applicationId,
              postingBatchId: preparedData.postingBatchId,
              operationKey: f.key(`human_capacity_${population}_commit`),
            })
            .expect((response) => {
              if (population === REGULAR_PARTICIPANTS) {
                commitHttpStatus = response.status;
                commitResponseCode =
                  typeof response.body?.code === 'number' ? response.body.code : null;
              }
              if (response.status !== 200) {
                // Fixed diagnostic fields only; never expose raw response content, IDs, URLs or errors.
                safelyObserve(
                  () =>
                    deferD7Diagnostic(() =>
                      console.error('D7 1000-identity commit failure', {
                        status: response.status,
                        code: typeof response.body?.code === 'number' ? response.body.code : null,
                        commitFailure,
                      }),
                    ),
                  undefined,
                );
              }
            })
            .expect(200);
        } catch (error) {
          commitRequestRejected = true;
          commitRequestFailure = error;
        } finally {
          transactionSpy?.mockRestore();
          timeAllocationSpy?.mockRestore();
          receiptSpy?.mockRestore();
          assertCompleteSpy.mockRestore();
          ledgerSpy?.mockRestore();
          deltasSpy?.mockRestore();
          shapeSpy?.mockRestore();
          applicationCommittedSpy?.mockRestore();
          requestAppliedSpy?.mockRestore();
          finalAuditSpy?.mockRestore();
          correctionCommitSpy.mockRestore();
          if (observed) {
            try {
              if (r5CiAuthenticated()) {
                observerDisconnectState = 'APPLICATION_OWNS_TRANSPORT';
              } else {
                await observed.$disconnect();
                observerDisconnectState = 'RETURNED';
              }
            } catch (error) {
              observerDisconnectState = 'THREW';
              diagnosticErrorCount++;
              observerDisconnectFailure = error;
            } finally {
              safelyObserve(
                () =>
                  deferD7Diagnostic(() =>
                    console.info(
                      '[d7-commit-diagnostic] ' +
                        JSON.stringify({
                          population: REGULAR_PARTICIPANTS,
                          status: commitHttpStatus,
                          code: commitResponseCode,
                          outcome: commitHttpStatus === 200 ? 'success' : 'not_success',
                          commitPhaseMs,
                          commitPhaseState,
                          transactionObservation,
                          timingEvidence: timing?.report() ?? null,
                          controlEvents,
                          queryEventTail,
                          diagnosticErrorCount,
                          observerDisconnectState,
                          queryTiming,
                          failure: commitFailure === 'none' ? null : JSON.parse(commitFailure),
                        }),
                    ),
                  ),
                undefined,
              );
              if (process.env.SRVF_D7_GUARD_INTERNAL_DIAGNOSTIC === '1') {
                try {
                  // Outside the original transaction and after observer teardown. This does
                  // not recreate its failed internal state or count as its acceptance.
                  const evidence = await runD7GuardPlanDiagnostic(preparedData.postingBatchId);
                  safelyObserve(
                    () =>
                      deferD7Diagnostic(() =>
                        console.info('[d7-guard-internal-evidence] ' + JSON.stringify(evidence)),
                      ),
                    undefined,
                  );
                } catch {
                  safelyObserve(
                    () =>
                      deferD7Diagnostic(() =>
                        console.info(
                          '[d7-guard-internal-evidence] ' +
                            JSON.stringify({
                              sample: 'separate_session_rollback',
                              evidence: 'not_failed_transaction',
                              channel: 'unavailable',
                              outcome: 'rejected',
                            }),
                        ),
                      ),
                    undefined,
                  );
                }
              }
            }
          }
        }
        if (commitRequestRejected) throw commitRequestFailure;
        if (observerDisconnectState === 'THREW') throw observerDisconnectFailure;
        if (commitResponse === undefined) throw new Error('commit observer response unavailable');
        return commitResponse;
      })();
      expect(lockedCompleteCalls).toBe(0);
      expect(committed.body.data).toMatchObject({
        requestId: submittedData.requestId,
        applicationId: preparedData.applicationId,
        postingBatchId: preparedData.postingBatchId,
        settlementVersionId: preparedData.settlementVersionId,
        correctionStatus: 'applied',
        applicationStatus: 'committed',
      });
      const applied = await f.db.participationTimeCorrectionManifest.findUniqueOrThrow({
        where: { postingBatchId: preparedData.postingBatchId },
      });
      expect(applied).toMatchObject({
        rootManifestId: root.id,
        baseSettlementVersionId: timeRevision.settlementVersionId,
        settlementVersionId: preparedData.settlementVersionId,
        correctionRequestId: submittedData.requestId,
        sourceProofId: sourceProof.id,
        predecessorManifestId: null,
        expectedEntryCount: population * 8,
      });
      await assertCorrectionPairs(f.db, applied.id, roots, null, 0, new Map());
      const [pendingCount, bindingCount, materializedCount, receiptCount] = await Promise.all([
        f.db.correctionPendingTimeAllocation.count({
          where: { applicationId: preparedData.applicationId },
        }),
        f.db.correctionTimeAllocationBinding.count({ where: { proofId: sourceProof.id } }),
        f.db.participantTimeAllocationRevision.count({
          where: { correctionPendingAllocationId: { not: null } },
        }),
        f.db.participantTimeAllocationCommandReceipt.count({
          where: { operationCode: 'recognize_correction_time_allocation' },
        }),
      ]);
      expect([pendingCount, bindingCount, materializedCount, receiptCount]).toEqual([
        1,
        sources.length,
        1,
        1,
      ]);
      const bindings = await f.db.correctionTimeAllocationBinding.findMany({
        where: { proofId: sourceProof.id },
      });
      const remaining = new Map(
        bindings.map((row) => [row.participationIdentityId + '/' + row.segmentKey, row]),
      );
      expect(remaining.size).toBe(population * 5);
      for (const original of allocations) {
        const key = original.participationIdentityId + '/' + original.segmentKey;
        const binding = remaining.get(key);
        const changed = original.id === pending.baseAllocationRevisionId;
        if (
          !binding ||
          binding.pendingAllocationId !== (changed ? pending.id : null) ||
          binding.sourceSegmentId !==
            (changed ? pending.targetSegmentRevisionId : original.sourceSegmentId) ||
          binding.sourceSegmentRevision !== original.sourceSegmentRevision + (changed ? 1 : 0) ||
          binding.allocationRevisionId !==
            (changed ? pending.targetAllocationRevisionId : original.id)
        )
          throw new Error('expected exactly one changed binding and every unchanged source');
        remaining.delete(key);
      }
      expect(remaining.size).toBe(0);
      await assertFactAllocationHistory(f.db, p.activityId, p.sample, START, p.identityId, pending);
      console.info(
        'D7 fact correction',
        JSON.stringify({
          population,
          totalMs: Math.round(performance.now() - started),
          bindings: bindings.length,
          materializedCount,
          receiptCount,
          expectedSliceCount,
        }),
      );
    },
    largeCaseMs,
  );

  async function prepareHumanBudgetCorrection(schemaVersion: 2 | 3) {
    const { p, timeRevision, root, roots, source, allocation } =
      await createCommittedFactCorrectionBase();
    if (source.checkOutAt === null) throw new Error('closed source segment required');
    const url = `${D13_APP}/${p.activityId}/time-corrections`;
    const submitted = await request(httpServer(humanCorrectionTestApp(f)))
      .post(url)
      .set('Authorization', f.creator.auth)
      .send({
        participationIdentityId: source.participationIdentityId,
        requestTypeCode: 'time',
        requestedChangeJson: {
          schemaVersion,
          results: [],
          segments:
            schemaVersion === 3
              ? [
                  {
                    participationIdentityId: source.participationIdentityId,
                    segmentKey: source.segmentKey,
                    checkInAt: source.checkInAt.toISOString(),
                    checkOutAt: new Date(source.checkOutAt.getTime() - 60_000).toISOString(),
                    resultCode: source.resultCode,
                    serviceHours: '0.98',
                  },
                ]
              : [],
          timeCorrection: {
            baseSettlementVersionId: timeRevision.settlementVersionId,
            baseTimeLedgerHash: root.contentHash,
            reason: 'bounded Human commit transaction fixture',
            items: roots.map((entry) => ({
              rootEntryId: entry.id,
              recognizedSeconds:
                entry.categoryCode === 'volunteer_service' ? 3540 : entry.recognizedSeconds,
            })),
          },
          ...(schemaVersion === 3
            ? {
                allocations: [
                  {
                    participationIdentityId: source.participationIdentityId,
                    segmentKey: source.segmentKey,
                    baseSegmentRevisionId: source.id,
                    baseAllocationRevisionId: allocation.id,
                    recognitionModeCode: 'automatic',
                    manualReason: null,
                    slices: [],
                    evidenceAttachmentIds: [],
                  },
                ],
              }
            : {}),
        },
        reason: 'bounded Human commit transaction fixture',
        operationKey: f.key('budget_submit'),
      })
      .expect(201);
    await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${url}/${submitted.body.data.requestId}/review`)
      .set('Authorization', f.reviewer.auth)
      .send({ actionCode: 'approve', expectedRequestVersion: submitted.body.data.requestVersion })
      .expect(200);
    const requestId = submitted.body.data.requestId as string;
    const prepareKey = f.key('budget_prepare');
    const prepare = () =>
      request(httpServer(humanCorrectionTestApp(f)))
        .post(`${url}/${requestId}/prepare`)
        .set('Authorization', f.reviewer.auth)
        .send({
          expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
          operationKey: prepareKey,
        });
    const prepared = await prepare().expect(200);
    const target = prepared.body.data as { applicationId: string; postingBatchId: string };
    const payload = {
      expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
      correctionApplicationId: target.applicationId,
      postingBatchId: target.postingBatchId,
      operationKey: f.key('budget_commit'),
    };
    return {
      activityId: p.activityId,
      requestId,
      memberId: (
        await f.db.activityParticipationIdentity.findUniqueOrThrow({
          where: { id: source.participationIdentityId },
          select: { memberId: true },
        })
      ).memberId,
      reprepare: prepare,
      ...target,
      send: (override?: Pick<typeof payload, 'correctionApplicationId' | 'postingBatchId'>) =>
        request(httpServer(humanCorrectionTestApp(f)))
          .post(`${url}/${requestId}/commit`)
          .set('Authorization', f.reviewer.auth)
          .send({ ...payload, ...override }),
    };
  }

  it.each([true, false])(
    'AUD-0013 keeps the original V2 correction target on resubmit (whole activity %s)',
    async (wholeActivity) => {
      const { p, timeRevision, root, roots, source } = await createCommittedFactCorrectionBase();
      const server = httpServer(humanCorrectionTestApp(f));
      const url = `${D13_APP}/${p.activityId}/time-corrections`;
      const target = wholeActivity ? null : source.participationIdentityId;
      const payload = {
        participationIdentityId: target,
        requestTypeCode: 'time',
        requestedChangeJson: {
          schemaVersion: 2,
          results: [],
          segments: [],
          timeCorrection: {
            baseSettlementVersionId: timeRevision.settlementVersionId,
            baseTimeLedgerHash: root.contentHash,
            reason: '核对一人的分类工时',
            items: roots.map((entry) => ({
              rootEntryId: entry.id,
              recognizedSeconds:
                entry.categoryCode === 'volunteer_service' ? 3540 : entry.recognizedSeconds,
            })),
          },
        },
        reason: '核对原申请的活动或场次目标',
      };
      const start = await request(server)
        .post(url)
        .set('Authorization', f.creator.auth)
        .send({ ...payload, operationKey: f.key('v2_target_submit') })
        .expect(201);
      const first = start.body.data as { requestId: string; requestVersion: number };
      await request(server)
        .get(`${url}/${first.requestId}`)
        .set('Authorization', f.reviewer.auth)
        .expect(404);
      const readPermission = await f.db.permission.findUniqueOrThrow({
        where: { code: 'activity.time-settlement.read' },
      });
      const readRole = await f.db.rbacRole.create({
        data: { code: f.key('correction_target_reader'), displayName: '原目标详情复核测试' },
      });
      await f.db.rolePermission.create({
        data: { roleId: readRole.id, permissionId: readPermission.id },
      });
      await f.db.roleBinding.create({
        data: {
          principalType: PrincipalType.USER,
          principalId: f.reviewer.id,
          roleId: readRole.id,
          scopeType: BindingScopeType.ORGANIZATION,
          scopeOrgId: f.organizationId,
        },
      });
      const toReview = await request(server)
        .get(`${url}/${first.requestId}`)
        .set('Authorization', f.reviewer.auth)
        .expect(200);
      expect(toReview.body.data).toMatchObject({
        participationIdentityId: target,
        statusCode: 'pending',
      });
      await request(server)
        .post(`${url}/${first.requestId}/review`)
        .set('Authorization', f.reviewer.auth)
        .send({
          actionCode: 'return',
          expectedRequestVersion: first.requestVersion,
          note: '请补充原场次的依据',
        })
        .expect(200);
      const detail = await request(server)
        .get(`${url}/${first.requestId}`)
        .set('Authorization', f.creator.auth)
        .expect(200);
      expect(detail.body.data).toMatchObject({
        participationIdentityId: target,
        statusCode: 'returned',
      });
      const list = await request(server).get(url).set('Authorization', f.creator.auth).expect(200);
      const row = (list.body.data.items as Array<{ requestId: string }>).find(
        (item) => item.requestId === first.requestId,
      );
      expect(row).toBeDefined();
      expect(row).not.toHaveProperty('participationIdentityId');
      const wrongTarget = wholeActivity ? source.participationIdentityId : null;
      const wrong = await request(server)
        .post(`${url}/${first.requestId}/resubmit`)
        .set('Authorization', f.creator.auth)
        .send({
          ...payload,
          participationIdentityId: wrongTarget,
          operationKey: f.key('v2_target_wrong'),
        })
        .expect(400);
      expect(wrong.body.code).toBe(BizCode.CORRECTION_CHANGE_SET_INVALID.code);
      const submitted = await request(server)
        .post(`${url}/${first.requestId}/resubmit`)
        .set('Authorization', f.creator.auth)
        .send({
          ...payload,
          reason: '已补充原申请目标的依据',
          operationKey: f.key('v2_target_right'),
        })
        .expect(201);
      const nextId = submitted.body.data.requestId as string;
      expect(nextId).not.toBe(first.requestId);
      const next = await request(server)
        .get(`${url}/${nextId}`)
        .set('Authorization', f.creator.auth)
        .expect(200);
      expect(next.body.data).toMatchObject({
        participationIdentityId: target,
        statusCode: 'pending',
        resubmittedFromRequestId: first.requestId,
      });
    },
  );

  it('AUD-0105 rechecks the submitted activity evidence before preparing an ordinary V2 correction', async () => {
    const { p, timeRevision, root, roots } = await createCommittedFactCorrectionBase();
    const server = httpServer(humanCorrectionTestApp(f));
    const url = `${D13_APP}/${p.activityId}/time-corrections`;
    const attachment = await f.db.attachment.create({
      data: {
        key: f.key('v2_correction_evidence'),
        originalName: 'correction-evidence.txt',
        mime: 'text/plain',
        size: 7,
        uploadedBy: f.creator.id,
        ownerType: 'activity',
        ownerId: p.activityId,
      },
    });
    const seedEvidenceStorage = (evidence: { id: string; key: string }) =>
      f.db.storageObject.create({
        data: {
          key: evidence.key,
          state: 'available',
          source: 'attachment_signed_upload',
          providerType: 'LOCAL',
          localNamespace: 'd13-correction-evidence',
          expectedSize: 7n,
          actualSize: 7n,
          expectedMime: 'text/plain',
          resourceType: 'attachment',
          resourceId: evidence.id,
          verifiedAt: new Date(),
          presentAt: new Date(),
          lastProviderCheckedAt: new Date(),
        },
      });
    await seedEvidenceStorage(attachment);
    const tryDelete = (tx: Prisma.TransactionClient) =>
      f.app.get(AttachmentStorageOrchestrator).prepareDeleteInTransaction(tx, {
        attachmentId: attachment.id,
        actorUserId: f.creator.id,
        actorRoleSnap: Role.USER,
        allowAuthorizedJoin: true,
        scope: 'self',
        deletedByPath: 'owner',
        auditMeta: { requestId: f.key('v2_evidence_delete'), ip: null, ua: null },
      });
    const otherActivity = await createD13Draft(f);
    const foreignAttachment = await f.db.attachment.create({
      data: {
        key: f.key('v2_other_activity_evidence'),
        originalName: 'other-activity-evidence.txt',
        mime: 'text/plain',
        size: 7,
        uploadedBy: f.creator.id,
        ownerType: 'activity',
        ownerId: otherActivity.activityId,
      },
    });
    await seedEvidenceStorage(foreignAttachment);
    const payload = {
      participationIdentityId: null,
      requestTypeCode: 'time',
      requestedChangeJson: {
        schemaVersion: 2,
        results: [],
        segments: [],
        timeCorrection: {
          baseSettlementVersionId: timeRevision.settlementVersionId,
          baseTimeLedgerHash: root.contentHash,
          reason: '核对分类工时和已有同场证据',
          items: roots.map((entry) => ({
            rootEntryId: entry.id,
            recognizedSeconds:
              entry.categoryCode === 'volunteer_service' ? 3540 : entry.recognizedSeconds,
          })),
        },
      },
      reason: '核对合成活动的已经上传文件',
    };
    const submit = (attachmentId: string, suffix: string) =>
      request(server)
        .post(url)
        .set('Authorization', f.creator.auth)
        .send({ ...payload, attachmentIds: [attachmentId], operationKey: f.key(suffix) });
    for (const [id, name] of [
      [f.key('unavailable_attachment'), 'unavailable'],
      [foreignAttachment.id, 'foreign'],
    ]) {
      const rejected = await submit(id, 'v2_attachment_' + name).expect(404);
      expect(rejected.body.code).toBe(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE.code);
    }
    expect(
      await f.db.attendanceCorrectionRequest.count({ where: { activityId: p.activityId } }),
    ).toBe(0);

    const submitted = await submit(attachment.id, 'v2_attachment_submit').expect(201);
    const firstRequest = submitted.body.data as { requestId: string; requestVersion: number };
    const detail = await request(server)
      .get(`${url}/${firstRequest.requestId}`)
      .set('Authorization', f.creator.auth)
      .expect(200);
    expect(detail.body.data).toMatchObject({
      attachmentIds: [attachment.id],
      evidenceStatusCode: 'not_frozen',
    });
    const assertCanDeleteWithoutChangingFixture = async () => {
      const rollbackProbe = new Error('rollback isolated unprepared attachment delete');
      await expect(
        f.db.$transaction(async (tx) => {
          expect(await tryDelete(tx)).toEqual(expect.any(String));
          throw rollbackProbe;
        }),
      ).rejects.toBe(rollbackProbe);
    };
    await request(server)
      .post(`${url}/${firstRequest.requestId}/review`)
      .set('Authorization', f.reviewer.auth)
      .send({
        actionCode: 'return',
        expectedRequestVersion: firstRequest.requestVersion,
        note: '请补充同场证据',
      })
      .expect(200);
    await assertCanDeleteWithoutChangingFixture();
    const returnedRequest = await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
      where: { id: firstRequest.requestId },
      select: { statusCode: true },
    });
    expect(returnedRequest.statusCode).toBe('returned');
    const resubmitted = await request(server)
      .post(`${url}/${firstRequest.requestId}/resubmit`)
      .set('Authorization', f.creator.auth)
      .send({
        ...payload,
        attachmentIds: [attachment.id],
        reason: '已补充同场证据说明',
        operationKey: f.key('v2_attachment_resubmit'),
      })
      .expect(201);
    const created = resubmitted.body.data as { requestId: string; requestVersion: number };
    expect(
      await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
        where: { id: firstRequest.requestId },
        select: { statusCode: true },
      }),
    ).toEqual({ statusCode: 'voided' });
    await assertCanDeleteWithoutChangingFixture();

    await request(server)
      .post(`${url}/${created.requestId}/review`)
      .set('Authorization', f.reviewer.auth)
      .send({
        actionCode: 'approve',
        expectedRequestVersion: created.requestVersion,
        note: '合成证据已核对',
      })
      .expect(200);
    const prepare = (operationKey: string) =>
      request(server)
        .post(`${url}/${created.requestId}/prepare`)
        .set('Authorization', f.reviewer.auth)
        .send({
          expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
          operationKey,
        });

    // The sole local object became unavailable between review and prepare.
    await f.db.storageObject.update({
      where: { key: attachment.key },
      data: { deleteRequestedAt: new Date() },
    });
    const unavailable = await prepare(f.key('v2_attachment_unavailable')).expect(404);
    expect(unavailable.body.code).toBe(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE.code);
    expect(
      await f.db.correctionApplication.count({ where: { correctionRequestId: created.requestId } }),
    ).toBe(0);

    // Restore this isolated fixture to exercise the valid preparation path.
    await f.db.storageObject.update({
      where: { key: attachment.key },
      data: { deleteRequestedAt: null },
    });
    await prepare(f.key('v2_attachment_available')).expect(200);
    const attachmentAfter = await request(server)
      .get(`${url}/${created.requestId}`)
      .set('Authorization', f.creator.auth)
      .expect(200);
    expect(attachmentAfter.body.data).toMatchObject({
      attachmentIds: [attachment.id],
      evidenceStatusCode: 'frozen',
    });
    await expect(f.db.$transaction(tryDelete)).rejects.toMatchObject({
      biz: BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING,
    });
    expect(
      await f.db.storageObject.findUniqueOrThrow({ where: { key: attachment.key } }),
    ).toMatchObject({ state: 'available', deleteRequestedAt: null });

    expect(
      await f.db.correctionApplication.count({ where: { correctionRequestId: created.requestId } }),
    ).toBe(1);
    // A failed application still has the original successful preparation as evidence.
    await f.db.correctionApplication.updateMany({
      where: { correctionRequestId: created.requestId },
      data: { statusCode: 'failed' },
    });
    await expect(f.db.$transaction(tryDelete)).rejects.toMatchObject({
      biz: BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING,
    });
    expect(
      await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
        where: { id: created.requestId },
      }),
    ).toMatchObject({ attachmentIds: [attachment.id] });
  });

  it('preserves the original service credit and current classified seconds when only points change after a time correction', async () => {
    const first = await prepareHumanBudgetCorrection(2);
    await first.send().expect(200);
    const credits = (postingBatchId: string) =>
      f.db.participationTimeCorrectionEntry.findMany({
        where: { postingBatchId, entryTypeCode: 'credit' },
        select: {
          rootEntryId: true,
          secondsDelta: true,
          categoryCode: true,
          participationIdentityId: true,
        },
        orderBy: { rootEntryId: 'asc' },
      });
    const before = await credits(first.postingBatchId);
    const volunteer = before.find((entry) => entry.categoryCode === 'volunteer_service');
    if (!volunteer) throw new Error('volunteer credit required');
    expect(volunteer.secondsDelta).toBe(3540);
    const { participationIdentityId } = volunteer;
    const manifest = await f.db.participationTimeCorrectionManifest.findUniqueOrThrow({
      where: { postingBatchId: first.postingBatchId },
    });
    const original = await f.db.participantSettlementResultRevision.findFirstOrThrow({
      where: { settlementVersionId: manifest.settlementVersionId, participationIdentityId },
    });
    const displayedHours = (volunteer.secondsDelta / 3600).toFixed(2);
    expect(displayedHours).toBe('0.98');
    expect(original.recognizedServiceHours.toFixed(2)).toBe('1.00');
    const points = original.recognizedContributionPoints.plus(1).toFixed(2);
    const reason = '复核该队员的贡献分，保留上次更正的时长';
    const url = `${D13_APP}/${first.activityId}/time-corrections`;
    const server = httpServer(humanCorrectionTestApp(f));
    const submitted = await request(server)
      .post(url)
      .set('Authorization', f.creator.auth)
      .send({
        participationIdentityId,
        requestTypeCode: 'points',
        reason,
        operationKey: f.key('points_submit'),
        requestedChangeJson: {
          schemaVersion: 2,
          results: [
            {
              participationIdentityId,
              resultCode: 'present',
              lateFlag: original.lateFlag,
              earlyLeaveFlag: original.earlyLeaveFlag,
              recognizedServiceHours: displayedHours,
              recognizedContributionPoints: points,
              adjustmentReason: reason,
            },
          ],
          segments: [],
          timeCorrection: {
            baseSettlementVersionId: manifest.settlementVersionId,
            baseTimeLedgerHash: manifest.contentHash,
            reason,
            items: before.map((entry) => ({
              rootEntryId: entry.rootEntryId,
              recognizedSeconds: entry.secondsDelta,
            })),
          },
        },
      })
      .expect(201);
    const { requestId, requestVersion } = submitted.body.data as {
      requestId: string;
      requestVersion: number;
    };
    const act = (action: string) =>
      request(server).post(`${url}/${requestId}/${action}`).set('Authorization', f.reviewer.auth);
    await act('review')
      .send({ actionCode: 'approve', expectedRequestVersion: requestVersion })
      .expect(200);
    const expectedBaseSettlementVersionId = manifest.settlementVersionId;
    const prepared = await act('prepare')
      .send({ expectedBaseSettlementVersionId, operationKey: f.key('points_prepare') })
      .expect(200);
    const { applicationId, postingBatchId } = prepared.body.data as {
      applicationId: string;
      postingBatchId: string;
    };
    await act('commit')
      .send({
        expectedBaseSettlementVersionId,
        correctionApplicationId: applicationId,
        postingBatchId,
        operationKey: f.key('points_commit'),
      })
      .expect(200);

    expect(await credits(postingBatchId)).toEqual(before);
    const posted = await f.db.participantSettlementResultRevision.findFirstOrThrow({
      where: { correctionRequestId: requestId, participationIdentityId, statusCode: 'committed' },
    });
    expect(posted.recognizedContributionPoints.toFixed(2)).toBe(points);
    expect(posted.recognizedServiceHours.toFixed(2)).toBe(
      original.recognizedServiceHours.toFixed(2),
    );
    expect(posted).toMatchObject({
      resultCode: original.resultCode,
      lateFlag: original.lateFlag,
      earlyLeaveFlag: original.earlyLeaveFlag,
    });
    const serviceCredit = await f.db.participationLedgerEntry.findFirstOrThrow({
      where: { postingBatchId, participationIdentityId, entryTypeCode: 'service_credit' },
    });
    expect(serviceCredit.serviceHoursDelta.toFixed(2)).toBe('1.00');
  });

  it('ST1-127 traces the ordinary correction credit to the frozen attendance without changing service or points', async () => {
    const target = await prepareHumanBudgetCorrection(2);
    expect(target.memberId).toBe(actor.memberId);
    await target.send().expect(200);
    const service = f.app.get(LedgerQueryService);
    const query = { activityId: target.activityId, page: 1, pageSize: 20 };
    const listed = await service.listForCurrentMember(query, actor);
    const serviceCredits = listed.items.filter((item) => item.entryTypeCode === 'service_credit');
    expect(serviceCredits).toHaveLength(2);
    expect(listed.items.some((item) => item.entryTypeCode === 'service_reversal')).toBe(true);
    expect(
      serviceCredits.filter((item) => item.entryKey.startsWith(target.postingBatchId + ':')),
    ).toHaveLength(1);
    const before = await f.db.participationLedgerEntry.findMany({
      where: { activityId: target.activityId },
      orderBy: { id: 'asc' },
    });
    const expected = [{ checkInAt: START, checkOutAt: END, closeKind: 'check_out' }];
    for (const item of listed.items) {
      expect(item).not.toHaveProperty('attendanceSegments');
      const detail = await service.listForCurrentMember(
        { ...query, entryKey: item.entryKey },
        actor,
      );
      expect(detail.total).toBe(1);
      expect(detail.items[0]).toEqual({
        ...item,
        attendanceSegments: item.entryTypeCode === 'service_credit' ? expected : [],
      });
    }
    const credited = await f.db.participationTimeCorrectionEntry.findFirstOrThrow({
      where: {
        postingBatchId: target.postingBatchId,
        categoryCode: 'volunteer_service',
        entryTypeCode: 'credit',
      },
    });
    expect(credited.secondsDelta).toBe(3540);
    expect(
      await f.db.participationLedgerEntry.findMany({
        where: { activityId: target.activityId },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(before);
  });

  it('AUD-0011 restores a synchronous approved V2 correction after day-state drift and posts the new batch once', async () => {
    const f2 = await prepareHumanBudgetCorrection(2);
    const state = await f.db.memberContributionDayState.findFirstOrThrow({
      where: { memberId: f2.memberId },
    });
    const before = await f.db.participationLedgerEntry.findMany({
      where: { postingBatchId: f2.postingBatchId },
      orderBy: { id: 'asc' },
    });
    const originals = before.flatMap((e) => (e.reversesEntryId ? [e.reversesEntryId] : []));
    expect(originals.length).toBeGreaterThan(0);
    const readOriginals = () =>
      f.db.participationLedgerEntry.findMany({
        where: { id: { in: originals } },
        orderBy: { id: 'asc' },
      });
    const sourceCredits = await readOriginals();
    expect(sourceCredits).toHaveLength(originals.length);
    expect(
      await f.db.ledgerEntryReversalClaim.count({ where: { originalEntryId: { in: originals } } }),
    ).toBe(originals.length);
    // A separate service-only posting can advance this day's version without changing its points.
    await f.db.memberContributionDayState.update({
      where: { id: state.id },
      data: { version: { increment: 1 } },
    });
    const rejected = await f2.send().expect(409);
    expect(rejected.body.code).toBe(20084);
    expect(
      await f.db.attendanceCorrectionRequest.findUniqueOrThrow({ where: { id: f2.requestId } }),
    ).toMatchObject({ statusCode: 'approved' });
    expect(
      await f.db.ledgerPostingBatch.findUniqueOrThrow({ where: { id: f2.postingBatchId } }),
    ).toMatchObject({ statusCode: 'failed', committedAt: null });
    expect(
      await f.db.correctionApplication.findUniqueOrThrow({ where: { id: f2.applicationId } }),
    ).toMatchObject({ statusCode: 'failed' });
    expect(
      await f.db.ledgerEntryReversalClaim.count({ where: { originalEntryId: { in: originals } } }),
    ).toBe(0);
    expect(
      await f.db.participationLedgerEntry.findMany({
        where: { postingBatchId: f2.postingBatchId },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(before);

    expect(await readOriginals()).toEqual(sourceCredits);
    const prepared = await f2.reprepare().expect(200);
    const { applicationId, postingBatchId } = prepared.body.data as {
      applicationId: string;
      postingBatchId: string;
    };
    expect(applicationId).not.toBe(f2.applicationId);
    expect(postingBatchId).not.toBe(f2.postingBatchId);
    await f2.send().expect(409); // An old command must not advance the replacement.
    const posted = await f2
      .send({ correctionApplicationId: applicationId, postingBatchId })
      .expect(200);
    expect(posted.body.data).toMatchObject({
      applicationId,
      postingBatchId,
      correctionStatus: 'applied',
    });
    const replay = await f2
      .send({ correctionApplicationId: applicationId, postingBatchId })
      .expect(200);
    expect(replay.body.data).toMatchObject({ postingBatchId, replayed: true });
    expect(
      await f.db.ledgerEntryReversalClaim.count({ where: { originalEntryId: { in: originals } } }),
    ).toBe(originals.length);
    expect(await readOriginals()).toEqual(sourceCredits);
    const activeReversals = await f.db.participationLedgerEntry.findMany({
      where: { postingBatchId, reversesEntryId: { not: null } },
    });
    expect(activeReversals.map((item) => item.reversesEntryId).sort()).toEqual(
      [...originals].sort(),
    );
    for (const credit of sourceCredits) {
      const reversal = activeReversals.find((item) => item.reversesEntryId === credit.id);
      expect(reversal).toMatchObject({
        activityId: credit.activityId,
        memberId: credit.memberId,
        participationIdentityId: credit.participationIdentityId,
        sessionId: credit.sessionId,
      });
      for (const column of [
        'serviceHoursDelta',
        'recognizedPointsDelta',
        'creditedPointsDelta',
        'cappedOutPointsDelta',
      ] as const) {
        expect(reversal?.[column].plus(credit[column]).isZero()).toBe(true);
      }
    }
    expect(
      await f.db.ledgerPostingBatch.count({
        where: { settlementRun: { activityId: f2.activityId }, statusCode: 'committed' },
      }),
    ).toBe(2); // Original and exactly one correction.
  });

  async function humanBudgetState(activityId: string) {
    const orderBy = { id: 'asc' as const };
    return {
      activity: await f.db.activity.findUniqueOrThrow({ where: { id: activityId } }),
      run: await f.db.attendanceSettlementRun.findUniqueOrThrow({ where: { activityId } }),
      versions: await f.db.attendanceSettlementVersion.findMany({
        where: { settlementRun: { activityId } },
        orderBy,
      }),
      results: await f.db.participantSettlementResultRevision.findMany({
        where: { settlementVersion: { settlementRun: { activityId } } },
        orderBy,
      }),
      segments: await f.db.participantServiceSegmentRevision.findMany({
        where: { identity: { activityId } },
        orderBy,
      }),
      allocations: await f.db.participantTimeAllocationRevision.findMany({
        where: { activityId },
        include: { slices: { orderBy }, evidence: { orderBy }, commandReceipt: true },
        orderBy,
      }),
      bindings: await f.db.correctionTimeAllocationBinding.findMany({
        where: { activityId },
        orderBy,
      }),
      proofs: await f.db.correctionTimeSourceProof.findMany({ where: { activityId }, orderBy }),
      batches: await f.db.ledgerPostingBatch.findMany({
        where: { settlementVersion: { settlementRun: { activityId } } },
        orderBy,
      }),
      entries: await f.db.participationLedgerEntry.findMany({
        where: { postingBatch: { settlementVersion: { settlementRun: { activityId } } } },
        orderBy,
      }),
      dayStates: await f.db.memberContributionDayState.findMany({
        where: { memberId: f.creator.memberId },
        orderBy,
      }),
      closures: await f.db.activitySettlementClosureRevision.findMany({
        where: { activityId },
        orderBy,
      }),
      requests: await f.db.attendanceCorrectionRequest.findMany({ where: { activityId }, orderBy }),
      applications: await f.db.correctionApplication.findMany({
        where: { correctionRequest: { activityId } },
        orderBy,
      }),
      receipts: await f.db.participationTimeCorrectionCommitReceipt.findMany({
        where: { activityId },
        orderBy,
      }),
      audit: await f.db.auditLog.findMany({ where: { resourceId: activityId }, orderBy }),
      outbox: await f.db.notificationOutboxIntent.findMany({
        where: { aggregateId: activityId },
        orderBy,
      }),
    };
  }

  async function memberBudgetLockAvailable() {
    const [row] = await f.db.$queryRaw<Array<{ available: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${f.creator.memberId})) AS available
    `;
    return row.available;
  }

  function pauseHumanBudgetCommit(
    target: Awaited<ReturnType<typeof prepareHumanBudgetCorrection>>,
    before: Awaited<ReturnType<typeof humanBudgetState>>,
    seconds: number,
  ) {
    const recorder = humanCorrectionTestService(f, CorrectionAuditRecorder);
    const logCommit = recorder.logCommit.bind(recorder);
    return jest.spyOn(recorder, 'logCommit').mockImplementationOnce(async (args) => {
      await logCommit(args);
      // The real last audit and outbox are already written, but a second connection
      // must still see the old business state while the existing member lock is held.
      expect(
        await args.tx.participationTimeCorrectionCommitReceipt.count({
          where: { postingBatchId: target.postingBatchId },
        }),
      ).toBe(1);
      expect(
        await args.tx.notificationOutboxIntent.count({
          where: { eventKey: `settlement-ledger-commit:${target.postingBatchId}` },
        }),
      ).toBe(1);
      expect(
        await args.tx.auditLog.count({ where: { resourceId: target.activityId } }),
      ).toBeGreaterThan(before.audit.length);
      expect(await memberBudgetLockAvailable()).toBe(false);
      expect(await humanBudgetState(target.activityId)).toEqual(before);
      await args.tx.$queryRaw`SELECT pg_sleep(${seconds}::double precision)::text`;
    });
  }

  it.each([2, 3] as const)(
    'atomically commits and replays Human V%i beyond seven seconds',
    async (version) => {
      const target = await prepareHumanBudgetCorrection(version);
      const before = await humanBudgetState(target.activityId);
      const pause = pauseHumanBudgetCommit(target, before, 8);
      const startedAt = performance.now();
      const committed = await target.send();
      expect(pause).toHaveBeenCalledTimes(1);
      pause.mockRestore();
      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(8_000);
      expect({ status: committed.status, code: committed.body.code }).toEqual({
        status: 200,
        code: 0,
      });
      expect(committed.body.data).toMatchObject({
        applicationId: target.applicationId,
        postingBatchId: target.postingBatchId,
        applicationStatus: 'committed',
        replayed: false,
      });
      const after = await humanBudgetState(target.activityId);
      expect(after.receipts).toHaveLength(before.receipts.length + 1);
      expect(after.batches.find((row) => row.id === target.postingBatchId)).toMatchObject({
        statusCode: 'committed',
      });
      expect(after.applications.find((row) => row.id === target.applicationId)).toMatchObject({
        statusCode: 'committed',
      });
      expect(
        after.outbox.filter(
          (row) => row.eventKey === `settlement-ledger-commit:${target.postingBatchId}`,
        ),
      ).toHaveLength(1);
      expect(await memberBudgetLockAvailable()).toBe(true);

      // Committed applications have no preparing-proof hint. Their mandatory full
      // checks still belong to the same operation budget and must not append effects.
      const corrections = humanCorrectionTestService(f, ParticipationTimeCorrectionService);
      const assertComplete = corrections.assertComplete.bind(corrections);
      const replayProof = jest
        .spyOn(corrections, 'assertComplete')
        .mockImplementationOnce(async (...args) => {
          const proof = await assertComplete(...args);
          await args[0].$queryRaw`SELECT pg_sleep(8::double precision)::text`;
          return proof;
        });
      const replayStartedAt = performance.now();
      const replayed = await target.send();
      expect(replayProof).toHaveBeenCalled();
      expect(performance.now() - replayStartedAt).toBeGreaterThanOrEqual(8_000);
      expect({ status: replayed.status, code: replayed.body.code }).toEqual({
        status: 200,
        code: 0,
      });
      expect(replayed.body.data).toMatchObject({
        applicationId: target.applicationId,
        postingBatchId: target.postingBatchId,
        replayed: true,
      });
      expect(await humanBudgetState(target.activityId)).toEqual(after);
    },
    120000,
  );

  it('rolls back every Human V3 effect beyond fifteen seconds, releases locks and retries once', async () => {
    const target = await prepareHumanBudgetCorrection(3);
    const before = await humanBudgetState(target.activityId);
    const pause = pauseHumanBudgetCommit(target, before, 16);
    const corrections = humanCorrectionTestService(f, CorrectionApplicationService);
    const commit = corrections.commit.bind(corrections);
    let transactionFailure: unknown;
    jest.spyOn(corrections, 'commit').mockImplementationOnce(async (...args) => {
      try {
        return await commit(...args);
      } catch (error) {
        transactionFailure = error;
        throw error;
      }
    });
    const startedAt = performance.now();
    const failed = await target.send();
    expect(pause).toHaveBeenCalledTimes(1);
    pause.mockRestore();
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(15_000);
    expect({ status: failed.status, code: failed.body.code }).toEqual({
      status: BizCode.INTERNAL_ERROR.httpStatus,
      code: BizCode.INTERNAL_ERROR.code,
    });
    expect(transactionFailure).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(transactionFailure).toMatchObject({ code: 'P2028' });
    expect((transactionFailure as Error).message).toContain(
      'timeout for this transaction was 15000 ms',
    );
    expect(await humanBudgetState(target.activityId)).toEqual(before);
    expect(await memberBudgetLockAvailable()).toBe(true);
    // NOWAIT on another connection proves the aggregate row lock was released too.
    await f.db
      .$queryRaw`SELECT id FROM "Activity" WHERE id = ${target.activityId} FOR UPDATE NOWAIT`;

    const retried = await target.send();
    expect({ status: retried.status, code: retried.body.code }).toEqual({ status: 200, code: 0 });
    expect(retried.body.data).toMatchObject({
      applicationId: target.applicationId,
      postingBatchId: target.postingBatchId,
      replayed: false,
    });
    const after = await humanBudgetState(target.activityId);
    expect(after.receipts).toHaveLength(before.receipts.length + 1);
    expect(
      after.outbox.filter(
        (row) => row.eventKey === `settlement-ledger-commit:${target.postingBatchId}`,
      ),
    ).toHaveLength(1);
    const replayed = await target.send();
    expect({ status: replayed.status, code: replayed.body.code }).toEqual({ status: 200, code: 0 });
    expect(replayed.body.data.replayed).toBe(true);
    expect(await humanBudgetState(target.activityId)).toEqual(after);
  }, 120000);

  it('serializes concurrent Human commits into one effect and one exact replay', async () => {
    const { p, timeRevision, root, roots, source, allocation } =
      await createCommittedFactCorrectionBase();
    if (source.checkInAt === null || source.checkOutAt === null) {
      throw new Error('closed correction source required');
    }
    const correctionUrl = `${D13_APP}/${p.activityId}/time-corrections`;
    const submitted = await request(httpServer(humanCorrectionTestApp(f)))
      .post(correctionUrl)
      .set('Authorization', f.creator.auth)
      .send({
        participationIdentityId: source.participationIdentityId,
        requestTypeCode: 'time',
        requestedChangeJson: {
          schemaVersion: 3,
          results: [],
          segments: [
            {
              participationIdentityId: source.participationIdentityId,
              segmentKey: source.segmentKey,
              checkInAt: source.checkInAt.toISOString(),
              checkOutAt: new Date(source.checkOutAt.getTime() - 60_000).toISOString(),
              resultCode: source.resultCode,
              serviceHours: '0.98',
            },
          ],
          timeCorrection: {
            baseSettlementVersionId: timeRevision.settlementVersionId,
            baseTimeLedgerHash: root.contentHash,
            reason: '并发提交仍只应生效一条事实链',
            items: roots.map((entry) => ({
              rootEntryId: entry.id,
              recognizedSeconds:
                entry.categoryCode === 'volunteer_service' ? 3540 : entry.recognizedSeconds,
            })),
          },
          allocations: [
            {
              participationIdentityId: source.participationIdentityId,
              segmentKey: source.segmentKey,
              baseSegmentRevisionId: source.id,
              baseAllocationRevisionId: allocation.id,
              recognitionModeCode: 'automatic',
              manualReason: null,
              slices: [],
              evidenceAttachmentIds: [],
            },
          ],
        },
        reason: '并发提交验收',
        operationKey: f.key('human_concurrent_submit'),
      })
      .expect(201);
    const submittedData = submitted.body.data as { requestId: string; requestVersion: number };
    await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${correctionUrl}/${submittedData.requestId}/review`)
      .set('Authorization', f.reviewer.auth)
      .send({
        actionCode: 'approve',
        expectedRequestVersion: submittedData.requestVersion,
        note: '并发提交前复核通过',
      })
      .expect(200);
    const prepared = await request(httpServer(humanCorrectionTestApp(f)))
      .post(`${correctionUrl}/${submittedData.requestId}/prepare`)
      .set('Authorization', f.reviewer.auth)
      .send({
        expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
        operationKey: f.key('human_concurrent_prepare'),
      })
      .expect(200);
    const preparedData = prepared.body.data as {
      applicationId: string;
      postingBatchId: string;
      settlementVersionId: string;
    };
    const commitPayload = {
      expectedBaseSettlementVersionId: timeRevision.settlementVersionId,
      correctionApplicationId: preparedData.applicationId,
      postingBatchId: preparedData.postingBatchId,
      operationKey: f.key('human_concurrent_commit'),
    };
    const responses = await Promise.all(
      Array.from({ length: 2 }, () =>
        request(httpServer(humanCorrectionTestApp(f)))
          .post(`${correctionUrl}/${submittedData.requestId}/commit`)
          .set('Authorization', f.reviewer.auth)
          .send(commitPayload)
          .expect(200),
      ),
    );
    expect(responses.map((response) => response.body.data.replayed).sort()).toEqual([false, true]);
    for (const response of responses) {
      expect(response.body.data).toMatchObject({
        requestId: submittedData.requestId,
        applicationId: preparedData.applicationId,
        postingBatchId: preparedData.postingBatchId,
        settlementVersionId: preparedData.settlementVersionId,
        correctionStatus: 'applied',
        applicationStatus: 'committed',
      });
    }
    expect(
      await f.db.participationTimeCorrectionCommitReceipt.count({
        where: { postingBatchId: preparedData.postingBatchId },
      }),
    ).toBe(1);
    expect(
      await f.db.participantTimeAllocationCommandReceipt.count({
        where: { operationCode: 'recognize_correction_time_allocation' },
      }),
    ).toBe(1);
  }, 120000);

  it.each([...SETTLEMENT_SAMPLE_SIZES])(
    'commits complete pairs and replays within budget for %i identities',
    async (population) => {
      const pairStarted = performance.now();
      const p =
        population === 1
          ? { ...(await prepareSource()), sample: null }
          : await createCapacitySource(population);
      if (population === 1) await recognize(p);
      const service = f.app.get(ActivityTimeSettlementService);
      const originalPrepare = service.prepare.bind(service);
      const observePhases = population === REGULAR_PARTICIPANTS && r5CiAuthenticated();
      let phases: E4PreparePhaseDiagnostic | undefined;
      let phaseActive = false;
      let phaseFaults = 0;
      let queryObserverReady = false;
      let receivedQueries = 0;
      const observePhaseSafely = (work: () => unknown) =>
        safeD7Diagnostic(work, () => {
          phaseFaults++;
        });
      if (observePhases)
        observePhaseSafely(() => {
          phases = new E4PreparePhaseDiagnostic(
            [
              { phase: 'C3_PROOF', target: service, method: 'lockedProof' },
              { phase: 'C3_SOURCE', target: service, method: 'lockedSources' },
              {
                phase: 'C3_EVAL',
                target: f.app.get(ActivityTimeSettlementQueryService),
                method: 'evaluateInTx',
              },
              { phase: 'C3_BUCKET_WRITE', target: service, method: 'insertBuckets' },
              {
                phase: 'E4_PREPARE',
                target: f.app.get(ActivityContributionSettlementService),
                method: 'prepareTimeInTx',
              },
              { phase: 'C3_RECEIPT', target: service, method: 'receipt' },
            ],
            undefined,
            undefined,
            'C3_PREPARE',
          );
          // R5 CI supplies this same owner client with query events enabled.
          const queryClient = f.db as unknown as {
            $on(event: 'query', listener: (event: Prisma.QueryEvent) => void): void;
          };
          queryClient.$on('query', (event) => {
            if (!phaseActive) return;
            observePhaseSafely(() => {
              // Only kind/duration enter the observer; SQL and parameters never do.
              const kind = /^\s*(?:INSERT|UPDATE|DELETE)\b/iu.test(event.query)
                ? 'WRITE'
                : /^\s*(?:SELECT|WITH)\b/iu.test(event.query)
                  ? 'READ'
                  : null;
              if (kind) {
                receivedQueries++;
                phases?.query(kind, event.duration);
              }
            });
          });
          queryObserverReady = true;
        });
      const prepareSpy = jest.spyOn(service, 'prepare').mockImplementation((...args) => {
        const enteredMs = performance.now();
        const runPrepare = () => originalPrepare(...args);
        const observedPrepare = async () => {
          phaseActive = true;
          observePhaseSafely(() => phases?.begin());
          try {
            const result = await runPrepare();
            observePhaseSafely(() => phases?.finish('OK'));
            return result;
          } catch (error) {
            observePhaseSafely(() => phases?.finish('FAIL'));
            throw error;
          } finally {
            phaseActive = false;
          }
        };
        return observeD7SetupRejection(observePhases ? observedPrepare : runPrepare, (error) => {
          // Closed projections only: no message, query, parameters, IDs or credentials.
          console.info(
            '[d7-main-settlement-failure] ' +
              JSON.stringify({
                phase: 'prepare',
                population,
                elapsedMs: Math.round(performance.now() - enteredMs),
                code: diagnosticCode(error),
                ...commitErrorLocation(error),
              }),
          );
        });
      });
      const preparedTime = await (async () => {
        try {
          return await post(p.url + '/prepare', prepareCommand(p));
        } finally {
          prepareSpy.mockRestore();
          if (observePhases) {
            observePhaseSafely(() => phases?.restore());
            // Emit only after the original request settles, outside its transaction.
            deferD7Diagnostic(() => {
              const metadata = {
                population,
                profile: 'C3_PREPARE',
                phaseFaults,
                queryCoverage: queryObserverReady && receivedQueries > 0 ? 'OBSERVED' : 'UNKNOWN',
                querySemantics: 'RECEIVED_READ_WRITE_EVENTS_ONLY',
                cpuSemantics: 'NODE_PROCESS_INCLUSIVE_NOT_DATABASE',
                phaseSemantics: 'INCLUSIVE_DO_NOT_SUM',
              };
              const emitted = phases?.emitTo((json) =>
                console.info(
                  '[d7-main-prepare-phases] ' +
                    JSON.stringify({
                      ...metadata,
                      status:
                        phaseFaults === 0 &&
                        queryObserverReady &&
                        receivedQueries > 0 &&
                        phases?.snapshot().status === 'COMPLETE'
                          ? 'COMPLETE'
                          : 'UNKNOWN',
                      timing: JSON.parse(json) as unknown,
                    }),
                ),
              );
              if (!emitted)
                console.info(
                  '[d7-main-prepare-phases] ' +
                    JSON.stringify({ ...metadata, status: 'UNKNOWN', reason: 'EMIT_UNAVAILABLE' }),
                );
            });
          }
        }
      })();
      const originalSubmit = service.submit.bind(service);
      const submitSpy = jest.spyOn(service, 'submit').mockImplementation((...args) => {
        const enteredMs = performance.now();
        return observeD7SetupRejection(
          () => originalSubmit(...args),
          (error) => {
            console.info(
              '[d7-main-settlement-failure] ' +
                JSON.stringify({
                  phase: 'submit',
                  population,
                  elapsedMs: Math.round(performance.now() - enteredMs),
                  code: diagnosticCode(error),
                  ...commitErrorLocation(error),
                }),
            );
          },
        );
      });
      const submittedTime = await (async () => {
        try {
          return await post(p.url + '/submit', {
            operationKey: f.key('submit_time'),
            expectedDraftVersion: p.proof.expectedDraftVersion,
            expectedEvidenceSealId: p.proof.expectedEvidenceSealId,
            timeRevisionId: preparedTime.timeRevisionId,
            expectedBucketContentHash: preparedTime.bucketContentHash,
          });
        } finally {
          submitSpy.mockRestore();
        }
      })();
      const { timeRevision, finalActor, finalRole, batch } = await createClassifiedPostingFixture(
        submittedTime.timeRevisionId as string,
        population,
      );
      const preparation = f.app.get(LedgerPreparationService);
      const job = await preparation.ensurePrepareJob(batch.id);
      const items = await f.db.activityBatchJobItem.findMany({ where: { jobId: job.jobId } });
      for (const item of items) await preparation.prepareChunk(job.jobId, item.id);
      await preparation.finalize(job.jobId);
      await f.app
        .get(LedgerPostingService)
        .commitBatch(
          { postingBatchId: batch.id, operationKey: f.key('initial_commit') },
          finalActor,
          meta,
        );
      await f.db.roleBinding.create({
        data: {
          principalType: PrincipalType.USER,
          principalId: finalActor.id,
          roleId: finalRole.id,
          scopeType: BindingScopeType.GLOBAL,
        },
      });
      const root = await f.db.participationTimeLedgerManifest.findUniqueOrThrow({
        where: { postingBatchId: batch.id },
      });
      const roots = await f.db.participationTimeLedgerEntry.findMany({
        where: { manifestId: root.id },
        orderBy: { id: 'asc' },
      });
      console.info('D7 pairs base ms', population, Math.round(performance.now() - pairStarted));
      await assertPostedRoots(f.db, roots, p.sample, timeRevision, root);
      if (!p.sample) {
        expect(roots).toHaveLength(4);
        for (const row of roots)
          expect(row.recognizedSeconds).toBe(row.categoryCode === 'volunteer_service' ? 3600 : 0);
      }
      const buckets = await f.db.participantSettlementTimeBucket.findMany({
        where: { timeRevisionId: timeRevision.id },
        orderBy: { id: 'asc' },
      });
      const correction = f.app.get(CorrectionApplicationService);
      const observed = r5CiOwnerClient({ log: [{ emit: 'event', level: 'query' }] });
      await observed.$connect();
      jest.spyOn(f.db, '$transaction').mockImplementation(observed.$transaction.bind(observed));
      let depth = 0;
      let classifiedQueries = 0;
      let totalQueries = 0;
      observed.$on('query', () => {
        totalQueries++;
        if (depth > 0) classifiedQueries++;
      });
      const measure = async <T>(work: () => Promise<T>) => {
        depth++;
        try {
          return await work();
        } finally {
          depth--;
        }
      };
      const classified = f.app.get(ParticipationTimeCorrectionService);
      const access = f.app.get(ParticipationTimeLedgerAccessService);
      const source = classified.source.bind(classified);
      const prepare = classified.prepare.bind(classified);
      const complete = classified.assertComplete.bind(classified);
      const receipt = classified.createCommitReceipt.bind(classified);
      const isCorrection = classified.isCorrectionBatch.bind(classified);
      const authorize = access.authorizeCorrection.bind(access);
      jest
        .spyOn(classified, 'source')
        .mockImplementation((...args) => measure(() => source(...args)));
      jest
        .spyOn(classified, 'prepare')
        .mockImplementation((...args) => measure(() => prepare(...args)));
      jest
        .spyOn(classified, 'assertComplete')
        .mockImplementation((...args) => measure(() => complete(...args)));
      jest
        .spyOn(classified, 'createCommitReceipt')
        .mockImplementation((...args) => measure(() => receipt(...args)));
      jest
        .spyOn(classified, 'isCorrectionBatch')
        .mockImplementation((...args) => measure(() => isCorrection(...args)));
      jest
        .spyOn(access, 'authorizeCorrection')
        .mockImplementation((...args) => measure(() => authorize(...args)));
      try {
        let baseVersionId = timeRevision.settlementVersionId;
        let baseHash = root.contentHash;
        let predecessorId: string | null = null;
        let previousSeconds = 0;
        let priorCredits = new Map<string, string>();
        let committedCount = 0;
        for (const seconds of [1800, 900, 1200]) {
          const submitInput = {
            activityId: p.activityId,
            participationIdentityId: null,
            requestTypeCode: 'time',
            requestedChangeJson: {
              schemaVersion: 2,
              results: [],
              segments: [],
              timeCorrection: {
                baseSettlementVersionId: baseVersionId,
                baseTimeLedgerHash: baseHash,
                reason: '永久保留更正依据',
                items: roots.map((entry) => ({
                  rootEntryId: entry.id,
                  recognizedSeconds: entry.categoryCode === 'volunteer_service' ? seconds : 0,
                })),
              },
            },
            reason: '分类认定复核',
            operationKey: f.key('correction_submit'),
            requestHash: 'caller-hash-is-not-trusted',
          };
          const submitted = await correction.submit(submitInput, actor, meta);
          expect((await correction.submit(submitInput, actor, meta)).replayed).toBe(true);
          await correction.review(
            { correctionRequestId: submitted.correctionRequestId, actionCode: 'approve' },
            finalActor,
            meta,
          );
          const input = {
            correctionRequestId: submitted.correctionRequestId,
            operationKey: f.key('correction_apply'),
            requestHash: 'apply',
          };
          if (population === 1 && committedCount === 0) {
            for (const mode of ['missing-manifest', 'missing-entry', 'wrong-amount'] as const) {
              jest.spyOn(classified, 'prepare').mockImplementationOnce(async (tx, contents) => {
                if (mode === 'missing-manifest') return contents.manifest as never;
                const entries = contents.entries.map((entry) => ({ ...entry }));
                if (mode === 'missing-entry') entries.pop();
                else {
                  const reversal = entries.find((entry) => entry.entryTypeCode === 'reversal')!;
                  reversal.secondsDelta -= 1;
                }
                return prepare(tx, { ...contents, entries });
              });
              await expect(correction.prepare(input, finalActor, meta)).rejects.toThrow();
              expect(await f.db.participationTimeCorrectionManifest.count()).toBe(0);
              expect(await f.db.participationTimeCorrectionEntry.count()).toBe(0);
              expect(await f.db.participationTimeCorrectionCommitReceipt.count()).toBe(0);
              expect(
                await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
                  where: { id: input.correctionRequestId },
                }),
              ).toMatchObject({ statusCode: 'approved' });
            }
          }
          classifiedQueries = 0;
          const prepared = await correction.prepare(input, finalActor, meta);
          expect(classifiedQueries).toBeLessThanOrEqual(24);
          const reportUrl =
            p.url + '/versions/' + prepared.newSettlementVersionId + '/correction-ledger';
          await request(httpServer(f.app))
            .get(reportUrl)
            .set('Authorization', f.creator.auth)
            .expect(404);
          await expect(
            f.app.get(LedgerReadyBatchCommitter).commitReadyBatch(prepared.newPostingBatchId),
          ).rejects.toMatchObject({ biz: { code: 20229 } });
          await expect(
            f.app
              .get(LedgerPostingService)
              .commitBatch(
                { postingBatchId: prepared.newPostingBatchId, operationKey: f.key('bypass') },
                finalActor,
                meta,
              ),
          ).rejects.toMatchObject({ biz: { code: 20228 } });
          expect(await f.db.participationTimeCorrectionCommitReceipt.count()).toBe(committedCount);
          // A direct receipt insert may not survive without the outer transaction closure.
          await expect(
            f.db.$transaction((tx) =>
              f.app
                .get(ParticipationTimeCorrectionService)
                .createCommitReceipt(tx, prepared.newPostingBatchId),
            ),
          ).rejects.toThrow('time correction transaction is incomplete');
          const audit = f.app.get(CorrectionAuditRecorder);
          const failLast = jest
            .spyOn(audit, 'logCommit')
            .mockRejectedValueOnce(new Error('D7 final audit rollback probe'));
          await expect(correction.commit(input, finalActor, meta)).rejects.toThrow(
            'D7 final audit rollback probe',
          );
          failLast.mockRestore();
          expect(await f.db.participationTimeCorrectionCommitReceipt.count()).toBe(committedCount);
          expect(
            await f.db.ledgerPostingBatch.findUniqueOrThrow({
              where: { id: prepared.newPostingBatchId },
            }),
          ).toMatchObject({ statusCode: 'ready' });
          expect(
            await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
              where: { id: input.correctionRequestId },
            }),
          ).toMatchObject({ statusCode: 'applying' });
          classifiedQueries = 0;
          const committed = await correction.commit(input, finalActor, meta);
          expect(classifiedQueries).toBeLessThanOrEqual(24);
          expect(committed.applicationStatus).toBe('committed');
          expect((await correction.commit(input, finalActor, meta)).replayed).toBe(true);
          await f.db.member.update({
            where: { id: f.reviewer.memberId },
            data: { status: 'INACTIVE' },
          });
          await expect(correction.commit(input, finalActor, meta)).rejects.toMatchObject({
            biz: { code: 40300 },
          });
          await f.db.member.update({
            where: { id: f.reviewer.memberId },
            data: { status: 'ACTIVE' },
          });
          const manifest = await f.db.participationTimeCorrectionManifest.findUniqueOrThrow({
            where: { postingBatchId: prepared.newPostingBatchId },
          });
          expect(manifest).toMatchObject({
            rootManifestId: root.id,
            activityId: p.activityId,
            baseSettlementVersionId: baseVersionId,
            settlementVersionId: prepared.newSettlementVersionId,
            correctionRequestId: submitted.correctionRequestId,
          });
          expect(manifest.predecessorManifestId).toBe(predecessorId);
          expect(manifest.expectedEntryCount).toBe(population * 8);
          priorCredits = await assertCorrectionPairs(
            f.db,
            manifest.id,
            roots,
            seconds,
            previousSeconds,
            priorCredits,
          );
          expect(manifest.replacementSecondsTotal).toBe(BigInt(seconds * population));
          expect(manifest.reversalSecondsTotal).toBe(
            predecessorId ? BigInt(-previousSeconds * population) : -root.recognizedSecondsTotal,
          );
          totalQueries = 0;
          const report = await request(httpServer(f.app))
            .get(reportUrl)
            .query({ pageSize: 2 })
            .set('Authorization', f.creator.auth)
            .expect(200);
          expect(totalQueries).toBeLessThanOrEqual(40);
          expect(report.body.data.resultPage).toMatchObject({
            page: 1,
            pageSize: 2,
            total: population * 8,
          });
          expect(report.body.data.resultPage.items).toHaveLength(2);
          expect(JSON.stringify(report.body.data)).not.toContain('永久保留更正依据');
          await f.db.$transaction((tx) =>
            f.app
              .get(ParticipationTimeCorrectionService)
              .assertComplete(tx, prepared.newPostingBatchId, true),
          );
          baseVersionId = prepared.newSettlementVersionId;
          baseHash = manifest.contentHash;
          predecessorId = manifest.id;
          previousSeconds = seconds;
          committedCount++;
          const noChangeInput = {
            ...submitInput,
            operationKey: f.key('no_change'),
            requestedChangeJson: {
              ...submitInput.requestedChangeJson,
              timeCorrection: {
                ...submitInput.requestedChangeJson.timeCorrection,
                baseSettlementVersionId: baseVersionId,
                baseTimeLedgerHash: baseHash,
                reason: '仅原因改变不产生新账',
              },
            },
          };
          await expect(correction.submit(noChangeInput, actor, meta)).rejects.toMatchObject({
            biz: { code: 20102 },
          });
        }
        expect(await f.db.participationTimeCorrectionCommitReceipt.count()).toBe(3);
        if (population === 1) {
          for (const [table, constraint] of [
            ['ParticipationTimeCorrectionManifest', 'ptcm_immutable'],
            ['ParticipationTimeCorrectionEntry', 'ptce_immutable'],
            ['ParticipationTimeCorrectionCommitReceipt', 'ptcr_immutable'],
          ] as const) {
            // PostgreSQL itself reports the exact guard name; Prisma can omit it.
            await f.db.$executeRawUnsafe(`DO $$
              DECLARE observed_constraint text;
              BEGIN
                BEGIN
                  UPDATE "${table}" SET "contentHash" = "contentHash";
                  RAISE EXCEPTION 'expected immutable guard';
                EXCEPTION WHEN check_violation THEN
                  GET STACKED DIAGNOSTICS observed_constraint = CONSTRAINT_NAME;
                  IF observed_constraint <> '${constraint}' THEN
                    RAISE EXCEPTION 'unexpected immutable guard';
                  END IF;
                END;
              END $$`);
          }
        }
        expect(
          await f.db.participationTimeLedgerEntry.findMany({
            where: { manifestId: root.id },
            orderBy: { id: 'asc' },
          }),
        ).toEqual(roots);
        expect(
          await f.db.participantSettlementTimeBucket.findMany({
            where: { timeRevisionId: timeRevision.id },
            orderBy: { id: 'asc' },
          }),
        ).toEqual(buckets);
      } finally {
        jest.restoreAllMocks();
        await observed.$disconnect();
        console.info('D7 pairs total ms', population, Math.round(performance.now() - pairStarted));
      }
    },
    largeCaseMs,
  );
});

// 同一受控套件、同一认证应用。由驱动先校验两份来源并绑定目录，准备和入账只走真实手机接口。
describe('D7 完结后更正的两审与差额入账', () => {
  let f: ReviewFixture;
  const previousGate = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
  beforeEach(async () => {
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    f = await createReviewFixture('authenticated');
  });
  afterEach(async () => {
    try {
      await closeD13Fixture(f);
    } finally {
      if (previousGate === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
      else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = previousGate;
    }
  });

  it('已绑定的隔离实例仍拒绝以夹具连接代替更正调用角色', async () => {
    await expectPreflightRefusal(f, 'wrong-role');
  });

  it('共享 caller、非可信登录和可信登录自身都不能取得底表写权或切到执行身份', async () => {
    const app = humanCorrectionTestApp(f);
    const ordinary = app.get(PrismaService);
    const trusted = humanCorrectionTestClient(f);
    expect(ordinary).not.toBe(trusted);
    expect(ordinary).not.toBe(f.db);
    const check = async (
      client: Pick<PrismaService, '$transaction'>,
      isTrusted: boolean,
      reset: boolean,
      sql: Prisma.Sql,
    ) => {
      await expect(
        client.$transaction(async (tx) => {
          if (reset) await tx.$executeRaw`SET LOCAL ROLE NONE`;
          const profile = await tx.$queryRaw`
            SELECT session_user='r5_human_queue_login_20261030_q1' AS trusted,
              session_user='r5_untrusted_caller_login_20261030_q1' AS untrusted,
              current_user='r5_boundary_caller_h7c6' AS shared,
              current_user=session_user AS own,
              NOT (SELECT prosecdef FROM pg_proc WHERE oid='public.r5_review_completed(text,text,text,text,jsonb)'::regprocedure) AS invoker,
              has_table_privilege(current_user,'public.r5_review_lookup','SELECT') AS lookup,
              has_table_privilege(current_user,'public.r5_review_append','INSERT') AS append,
              has_function_privilege(current_user,
                'public.r5_review_completed(text,text,text,text,jsonb)','EXECUTE') AS callable,
              has_any_column_privilege(current_user,'public."AttendanceCorrectionStep"',
                'SELECT,INSERT,UPDATE,REFERENCES') OR
              has_table_privilege(current_user,'public."AttendanceCorrectionStep"',
                'DELETE,TRUNCATE,TRIGGER') AS direct`;
          expect(profile).toStrictEqual([
            {
              trusted: isTrusted,
              untrusted: !isTrusted,
              shared: !reset,
              own: reset,
              callable: isTrusted && reset,
              invoker: true,
              lookup: isTrusted && reset,
              append: isTrusted && reset,
              direct: false,
            },
          ]);
          await tx.$executeRaw(sql);
          throw new Error('未能拒绝不允许的更正操作');
        }),
      ).rejects.toMatchObject({ code: 'P2010', meta: { code: '42501' } });
    };
    for (const reset of [false, true]) {
      for (const [client, isTrusted] of [
        [ordinary, false],
        [trusted, true],
      ] as const) {
        if (!isTrusted || !reset) {
          await check(
            client,
            isTrusted,
            reset,
            Prisma.sql`SELECT value FROM public.r5_review_lookup`,
          );
          await check(
            client,
            isTrusted,
            reset,
            Prisma.sql`INSERT INTO public.r5_review_append ("requestVersion") SELECT 0 WHERE false`,
          );
          for (const op of ['steps', 'append'])
            await check(
              client,
              isTrusted,
              reset,
              Prisma.sql`SELECT public.r5_review_completed(${op},'synthetic',NULL,NULL,NULL)`,
            );
        }
        for (const sql of [
          Prisma.sql`SELECT "requestVersion" FROM public.r5_review_append LIMIT 0`,
          Prisma.sql`UPDATE public.r5_review_append SET note='拒绝改写' WHERE false`,
          Prisma.sql`DELETE FROM public.r5_review_append WHERE false`,
          Prisma.sql`SELECT "requestVersion" FROM public."AttendanceCorrectionStep" LIMIT 0`,
          Prisma.sql`INSERT INTO public."AttendanceCorrectionStep" ("requestVersion") SELECT 0 WHERE false`,
          Prisma.sql`SELECT "memberId" FROM public.member_organization_memberships LIMIT 0`,
          Prisma.sql`SELECT id FROM public."Member" WHERE false FOR UPDATE`,
          Prisma.sql`SELECT id FROM public."User" WHERE false FOR UPDATE`,
          Prisma.sql`SELECT id FROM public."Organization" WHERE false FOR SHARE`,
          Prisma.sql`SET LOCAL ROLE r5_review_executor_20270101`,
        ])
          await check(client, isTrusted, reset, sql);
      }
    }

    // 合法连接仍须走原事务预检，错误摘要应由受限追加本身拒绝。
    const authority = humanCorrectionTestService(f, HumanCorrectionItemAuthority);
    await expect(
      trusted.$transaction((tx) =>
        authority.appendStepInTx(tx, {
          activityId: 'synthetic',
          settlementRunId: 'synthetic',
          baseSettlementVersionId: 'synthetic',
          baseClosureRevision: 1,
          correctionRequestId: 'synthetic',
          requestVersion: 0,
          stageCode: 'submit',
          actionCode: 'submit',
          runStatus: 'correction_open',
          actorUserId: 'synthetic',
          actorMemberId: 'synthetic',
          operationHash: 'invalid',
        }),
      ),
    ).rejects.toMatchObject({ code: 'P2010', meta: { code: '23514' } });
  });

  it.each([
    { label: '19 点开场原 21 点到场已迟到，改为 19 点', expected: originallyLate, late: true },
    { label: '21 点开场原 21 点到场，改为 23 点会迟到', expected: newlyLate, late: false },
  ])('$label，拒绝申请并保留原账与关账', async ({ expected, late }) => {
    const { activityId, submit, prior, segment, before, memberId } = await correctionSubmission(
      f,
      expected,
    );
    expect(segment).toMatchObject({ lateFlag: late, earlyLeaveFlag: false });
    expect(prior).toMatchObject({ lateFlag: late, earlyLeaveFlag: false });
    const where = { activityId };
    const state = async () => ({
      requests: await f.db.attendanceCorrectionRequest.count({ where }),
      steps: await f.db.attendanceCorrectionStep.count({ where }),
      run: await f.db.attendanceSettlementRun.findUniqueOrThrow({ where }),
      closures: await f.db.activitySettlementClosureRevision.findMany({ where }),
      days: await f.db.memberContributionDayState.findMany({
        where: { memberId: { in: [memberId, f.creator.memberId] } },
        orderBy: { id: 'asc' },
      }),
    });
    const closed = await state();
    expect(closed).toMatchObject({
      requests: 0,
      steps: 0,
      run: { statusCode: 'closed' },
      closures: [{ revision: 1, statusCode: 'active' }],
    });
    expectBizError(await submit(), BizCode.CORRECTION_CHANGE_SET_INVALID);
    expect(await state()).toEqual(closed);
    expect(await official(f, activityId)).toEqual(before);
  });

  it('乙一审、丙终审处理成功只净补 2 小时，丢失回执后按原键再办', async () => {
    const a = await applyForCorrection(f);
    const version = await firstReview(f, a);
    const final = await a.review(f.finalReviewer.auth, version).expect(200);
    expect(final.body.data).toMatchObject({
      requestId: a.requestId,
      outcome: 'reviewed',
      statusCode: 'approved',
      reviewedByUserId: f.finalReviewer.id,
      replayed: false,
    });
    await a.unchanged();
    const reviews = await a.audits('correction-review');
    expect(reviews.map((r) => r.actorUserId).sort()).toEqual(
      [f.reviewer.id, f.finalReviewer.id].sort(),
    );
    expect(
      await f.db.attendanceCorrectionStep.findMany({
        where: { correctionRequestId: a.requestId },
        orderBy: { requestVersion: 'asc' },
      }),
    ).toMatchObject([
      { stageCode: 'submit', actorMemberId: f.creator.memberId },
      { stageCode: 'first', actorMemberId: f.reviewer.memberId, note: '复核到离记录' },
      { stageCode: 'final', actorMemberId: f.finalReviewer.memberId, previousVersion: version },
    ]);
    const retryFinal = await a.review(f.finalReviewer.auth, version).expect(200);
    expect(retryFinal.body.data).toMatchObject({ statusCode: 'approved', replayed: true });
    expect(await a.audits('correction-review')).toHaveLength(2);
    await a.unchanged();
    const expectedBaseSettlementVersionId = a.baseSettlementVersionId;
    const observation = observePrepare(f, a);
    const response = await a
      .post('prepare', f.finalReviewer.auth, {
        expectedBaseSettlementVersionId,
        operationKey: f.key('prepare'),
      })
      .expect(observation.capture)
      .expect(200)
      .catch(observation.rethrow);
    const prepared = response.body.data as AppActivityTimeCorrectionPrepareResultDto;
    expect(prepared).toMatchObject({ requestId: a.requestId, replayed: false });
    expect(await official(f, a.activityId)).toEqual(a.before);
    const body = {
      expectedBaseSettlementVersionId,
      correctionApplicationId: prepared.applicationId,
      postingBatchId: prepared.postingBatchId,
      operationKey: f.key('commit'),
    };
    const commit = () => a.post('commit', f.finalReviewer.auth, body).expect(200);
    await commit(); // 丢弃首次响应体。重试只用准备回执和原先的请求，不派新键。
    const once = await official(f, a.activityId);
    expect(once.receipts).toHaveLength(1);
    const replay = await commit();
    expect(replay.body.data).toMatchObject({
      requestId: a.requestId,
      applicationId: prepared.applicationId,
      postingBatchId: prepared.postingBatchId,
      settlementVersionId: prepared.settlementVersionId,
      applicationStatus: 'committed',
      correctionStatus: 'applied',
      replayed: true,
    });
    expect(await official(f, a.activityId)).toEqual(once);
    expect(await a.audits('correction-commit')).toEqual([
      { actorUserId: f.finalReviewer.id, createdAt: expect.any(Date) },
    ]);
    await verifyPosting(f, a, prepared);

    // 过账只撤销旧关账。沿用同一有队员身份的负责人，经关账本身的权限和版本检查。
    const revisions = () =>
      f.db.activitySettlementClosureRevision.findMany({
        where: { activityId: a.activityId },
        orderBy: { revision: 'asc' },
        select: {
          revision: true,
          statusCode: true,
          supersededByCorrectionId: true,
          settlementVersionId: true,
          postingBatchId: true,
        },
      });
    const old = {
      revision: 1,
      statusCode: 'superseded',
      supersededByCorrectionId: a.requestId,
      settlementVersionId: a.baseSettlementVersionId,
    };
    expect(await revisions()).toMatchObject([old]);
    const reclose = (expectedSettlementVersionId: string, operationKey: string) =>
      request(httpServer(f.app))
        .post(a.base + '/settlement/close')
        .set('Authorization', f.creator.auth)
        .send({
          expectedSettlementVersionId,
          expectedPostingBatchId: prepared.postingBatchId,
          operationKey,
        });
    expectBizError(
      await reclose(a.baseSettlementVersionId, f.key('stale')),
      BizCode.ACTIVITY_CLOSURE_EXPECTED_SETTLEMENT_VERSION_MISMATCH,
    );
    expect(await revisions()).toMatchObject([old]);
    const key = f.key('reclose');
    for (const replayed of [false, true]) {
      const response = await reclose(prepared.settlementVersionId, key).expect(200);
      expect(response.body.data.gaps).toEqual([]);
      expect(response.body.data).toMatchObject({
        outcome: 'closed',
        revision: 2,
        settlementVersionId: prepared.settlementVersionId,
        postingBatchId: prepared.postingBatchId,
        replayed,
      });
    }
    expect(await revisions()).toMatchObject([
      old,
      {
        revision: 2,
        statusCode: 'active',
        supersededByCorrectionId: null,
        settlementVersionId: prepared.settlementVersionId,
        postingBatchId: prepared.postingBatchId,
      },
    ]);
  });

  it('部门外负责人可发起，同一丙越级被拒、一审后获准，原键重放只补两小时', async () => {
    const a = await applyForCorrection(f);
    expect(
      await f.db.memberOrganizationMembership.findMany({
        where: {
          memberId: f.creator.memberId,
          membershipType: 'PRIMARY',
          status: 'ACTIVE',
          deletedAt: null,
        },
        select: { organizationId: true },
      }),
    ).toEqual([{ organizationId: f.organizationId }]);
    await checkGrant(f, a, f.reviewer, firstPermission);
    await checkGrant(f, a, f.finalReviewer, finalPermission);
    const initial = await a.record();
    expectBizError(await a.review(f.finalReviewer.auth, a.requestVersion), BizCode.RBAC_FORBIDDEN);
    expect(await a.record()).toEqual(initial);
    expect(await a.audits('correction-review')).toHaveLength(0);
    await a.unchanged();
    const version = await firstReview(f, a);
    await finalApproval(f, a, version);
    const { prepared, commit } = await prepareCommit(f, a);
    await commit().expect(200);
    const once = await official(f, a.activityId);
    expect((await commit().expect(200)).body.data).toMatchObject({
      postingBatchId: prepared.postingBatchId,
      correctionStatus: 'applied',
      replayed: true,
    });
    expect(await official(f, a.activityId)).toEqual(once);
    expect(await a.audits('correction-commit')).toHaveLength(1);
    await verifyPosting(f, a, prepared);
  });

  it.each([
    { label: '7→5 到场改为 21 点只扣两小时，保留核定分', expected: decreaseFromSeven },
    { label: '到场改为 23 点只扣两小时，跨过计分门槛仍保留核定分', expected: decrease },
  ])('$label，调离后不再返回成功回执', async ({ expected }) => {
    const a = await applyForCorrection(f, expected);
    await finalApproval(f, a, await firstReview(f, a));
    const { prepared, commit } = await prepareCommit(f, a);
    await commit().expect(200); // 丢弃首次回执，以准备时的同一批次和操作键重试。
    const once = await official(f, a.activityId);
    expect((await commit().expect(200)).body.data).toMatchObject({
      requestId: a.requestId,
      postingBatchId: prepared.postingBatchId,
      correctionStatus: 'applied',
      replayed: true,
    });
    expect(await official(f, a.activityId)).toEqual(once);
    await verifyPosting(f, a, prepared);
    const applied = await a.record();
    await f.db.$transaction((tx) =>
      transferPrimary(tx, f.finalReviewer.memberId, reviewDepartmentId, f.organizationId),
    );
    await checkGrant(f, a, f.finalReviewer, finalPermission, f.organizationId);
    expectBizError(await commit(), BizCode.RBAC_FORBIDDEN);
    expect(await a.record()).toEqual(applied);
    expect(await official(f, a.activityId)).toEqual(once);
    expect(await a.audits('correction-commit')).toHaveLength(1);
  });

  // 认证驱动每个客户端只有一条连接。用持锁事务核实本次 P 连接的等待，
  // 不在同一客户端另借连接，也不把请求发出等同于已经阻塞。
  async function leaveDuringCommitWait(
    activityId: string,
    commit: () => PromiseLike<request.Response>,
  ): Promise<request.Response> {
    const caller = humanCorrectionTestClient(f);
    const [{ pid }] = await caller.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    let pending: Promise<request.Response> | undefined;
    try {
      await f.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${activityId} FOR UPDATE`;
        pending = Promise.resolve(commit());
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const [row] = await tx.$queryRaw<{ blocked: boolean }[]>`
            SELECT pg_backend_pid() = ANY(pg_blocking_pids(${pid}::int)) AS blocked
          `;
          if (row.blocked) {
            const waiting = await tx.$queryRaw<{ pid: number }[]>`
              SELECT pid FROM pg_stat_activity
              WHERE datname = current_database() AND pid = ${pid}::int AND wait_event_type = 'Lock'
                AND query LIKE '%FROM "Activity"%FOR %'
            `;
            expect(waiting).toEqual([{ pid }]);
            await transferPrimary(
              tx,
              f.finalReviewer.memberId,
              reviewDepartmentId,
              f.organizationId,
            );
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('未观察到更正提交等待活动锁');
      });
    } finally {
      await pending;
    }
    if (!pending) throw new Error('未发起更正提交');
    return pending;
  }

  it('准备后等提交锁时调离，保留原准备单，禁止入账、重试或生成通知', async () => {
    const a = await applyForCorrection(f);
    await finalApproval(f, a, await firstReview(f, a));
    const { prepared, commit } = await prepareCommit(f, a);
    const applying = await a.record();
    const application = () =>
      f.db.correctionApplication.findUniqueOrThrow({ where: { id: prepared.applicationId } });
    const prior = await application();
    expect(prior).toMatchObject({
      statusCode: 'preparing',
      newPostingBatchId: prepared.postingBatchId,
    });
    const denied = await leaveDuringCommitWait(a.activityId, commit);
    await checkGrant(f, a, f.finalReviewer, finalPermission, f.organizationId);
    expectBizError(denied, BizCode.RBAC_FORBIDDEN);
    expectBizError(await commit(), BizCode.RBAC_FORBIDDEN);
    expect(await a.record()).toEqual(applying);
    expect(await application()).toEqual(prior);
    expect(await a.audits('correction-prepare')).toHaveLength(1);
    expect(await a.audits('correction-commit')).toHaveLength(0);
    expect(await official(f, a.activityId)).toEqual(a.before);
  });

  it('最后一笔审计写入后失败，全笔回滚并以原键重试和重放', async () => {
    const a = await applyForCorrection(f);
    await finalApproval(f, a, await firstReview(f, a));
    const { prepared, commit } = await prepareCommit(f, a);
    const state = async () => ({
      request: await a.record(),
      application: await f.db.correctionApplication.findUniqueOrThrow({
        where: { id: prepared.applicationId },
      }),
      batch: await f.db.ledgerPostingBatch.findUniqueOrThrow({
        where: { id: prepared.postingBatchId },
      }),
      steps: await f.db.attendanceCorrectionStep.findMany({
        where: { correctionRequestId: a.requestId },
        orderBy: { requestVersion: 'asc' },
      }),
      audits: await a.audits('correction-commit'),
      ledger: await official(f, a.activityId),
    });
    const before = await state();
    expect(before.audits).toHaveLength(0);
    const recorder = humanCorrectionTestService(f, CorrectionAuditRecorder);
    const logCommit = recorder.logCommit.bind(recorder);
    let staged: { audits: number; receipts: number; notices: number } | undefined;
    const fault = jest.spyOn(recorder, 'logCommit').mockImplementationOnce(async (args) => {
      await logCommit(args);
      staged = {
        audits: await args.tx.auditLog.count({
          where: {
            resourceType: 'activity',
            resourceId: a.activityId,
            success: true,
            AND: [
              { context: { path: ['extra', 'operation'], equals: 'correction-commit' } },
              { context: { path: ['extra', 'correctionRequestId'], equals: a.requestId } },
            ],
          },
        }),
        receipts: await args.tx.participationTimeCorrectionCommitReceipt.count({
          where: { postingBatchId: prepared.postingBatchId },
        }),
        notices: await args.tx.notificationOutboxIntent.count({
          where: {
            eventKey: {
              in: [
                `settlement-ledger-commit:${prepared.postingBatchId}`,
                `correction-applied:${a.requestId}:${a.memberId}`,
              ],
            },
          },
        }),
      };
      throw new Error('合成用例在提交事务末尾中断');
    });
    try {
      const failed = await commit();
      expect(fault).toHaveBeenCalledTimes(1);
      expect(staged).toEqual({ audits: 1, receipts: 1, notices: 2 });
      expect({ status: failed.status, code: failed.body.code }).toEqual({
        status: BizCode.INTERNAL_ERROR.httpStatus,
        code: BizCode.INTERNAL_ERROR.code,
      });
    } finally {
      fault.mockRestore();
    }
    expect(await state()).toEqual(before);
    const retry = await commit().expect(200);
    expect(retry.body.data).toMatchObject({ correctionStatus: 'applied', replayed: false });
    const once = await state();
    expect(once.audits).toHaveLength(1);
    expect((await commit().expect(200)).body.data).toMatchObject({
      postingBatchId: prepared.postingBatchId,
      correctionStatus: 'applied',
      replayed: true,
    });
    expect(await state()).toEqual(once);
    await verifyPosting(f, a, prepared);
  });
});

scratchLifecycle.finish();
