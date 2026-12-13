import type { Prisma } from '@prisma/client';

/** 调用方持有活动锁。仅在草稿子项发生有效变更时，同事务记录最后编辑时间。 */
export async function markDraftEdited(
  tx: Prisma.TransactionClient,
  activityId: string,
): Promise<void> {
  await tx.activity.update({
    where: { id: activityId },
    data: { updatedAt: new Date() },
    select: { id: true },
  });
}
