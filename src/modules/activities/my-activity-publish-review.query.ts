import { Prisma } from '@prisma/client';
import type { PaginationQueryDto } from '../../common/dto/pagination.dto';

export type WithdrawalTarget = { activityId: string; reviewId: string };
type Identity = { userId: string; memberId: string };

export type OwnedReview = {
  id: string;
  activityId: string;
  requestType: 'initial' | 'change';
  requestVersion: number;
  status: string;
};

export type PendingReviewPageRow = { total: number } & (
  | { id: null }
  | (Omit<OwnedReview, 'status'> & { submittedAt: Date; title: string | null })
);

// Match submissionIdentityDigest exactly. Serialize individual strings, never a JSONB object
// (its key order and spaces differ from canonicalJson). A SQL NULL must not produce a digest.
export function submissionIdentityDigestSql(
  reviewId: Prisma.Sql,
  actorUserId: Prisma.Sql,
  memberId: Prisma.Sql,
) {
  return Prisma.sql`encode(sha256(convert_to(
    '{"actorUserId":' || to_jsonb(${actorUserId}::text)::text ||
    ',"memberId":' || to_jsonb(${memberId}::text)::text ||
    ',"reviewId":' || to_jsonb(${reviewId}::text)::text || '}', 'UTF8')), 'hex')`;
}

// GET and locked POST differ only in candidate selection. For POST, a proven closed request
// reaches the state machine, but an unproven one stays indistinguishable from an unknown ID.
function ownedReviews({ userId, memberId }: Identity, target?: WithdrawalTarget) {
  const selection = target
    ? Prisma.sql`r.id = ${target.reviewId} AND r."activityId" = ${target.activityId}`
    : Prisma.sql`r.status = 'pending'`;
  // On list pages the resource/version branch can otherwise rescan a broad audit
  // index for every candidate. Keep duplicate receipts and apply the original
  // per-candidate match below. A locked single review still uses its direct lookup.
  const resourceScan = target
    ? Prisma.empty
    : Prisma.sql`, by_resource AS MATERIALIZED (
      SELECT s.* FROM submissions s
      WHERE s."resourceType" = 'activity'
        AND jsonb_exists((SELECT jsonb_object_agg("activityId", true) FROM candidates), s."resourceId")
    )`;
  const resourceRows = target ? Prisma.sql`submissions` : Prisma.sql`by_resource`;
  const digest = submissionIdentityDigestSql(
    Prisma.sql`c.id`,
    Prisma.sql`c."submittedByUserId"`,
    Prisma.sql`${memberId}`,
  );
  return Prisma.sql`
    WITH candidates AS (
      SELECT r.id, r."activityId", r."requestType", r."requestVersion", r.status,
             r."submittedAt", r."createdAt", r."submittedByUserId"
      FROM "activity_publish_reviews" r
      JOIN "Activity" a ON a.id = r."activityId" AND a."deletedAt" IS NULL
      WHERE ${selection} AND r."submittedByUserId" = ${userId}
        AND NOT r."directPublish" AND r."requestType" IN ('initial', 'change')
        AND (r."requestType" <> 'initial' OR r.status <> 'pending'
          OR (a."statusCode" = 'draft' AND a."initiatorMemberId" = ${memberId}))
    ), submissions AS NOT MATERIALIZED (
      SELECT "resourceType", "resourceId", "actorUserId", context->'extra' AS extra
      FROM "audit_logs"
      WHERE EXISTS (SELECT 1 FROM candidates)
        AND success AND event = 'activity.publish'
        AND context #>> '{extra,operation}' = 'publish-review-submit'
    ), by_review AS MATERIALIZED (
      -- There is no reviewId index. Build a set of candidate IDs once, then scan successful
      -- submissions once and keep each matching row, including duplicates on other resources.
      SELECT s.extra->>'reviewId' AS id, s.* FROM submissions s
      WHERE jsonb_exists((SELECT jsonb_object_agg(id, true) FROM candidates), s.extra->>'reviewId')
    )${resourceScan}, related AS (
      SELECT * FROM by_review
      UNION ALL
      SELECT c.id, s.* FROM candidates c
      JOIN ${resourceRows} s ON s."resourceType" = 'activity' AND s."resourceId" = c."activityId"
        AND s.extra->>'requestVersion' = c."requestVersion"::text
        AND s.extra->>'reviewId' IS DISTINCT FROM c.id
    ), receipts AS (
      SELECT *, count(*) OVER (PARTITION BY id) AS copies FROM related
    ), owners AS (
      -- Count all covering intervals independently, including ties and ended assignments.
      SELECT c.id, count(*) AS intervals, bool_or(o."memberId" = ${memberId}) AS includes_self
      FROM candidates c
      JOIN "activity_responsibility_assignments" o ON o."activityId" = c."activityId"
        AND o."responsibilityType" = 'owner' AND o."startedAt" <= c."submittedAt"
        AND (o."endedAt" IS NULL OR o."endedAt" >= c."submittedAt")
      WHERE c."requestType" = 'change'
      GROUP BY c.id
    ), eligible AS (
      SELECT c.* FROM candidates c
      LEFT JOIN receipts e ON e.id = c.id
      LEFT JOIN owners o ON o.id = c.id
      WHERE (e.id IS NULL OR (
        e.copies = 1 AND e."resourceType" = 'activity' AND e."resourceId" = c."activityId"
        AND e."actorUserId" = c."submittedByUserId"
        AND e.extra->'reviewId' = to_jsonb(c.id)
        AND e.extra->'requestType' = to_jsonb(c."requestType")
        AND e.extra->'directPublish' = 'false'::jsonb
        AND jsonb_typeof(e.extra->'requestVersion') = 'number'
        AND e.extra->>'requestVersion' ~ '^[1-9][0-9]*$'
      ))
      AND CASE WHEN jsonb_exists(e.extra, 'submissionIdentityDigest') THEN
        e.extra->'requestVersion' = to_jsonb(c."requestVersion")
        AND e.extra->'submissionIdentityDigest' = to_jsonb(${digest})
        AND (o.id IS NULL OR o.includes_self)
      ELSE
        -- Only pending legacy rows can be proved independently, even if a single old
        -- receipt recorded a different numeric version. Initial ownership is checked above.
        c.status = 'pending' AND (c."requestType" = 'initial'
          OR (o.intervals = 1 AND o.includes_self))
      END
    )`;
}

