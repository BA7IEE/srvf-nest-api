import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';

import { beijingDateOnly } from '../../common/datetime/date-only.util';
import { PrismaService } from '../../database/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  NOTIFICATION_CHANNEL_IN_APP,
  NOTIFICATION_CHANNEL_WECHAT,
  NOTIFICATION_VISIBILITY_MANAGEMENT,
  NOTIFICATION_TYPE_ACTIVITY_REMINDER,
  NOTIFICATION_TYPE_EXPIRY_REMINDER,
  OUTBOX_EVENT_SYSTEM_BROADCAST,
  OUTBOX_EVENT_TARGETED_NOTIFICATION,
  OUTBOX_PAYLOAD_VERSION,
} from './notification.constants';
import { NotificationOutboxService } from './notification-outbox.service';

const CERT_STATUS_VERIFIED = 'verified';
const CERT_STATUS_EXPIRED = 'expired';
const DAY_MS = 86_400_000;

export interface ExpiryReminderRunSummary {
  activityReminderCandidates: number;
  activityRemindersDispatched: number;
  certificateReminderCandidates: number;
  certificateRemindersDispatched: number;
  certificateExpiryCandidates: number;
  certificatesExpired: number;
  certificateExpiryNotificationsDispatched: number;
  memberInsuranceCandidates: number;
  memberInsuranceNotificationsDispatched: number;
  teamPolicyCandidates: number;
  teamPolicyNotificationsDispatched: number;
  failed: number;
}

@Injectable()
export class ExpiryReminderService {
  private readonly logger = new Logger(ExpiryReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
    private readonly outbox: NotificationOutboxService,
  ) {}

