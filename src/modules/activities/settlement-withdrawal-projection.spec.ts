import { withdrawalProjection } from './settlement-withdrawal-projection';

describe('普通考勤撤回工作台标识', () => {
  const pending = {
    status: 'pending_first_review',
    submitted: { id: 'v2', statusCode: 'submitted', contributionRegimeCode: 'legacy' },
    ownerCanSubmit: true,
    receiptVersionId: null,
    source: 'ordinary',
  } as const;

  it.each(['classified', 'unknown', 'correction'] as const)(
    'legacy 的 %s 不可推定为普通',
    (source) => {
      expect(withdrawalProjection({ ...pending, source })).toStrictEqual({});
    },
  );

  it('移交、失权、旧回执和后续阶段不沿用待审标识', () => {
    expect(withdrawalProjection(pending)).toStrictEqual({ withdrawableVersionId: 'v2' });
    expect(withdrawalProjection({ ...pending, ownerCanSubmit: false })).toStrictEqual({});
    expect(withdrawalProjection({ ...pending, submitted: null })).toStrictEqual({});
    expect(withdrawalProjection({ ...pending, status: 'pending_final_review' })).toStrictEqual({});
    expect(withdrawalProjection({ ...pending, receiptVersionId: 'v2' })).toStrictEqual({});
    expect(
      withdrawalProjection({
        ...pending,
        submitted: { ...pending.submitted, contributionRegimeCode: 'policy_v1' },
      }),
    ).toStrictEqual({});
  });

  it('只有同轮撤回记录能解释作废，重新提交只显示新版本', () => {
    const after = {
      ...pending,
      status: 'drafting',
      submitted: { ...pending.submitted, statusCode: 'voided' },
    };
    expect(withdrawalProjection(after)).toStrictEqual({});
    expect(withdrawalProjection({ ...after, receiptVersionId: 'v1' })).toStrictEqual({});
    expect(withdrawalProjection({ ...after, receiptVersionId: 'v2' })).toStrictEqual({
      withdrawnVersionId: 'v2',
    });
    expect(
      withdrawalProjection({ ...pending, submitted: { ...pending.submitted, id: 'v3' } }),
    ).toStrictEqual({ withdrawableVersionId: 'v3' });
  });
});
