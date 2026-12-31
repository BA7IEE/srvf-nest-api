import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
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
  currentOrdinaryOnly = false,
) {
  if (submittedVersion == null) return new Map<string, Award>();
  const rows = await tx.$queryRaw<Award[]>`
    WITH RECURSIVE chain AS (
      SELECT v.id, v.version, v."priorVersionId"
      FROM "AttendanceSettlementVersion" v
      JOIN "AttendanceSettlementRun" run ON run.id = v."settlementRunId"
      WHERE run.id = ${runId} AND run."activityId" = ${activityId}
        AND v.version = ${submittedVersion} AND v.version = run."currentSubmittedVersion"
        AND (v."statusCode" = 'returned' OR (
          NOT ${currentOrdinaryOnly} AND v."statusCode" = 'voided' AND v."contributionRegimeCode" = 'legacy'
          AND EXISTS (SELECT 1 FROM "AttendanceSettlementWithdrawalReceipt" w
            WHERE w."settlementVersionId" = v.id AND w."settlementRunId" = run.id
              AND w."activityId" = run."activityId")
        )) AND v."submittedAt" IS NOT NULL
        AND (NOT ${currentOrdinaryOnly} OR NOT EXISTS (
          SELECT 1 FROM "ActivitySettlementTimeRevision" t
          JOIN "ActivitySettlementTimeRevision" src ON src.id = t."sourceDraftTimeRevisionId"
          WHERE t."settlementVersionId" = v.id AND t."kindCode" = 'submitted'
            AND src."settlementVersionId" <> v.id
        ))
      UNION ALL
      SELECT p.id, p.version, p."priorVersionId"
      FROM chain c JOIN "AttendanceSettlementVersion" p ON p.id = c."priorVersionId"
      WHERE NOT ${currentOrdinaryOnly} AND p."settlementRunId" = ${runId} AND p.version < c.version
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

// 普通一审改分另建审核版。终退后负责人可不另存直接重提，故须在同一
// 事务把本轮有凭据的改分带回对应工作行。分类凭证及历史版本不改。
export async function carryOrdinaryReturnInTx(
  tx: Prisma.TransactionClient,
  activityId: string,
  runId: string,
  version: { id: string; version: number },
) {
  const awards = await readReturnedAwards(tx, activityId, runId, version.version, true);
  if (!awards.size) return;
  const ids = Array.from(awards.values(), (a) => a.revisionId);
  const count = await tx.$executeRaw`
    UPDATE "ParticipantSettlementResultRevision" d
    SET "recognizedContributionPoints" = r."recognizedContributionPoints",
        "adjustmentReason" = r."adjustmentReason", revision = d.revision + 1,
        "updatedAt" = CURRENT_TIMESTAMP
    FROM "ParticipantSettlementResultRevision" r
    JOIN "AttendanceSettlementVersion" v ON v.id = r."settlementVersionId"
    JOIN "ParticipantSettlementResultRevision" b ON b.id = r."baseResultRevisionId"
      AND b."settlementVersionId" = v."priorVersionId"
      AND b."participationIdentityId" = r."participationIdentityId"
    JOIN "AttendanceSettlementRun" run ON run.id = v."settlementRunId"
    JOIN "AttendanceSettlementVersion" w ON w."settlementRunId" = run.id
      AND w.version = run."currentDraftVersion" AND w."statusCode" = 'draft'
      AND w."evidenceSealId" = v."evidenceSealId"
      AND w."workflowRevision" = v."workflowRevision"
      AND w."populationRevision" = v."populationRevision"
      AND w."evidenceRevision" = v."evidenceRevision"
    WHERE r.id = ANY(${ids}::text[]) AND v.id = ${version.id}
      AND run.id = ${runId} AND run."activityId" = ${activityId} AND run."statusCode" = 'drafting'
      AND d.id = b."baseResultRevisionId" AND d."settlementVersionId" = w.id
      AND d."participationIdentityId" = b."participationIdentityId"
      AND d."statusCode" = 'draft' AND d."resultCode" = 'present'
      AND d.revision + 1 = b.revision
      AND d."recognizedServiceHours" = b."recognizedServiceHours"
      AND d."recognizedContributionPoints" = b."recognizedContributionPoints"
  `;
  if (count !== awards.size) throw new BizException(BizCode.SETTLEMENT_REVIEW_CONTENT_HASH_CHANGED);
}
