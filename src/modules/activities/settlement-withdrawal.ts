import { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';

type Tx = Prisma.TransactionClient;
export interface WithdrawalCommand {
  operationKey: string;
  contentHash: string;
  evidenceSealId: string;
  evidenceRevision: number;
  populationRevision: number;
  workflowRevision: number;
}

export interface WithdrawalInput extends WithdrawalCommand {
  activityId: string;
  settlementVersionId: string;
  requestHash: string;
}

// Never acquire the activity lock from here. The caller holds Activity then Run.
// Existing submit and review keys stay independent of one another.
export async function lockWithdrawalKey(tx: Tx, key: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(12962412, hashtext(${key}))`;
}

export async function denyWithdrawalKey(tx: Tx, key: string, review: boolean) {
  const used = await tx.attendanceSettlementWithdrawalReceipt.findUnique({
    where: { operationKey: key },
    select: { settlementVersionId: true },
  });
  if (used)
    throw new BizException(
      review
        ? BizCode.SETTLEMENT_REVIEW_OPERATION_KEY_CONFLICT
        : BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT,
    );
}

export async function withdrawnAtPointer(
  tx: Tx,
  activityId: string,
  settlementRunId: string,
  version: number,
) {
  return tx.attendanceSettlementWithdrawalReceipt.findFirst({
    where: {
      activityId,
      settlementRunId,
      settlementVersion: { version, statusCode: 'voided', contributionRegimeCode: 'legacy' },
    },
    select: { settlementVersionId: true },
  });
}

// One snapshot for the candidate, current assignment, live evidence and source.
// A classified submit necessarily writes a submitted time revision in its transaction.
// Before time cutover accept only a matching original submission audit and its draft.
export async function canWithdrawOrdinary(
  tx: Tx,
  activityId: string,
  runId: string,
  id: string,
  memberId: string,
) {
  const rows = await tx.$queryRaw<{ id: string }[]>(
    ordinaryWithdrawalQuery(activityId, runId, id, memberId),
  );
  return rows.length === 1;
}

export function ordinaryWithdrawalQuery(
  activityId: string,
  runId: string,
  id: string,
  memberId: string,
) {
  return Prisma.sql`
    SELECT v.id FROM "AttendanceSettlementRun" r
    JOIN "Activity" a ON a.id = r."activityId"
    JOIN "AttendanceSettlementVersion" v ON v."settlementRunId" = r.id
      AND v.version = r."currentSubmittedVersion"
    JOIN "AttendanceSettlementVersion" d ON d."settlementRunId" = r.id
      AND d.version = r."currentDraftVersion" AND d."statusCode" = 'draft'
    JOIN "EvidenceSeal" s ON s.id = v."evidenceSealId" AND s."activityId" = a.id
    LEFT JOIN "ActivityEvidenceState" e ON e."activityId" = a.id
    LEFT JOIN "ActivitySettlementTimeRevision" t ON t."settlementVersionId" = v.id
      AND t."kindCode" = 'submitted'
    LEFT JOIN "ActivitySettlementTimeRevision" src ON src.id = t."sourceDraftTimeRevisionId"
    WHERE r.id = ${runId} AND a.id = ${activityId} AND v.id = ${id}
      AND a."deletedAt" IS NULL AND a."statusCode" IN ('published','terminated')
      AND r."statusCode" = 'pending_first_review' AND r."currentPostedVersion" IS NULL
      AND r."currentClosureRevision" IS NULL AND v."statusCode" = 'submitted'
      AND v."contributionRegimeCode" = 'legacy' AND d."contributionRegimeCode" = 'legacy'
      AND d."evidenceRevision" = v."evidenceRevision"
      AND d."populationRevision" = v."populationRevision"
      AND d."workflowRevision" = v."workflowRevision"
      AND d."evidenceSealId" = s.id AND s."statusCode" = 'active'
      AND s."evidenceRevision" = v."evidenceRevision"
      AND s."populationRevision" = v."populationRevision"
      AND s."workflowRevision" = v."workflowRevision"
      AND v."workflowRevision" = a."workflowRevision"
      AND v."evidenceRevision" = COALESCE(e."evidenceRevision", 0)
      AND v."populationRevision" = COALESCE(e."populationRevision", 0)
      AND EXISTS (SELECT 1 FROM activity_responsibility_assignments x
        WHERE x."activityId" = a.id AND x."memberId" = ${memberId}
          AND x.status = 'active' AND x."responsibilityType" = 'owner' AND x."canManageAttendance")
      AND NOT EXISTS (SELECT 1 FROM "ActivitySettlementClosureRevision" cr
        WHERE cr."activityId" = a.id AND cr."statusCode" = 'active')
      AND NOT EXISTS (SELECT 1 FROM "CorrectionApplication" c WHERE c."newSettlementVersionId" = v.id)
      AND NOT EXISTS (SELECT 1 FROM "SettlementReviewAction" h WHERE h."settlementVersionId" = v.id)
      AND NOT EXISTS (SELECT 1 FROM "LedgerPostingBatch" b WHERE b."settlementVersionId" = v.id)
      AND NOT EXISTS (SELECT 1 FROM "AttendanceSettlementWithdrawalReceipt" w WHERE w."settlementVersionId" = v.id)
      AND NOT EXISTS (SELECT 1 FROM "AttendanceSettlementVersion" newer
        WHERE newer."settlementRunId" = r.id AND newer.version > v.version AND newer."submittedAt" IS NOT NULL)
      AND ((src."kindCode" = 'draft' AND src."settlementVersionId" = v.id)
        OR (t.id IS NULL AND NOT EXISTS (SELECT 1 FROM "ActivityTimeCutoverReceipt")
          -- Scope by audit_logs_resourceType_resourceId_idx. The two writes may
          -- have different timestamps. Only the original submission proves origin.
          AND EXISTS (SELECT 1 FROM audit_logs l
            WHERE l."resourceType" = 'activity' AND l."resourceId" = a.id AND l.success
              AND l.event = 'activity.publish' AND l."actorUserId" = v."createdByUserId"
              AND l.context->'extra'->>'operation' = 'settlement-submit'
              AND l.context->'extra'->'replayed' = 'false'::jsonb
              AND l.context->'extra'->>'settlementVersionId' = v.id
              AND l.context->'extra'->'settlementVersion' = to_jsonb(v.version)
              AND l.context->'extra'->>'evidenceSealId' = v."evidenceSealId"
              AND l.context->'extra'->>'settlementRunId' = r.id
              AND l.context->'extra'->>'draftVersionId' = d.id
              AND l.context->'extra'->>'contentHash' = v."contentHash"
              AND l.context->'extra'->>'operationKey' = v."operationKey"
              AND l.context->'extra'->>'requestHash' = v."requestHash")))
  `;
}
