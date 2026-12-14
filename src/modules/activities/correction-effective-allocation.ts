import { Prisma } from '@prisma/client';

/**
 * Both aliases are server-side joins: s is the committed segment, a its allocation.
 * Posting promotes the segment in place. The original allocation keeps the sealed
 * draft anchor. Only the exact allocation proven by that segment's committed batch
 * and submitted time buckets can be reused. Never create new facts in a GET.
 */
export const effectiveCorrectionAllocation = Prisma.sql`
  a."sourceSegmentId" = s.id AND a."sourceSegmentRevision" = s.revision
  AND a."participationIdentityId" = s."participationIdentityId" AND a."segmentKey" = s."segmentKey"
  AND s."statusCode" = 'committed' AND s."resultCode" = 'valid'
  AND (a."settlementDraftVersionId" IS NULL OR EXISTS (
    SELECT 1
    FROM "ParticipationTimeLedgerManifest" m
    JOIN "LedgerPostingBatch" b ON b.id = m."postingBatchId"
      AND b."statusCode" = 'committed' AND b."settlementVersionId" = m."settlementVersionId"
    JOIN "ParticipantSettlementTimeBucketSource" bs
      ON bs."timeRevisionId" = m."timeRevisionId" AND bs."activityId" = m."activityId"
    WHERE m."postingBatchId" = s."effectiveBatchId" AND m."activityId" = a."activityId"
      AND bs."allocationRevisionId" = a.id AND bs."sourceSegmentId" = s.id
      AND bs."sourceSegmentRevision" = s.revision
  ))
`;
