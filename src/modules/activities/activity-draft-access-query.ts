import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { assertDraftVisible, draftVisibility, isPrivateDraft } from './activity-draft-privacy';

// 旧后台关闭责任流程时没有发起人。只认创建事务的成功审计，不读取正文。
// 一旦指定了发起人，创建账号不再是权限依据。任何授权仍须通过原入口的权限检查。
async function legacyCreations(
  tx: Prisma.TransactionClient,
  user: CurrentUserPayload,
  ids?: string[],
) {
  if (user.role === 'USER' || user.memberId || !user.id) return [];
  const rows = await tx.auditLog.findMany({
    where: {
      actorUserId: user.id,
      resourceType: 'activity',
      resourceId: ids ? { in: ids } : { not: null },
      event: 'activity.publish',
      success: true,
      context: { path: ['extra', 'operation'], equals: 'create' },
    },
    select: { resourceId: true },
  });
  return rows.flatMap((r) => (r.resourceId ? [r.resourceId] : []));
}

export async function adminDraftScope(
  tx: Prisma.TransactionClient,
  user: CurrentUserPayload,
  ids?: string[],
) {
  const scope = draftVisibility(user.memberId);
  const created = await legacyCreations(tx, user, ids);
  if (created.length) scope.OR?.push({ initiatorMemberId: null, id: { in: created } });
  return scope;
}

export async function assertAdminDraftVisible(
  tx: Prisma.TransactionClient,
  row: Parameters<typeof assertDraftVisible>[0] & { id: string },
  user: CurrentUserPayload,
) {
  if (!isPrivateDraft(row)) return;
  if (
    row.initiatorMemberId === null &&
    (await legacyCreations(tx, user, [row.id])).includes(row.id)
  )
    return;
  assertDraftVisible(row, user.memberId);
}
