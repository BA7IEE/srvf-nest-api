import { Prisma, type ParticipantSettlementResultRevision } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { ActivityContributionSettlementService } from './activity-contribution-settlement.service';
import type { ActivityTimeSettlementService } from './activity-time-settlement.service';
import { validateManualHoursEvidence } from './settlement-hours-evidence-query';
import { createOrdinaryTimeRoot, hasTimeCutover } from './ordinary-time-root';
import {
  computeSettlementContentHash,
  freezeSettlementHash,
  SETTLEMENT_CONTENT_SCHEMA_VERSION,
  type CanonicalValue,
} from './settlement-content-hash';

export type ContributionChange = {
  participationIdentityId: string;
  recognizedContributionPoints: number;
  reason: string;
};
export type ContributionRevisionAudit = {
  originalSettlementVersionId: string;
  originalContentHash: string;
  contributionChanges: {
    participationIdentityId: string;
    before: string;
    after: string;
    calculated: string;
    originalAdjustmentReason: string | null;
    reason: string;
  }[];
};

export function reviewChanges(
  rows: Pick<
    ParticipantSettlementResultRevision,
    | 'participationIdentityId'
    | 'resultCode'
    | 'recognizedContributionPoints'
    | 'adjustmentReason'
    | 'calculatedContributionPoints'
  >[],
  changes: ContributionChange[],
) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 2000)
    throw new BizException(BizCode.BAD_REQUEST);
  const remaining = new Map(rows.map((row) => [row.participationIdentityId, row]));
  return changes.map(
    ({ participationIdentityId, recognizedContributionPoints: points, reason }) => {
      const row = remaining.get(participationIdentityId);
      if (
        !row ||
        row.resultCode !== 'present' ||
        typeof reason !== 'string' ||
        !reason.trim() ||
        reason.length > 500 ||
        !Number.isFinite(points) ||
        points < 0 ||
        points > 999.99 ||
        new Prisma.Decimal(points).decimalPlaces() > 2 ||
        row.recognizedContributionPoints.eq(points)
      )
        throw new BizException(BizCode.BAD_REQUEST);
      remaining.delete(participationIdentityId);
      return {
        participationIdentityId,
        before: row.recognizedContributionPoints.toFixed(2),
        after: points.toFixed(2),
        calculated: row.calculatedContributionPoints.toFixed(2),
        originalAdjustmentReason: row.adjustmentReason,
        reason: reason.trim(),
      };
    },
  );
}

