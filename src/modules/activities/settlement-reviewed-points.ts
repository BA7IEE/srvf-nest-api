import type { Prisma } from '@prisma/client';

type Award = {
  participationIdentityId: string;
  revisionId: string;
  points: Prisma.Decimal;
  reason: string;
};

// Caller holds Activity and Run. Follow only this run's submitted ancestry, never a
// newer draft or a sibling return. A first approval also copies untouched people,
// so require the individual change recorded in the same transaction as the vote.
export async function readReturnedAwards(
  tx: Prisma.TransactionClient,
  activityId: string,
  runId: string,
  submittedVersion: number | null,
) {
  if (submittedVersion == null) return new Map<string, Award>();
  const rows = await tx.$queryRaw<Award[]>`
    WITH RECURSIVE chain AS (
      SELECT v.id, v.version, v."priorVersionId"
      FROM "AttendanceSettlementVersion" v
      JOIN "AttendanceSettlementRun" run ON run.id = v."settlementRunId"
      WHERE run.id = ${runId} AND run."activityId" = ${activityId}
        AND v.version = ${submittedVersion} AND v.version = run."currentSubmittedVersion"
        AND v."statusCode" = 'returned' AND v."submittedAt" IS NOT NULL
      UNION ALL
      SELECT p.id, p.version, p."priorVersionId"
      FROM chain c JOIN "AttendanceSettlementVersion" p ON p.id = c."priorVersionId"
      WHERE p."settlementRunId" = ${runId} AND p.version < c.version
        AND p."submittedAt" IS NOT NULL AND p."statusCode" IN ('returned', 'voided')
    ), decisions AS MATERIALIZED (
      SELECT v.id, v.version, p.id AS prior, a.context->'extra'->'contributionChanges' AS changes
      FROM chain c
      JOIN "AttendanceSettlementVersion" v ON v.id = c.id
      JOIN "AttendanceSettlementVersion" p ON p.id = c."priorVersionId"
        AND p."settlementRunId" = v."settlementRunId" AND p.version + 1 = v.version
        AND p."statusCode" = 'voided' AND p."submittedAt" IS NOT NULL
        AND p."evidenceSealId" = v."evidenceSealId" AND p."createdByUserId" = v."createdByUserId"
      JOIN "SettlementReviewAction" first_vote ON first_vote."settlementVersionId" = v.id
        AND first_vote."stageCode" = 'first' AND first_vote."actionCode" = 'approve'
      JOIN "SettlementReviewAction" returned ON returned."settlementVersionId" = v.id
        AND returned."stageCode" = 'final' AND returned."actionCode" = 'return'
      JOIN "audit_logs" a ON a."resourceType" = 'activity' AND a."resourceId" = ${activityId}
        AND a.event = 'activity.publish' AND a.success AND a."actorUserId" = first_vote."actorUserId"
        AND a.context->'extra'->>'operation' = 'settlement-first-review'
        AND a.context->'extra'->>'reviewActionId' = first_vote.id
        AND a.context->'extra'->>'actionCode' = 'approve'
        AND a.context->'extra'->>'replayed' = 'false'
        AND a.context->'extra'->>'settlementRunId' = v."settlementRunId"
        AND a.context->'extra'->>'settlementVersionId' = v.id
        AND a.context->'extra'->>'originalSettlementVersionId' = p.id
        AND a.context->'extra'->>'contentHash' = v."contentHash"
        AND a.context->'extra'->>'originalContentHash' = p."contentHash"
      WHERE v."statusCode" = 'returned' AND v."returnFromStage" = 'final'
        AND first_vote."actorUserId" <> returned."actorUserId"
        AND v."createdByUserId" NOT IN (first_vote."actorUserId", returned."actorUserId")
        AND NOT EXISTS (SELECT 1 FROM "CorrectionApplication" ca WHERE ca."newSettlementVersionId" = v.id)
        AND jsonb_typeof(a.context->'extra'->'contributionChanges') = 'array'
    )
    SELECT DISTINCT ON (r."participationIdentityId") r."participationIdentityId",
      r.id AS "revisionId", r."recognizedContributionPoints" AS points, r."adjustmentReason" AS reason
    FROM decisions d CROSS JOIN LATERAL jsonb_array_elements(d.changes) AS entry
    JOIN "ParticipantSettlementResultRevision" r ON r."settlementVersionId" = d.id
      AND r."participationIdentityId" = entry->>'participationIdentityId'
    JOIN "ParticipantSettlementResultRevision" b ON b."settlementVersionId" = d.prior
      AND b."participationIdentityId" = r."participationIdentityId"
    JOIN "ActivityParticipationIdentity" i ON i.id = r."participationIdentityId" AND i."activityId" = ${activityId}
    WHERE r."resultCode" = 'present' AND b."resultCode" = 'present'
      AND entry->>'before' = b."recognizedContributionPoints"::text
      AND entry->>'after' = r."recognizedContributionPoints"::text
      AND entry->>'reason' = r."adjustmentReason"
    ORDER BY r."participationIdentityId", d.version DESC
  `;
  return new Map(rows.map((row) => [row.participationIdentityId, row]));
}
