import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import {
  ensureInitialPublishable,
  ensureProposalInvariants,
} from './activity-publish-review-access';

describe('进行中发布与报名截止', () => {
  const at = (hour: number, ms = 0) => new Date(Date.UTC(2099, 8, 1, hour - 8, 0, 0, ms));
  const draft = {
    statusCode: 'draft',
    startAt: at(9),
    endAt: at(17),
    registrationDeadline: at(12),
    capacity: null,
    activityPositions: [],
  };
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(at(10));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('开场后仍可送审，批准时重新判断，不能改写冻结的截止时间', () => {
    const frozen = Object.freeze(draft);
    ensureInitialPublishable(frozen);
    jest.setSystemTime(at(12));
    ensureInitialPublishable(frozen);
    jest.setSystemTime(at(12, 1));
    expect(() => ensureInitialPublishable(frozen)).toThrow(
      new BizException(BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED),
    );
    ensureProposalInvariants(frozen);
    expect(frozen.registrationDeadline).toEqual(at(12));
  });

  it('空截止和结束同刻的截止都不能在结束时初发', () => {
    for (const registrationDeadline of [null, at(17)]) {
      const value = { ...draft, registrationDeadline };
      jest.setSystemTime(at(17, -1));
      ensureInitialPublishable(value);
      ensureProposalInvariants(value);
      jest.setSystemTime(at(17));
      expect(() => ensureInitialPublishable(value)).toThrow(
        new BizException(BizCode.ACTIVITY_STATUS_INVALID),
      );
    }
  });

  it('缩短到截止前或超过结束一毫秒，初发与提案均拒绝', () => {
    for (const value of [
      { ...draft, endAt: at(11) },
      { ...draft, registrationDeadline: at(17, 1) },
    ]) {
      for (const check of [ensureInitialPublishable, ensureProposalInvariants]) {
        expect(() => check(value)).toThrow(
          new BizException(BizCode.ACTIVITY_REGISTRATION_DEADLINE_INVALID),
        );
      }
    }
  });
});
