import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  DictItemStatus,
  DictTypeStatus,
  OrganizationStatus,
  Prisma,
  type Notification,
  type NotificationOutboxIntent,
} from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { PrismaService } from '../../database/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { RbacService } from '../permissions/rbac.service';
import { SmsChannelUnavailableError } from '../sms/sms.types';
import {
  NOTIFICATION_AUDIENCE_BROADCAST,
  NOTIFICATION_CHANNEL_IN_APP,
  NOTIFICATION_CHANNEL_SMS,
  NOTIFICATION_CHANNEL_WECHAT,
  NOTIFICATION_CHANNEL_WECOM,
  NOTIFICATION_SOURCE_ADMIN,
  NOTIFICATION_STATUS_ARCHIVED,
  NOTIFICATION_STATUS_DRAFT,
  NOTIFICATION_STATUS_PUBLISHED,
  NOTIFICATION_TYPE_DICT_CODE,
  NOTIFICATION_VISIBILITY_DEPARTMENT,
  OUTBOX_ADMIN_PAYLOAD_VERSION,
  OUTBOX_EVENT_ADMIN_SMS,
  OUTBOX_EVENT_WECHAT_BROADCAST,
  OUTBOX_EVENT_WECOM_BROADCAST,
} from './notification.constants';
import { NotificationSmsDispatchService } from './notification-sms-dispatch.service';
import { NotificationWecomDispatchService } from './notification-wecom-dispatch.service';
import { NotificationOutboxService } from './notification-outbox.service';
import { NotificationOutboxWorker } from './notification-outbox.worker';
import type {
  CreateNotificationDto,
  ListNotificationAdminQueryDto,
  NotificationAdminDetailDto,
  NotificationAdminListItemDto,
  NotificationSmsSendResultDto,
  NotificationWecomReplayItemDto,
  NotificationWecomReplayResultDto,
  ReplayNotificationWecomDto,
  SendNotificationSmsDto,
  UpdateNotificationDto,
} from './notification.dto';

// 统一通知模块 S1 站内信渠道(第 28 模块 notifications 扩 controller)admin 业务逻辑
// (评审稿 docs/archive/reviews/unified-notification-dispatcher-review.md §5 / docs/archive/reviews/member-notification-review.md §3/§6;镜像 content.service)。
//
// 判权全在 service rbac.can()(R 模式,镜像 content / attachments / recruitment;入口仅 JwtAuthGuard,无 @Roles / 无 @RequirePermissions)。
// 写路径(create/update/softDelete/状态机)= prisma.$transaction wrap DB 写 + audit.log。
// 状态机镜像 content(draft → published → archived;立即生效无 cron),非法跃迁 → 31030。
// 统一形状列(audienceType/sourceType/channels)在 create 显式置 S1 值(broadcast/admin/in-app),
// 后续 S2/S3 渠道勾选 / 定向只 additive,本切片状态机 / 出参语义零返工。
const AUDIT_RESOURCE_TYPE = 'notification';

