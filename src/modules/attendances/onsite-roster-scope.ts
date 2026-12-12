import type { Prisma } from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { AuthzService } from '../authz/authz.service';
import { OFFICIAL_ATTENDANCE_SEGMENT_WHERE } from './official-attendance-segment';

export async function hasAttendanceResponsibility(
  tx: Prisma.TransactionClient,
  activityId: string,
  user: CurrentUserPayload,
): Promise<boolean> {
  if (!user.memberId) return false;
  return !!(await tx.activityResponsibilityAssignment.findFirst({
    where: { activityId, memberId: user.memberId, status: 'active', canManageAttendance: true },
    select: { id: true },
  }));
}

// 看得到任务本身，不等于现在还能看现场名单。
export async function canReadOnsiteEvidence(
  tx: Prisma.TransactionClient,
  authz: AuthzService,
  activityId: string,
  user: CurrentUserPayload,
): Promise<boolean> {
  return (
    (await hasAttendanceResponsibility(tx, activityId, user)) &&
    authz.can(user, 'attendance.read.sheet', { type: 'activity', id: activityId }, tx)
  );
}

export const onsiteRosterEligibility = {
  OR: [
    { populationIncluded: true, currentStatusCode: 'pass' },
    // A withdrawn participant with an open segment can still sign out.
    {
      serviceSegmentRevisions: {
        some: { ...OFFICIAL_ATTENDANCE_SEGMENT_WHERE, checkOutAt: null },
      },
    },
  ],
} satisfies Prisma.ActivityParticipationIdentityWhereInput;
