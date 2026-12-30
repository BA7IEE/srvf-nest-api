import { Prisma } from '@prisma/client';
import { ATTENDANCE_MESSAGES, BizCode } from '../../common/exceptions/biz-code.constant';
import { validateLegacySubmission } from './settlement-legacy-submission';

const at = (hour: number) => new Date(Date.UTC(2026, 11, 30, hour - 8));
const dec = (n: number) => new Prisma.Decimal(n);
function person(id: string, manual = false) {
  return {
    id,
    memberId: 'm-' + id,
    position: { attendanceRoleCode: 'member' },
    session: { startAt: at(19), endAt: at(26), lateGraceMinutes: 0, earlyLeaveThresholdMinutes: 0 },
    punchEvents: [21, 26].map((hour, i) => ({
      id: id + i,
      eventTypeCode: i ? 'check_out' : 'check_in',
      sourceCode: manual ? 'proxy' : 'staff_scan',
      occurredAt: at(hour),
      receivedAt: at(27),
      supersedesEventId: null,
      eventKey: manual && !i ? 'post-end:' + 'a'.repeat(64) + ':0:paper:in' : id + i,
      reason: manual && !i ? '【纸质表录入】对照' : null,
    })),
  };
}
function row(id: string, points = 2): Parameters<typeof validateLegacySubmission>[4][number] {
  return {
    participationIdentityId: id,
    resultCode: 'present',
    recognizedServiceHours: dec(5),
    calculatedServiceHours: dec(5),
    recognizedContributionPoints: dec(points),
    calculatedContributionPoints: dec(2),
    exceptionFlagsJson: null,
  };
}
function setup(
  people: ReturnType<typeof person>[],
  awards: { participationIdentityId: string; points: Prisma.Decimal }[] = [],
) {
  const read = jest.fn().mockResolvedValue(people);
  const proof = jest.fn<Promise<typeof awards>, unknown[]>().mockResolvedValue(awards);
  const rules = jest.fn().mockResolvedValue([
    {
      attendanceRoleCode: 'member',
      durationThreshold: null,
      pointsBelow: dec(2),
      pointsAbove: null,
    },
  ]);
  const tx = {
    activityParticipationIdentity: { findMany: read },
    contributionRule: { findMany: rules },
    $queryRaw: proof,
  } as unknown as Prisma.TransactionClient;
  return {
    read,
    proof,
    rules,
    check: (...items: ReturnType<typeof row>[]) =>
      validateLegacySubmission(
        tx,
        'activity',
        'run',
        { activityTypeCode: 'training', currentSubmittedVersion: 3 },
        items,
      ),
  };
}
describe('普通旧稿直接提交逐人核证', () => {
  it('同人当轮有效审核含零优先，不借相邻身份或无关版本的核分', async () => {
    const people = ['a', 'b', 'c'].map((id) => person(id));
    const { check, proof } = setup(people, [
      { participationIdentityId: 'a', points: dec(0) },
      { participationIdentityId: 'b', points: dec(3) },
    ]);
    await check(row('a', 0), row('b', 3), row('c'));
    expect(proof.mock.calls[0].slice(1, 4)).toEqual(['run', 'activity', 3]);
    await expect(check(row('a', 0), row('b', 3), row('c', 0))).rejects.toMatchObject({
      biz: ATTENDANCE_MESSAGES.refreshSettlement,
    });
    proof.mockResolvedValue([]);
    await expect(check(row('a', 0))).rejects.toMatchObject({
      biz: ATTENDANCE_MESSAGES.refreshSettlement,
    });
  });
  it('一千人纸表按岗位统一查一次规则，机算占位零不作核定', async () => {
    const people = Array.from({ length: 1000 }, (_, i) => person(String(i), true));
    const items = people.map(({ id }) => ({
      // 跨两个北京时间自然日，每日按规则两分。
      ...row(id, 4),
      calculatedServiceHours: dec(0),
      calculatedContributionPoints: dec(0),
    }));
    const { read, proof, rules, check } = setup(people);
    await check(...items);
    for (const call of [read, proof, rules]) expect(call).toHaveBeenCalledTimes(1);
    const item = items[0];
    await expect(check({ ...item, recognizedContributionPoints: dec(0) })).rejects.toMatchObject({
      biz: ATTENDANCE_MESSAGES.refreshSettlement,
    });
    await expect(check({ ...item, recognizedContributionPoints: dec(2) })).rejects.toMatchObject({
      biz: ATTENDANCE_MESSAGES.refreshSettlement,
    });
    rules.mockResolvedValue([]);
    await expect(check(item)).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_SUBMIT_MISSING_RULE,
    });
  });
  it('同日另一场已计分，本场冻结为零须有相符的日期和时段', async () => {
    const { check } = setup([person('a')]);
    const item = { ...row('a', 0), calculatedContributionPoints: dec(0) };
    await expect(check(item)).rejects.toMatchObject({ biz: ATTENDANCE_MESSAGES.refreshSettlement });
    await check({ ...item, exceptionFlagsJson: { contributionRuleResult: 'explicit_zero' } });
    const days = [
      { date: Date.UTC(2026, 11, 30), milliseconds: 10800000, hundredths: 0 },
      { date: Date.UTC(2026, 11, 31), milliseconds: 7200000, hundredths: 0 },
    ];
    const frozen = {
      ...item,
      exceptionFlagsJson: { contributionV6: { role: 'member', limit: 'trainee', days } },
    };
    await check(frozen);
    days[0].milliseconds--;
    await expect(check(frozen)).rejects.toMatchObject({
      biz: ATTENDANCE_MESSAGES.refreshSettlement,
    });
  });
  it.each(['absent', 'leave'])('未签退不能以 %s 清零，核对后确无打卡才允许', async (resultCode) => {
    const target = person('a');
    const { check } = setup([target]);
    const item = { ...row('a', 0), resultCode, recognizedServiceHours: dec(0) };
    await expect(check(item)).rejects.toMatchObject({ biz: ATTENDANCE_MESSAGES.correctPunch });
    target.punchEvents.pop();
    await expect(check(item)).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT,
    });
    target.punchEvents.pop();
    await check(item);
  });
});
