import { Injectable } from '@nestjs/common';
import { BizCode, type BizCodeEntry } from '../../common/exceptions/biz-code.constant';

export type ActivityParticipationDecision =
  | { allowed: true }
  | { allowed: false; biz: BizCodeEntry };

export interface ActivityParticipationSnapshot {
  statusCode: string;
  isPublicRegistration: boolean;
  registrationModeCode: string | null;
  registrationDeadline: Date | null;
  endAt: Date;
}

type SelfRegistrationSnapshot = ActivityParticipationSnapshot & { visibilityCode: string | null };

// 邀请赋予查看和按范围接邀的资格，不能解锁整场自报。兼容未设置方式的旧活动。
export function allowsPublicApplication(
  activity: Pick<
    SelfRegistrationSnapshot,
    'isPublicRegistration' | 'registrationModeCode' | 'visibilityCode'
  >,
): boolean {
  return (
    activity.visibilityCode !== 'invitation' &&
    activity.isPublicRegistration &&
    (activity.registrationModeCode == null || activity.registrationModeCode === 'open_apply')
  );
}

@Injectable()
export class ActivityParticipationPolicy {
  canRegisterSelf(
    activity: SelfRegistrationSnapshot,
    now: Date = new Date(),
  ): ActivityParticipationDecision {
    return this.canRecruit(activity, now, allowsPublicApplication(activity));
  }

  canRegisterByInvitation(
    activity: ActivityParticipationSnapshot,
    now: Date = new Date(),
  ): ActivityParticipationDecision {
    return this.canRecruit(activity, now, activity.registrationModeCode !== 'paused');
  }

  private canRecruit(
    activity: ActivityParticipationSnapshot,
    now: Date,
    registrationEnabled: boolean,
  ): ActivityParticipationDecision {
    const statusDecision = this.canRegisterByStatus(activity.statusCode);
    if (!statusDecision.allowed) return statusDecision;
    // 关闭公开报名不等于暂停。邀请沿用原范围，明确暂停则两种入口一起关闭。
    if (!registrationEnabled) {
      return { allowed: false, biz: BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION };
    }
    return this.canRegisterByTime(activity, now);
  }

  canRegisterByAdmin(
    activity: ActivityParticipationSnapshot,
    now: Date = new Date(),
  ): ActivityParticipationDecision {
    const statusDecision = this.canRegisterByStatus(activity.statusCode);
    if (!statusDecision.allowed) return statusDecision;
    return this.canRegisterByTime(activity, now);
  }

  canApprove(
    activity: Pick<ActivityParticipationSnapshot, 'statusCode' | 'endAt'>,
    now: Date = new Date(),
  ): ActivityParticipationDecision {
    if (activity.statusCode !== 'published') {
      return {
        allowed: false,
        biz:
          activity.statusCode === 'cancelled' || activity.statusCode === 'completed'
            ? BizCode.ACTIVITY_ENDED_OR_CANCELLED_APPROVE_FORBIDDEN
            : BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN,
      };
    }
    if (now.getTime() > activity.endAt.getTime()) {
      return { allowed: false, biz: BizCode.ACTIVITY_ENDED_OR_CANCELLED_APPROVE_FORBIDDEN };
    }
    return { allowed: true };
  }

  private canRegisterByStatus(statusCode: string): ActivityParticipationDecision {
    if (statusCode === 'published') return { allowed: true };
    return {
      allowed: false,
      biz:
        statusCode === 'cancelled'
          ? BizCode.ACTIVITY_CANCELLED_REGISTRATION_FORBIDDEN
          : BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN,
    };
  }

  private canRegisterByTime(
    activity: Pick<ActivityParticipationSnapshot, 'registrationDeadline' | 'endAt'>,
    now: Date,
  ): ActivityParticipationDecision {
    if (
      activity.registrationDeadline !== null &&
      now.getTime() > activity.registrationDeadline.getTime()
    ) {
      return { allowed: false, biz: BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED };
    }
    if (now.getTime() > activity.endAt.getTime()) {
      return { allowed: false, biz: BizCode.ACTIVITY_ENDED_REGISTRATION_FORBIDDEN };
    }
    return { allowed: true };
  }
}
