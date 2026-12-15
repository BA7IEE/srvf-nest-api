import type { Prisma } from '@prisma/client';

interface Period {
  startAt: Date | string;
  endAt: Date | string;
}
interface Session extends Period {
  sessionId: string | null;
  statusCode: string;
}
interface Schedule {
  activity: Period;
  sessions: readonly Session[];
}

export function periodChanged(before: Period, after: Period): boolean {
  return (
    new Date(before.startAt).getTime() !== new Date(after.startAt).getTime() ||
    new Date(before.endAt).getTime() !== new Date(after.endAt).getTime()
  );
}

// 审核变更也可能仅改正文、地点或岗位。整场改期沿用活动名册，
// 只有部分场次改期时，企微只覆盖这些场次仍在册的人。取消场次有自己的事件。
export async function rescheduledRecipients(
  tx: Prisma.TransactionClient,
  activityId: string,
  proposal: Schedule & { base: Schedule },
): Promise<'all' | ReadonlySet<string>> {
  if (periodChanged(proposal.base.activity, proposal.activity)) return 'all';
  const old = new Map(proposal.base.sessions.map((s) => [s.sessionId, s]));
  const changed: string[] = [];
  for (const session of proposal.sessions) {
    if (!session.sessionId || session.statusCode === 'cancelled') continue;
    const previous = old.get(session.sessionId);
    if (previous && previous.statusCode !== 'cancelled' && periodChanged(previous, session))
      changed.push(session.sessionId);
  }
  if (!changed.length) return new Set<string>();
  const affected = await tx.activityParticipationIdentity.findMany({
    where: {
      activityId,
      sessionId: { in: changed },
      currentStatusCode: { in: ['pending', 'waitlisted', 'pass', 'attended', 'settled'] },
    },
    select: { memberId: true },
  });
  return new Set(affected.map((row) => row.memberId));
}
