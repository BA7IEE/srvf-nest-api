import {
  ACTIVITY_PHASE_ENDED,
  ACTIVITY_PHASE_ONGOING,
  ACTIVITY_PHASE_UPCOMING,
  deriveActivityPhase,
  hasActivityStarted,
} from './activity-phase';

describe('退报和自动递补的截止时刻', () => {
  const startAt = new Date('2099-06-01T09:00:00+08:00');
  const before = new Date(startAt.getTime() - 1);

  it('活动开始前最后一毫秒仍开放，开始时立即关闭', () => {
    const activity = { statusCode: 'published', startAt };
    expect(hasActivityStarted(activity, before)).toBe(false);
    expect(hasActivityStarted(activity, startAt)).toBe(true);
    expect(hasActivityStarted(activity, new Date(startAt.getTime() + 1))).toBe(true);
  });

  it.each(['terminated', 'completed'])('活动 %s 后不会因计划时间变化重新开放', (statusCode) => {
    expect(hasActivityStarted({ startAt, statusCode }, before)).toBe(true);
  });
});

describe('deriveActivityPhase', () => {
  const startAt = new Date('2026-07-15T10:00:00.000Z');
  const endAt = new Date('2026-07-15T12:00:00.000Z');

  it.each([
    ['before start', new Date('2026-07-15T09:59:59.999Z'), ACTIVITY_PHASE_UPCOMING],
    ['at start', startAt, ACTIVITY_PHASE_ONGOING],
    ['at end', endAt, ACTIVITY_PHASE_ONGOING],
    ['after end', new Date('2026-07-15T12:00:00.001Z'), ACTIVITY_PHASE_ENDED],
  ])('%s → %s', (_label, now, expected) => {
    expect(deriveActivityPhase(startAt, endAt, now)).toBe(expected);
  });
});
