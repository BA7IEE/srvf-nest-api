import type { Prisma } from '@prisma/client';
import { findActivityMarkdownImageRows } from '../attachments/attachment-activity-markdown-images';
import { attachmentReferenceBoundary } from '../attachments/attachment-reference-boundary';
import { extractAttachmentPlaceholderIds } from '../content/content.constants';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';

export const ACTIVITY_MARKDOWN_BODY_MAX = 50000;

export type ActivityMarkdown = {
  format: 'markdown';
  body: string;
};

export const ACTIVITY_MARKDOWN_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  required: ['format', 'body'],
  properties: {
    format: { type: 'string' as const, enum: ['markdown'] },
    body: { type: 'string' as const, maxLength: ACTIVITY_MARKDOWN_BODY_MAX },
  },
};

const HTML_TAG = /<!--|<![a-z]|<\?|<\/?[a-z][a-z0-9-]*(?:[\s/>])/iu;
const INVALID_MARKDOWN_IMAGE =
  /!\[[^\]\r\n]*\](?:\[(?:[^\]\r\n]*)\]|\((?!attachment:[a-z0-9]+\)))/iu;

export function isActivityMarkdown(value: unknown): value is ActivityMarkdown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const fields = value as Record<string, unknown>;
  return (
    Object.keys(fields).length === 2 &&
    Object.hasOwn(fields, 'format') &&
    Object.hasOwn(fields, 'body') &&
    fields.format === 'markdown' &&
    typeof fields.body === 'string' &&
    fields.body.length <= ACTIVITY_MARKDOWN_BODY_MAX &&
    !HTML_TAG.test(fields.body) &&
    !INVALID_MARKDOWN_IMAGE.test(fields.body)
  );
}

export function assertActivityMarkdown(value: unknown): asserts value is ActivityMarkdown {
  if (!isActivityMarkdown(value)) throw new BizException(BizCode.BAD_REQUEST);
}

/** Validate new image references. An unchanged expired placeholder can remain through text edits. */
export async function assertActivityMarkdownReferences(
  tx: Prisma.TransactionClient,
  activityId: string | null,
  next: unknown,
  previous?: unknown,
): Promise<void> {
  assertActivityMarkdown(next);
  const original = isActivityMarkdown(previous)
    ? new Set(extractAttachmentPlaceholderIds(previous.body))
    : new Set<string>();
  const newIds = extractAttachmentPlaceholderIds(next.body).filter((id) => !original.has(id));
  if (!newIds.length) return;
  if (activityId === null) throw new BizException(BizCode.BAD_REQUEST);
  await attachmentReferenceBoundary.lockOwnerReferenceStorageBoundaryTrusted(tx, {
    ownerId: activityId,
    ownerTypes: ['activity'],
    referencedAttachmentIds: newIds,
  });
  const rows = await findActivityMarkdownImageRows(tx, activityId, newIds);
  if (rows.length !== newIds.length) throw new BizException(BizCode.ATTACHMENT_NOT_FOUND);
}

/** Existing legacy JSON bodies remain readable as before and have no Markdown references. */
export async function revalidateActivityMarkdownForPublication(
  tx: Prisma.TransactionClient,
  activityId: string,
  next: unknown,
  previous?: unknown,
): Promise<void> {
  if (isActivityMarkdown(next))
    await assertActivityMarkdownReferences(tx, activityId, next, previous);
}
