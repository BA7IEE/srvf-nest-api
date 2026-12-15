import { readV6LedgerBasis } from './contribution-v6-ledger';
import { allocateDailyCredit, splitRecognizedIntoDays } from './ledger-day-allocation';

const first = Date.parse('2026-10-02T00:00:00Z');
const second = Date.parse('2026-10-03T00:00:00Z');
const start = new Date('2026-10-02T14:00:00Z');
const end = new Date('2026-10-02T17:00:00Z');
const day1 = { date: first, milliseconds: 7_200_000, hundredths: 100 };
const day2 = { date: second, milliseconds: 3_600_000, hundredths: 100 };
const source = {
  stableOrderKey: 'a',
  spans: [{ startAt: start, endAt: end }],
  recognizedServiceHours: 3,
  recognizedContributionPoints: 2,
  v6: readV6LedgerBasis({ contributionV6: { limit: null, days: [day1, day2] } }),
};

describe('V6 分类限额与认定后的分日入账', () => {
  it('不按两天工时比例把 1+1 分错误分成 1.33+0.67', () => {
    expect(splitRecognizedIntoDays(source)).toMatchObject({
      rows: [
        { ledgerDate: new Date(first), serviceHours: 2, recognizedPoints: 1 },
        { ledgerDate: new Date(second), serviceHours: 1, recognizedPoints: 1 },
      ],
    });
  });
  it('核定改分、后续更正均守恒，只在需要时重分配', () => {
    expect(splitRecognizedIntoDays({ ...source, recognizedContributionPoints: 1.5 })).toMatchObject(
      { rows: [{ recognizedPoints: 1 }, { recognizedPoints: 0.5 }] },
    );
    const changed = [{ startAt: start, endAt: new Date('2026-10-02T19:00:00Z') }];
    expect(splitRecognizedIntoDays({ ...source, spans: changed })).toMatchObject({
      rows: [{ recognizedPoints: 0.8 }, { recognizedPoints: 1.2 }],
    });
    expect(splitRecognizedIntoDays({ ...source, recognizedContributionPoints: 0 })).toMatchObject({
      rows: [{ recognizedPoints: 0 }, { recognizedPoints: 0 }],
    });
  });
  it('日期重复、分值无效和未知分类都拒绝，不丢弃合法分类或其他业务的标记', () => {
    expect(readV6LedgerBasis({ other: true })).toBeUndefined();
    expect(readV6LedgerBasis({ contributionV6: { limit: 'teacher' } })).toEqual({
      limit: 'teacher',
    });
    for (const value of [
      { limit: 'unknown' },
      { limit: 'trainee', days: [day1, day1] },
      { limit: 'rear', days: [{ ...day1, hundredths: -1 }] },
    ])
      expect(() => readV6LedgerBasis({ contributionV6: value })).toThrow();
  });
  it.each([
    ['teacher', 1.5],
    ['trainee', 1],
    ['staff', 1],
    ['drill', 1],
    ['rear', 1],
    ['exchange', 1],
  ] as const)('%s 同类稳定分配、其他类别不占其限额，总计不突破 3 分', (limit, cap) => {
    const rows = [
      { recognizedPoints: 1.6, sequenceStartAt: end, stableOrderKey: 'b', limit },
      { recognizedPoints: 0.2, sequenceStartAt: start, stableOrderKey: 'a', limit },
      { recognizedPoints: 2.8, sequenceStartAt: end, stableOrderKey: 'c', limit: null },
    ];
    const prior = new Map([[limit, 20]]);
    const result = allocateDailyCredit(rows, 0.2, prior);
    expect(result.map((r) => r.creditedPoints)).toEqual([cap - 0.4, 0.2, 3 - cap]);
    expect(
      result.map((row) => Math.round((row.creditedPoints + row.cappedOutPoints) * 100)),
    ).toEqual([160, 20, 280]);
    expect(prior.get(limit)).toBe(20);
  });
});
