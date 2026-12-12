import type { Prisma } from '@prisma/client';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';

// 列表、详情与站内通知入口共用当前队员的可见范围。
export function memberActivityVisibilityWhere(
  memberId: string,
  now: Date,
  formalMember: boolean,
): Prisma.ActivityWhereInput {
  const invitationVisibility: Prisma.ActivityWhereInput = {
    visibilityCode: 'invitation',
    invitations: {
      some: {
        memberId,
        OR: [{ statusCode: 'accepted' }, { statusCode: 'pending', expiresAt: { gt: now } }],
      },
    },
  };
  if (!formalMember) return invitationVisibility;
  return {
    OR: [{ visibilityCode: null }, { visibilityCode: { not: 'invitation' } }, invitationVisibility],
  };
}

export function visibleMemberActivityWhere(
  id: string,
  memberId: string,
  now: Date,
  formalMember: boolean,
): Prisma.ActivityWhereInput {
  return notDeletedWhere({
    id,
    statusCode: 'published',
    ...memberActivityVisibilityWhere(memberId, now, formalMember),
  });
}
