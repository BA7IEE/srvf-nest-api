import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { BEIJING_TIME_ZONE } from '../../common/datetime/date-only.util';

import {
  NOTIFICATION_CHANNEL_IN_APP,
  NOTIFICATION_DIRECTED_VISIBILITY,
  NOTIFICATION_TYPE_ACTIVITY_CHANGED,
  NOTIFICATION_TYPE_ACTIVITY_PUBLISHED,
  NOTIFICATION_TYPE_REGISTRATION_RESULT,
  OUTBOX_EVENT_SYSTEM_BROADCAST,
  OUTBOX_EVENT_TARGETED_NOTIFICATION,
  OUTBOX_PAYLOAD_VERSION,
} from '../notifications/notification.constants';
import { periodChanged } from './activity-notification-reschedule';
import {
  activityNoticeChannels,
  type ActivityNoticeChannels,
} from '../notifications/activity-notice-channels';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import {
  isFrozenCohort,
  type FrozenAudience,
  type FrozenRecipientCohort,
  type RecipientFreezeStamp,
} from './activity-recipient-freeze';

type PrismaTx = Prisma.TransactionClient;

interface ActivityScheduleSnapshot {
  startAt: Date;
  endAt: Date;
  location: string;
}

interface TargetedNotificationInput {
  channels: ActivityNoticeChannels;
  eventKey: string;
  aggregateType: string;
  aggregateId: string;
  memberId: string;
  notificationTypeCode: string;
  title: string;
  body: string;
  /** 冻结快照头。**必填** —— 少盖一次章就等于少冻结一个事件,不能是可选项。 */
  freeze: RecipientFreezeStamp;
}

// 仅格式化给队员阅读的文字。投递键和冻结的时间仍按原始时刻生成。
const noticeClock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BEIJING_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
function noticeTime(instant: Date): string {
  const parts = new Map(noticeClock.formatToParts(instant).map(({ type, value }) => [type, value]));
  const seconds = parts.get('second');
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')} ${parts.get('hour')}:${parts.get('minute')}${seconds === '00' ? '' : ':' + seconds}`;
}

@Injectable()
export class ActivityNotificationProducer {
  constructor(private readonly outbox: NotificationOutboxService) {}

  async enqueueEmergencyCall(
    tx: PrismaTx,
    input: {
      activityId: string;
      initiationId: string;
      title: string;
      startAt: Date;
      endAt: Date;
      coarseLocation: string;
      cohort: FrozenRecipientCohort;
    },
  ): Promise<void> {
    await this.outbox.enqueueMany(
      input.cohort.memberIds.map((memberId) => ({
        eventKey: `activity-emergency:${input.initiationId}:${memberId}`,
        eventType: OUTBOX_EVENT_TARGETED_NOTIFICATION,
        payloadVersion: OUTBOX_PAYLOAD_VERSION,
        aggregateType: 'activity',
        aggregateId: input.activityId,
        destinationType: 'member',
        destinationRef: memberId,
        payload: {
          recipientMemberId: memberId,
          notificationTypeCode: 'emergency',
          title: '紧急呼叫（非正式发布）',
          body: `「${input.title}」紧急呼叫，预计时间 ${noticeTime(input.startAt)} 至 ${noticeTime(input.endAt)}（北京时间），粗略地点 ${input.coarseLocation}。`,
          channels: [NOTIFICATION_CHANNEL_IN_APP],
          recipientFreeze: { ...input.cohort.stamp },
        },
      })),
      tx,
    );
  }

  // 普通发布也可能是部门定向。冻结结果决定投递方式，空名单不转广播。
  async enqueuePublished(
    tx: PrismaTx,
    input: {
      activityId: string;
      activityTitle: string;
      publishedAt: Date;
      startAt: Date;
      location: string;
      requiresInsurance: boolean;
      isPublicRegistration: boolean;
      audience: FrozenAudience;
    },
  ): Promise<void> {
    if (!input.isPublicRegistration) return;
    if (isFrozenCohort(input.audience)) {
      return this.enqueuePublishedWithAudienceTags(tx, { ...input, cohort: input.audience });
    }
    const insurance = input.requiresInsurance ? ' 本活动要求有效保险，请在报名前确认覆盖期。' : '';
    await this.outbox.enqueue(
      {
        eventKey: `activity-publish:${input.activityId}:${input.publishedAt.toISOString()}`,
        eventType: OUTBOX_EVENT_SYSTEM_BROADCAST,
        payloadVersion: OUTBOX_PAYLOAD_VERSION,
        payload: {
          notificationTypeCode: NOTIFICATION_TYPE_ACTIVITY_PUBLISHED,
          title: '新活动已发布',
          body: `「${input.activityTitle}」已发布，开始时间 ${noticeTime(input.startAt)}（北京时间），地点 ${input.location}。${insurance}`,
          visibilityCode: NOTIFICATION_DIRECTED_VISIBILITY,
          recipientFreeze: { ...input.audience.stamp },
        },
        aggregateType: 'activity',
        aggregateId: input.activityId,
        destinationType: 'visibility',
        destinationRef: NOTIFICATION_DIRECTED_VISIBILITY,
      },
      tx,
    );
  }

