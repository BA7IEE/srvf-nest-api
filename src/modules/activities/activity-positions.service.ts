import { assertAdminDraftVisible } from './activity-draft-access-query';
import { isPrivateDraft } from './activity-draft-privacy';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { DictItemStatus, DictTypeStatus, Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode, type BizCodeEntry } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import appConfig from '../../config/app.config';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuthzService } from '../authz/authz.service';
import type { ResourceRef } from '../authz/authz.types';
import { RbacService } from '../permissions/rbac.service';
import { ActivityNotificationProducer } from './activity-notification-producer';
import { freezeRegistrationRoster } from './activity-recipient-freeze';
import { assertActivityReadAudience, hostDepartmentMemberWhere } from './app-activity-visibility';
import { assertActivityStatusReadable } from './activity-access.service';
import { ActivityPositionAuditRecorder } from './activity-position-audit-recorder';
import { getActivityCapacityHeadroom } from './activity-capacity';
import {
  ActivityPositionResponseDto,
  CreateActivityPositionDto,
  UpdateActivityPositionDto,
} from './activity-positions.dto';
import { promoteActivityWaitlist } from './activity-waitlist-promotion';

const DICT_TYPE_ATTENDANCE_ROLE = 'attendance_role';
const DICT_TYPE_GENDER_REQUIREMENT = 'gender_requirement';
const ACTIVE_REGISTRATION_STATUS_CODES = ['pending', 'pass', 'waitlisted'] as const;

const ACTIVITY_POSITION_SELECT = {
  id: true,
  activityId: true,
  name: true,
  attendanceRoleCode: true,
  capacity: true,
  startAt: true,
  endAt: true,
  genderRequirementCode: true,
  description: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} as const satisfies Prisma.ActivityPositionSelect;

type ActivityPositionRow = Prisma.ActivityPositionGetPayload<{
  select: typeof ACTIVITY_POSITION_SELECT;
}>;
type PrismaTx = Prisma.TransactionClient;

interface ActivityWindow {
  id: string;
  startAt: Date;
  endAt: Date;
  capacity: number | null;
  statusCode: string;
  initiatorMemberId: string | null;
}

