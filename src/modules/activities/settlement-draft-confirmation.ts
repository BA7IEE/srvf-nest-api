import { withdrawnAtPointer } from './settlement-withdrawal';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { toMemberLabelFields } from '../../common/identity/member-label.util';
import { frozenContributionRegime } from './activity-contribution-settlement.service';

// 读取方在一个 RepeatableRead 快照内调用，提交方已锁定活动和结算轮次。
// 此标识仅用于核对当前工作稿，不替换审核、入账使用的冻结摘要。
export async function readSettlementConfirmation(
  tx: Prisma.TransactionClient,
  activityId: string,
  draftId: string,
) {
  const draft = await tx.attendanceSettlementVersion.findFirst({
    where: { id: draftId, statusCode: 'draft', settlementRun: { activityId } },
    select: {
      version: true,
      evidenceSealId: true,
      contributionRegimeCode: true,
      evidenceRevision: true,
      populationRevision: true,
      workflowRevision: true,
      sessionParticipationCount: true,
      settlementRun: {
        select: {
          id: true,
          statusCode: true,
          currentDraftVersion: true,
          currentSubmittedVersion: true,
        },
      },
    },
  });
  if (
    !draft ||
    frozenContributionRegime(draft.contributionRegimeCode) !== 'legacy' ||
    draft.settlementRun.statusCode !== 'drafting' ||
    draft.settlementRun.currentDraftVersion !== draft.version
  )
    return;
  const run = draft.settlementRun;
  const returned =
    run.currentSubmittedVersion === null
      ? null
      : await tx.attendanceSettlementVersion.findFirst({
          where: {
            settlementRunId: run.id,
            version: run.currentSubmittedVersion,
            statusCode: 'returned',
          },
          select: { id: true, returnReason: true },
        });
  const withdrawn =
    run.currentSubmittedVersion !== null && !returned
      ? await withdrawnAtPointer(tx, activityId, run.id, run.currentSubmittedVersion)
      : null;
  if (run.currentSubmittedVersion !== null && !returned && !withdrawn) return;
  const rows = await tx.activityParticipationIdentity.findMany({
    where: { activityId, populationIncluded: true },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      member: { select: { id: true, memberNo: true, realName: true, nickname: true } },
      session: { select: { id: true, code: true, name: true, startAt: true, endAt: true } },
      settlementResultRevisions: {
        where: { settlementVersionId: draftId },
        select: {
          revision: true,
          resultCode: true,
          recognizedServiceHours: true,
          recognizedContributionPoints: true,
          calculatedServiceHours: true,
          calculatedContributionPoints: true,
          adjustmentReason: true,
          lateFlag: true,
          earlyLeaveFlag: true,
        },
      },
    },
  });
  if (
    !rows.length ||
    rows.length !== draft.sessionParticipationCount ||
    rows.some((r) => r.settlementResultRevisions.length !== 1)
  )
    return;
  const items = rows.map(({ id, member, session, settlementResultRevisions: [r] }) => ({
    identityId: id,
    member: { id: member.id, ...toMemberLabelFields(member) },
    session: {
      id: session.id,
      code: session.code,
      name: session.name,
      startAt: session.startAt,
      endAt: session.endAt,
    },
    decisionCode: 'determined' as const,
    resultCode: r.resultCode,
    recognizedServiceHours: r.recognizedServiceHours.toNumber(),
    recognizedContributionPoints: r.recognizedContributionPoints.toNumber(),
    calculatedServiceHours: r.calculatedServiceHours.toNumber(),
    calculatedContributionPoints: r.calculatedContributionPoints.toNumber(),
    adjustmentReason: r.adjustmentReason,
    lateFlag: r.lateFlag,
    earlyLeaveFlag: r.earlyLeaveFlag,
  }));
  const context = [
    activityId,
    run.id,
    draftId,
    draft.version,
    draft.evidenceSealId,
    draft.evidenceRevision,
    draft.populationRevision,
    draft.workflowRevision,
    returned?.id,
    returned?.returnReason,
    ...(withdrawn ? ['withdrawn', withdrawn.settlementVersionId] : []),
    rows.map((r) => r.settlementResultRevisions[0].revision),
    items,
  ];
  const hash = createHash('sha256').update(JSON.stringify(context)).digest('hex');
  return {
    hash,
    items,
    returnedVersionId: returned?.id ?? null,
    returnReason: returned?.returnReason ?? null,
  };
}
