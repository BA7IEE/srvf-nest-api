import { manualAttendanceKind } from '../../common/activity-workflow/attendance-cutoff';
import { Prisma } from '@prisma/client';
import { ATTENDANCE_MESSAGES, BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { assertManualHoursWithinEvidence } from './settlement-manual-hours-policy';
import { verifyPolicyHours, type PolicyHours } from './settlement-policy-hours';
import { rebuildServiceSegments } from './settlement-segment-projector';

/** Caller holds Activity → run locks. No independent transaction or writes. */
export async function validateManualHoursEvidence(
  tx: Prisma.TransactionClient,
  activityId: string,
  items: readonly {
    participationIdentityId: string;
    resultCode?: string;
    recognizedServiceHours: Prisma.Decimal | number;
    recognizedContributionPoints?: Prisma.Decimal | number;
  }[],
  options?: {
    requireServiceDay: boolean;
    legacyDraftResult?: string;
    legacySubmission?: boolean;
    policy?: PolicyHours;
    policySubmit?: boolean;
  },
) {
  const verified = new Map<
    string,
    ReturnType<typeof rebuildServiceSegments> & {
      effectiveHours: Prisma.Decimal;
      training: boolean;
      memberId: string;
      roleCode: string;
      manual: boolean;
    }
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
      memberId: true,
      sessionId: true,
      position: options?.legacySubmission ? { select: { attendanceRoleCode: true } } : false,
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
          memberId: true,
          sessionId: true,
          positionId: true,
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
    const actual = assertManualHoursWithinEvidence(
      hours,
      projection,
      confirmed,
      options?.legacySubmission ? item.resultCode : options?.legacyDraftResult,
    );
    const training =
      options?.policy?.(identity, identity.punchEvents, projection.segments) ?? false;
    if (
      options?.policy &&
      item.resultCode !== 'present' &&
      projection.segments.some((s) => s.resultCode === 'valid')
    )
      throw new BizException(ATTENDANCE_MESSAGES.correctPunch);
    const effectiveHours = options?.policy
      ? verifyPolicyHours(hours, actual, training, !!options.policySubmit)
      : actual;
    verified.set(item.participationIdentityId, {
      training,
      ...projection,
      effectiveHours,
      memberId: identity.memberId,
      roleCode: identity.position?.attendanceRoleCode ?? 'member',
      manual: projection.segments.some((s) => confirmed.has(s.sourceCheckInEventId)),
    });
  }
  return verified;
}
