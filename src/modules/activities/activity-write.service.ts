import { registrationWriteColumns } from './activity-registration-write';
import { ActivityCreationLogin, lockManagedDraftReceipt } from './activity-creation-login';
import { assertDraftVisible } from './activity-draft-privacy';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { QualificationRuleSetVersionService } from './qualification-rule-set-version.service';
import { DEFAULT_ACTIVITY_VISIBILITY } from './activity-visibility-codes';
import {
  assertActivityMapLocation,
  assertLocationEdit,
  assertStoredMapLocations,
  cleanSupplement,
  invalidMapLocation,
} from './activity-map-location';
import { randomUUID } from 'node:crypto';
import { assertActivityMarkdown, assertActivityMarkdownReferences } from './activity-markdown';
import { syncOrdinaryPrimaryPlace } from './activity-place-writer';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Prisma, Role } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { claimAtStatus } from '../../common/prisma/claim-at-status.util';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { PrismaService } from '../../database/prisma.service';
import appConfig from '../../config/app.config';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { InsuranceRequirementService } from '../insurances/insurance-requirement.service';
import { ActivityResponseDto, CreateActivityDto, UpdateActivityDto } from './activities.dto';
import { toResponseDto } from './activity-presenter';
import { ActivityImageSigningService } from './activity-image-signing.service';
import { ActivityAuditRecorder } from './activity-audit-recorder';
import { ActivityStateMachine } from './activity-state-machine';
import { promoteActivityWaitlist } from './activity-waitlist-promotion';
import { ActivityInitiationPolicy } from './activity-initiation-policy';
import { ActivityNotificationProducer } from './activity-notification-producer';
import { freezeRegistrationRoster } from './activity-recipient-freeze';
import { ActivityAllocationModeService } from './activity-allocation-mode.service';
import { creationRequestHash, MANAGED_DRAFT_CREATION_COMMAND } from './activity-creation-command';
import {
  ActivityAccessService,
  ACTIVE_REGISTRATION_STATUS_CODES,
  ACTIVITY_STATUS_DRAFT,
  ACTIVITY_STATUS_PUBLISHED,
  DICT_TYPE_ACTIVITY_TYPE,
  DICT_TYPE_GENDER_REQUIREMENT,
  PUBLISHED_ACTIVITY_DISPLAY_FIELD_SET,
  TERMINAL_ACTIVITY_STATUS_CODES,
  TERMINAL_ACTIVITY_UPDATE_FIELDS,
  activitySafeSelect,
} from './activity-access.service';

