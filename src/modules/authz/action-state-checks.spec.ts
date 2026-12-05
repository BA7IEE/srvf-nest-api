import { ActivityRegistrationStateMachine } from '../activity-registrations/activity-registration-state-machine';
import { ActivityStateMachine } from '../activities/activity-state-machine';
import { buildActionStateChecks } from './action-state-checks';

// F3/C3(路线图 §4 C3 / D8;2026-07-04):action→状态机只读校验注册表单测。
// 只锁「注册面形状 + 每项与底层状态机 decide 的代表性对齐」;状态机自身的全矩阵行为
// 由各自的 *-state-machine.spec.ts characterization 锁定,此处不重复。

describe('buildActionStateChecks(action→状态机只读注册表)', () => {
  const checks = buildActionStateChecks({
    activity: new ActivityStateMachine(),
    activityRegistration: new ActivityRegistrationStateMachine(),
  });

  it('注册面 = 6 项(activity 3 + activity_registration 3),resourceType 对齐', () => {
    expect(checks.size).toBe(6);
    const byType = (t: string): string[] =>
      [...checks.entries()].filter(([, c]) => c.resourceType === t).map(([a]) => a);
    expect(byType('attendance_sheet')).toEqual([]);
    expect(byType('activity').sort()).toEqual(
      ['activity.cancel.record', 'activity.publish.record', 'activity.update.record'].sort(),
    );
    expect(byType('activity_registration').sort()).toEqual(
      [
        'activity-registration.approve.record',
        'activity-registration.cancel.record',
        'activity-registration.reject.record',
      ].sort(),
    );
  });

  it('activity:终态 update 入口可进（字段白名单由 service 判）；cancel 仅 draft|published；publish 仅 draft', () => {
    const update = checks.get('activity.update.record')!;
    expect(update.decide('published')).toBe(true);
    expect(update.decide('completed')).toBe(true);
    expect(update.decide('cancelled')).toBe(true);

    const publish = checks.get('activity.publish.record')!;
    expect(publish.decide('draft')).toBe(true);
    expect(publish.decide('published')).toBe(false);

    const cancel = checks.get('activity.cancel.record')!;
    expect(cancel.decide('draft')).toBe(true);
    expect(cancel.decide('published')).toBe(true);
    expect(cancel.decide('completed')).toBe(false);
    expect(cancel.decide('cancelled')).toBe(false);
  });

  it('activity_registration:approve/reject 仅 pending;cancel 允许 pending|pass', () => {
    const approve = checks.get('activity-registration.approve.record')!;
    expect(approve.decide('pending')).toBe(true);
    expect(approve.decide('pass')).toBe(false);

    const cancel = checks.get('activity-registration.cancel.record')!;
    expect(cancel.decide('pending')).toBe(true);
    expect(cancel.decide('pass')).toBe(true);
    expect(cancel.decide('reject')).toBe(false);
    expect(cancel.decide('cancelled')).toBe(false);
  });

  it('未注册 action 不在表内(注册表即全集;消费方对未注册项跳过状态层)', () => {
    expect(checks.has('activity.delete.record')).toBe(false);
    expect(checks.has('member.read.record')).toBe(false);
  });
});