export function ownedReviewQuery(actor: Identity, target: WithdrawalTarget) {
  return Prisma.sql`${ownedReviews(actor, target)}
    SELECT id, "activityId", "requestType", "requestVersion", status FROM eligible`;
}

export function pendingReviewsQuery(actor: Identity, { page, pageSize }: PaginationQueryDto) {
  // An out-of-range page still gets its true total, even for offsets beyond JS safe integers.
  const offset = Math.min((page - 1) * pageSize, Number.MAX_SAFE_INTEGER);
  return Prisma.sql`${ownedReviews(actor)}, requested_page AS (
      SELECT * FROM eligible
      ORDER BY "createdAt" DESC, "requestVersion" DESC, id DESC
      LIMIT ${pageSize} OFFSET ${offset}
    )
    SELECT totals.total, p.id, p."activityId", p."requestType", p."requestVersion", p."submittedAt",
      CASE WHEN jsonb_typeof(r.snapshot #> '{activity,title}') = 'string'
        THEN r.snapshot #>> '{activity,title}' END AS title
    FROM (SELECT count(*)::int AS total FROM eligible) totals
    LEFT JOIN requested_page p ON true
    LEFT JOIN "activity_publish_reviews" r ON r.id = p.id
    ORDER BY p."createdAt" DESC, p."requestVersion" DESC, p.id DESC`;
}
