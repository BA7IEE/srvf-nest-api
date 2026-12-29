import type { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';

type DraftIdentity = {
  statusCode: string;
  archivedFromStatusCode?: string | null;
  initiatorMemberId: string | null;
};

// 取消草稿不会生成发布记录。归档撤销后仍保留来源字段，必须同时看当前状态。
export function draftVisibility(memberId: string | null | undefined): Prisma.ActivityWhereInput {
  return {
    OR: [
      { statusCode: { notIn: ['draft', 'archived', 'cancelled'] } },
      { statusCode: 'archived', archivedFromStatusCode: { not: 'draft' } },
      { statusCode: 'cancelled', publishedAt: { not: null } },
      ...(memberId ? [{ initiatorMemberId: memberId }] : []),
    ],
  };
}

export function isPrivateDraft(row: DraftIdentity & { publishedAt?: Date | null }) {
  return (
    row.statusCode === 'draft' ||
    (row.statusCode === 'archived' &&
      (!row.archivedFromStatusCode || row.archivedFromStatusCode === 'draft')) ||
    (row.statusCode === 'cancelled' && !row.publishedAt)
  );
}

export function assertDraftVisible(row: DraftIdentity, memberId: string | null | undefined) {
  if (isPrivateDraft(row) && (!memberId || memberId !== row.initiatorMemberId)) {
    throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
  }
}
