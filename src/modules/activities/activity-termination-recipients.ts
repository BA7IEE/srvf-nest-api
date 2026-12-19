import type { Prisma } from '@prisma/client';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { ACTIVE_REGISTRATION_STATUS_CODES } from './activity-access.service';
import { freezeRegistrationRoster } from './activity-recipient-freeze';

/** 提前终止整场活动。操作者已锁定活动，通过防重检查，仍在同一事务内。 */
export async function freezeTerminationRecipients(
  tx: Prisma.TransactionClient,
  activityId: string,
  at: Date,
) {
  // 已接受邀请会同时生成报名，以现报名状态为准，不用历史邀请召回已退出的人。
  const registrations = await tx.activityRegistration.findMany({
    where: notDeletedWhere({
      activityId,
      statusCode: { in: [...ACTIVE_REGISTRATION_STATUS_CODES] },
    }),
    select: { memberId: true },
  });
  const session = notDeletedWhere({ statusCode: { not: 'cancelled' } });
  const invitations = await tx.activityInvitation.findMany({
    where: {
      activityId,
      statusCode: 'pending',
      expiresAt: { gt: at },
      OR: [{ sessionId: null }, { session }],
    },
    select: { memberId: true },
  });
  const staff = await tx.activityResponsibilityAssignment.findMany({
    where: { activityId, status: 'active' },
    select: { memberId: true },
  });
  const positions = await tx.activitySessionPosition.findMany({
    where: notDeletedWhere({ activityId, session, leaderMemberId: { not: null } }),
    select: { leaderMemberId: true },
  });
  return freezeRegistrationRoster(tx, {
    cohortKey: `activity-terminate:${activityId}:${at.toISOString()}`,
    aggregateType: 'activity',
    aggregateIds: [activityId],
    basisRef: [`terminate:${activityId}`],
    memberIds: [
      ...registrations.map((row) => row.memberId),
      ...invitations.map((row) => row.memberId),
      ...staff.map((row) => row.memberId),
      ...positions.flatMap((row) => row.leaderMemberId ?? []),
    ],
    at,
  });
}
