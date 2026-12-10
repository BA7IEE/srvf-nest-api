export function activityPunchPeriod(
  activity: { startAt: Date; endAt: Date },
  action: 'check_in' | 'check_out',
  terminationDeadline: Date | null = null,
) {
  const endAt =
    action === 'check_out' && terminationDeadline && terminationDeadline < activity.endAt
      ? terminationDeadline
      : activity.endAt;
  return { opensAt: activity.startAt, closesAt: endAt };
}
