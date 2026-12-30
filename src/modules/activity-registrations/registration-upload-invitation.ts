import type { Activity, ActivityInvitation, Prisma } from '@prisma/client';

import type { ActivityQualificationEvaluatorService } from './activity-qualification-evaluator.service';
import type { ActivityRegistrationLifecycleService } from './activity-registration-lifecycle.service';
import type { InsuranceRequirementService } from '../insurances/insurance-requirement.service';
import {
  assertRegistrationCommandHeaderStatus,
  decideParticipationRevision,
} from './participation-revision-state-machine';

type Invitation = Pick<ActivityInvitation, 'sessionId' | 'positionId' | 'expiresAt'>;
type ActivityWithInvitations = Pick<
  Activity,
  'id' | 'genderRequirementCode' | 'startAt' | 'endAt' | 'requiresInsurance'
> & { invitations: Invitation[] };

type Context = {
  tx: Prisma.TransactionClient;
  activity: ActivityWithInvitations;
  memberId: string;
  outsideDepartment: boolean;
  lifecycle: ActivityRegistrationLifecycleService;
  qualification: ActivityQualificationEvaluatorService;
  insurance: InsuranceRequirementService;
};

// 此处没有本次提交的选择。只排除已经确定不能新报的冲突，不能代用户撤掉原报名。
async function canSubmit({ tx, activity, memberId, outsideDepartment, lifecycle }: Context) {
  const where = { activityId: activity.id, memberId };
  const head = await tx.activityRegistration.findFirst({
    where,
    select: { id: true, statusCode: true, deletedAt: true, currentRevision: true },
  });
  if (head) {
    if (head.deletedAt !== null) return false;
    assertRegistrationCommandHeaderStatus(head.statusCode);
    if (outsideDepartment && (head.statusCode === 'pending' || head.statusCode === 'waitlisted'))
      return false;
    if (
      head.currentRevision > 0 &&
      !(await tx.activityRegistrationRevision.findFirst({
        where: { registrationId: head.id, revision: head.currentRevision },
        select: { id: true },
      }))
    )
      return false;
  }
  const identities = await tx.activityParticipationIdentity.findMany({
    where,
    select: {
      id: true,
      activityId: true,
      memberId: true,
      registrationId: true,
      sessionId: true,
      currentRevision: true,
      currentStatusCode: true,
      currentPositionId: true,
      capacityReservationId: true,
      populationIncluded: true,
    },
  });
  for (const identity of identities) {
    if (!head || identity.registrationId !== head.id) return false;
    const status = identity.currentStatusCode;
    if (outsideDepartment && (status === 'pending' || status === 'waitlisted')) return false;
    decideParticipationRevision(status, true);
  }
  await lifecycle.assertCapacityPointersReconciledInTransactionTrusted(tx, identities, where);
  await lifecycle.assertParticipationRevisionsReconciledInTransactionTrusted(tx, identities);
  if (!identities.length) return true;
  const punch = await tx.attendancePunchEvent.findFirst({
    where: { participationIdentityId: { in: identities.map((i) => i.id) } },
    select: { id: true },
  });
  return !punch;
}

type Choice = { sessionId: string; positionId: string | null; until: number };

// 先投影到实际可选的场岗，再按该组合能使用的最晚邀请期限去重。
// 同一场有岗位就不能用空岗位。指定岗的时限也不能延长同场其它岗位的资格。
function invitationChoices(
  invitations: Invitation[],
  sessions: { id: string; positions: { id: string }[] }[],
): Choice[] {
  let all = 0;
  const bySession = new Map<string, number>();
  const byPosition = new Map<string, Map<string, number>>();
  for (const { sessionId, positionId, expiresAt } of invitations) {
    const until = expiresAt.getTime();
    if (sessionId === null) {
      if (positionId === null) all = Math.max(all, until);
    } else if (positionId === null) {
      bySession.set(sessionId, Math.max(bySession.get(sessionId) ?? 0, until));
    } else {
      const positions = byPosition.get(sessionId) ?? new Map<string, number>();
      positions.set(positionId, Math.max(positions.get(positionId) ?? 0, until));
      byPosition.set(sessionId, positions);
    }
  }
  const choices: Choice[] = [];
  for (const { id: sessionId, positions } of sessions) {
    const sessionUntil = Math.max(all, bySession.get(sessionId) ?? 0);
    if (!positions.length && sessionUntil)
      choices.push({ sessionId, positionId: null, until: sessionUntil });
    for (const { id: positionId } of positions) {
      const until = Math.max(sessionUntil, byPosition.get(sessionId)?.get(positionId) ?? 0);
      if (until) choices.push({ sessionId, positionId, until });
    }
  }
  return choices;
}

function eligible(value: { resultCode: string } | undefined): boolean {
  return value?.resultCode === 'pass' || value?.resultCode === 'warn';
}

// 调用方已锁定活动并复核本人。一个表单答案不归某一张邀请或某一场。
// 真正交表仍由报名命令按本次指定的邀请及全部选择复核、收取和占位。
export async function invitationUploadUntil(context: Context): Promise<number> {
  const { tx, activity, memberId, qualification, insurance } = context;
  if (!(await canSubmit(context))) return 0;
  const sessions = await tx.activitySession.findMany({
    where: { activityId: activity.id, statusCode: 'scheduled', deletedAt: null },
    select: {
      id: true,
      positions: { where: { activityId: activity.id, deletedAt: null }, select: { id: true } },
    },
  });
  const choices = invitationChoices(activity.invitations, sessions);
  if (!choices.length) return 0;
  const evaluation = await qualification.evaluate({
    tx,
    activity,
    memberId,
    targets: choices.map(({ sessionId, positionId }) => ({ sessionId, positionId })),
  });
  if (!eligible(evaluation.activity)) return 0;
  let until = 0;
  for (const choice of choices) {
    if (!eligible(evaluation.sessions.get(choice.sessionId))) continue;
    if (choice.positionId !== null && !eligible(evaluation.positions.get(choice.positionId)))
      continue;
    until = Math.max(until, choice.until);
  }
  if (
    until &&
    activity.requiresInsurance &&
    !(await insurance.isMemberInsuredForActivity(memberId, activity, tx))
  )
    return 0;
  return until;
}
