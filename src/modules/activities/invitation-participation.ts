import { isDeepStrictEqual } from 'node:util';
import type { ActivityInvitation, Prisma } from '@prisma/client';

// 证明的是这一次接邀新取得的场次。报名头、分场身份和一次操作的各场修订都可能复用。
export type AcceptedInvitation = Pick<
  ActivityInvitation,
  | 'activityId'
  | 'sessionId'
  | 'positionId'
  | 'operationKey'
  | 'requestHash'
  | 'respondedAt'
  | 'expiresAt'
>;

export const invitationReceiptSelect = {
  registrationId: true,
  revision: true,
  requestKey: true,
  requestHash: true,
  submittedAt: true,
  submittedByUserId: true,
  registration: { select: { activityId: true, currentRevision: true } },
} as const satisfies Prisma.ActivityRegistrationRevisionSelect;

export const invitedParticipationSelect = {
  registrationId: true,
  sessionId: true,
  currentRevision: true,
  currentStatusCode: true,
  currentPositionId: true,
  revisions: {
    orderBy: { revision: 'asc' },
    select: {
      revision: true,
      sourceCode: true,
      statusCode: true,
      positionId: true,
      preferenceSnapshot: true,
      requestKey: true,
      requestHash: true,
      createdByUserId: true,
      effectiveAt: true,
    },
  },
} as const satisfies Prisma.ActivityParticipationIdentitySelect;

export type InvitationReceipt = Prisma.ActivityRegistrationRevisionGetPayload<{
  select: typeof invitationReceiptSelect;
}>;
export type InvitedParticipation = Prisma.ActivityParticipationIdentityGetPayload<{
  select: typeof invitedParticipationSelect;
}>;

export const activeInvitationStatuses = ['pending', 'waitlisted', 'pass'];

function matchesSelection(snapshot: Prisma.JsonValue, positionId: string | null): boolean {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return false;
  const positions = snapshot.positionIds;
  if (
    !Array.isArray(positions) ||
    !positions.every((id) => typeof id === 'string' && id.length > 0)
  )
    return false;
  return positionId === null || (positions.length === 1 && positions[0] === positionId);
}

export function continuedInvitationSession(
  invite: AcceptedInvitation,
  receipt: InvitationReceipt,
  identity: InvitedParticipation,
): boolean {
  const { operationKey, requestHash, respondedAt, sessionId, positionId } = invite;
  if (
    !operationKey ||
    !requestHash ||
    !/^[0-9a-f]{64}$/.test(requestHash) ||
    !respondedAt ||
    respondedAt >= invite.expiresAt ||
    receipt.requestKey !== operationKey ||
    receipt.requestHash !== requestHash ||
    receipt.submittedAt.getTime() !== respondedAt.getTime() ||
    !receipt.submittedByUserId ||
    receipt.registration.activityId !== invite.activityId ||
    receipt.revision < 1 ||
    receipt.revision > receipt.registration.currentRevision ||
    identity.registrationId !== receipt.registrationId ||
    (sessionId !== null && sessionId !== identity.sessionId) ||
    (positionId !== null && sessionId === null)
  )
    return false;

  // 同键还可写取消、候补或分配。只取本场唯一的原始 pending，不能把同次删除当成选择。
  const rows = identity.revisions;
  const pending = rows.filter(
    (row) => row.requestKey === operationKey && row.statusCode === 'pending',
  );
  const starts = pending.filter(
    (row) =>
      row.sourceCode === 'invitation' &&
      row.requestHash === requestHash &&
      row.createdByUserId === receipt.submittedByUserId &&
      row.effectiveAt.getTime() === respondedAt.getTime(),
  );
  const [first] = starts;
  if (
    starts.length !== 1 ||
    !first ||
    first.revision < 1 ||
    !matchesSelection(first.preferenceSnapshot, positionId)
  )
    return false;

  const index = rows.indexOf(first);
  // 同键再次待审只认紧接本次接邀的候补恢复。其他重复、断链或换岗仍拒绝。
  if (pending.length > 1) {
    const wait = rows[index + 1];
    const restored = rows[index + 2];
    if (
      pending.length !== 2 ||
      !wait ||
      !restored ||
      wait.statusCode !== 'waitlisted' ||
      wait.createdByUserId !== receipt.submittedByUserId ||
      wait.effectiveAt.getTime() !== respondedAt.getTime() ||
      restored.statusCode !== 'pending' ||
      !restored.createdByUserId ||
      restored.effectiveAt < respondedAt ||
      restored.positionId !== wait.positionId ||
      ![wait, restored].every(
        (row) =>
          row.sourceCode === 'invitation' &&
          row.requestKey === operationKey &&
          row.requestHash === requestHash &&
          isDeepStrictEqual(row.preferenceSnapshot, first.preferenceSnapshot),
      )
    )
      return false;
  }
  const prior = rows[index - 1];
  // 接整场时保留的旧申请同样会被写成 invitation，须确认前一版已经退出或被拒。
  if (
    first.revision !== 1 &&
    (!prior ||
      prior.revision !== first.revision - 1 ||
      (prior.statusCode !== 'cancelled' && prior.statusCode !== 'rejected'))
  )
    return false;

  const last = rows.at(-1);
  if (
    !last ||
    last.revision !== identity.currentRevision ||
    last.statusCode !== identity.currentStatusCode ||
    (last.statusCode === 'pass' ? last.positionId : null) !== identity.currentPositionId
  )
    return false;
  for (let i = index; i < rows.length; i++) {
    const row = rows[i];
    if (
      !row ||
      row.revision !== first.revision + i - index ||
      !activeInvitationStatuses.includes(row.statusCode) ||
      !['self', 'admin', 'invitation'].includes(row.sourceCode) ||
      (positionId !== null &&
        row.statusCode === 'pending' &&
        !matchesSelection(row.preferenceSnapshot, positionId)) ||
      (positionId !== null && row.positionId !== null && row.positionId !== positionId)
    )
      return false;
  }
  return true;
}
