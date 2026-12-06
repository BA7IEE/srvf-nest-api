import { punchAvailability } from './attendance-punch-availability';

const time = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 0, minutes));
const base = {
  now: time(20),
  checkedInAt: null,
  workflowWritable: true,
  registrationEligible: true,
  activityStatus: 'published',
  activityDeleted: false,
  sessionStatus: 'scheduled',
  checkInOpenAt: time(10),
  checkInCloseAt: time(30),
  checkOutOpenAt: time(10),
  checkOutCloseAt: time(80),
  terminationCheckOutDeadline: null,
};

describe('punchAvailability', () => {
  it('uses inclusive window endpoints and detects reopening on a fresh read', () => {
    expect(punchAvailability({ ...base, now: time(9) }).status).toBe('not_started');
    expect(punchAvailability({ ...base, now: time(10) }).status).toBe('open');
    expect(punchAvailability({ ...base, now: time(30) }).status).toBe('open');
    expect(punchAvailability({ ...base, now: time(31) }).status).toBe('closed');
    expect(punchAvailability({ ...base, now: time(31), checkInCloseAt: time(40) }).status).toBe(
      'open',
    );
  });
  it('uses both the checkout window and minimum duration', () => {
    const present = { ...base, checkedInAt: time(20) };
    expect(punchAvailability({ ...present, now: time(49) })).toMatchObject({
      action: 'check_out',
      status: 'not_started',
      reason: 'minimum_duration',
      opensAt: time(50),
    });
    expect(punchAvailability({ ...present, now: time(50) }).status).toBe('open');
    expect(punchAvailability({ ...present, now: time(81) }).status).toBe('closed');
    expect(punchAvailability({ ...present, checkOutCloseAt: time(49) }).reason).toBe(
      'no_valid_window',
    );
  });
  it('honours termination and its separate checkout deadline', () => {
    expect(punchAvailability({ ...base, activityStatus: 'terminated' }).reason).toBe(
      'activity_unavailable',
    );
    const present = {
      ...base,
      now: time(51),
      checkedInAt: time(20),
      activityStatus: 'terminated',
      terminationCheckOutDeadline: time(55),
    };
    expect(punchAvailability(present).status).toBe('open');
    expect(punchAvailability({ ...present, now: time(56) }).status).toBe('closed');
  });
  it('does not offer unavailable writes or unqualified check-in', () => {
    expect(punchAvailability({ ...base, workflowWritable: false }).reason).toBe(
      'workflow_unavailable',
    );
    expect(punchAvailability({ ...base, sessionStatus: 'cancelled' }).reason).toBe(
      'session_unavailable',
    );
    expect(punchAvailability({ ...base, registrationEligible: false }).reason).toBe(
      'registration_ineligible',
    );
    expect(
      punchAvailability({ ...base, registrationEligible: false, checkedInAt: time(-20) }).status,
    ).toBe('open');
  });
});