  // B7 定向发布：活动发布时把已锁定事务内的受众快照写成逐会员 durable intent，绝不回退为广播。
  async enqueuePublishedWithAudienceTags(
    tx: PrismaTx,
    input: {
      activityId: string;
      activityTitle: string;
      publishedAt: Date;
      startAt: Date;
      location: string;
      requiresInsurance: boolean;
      cohort: FrozenRecipientCohort;
    },
  ): Promise<void> {
    if (input.cohort.memberIds.length === 0) return;
    const insurance = input.requiresInsurance ? ' 本活动要求有效保险，请在报名前确认覆盖期。' : '';
    // 部门通知会触达尚未录取的队员。集合地点沿用详情页的独立可见性规则。
    const place =
      input.cohort.stamp.basisKind === 'hosting-department'
        ? '地点请在活动详情中查看'
        : `地点 ${input.location}`;
    const body = `「${input.activityTitle}」已发布，开始时间 ${noticeTime(input.startAt)}（北京时间），${place}。${insurance}`;
    await this.outbox.enqueueMany(
      input.cohort.memberIds.map((memberId) => ({
        eventKey: `activity-publish-audience:${input.activityId}:${input.publishedAt.toISOString()}:${memberId}`,
        eventType: OUTBOX_EVENT_TARGETED_NOTIFICATION,
        payloadVersion: OUTBOX_PAYLOAD_VERSION,
        payload: {
          recipientMemberId: memberId,
          notificationTypeCode: NOTIFICATION_TYPE_ACTIVITY_PUBLISHED,
          title: '新活动已发布',
          body,
          channels: [NOTIFICATION_CHANNEL_IN_APP],
          recipientFreeze: { ...input.cohort.stamp },
        },
        aggregateType: 'activity',
        aggregateId: input.activityId,
        destinationType: 'member',
        destinationRef: memberId,
      })),
      tx,
    );
  }

  async enqueueCancellation(
    tx: PrismaTx,
    input: {
      activityId: string;
      activityTitle: string;
      cancelledAt: Date;
      cancelReason: string | null;
      cohort: FrozenRecipientCohort;
    },
  ): Promise<void> {
    if (!input.cohort.memberIds.length) return;
    const channels = await activityNoticeChannels(tx);
    const reasonSuffix = input.cancelReason ? ` 取消原因:${input.cancelReason}` : '';
    for (const memberId of input.cohort.memberIds) {
      await this.enqueueTargeted(tx, {
        eventKey: `activity-cancel:${input.activityId}:${input.cancelledAt.toISOString()}:${memberId}`,
        aggregateType: 'activity',
        aggregateId: input.activityId,
        memberId,
        notificationTypeCode: NOTIFICATION_TYPE_ACTIVITY_CHANGED,
        channels,
        title: '活动已取消',
        body: `您报名的「${input.activityTitle}」已取消。${reasonSuffix}`,
        freeze: input.cohort.stamp,
      });
    }
  }

  /**
   * 单个场次被取消 → 只通知**报了这个场次**的人(维护者 2026-08-25 拍板)。
   *
   * 与 `enqueueCancellation`(整活动取消)刻意分开:那条的 `cohort` 是整活动名册,
   * 这条的 `cohort` 必须是**按场次收窄**的名册,冻结依据里带 `session:<id>` 以便事后对账。
   *
   * 走 `enqueueMany` 而不是逐人 `enqueue`:一个场次可能上千人,而本链路挂在发布审核那条
   * 事务上;逐条 await 会把审批拖出事务预算。
   */
  async enqueueSessionCancellation(
    tx: PrismaTx,
    input: {
      activityId: string;
      activityTitle: string;
      versionKey: string;
      sessionNames: readonly string[];
      cohort: FrozenRecipientCohort;
    },
  ): Promise<void> {
    if (input.cohort.memberIds.length === 0) return;
    const sessionLabel =
      input.sessionNames.length === 0 ? '' : `（${input.sessionNames.join('、')}）`;
    const body = `您报名的「${input.activityTitle}」中有场次${sessionLabel}已取消，该场次的报名已自动退出、签到二维码已作废。其他场次不受影响。`;
    await this.enqueueActivityChangeBatch(
      tx,
      input,
      `activity-session-cancel:${input.activityId}:${input.versionKey}`,
      '活动场次已取消',
      body,
    );
  }

