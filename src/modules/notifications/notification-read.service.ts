import { AuthzService } from '../authz/authz.service';
import { Injectable } from '@nestjs/common';
import { type Member, Prisma, type Notification } from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { visibleMemberActivityWhere } from '../activities/app-activity-visibility';
import { isFormalMemberGradeCode } from '../members/member-grade';
import { RbacService } from '../permissions/rbac.service';
import { AppIdentityResolver } from '../users/app-identity.resolver';
// 可见性**复用** content.visibility 纯函数(canSeeContent / buildVisibilityWhere),零第二套(评审稿 §5)。
// 通知去 public:本模块从不写 visibilityCode='public'(DTO 白名单不含),故复用函数中的 public 分支对通知行恒不命中,
// 效果即 4 档(member / formal_member / department / management)。
import {
  buildVisibilityWhere,
  canSeeContent,
  type CallerVisibilityContext,
} from '../content/content.visibility';
// 四类有效任职口径与 management 权限码与推送侧共用同一处(T5A / D-WC-19)。
import {
  NOTIFICATION_MANAGEMENT_READ_PERMISSION,
  resolveEffectiveOrganizationIds,
} from './notification-recipient-authorization.service';
import {
  NOTIFICATION_AUDIENCE_BROADCAST,
  NOTIFICATION_AUDIENCE_DIRECTED,
  NOTIFICATION_STATUS_PUBLISHED,
  NOTIFICATION_SOURCE_SYSTEM,
  OUTBOX_EVENT_TARGETED_NOTIFICATION,
  OUTBOX_EVENT_SYSTEM_BROADCAST,
} from './notification.constants';
import type {
  ListNotificationReadQueryDto,
  MarkNotificationReadResponseDto,
  NotificationReadDetailDto,
  NotificationReadListItemDto,
  NotificationUnreadCountDto,
} from './notification.dto';

