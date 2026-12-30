import { BizCode } from '../../common/exceptions/biz-code.constant';
import { ActivityParticipationPolicy } from './activity-participation-policy';

const NOW = new Date('2026-07-15T12:00:00.000Z');
const FUTURE = new Date('2026-07-16T12:00:00.000Z');
const PAST = new Date('2026-07-14T12:00:00.000Z');

describe('ActivityParticipationPolicy', () => {
  const policy = new ActivityParticipationPolicy();
  const published = {
    statusCode: 'published',
    isPublicRegistration: true,
    registrationModeCode: null,
    visibilityCode: null,
    registrationDeadline: FUTURE,
    endAt: FUTURE,
  };

  it('canRegisterSelf: published + public + within time allows; invite-only rejects', () => {
    expect(policy.canRegisterSelf(published, NOW)).toEqual({ allowed: true });
    expect(policy.canRegisterSelf({ ...published, isPublicRegistration: false }, NOW)).toEqual({
      allowed: false,
      biz: BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION,
    });
  });

  it.each([null, 'open_apply'])(
    '仅受邀可见且旧方式为 %s 时只限制自报，仍能接邀和安排',
    (registrationModeCode) => {
      const activity = { ...published, visibilityCode: 'invitation', registrationModeCode };
      expect(policy.canRegisterSelf(activity, NOW)).toEqual({
        allowed: false,
        biz: BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION,
      });
      expect(policy.canRegisterByInvitation(activity, NOW)).toEqual({ allowed: true });
      expect(policy.canRegisterByAdmin(activity, NOW)).toEqual({ allowed: true });
      for (const visibilityCode of [null, 'internal', 'department']) {
        expect(policy.canRegisterSelf({ ...activity, visibilityCode }, NOW)).toEqual({
          allowed: true,
        });
      }
    },
  );

  it.each(['invitation_only', 'admin_only'])(
    '%s 不因旧公开开关开放自报，接邀和安排仍可办',
    (registrationModeCode) => {
      const activity = { ...published, registrationModeCode };
      expect(policy.canRegisterSelf(activity, NOW)).toEqual({
        allowed: false,
        biz: BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION,
      });
      expect(policy.canRegisterByInvitation(activity, NOW)).toEqual({ allowed: true });
      expect(policy.canRegisterByAdmin(activity, NOW)).toEqual({ allowed: true });
    },
  );

  it.each([true, false])(
    '明确暂停时拒绝自助，管理代报和原申请审核不变，公开标记 %s',
    (isPublicRegistration) => {
      const paused = { ...published, isPublicRegistration, registrationModeCode: 'paused' };
      expect(policy.canRegisterSelf(paused, NOW)).toEqual({
        allowed: false,
        biz: BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION,
      });
      expect(policy.canRegisterByAdmin(paused, NOW)).toEqual({ allowed: true });
      const existing = { ...paused, registrationDeadline: PAST };
      expect(policy.canApprove(existing, NOW)).toEqual({ allowed: true });
    },
  );

  it('canRegisterByAdmin: invite-only still allows; draft rejects', () => {
    expect(policy.canRegisterByAdmin({ ...published, isPublicRegistration: false }, NOW)).toEqual({
      allowed: true,
    });
    expect(policy.canRegisterByAdmin({ ...published, statusCode: 'draft' }, NOW)).toEqual({
      allowed: false,
      biz: BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN,
    });
  });

  it('registration deadline/end gates and approve end gate use one policy', () => {
    expect(policy.canRegisterSelf({ ...published, registrationDeadline: PAST }, NOW)).toEqual({
      allowed: false,
      biz: BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED,
    });
    expect(policy.canRegisterByAdmin({ ...published, endAt: PAST }, NOW)).toEqual({
      allowed: false,
      biz: BizCode.ACTIVITY_ENDED_REGISTRATION_FORBIDDEN,
    });
    expect(policy.canApprove({ statusCode: 'published', endAt: PAST }, NOW)).toEqual({
      allowed: false,
      biz: BizCode.ACTIVITY_ENDED_OR_CANCELLED_APPROVE_FORBIDDEN,
    });
  });

  it('取消后的活动不能再受理自助或后台报名', () => {
    const cancelled = { ...published, statusCode: 'cancelled' };
    for (const decision of [
      policy.canRegisterSelf(cancelled, NOW),
      policy.canRegisterByAdmin(cancelled, NOW),
    ]) {
      expect(decision).toEqual({
        allowed: false,
        biz: BizCode.ACTIVITY_CANCELLED_REGISTRATION_FORBIDDEN,
      });
    }
  });
});