  async enqueueTermination(
    tx: PrismaTx,
    input: {
      activityId: string;
      activityTitle: string;
      terminatedAt: Date;
      reason: string;
      checkoutDeadline: Date | null;
      cohort: FrozenRecipientCohort;
    },
  ): Promise<void> {
    if (input.cohort.memberIds.length === 0) return;
    const deadline = input.checkoutDeadline
      ? `活动终止时尚未结束的场次，如已签到未签退，请于 ${noticeTime(input.checkoutDeadline)}（北京时间）前签退。`
      : '';
    await this.enqueueActivityChangeBatch(
      tx,
      input,
      `activity-terminate:${input.activityId}:${input.terminatedAt.toISOString()}`,
      '活动已提前终止',
      `「${input.activityTitle}」已提前终止。原因：${input.reason}。${deadline}`,
    );
  }

  private async enqueueActivityChangeBatch(
    tx: PrismaTx,
    input: { activityId: string; cohort: FrozenRecipientCohort },
    eventPrefix: string,
    title: string,
    body: string,
  ): Promise<void> {
    const channels = await activityNoticeChannels(tx);
    await this.outbox.enqueueMany(
      input.cohort.memberIds.map((memberId) => ({
        eventKey: `${eventPrefix}:${memberId}`,
        eventType: OUTBOX_EVENT_TARGETED_NOTIFICATION,
        payloadVersion: OUTBOX_PAYLOAD_VERSION,
        payload: {
          recipientMemberId: memberId,
          notificationTypeCode: NOTIFICATION_TYPE_ACTIVITY_CHANGED,
          title,
          body,
          channels,
          recipientFreeze: { ...input.cohort.stamp },
        },
        aggregateType: 'activity',
        aggregateId: input.activityId,
        destinationType: 'member',
        destinationRef: memberId,
      })),
      tx,
    );
  }

  async enqueueScheduleChange(
    tx: PrismaTx,
    input: {
      activityId: string;
      activityTitle: string;
      versionKey: string;
      requiresInsurance: boolean;
      cohort: FrozenRecipientCohort;
    } & (
      | { before: ActivityScheduleSnapshot; after: ActivityScheduleSnapshot }
      | {
          before: null;
          after: null;
          directSessionName?: string | null;
          rescheduled: 'all' | ReadonlySet<string>;
        }
    ),
  ): Promise<void> {
    if (!input.cohort.memberIds.length) return;
    const { before, after } = input;
    const rescheduled =
      input.before === null
        ? input.rescheduled
        : periodChanged(input.before, input.after)
          ? 'all'
          : new Set<string>();
    const channels =
      rescheduled === 'all' || rescheduled.size > 0 ? await activityNoticeChannels(tx) : null;
    const body =
      before === null || after === null
        ? input.before === null && input.directSessionName !== undefined
          ? `您报名的「${input.activityTitle}」${input.directSessionName ? `场次「${input.directSessionName}」` : ''}时间或地点有调整，请查看最新安排。`
          : `您报名的「${input.activityTitle}」已通过变更审核，请查看最新安排。`
        : this.scheduleChangeBody({
            activityTitle: input.activityTitle,
            before,
            after,
            requiresInsurance: input.requiresInsurance,
          });
    for (const memberId of input.cohort.memberIds) {
      await this.enqueueTargeted(tx, {
        eventKey: `activity-change:${input.activityId}:${input.versionKey}:${memberId}`,
        aggregateType: 'activity',
        aggregateId: input.activityId,
        memberId,
        notificationTypeCode: NOTIFICATION_TYPE_ACTIVITY_CHANGED,
        channels:
          channels && (rescheduled === 'all' || rescheduled.has(memberId))
            ? channels
            : [NOTIFICATION_CHANNEL_IN_APP],
        title: '活动安排已变更',
        body,
        freeze: input.cohort.stamp,
      });
    }
  }