function nullableDate(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

/*
 * 活动的**建单与改单族**(Phase 6-B 第三域第三刀,§3.2)。
 *
 * create / update 两个入口。update 单方法 337 物理行,是本域最大的单体 ——
 * 它同时承载草稿改单、已发布展示位改单与 v1.1 配置改单三条语义。
 * ⚠️ 本刀是**纯迁移**,不拆它的方法体:拆方法体是行为变更,应另立一刀,
 * 且需先有覆盖其三条语义分支的测试。
 *
 * ⚠️ 判权与域校验经 this.access,调用点仍在本类各方法体内 —— 不接受「上游已判过」的入参。
 */
@Injectable()
export class ActivityWriteService {
  constructor(
    private readonly prisma: PrismaService,
    // P2-14 刀 A:封面 / 图集对外是现签 URL,presenter 纯函数不取数,故在此解析后传入。
    private readonly images: ActivityImageSigningService,
    // 多段共用的判权 / 聚合根装载 / 域校验:调用点仍在本类各方法体内。
    private readonly access: ActivityAccessService,
    private readonly activityAuditRecorder: ActivityAuditRecorder,
    private readonly activityStateMachine: ActivityStateMachine,
    private readonly allocationModes: ActivityAllocationModeService,
    private readonly auditLogs: AuditLogsService,
    private readonly initiationPolicy: ActivityInitiationPolicy,
    private readonly insuranceRequirement: InsuranceRequirementService,
    private readonly notificationProducer: ActivityNotificationProducer,
    @Inject(appConfig.KEY) private readonly config: ConfigType<typeof appConfig>,
    private readonly qualifications: QualificationRuleSetVersionService,
  ) {}

  async create(
    dto: CreateActivityDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    authorization: 'rbac' | 'managed' = 'rbac',
    operationKey?: string,
    login = new ActivityCreationLogin(currentUser),
  ): Promise<ActivityResponseDto> {
    await this.assertCreateAllowed(dto, currentUser, authorization);
    const receipt =
      authorization === 'managed' && operationKey !== undefined
        ? {
            actorUserId: currentUser.id,
            commandCode: MANAGED_DRAFT_CREATION_COMMAND,
            operationKey,
          }
        : null;
    return this.prisma.$transaction(async (tx) => {
      if (authorization === 'managed') await login.current(tx);
      const requestHash = receipt
        ? creationRequestHash(receipt.commandCode, currentUser.id, dto)
        : null;
      if (receipt) {
        const lockKey = JSON.stringify([
          receipt.commandCode,
          receipt.actorUserId,
          receipt.operationKey,
        ]);
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
        const existing = await tx.activityCreationCommandReceipt.findUnique({
          where: { actorUserId_commandCode_operationKey: receipt },
          select: { requestHash: true, activityId: true },
        });
        if (existing) {
          await lockManagedDraftReceipt(tx, existing.activityId);
          const actor = await login.lock(tx);
          if (existing.requestHash !== requestHash) throw new BizException(BizCode.BAD_REQUEST);
          const activity = await tx.activity.findFirst({
            where: { id: existing.activityId, deletedAt: null },
            select: activitySafeSelect,
          });
          if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
          assertDraftVisible(activity, actor.memberId);
          await this.initiationPolicy.resolveOrdinaryInitiator(
            actor,
            activity.organizationId,
            tx,
            dto.initiatorMemberId,
          );
          return toResponseDto(activity, await this.images.signImages(activity));
        }
      }
      assertActivityMapLocation(dto);
      // Only the original privileged admin command may designate a different initiator.
      // Its override and formal-initiator checks still run inside materializeDraft.
      const delegated =
        authorization === 'rbac' &&
        dto.initiatorMemberId !== undefined &&
        dto.initiatorMemberId !== currentUser.memberId;
      const ordinary = this.config.activityResponsibilityWorkflow.enabled && !delegated;
      if (ordinary && !currentUser.memberId)
        throw new BizException(BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
      const actor = ordinary
        ? await login.lock(tx)
        : await this.initiationPolicy.resolveLegacyCreator(currentUser, dto.organizationId, tx);
      const created = await this.materializeDraft(tx, dto, actor, ordinary);
      if (dto.gradeCodes?.length)
        await this.qualifications.setDraftGrades(tx, created.id, dto.gradeCodes);

      if (receipt && requestHash) {
        await tx.activityCreationCommandReceipt.create({
          data: { ...receipt, requestHash, activityId: created.id, managedWithoutTemplate: true },
        });
      }
      await this.activityAuditRecorder.logCreate({
        created,
        actorUserId: actor.id,
        actorRoleSnap: actor.role,
        nextStatusCode: ACTIVITY_STATUS_DRAFT,
        auditMeta,
        tx,
      });
      return toResponseDto(created, await this.images.signImages(created));
    });
  }

  /** B6 owns the root transaction and its minimal creation audit; no nested transaction/signing. */
  async createDraftWithinTransaction(
    tx: Prisma.TransactionClient,
    dto: CreateActivityDto,
    currentUser: CurrentUserPayload,
  ) {
    await this.assertCreateAllowed(dto, currentUser, 'managed');
    return this.materializeDraft(tx, dto, currentUser);
  }

  private async assertCreateAllowed(
    dto: CreateActivityDto,
    currentUser: CurrentUserPayload,
    authorization: 'rbac' | 'managed',
  ): Promise<void> {
    if (authorization === 'rbac') {
      await this.access.assertCanOrThrow(currentUser, 'activity.create.record');
    } else if (!this.config.activityResponsibilityWorkflow.enabled) {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }
    if (dto.gradeCodes?.length && !this.config.activityResponsibilityWorkflow.enabled)
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    const startAt = new Date(dto.startAt);
    const endAt = new Date(dto.endAt);
    // Service callers may bypass Controller ValidationPipe; new runtime creates never rely on the
    // Prisma default as an implicit allocation policy.
    this.allocationModes.assertValidMode(dto.allocationModeCode);
    this.access.assertStartEndValid(startAt, endAt);
    this.access.assertRegistrationDeadlineValid(
      dto.registrationDeadline !== undefined ? nullableDate(dto.registrationDeadline) : null,
      endAt,
    );
    this.access.assertV11DraftConfiguration(dto);
  }

  private async materializeDraft(
    tx: Prisma.TransactionClient,
    dto: CreateActivityDto,
    currentUser: CurrentUserPayload,
    ordinary = false,
  ) {
    const startAt = new Date(dto.startAt);
    const endAt = new Date(dto.endAt);
    const initiatorMemberId = ordinary
      ? await this.initiationPolicy.resolveOrdinaryInitiator(
          currentUser,
          dto.organizationId,
          tx,
          dto.initiatorMemberId,
        )
      : this.config.activityResponsibilityWorkflow.enabled
        ? await this.initiationPolicy.resolveInitiator(
            currentUser,
            dto.organizationId,
            dto.initiatorMemberId,
            tx,
          )
        : currentUser.memberId;
    await this.access.assertDictItemValid(
      DICT_TYPE_ACTIVITY_TYPE,
      dto.activityTypeCode,
      BizCode.ACTIVITY_TYPE_CODE_INVALID,
      tx,
    );
    if (dto.genderRequirementCode !== undefined) {
      await this.access.assertDictItemValid(
        DICT_TYPE_GENDER_REQUIREMENT,
        dto.genderRequirementCode,
        BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
        tx,
      );
    }
    await this.access.assertOrganizationValidAndNonRoot(dto.organizationId, tx, {
      requireActive: true,
    });

    const data: Prisma.ActivityUncheckedCreateInput = {
      title: dto.title,
      activityTypeCode: dto.activityTypeCode,
      allocationModeCode: dto.allocationModeCode,
      organizationId: dto.organizationId,
      startAt,
      endAt,
      location: dto.location.trim(),
      isOnline: dto.isOnline ?? false,
      locationSupplement: cleanSupplement(dto.locationSupplement),
      statusCode: ACTIVITY_STATUS_DRAFT,
      ...(initiatorMemberId ? { initiatorMemberId } : {}),
    };
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.capacity !== undefined) data.capacity = dto.capacity;
    if (dto.genderRequirementCode !== undefined) {
      data.genderRequirementCode = dto.genderRequirementCode;
    }
    if (dto.registrationDeadline !== undefined) {
      data.registrationDeadline = nullableDate(dto.registrationDeadline);
    }
    if (dto.registrationNotes !== undefined) data.registrationNotes = dto.registrationNotes;
    if (dto.requiresInsurance !== undefined) {
      data.requiresInsurance = dto.requiresInsurance;
    }
    Object.assign(
      data,
      registrationWriteColumns(
        {},
        { ...dto, visibilityCode: dto.visibilityCode ?? DEFAULT_ACTIVITY_VISIBILITY },
      ),
    );
    if (dto.defaultCheckInRadiusMeters !== undefined) {
      data.defaultCheckInRadiusMeters = dto.defaultCheckInRadiusMeters;
    }
    if (dto.defaultLocationRequired !== undefined) {
      data.defaultLocationRequired = dto.defaultLocationRequired;
    }
    if (dto.archiveWaitingDays !== undefined) {
      data.archiveWaitingDays = dto.archiveWaitingDays;
    }
    if (dto.registrationSchema !== undefined) {
      data.registrationSchema = dto.registrationSchema as Prisma.InputJsonValue;
    }
    if (dto.content !== undefined) {
      assertActivityMarkdown(dto.content);
      await assertActivityMarkdownReferences(tx, null, dto.content);
      data.content = { format: dto.content.format, body: dto.content.body };
    }
    if (dto.locationLongitude !== undefined) data.locationLongitude = dto.locationLongitude;
    if (dto.locationLatitude !== undefined) data.locationLatitude = dto.locationLatitude;

    const created = await tx.activity.create({
      data,
      select: activitySafeSelect,
    });

    return created;
  }

  async update(
    id: string,
    dto: UpdateActivityDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    authorization: 'rbac' | 'managed' = 'rbac',
    expectedDraftUpdatedAt?: string,
  ): Promise<ActivityResponseDto> {
    if (authorization === 'rbac') {
      await this.access.assertCanOrThrow(currentUser, 'activity.update.record', {
        type: 'activity',
        id,
      });
    } else if (!this.config.activityResponsibilityWorkflow.enabled) {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }
    if (dto.allocationModeCode !== undefined) {
      this.allocationModes.assertValidMode(dto.allocationModeCode);
    }
    return this.prisma.$transaction(async (tx) => {
      // 所有活动写入口统一先锁 Activity，再重读状态、时间窗、岗位与 passCount 基线。
      const current =
        authorization === 'managed'
          ? await this.access.lockAndFindManagedActivityOrThrow(id, currentUser, tx)
          : await this.access.lockAndFindActivityOrThrow(id, tx, currentUser);

      if (dto.gradeCodes !== undefined) {
        // The activity lock can outlive a role or department assignment.
        const actor = await loadActiveUserIdentityInTx(tx, currentUser.id);
        if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
        if (authorization === 'rbac')
          await this.access.assertCanOrThrow(
            actor,
            'activity.update.record',
            { type: 'activity', id },
            tx,
          );
        if (
          actor.role !== currentUser.role ||
          actor.memberId !== currentUser.memberId ||
          (actor.role !== Role.SUPER_ADMIN &&
            (!actor.memberId || current.initiatorMemberId !== actor.memberId))
        )
          throw new BizException(
            authorization === 'managed' ? BizCode.ACTIVITY_NOT_FOUND : BizCode.FORBIDDEN,
          );
        if (dto.gradeCodes.length && !this.config.activityResponsibilityWorkflow.enabled)
          throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
      }
      if (dto.gradeCodes !== undefined && current.statusCode !== ACTIVITY_STATUS_DRAFT) {
        throw new BizException(
          current.statusCode === ACTIVITY_STATUS_PUBLISHED
            ? BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED
            : BizCode.ACTIVITY_STATUS_INVALID,
        );
      }
      if (current.statusCode === ACTIVITY_STATUS_DRAFT) {
        await this.allocationModes.assertLockedActivityConsistent(tx, {
          ...current,
          allocationModeCode: dto.allocationModeCode ?? current.allocationModeCode,
        });
      }

      // App 草稿写先裁定状态；已发布活动即使请求体恰有别的校验问题，也必须明确
      // 告知客户端走 change review，不能因参数校验掩掉阶段语义。
      if (authorization !== 'managed') this.access.assertV11DraftConfiguration(dto);

      if (this.config.activityResponsibilityWorkflow.enabled) {
        const publishedDisplayOnly =
          current.statusCode === ACTIVITY_STATUS_PUBLISHED && this.isPublishedDisplayOnly(dto);
        if (authorization === 'managed') {
          // Published 只有这一个显式展示白名单可走原 PATCH；其余字段仍必须走 change review。
          if (current.statusCode !== 'draft' && !publishedDisplayOnly) {
            throw new BizException(
              current.statusCode === ACTIVITY_STATUS_PUBLISHED
                ? BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED
                : BizCode.ACTIVITY_STATUS_INVALID,
            );
          }
          if (!publishedDisplayOnly) {
            const pendingReview = await tx.activityPublishReview.count({
              where: { activityId: id, status: 'pending' },
            });
            if (pendingReview > 0) {
              throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
            }
          }
          if (!publishedDisplayOnly) this.access.assertV11DraftConfiguration(dto);
        } else {
          if (!publishedDisplayOnly) {
            const pendingReview = await tx.activityPublishReview.count({
              where: { activityId: id, status: 'pending' },
            });
            if (pendingReview > 0) {
              throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
            }
          }
          if (current.statusCode === ACTIVITY_STATUS_PUBLISHED && !publishedDisplayOnly) {
            throw new BizException(BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
          }
        }
      }

      if (
        expectedDraftUpdatedAt !== undefined &&
        (current.statusCode !== ACTIVITY_STATUS_DRAFT ||
          current.updatedAt.getTime() !== Date.parse(expectedDraftUpdatedAt))
      ) {
        throw new BizException(BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
      }

      if (current.statusCode === ACTIVITY_STATUS_PUBLISHED && dto.content !== undefined) {
        throw new BizException(BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
      }

      // Q-A12:cancelled 拒改(沿 ActivityStateMachine update decision)。
      const transition = this.activityStateMachine.decide('update', current.statusCode);
      if (!transition.allowed) {
        throw new BizException(transition.biz);
      }
      if (
        TERMINAL_ACTIVITY_STATUS_CODES.has(current.statusCode) &&
        Object.keys(dto).some(
          (field) => !TERMINAL_ACTIVITY_UPDATE_FIELDS.has(field as keyof UpdateActivityDto),
        )
      ) {
        throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
      }

      // 字典校验(传入时)
      if (dto.activityTypeCode !== undefined) {
        await this.access.assertDictItemValid(
          DICT_TYPE_ACTIVITY_TYPE,
          dto.activityTypeCode,
          BizCode.ACTIVITY_TYPE_CODE_INVALID,
          tx,
        );
      }
      if (dto.genderRequirementCode !== undefined) {
        await this.access.assertDictItemValid(
          DICT_TYPE_GENDER_REQUIREMENT,
          dto.genderRequirementCode,
          BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
          tx,
        );
      }
      if (dto.organizationId !== undefined) {
        const organizationChanged = dto.organizationId !== current.organizationId;
        if (this.config.activityResponsibilityWorkflow.enabled && organizationChanged) {
          if (!current.initiatorMemberId) {
            throw new BizException(BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
          }
          // Moving a draft must follow the same ordinary-actor rule as create/template/clone:
          // active login, effective target-department membership and target B publication scope.
          await this.initiationPolicy.resolveOrdinaryInitiator(
            currentUser,
            dto.organizationId,
            tx,
            current.initiatorMemberId,
          );
        } else {
          // An existing draft in an inactive organization can still be edited without changing its organizer.
          await this.access.assertOrganizationValidAndNonRoot(dto.organizationId, tx, {
            requireActive: organizationChanged,
          });
        }
      }

      // 起止时间 + 报名截止复校(任一字段变化时,用合并后值)
      const nextStart = dto.startAt !== undefined ? new Date(dto.startAt) : current.startAt;
      const nextEnd = dto.endAt !== undefined ? new Date(dto.endAt) : current.endAt;
      if (
        dto.startAt !== undefined ||
        dto.endAt !== undefined ||
        dto.registrationDeadline !== undefined
      ) {
        const nextDeadline =
          dto.registrationDeadline !== undefined
            ? nullableDate(dto.registrationDeadline)
            : current.registrationDeadline;
        this.access.assertStartEndValid(nextStart, nextEnd);
        this.access.assertRegistrationDeadlineValid(nextDeadline, nextEnd);
        if (dto.startAt !== undefined || dto.endAt !== undefined) {
          await this.access.assertLivePositionWindowsWithinActivity(
            current.id,
            nextStart,
            nextEnd,
            tx,
          );
          await this.access.assertLiveSessionWindowsWithinActivity(
            current.id,
            nextStart,
            nextEnd,
            tx,
          );
        }
      }

      await this.insuranceRequirement.assertActivityInsuranceLifecycleMutable(
        {
          id: current.id,
          requiresInsurance: current.requiresInsurance,
          startAt: current.startAt,
          endAt: current.endAt,
        },
        {
          requiresInsurance: dto.requiresInsurance ?? current.requiresInsurance,
          startAt: nextStart,
          endAt: nextEnd,
        },
        tx,
      );

      let waitlistPromotionLimit: number | null | undefined;
      if (dto.capacity !== undefined) {
        // delta / live 岗位 / passCount 基线都必须在 Activity 聚合锁后读取；否则并发 / 重试
        // 可能各自按陈旧 capacity 计算递补 delta，或在岗位形态已变化时仍沿 Activity.capacity 判闸。
        const locked = await tx.activity.findUniqueOrThrow({
          where: { id: current.id },
          select: {
            capacity: true,
            activityPositions: {
              where: { deletedAt: null },
              select: { id: true },
              take: 1,
            },
          },
        });
        const passCount = await tx.activityRegistration.count({
          where: notDeletedWhere({ activityId: current.id, statusCode: 'pass' }),
        });
        if (dto.capacity !== null && dto.capacity < passCount) {
          throw new BizException(BizCode.ACTIVITY_CAPACITY_INVALID);
        }
        const livePositionCapacities = await tx.activityPosition.findMany({
          where: { activityId: current.id, deletedAt: null },
          select: { capacity: true },
        });
        if (
          dto.capacity !== null &&
          (livePositionCapacities.some((position) => position.capacity === null) ||
            livePositionCapacities.reduce(
              (total, position) => total + (position.capacity ?? 0),
              0,
            ) > dto.capacity)
        ) {
          throw new BizException(BizCode.ACTIVITY_CAPACITY_INVALID);
        }
        // B-D1（维护者 2026-08-01 拍板）：名额语义在岗位上，`Activity.capacity` 只是总上限 ——
        // 有 live 岗位时编辑它**不触发递补**，放人走岗位名额那条路（岗位扩容只递补本岗候补）。
        // 无 live 岗位活动的扩容递补行为逐字保持：调大按 delta、改无限递补全部、缩容不递补。
        const hasLiveActivityPositions = locked.activityPositions.length > 0;
        if (!hasLiveActivityPositions && locked.capacity !== null) {
          if (dto.capacity === null) {
            waitlistPromotionLimit = null;
          } else if (dto.capacity > locked.capacity) {
            waitlistPromotionLimit = dto.capacity - locked.capacity;
          }
        }
      }

      const data: Prisma.ActivityUpdateInput = {};
      if (dto.title !== undefined) data.title = dto.title;
      if (dto.activityTypeCode !== undefined) data.activityTypeCode = dto.activityTypeCode;
      if (dto.allocationModeCode !== undefined) data.allocationModeCode = dto.allocationModeCode;
      if (dto.organizationId !== undefined) {
        data.organization = { connect: { id: dto.organizationId } };
      }
      if (dto.startAt !== undefined) data.startAt = new Date(dto.startAt);
      if (dto.endAt !== undefined) data.endAt = new Date(dto.endAt);
      const online = dto.isOnline ?? current.isOnline;
      const modeChanged = dto.isOnline !== undefined && dto.isOnline !== current.isOnline;
      if (online && dto.defaultLocationRequired) invalidMapLocation();
      assertLocationEdit(
        online,
        {
          address: current.location,
          required: current.defaultLocationRequired,
          longitude: current.locationLongitude,
          latitude: current.locationLatitude,
        },
        {
          address: dto.location?.trim(),
          longitude: dto.locationLongitude,
          latitude: dto.locationLatitude,
          locationSupplement: dto.locationSupplement,
          modeChanged,
          required: dto.defaultLocationRequired,
        },
      );
      if (dto.isOnline !== undefined) data.isOnline = dto.isOnline;
      if (modeChanged && online) {
        data.locationLongitude = null;
        data.locationLatitude = null;
      }
      if (dto.location !== undefined) data.location = dto.location.trim();
      if (dto.locationSupplement !== undefined || modeChanged)
        data.locationSupplement = cleanSupplement(dto.locationSupplement);
      if (dto.description !== undefined) data.description = dto.description;
      if (dto.capacity !== undefined) data.capacity = dto.capacity;
      if (dto.genderRequirementCode !== undefined) {
        data.genderRequirementCode = dto.genderRequirementCode;
      }
      if (dto.registrationDeadline !== undefined) {
        data.registrationDeadline = nullableDate(dto.registrationDeadline);
      }
      if (dto.registrationNotes !== undefined) data.registrationNotes = dto.registrationNotes;
      if (dto.requiresInsurance !== undefined) {
        data.requiresInsurance = dto.requiresInsurance;
      }
      Object.assign(data, registrationWriteColumns(current, dto));
      if (dto.defaultCheckInRadiusMeters !== undefined) {
        data.defaultCheckInRadiusMeters = dto.defaultCheckInRadiusMeters;
      }
      if (dto.defaultLocationRequired !== undefined) {
        data.defaultLocationRequired = dto.defaultLocationRequired;
      }
      if (dto.archiveWaitingDays !== undefined) {
        data.archiveWaitingDays = dto.archiveWaitingDays;
      }
      if (dto.registrationSchema !== undefined) {
        data.registrationSchema = dto.registrationSchema as Prisma.InputJsonValue;
      }
      if (dto.content !== undefined) {
        assertActivityMarkdown(dto.content);
        await assertActivityMarkdownReferences(tx, id, dto.content, current.content);
        data.content = { format: dto.content.format, body: dto.content.body };
      }
      if (dto.locationLongitude !== undefined) data.locationLongitude = dto.locationLongitude;
      if (dto.locationLatitude !== undefined) data.locationLatitude = dto.locationLatitude;

      await claimAtStatus(tx, {
        target: 'activity',
        id: current.id,
        expectedStatus: current.statusCode,
        invalidStatusBiz: BizCode.ACTIVITY_STATUS_INVALID,
      });
      const gradesChanged =
        dto.gradeCodes !== undefined &&
        (await this.qualifications.setDraftGrades(tx, id, dto.gradeCodes));
      // 同一组等级（含换序和重复清空）未发生业务变更，不能制造修改记录。
      if (dto.gradeCodes !== undefined && !gradesChanged && Object.keys(data).length === 0) {
        return toResponseDto(current, await this.images.signImages(current));
      }
      if (
        current.statusCode === ACTIVITY_STATUS_DRAFT &&
        (gradesChanged || Object.keys(data).length > 0)
      ) {
        data.updatedAt = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1));
      }
      const updated = await tx.activity.update({
        where: { id: current.id },
        data,
        select: activitySafeSelect,
      });
      const locationChanged = dto.location !== undefined && updated.location !== current.location;
      if (modeChanged) await assertStoredMapLocations(tx, current.id);
      const coordinatesChanged =
        modeChanged ||
        (dto.locationLongitude !== undefined &&
          updated.locationLongitude?.toString() !== current.locationLongitude?.toString()) ||
        (dto.locationLatitude !== undefined &&
          updated.locationLatitude?.toString() !== current.locationLatitude?.toString());
      await syncOrdinaryPrimaryPlace(tx, {
        activityId: current.id,
        sessionId: null,
        ...(dto.locationSupplement !== undefined || modeChanged
          ? { instruction: updated.locationSupplement }
          : {}),
        ...(locationChanged ? { addressText: updated.location } : {}),
        ...(coordinatesChanged
          ? {
              coordinate: {
                longitude: updated.locationLongitude,
                latitude: updated.locationLatitude,
              },
            }
          : {}),
      });

      await this.activityAuditRecorder.logUpdate({
        activityId: current.id,
        before: current,
        after: updated,
        actorUserId: currentUser.id,
        actorRoleSnap: currentUser.role,
        priorStatusCode: current.statusCode,
        changedFields: Object.keys(dto).filter((field) => field !== 'gradeCodes' || gradesChanged),
        auditMeta,
        tx,
      });

      const promotion =
        waitlistPromotionLimit !== undefined
          ? await promoteActivityWaitlist({
              activityId: current.id,
              activityPositionId: null,
              maxPromotions: waitlistPromotionLimit,
              actorUserId: currentUser.id,
              actorRoleSnap: currentUser.role,
              auditMeta,
              tx,
              auditLogs: this.auditLogs,
            })
          : { activityTitle: updated.title, promoted: [] };

      const scheduleChanged =
        current.startAt.getTime() !== updated.startAt.getTime() ||
        current.endAt.getTime() !== updated.endAt.getTime() ||
        current.location !== updated.location;
      const notificationMemberIds = scheduleChanged
        ? [
            ...new Set(
              (
                await tx.activityRegistration.findMany({
                  where: notDeletedWhere({
                    activityId: current.id,
                    statusCode: { in: [...ACTIVE_REGISTRATION_STATUS_CODES] },
                  }),
                  select: { memberId: true },
                })
              ).map((row) => row.memberId),
            ),
          ]
        : [];

      // Separate mutations can share the database's millisecond timestamp.
      const eventVersion = randomUUID();
      await this.notificationProducer.enqueueScheduleChange(tx, {
        activityId: current.id,
        activityTitle: updated.title,
        versionKey: eventVersion,
        before: {
          startAt: current.startAt,
          endAt: current.endAt,
          location: current.location,
        },
        after: {
          startAt: updated.startAt,
          endAt: updated.endAt,
          location: updated.location,
        },
        requiresInsurance: updated.requiresInsurance,
        cohort: await freezeRegistrationRoster(tx, {
          cohortKey: `activity-change:${current.id}:${eventVersion}`,
          aggregateType: 'activity',
          aggregateIds: [current.id],
          basisRef: [`schedule:${eventVersion}`],
          memberIds: notificationMemberIds,
          at: updated.updatedAt,
        }),
      });
      await this.notificationProducer.enqueueWaitlistPromotions(tx, {
        activityTitle: promotion.activityTitle,
        promoted: promotion.promoted,
        cohort: await freezeRegistrationRoster(tx, {
          cohortKey: `waitlist-promote:activity:${current.id}:${eventVersion}`,
          aggregateType: 'activity_registration',
          aggregateIds: promotion.promoted.map((item) => item.registrationId),
          basisRef: [`activity:${current.id}`],
          memberIds: promotion.promoted.map((item) => item.memberId),
          at: updated.updatedAt,
        }),
      });
      return toResponseDto(updated, await this.images.signImages(updated));
    });
  }

  private isPublishedDisplayOnly(dto: UpdateActivityDto): boolean {
    const fields = Object.keys(dto) as Array<keyof UpdateActivityDto>;
    return (
      fields.length > 0 && fields.every((field) => PUBLISHED_ACTIVITY_DISPLAY_FIELD_SET.has(field))
    );
  }
}
