import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { submissionIdentityDigest } from './activity-publish-review-identity';

export const reviewIdentitySelect = {
  id: true,
  activityId: true,
  requestType: true,
  requestVersion: true,
  status: true,
  submittedByUserId: true,
  directPublish: true,
} as const satisfies Prisma.ActivityPublishReviewSelect;

type Review = Prisma.ActivityPublishReviewGetPayload<{ select: typeof reviewIdentitySelect }>;
type Candidate = { review: Review; memberId: string; initiatorMemberId?: string | null };
type Reader = Pick<Prisma.TransactionClient, 'auditLog'>;

// Compare only the member already established by the caller. Never infer an earlier identity
// from a current nickname, the draft's present owner, or client-supplied snapshot fields.
export async function verifiedSubmissionIds(db: Reader, candidates: Candidate[]) {
  const ids = new Set<string>();
  const byId = new Map(
    candidates
      .filter(({ review, memberId }) => memberId && !review.directPublish)
      .map((c) => [c.review.id, c]),
  );
  if (!byId.size) return ids;
  // One bounded lookup for the authorized page, including duplicates and conflicting actors.
  const events = await db.auditLog.findMany({
    where: {
      resourceType: 'activity',
      event: 'activity.publish',
      success: true,
      context: { path: ['extra', 'operation'], equals: 'publish-review-submit' },
      OR: [...byId.values()].map(({ review }) => ({
        resourceId: review.activityId,
        context: { path: ['extra', 'reviewId'], equals: review.id },
      })),
    },
    select: { resourceId: true, actorUserId: true, context: true },
  });
  const seen = new Set<string>();
  for (const event of events) {
    const extra = (event.context as { extra?: Record<string, unknown> } | null)?.extra;
    if (typeof extra?.reviewId !== 'string') continue;
    const candidate = byId.get(extra.reviewId);
    if (!candidate || candidate.review.activityId !== event.resourceId) continue;
    const { review, memberId, initiatorMemberId } = candidate;
    if (seen.has(review.id)) {
      ids.delete(review.id);
      continue;
    }
    seen.add(review.id);
    if (
      event.actorUserId !== review.submittedByUserId ||
      extra.operation !== 'publish-review-submit' ||
      extra.requestVersion !== review.requestVersion ||
      extra.requestType !== review.requestType ||
      extra.directPublish !== false
    )
      continue;
    // Before the digest, an initial request still pending is the only draft whose initiator
    // cannot have been transferred since submission. Never use this shortcut on a closed one.
    if (
      Object.hasOwn(extra, 'submissionIdentityDigest')
        ? extra.submissionIdentityDigest ===
          submissionIdentityDigest(review.id, review.submittedByUserId, memberId)
        : review.requestType === 'initial' &&
          review.status === 'pending' &&
          initiatorMemberId === memberId
    )
      ids.add(review.id);
  }
  return ids;
}

export async function mayReadInitialSubmission(
  tx: Reader,
  review: Review,
  actor: CurrentUserPayload,
  initiatorMemberId: string | null,
) {
  if (
    !actor.memberId ||
    actor.memberId !== initiatorMemberId ||
    actor.id !== review.submittedByUserId ||
    review.requestType !== 'initial' ||
    review.directPublish
  )
    return false;
  return (
    await verifiedSubmissionIds(tx, [{ review, memberId: actor.memberId, initiatorMemberId }])
  ).has(review.id);
}