@Injectable()
export class NotificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly auditLogs: AuditLogsService,
    private readonly smsDispatch: NotificationSmsDispatchService,
    private readonly outbox: NotificationOutboxService,
    private readonly outboxWorker: NotificationOutboxWorker,
    // T5B:只用它的 `resolveChannelReadiness`(通道三个开关)。publish 不认识 wecomUserId、
    // 不认识凭证,也不发送任何消息 —— 外发恒由 worker 在事务外执行。
    private readonly wecomDispatch: NotificationWecomDispatchService,
  ) {}

  private async assertCanOrThrow(user: CurrentUserPayload, action: string): Promise<void> {
    if (!(await this.rbac.can(user, action))) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
  }

  // 渠道归一(S2):站内恒发 → 强制含 in-app;去重保序;DTO 已校验各值 ∈ 白名单(in-app / wechat)。
  // 未传 → 默认仅站内(['in-app'],与 S1 行为一致)。
  private normalizeChannels(channels: string[] | undefined): string[] {
    const set = new Set<string>([NOTIFICATION_CHANNEL_IN_APP]);
    for (const c of channels ?? []) set.add(c);
    // 稳定序:in-app 在前,wechat 在后(仅这两值;sms = S5)
    return [
      NOTIFICATION_CHANNEL_IN_APP,
      ...[...set].filter((c) => c !== NOTIFICATION_CHANNEL_IN_APP),
    ];
  }

  private async findOrThrow(
    id: string,
    client: PrismaService | Prisma.TransactionClient,
  ): Promise<Notification> {
    const row = await client.notification.findFirst({ where: notDeletedWhere({ id }) });
    if (!row) {
      throw new BizException(BizCode.NOTIFICATION_NOT_FOUND);
    }
    return row;
  }

  // ===== 校验:notificationTypeCode 须为 notification_type 字典 ACTIVE item(评审稿 §9.4)=====
  private async assertNotificationTypeValid(
    code: string,
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const item = await client.dictItem.findFirst({
      where: notDeletedWhere({
        code,
        status: DictItemStatus.ACTIVE,
        type: { code: NOTIFICATION_TYPE_DICT_CODE, status: DictTypeStatus.ACTIVE, deletedAt: null },
      }),
      select: { id: true },
    });
    if (!item) {
      throw new BizException(BizCode.NOTIFICATION_TYPE_INVALID);
    }
  }

  // ===== 校验 + 归一 visibleOrganizationIds(镜像 content)=====
  // department 档:必须非空 + 每个 id 为活跃未软删 Organization;非 department 档:归一为 []。
  private async resolveVisibleOrgIds(
    visibilityCode: string,
    visibleOrganizationIds: string[] | undefined,
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<string[]> {
    if (visibilityCode !== NOTIFICATION_VISIBILITY_DEPARTMENT) {
      if (visibleOrganizationIds && visibleOrganizationIds.length > 0) {
        throw new BizException(BizCode.NOTIFICATION_VISIBLE_ORG_INVALID);
      }
      return [];
    }
    const ids = visibleOrganizationIds ?? [];
    if (ids.length === 0) {
      throw new BizException(BizCode.NOTIFICATION_VISIBLE_ORG_INVALID);
    }
    const uniqueIds = [...new Set(ids)];
    const found = await client.organization.findMany({
      where: notDeletedWhere({ id: { in: uniqueIds }, status: OrganizationStatus.ACTIVE }),
      select: { id: true },
    });
    if (found.length !== uniqueIds.length) {
      throw new BizException(BizCode.NOTIFICATION_VISIBLE_ORG_INVALID);
    }
    return uniqueIds;
  }

  private async lockNotification(id: string, tx: Prisma.TransactionClient): Promise<Notification> {
    await tx.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT "id" FROM "notifications" WHERE "id" = ${id} FOR UPDATE`,
    );
    return this.findOrThrow(id, tx);
  }

  private assertAdminBroadcastMutable(notification: Notification): void {
    if (
      notification.sourceType !== NOTIFICATION_SOURCE_ADMIN ||
      notification.audienceType !== NOTIFICATION_AUDIENCE_BROADCAST
    ) {
      throw new BizException(BizCode.NOTIFICATION_INVALID_STATUS_TRANSITION);
    }
  }

  private assertSmsSendable(notification: Notification): void {
    if (
      notification.sourceType !== NOTIFICATION_SOURCE_ADMIN ||
      notification.audienceType !== NOTIFICATION_AUDIENCE_BROADCAST ||
      notification.statusCode !== NOTIFICATION_STATUS_PUBLISHED ||
      !notification.channels.includes(NOTIFICATION_CHANNEL_SMS)
    ) {
      throw new BizException(BizCode.NOTIFICATION_SMS_NOT_SENDABLE);
    }
  }

  // ============ 端点 1:建草稿 ============
  async create(
    dto: CreateNotificationDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<NotificationAdminDetailDto> {
    await this.assertCanOrThrow(user, 'notification.create.record');
    await this.assertNotificationTypeValid(dto.notificationTypeCode);
    const visibleOrganizationIds = await this.resolveVisibleOrgIds(
      dto.visibilityCode,
      dto.visibleOrganizationIds,
    );

    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.notification.create({
        data: {
          title: dto.title,
          body: dto.body,
          notificationTypeCode: dto.notificationTypeCode,
          statusCode: NOTIFICATION_STATUS_DRAFT, // create → draft
          visibilityCode: dto.visibilityCode,
          visibleOrganizationIds,
          // 统一形状:广播 / admin;channels = 站内恒发 + admin 勾选(S2 可含 wechat)
          audienceType: NOTIFICATION_AUDIENCE_BROADCAST,
          sourceType: NOTIFICATION_SOURCE_ADMIN,
          channels: this.normalizeChannels(dto.channels),
          pinned: dto.pinned ?? false,
          authorUserId: user.id,
        },
      });
      await this.auditLogs.log({
        event: 'notification.create',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: AUDIT_RESOURCE_TYPE,
        resourceId: created.id,
        meta,
        after: {
          title: created.title,
          statusCode: created.statusCode,
          visibilityCode: created.visibilityCode,
          notificationTypeCode: created.notificationTypeCode,
        },
        tx,
      });
      return created;
    });
    return this.toDetailDto(row);
  }

  // ============ 端点 2:列表(admin 见全部状态 / 全可见档)============
  async list(
    query: ListNotificationAdminQueryDto,
    user: CurrentUserPayload,
  ): Promise<PageResultDto<NotificationAdminListItemDto>> {
    await this.assertCanOrThrow(user, 'notification.read.record');

    const where: Prisma.NotificationWhereInput = { deletedAt: null };
    if (query.statusCode !== undefined) where.statusCode = query.statusCode;
    if (query.notificationTypeCode !== undefined) {
      where.notificationTypeCode = query.notificationTypeCode;
    }
    if (query.visibilityCode !== undefined) where.visibilityCode = query.visibilityCode;
    if (query.pinned !== undefined) where.pinned = query.pinned;

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        // pinned desc → publishedAt desc(nulls last)→ createdAt desc(镜像 content)
        orderBy: [
          { pinned: 'desc' },
          { publishedAt: { sort: 'desc', nulls: 'last' } },
          { createdAt: 'desc' },
        ],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.notification.count({ where }),
    ]);

    return {
      items: rows.map((r) => this.toListItemDto(r)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  // ============ 端点 3:详情(不增 readCount)============
  async detail(id: string, user: CurrentUserPayload): Promise<NotificationAdminDetailDto> {
    await this.assertCanOrThrow(user, 'notification.read.record');
    const row = await this.findOrThrow(id, this.prisma);
    return this.toDetailDto(row);
  }

  // ============ 端点 4:更新(archived 冻结 → 31030)============
  async update(
    id: string,
    dto: UpdateNotificationDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<NotificationAdminDetailDto> {
    await this.assertCanOrThrow(user, 'notification.update.record');

    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await this.lockNotification(id, tx);
      this.assertAdminBroadcastMutable(existing);
      // 更新仅 draft / published 可改;archived 冻结(镜像 content)
      if (existing.statusCode === NOTIFICATION_STATUS_ARCHIVED) {
        throw new BizException(BizCode.NOTIFICATION_INVALID_STATUS_TRANSITION);
      }

      if (dto.notificationTypeCode !== undefined) {
        await this.assertNotificationTypeValid(dto.notificationTypeCode, tx);
      }

      const data: Prisma.NotificationUpdateInput = {};
      if (dto.title !== undefined) data.title = dto.title;
      if (dto.body !== undefined) data.body = dto.body;
      if (dto.notificationTypeCode !== undefined) {
        data.notificationTypeCode = dto.notificationTypeCode;
      }
      if (dto.pinned !== undefined) data.pinned = dto.pinned;
      // 渠道勾选改动(S2):归一保证站内恒发(admin 可加/去 wechat;published 也可改,下次 publish 生效)
      if (dto.channels !== undefined) data.channels = this.normalizeChannels(dto.channels);

      // 可见档 + 可见部门:visibilityCode 改了要重算 visibleOrganizationIds;
      // 只改 visibleOrganizationIds(visibilityCode 沿用旧值)也按当前(新或旧)可见档校验(镜像 content)。
      const nextVisibility = dto.visibilityCode ?? existing.visibilityCode;
      let normalizedNextOrgIds = existing.visibleOrganizationIds;
      if (dto.visibilityCode !== undefined || dto.visibleOrganizationIds !== undefined) {
        normalizedNextOrgIds = await this.resolveVisibleOrgIds(
          nextVisibility,
          dto.visibleOrganizationIds !== undefined
            ? dto.visibleOrganizationIds
            : existing.visibleOrganizationIds,
          tx,
        );
        if (dto.visibilityCode !== undefined) data.visibilityCode = dto.visibilityCode;
        data.visibleOrganizationIds = normalizedNextOrgIds;
      }

      const nextChannels =
        dto.channels === undefined ? existing.channels : this.normalizeChannels(dto.channels);
      const effectChanged =
        (dto.title !== undefined && dto.title !== existing.title) ||
        (dto.body !== undefined && dto.body !== existing.body) ||
        (dto.notificationTypeCode !== undefined &&
          dto.notificationTypeCode !== existing.notificationTypeCode) ||
        (dto.visibilityCode !== undefined && dto.visibilityCode !== existing.visibilityCode) ||
        !sameStringSet(normalizedNextOrgIds, existing.visibleOrganizationIds) ||
        !sameStringSet(nextChannels, existing.channels);
      if (existing.statusCode === NOTIFICATION_STATUS_PUBLISHED && effectChanged) {
        data.statusCode = NOTIFICATION_STATUS_DRAFT;
      }

      const updated = await tx.notification.update({ where: { id }, data });
      await this.auditLogs.log({
        event: 'notification.update',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: AUDIT_RESOURCE_TYPE,
        resourceId: updated.id,
        meta,
        before: { title: existing.title, visibilityCode: existing.visibilityCode },
        after: { title: updated.title, visibilityCode: updated.visibilityCode },
        tx,
      });
      return updated;
    });
    return this.toDetailDto(row);
  }

  // ============ 端点 5:软删(任意态)============
  async softDelete(id: string, user: CurrentUserPayload, meta: AuditMeta): Promise<void> {
    await this.assertCanOrThrow(user, 'notification.delete.record');
    await this.prisma.$transaction(async (tx) => {
      const existing = await this.lockNotification(id, tx);
      this.assertAdminBroadcastMutable(existing);
      await tx.notification.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.auditLogs.log({
        event: 'notification.delete',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: AUDIT_RESOURCE_TYPE,
        resourceId: existing.id,
        meta,
        before: { title: existing.title, statusCode: existing.statusCode },
        tx,
      });
    });
  }

  // ============ 端点 6/7/8:状态机(publish / unpublish / archive)============
  async publish(
    id: string,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<NotificationAdminDetailDto> {
    const row = await this.transition(id, user, meta, 'publish');
    return this.toDetailDto(row);
  }

  async unpublish(
    id: string,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<NotificationAdminDetailDto> {
    return this.toDetailDto(await this.transition(id, user, meta, 'unpublish'));
  }

  async archive(
    id: string,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<NotificationAdminDetailDto> {
    return this.toDetailDto(await this.transition(id, user, meta, 'archive'));
  }

  // ============ 端点:admin 显式发起短信兜底(紧急召集;统一通知 S5,评审稿 §4 / D-N4)============
  // **计费确认必需**:confirmed=true 才真发(每收件人 1 条计费);confirmed=false = 预览受众计数零发送零计费。
  // **前置闸**:通知须 published 且 channels 声明含 'sms'(否则 31013);通道未配置 → 24030(发送前抛,零计费)。
  // **provider 外发在 DB 事务之外**；accepted 后 sms_send_logs SENT + NotificationDelivery SENT
  // 同一短事务提交。provider accepted→本地 commit 与本地 commit→outbox ack 窗口均为 at-least-once。
  // **审计**:仅 confirmed 真发记 audit(admin 显式管理动作 + 收件人计数;复用 notification.publish 伞事件
  // operation='send-sms',§13.2 admin 入 audit / 逐条投递不入 audit;手机号经 delivery/send_log 掩码,audit 仅计数无明文)。
  async sendSms(
    id: string,
    dto: SendNotificationSmsDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<NotificationSmsSendResultDto> {
    await this.assertCanOrThrow(user, 'notification.send.sms');
    const checked = await this.prisma.$transaction(async (tx) => {
      const notification = await this.lockNotification(id, tx);
      this.assertSmsSendable(notification);
      return notification;
    });

    // 预览(未确认):返回可计费受众计数,零发送零计费零审计(供前端二次确认「将向 N 人发短信 = N 条计费」)。
    if (!dto.confirmed) {
      const recipientCount = await this.smsDispatch.countRecipients(checked);
      return { confirmed: false, recipientCount, sent: 0, failed: 0, skipped: 0 };
    }

    // 24030 必须发生在任何 durable reservation 前：HTTP 报失败后不能在恢复配置时迟到补发。
    try {
      await this.smsDispatch.assertChannelReady();
    } catch (error) {
      if (error instanceof SmsChannelUnavailableError) {
        throw new BizException(BizCode.SMS_CHANNEL_NOT_CONFIGURED);
      }
      throw error;
    }
    const generationId = randomUUID();
    const reservation = await this.prisma.$transaction(async (tx) => {
      const notification = await this.lockNotification(id, tx);
      this.assertSmsSendable(notification);
      const memberIds = await this.smsDispatch.resolveRecipientMemberIds(notification, tx);
      const intents: NotificationOutboxIntent[] = [];
      let busy = 0;
      let completed = 0;
      let dead = 0;
      for (const memberId of memberIds) {
        const result = await this.outbox.reserveAdminSmsAttempt(
          {
            eventKey: `admin-sms:${notification.id}:${generationId}:${memberId}`,
            eventType: OUTBOX_EVENT_ADMIN_SMS,
            payloadVersion: OUTBOX_ADMIN_PAYLOAD_VERSION,
            payload: {
              notificationId: notification.id,
              memberId,
              publishGeneration: notification.publishGeneration,
            },
            aggregateType: 'notification',
            aggregateId: notification.id,
            destinationType: 'member',
            destinationRef: memberId,
          },
          tx,
        );
        if (result.intent) intents.push(result.intent);
        else if (result.state === 'busy') busy += 1;
        else if (result.state === 'completed') completed += 1;
        else dead += 1;
      }
      // pending/attempts=0 durable command 与 reserved 审计同事务：commit 后即使进程在
      // 首个 JIT claim/provider 前崩溃，仍能证明谁发起了命令；首轮结果由事务外 audit 补记。
      await this.auditLogs.log({
        event: 'notification.publish',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: AUDIT_RESOURCE_TYPE,
        resourceId: id,
        meta,
        extra: {
          operation: 'send-sms',
          deliveryState: 'reserved',
          firstAttemptIsFinal: false,
          generationId,
          recipientCount: memberIds.length,
          reserved: intents.length,
          busy,
          completed,
          dead,
        },
        tx,
      });
      return { recipientCount: memberIds.length, intents, busy, completed, dead };
    });

    const summary = {
      recipientCount: reservation.recipientCount,
      sent: 0,
      failed: reservation.busy + reservation.dead,
      skipped: reservation.completed,
    };
    let channelUnavailable = false;
    for (const intent of reservation.intents) {
      try {
        const attempt = await this.outboxWorker.drainEventKeyOrThrow(intent.eventKey);
        if (attempt.state === 'not-claimed') {
          summary.failed += 1;
          continue;
        }
        const result = attempt.value as { outcome: 'sent' | 'skipped' } | undefined;
        if (result?.outcome === 'sent') summary.sent += 1;
        else summary.skipped += 1;
      } catch (error) {
        summary.failed += 1;
        if (error instanceof SmsChannelUnavailableError) channelUnavailable = true;
      }
    }

    // 该 audit 是同步 HTTP 首轮结果，不冒充最终投递态；not-claimed 表示其它 worker
    // 已抢领，首轮计 failed 而非 skipped，durable final state 仍由持有 lease 的 worker 推进。
    await this.auditLogs.log({
      event: 'notification.publish',
      actorUserId: user.id,
      actorRoleSnap: user.role,
      resourceType: AUDIT_RESOURCE_TYPE,
      resourceId: id,
      meta,
      extra: {
        operation: 'send-sms',
        deliveryState: 'first-attempt',
        firstAttemptIsFinal: false,
        generationId,
        reserved: reservation.intents.length,
        busy: reservation.busy,
        completed: reservation.completed,
        dead: reservation.dead,
        ...summary,
      },
    });
    if (channelUnavailable && summary.sent === 0 && summary.skipped === 0) {
      throw new BizException(BizCode.SMS_CHANNEL_NOT_CONFIGURED);
    }

    return {
      confirmed: true,
      ...summary,
    };
  }

  // ============ 端点:系统定向通知的企业微信 replay(T6-1 运维入口)============
  //
  // **本方法零判据**。允许集(`rate-limited` / `provider-contract-error`)、已 SENT 去重、
  // 在途 attempt、非系统定向、never-attempted —— 全部留在
  // `NotificationOutboxService.replayDirectedWecomDelivery()` 里(F3 第三刀 #901)。
  // 这里只做三件事:判权、搬参数、记账。**在这一层重写一遍允许集正是本 finding 的成因类型**
  // (runbook §6 写了限制、代码没有执行位 = 等于没限制;第二份判据 = 两把会各自漂移的尺子)。
  //
  // 因此也**不**预检"通知存不存在"—— 那会是原语已经拥有的判断的第二份拷贝。
  // 通知不存在返 `outcome='notification-not-found'`(HTTP 200),而不是像 send-sms 那样抛 31001:
  // 端点本身就是一个诊断入口,把结局做成闭集比拆成 error/200 两条通路更好查。
  //
  // **审计**:复用 `notification.publish` 伞事件 + `extra.operation='replay-wecom'`(镜像 send-sms,
  // 零新 AuditLogEvent)。**每一次授权调用都记**(含被拒的)—— 运维面要回答的是
  // 「谁在什么时候试图重发了什么」,被拒同样是事实。`overrideReason` 单独成字段,
  // 使「谁绕过了允许集」可以直接按 extra 过滤查出来。
  // 禁入 audit:wecomUserId / 深链 / 任何凭证(§5.5)—— 本方法全程不接触它们。
  async replayWecom(
    id: string,
    dto: ReplayNotificationWecomDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<NotificationWecomReplayResultDto> {
    await this.assertCanOrThrow(user, 'notification.replay.wecom');
    const overrideReason = dto.overrideReason === true;
    const replay = await this.outbox.replayDirectedWecomDelivery(id, { overrideReason });

    // 收件人只是**报告用的标签**,不是判据:原语判定 `not-system-directed` 的条件之一就是
    // `recipientMemberId === null`,所以这次投影读不可能与它给出的结局矛盾(读到 null ⇔ 没有收件人)。
    const recipient = await this.prisma.notification.findUnique({
      where: { id },
      select: { recipientMemberId: true },
    });
    const item: NotificationWecomReplayItemDto = {
      memberId: recipient?.recipientMemberId ?? null,
      outcome: replay.state === 'not-replayable' ? replay.reason : replay.state,
      ...(replay.state === 'enqueued'
        ? { newIntentId: replay.intentId, newEventKey: replay.eventKey }
        : {}),
    };
    const replayed = item.outcome === 'enqueued' ? 1 : 0;

    await this.auditLogs.log({
      event: 'notification.publish', // 伞事件:operation 区分(镜像 send-sms / 状态机)
      actorUserId: user.id,
      actorRoleSnap: user.role,
      resourceType: AUDIT_RESOURCE_TYPE,
      resourceId: id,
      meta,
      extra: {
        operation: 'replay-wecom',
        overrideReason,
        replayed,
        skipped: 1 - replayed,
        // 逐 outcome 计数:单收件人下恒是一个 key 计 1,但形状与"若将来有多收件人"一致,
        // 且让「按 outcome 聚合查历史 replay」不必解析 results 数组。
        outcomes: { [item.outcome]: 1 },
        newIntentIds: item.newIntentId ? [item.newIntentId] : [],
      },
    });

    return { replayed, skipped: 1 - replayed, results: [item] };
  }

  // 状态机内嵌(镜像 content;立即生效无 cron)。非法跃迁 → 31030。返原始 row(publish 据 channels 派发)。
  private async transition(
    id: string,
    user: CurrentUserPayload,
    meta: AuditMeta,
    operation: 'publish' | 'unpublish' | 'archive',
  ): Promise<Notification> {
    await this.assertCanOrThrow(user, 'notification.publish.record');

    // 企业微信通道就绪(T5B 第一层闸)。**在事务外读**:它只决定"要不要产生一条 root intent",
    // 不是需要线性化的业务不变量;而把一次 settings 查询塞进 publish 事务会白白拉长事务时长。
    // 真正需要线性化的复判在 child 的最终闸里(锁后复读 wecom_settings)。
    const wecomReady = (await this.wecomDispatch.resolveChannelReadiness()).ready;

    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await this.lockNotification(id, tx);
      this.assertAdminBroadcastMutable(existing);
      const data: Prisma.NotificationUpdateInput = {};

      if (operation === 'publish') {
        // 仅 draft → published;置 publishedAt = now(= 推送时刻,会员可见)
        if (existing.statusCode !== NOTIFICATION_STATUS_DRAFT) {
          throw new BizException(BizCode.NOTIFICATION_INVALID_STATUS_TRANSITION);
        }
        data.statusCode = NOTIFICATION_STATUS_PUBLISHED;
        data.publishedAt = new Date();
        data.publishGeneration = { increment: 1 };
      } else if (operation === 'unpublish') {
        // 仅 published → draft;publishedAt 保留(撤回;已读会员留存已读痕)
        if (existing.statusCode !== NOTIFICATION_STATUS_PUBLISHED) {
          throw new BizException(BizCode.NOTIFICATION_INVALID_STATUS_TRANSITION);
        }
        data.statusCode = NOTIFICATION_STATUS_DRAFT;
      } else {
        // archive:仅 published → archived(终态)
        if (existing.statusCode !== NOTIFICATION_STATUS_PUBLISHED) {
          throw new BizException(BizCode.NOTIFICATION_INVALID_STATUS_TRANSITION);
        }
        data.statusCode = NOTIFICATION_STATUS_ARCHIVED;
      }

      const updated = await tx.notification.update({ where: { id }, data });
      await this.auditLogs.log({
        event: 'notification.publish', // 伞事件:operation 区分(镜像 content.publish)
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: AUDIT_RESOURCE_TYPE,
        resourceId: updated.id,
        meta,
        before: { statusCode: existing.statusCode },
        after: { statusCode: updated.statusCode },
        extra: { operation },
        tx,
      });
      if (
        operation === 'publish' &&
        updated.channels.includes(NOTIFICATION_CHANNEL_WECHAT) &&
        updated.audienceType === NOTIFICATION_AUDIENCE_BROADCAST
      ) {
        await this.outbox.enqueue(
          {
            eventKey: `wechat-broadcast:${updated.id}:${updated.publishGeneration}`,
            eventType: OUTBOX_EVENT_WECHAT_BROADCAST,
            payloadVersion: OUTBOX_ADMIN_PAYLOAD_VERSION,
            payload: {
              notificationId: updated.id,
              publishGeneration: updated.publishGeneration,
            },
            aggregateType: 'notification',
            aggregateId: updated.id,
            destinationType: 'broadcast',
            destinationRef: updated.id,
          },
          tx,
        );
      }
      // T5B 企业微信广播 root(§10.1 / D-WC-24 两层判据的**第一层**)。
      //
      // `wecomReady` 在事务外先算好(见调用处):通道总闸或二级闸关着就**根本不建 root intent**,
      // 出厂默认 enabled=false && messageEnabled=false,所以未配置的仓库勾了 wecom 也一条不发。
      //
      // ⚠️ 这一层**不是**唯一防线。开关可能在 root 入队之后、child 投递之前被关掉,
      // 那时由最终闸的锁后复判兜住并记 terminal skipped/channel-disabled。
      // T3 的教训正是"两段式流程的后半段漏判开关",这里两层都留。
      if (
        operation === 'publish' &&
        wecomReady &&
        updated.channels.includes(NOTIFICATION_CHANNEL_WECOM) &&
        updated.audienceType === NOTIFICATION_AUDIENCE_BROADCAST
      ) {
        await this.outbox.enqueue(
          {
            eventKey: `wecom-broadcast:${updated.id}:${updated.publishGeneration}`,
            eventType: OUTBOX_EVENT_WECOM_BROADCAST,
            payloadVersion: OUTBOX_ADMIN_PAYLOAD_VERSION,
            payload: {
              notificationId: updated.id,
              publishGeneration: updated.publishGeneration,
            },
            aggregateType: 'notification',
            aggregateId: updated.id,
            destinationType: 'broadcast',
            destinationRef: updated.id,
          },
          tx,
        );
      }
      return updated;
    });
    return row;
  }

  // ============ 出参构造 ============

  private toListItemDto(row: Notification): NotificationAdminListItemDto {
    return {
      id: row.id,
      title: row.title,
      notificationTypeCode: row.notificationTypeCode,
      statusCode: row.statusCode,
      visibilityCode: row.visibilityCode,
      audienceType: row.audienceType,
      sourceType: row.sourceType,
      channels: row.channels,
      pinned: row.pinned,
      readCount: row.readCount,
      publishedAt: row.publishedAt,
      authorUserId: row.authorUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toDetailDto(row: Notification): NotificationAdminDetailDto {
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      notificationTypeCode: row.notificationTypeCode,
      statusCode: row.statusCode,
      visibilityCode: row.visibilityCode,
      visibleOrganizationIds: row.visibleOrganizationIds,
      audienceType: row.audienceType,
      sourceType: row.sourceType,
      channels: row.channels,
      pinned: row.pinned,
      readCount: row.readCount,
      publishedAt: row.publishedAt,
      authorUserId: row.authorUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

function sameStringSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((value) => rightSet.has(value));
}
