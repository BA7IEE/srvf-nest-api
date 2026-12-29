import { submissionIdentityDigest } from '../../src/modules/activities/activity-publish-review-identity';

export function submissionAudit(
  row: {
    activityId: string;
    id: string;
    submittedByUserId: string;
    requestVersion: number;
    requestType: string;
  },
  memberId: string,
) {
  return {
    actorUserId: row.submittedByUserId,
    resourceId: row.activityId,
    context: {
      extra: {
        operation: 'publish-review-submit',
        directPublish: false,
        reviewId: row.id,
        requestType: row.requestType,
        requestVersion: row.requestVersion,
        submissionIdentityDigest: submissionIdentityDigest(row.id, row.submittedByUserId, memberId),
      },
    },
  };
}
