import { MIN_ATTENDANCE_DURATION_MS } from './official-attendance-segment';
import type { AppActivityPunchActionAvailabilityDto } from './dto/app/app-activity-punch.dto';

/** Time and known business-state eligibility only. The command rechecks QR, location and all state. */
export function punchAvailability(input: {
  now: Date;
  checkedInAt: Date | null;
  workflowWritable: boolean;
  registrationEligible: boolean;
  activityStatus: string;
  activityDeleted: boolean;
  sessionStatus: string;
  checkInOpenAt: Date;
  checkInCloseAt: Date;
  checkOutOpenAt: Date;
  checkOutCloseAt: Date;
  terminationCheckOutDeadline: Date | null;
}): AppActivityPunchActionAvailabilityDto {
  const action = input.checkedInAt ? 'check_out' : 'check_in';
  const minimum = input.checkedInAt
    ? new Date(input.checkedInAt.getTime() + MIN_ATTENDANCE_DURATION_MS)
    : null;
  const opensAt =
    minimum && minimum > input.checkOutOpenAt
      ? minimum
      : action === 'check_in'
        ? input.checkInOpenAt
        : input.checkOutOpenAt;
  const closesAt =
    action === 'check_in'
      ? input.checkInCloseAt
      : (input.terminationCheckOutDeadline ?? input.checkOutCloseAt);
  let reason: AppActivityPunchActionAvailabilityDto['reason'] = null;
  if (!input.workflowWritable) reason = 'workflow_unavailable';
  else if (
    input.activityDeleted ||
    !['published', 'terminated'].includes(input.activityStatus) ||
    (input.activityStatus === 'terminated' && action === 'check_in')
  )
    reason = 'activity_unavailable';
  else if (input.sessionStatus !== 'scheduled') reason = 'session_unavailable';
  else if (action === 'check_in' && !input.registrationEligible) reason = 'registration_ineligible';
  else if (opensAt > closesAt) reason = 'no_valid_window';
  if (reason) return { action, status: 'unavailable', opensAt, closesAt, reason };
  if (input.now < opensAt)
    return {
      action,
      status: 'not_started',
      opensAt,
      closesAt,
      reason: minimum && minimum > input.checkOutOpenAt ? 'minimum_duration' : 'before_window',
    };
  if (input.now > closesAt)
    return { action, status: 'closed', opensAt, closesAt, reason: 'window_closed' };
  return { action, status: 'open', opensAt, closesAt, reason: null };
}
