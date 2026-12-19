import { Prisma } from '@prisma/client';
import { ContributionCalculator } from './contribution-calculator';
import { v6Scope } from './contribution-v6';

const hour = 3_600_000;
const morning = new Date('2026-10-02T00:00:00.000Z').getTime();

function participation(id: string, role: string, hours: number, start = 0, memberId = 'one') {
  return {
    roleCode: role,
    serviceHours: Math.round(hours * 100) / 100,
    participation: {
      memberId,
      identityId: id,
      spans: [
        {
          startAt: new Date(morning + start * hour),
          endAt: new Date(morning + start * hour + Math.round(hours * hour)),
        },
      ],
    },
  };
}
function rule(attendanceRoleCode: string, below: number, above?: number) {
  return {
    attendanceRoleCode,
    durationThreshold: above === undefined ? null : new Prisma.Decimal(6),
    pointsBelow: new Prisma.Decimal(below),
    pointsAbove: above === undefined ? null : new Prisma.Decimal(above),
  };
}
function evaluate(
  type: string,
  rules: ReturnType<typeof rule>[],
  items: ReturnType<typeof participation>[],
) {
  const tx = {
    contributionRule: { findMany: jest.fn().mockResolvedValue(rules) },
  } as unknown as Prisma.TransactionClient;
  return new ContributionCalculator().applyContributionRulePrefill(items, type, tx);
}
describe('V6 预填按活动、实际角色和北京自然日合算', () => {
  it.each([
    ['rescue', 'back_command', true, 'rear', 'rear'],
    ['support', 'member', true, 'day', null],
    ['outreach', 'member', true, 'day', null],
    ['training', 'member', false, 'day', 'trainee'],
    ['training', 'coach', false, 'day', 'teacher'],
    ['training', 'assistant', false, 'day', 'staff'],
    ['exchange', 'member', true, 'day', 'exchange'],
    ['joint_drill', 'member', false, 'day', 'drill'],
    ['duty_rotation', 'member', false, 'day', null],
    ['duty_rotation', 'info', true, 'once', null],
    ['logistics', 'member', false, 'day', null],
    ['other', 'member', false, 'day', null],
  ] as const)('创建页可选父类 %s/%s 的合算口径和分类限额', (type, role, flat, basis, limit) => {
    expect(v6Scope(type, role, flat)).toEqual({ basis, limit });
  });

  it.each([
    ['rescue_mission', 'front_command', 1.5, null, 1.5],
    ['assistance', 'front_command', 1, null, 1],
    ['assembled_no_action', 'member', 0.5, null, 0.5],
    ['event_support', 'member', 1, null, 1],
    ['external_lecture', 'instructor', 1, null, 1],
    ['external_training', 'assistant', 0.5, 1, 1],
    ['team_training', 'coach', 1, 1.5, 1.5],
    ['external_course', 'member', 0.5, 1, 1],
    ['competition_exchange', 'member', 1, null, 1],
    ['external_joint_drill', 'member', 0.5, 1, 1],
    ['futian_ustation', 'member', 0.5, 1, 1],
    ['daily_supplies', 'member', 0.5, 1, 1],
    ['general_meeting', 'member', 0.5, 1, 1],
  ] as const)(
    '%s/%s 先合并再判档，0.01 小时显示精度不影响原判据',
    async (type, role, below, above, expected) => {
      const scores = await evaluate(
        type,
        [rule(role, below, above ?? undefined)],
        [
          participation('pm', role, 3 + 1 / 3600, 4),
          participation('am', role, 3),
          participation('another', role, 6, 0, 'another'),
        ],
      );
      expect(scores.map((row) => row.contributionPoints)).toEqual([0, expected, below]);
      expect(scores.every((row) => row.hasEffectiveRule)).toBe(true);
    },
  );
  it.each([
    ['rescue_mission', 2, 0.5],
    ['disaster_relief', 6, 0.5],
    ['assistance', 7, 0.5],
    ['rescue_mission', 12 - 1 / 3600, 0.5],
    ['disaster_relief', 12, 1],
    ['rescue_mission', 18, 1.5],
  ] as const)('后方 %s %s 小时累计，分数不因拆场或跨日重复起算', async (type, hours, expected) => {
    const scores = await evaluate(
      type,
      [rule('back_command', 0.5)],
      [
        participation('one', 'back_command', 1, 14),
        participation('two', 'back_command', hours - 1, 16),
      ],
    );
    expect(scores.map((row) => row.contributionPoints)).toEqual([0.5, expected - 0.5]);
    expect(scores[0].breakdown?.limit).toBe('rear');
  });
  it('不计分培训只给已配置学员零分，教练按其岗位，缺规则角色仍能识别', async () => {
    const scores = await evaluate(
      'no_contribution_training',
      [rule('member', 0), rule('coach', 1, 1.5)],
      ['member', 'coach', 'assistant'].map((role) => participation(role, role, 8, 0, role)),
    );
    expect(
      scores.map((r) => [r.hasEffectiveRule, r.contributionPoints, r.breakdown?.limit]),
    ).toEqual([
      [true, 0, 'trainee'],
      [true, 1.5, 'teacher'],
      [false, 0, undefined],
    ]);
  });
  it('同一人的同场重叠区间不重复算满 6 小时，人员互不影响', async () => {
    const scores = await evaluate(
      'team_training',
      [rule('member', 0.5, 1)],
      [
        participation('am', 'member', 4),
        participation('pm', 'member', 4, 2),
        participation('someone', 'member', 7, 0, 'two'),
      ],
    );
    expect(scores.map((row) => row.contributionPoints)).toEqual([0.5, 0, 1]);
  });
  it('线上轮值按次，线下按日；不从名称或定位猜测', async () => {
    const scores = await evaluate(
      'department_duty',
      [rule('info', 0.5), rule('member', 0.5, 1)],
      [participation('online', 'info', 9, 15), participation('offline', 'member', 9, 15, 'two')],
    );
    expect(scores.map((row) => row.contributionPoints)).toEqual([0.5, 1.5]);
    expect(scores[1].breakdown?.days.map((day) => day.hundredths)).toEqual([50, 100]);
  });
  it('零时长不凭固定档产生正分，跨午夜端点不增加下一天', async () => {
    const scores = await evaluate(
      'event_support',
      [rule('member', 1)],
      [participation('zero', 'member', 0), participation('midnight', 'member', 1, 15)],
    );
    expect(scores.map((r) => [r.contributionPoints, r.breakdown?.days.length])).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });
  it('保留自定义类型原配置，不按名称包含 training 就套用', async () => {
    expect(v6Scope('custom_training', 'member', true)).toBeUndefined();
    const scores = await evaluate(
      'custom_training',
      [rule('member', 1.7)],
      [participation('am', 'member', 2), participation('pm', 'member', 2, 4)],
    );
    expect(scores.map((r) => r.contributionPoints)).toEqual([1.7, 1.7]);
  });
});