  async enqueueWaitlistPromotions(
    tx: PrismaTx,
    input: {
      activityTitle: string;
      promoted: Array<{ registrationId: string; memberId: string }>;
      cohort: FrozenRecipientCohort;
    },
  ): Promise<void> {
    if (input.promoted.length === 0) return;
    const rows = await tx.activityRegistration.findMany({
      where: { id: { in: input.promoted.map((item) => item.registrationId) } },
      select: { id: true, updatedAt: true },
    });
    const updatedAtById = new Map(rows.map((row) => [row.id, row.updatedAt] as const));
    // 冻结集合是权威:递补名单在冻结之后又变长了,多出来的人**不发** ——
    // 否则这一批的实际收件人就成了两次计算的并集。
    const frozen = new Set(input.cohort.memberIds);
    const channels = await activityNoticeChannels(tx);
    for (const item of input.promoted.filter((candidate) => frozen.has(candidate.memberId))) {
      const promotedAt = updatedAtById.get(item.registrationId);
      if (!promotedAt) {
        throw new Error(`promoted registration disappeared: ${item.registrationId}`);
      }
      await this.enqueueTargeted(tx, {
        eventKey: `waitlist-promote:${item.registrationId}:${promotedAt.toISOString()}`,
        aggregateType: 'activity_registration',
        aggregateId: item.registrationId,
        memberId: item.memberId,
        notificationTypeCode: NOTIFICATION_TYPE_REGISTRATION_RESULT,
        channels,
        title: '候补已递补',
        body: `您报名的「${input.activityTitle}」已从候补递补，现已进入待审核。`,
        freeze: input.cohort.stamp,
      });
    }
  }

  async enqueueReviewOutcome(
    tx: PrismaTx,
    input: {
      reviewId: string;
      activityId: string;
      activityTitle: string;
      reviewedAt: Date;
      cohort: FrozenRecipientCohort;
      approved: boolean;
      reviewNote?: string;
    },
  ): Promise<void> {
    const recipientMemberId = input.cohort.memberIds[0];
    if (recipientMemberId === undefined) return;
    await this.enqueueTargeted(tx, {
      eventKey: `activity-review-outcome:${input.reviewId}:${input.reviewedAt.toISOString()}`,
      aggregateType: 'activity_publish_review',
      aggregateId: input.reviewId,
      memberId: recipientMemberId,
      freeze: input.cohort.stamp,
      channels: [NOTIFICATION_CHANNEL_IN_APP],
      notificationTypeCode: 'general',
      title: input.approved ? '活动发布审核已通过' : '活动发布审核已退回',
      body: input.approved
        ? `「${input.activityTitle}」已通过发布审核。`
        : `「${input.activityTitle}」发布审核已退回。原因：${input.reviewNote ?? '未填写'}`,
    });
  }

  private scheduleChangeBody(input: {
    activityTitle: string;
    before: ActivityScheduleSnapshot;
    after: ActivityScheduleSnapshot;
    requiresInsurance: boolean;
  }): string {
    const changed: string[] = [];
    if (input.before.startAt.getTime() !== input.after.startAt.getTime()) {
      changed.push(
        `开始时间：${noticeTime(input.before.startAt)} → ${noticeTime(input.after.startAt)}（北京时间）`,
      );
    }
    if (input.before.endAt.getTime() !== input.after.endAt.getTime()) {
      changed.push(
        `结束时间：${noticeTime(input.before.endAt)} → ${noticeTime(input.after.endAt)}（北京时间）`,
      );
    }
    if (input.before.location !== input.after.location) {
      changed.push(`地点：${input.before.location} → ${input.after.location}`);
    }
    const insurance = input.requiresInsurance
      ? ' 保险覆盖按原日期核验，请按调整后的活动时段重新确认。'
      : '';
    return `您报名的「${input.activityTitle}」安排有变更：${changed.join('；')}。${insurance}`;
  }

  private async enqueueTargeted(tx: PrismaTx, input: TargetedNotificationInput): Promise<void> {
    await this.outbox.enqueue(
      {
        eventKey: input.eventKey,
        eventType: OUTBOX_EVENT_TARGETED_NOTIFICATION,
        payloadVersion: OUTBOX_PAYLOAD_VERSION,
        payload: {
          recipientMemberId: input.memberId,
          notificationTypeCode: input.notificationTypeCode,
          title: input.title,
          body: input.body,
          channels: input.channels,
          recipientFreeze: { ...input.freeze },
        },
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        destinationType: 'member',
        destinationRef: input.memberId,
      },
      tx,
    );
  }
}