// 统一通知模块 S1 站内信渠道(第 28 模块 notifications 扩 controller)app 会员读取面业务逻辑
// (评审稿 docs/archive/reviews/unified-notification-dispatcher-review.md §5 / docs/archive/reviews/member-notification-review.md §7;镜像 content-read.service)。
//
// 入口仅全局 JwtAuthGuard;**不**挂 @Roles / @Public / RBAC;准入 = canUseApp(否则 403)+ 4 档可见性
// (复用 content.visibility 纯函数,去 public)全前置在 service;读者出参零敏感(无 authorUserId / visibleOrganizationIds /
// statusCode / readCount)。详情 / mark-read 命中不可见 / 不存在 → 31001 防枚举。
//
// 站内信增量(原 T0 ④):每项 read 已读标志 + mark-read 幂等(NotificationRead create + readCount 原子 +1
// 同事务；仅该 read 唯一键 P2002 兜底，二次 no-op 不重复增)+ unread-count(NOT EXISTS 子查询 reads.none)。
@Injectable()
export class NotificationReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly appIdentity: AppIdentityResolver,
    private readonly authz: AuthzService,
  ) {}

  // 准入:canUseApp=false(memberId=null / member 软删 / member 非 ACTIVE)→ 403(镜像 content-read)。
  // 返回非空 member(canUseApp=true 蕴含 member ACTIVE 非空)。
  private async assertCanUseAppOrThrow(currentUser: CurrentUserPayload): Promise<Member> {
    const access = await this.appIdentity.resolve(currentUser);
    if (!access.canUseApp || access.member === null) {
      throw new BizException(BizCode.FORBIDDEN);
    }
    return access.member;
  }

  // caller 上下文一次性解析(镜像 content-read.resolveCtx;isManagement 用 notification.read.record)。
  // 准入已确保是 ACTIVE member(canUseApp),故 isMember 恒 true;
  // formal 只认 gradeCode,activeOrgIds 只供 department 档。
  private async resolveCtx(
    currentUser: CurrentUserPayload,
    member: Pick<Member, 'id' | 'gradeCode'>,
  ): Promise<CallerVisibilityContext> {
    // 四类有效任职的读取口径与推送侧共用同一份 where(T5A;避免「某一处漏了 organization ACTIVE」)。
    const activeOrgIds = await resolveEffectiveOrganizationIds(this.prisma, member.id, new Date());
    // 读侧与推送侧不同:list where 需要 isManagement 恒求值(buildVisibilityWhere 要据此决定
    // 是否并入 management 档 OR 分支),故不做「仅 management 档才解析」的惰性收窄。
    const isManagement = await this.rbac.can(currentUser, NOTIFICATION_MANAGEMENT_READ_PERMISSION);
    return {
      isMember: true,
      isFormalMember: isFormalMemberGradeCode(member.gradeCode),
      activeOrgIds,
      isManagement,
    };
  }

  // 复用 content.visibility 的 list where(published + 命中可见档 OR);ContentWhereInput 与 NotificationWhereInput
  // 在可见性列(deletedAt / statusCode / visibilityCode / visibleOrganizationIds / OR)上结构同形 → 安全转型。
  private buildVisibleNotificationWhere(
    ctx: CallerVisibilityContext,
  ): Prisma.NotificationWhereInput {
    return buildVisibilityWhere(ctx) as unknown as Prisma.NotificationWhereInput;
  }

  // 会员 feed where(统一通知 S3;评审稿 §2.1):**广播可见 ∪ 本人定向**。
  // - 广播分支按 audienceType=broadcast **收窄**复用的可见档 where —— 杜绝定向行(其 visibilityCode='member')
  //   借广播可见档泄漏给他人(若不收窄,他人 member 会命中定向行的 member 可见档,= 越权)。
  // - 定向分支:audienceType=directed 且 recipientMemberId=本人 + published(他人不命中 → feed 不含 + 详情 31001 防枚举)。
  // 广播行 recipientMemberId 恒 null、定向行 audienceType 恒 directed,两分支互斥不重复计数。
  private buildFeedWhere(
    ctx: CallerVisibilityContext,
    memberId: string,
  ): Prisma.NotificationWhereInput {
    return {
      OR: [
        {
          audienceType: NOTIFICATION_AUDIENCE_BROADCAST,
          ...this.buildVisibleNotificationWhere(ctx),
        },
        {
          audienceType: NOTIFICATION_AUDIENCE_DIRECTED,
          recipientMemberId: memberId,
          statusCode: NOTIFICATION_STATUS_PUBLISHED,
          deletedAt: null,
        },
      ],
    };
  }

  // ============ 端点 9:会员列表(准入 + 4 档可见性 + 每项 read 标志)============
  async appList(
    currentUser: CurrentUserPayload,
    query: ListNotificationReadQueryDto,
  ): Promise<PageResultDto<NotificationReadListItemDto>> {
    const member = await this.assertCanUseAppOrThrow(currentUser);
    const ctx = await this.resolveCtx(currentUser, member);
    const where = this.buildFeedWhere(ctx, member.id);

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        // pinned desc → publishedAt desc(nulls last)→ createdAt desc(镜像 content feed)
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

    // read 标志:本页命中 NotificationRead 的 notificationId 集合(单次 IN 查询,无 N+1)。
    const readIds = await this.readNotificationIdSet(
      member.id,
      rows.map((r) => r.id),
    );
    const items = rows.map((r) => this.toReadListItemDto(r, readIds.has(r.id)));
    return { items, total, page: query.page, pageSize: query.pageSize };
  }

  // ============ 端点 10:会员详情(可见级闸 + 防枚举 404;不自动已读)============
  async appDetail(currentUser: CurrentUserPayload, id: string): Promise<NotificationReadDetailDto> {
    const member = await this.assertCanUseAppOrThrow(currentUser);
    const ctx = await this.resolveCtx(currentUser, member);
    const row = await this.findVisibleOrThrow(ctx, member.id, id);
    const [read, activity] = await Promise.all([
      this.hasRead(member.id, id),
      this.linkedActivity(row, member.id, currentUser),
    ]);
    return { ...this.toReadDetailDto(row, read), ...(activity ? { activityId: activity.id } : {}) };
  }

  // 系统站内通知使用投递意图的 id。仅在投递目标与当前可见活动都匹配时提供入口。
  private async linkedActivity(row: Notification, memberId: string, user: CurrentUserPayload) {
    if (row.sourceType !== NOTIFICATION_SOURCE_SYSTEM) return null;
    const target =
      row.audienceType === NOTIFICATION_AUDIENCE_DIRECTED
        ? {
            eventType: OUTBOX_EVENT_TARGETED_NOTIFICATION,
            destinationType: 'member',
            destinationRef: memberId,
          }
        : {
            eventType: OUTBOX_EVENT_SYSTEM_BROADCAST,
            destinationType: 'visibility',
            destinationRef: row.visibilityCode,
          };
    const intent = await this.prisma.notificationOutboxIntent.findFirst({
      where: { id: row.id, aggregateType: 'activity', ...target },
      select: { aggregateId: true },
    });
    if (!intent) return null;
    return this.prisma.activity.findFirst({
      where: visibleMemberActivityWhere(
        intent.aggregateId,
        memberId,
        new Date(),
        await this.authz.getActivityManagementScope(user),
      ),
      select: { id: true },
    });
  }

  // ============ 端点 11:标记已读(幂等;首插 readCount 原子 +1,P2002 兜底不重复增)============
  async markRead(
    currentUser: CurrentUserPayload,
    id: string,
  ): Promise<MarkNotificationReadResponseDto> {
    const member = await this.assertCanUseAppOrThrow(currentUser);
    const ctx = await this.resolveCtx(currentUser, member);
    // 对不存在 / 不可见 / 未发布 / 他人定向通知 → 31001 防侧信道(不可 mark-read 看不到的)。
    await this.findVisibleOrThrow(ctx, member.id, id);

    try {
      // 首插与反范式计数同事务：任一步失败都整体回滚，重试不会留下「已读但少计数」。
      await this.prisma.$transaction(async (tx) => {
        await tx.notificationRead.create({
          data: { notificationId: id, memberId: member.id },
        });
        await tx.notification.update({
          where: { id },
          data: { readCount: { increment: 1 } },
        });
      });
    } catch (err) {
      // 已读过(plain unique [notificationId, memberId] 撞)→ 幂等 no-op,**不**重复 +1 readCount。
      // target 必须同时且只含本幂等键两字段；其它 P2002 不得被误吞。
      if (this.isNotificationReadDuplicate(err)) {
        return { read: true };
      }
      throw err;
    }
    return { read: true };
  }

  // ============ 端点 12:未读数(badge;NOT EXISTS 子查询 reads.none)============
  async unreadCount(currentUser: CurrentUserPayload): Promise<NotificationUnreadCountDto> {
    const member = await this.assertCanUseAppOrThrow(currentUser);
    const ctx = await this.resolveCtx(currentUser, member);
    const where: Prisma.NotificationWhereInput = {
      // 广播可见 ∪ 本人定向(S3),AND 本人未读 = 不存在该 member 的 NotificationRead 行(none → NOT EXISTS)。
      ...this.buildFeedWhere(ctx, member.id),
      reads: { none: { memberId: member.id } },
    };
    const unreadCount = await this.prisma.notification.count({ where });
    return { unreadCount };
  }

  // ===== 私有 helper =====

  private isNotificationReadDuplicate(err: unknown): boolean {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
      return false;
    }
    const target = err.meta?.target;
    return (
      Array.isArray(target) &&
      target.length === 2 &&
      target.includes('notificationId') &&
      target.includes('memberId')
    );
  }

  // 取行 → 可见性判定(不可见 / 不存在统一 31001 防枚举)。
  // 广播:复用 content.visibility 单条判定(canSeeContent;含 published 前提)。
  // 定向(S3):仅 recipientMemberId=本人 + published 可见(他人 → 31001 防枚举,杜绝侧信道探测)。
  private async findVisibleOrThrow(
    ctx: CallerVisibilityContext,
    memberId: string,
    id: string,
  ): Promise<Notification> {
    const row = await this.prisma.notification.findFirst({ where: { id, deletedAt: null } });
    if (!row) {
      throw new BizException(BizCode.NOTIFICATION_NOT_FOUND);
    }
    const visible =
      row.audienceType === NOTIFICATION_AUDIENCE_DIRECTED
        ? row.recipientMemberId === memberId && row.statusCode === NOTIFICATION_STATUS_PUBLISHED
        : canSeeContent(ctx, row);
    if (!visible) {
      throw new BizException(BizCode.NOTIFICATION_NOT_FOUND);
    }
    return row;
  }

  private async hasRead(memberId: string, notificationId: string): Promise<boolean> {
    const found = await this.prisma.notificationRead.findUnique({
      where: { notificationId_memberId: { notificationId, memberId } },
      select: { id: true },
    });
    return found !== null;
  }

  private async readNotificationIdSet(
    memberId: string,
    notificationIds: string[],
  ): Promise<Set<string>> {
    if (notificationIds.length === 0) return new Set();
    const reads = await this.prisma.notificationRead.findMany({
      where: { memberId, notificationId: { in: notificationIds } },
      select: { notificationId: true },
    });
    return new Set(reads.map((r) => r.notificationId));
  }

  // ===== 读者出参构造(零 authorUserId / visibleOrganizationIds / statusCode / readCount)=====

  private toReadListItemDto(row: Notification, read: boolean): NotificationReadListItemDto {
    return {
      id: row.id,
      title: row.title,
      notificationTypeCode: row.notificationTypeCode,
      pinned: row.pinned,
      read,
      publishedAt: row.publishedAt,
      createdAt: row.createdAt,
    };
  }

  private toReadDetailDto(row: Notification, read: boolean): NotificationReadDetailDto {
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      notificationTypeCode: row.notificationTypeCode,
      visibilityCode: row.visibilityCode,
      pinned: row.pinned,
      read,
      publishedAt: row.publishedAt,
      createdAt: row.createdAt,
    };
  }
}
