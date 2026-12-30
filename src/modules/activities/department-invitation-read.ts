import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import {
  activeInvitationStatuses,
  continuedInvitationSession,
  invitationReceiptSelect,
  invitedParticipationSelect,
  type InvitedParticipation,
} from './invitation-participation';

type Slot = {
  invitationId: string;
  sessionId: string | null;
  positionId: string | null;
  until: number;
};
export type DepartmentInvitationAccess = { readUntil: number; slots: Slot[] };
export type DepartmentInvitationReads = ReadonlyMap<string, DepartmentInvitationAccess>;

// 列表、详情及附件在同一快照内排除已有独立资格的活动。回执只核对已锁定的那次操作，
// 不把普通读取资格当作录取依据，也不能让另一张有效邀请代替旧回执。
export async function loadDepartmentInvitations(
  tx: Prisma.TransactionClient,
  actor: CurrentUserPayload,
  now: Date,
  query:
    | { independent: Prisma.ActivityWhereInput; activityFilter?: Prisma.ActivityWhereInput }
    | { activityId: string; operationKey: string },
): Promise<DepartmentInvitationReads> {
  const access = new Map<string, DepartmentInvitationAccess>();
  const memberId = actor.memberId;
  if (!memberId) return access;
  const scheduled = { statusCode: 'scheduled', deletedAt: null };
  const invitations = await tx.activityInvitation.findMany({
    where: {
      memberId,
      revokedAt: null,
      // 保留同活动、同操作的所有候选。发现不止一张对应的接受记录时仍拒绝。
      ...('operationKey' in query
        ? { activityId: query.activityId, operationKey: query.operationKey, statusCode: 'accepted' }
        : {}),
      member: {
        status: 'ACTIVE',
        deletedAt: null,
        users: { some: { id: actor.id, status: 'ACTIVE', deletedAt: null } },
      },
      activity: {
        statusCode: 'published',
        visibilityCode: 'department',
        deletedAt: null,
        ...('independent' in query
          ? {
              NOT: query.independent,
              // 和目录条件一致，避免其它活动的短时邀请干扰这一页。
              ...(query.activityFilter ? { AND: query.activityFilter } : {}),
            }
          : {}),
      },
      AND: [
        {
          OR: [
            {
              statusCode: 'pending',
              respondedAt: null,
              operationKey: null,
              requestHash: null,
              expiresAt: { gt: now },
            },
            {
              statusCode: 'accepted',
              respondedAt: { not: null },
              operationKey: { not: null },
              requestHash: { not: null },
            },
          ],
        },
        {
          OR: [
            { sessionId: null, positionId: null },
            { session: scheduled, OR: [{ positionId: null }, { position: { deletedAt: null } }] },
          ],
        },
      ],
    },
    select: {
      id: true,
      activityId: true,
      sessionId: true,
      positionId: true,
      statusCode: true,
      expiresAt: true,
      respondedAt: true,
      operationKey: true,
      requestHash: true,
    },
  });
  function grant(activityId: string, slot: Slot) {
    const entry = access.get(activityId) ?? { readUntil: 0, slots: [] };
    entry.slots.push(slot);
    entry.readUntil = Math.max(entry.readUntil, slot.until);
    access.set(activityId, entry);
  }
  const accepted = new Map<string, typeof invitations>();
  for (const invite of invitations) {
    if (invite.statusCode === 'pending') {
      grant(invite.activityId, {
        invitationId: invite.id,
        sessionId: invite.sessionId,
        positionId: invite.positionId,
        until: invite.expiresAt.getTime(),
      });
    } else if (invite.operationKey) {
      const group = accepted.get(invite.operationKey) ?? [];
      group.push(invite);
      accepted.set(invite.operationKey, group);
    }
  }
  if (!accepted.size) return access;

  // 正式报名修订的非空 requestKey 有唯一索引。不要从当前报名头来源猜是哪次接受。
  const keys = [...accepted.keys()];
  const receipts = await tx.activityRegistrationRevision.findMany({
    where: {
      requestKey: { in: keys },
      sourceCode: 'invitation',
      registration: { memberId, deletedAt: null, statusCode: { in: activeInvitationStatuses } },
    },
    select: invitationReceiptSelect,
  });
  if (!receipts.length) return access;
  const identities = await tx.activityParticipationIdentity.findMany({
    where: {
      memberId,
      registrationId: { in: receipts.map((row) => row.registrationId) },
      session: scheduled,
      currentStatusCode: { in: activeInvitationStatuses },
      revisions: {
        some: { sourceCode: 'invitation', requestKey: { in: keys }, statusCode: 'pending' },
      },
    },
    select: invitedParticipationSelect,
  });
  const byRegistration = new Map<string, InvitedParticipation[]>();
  for (const identity of identities) {
    const group = byRegistration.get(identity.registrationId) ?? [];
    group.push(identity);
    byRegistration.set(identity.registrationId, group);
  }
  for (const receipt of receipts) {
    if (!receipt.requestKey) continue;
    // 只有同一活动中的唯一对应才算数，另一活动的旧记录不应影响本页与详情的一致性。
    const matches = accepted
      .get(receipt.requestKey)
      ?.filter((candidate) => candidate.activityId === receipt.registration.activityId);
    if (matches?.length !== 1) continue;
    const [invite] = matches;
    for (const identity of byRegistration.get(receipt.registrationId) ?? []) {
      if (continuedInvitationSession(invite, receipt, identity)) {
        grant(invite.activityId, {
          invitationId: invite.id,
          sessionId: identity.sessionId,
          positionId: invite.positionId,
          until: Infinity,
        });
      }
    }
  }
  return access;
}

// 仅待接受的整场邀请与全部当前场次匹配。接受后逐场核对，不能自动获得后来加的场次。
export function invitedSessions<T extends { id: string; positions: { id: string }[] }>(
  sessions: T[],
  access: DepartmentInvitationAccess,
  now: number,
): T[] {
  const live = access.slots.filter((slot) => slot.until > now);
  if (live.some((slot) => slot.sessionId === null)) return sessions;
  return sessions.flatMap((session) => {
    const slots = live.filter((slot) => slot.sessionId === session.id);
    if (!slots.length) return [];
    if (slots.some((slot) => slot.positionId === null)) return [session];
    const positions = session.positions.filter((p) =>
      slots.some((slot) => slot.positionId === p.id),
    );
    return positions.length ? [{ ...session, positions }] : [];
  });
}