  // v0.47.0 解锁的第二个且唯一新增 cron。薄壳；测试与人工补跑只调用 runOnce()。
  @Cron('0 0 9 * * *', { name: 'expiry-reminder', timeZone: 'Asia/Shanghai' })
  async handleDailyCron(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      this.logger.error(`expiry reminder job failed errorClass=${errorClass(error)}`);
    }
  }

  async runOnce(now: Date = new Date()): Promise<ExpiryReminderRunSummary> {
    const summary = emptySummary();
    const today = toBeijingDateOnly(now);
    const certificateReminderEnd = addDateOnlyDays(today, 60);
    const insuranceReminderEnd = addDateOnlyDays(today, 30);
    const requestId = `cron:expiry-reminder:${formatDateOnly(today)}`;

    // 顺序锁：活动开场提醒 → 证书预提醒 → 证书到期翻态/审计 → 个人保险 → 队保单管理面广播。
    await this.remindUpcomingActivities(now, summary);
    await this.remindCertificates(today, certificateReminderEnd, now, summary);
    await this.expireCertificates(today, requestId, summary);
    await this.remindMemberInsurances(today, insuranceReminderEnd, now, summary);
    await this.remindTeamPolicies(today, insuranceReminderEnd, now, summary);

    this.logger.log(
      `expiry reminder job done certReminders=${summary.certificateRemindersDispatched} ` +
        `activityReminders=${summary.activityRemindersDispatched} ` +
        `certificatesExpired=${summary.certificatesExpired} ` +
        `memberInsurances=${summary.memberInsuranceNotificationsDispatched} ` +
        `teamPolicies=${summary.teamPolicyNotificationsDispatched} failed=${summary.failed}`,
    );
    return summary;
  }

  private async remindUpcomingActivities(
    now: Date,
    summary: ExpiryReminderRunSummary,
  ): Promise<void> {
    const reminderEnd = new Date(now.getTime() + DAY_MS);
    const rows = await this.prisma.activity.findMany({
      where: {
        deletedAt: null,
        statusCode: 'published',
        startAt: { gt: now, lte: reminderEnd },
        startReminderSentAt: null,
      },
      select: { id: true, title: true, startAt: true, location: true },
    });
    summary.activityReminderCandidates = rows.length;

    for (const row of rows) {
      try {
        const enqueued = await this.prisma.$transaction(async (tx) => {
          const registrations = await tx.activityRegistration.findMany({
            where: { activityId: row.id, statusCode: 'pass', deletedAt: null },
            select: { memberId: true },
          });
          const memberIds = [...new Set(registrations.map((item) => item.memberId))];
          // 零收件人不 claim marker：后续新增 pass registration 时，下一轮仍必须能提醒。
          if (memberIds.length === 0) return 0;
          const claimed = await tx.activity.updateMany({
            where: {
              id: row.id,
              deletedAt: null,
              statusCode: 'published',
              startAt: { gt: now, lte: reminderEnd },
              startReminderSentAt: null,
            },
            data: { startReminderSentAt: now },
          });
          if (claimed.count !== 1) return 0;
          for (const memberId of memberIds) {
            await this.enqueueTargeted(tx, {
              eventKey: `expiry-activity:${row.id}:${memberId}`,
              aggregateType: 'activity',
              aggregateId: row.id,
              memberId,
              notificationTypeCode: NOTIFICATION_TYPE_ACTIVITY_REMINDER,
              title: '活动即将开始',
              body: `您报名的「${row.title}」将于 ${row.startAt.toISOString()} 开始，地点 ${row.location}。`,
              channels: [NOTIFICATION_CHANNEL_IN_APP],
            });
          }
          return memberIds.length;
        });
        summary.activityRemindersDispatched += enqueued;
      } catch (error) {
        summary.failed += 1;
        this.logItemFailure('activity-reminder', row.id, error);
      }
    }
  }

  // 冻结稿 §10.5 提前 60 天:`expiredAt BETWEEN today AND today+60`。
  // 边界含 today —— `expiredAt` 是最后有效日,到期日=今天的证书当天仍有效,
  // 正是最该提醒的一批(修正前用 `gt today` 把它整批漏掉)。
  private async remindCertificates(
    today: Date,
    reminderEnd: Date,
    claimedAt: Date,
    summary: ExpiryReminderRunSummary,
  ): Promise<void> {
    const rows = await this.prisma.certificate.findMany({
      where: {
        deletedAt: null,
        certStatusCode: CERT_STATUS_VERIFIED,
        expiredAt: { gte: today, lte: reminderEnd },
        expireNotifyDueAt: null,
      },
      select: { id: true, memberId: true, expiredAt: true },
    });
    summary.certificateReminderCandidates = rows.length;

    for (const row of rows) {
      try {
        if (row.expiredAt === null) continue;
        const expiredAt = row.expiredAt;
        const enqueued = await this.prisma.$transaction(async (tx) => {
          const claimed = await tx.certificate.updateMany({
            where: {
              id: row.id,
              deletedAt: null,
              certStatusCode: CERT_STATUS_VERIFIED,
              expiredAt: { equals: expiredAt, gte: today, lte: reminderEnd },
              expireNotifyDueAt: null,
            },
            data: { expireNotifyDueAt: claimedAt },
          });
          if (claimed.count !== 1) return false;
          await this.enqueueTargeted(tx, {
            eventKey: `expiry-certificate-reminder:${row.id}:${formatDateOnly(expiredAt)}`,
            aggregateType: 'certificate',
            aggregateId: row.id,
            memberId: row.memberId,
            notificationTypeCode: NOTIFICATION_TYPE_EXPIRY_REMINDER,
            title: '证书即将到期',
            body: `您的证书将于 ${formatDateOnly(expiredAt)} 到期，请及时办理续期。`,
            channels: [NOTIFICATION_CHANNEL_IN_APP, NOTIFICATION_CHANNEL_WECHAT],
          });
          return true;
        });
        if (enqueued) summary.certificateRemindersDispatched += 1;
      } catch (error) {
        summary.failed += 1;
        this.logItemFailure('certificate-reminder', row.id, error);
      }
    }
  }

  // 冻结稿 §10.5 自动过期:`expiredAt < today`(**严格小于**)。
  // `expiredAt` 是最后有效日,当天仍有效,次日才失效;修正前用 `lte today`
  // 会在最后有效日 09:00 就把证书翻成 expired,整整早一天。
  // 外层扫描、事务内 findFirst 复核、原子 updateMany claim 三处谓词必须同口径,
  // 否则会出现「扫到了但 claim 不到」的静默空转。
  private async expireCertificates(
    today: Date,
    requestId: string,
    summary: ExpiryReminderRunSummary,
  ): Promise<void> {
    const rows = await this.prisma.certificate.findMany({
      where: {
        deletedAt: null,
        certStatusCode: CERT_STATUS_VERIFIED,
        expiredAt: { lt: today },
      },
      select: { id: true },
    });
    summary.certificateExpiryCandidates = rows.length;

    for (const row of rows) {
      try {
        const transitioned = await this.prisma.$transaction(async (tx) => {
          const before = await tx.certificate.findFirst({
            where: {
              id: row.id,
              deletedAt: null,
              certStatusCode: CERT_STATUS_VERIFIED,
              expiredAt: { lt: today },
            },
            select: {
              id: true,
              memberId: true,
              // 证书标准库 PR-4b:certTypeCode 已 DROP —— 审计快照改记 standardId。
              // 类别只有一个权威(CertificateStandard),记它的引用而不是记一份副本;
              // 事后要看类别就 join,不必让审计自带一个会漂移的字符串。
              standardId: true,
              certStatusCode: true,
              expiredAt: true,
              verifiedBy: true,
              verifiedAt: true,
            },
          });
          if (!before || before.expiredAt === null) return null;

          const updated = await tx.certificate.updateMany({
            where: {
              id: before.id,
              deletedAt: null,
              certStatusCode: CERT_STATUS_VERIFIED,
              expiredAt: { equals: before.expiredAt, lt: today },
              verifiedAt: before.verifiedAt,
            },
            data: { certStatusCode: CERT_STATUS_EXPIRED },
          });
          if (updated.count !== 1) return null;

          const after = { ...before, certStatusCode: CERT_STATUS_EXPIRED };
          await this.auditLogs.log({
            event: 'certificate.expire',
            actorUserId: null,
            actorRoleSnap: null,
            resourceType: 'certificate',
            resourceId: before.id,
            meta: { requestId, ip: null, ua: null },
            before: certificateAuditSnapshot(before),
            after: certificateAuditSnapshot(after),
            extra: { operation: 'expire', memberId: before.memberId },
            tx,
          });

          await this.enqueueTargeted(tx, {
            eventKey: `expiry-certificate-expired:${before.id}:${formatDateOnly(before.expiredAt)}`,
            aggregateType: 'certificate',
            aggregateId: before.id,
            memberId: before.memberId,
            notificationTypeCode: NOTIFICATION_TYPE_EXPIRY_REMINDER,
            title: '证书已到期',
            body: `您的证书已于 ${formatDateOnly(before.expiredAt)} 到期。`,
            channels: [NOTIFICATION_CHANNEL_IN_APP, NOTIFICATION_CHANNEL_WECHAT],
          });

          return { memberId: before.memberId, expiredAt: before.expiredAt };
        });
        if (!transitioned) continue;

        summary.certificatesExpired += 1;
        summary.certificateExpiryNotificationsDispatched += 1;
      } catch (error) {
        summary.failed += 1;
        this.logItemFailure('certificate-expire', row.id, error);
      }
    }
  }

  private async remindMemberInsurances(
    today: Date,
    reminderEnd: Date,
    claimedAt: Date,
    summary: ExpiryReminderRunSummary,
  ): Promise<void> {
    const rows = await this.prisma.memberInsurance.findMany({
      where: { deletedAt: null, coverageEnd: { lte: reminderEnd }, expireNotifiedAt: null },
      select: { id: true, memberId: true, coverageEnd: true },
    });
    summary.memberInsuranceCandidates = rows.length;

    for (const row of rows) {
      try {
        const expired = row.coverageEnd < today;
        const enqueued = await this.prisma.$transaction(async (tx) => {
          const claimed = await tx.memberInsurance.updateMany({
            where: {
              id: row.id,
              deletedAt: null,
              coverageEnd: { lte: reminderEnd },
              expireNotifiedAt: null,
            },
            data: { expireNotifiedAt: claimedAt },
          });
          if (claimed.count !== 1) return false;
          await this.enqueueTargeted(tx, {
            eventKey: `expiry-member-insurance:${row.id}`,
            aggregateType: 'member-insurance',
            aggregateId: row.id,
            memberId: row.memberId,
            notificationTypeCode: NOTIFICATION_TYPE_EXPIRY_REMINDER,
            title: expired ? '个人保险已到期' : '个人保险即将到期',
            body: expired
              ? `您的个人保险已于 ${formatDateOnly(row.coverageEnd)} 到期，请及时续保。`
              : `您的个人保险将于 ${formatDateOnly(row.coverageEnd)} 到期，请及时续保。`,
            channels: [NOTIFICATION_CHANNEL_IN_APP, NOTIFICATION_CHANNEL_WECHAT],
          });
          return true;
        });
        if (enqueued) summary.memberInsuranceNotificationsDispatched += 1;
      } catch (error) {
        summary.failed += 1;
        this.logItemFailure('member-insurance-reminder', row.id, error);
      }
    }
  }

  private async remindTeamPolicies(
    today: Date,
    reminderEnd: Date,
    claimedAt: Date,
    summary: ExpiryReminderRunSummary,
  ): Promise<void> {
    const rows = await this.prisma.teamInsurancePolicy.findMany({
      where: { deletedAt: null, coverageEnd: { lte: reminderEnd }, expireNotifiedAt: null },
      select: { id: true, coverageEnd: true },
    });
    summary.teamPolicyCandidates = rows.length;

    for (const row of rows) {
      try {
        const expired = row.coverageEnd < today;
        const enqueued = await this.prisma.$transaction(async (tx) => {
          const claimed = await tx.teamInsurancePolicy.updateMany({
            where: {
              id: row.id,
              deletedAt: null,
              coverageEnd: { lte: reminderEnd },
              expireNotifiedAt: null,
            },
            data: { expireNotifiedAt: claimedAt },
          });
          if (claimed.count !== 1) return false;
          await this.outbox.enqueue(
            {
              eventKey: `expiry-team-policy:${row.id}`,
              eventType: OUTBOX_EVENT_SYSTEM_BROADCAST,
              payloadVersion: OUTBOX_PAYLOAD_VERSION,
              payload: {
                notificationTypeCode: NOTIFICATION_TYPE_EXPIRY_REMINDER,
                title: expired ? '队保单已到期' : '队保单即将到期',
                body: expired
                  ? `一张队保单已于 ${formatDateOnly(row.coverageEnd)} 到期，请管理人员及时处理。`
                  : `一张队保单将于 ${formatDateOnly(row.coverageEnd)} 到期，请管理人员及时处理。`,
                visibilityCode: NOTIFICATION_VISIBILITY_MANAGEMENT,
              },
              aggregateType: 'team-insurance-policy',
              aggregateId: row.id,
              destinationType: 'management',
              destinationRef: 'management',
            },
            tx,
          );
          return true;
        });
        if (enqueued) summary.teamPolicyNotificationsDispatched += 1;
      } catch (error) {
        summary.failed += 1;
        this.logItemFailure('team-insurance-policy-reminder', row.id, error);
      }
    }
  }

  private logItemFailure(stage: string, resourceId: string, error: unknown): void {
    // 不打印保单号 / 证书号 / openid / secret；仅保留资源 id、阶段与错误类。
    this.logger.warn(
      `expiry reminder item failed stage=${stage} resourceId=${resourceId} errorClass=${errorClass(error)}`,
    );
  }

  private async enqueueTargeted(
    tx: Prisma.TransactionClient,
    input: {
      eventKey: string;
      aggregateType: string;
      aggregateId: string;
      memberId: string;
      notificationTypeCode: string;
      title: string;
      body: string;
      channels: string[];
    },
  ): Promise<void> {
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

function emptySummary(): ExpiryReminderRunSummary {
  return {
    activityReminderCandidates: 0,
    activityRemindersDispatched: 0,
    certificateReminderCandidates: 0,
    certificateRemindersDispatched: 0,
    certificateExpiryCandidates: 0,
    certificatesExpired: 0,
    certificateExpiryNotificationsDispatched: 0,
    memberInsuranceCandidates: 0,
    memberInsuranceNotificationsDispatched: 0,
    teamPolicyCandidates: 0,
    teamPolicyNotificationsDispatched: 0,
    failed: 0,
  };
}

function certificateAuditSnapshot(row: {
  standardId: string;
  certStatusCode: string;
  expiredAt: Date | null;
  verifiedBy: string | null;
  verifiedAt: Date | null;
}): Record<string, unknown> {
  return {
    // PR-4b:字段名从 certTypeCode 改为 standardId(⚠️ 审计快照形状变化)。
    standardId: row.standardId,
    certStatusCode: row.certStatusCode,
    expiredAt: row.expiredAt?.toISOString() ?? null,
    verifiedBy: row.verifiedBy,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
  };
}

// 北京自然日映射为同 Y/M/D 的 UTC 午夜，和仓库 date-only 持久化口径一致。
//
// 证书标准库 PR-1:实现搬到 `common/datetime/date-only.util` 的 `beijingDateOnly`
// (与 `normalizeDateOnly` 同一日界),本处只留薄壳保持既有导出面不变 ——
// 冻结稿 §19「不复制第二套日期算法」。行为逐位不变,已有日界用例继续覆盖。
export function toBeijingDateOnly(now: Date): Date {
  return beijingDateOnly(now);
}

export function addDateOnlyDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}
