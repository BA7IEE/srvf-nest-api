import type { Prisma } from '@prisma/client';
import { ATTENDANCE_MESSAGES } from '../exceptions/biz-code.constant';

export const POST_END_CHECKOUT_PREFIX = '【结束后补签退】';
export const MANUAL_REASON_PREFIX = {
  paper: '【纸质表录入】',
  short: '【短时转手工认定】',
} as const;

export function isPostEndPunch(event: {
  sourceCode: string;
  occurredAt: Date;
  receivedAt: Date;
  eventKey: string;
}) {
  return (
    event.sourceCode === 'proxy' &&
    event.occurredAt < event.receivedAt &&
    /^post-end:[a-f0-9]{64}:\d+(?::(?:paper|short):in)?$/.test(event.eventKey)
  );
}

// Both modes retain actual instants. A client-supplied label on an ordinary
// proxy punch alone must never be able to change the settlement path.
export function manualAttendanceKind(event: {
  eventTypeCode: string;
  sourceCode?: string;
  eventKey?: string;
  reason?: string | null;
  occurredAt?: Date;
  receivedAt?: Date;
}) {
  if (
    event.sourceCode !== 'proxy' ||
    !event.occurredAt ||
    !event.receivedAt ||
    event.occurredAt >= event.receivedAt
  )
    return null;
  // A corrected check-in must stay effective. Voiding a replacement revives
  // its predecessor. The explicit transfer is attached to the closing fact.
  if (
    event.eventTypeCode === 'check_out' &&
    /^post-end:[a-f0-9]{64}:0$/.test(event.eventKey ?? '') &&
    event.reason?.startsWith(POST_END_CHECKOUT_PREFIX + MANUAL_REASON_PREFIX.short)
  )
    return 'short';
  if (event.eventTypeCode !== 'check_in') return null;
  const kind = event.eventKey?.match(/^post-end:[a-f0-9]{64}:\d+:(paper|short):in$/)?.[1];
  if (
    (kind === 'paper' || kind === 'short') &&
    event.reason?.startsWith(MANUAL_REASON_PREFIX[kind])
  )
    return kind;
  return null;
}

// Read-side hints only. Commands still lock the form and recheck per-person
// requirements; a registration with required answers cannot be added by hand.
export async function offersOnsiteParticipation(db: Prisma.TransactionClient, activityId: string) {
  const available = await db.activity.findFirst({
    where: {
      id: activityId,
      deletedAt: null,
      statusCode: { in: ['published', 'terminated'] },
      sessions: { some: { deletedAt: null, statusCode: 'scheduled' } },
      registrationFormVersions: { none: { statusCode: 'active', fields: { some: {} } } },
    },
    select: { id: true },
  });
  return !!available;
}

// A post-end walk-in explicitly declares actual attendance, unlike an ordinary
// registrant who may be absent. A seal cannot strand their paper times.
// Return only a count. The roster still requires its own read permission.
export async function countUnrecordedWalkIns(tx: Prisma.TransactionClient, activityId: string) {
  const lateWalkIn = {
    sourceCode: 'onsite',
    statusCode: 'pass',
    preferenceSnapshot: { path: ['onsiteTiming', 'postEnd'], equals: true },
  } satisfies Prisma.ActivityParticipationRevisionWhereInput;
  const candidates = await tx.activityParticipationIdentity.findMany({
    where: {
      activityId,
      populationIncluded: true,
      currentStatusCode: 'pass',
      session: { deletedAt: null, statusCode: 'scheduled' },
      revisions: { some: lateWalkIn },
      serviceSegmentRevisions: {
        none: {
          statusCode: { not: 'superseded' },
          // Open check-ins have a dedicated checkout flow (20041).
          resultCode: { notIn: ['voided', 'replaced'] },
        },
      },
    },
    select: {
      currentRevision: true,
      revisions: { where: lateWalkIn, select: { revision: true } },
    },
  });
  // A later ordinary registration can reuse a cancelled walk-in's identity.
  return candidates.filter((row) =>
    row.revisions.some((revision) => revision.revision === row.currentRevision),
  ).length;
}

/** Command callers must own the Activity lock. Read projections are hints only. */
export async function attendanceFinalityBarrier(tx: Prisma.TransactionClient, activityId: string) {
  const run = await tx.attendanceSettlementRun.findUnique({
    where: { activityId },
    select: {
      statusCode: true,
      currentSubmittedVersion: true,
      postingBatches: {
        where: { statusCode: { in: ['preparing', 'ready', 'committed'] } },
        select: { id: true },
        take: 1,
      },
      versions: {
        where: { statusCode: { in: ['submitted', 'approved', 'returned'] } },
        orderBy: { version: 'desc' },
        take: 1,
        select: {
          version: true,
          statusCode: true,
          returnFromStage: true,
          reviewActions: { where: { actionCode: 'return' }, select: { stageCode: true } },
        },
      },
      currentPostedVersion: true,
      currentClosureRevision: true,
    },
  });
  // The submitted pointer survives return so losing concurrent reviews can be identified.
  // Require the actual return decision, not just a drafting projection.
  const last = run?.versions?.[0];
  const returned =
    run?.statusCode === 'drafting' &&
    last?.statusCode === 'returned' &&
    last.version === run.currentSubmittedVersion &&
    last.reviewActions.some((action) => action.stageCode === last.returnFromStage);
  if (
    run &&
    (!['not_started', 'drafting'].includes(run.statusCode) ||
      ((run.currentSubmittedVersion !== null || last) && !returned) ||
      run.postingBatches?.length ||
      run.currentPostedVersion !== null ||
      run.currentClosureRevision !== null)
  ) {
    return ATTENDANCE_MESSAGES.frozen;
  }
  const closure = await tx.activitySettlementClosureRevision.findFirst({
    where: { activityId, statusCode: 'active' },
    select: { id: true },
  });
  return closure ? ATTENDANCE_MESSAGES.frozen : null;
}

export async function attendanceWriteBarrier(tx: Prisma.TransactionClient, activityId: string) {
  const frozen = await attendanceFinalityBarrier(tx, activityId);
  if (frozen) return frozen;
  const seal = await tx.evidenceSeal.findFirst({
    where: { activityId, statusCode: 'active' },
    select: { id: true },
  });
  return seal ? ATTENDANCE_MESSAGES.sealed : null;
}
