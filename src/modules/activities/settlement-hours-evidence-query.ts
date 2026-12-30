import { manualAttendanceKind } from '../../common/activity-workflow/attendance-cutoff';
import { Prisma } from '@prisma/client';
import { ATTENDANCE_MESSAGES, BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { assertManualHoursWithinEvidence } from './settlement-manual-hours-policy';
import { rebuildServiceSegments } from './settlement-segment-projector';

/** Caller holds Activity → run locks. No independent transaction or writes. */
export async function validateManualHoursEvidence(
  tx: Prisma.TransactionClient,
  activityId: string,
  items: readonly {
    participationIdentityId: string;
    recognizedServiceHours: Prisma.Decimal | number;
    recognizedContributionPoints?: Prisma.Decimal | number;
  }[],
  options?: { requireServiceDay: boolean; legacyDraftResult?: string },
) {
  const verified = new Map<
    string,
    ReturnType<typeof rebuildServiceSegments> & { effectiveHours: Prisma.Decimal }
  >();
  if (items.length === 0) return verified;
  const identities = await tx.activityParticipationIdentity.findMany({
    where: {
      activityId,
      populationIncluded: true,
      id: { in: items.map((item) => item.participationIdentityId) },
    },
    select: {
      id: true,
      session: {
        select: {
          startAt: true,
          endAt: true,
          lateGraceMinutes: true,
          earlyLeaveThresholdMinutes: true,
        },
      },
      punchEvents: {
        select: {
          id: true,
          eventTypeCode: true,
          sourceCode: true,
          receivedAt: true,
          eventKey: true,
          reason: true,
          occurredAt: true,
          supersedesEventId: true,
        },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      },
    },
  });
  const byId = new Map(identities.map((identity) => [identity.id, identity]));
  for (const item of items) {
    const identity = byId.get(item.participationIdentityId);
    if (!identity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const session = identity.session;
    const projection = rebuildServiceSegments(identity.punchEvents, {
      sessionStartAt: session.startAt,
      sessionEndAt: session.endAt,
      lateGraceMinutes: session.lateGraceMinutes,
      earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
    });
    const hours = new Prisma.Decimal(item.recognizedServiceHours);
    if (
      options?.requireServiceDay &&
      !projection.segments.some(
        (s) => s.resultCode === 'valid' && s.checkOutAt !== null && s.checkOutAt > s.checkInAt,
      ) &&
      (!hours.isZero() || !new Prisma.Decimal(item.recognizedContributionPoints ?? 0).isZero())
    )
      throw new BizException(ATTENDANCE_MESSAGES.noDay);
    const confirmed = new Set(
      identity.punchEvents
        .filter((event) => manualAttendanceKind(event) !== null)
        .map((event) => event.id),
    );
    for (const segment of projection.segments) {
      if (segment.sourceCloseEventId && confirmed.has(segment.sourceCloseEventId)) {
        confirmed.add(segment.sourceCheckInEventId);
      }
    }
    const effectiveHours = assertManualHoursWithinEvidence(
      hours,
      projection,
      confirmed,
      options?.legacyDraftResult,
    );
    verified.set(item.participationIdentityId, { ...projection, effectiveHours });
  }
  return verified;
}
