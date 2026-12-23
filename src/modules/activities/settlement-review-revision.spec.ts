import { Prisma } from '@prisma/client';
import { BizException } from '../../common/exceptions/biz.exception';
import { reviewChanges } from './settlement-review-revision';

describe('first review contribution changes', () => {
  const row = {
    participationIdentityId: 'person',
    resultCode: 'present',
    recognizedContributionPoints: new Prisma.Decimal('2.50'),
    calculatedContributionPoints: new Prisma.Decimal('2'),
    adjustmentReason: '原提交人核对',
  };
  const edit = {
    participationIdentityId: 'person',
    recognizedContributionPoints: 0,
    reason: ' 核对原始记录 ',
  };
  it('retains the original basis and recognizes an explicit zero', () => {
    expect(reviewChanges([row], [edit])).toEqual([
      {
        participationIdentityId: 'person',
        before: '2.50',
        after: '0.00',
        calculated: '2.00',
        originalAdjustmentReason: row.adjustmentReason,
        reason: '核对原始记录',
      },
    ]);
  });
  it.each([2.5, 0.001, -1, 1000, NaN, Infinity])(
    'rejects unchanged or invalid points %s',
    (points) => {
      expect(() =>
        reviewChanges([row], [{ ...edit, recognizedContributionPoints: points }]),
      ).toThrow(BizException);
    },
  );
  it('rejects missing reasons, duplicates, non-attendees and unknown identities', () => {
    for (const changes of [
      [],
      [edit, edit],
      [{ ...edit, reason: ' ' }],
      [{ ...edit, reason: 'a'.repeat(501) }],
      [{ ...edit, participationIdentityId: 'other' }],
    ])
      expect(() => reviewChanges([row], changes)).toThrow(BizException);
    expect(() => reviewChanges([{ ...row, resultCode: 'absent' }], [edit])).toThrow(BizException);
  });
});