@Injectable()
export class ActivityPositionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditRecorder: ActivityPositionAuditRecorder,
    private readonly auditLogs: AuditLogsService,
    private readonly rbac: RbacService,
    private readonly authz: AuthzService,
    private readonly notificationProducer: ActivityNotificationProducer,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  async list(
    activityId: string,
    actor: CurrentUserPayload,
  ): Promise<ActivityPositionResponseDto[]> {
    return this.withReadableActivity(activityId, actor, (tx) =>
      this.listAfterAccessCheck(activityId, tx),
    );
  }

  // 后台由上面的受众校验放行，手机管理页由 loadManaged 核验发起人或协办职责。
  async listAfterAccessCheck(
    activityId: string,
    tx: PrismaTx = this.prisma,
  ): Promise<ActivityPositionResponseDto[]> {
    const rows = await tx.activityPosition.findMany({
      where: { activityId, deletedAt: null },
      select: ACTIVITY_POSITION_SELECT,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((activityPosition) => this.toResponseDto(activityPosition));
  }

  async findOne(
    activityId: string,
    activityPositionId: string,
    actor: CurrentUserPayload,
  ): Promise<ActivityPositionResponseDto> {
    return this.withReadableActivity(activityId, actor, async (tx) => {
      const position = await this.findActivityPositionOrThrow(tx, activityId, activityPositionId);
      return this.toResponseDto(position);
    });
  }

  async create(
    activityId: string,
    dto: CreateActivityPositionDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    authorization: 'rbac' | 'managed' = 'rbac',
  ): Promise<ActivityPositionResponseDto> {
    if (authorization === 'rbac') {
      await this.assertCanOrThrow(currentUser, 'activity.update.record', {
        type: 'activity',
        id: activityId,
      });
    } else if (!this.config.activityResponsibilityWorkflow.enabled) {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const activity = await this.lockActivityOrThrow(tx, activityId);
        await this.assertWorkflowMutationAllowed(tx, activity, currentUser);
        await this.assertNameAvailable(tx, activityId, dto.name);
        await this.assertDictionaryItemValid(
          tx,
          DICT_TYPE_ATTENDANCE_ROLE,
          dto.attendanceRoleCode,
          BizCode.ATTENDANCE_ROLE_CODE_INVALID,
        );
        if (dto.genderRequirementCode !== undefined && dto.genderRequirementCode !== null) {
          await this.assertDictionaryItemValid(
            tx,
            DICT_TYPE_GENDER_REQUIREMENT,
            dto.genderRequirementCode,
            BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
          );
        }

        const startAt = this.toNullableDate(dto.startAt);
        const endAt = this.toNullableDate(dto.endAt);
        this.assertTimeRangeValid(activity, startAt, endAt);
        this.assertCapacityValid(dto.capacity ?? null);
        await this.assertPositionCapacityWithinActivity(
          tx,
          activityId,
          activity.capacity,
          dto.capacity ?? null,
        );

        const activityPosition = await tx.activityPosition.create({
          data: {
            activityId,
            name: dto.name,
            attendanceRoleCode: dto.attendanceRoleCode,
            capacity: dto.capacity ?? null,
            startAt,
            endAt,
            genderRequirementCode: dto.genderRequirementCode ?? null,
            description: dto.description ?? null,
            sortOrder: dto.sortOrder ?? 0,
          },
          select: ACTIVITY_POSITION_SELECT,
        });

        await this.auditRecorder.logCreate({
          activityPosition,
          actorUserId: currentUser.id,
          actorRoleSnap: currentUser.role,
          auditMeta,
          tx,
        });
        return this.toResponseDto(activityPosition);
      });
    } catch (error) {
      this.rethrowNameConflict(error);
    }
  }

  async update(
    activityId: string,
    activityPositionId: string,
    dto: UpdateActivityPositionDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    authorization: 'rbac' | 'managed' = 'rbac',
  ): Promise<ActivityPositionResponseDto> {
    if (authorization === 'rbac') {
      await this.assertCanOrThrow(currentUser, 'activity.update.record', {
        type: 'activity',
        id: activityId,
      });
    } else if (!this.config.activityResponsibilityWorkflow.enabled) {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // 岗位 capacity 的 read-modify-write 基线必须在 Activity 锁后读取；锁对象不扩到岗位行。
        const activity = await this.lockActivityOrThrow(tx, activityId);
        await this.assertWorkflowMutationAllowed(tx, activity, currentUser);
        const current = await this.findActivityPositionOrThrow(tx, activityId, activityPositionId);
        let waitlistPromotionLimit: number | null | undefined;

        if (dto.name !== undefined) {
          await this.assertNameAvailable(tx, activityId, dto.name, activityPositionId);
        }
        if (dto.attendanceRoleCode !== undefined) {
          await this.assertDictionaryItemValid(
            tx,
            DICT_TYPE_ATTENDANCE_ROLE,
            dto.attendanceRoleCode,
            BizCode.ATTENDANCE_ROLE_CODE_INVALID,
          );
        }
        if (dto.genderRequirementCode !== undefined && dto.genderRequirementCode !== null) {
          await this.assertDictionaryItemValid(
            tx,
            DICT_TYPE_GENDER_REQUIREMENT,
            dto.genderRequirementCode,
            BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
          );
        }

        const nextStartAt =
          dto.startAt === undefined ? current.startAt : this.toNullableDate(dto.startAt);
        const nextEndAt = dto.endAt === undefined ? current.endAt : this.toNullableDate(dto.endAt);
        this.assertTimeRangeValid(activity, nextStartAt, nextEndAt);

        if (dto.capacity !== undefined) {
          this.assertCapacityValid(dto.capacity);
          await this.assertPositionCapacityWithinActivity(
            tx,
            activityId,
            activity.capacity,
            dto.capacity,
            activityPositionId,
          );
          const passCount = await tx.activityRegistration.count({
            where: {
              activityId,
              activityPositionId,
              statusCode: 'pass',
              deletedAt: null,
            },
          });
          if (dto.capacity !== null && dto.capacity < passCount) {
            throw new BizException(BizCode.ACTIVITY_POSITION_CAPACITY_INVALID);
          }
          if (current.capacity !== null) {
            if (dto.capacity === null) {
              waitlistPromotionLimit = null;
            } else if (dto.capacity > current.capacity) {
              waitlistPromotionLimit = dto.capacity - current.capacity;
            }
          }
          const activityPassCount = await tx.activityRegistration.count({
            where: { activityId, statusCode: 'pass', deletedAt: null },
          });
          const activityHeadroom = getActivityCapacityHeadroom(
            activity.capacity,
            activityPassCount,
          );
          if (activityHeadroom !== null && waitlistPromotionLimit !== undefined) {
            waitlistPromotionLimit =
              waitlistPromotionLimit === null
                ? activityHeadroom
                : Math.min(waitlistPromotionLimit, activityHeadroom);
          }
        }

        const data: Prisma.ActivityPositionUncheckedUpdateInput = {};
        if (dto.name !== undefined) data.name = dto.name;
        if (dto.attendanceRoleCode !== undefined) {
          data.attendanceRoleCode = dto.attendanceRoleCode;
        }
        if (dto.capacity !== undefined) data.capacity = dto.capacity;
        if (dto.startAt !== undefined) data.startAt = nextStartAt;
        if (dto.endAt !== undefined) data.endAt = nextEndAt;
        if (dto.genderRequirementCode !== undefined) {
          data.genderRequirementCode = dto.genderRequirementCode;
        }
        if (dto.description !== undefined) data.description = dto.description;
        if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;

        const updated = await tx.activityPosition.update({
          where: { id: activityPositionId },
          data,
          select: ACTIVITY_POSITION_SELECT,
        });
        await this.auditRecorder.logUpdate({
          before: current,
          after: updated,
          changedFields: Object.keys(dto),
          actorUserId: currentUser.id,
          actorRoleSnap: currentUser.role,
          auditMeta,
          tx,
        });
        const promotion =
          waitlistPromotionLimit !== undefined
            ? await promoteActivityWaitlist({
                activityId,
                activityPositionId,
                maxPromotions: waitlistPromotionLimit,
                actorUserId: currentUser.id,
                actorRoleSnap: currentUser.role,
                auditMeta,
                tx,
                auditLogs: this.auditLogs,
              })
            : { activityTitle: '活动', promoted: [] };
        await this.notificationProducer.enqueueWaitlistPromotions(tx, {
          activityTitle: promotion.activityTitle,
          promoted: promotion.promoted,
          cohort: await freezeRegistrationRoster(tx, {
            cohortKey: `waitlist-promote:position:${activityPositionId}:${updated.updatedAt.toISOString()}`,
            aggregateType: 'activity_registration',
            aggregateIds: promotion.promoted.map((item) => item.registrationId),
            basisRef: [`activityPosition:${activityPositionId}`],
            memberIds: promotion.promoted.map((item) => item.memberId),
            at: updated.updatedAt,
          }),
        });
        return this.toResponseDto(updated);
      });
    } catch (error) {
      this.rethrowNameConflict(error);
    }
  }

  async softDelete(
    activityId: string,
    activityPositionId: string,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    authorization: 'rbac' | 'managed' = 'rbac',
  ): Promise<ActivityPositionResponseDto> {
    if (authorization === 'rbac') {
      await this.assertCanOrThrow(currentUser, 'activity.update.record', {
        type: 'activity',
        id: activityId,
      });
    } else if (!this.config.activityResponsibilityWorkflow.enabled) {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }

    return this.prisma.$transaction(async (tx) => {
      const activity = await this.lockActivityOrThrow(tx, activityId);
      await this.assertWorkflowMutationAllowed(tx, activity, currentUser);
      const current = await this.findActivityPositionOrThrow(tx, activityId, activityPositionId);
      const activeRegistrationCount = await tx.activityRegistration.count({
        where: {
          activityId,
          activityPositionId,
          statusCode: { in: [...ACTIVE_REGISTRATION_STATUS_CODES] },
          deletedAt: null,
        },
      });
      if (activeRegistrationCount > 0) {
        throw new BizException(BizCode.ACTIVITY_POSITION_HAS_ACTIVE_REGISTRATIONS);
      }

      const deleted = await tx.activityPosition.update({
        where: { id: activityPositionId },
        data: { deletedAt: new Date() },
        select: ACTIVITY_POSITION_SELECT,
      });
      await this.auditRecorder.logSoftDelete({
        before: current,
        after: deleted,
        actorUserId: currentUser.id,
        actorRoleSnap: currentUser.role,
        auditMeta,
        tx,
      });
      return this.toResponseDto(deleted);
    });
  }

  private async assertCanOrThrow(
    currentUser: CurrentUserPayload,
    action: string,
    ref?: ResourceRef,
  ): Promise<void> {
    const decision = await this.authz.explain(currentUser, action, ref);
    if (decision.allow) return;
    if (
      ref !== undefined &&
      decision.reason === 'resource_not_found' &&
      (await this.rbac.can(currentUser, action))
    ) {
      return;
    }
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }

  private withReadableActivity<T>(
    activityId: string,
    actor: CurrentUserPayload,
    read: (tx: PrismaTx) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        const row = await tx.activity.findFirst({
          where: notDeletedWhere({ id: activityId }),
          select: {
            id: true,
            statusCode: true,
            archivedFromStatusCode: true,
            publishedAt: true,
            visibilityCode: true,
            organizationId: true,
            initiatorMemberId: true,
          },
        });
        if (!row) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
        await assertAdminDraftVisible(tx, row, actor);
        assertActivityStatusReadable(row.statusCode, actor);
        const audience = await assertActivityReadAudience(tx, this.authz, row, actor);
        // internal 在队员端可见，不能据此跨部门读取后台岗位。管理范围外只认承办部门的有效归属。
        if (row.visibilityCode === 'internal' && audience !== 'manager') {
          if (!actor.memberId) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
          const member = await tx.activity.findFirst({
            where: notDeletedWhere({
              id: activityId,
              ...hostDepartmentMemberWhere(actor.memberId, new Date()),
            }),
            select: { id: true },
          });
          if (!member) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
        }
        return read(tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async lockActivityOrThrow(tx: PrismaTx, activityId: string): Promise<ActivityWindow> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Activity"
      WHERE id = ${activityId} AND "deletedAt" IS NULL
      FOR UPDATE
    `;
    if (locked.length === 0) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const activity = await tx.activity.findUnique({
      where: { id: activityId },
      select: {
        id: true,
        startAt: true,
        endAt: true,
        capacity: true,
        statusCode: true,
        archivedFromStatusCode: true,
        publishedAt: true,
        initiatorMemberId: true,
      },
    });
    if (activity === null) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    return activity;
  }

  private async assertWorkflowMutationAllowed(
    tx: PrismaTx,
    activity: ActivityWindow,
    currentUser: CurrentUserPayload,
  ): Promise<void> {
    if (isPrivateDraft(activity)) {
      const actor = await loadActiveUserIdentityInTx(tx, currentUser.id);
      if (!actor || actor.memberId !== currentUser.memberId || actor.role !== currentUser.role)
        throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      await assertAdminDraftVisible(tx, activity, actor);
    }
    if (!this.config.activityResponsibilityWorkflow.enabled) return;
    const pendingReview = await tx.activityPublishReview.count({
      where: { activityId: activity.id, status: 'pending' },
    });
    if (pendingReview > 0) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    }
    if (activity.statusCode === 'published') {
      throw new BizException(BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
    }
    if (activity.statusCode !== 'draft') {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }
  }

  private async assertPositionCapacityWithinActivity(
    tx: PrismaTx,
    activityId: string,
    activityCapacity: number | null,
    nextCapacity: number | null,
    excludedActivityPositionId?: string,
  ): Promise<void> {
    if (activityCapacity === null) return;
    const siblings = await tx.activityPosition.findMany({
      where: {
        activityId,
        deletedAt: null,
        ...(excludedActivityPositionId === undefined
          ? {}
          : { id: { not: excludedActivityPositionId } }),
      },
      select: { capacity: true },
    });
    if (nextCapacity === null || siblings.some((sibling) => sibling.capacity === null)) {
      throw new BizException(BizCode.ACTIVITY_POSITION_CAPACITY_INVALID);
    }
    const positionCapacityTotal = siblings.reduce(
      (total, sibling) => total + (sibling.capacity ?? 0),
      nextCapacity,
    );
    if (positionCapacityTotal > activityCapacity) {
      throw new BizException(BizCode.ACTIVITY_POSITION_CAPACITY_INVALID);
    }
  }

  private async findActivityPositionOrThrow(
    client: Pick<PrismaService, 'activityPosition'>,
    activityId: string,
    activityPositionId: string,
  ): Promise<ActivityPositionRow> {
    const activityPosition = await client.activityPosition.findFirst({
      where: { id: activityPositionId, activityId, deletedAt: null },
      select: ACTIVITY_POSITION_SELECT,
    });
    if (activityPosition === null) {
      throw new BizException(BizCode.ACTIVITY_POSITION_NOT_FOUND);
    }
    return activityPosition;
  }

  private async assertNameAvailable(
    client: Pick<PrismaService, 'activityPosition'>,
    activityId: string,
    name: string,
    excludedActivityPositionId?: string,
  ): Promise<void> {
    const duplicate = await client.activityPosition.findFirst({
      where: {
        activityId,
        name,
        deletedAt: null,
        ...(excludedActivityPositionId === undefined
          ? {}
          : { id: { not: excludedActivityPositionId } }),
      },
      select: { id: true },
    });
    if (duplicate !== null) {
      throw new BizException(BizCode.ACTIVITY_POSITION_NAME_ALREADY_EXISTS);
    }
  }

  private async assertDictionaryItemValid(
    client: Pick<PrismaService, 'dictItem'>,
    typeCode: string,
    code: string,
    biz: BizCodeEntry,
  ): Promise<void> {
    const item = await client.dictItem.findFirst({
      where: {
        code,
        status: DictItemStatus.ACTIVE,
        deletedAt: null,
        type: {
          code: typeCode,
          status: DictTypeStatus.ACTIVE,
          deletedAt: null,
        },
      },
      select: { id: true },
    });
    if (item === null) throw new BizException(biz);
  }

  private assertTimeRangeValid(
    activity: ActivityWindow,
    startAt: Date | null,
    endAt: Date | null,
  ): void {
    if ((startAt === null) !== (endAt === null)) {
      throw new BizException(BizCode.ACTIVITY_POSITION_TIME_RANGE_INVALID);
    }
    if (
      startAt !== null &&
      endAt !== null &&
      (startAt.getTime() >= endAt.getTime() ||
        startAt.getTime() < activity.startAt.getTime() ||
        endAt.getTime() > activity.endAt.getTime())
    ) {
      throw new BizException(BizCode.ACTIVITY_POSITION_TIME_RANGE_INVALID);
    }
  }

  private assertCapacityValid(capacity: number | null): void {
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1)) {
      throw new BizException(BizCode.ACTIVITY_POSITION_CAPACITY_INVALID);
    }
  }

  private toNullableDate(value: string | null | undefined): Date | null {
    return value === undefined || value === null ? null : new Date(value);
  }

  private rethrowNameConflict(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new BizException(BizCode.ACTIVITY_POSITION_NAME_ALREADY_EXISTS);
    }
    throw error;
  }

  private toResponseDto(activityPosition: ActivityPositionRow): ActivityPositionResponseDto {
    return {
      activityPositionId: activityPosition.id,
      activityId: activityPosition.activityId,
      name: activityPosition.name,
      attendanceRoleCode: activityPosition.attendanceRoleCode,
      capacity: activityPosition.capacity,
      startAt: activityPosition.startAt,
      endAt: activityPosition.endAt,
      genderRequirementCode: activityPosition.genderRequirementCode,
      description: activityPosition.description,
      sortOrder: activityPosition.sortOrder,
      createdAt: activityPosition.createdAt,
      updatedAt: activityPosition.updatedAt,
    };
  }
}
