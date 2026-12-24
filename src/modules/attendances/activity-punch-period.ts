export const punchSessionTimeSelect = {
  startAt: true,
  endAt: true,
  terminationCheckOutDeadline: true,
  activity: { select: { startAt: true, endAt: true } },
} as const;

export type PunchSession = {
  startAt: Date;
  endAt: Date;
  terminationCheckOutDeadline: Date | null;
  activity: { startAt: Date; endAt: Date };
};

// 以本场起止为准。若改期后活动范围更窄，或提前中止，原窗口只能缩短。
export function activityPunchPeriod(session: PunchSession, action: 'check_in' | 'check_out') {
  const { startAt, endAt, activity, terminationCheckOutDeadline } = session;
  const opensAt = startAt > activity.startAt ? startAt : activity.startAt;
  let closesAt = endAt < activity.endAt ? endAt : activity.endAt;
  if (
    action === 'check_out' &&
    terminationCheckOutDeadline &&
    terminationCheckOutDeadline < closesAt
  ) {
    closesAt = terminationCheckOutDeadline;
  }
  return { opensAt, closesAt };
}
