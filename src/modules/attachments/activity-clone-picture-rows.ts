import type { Prisma } from '@prisma/client';
import { activityMarkdownImageWhere } from './attachment-activity-markdown-images';
import { attachmentReferenceBoundary } from './attachment-reference-boundary';

export async function clonePictureRows(
  tx: Prisma.TransactionClient,
  activityId: string,
  imageIds: string[],
) {
  if (imageIds.length) {
    await attachmentReferenceBoundary.lockOwnerReferenceStorageBoundaryTrusted(tx, {
      ownerId: activityId,
      ownerTypes: ['activity'],
      referencedAttachmentIds: imageIds,
    });
  }
  return imageIds.length
    ? await tx.attachment.findMany({
        where: activityMarkdownImageWhere(activityId, imageIds),
        select: { id: true, key: true, accessLevel: true, expireAt: true },
        orderBy: { id: 'asc' },
      })
    : [];
}
