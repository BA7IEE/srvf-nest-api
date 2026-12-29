import type { ActivityPublishReview } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import {
  loadActiveUserIdentityInTx,
  lockUserMemberIdentityInTx,
} from '../users/user-active-identity.query';
import type { PrismaTx } from './activity-publish-review-access';
import { hashCanonical } from './activity-publish-review-idempotency';

type PendingReview = Pick<
  ActivityPublishReview,
  'id' | 'activityId' | 'requestType' | 'requestVersion' | 'submittedAt' | 'submittedByUserId'
>;

// Only the server's locked identity is evidence. Never read a member hint from a proposal or DTO.
export async function lockSubmissionMember(tx: PrismaTx, user: CurrentUserPayload) {
  if (!user.memberId) throw new BizException(BizCode.RBAC_FORBIDDEN);
  await lockUserMemberIdentityInTx(tx, { actorUserId: user.id, actorMemberId: user.memberId });
  const actor = await loadActiveUserIdentityInTx(tx, user.id);
  if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
  if (actor.memberId !== user.memberId || actor.role !== user.role)
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  return actor.memberId;
}

// An internal comparison value on the immutable submission audit, not an authorisation token.
// Scope it to this request. No member id or reusable cross-request identifier in the audit.
export function submissionIdentityDigest(reviewId: string, actorUserId: string, memberId: string) {
  return hashCanonical({ reviewId, actorUserId, memberId });
}

function invalid(): never {
  throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
}
function self(): never {
  throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN);
}

// A pending initial request prevents initiator transfer. For changes the submitter was the owner
// at submission, not necessarily the initiator or today's owner. Never guess across gaps or ties.
async function responsibleMemberAtSubmission(tx: PrismaTx, review: PendingReview) {
  if (review.requestType === 'initial') {
    const activity = await tx.activity.findUniqueOrThrow({
      where: { id: review.activityId },
      select: { initiatorMemberId: true },
    });
    return activity.initiatorMemberId ?? invalid();
  }
  if (review.requestType !== 'change') invalid();
  const owners = await tx.activityResponsibilityAssignment.findMany({
    where: {
      activityId: review.activityId,
      responsibilityType: 'owner',
      startedAt: { lte: review.submittedAt },
      OR: [{ endedAt: null }, { endedAt: { gte: review.submittedAt } }],
    },
    select: { memberId: true },
    take: 2,
  });
  if (owners.length !== 1) invalid();
  return owners[0].memberId;
}

export async function assertIndependentReviewer(
  tx: PrismaTx,
  review: PendingReview,
  user: CurrentUserPayload,
) {
  if (review.submittedByUserId === user.id) self();
  // Activity and review already locked. Stabilise both account links in a fixed order, including
  // accounts without a member and soft-deleted predecessors (a reopen releases the live slot).
  const accounts = await tx.$queryRaw<Array<{ id: string; memberId: string | null }>>`
    SELECT id, "memberId" FROM "User"
    WHERE id IN (${user.id}, ${review.submittedByUserId}) ORDER BY id FOR SHARE
  `;
  const reviewer = accounts.find((row) => row.id === user.id);
  if (!reviewer || reviewer.memberId !== user.memberId)
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  const submitter = accounts.find((row) => row.id === review.submittedByUserId);
  if (!submitter) invalid();
  if (user.memberId && user.memberId === submitter.memberId) self();
  const rows = await tx.auditLog.findMany({
    where: {
      resourceType: 'activity',
      resourceId: review.activityId,
      event: 'activity.publish',
      success: true,
      AND: [
        { context: { path: ['extra', 'operation'], equals: 'publish-review-submit' } },
        { context: { path: ['extra', 'reviewId'], equals: review.id } },
      ],
    },
    select: { actorUserId: true, context: true },
    take: 2,
  });
  if (rows.length !== 1 || rows[0].actorUserId !== review.submittedByUserId) invalid();
  const extra = (rows[0].context as { extra?: Record<string, unknown> } | null)?.extra;
  if (
    !extra ||
    extra.operation !== 'publish-review-submit' ||
    extra.reviewId !== review.id ||
    extra.requestVersion !== review.requestVersion ||
    extra.requestType !== review.requestType ||
    extra.directPublish !== false
  )
    invalid();
  if (!Object.hasOwn(extra, 'submissionIdentityDigest')) {
    const memberId = await responsibleMemberAtSubmission(tx, review);
    if (user.memberId === memberId) self();
    if (submitter.memberId !== memberId) invalid();
    return;
  }
  const digest = extra.submissionIdentityDigest;
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) invalid();
  const matches = (memberId: string) =>
    submissionIdentityDigest(review.id, review.submittedByUserId, memberId) === digest;
  if (user.memberId && matches(user.memberId)) self();
  // A well-shaped comparison value alone cannot establish separation (e.g. a different request).
  // After a rebind, the frozen value must still match an independently identifiable origin.
  if (submitter.memberId && matches(submitter.memberId)) return;
  if (!matches(await responsibleMemberAtSubmission(tx, review))) invalid();
}
