import type { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { clonePictureRows } from '../attachments/activity-clone-picture-rows';
import type { PreparedActivityMarkdownImage } from '../attachments/activity-markdown-image-copy.service';
import { extractAttachmentPlaceholderIds } from '../content/content.constants';
import type { ActivityFullRow } from './activities.service';
import { isActivityMarkdown } from './activity-markdown';

const beijingOffset = 8 * 3600000;
const day = 24 * 3600000;

export function cloneClock(start: Date, newDate: string | undefined, now: Date) {
  let delta = 0;
  if (newDate !== undefined) {
    const midnight = Date.parse(newDate + 'T00:00:00Z');
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(newDate) ||
      !Number.isFinite(midnight) ||
      new Date(midnight).toISOString().slice(0, 10) !== newDate
    )
      throw new BizException(BizCode.BAD_REQUEST);
    delta = midnight - Math.floor((start.getTime() + beijingOffset) / day) * day;
    if (start.getTime() + delta <= now.getTime()) throw new BizException(BizCode.BAD_REQUEST);
  }
  return (date: Date) => {
    const shifted = new Date(date.getTime() + delta);
    if (!Number.isFinite(shifted.getTime()) || shifted.getUTCFullYear() > 9999)
      throw new BizException(BizCode.BAD_REQUEST);
    return shifted;
  };
}

type ImageSource = Pick<
  ActivityFullRow,
  | 'id'
  | 'content'
  | 'coverAttachmentId'
  | 'coverImageKey'
  | 'galleryAttachmentIds'
  | 'galleryImageKeys'
>;

export async function clonePictures(tx: Prisma.TransactionClient, row: ImageSource) {
  const body = isActivityMarkdown(row.content) ? row.content.body : undefined;
  const ids = new Set(body ? extractAttachmentPlaceholderIds(body) : []);
  if (row.coverAttachmentId) ids.add(row.coverAttachmentId);
  for (const id of row.galleryAttachmentIds) ids.add(id);
  const imageIds = [...ids].sort();
  const rows = await clonePictureRows(tx, row.id, imageIds);
  const keys = new Map(rows.map(({ id, key }) => [id, key]));
  if (
    keys.size !== imageIds.length ||
    (row.coverAttachmentId ? keys.get(row.coverAttachmentId) : null) !== row.coverImageKey ||
    row.galleryAttachmentIds.length !== row.galleryImageKeys.length ||
    row.galleryAttachmentIds.some((id, i) => keys.get(id) !== row.galleryImageKeys[i])
  )
    throw new BizException(BizCode.ATTACHMENT_NOT_FOUND);
  const snapshot = JSON.stringify([row.coverAttachmentId, row.galleryAttachmentIds, body, rows]);
  return { imageIds, snapshot, body, rows };
}

export function copiedPictures(
  row: ImageSource,
  images: readonly PreparedActivityMarkdownImage[],
  replacements: ReadonlyMap<string, string>,
) {
  const copy = (id: string) => {
    const ref = replacements.get(id);
    const key = images.find((image) => image.sourceImageId === id)?.input.identity.key;
    if (!ref?.startsWith('attachment:') || !key || ref === 'attachment:' + id)
      throw new BizException(BizCode.ACTIVITY_CLONE_SOURCE_CHANGED);
    return { id: ref.slice('attachment:'.length), key };
  };
  const cover = row.coverAttachmentId ? copy(row.coverAttachmentId) : null;
  const gallery = row.galleryAttachmentIds.map(copy);
  return {
    coverAttachmentId: cover?.id ?? null,
    coverImageKey: cover?.key ?? null,
    galleryAttachmentIds: gallery.map(({ id }) => id),
    galleryImageKeys: gallery.map(({ key }) => key),
  };
}