// Caller owns Activity → Run → Version locks and has compared the reviewer's snapshot.
// Only the new submission receives the review decision. Keep the original submitter for separation.
export async function reviseContributionInTx(
  tx: Prisma.TransactionClient,
  input: {
    activityId: string;
    versionId: string;
    requestHash: string;
    changes: ContributionChange[];
    reauthorize: () => Promise<CurrentUserPayload>;
    contributions?: ActivityContributionSettlementService;
    times?: ActivityTimeSettlementService;
  },
) {
  const source = await tx.attendanceSettlementVersion.findUniqueOrThrow({
    where: { id: input.versionId },
    include: {
      evidenceSeal: { select: { sealRevision: true } },
      resultRevisions: { orderBy: { participationIdentityId: 'asc' } },
      settlementTimeRevisions: {
        where: { kindCode: 'submitted' },
        include: { sourceDraftTimeRevision: { select: { settlementVersionId: true } } },
      },
      postingBatches: { select: { id: true }, take: 1 },
    },
  });
  const {
    settlementRunId,
    evidenceSealId,
    evidenceRevision,
    populationRevision,
    workflowRevision,
    personCount,
    sessionParticipationCount,
    serviceSegmentCount,
    contributionRegimeCode,
    createdByUserId,
  } = source;
  const stale = () => new BizException(BizCode.SETTLEMENT_REVIEW_CONTENT_HASH_CHANGED);
  if (
    !createdByUserId ||
    !source.submittedAt ||
    source.statusCode !== 'submitted' ||
    source.postingBatches.length ||
    source.resultRevisions.length !== sessionParticipationCount ||
    source.settlementTimeRevisions.length > 1
  )
    throw stale();
  const rows = source.resultRevisions;
  const changes = reviewChanges(rows, input.changes);
  const byIdentity = new Map(changes.map((change) => [change.participationIdentityId, change]));
  const time = source.settlementTimeRevisions[0];
  const ordinary = time?.sourceDraftTimeRevision?.settlementVersionId === source.id;
  const classified = ordinary ? null : time;
  const native = contributionRegimeCode === 'policy_v1';
  const proof = native ? await input.contributions?.assertVersionInTx(tx, source.id) : undefined;
  if (
    native &&
    (!proof ||
      !classified ||
      proof.timeRevisionId !== classified.id ||
      !proof.sourceDraftContributionRevisionId)
  )
    throw stale();
  const anchors = {
    settlementRunId,
    evidenceSealId,
    evidenceRevision,
    populationRevision,
    workflowRevision,
    personCount,
    sessionParticipationCount,
    serviceSegmentCount,
  };
  function hash() {
    const base = computeSettlementContentHash({
      ...anchors,
      schemaVersion: SETTLEMENT_CONTENT_SCHEMA_VERSION,
      activityId: input.activityId,
      sealRevision: source.evidenceSeal.sealRevision,
      items: rows.map((row) => ({
        participationIdentityId: row.participationIdentityId,
        resultCode: row.resultCode,
        lateFlag: row.lateFlag,
        earlyLeaveFlag: row.earlyLeaveFlag,
        exceptionFlags: row.exceptionFlagsJson as CanonicalValue,
        calculatedServiceHours: row.calculatedServiceHours.toFixed(2),
        recognizedServiceHours: row.recognizedServiceHours.toFixed(2),
        calculatedContributionPoints: row.calculatedContributionPoints.toFixed(2),
        recognizedContributionPoints: row.recognizedContributionPoints.toFixed(2),
        adjustmentReason: row.adjustmentReason,
      })),
    });
    return freezeSettlementHash(base, classified, proof);
  }
  if (hash() !== source.contentHash) throw stale();
  const data = rows.map((row) => {
    const change = byIdentity.get(row.participationIdentityId);
    if (change) {
      row.recognizedContributionPoints = new Prisma.Decimal(change.after);
      row.adjustmentReason = change.reason;
    }
    const { id, createdAt: _at, updatedAt: _updated, ...fields } = row;
    void _at;
    void _updated;
    return {
      ...fields,
      revision: row.revision + 1,
      exceptionFlagsJson: row.exceptionFlagsJson ?? Prisma.DbNull,
      baseResultRevisionId: native ? row.baseResultRevisionId : id,
    };
  });
  const contentHash = hash();
  if (native && proof) {
    const positive = changes.filter((c) => c.after !== '0.00');
    const covered = await tx.participantContributionEvaluation.groupBy({
      by: ['participationIdentityId'],
      where: {
        contributionRevisionId: proof.id,
        durationSeconds: { gt: 0 },
        participationIdentityId: { in: positive.map((c) => c.participationIdentityId) },
      },
    });
    if (covered.length !== positive.length)
      throw new BizException(BizCode.CONTRIBUTION_RULE_POINTS_INVALID);
  }
  if (!native) {
    // A zero award can be recorded without a service date. Before adding points,
    // require the same day-split evidence as the original manual recognition.
    await validateManualHoursEvidence(
      tx,
      input.activityId,
      rows.filter(
        (row) =>
          byIdentity.has(row.participationIdentityId) && row.recognizedContributionPoints.gt(0),
      ),
      { requireServiceDay: true },
    );
  }
  const latest = await tx.attendanceSettlementVersion.aggregate({
    where: { settlementRunId },
    _max: { version: true },
  });
  if (latest._max.version !== source.version) throw stale();
  await input.reauthorize();
  await tx.attendanceSettlementVersion.update({
    where: { id: source.id },
    data: { statusCode: 'voided' },
  });
  // The working draft remains editable. E4 checks submitted rows against these exact draft IDs.
  // Neither the superseded submission's results nor its frozen evaluations are rewritten.
  if (native) {
    const draftId = classified?.sourceDraftTimeRevision?.settlementVersionId;
    if (!draftId || draftId === source.id) throw stale();
    const updated = await tx.$executeRaw`
      UPDATE "ParticipantSettlementResultRevision" d
      SET "recognizedContributionPoints" = c.after::numeric, "adjustmentReason" = c.reason,
          revision = d.revision + 1, "updatedAt" = CURRENT_TIMESTAMP
      FROM jsonb_to_recordset(${JSON.stringify(changes)}::jsonb)
        AS c("participationIdentityId" text, after text, reason text)
      WHERE d."settlementVersionId" = ${draftId} AND d."participationIdentityId" = c."participationIdentityId"
        AND d."statusCode" = 'draft' AND d."resultCode" = 'present'
        AND EXISTS (SELECT 1 FROM "AttendanceSettlementVersion" v WHERE v.id = d."settlementVersionId"
          AND v."settlementRunId" = ${settlementRunId} AND v."statusCode" = 'draft')
    `;
    if (updated !== changes.length) throw stale();
  }
  const target = await tx.attendanceSettlementVersion.create({
    data: {
      ...anchors,
      version: source.version + 1,
      contentHash,
      createdByUserId,
      contributionRegimeCode,
      submittedAt: new Date(),
      priorVersionId: source.id,
      statusCode: 'submitted',
    },
  });
  await tx.participantSettlementResultRevision.createMany({
    data: data.map((row) => ({ ...row, settlementVersionId: target.id })),
  });
  if (classified || ordinary || (await hasTimeCutover(tx))) {
    // D4 requires a drafting run to append a new prepared source. The transition is
    // local to this transaction and the locked run advances directly to final review.
    await tx.attendanceSettlementRun.update({
      where: { id: settlementRunId },
      data: { statusCode: 'drafting' },
    });
    if (classified) {
      if (!input.times) throw stale();
      const { sourceDraftTimeRevision: _draft, ...basis } = classified;
      void _draft;
      const copied = await input.times.copyForFirstReview(
        tx,
        basis,
        target,
        input.requestHash,
        input.reauthorize,
      );
      if (proof) {
        if (!input.contributions || !proof.sourceDraftContributionRevisionId) throw stale();
        const draftProof = await tx.activitySettlementContributionRevision.findUniqueOrThrow({
          where: { id: proof.sourceDraftContributionRevisionId },
        });
        await input.contributions.copySubmittedTimeInTx(
          tx,
          draftProof,
          copied,
          { operationKey: `review-points:${target.id}`, requestHash: input.requestHash },
          input.reauthorize,
        );
        await input.contributions.assertVersionInTx(tx, target.id);
      }
    } else {
      await createOrdinaryTimeRoot(tx, input.activityId, target.id, createdByUserId);
    }
  }
  return {
    target,
    audit: {
      originalSettlementVersionId: source.id,
      originalContentHash: source.contentHash,
      contributionChanges: changes,
    } satisfies ContributionRevisionAudit,
  };
}
