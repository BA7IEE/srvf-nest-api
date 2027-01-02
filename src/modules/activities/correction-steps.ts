import type { AttendanceCorrectionStep, Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { fingerprintMetricEnvelope } from './activity-metric-definition';
import type { CorrectionStage } from './activity-time-correction-access.service';
import type { HumanCorrectionItemAuthority } from './human-correction-item-authority';

type Tx = Prisma.TransactionClient;
type Anchor = {
  id: string;
  activityId: string;
  baseSettlementVersionId: string;
  settlementRunId: string;
  baseClosureRevision: number;
  requestHash: string | null;
  submittedByUserId: string | null;
  reviewedByUserId: string | null;
  reviewNote: string | null;
  statusCode: string;
  version: number;
};

export function reviewFingerprint(
  actorUserId: string,
  activityId: string,
  requestId: string,
  expectedRequestVersion: number,
  actionCode: string,
  note: string | null,
) {
  return fingerprintMetricEnvelope('attendance-correction-human-review-v1', {
    actorUserId,
    activityId,
    requestId,
    expectedRequestVersion,
    actionCode,
    note,
  }).definitionHash;
}

/** No historical reconstruction from the current login, request version or last reviewer. */
export async function readCorrectionSteps(
  tx: Tx,
  request: Anchor,
  authority?: HumanCorrectionItemAuthority,
) {
  const steps = authority?.hasConnectionBinding
    ? await authority.readStepsInTx(tx, request.id)
    : await tx.attendanceCorrectionStep.findMany({
        where: { correctionRequestId: request.id },
        orderBy: { requestVersion: 'asc' },
        take: 4,
      });
  const [submission, first, final] = steps;
  if (!submission) return null;
  const latest = final ?? first;
  if (
    steps.length > 3 ||
    steps.some(
      (step, index) =>
        step.correctionRequestId !== request.id ||
        step.activityId !== request.activityId ||
        step.baseSettlementVersionId !== request.baseSettlementVersionId ||
        step.settlementRunId !== request.settlementRunId ||
        step.baseClosureRevision !== request.baseClosureRevision ||
        step.requestVersion !== index ||
        step.stageCode !== ['submit', 'first', 'final'][index] ||
        step.previousVersion !== (steps[index - 1]?.requestVersion ?? null) ||
        step.previousAction !== (steps[index - 1]?.actionCode ?? null) ||
        (index > 0 &&
          step.operationHash !==
            reviewFingerprint(
              step.actorUserId,
              request.activityId,
              request.id,
              index - 1,
              step.actionCode,
              step.note,
            )),
    ) ||
    new Set(steps.map((step) => step.actorMemberId)).size !== steps.length ||
    new Set(steps.map((step) => step.actorUserId)).size !== steps.length ||
    submission.actionCode !== 'submit' ||
    submission.actorUserId !== request.submittedByUserId ||
    submission.operationHash !== request.requestHash ||
    (final && first?.actionCode !== 'approve') ||
    (latest?.actorUserId ?? null) !== request.reviewedByUserId ||
    (latest?.note ?? null) !== request.reviewNote
  )
    return null;
  return { submission, first, final };
}

export type CorrectionTrail = Awaited<ReturnType<typeof readCorrectionSteps>>;

export function pendingStage(request: Anchor, trail: CorrectionTrail): CorrectionStage | null {
  if (!trail || request.statusCode !== 'pending' || trail.final) return null;
  if (!trail.first) return request.version === trail.submission.requestVersion ? 'first' : null;
  return trail.first.actionCode === 'approve' && trail.first.requestVersion === request.version
    ? 'final'
    : null;
}

export function approvedTrail(request: Anchor, trail: CorrectionTrail): boolean {
  return (
    !!trail?.final &&
    trail.final.actionCode === 'approve' &&
    ((request.statusCode === 'approved' && request.version >= trail.final.requestVersion) ||
      (request.statusCode === 'applying' && request.version > trail.final.requestVersion))
  );
}

export function returnedTo(request: Anchor, trail: CorrectionTrail, actor: CurrentUserPayload) {
  const decision = trail?.final ?? trail?.first;
  return (
    request.statusCode === 'returned' &&
    decision?.actionCode === 'return' &&
    decision.requestVersion === request.version &&
    trail?.submission.actorMemberId === actor.memberId &&
    request.submittedByUserId === actor.id
  );
}

/** Activity is already locked. A return/resubmission must not reset the two reviewers' identities. */
export async function assertCorrectionReviewer(
  tx: Tx,
  request: Anchor,
  trail: NonNullable<CorrectionTrail>,
  actor: CurrentUserPayload,
  stage: CorrectionStage,
  authority?: HumanCorrectionItemAuthority,
) {
  if (
    !actor.memberId ||
    trail.submission.actorUserId === actor.id ||
    trail.submission.actorMemberId === actor.memberId ||
    trail.first?.actorUserId === actor.id ||
    trail.first?.actorMemberId === actor.memberId
  )
    throw new BizException(BizCode.CORRECTION_REVIEW_SELF_FORBIDDEN);
  const opposite = stage === 'first' ? 'final' : 'first';
  const conflict = authority?.hasConnectionBinding
    ? await authority.priorReviewInTx(tx, request.activityId, actor.id, actor.memberId, opposite)
    : await tx.attendanceCorrectionStep.findFirst({
        where: {
          activityId: request.activityId,
          stageCode: opposite,
          OR: [{ actorMemberId: actor.memberId }, { actorUserId: actor.id }],
        },
        select: { requestVersion: true },
      });
  if (conflict) throw new BizException(BizCode.CORRECTION_REVIEW_SELF_FORBIDDEN);
}

/** The request row, the original opinion, the step and the success audit share the caller's tx. */
export async function appendCorrectionStep(
  tx: Tx,
  request: Anchor,
  actor: CurrentUserPayload,
  decision?: {
    stage: CorrectionStage;
    predecessor: AttendanceCorrectionStep;
    action: string;
    note: string | null;
    operationHash: string;
    runStatus: string;
    at: Date;
  },
  authority?: HumanCorrectionItemAuthority,
) {
  if (!actor.memberId || !request.requestHash)
    throw new BizException(BizCode.CORRECTION_REVIEW_STATUS_INVALID);
  const data = {
    correctionRequestId: request.id,
    activityId: request.activityId,
    settlementRunId: request.settlementRunId,
    baseSettlementVersionId: request.baseSettlementVersionId,
    baseClosureRevision: request.baseClosureRevision,
    requestVersion: decision ? request.version + 1 : request.version,
    previousVersion: decision?.predecessor.requestVersion ?? null,
    previousAction: decision?.predecessor.actionCode ?? null,
    stageCode: decision?.stage ?? 'submit',
    actionCode: decision?.action ?? 'submit',
    runStatus: decision?.runStatus ?? 'correction_open',
    actorUserId: actor.id,
    actorMemberId: actor.memberId,
    operationHash: decision?.operationHash ?? request.requestHash,
    note: decision?.note ?? null,
    createdAt: decision?.at,
  };
  if (authority?.hasConnectionBinding) return authority.appendStepInTx(tx, data);
  await tx.attendanceCorrectionStep.create({ data, select: { requestVersion: true } });
}
