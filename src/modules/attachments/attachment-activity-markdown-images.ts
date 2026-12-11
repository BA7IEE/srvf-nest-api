import type { Prisma } from '@prisma/client';

const ACTIVITY_MARKDOWN_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

export function findActivityMarkdownImageRows(
  client: Pick<Prisma.TransactionClient, 'attachment'>,
  activityId: string,
  ids: readonly string[],
) {
  return client.attachment.findMany({
    where: activityMarkdownImageWhere(activityId, ids),
    select: { id: true, key: true, expireAt: true },
  });
}

export function activityMarkdownImageWhere(
  activityId: string,
  ids: readonly string[],
): Prisma.AttachmentWhereInput {
  return {
    ownerType: 'activity',
    ownerId: activityId,
    id: { in: [...ids] },
    mime: { in: ACTIVITY_MARKDOWN_IMAGE_MIMES },
    OR: [{ expireAt: null }, { expireAt: { gt: new Date() } }],
  };
}
