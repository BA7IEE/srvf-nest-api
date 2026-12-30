import { isFormalMemberGradeCode } from '../members/member-grade';
import { DEFAULT_ACTIVITY_VISIBILITY, isActivityVisibility } from './activity-visibility-codes';
import { AuthzService } from '../authz/authz.service';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import {
  departmentInvitationReads,
  memberActivityVisibilityWhere,
  visibleMemberActivityWhere,
} from './app-activity-visibility';
import { invitedSessions, type DepartmentInvitationAccess } from './department-invitation-read';
import { isActivityMarkdown } from './activity-markdown';
import {
  selectPlaceAudience,
  visibleLocation,
  type PlaceAudienceSelect,
} from './app-activity-place-audience';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PageResultDto, PaginationQueryDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { PrismaService } from '../../database/prisma.service';
import { AppActivityDetailDto } from './dto/app/app-activity-detail.dto';
import { AppAvailableActivityListItemDto } from './dto/app/app-available-activity-list-item.dto';
import {
  AppActivityDirectoryListItemDto,
  AppActivityDirectoryQueryDto,
} from './dto/app/app-activity-directory.dto';
import { AppActivityPositionDto } from './dto/app/app-activity-position.dto';
import { deriveEffectiveActivityCapacity } from './activity-capacity';
import { deriveActivityPhase } from './activity-phase';
import { readRegistrationGender } from '../member-profiles/member-qualification-facts.service';
import { ActivityParticipationPolicy } from './activity-participation-policy';
import {
  ActivityQualificationEvaluatorService,
  type ActivityQualificationEvaluation,
  type QualificationProjection,
} from '../activity-registrations/activity-qualification-evaluator.service';
import {
  registrationFormDefinitionFromStoredFields,
  registrationFormPublicDefinition,
} from './registration-form-definition';
import { InsuranceRequirementService } from '../insurances/insurance-requirement.service';
import { ActivityImageSigningService } from './activity-image-signing.service';

// Phase 2 P2-4a/P2-4b App /api/app/v1/activities/* service。
// 沿 docs/archive/reviews/app-api-p2-4-activities-review.md §8.2 决议 D-P2-4-4 = 方案 B:
// **新建** AppActivitiesService(不复用 ActivitiesService.list / findOne);
// 私有 mapper toListItemDto / toDetailDto(不新建独立 AppActivityPresenter class;
// 沿 Phase 0.7 §13.3 P0/P1 过渡)。
//
// 铁律(沿评审稿 §6.5 + §8.3 + §13 风险表):
// - where 固定 `notDeletedWhere({ statusCode: 'published' })`;**不**接收任何 role / status 入参短路
// - select 严格 appActivityListItemSelect(11 字段)/ appActivityDetailSelect(13 字段;
//   沿评审稿 §4.1 / §5.1 锁定);从 SQL 源头切断字段泄漏
// - canUseApp 校验由 Controller 完成(沿评审稿 §6.1);Service 入参 memberId 已通过准入
// - list/detail 不 import ActivitiesService / ActivityRegistrationsService；活动岗位 F3 新增的
//   listPositionsForMember 仅直读 ActivityRegistration 的 passCount / 当前本人 active 防重态，
//   不调用 sibling service、不返回报名人信息
// - 不可见活动统一 throw ACTIVITY_NOT_FOUND(D-P2-4-3 v0.1 锁定;避免存在性侧信道)

// 列表精简 select(沿评审稿 §8.3 + §4.1 v0.1 锁定 11 项)。
// **不** select:description / organizationId / genderRequirementCode / isPublicRegistration /
// registrationNotes / registrationSchema / galleryImageUrls / content /
// locationLongitude / locationLatitude / updatedAt / 任何 audit 字段。
const appActivityListItemSelect = {
  id: true,
  title: true,
  activityTypeCode: true,
  statusCode: true,
  startAt: true,
  endAt: true,
  location: true,
  capacity: true,
  registrationDeadline: true,
  // ⚠️ P2-14 刀 A:coverImageUrl 是裸 URL 遗留列(已零写入路径,刀 B 删)。
  // 对外的 coverImageUrl 由 coverImageKey 现签而来 —— 别把它读回去。
  coverImageKey: true,
  createdAt: true,
  activityPositions: {
    where: { deletedAt: null },
    select: { capacity: true },
  },
} as const satisfies Prisma.ActivitySelect;

type AppActivityListRow = Prisma.ActivityGetPayload<{
  select: typeof appActivityListItemSelect & PlaceAudienceSelect;
}>;

// 详情精简 select(沿评审稿 §8.3 + §5.1 v0.1 锁定 13 项)。
// 在 list 11 项基础上追加 description + registrationNotes。
// **不** select:registrationSchema / galleryImageUrls / content / locationLongitude /
// locationLatitude / updatedAt / organizationId / genderRequirementCode /
// isPublicRegistration / 任何 audit 字段(publishedBy / publishedAt / cancelledBy /
// cancelledAt / cancelReason / deletedAt)。
const appActivityDetailSelect = {
  id: true,
  title: true,
  description: true,
  content: true,
  activityTypeCode: true,
  allocationModeCode: true,
  isOnline: true,
  locationSupplement: true,
  statusCode: true,
  startAt: true,
  endAt: true,
  location: true,
  capacity: true,
  registrationDeadline: true,
  registrationNotes: true,
  genderRequirementCode: true,
  requiresInsurance: true,
  registrationModeCode: true,
  isPublicRegistration: true,
  visibilityCode: true,
  // 同上:详情面封面也走 coverImageKey 现签。
  coverImageKey: true,
  createdAt: true,
  activityPositions: {
    where: { deletedAt: null },
    select: { capacity: true },
  },
  sessions: {
    where: { deletedAt: null, statusCode: 'scheduled' },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      code: true,
      name: true,
      startAt: true,
      endAt: true,
      locationText: true,
      locationSupplement: true,
      locationRequired: true,
      capacity: true,
      positions: {
        where: { deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          code: true,
          name: true,
          attendanceRoleCode: true,
          capacity: true,
          startAt: true,
          endAt: true,
          genderRequirementCode: true,
          description: true,
          equipmentNotes: true,
          sortOrder: true,
        },
      },
    },
  },
  registrationFormVersions: {
    where: { statusCode: 'active' },
    orderBy: [{ version: 'desc' }, { id: 'desc' }],
    take: 1,
    select: {
      version: true,
      fields: {
        orderBy: [{ sortOrder: 'asc' }, { fieldCode: 'asc' }],
        select: {
          fieldCode: true,
          typeCode: true,
          label: true,
          helpText: true,
          required: true,
          visibilityCode: true,
          exportable: true,
          sortOrder: true,
          minValue: true,
          maxValue: true,
          minLength: true,
          maxLength: true,
          maxSelections: true,
          optionsJson: true,
          purposeCode: true,
          dataClassCode: true,
          retentionPolicyCode: true,
          maskingPolicyCode: true,
          prefillSourceCode: true,
        },
      },
    },
  },
} as const satisfies Prisma.ActivitySelect;

type AppActivityDetailRow = Prisma.ActivityGetPayload<{
  select: typeof appActivityDetailSelect & PlaceAudienceSelect;
}>;

type AppActivityDetailInvitationRow = {
  id: string;
  sessionId: string | null;
  positionId: string | null;
  statusCode: string;
  expiresAt: Date;
};

const appActivityDirectorySelect = {
  id: true,
  title: true,
  activityTypeCode: true,
  statusCode: true,
  startAt: true,
  endAt: true,
  location: true,
  registrationModeCode: true,
  coverImageKey: true,
  createdAt: true,
} as const satisfies Prisma.ActivitySelect;

type AppActivityDirectoryRow = Prisma.ActivityGetPayload<{
  select: typeof appActivityDirectorySelect & PlaceAudienceSelect;
}>;

@Injectable()
export class AppActivitiesService {
  constructor(
    private readonly prisma: PrismaService,
    // P2-14 刀 A:App 面封面同样改为按 coverImageKey 现签。
    private readonly images: ActivityImageSigningService,
    private readonly activityParticipationPolicy: ActivityParticipationPolicy,
    private readonly qualificationEvaluator: ActivityQualificationEvaluatorService,
    private readonly insurance: InsuranceRequirementService,
    private readonly authz: AuthzService,
  ) {}

  // 成员资格决定能否查看，报名等级、资格和发起权限分别校验。
  async listAvailableForMember(
    memberId: string,
    query: PaginationQueryDto,
    user: CurrentUserPayload,
  ): Promise<PageResultDto<AppAvailableActivityListItemDto>> {
    const { page, pageSize } = query;
    const now = new Date();
    const scope = await this.authz.getActivityManagementScope(user);
    // 参与域生命周期收口③(v0.40.0):可报名池过滤已结束活动 —— 追加 endAt >= now,已结束
    // (endAt < now)的 published 活动退出 App 可报名列表。detail(findVisibleByIdForMember)
    // 口径**刻意不动**:published 即可见,已报名者回看已结束活动无碍。
    const where = notDeletedWhere({
      statusCode: 'published',
      isPublicRegistration: true,
      // 与 allowsPublicApplication 一致，在计数和分页前排除非自主报名方式。
      OR: [{ registrationModeCode: null }, { registrationModeCode: 'open_apply' }],
      endAt: { gte: now },
      // 详情仍允许授权回看。与 canRegisterSelf 一致，截止时刻本身仍可报名。
      AND: [
        memberActivityVisibilityWhere(memberId, now, scope),
        { OR: [{ visibilityCode: null }, { visibilityCode: { not: 'invitation' } }] },
        { OR: [{ registrationDeadline: null }, { registrationDeadline: { gte: now } }] },
      ],
    });

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.activity.findMany({
        where,
        select: { ...appActivityListItemSelect, ...selectPlaceAudience(memberId) },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.activity.count({ where }),
    ]);

    return {
      items: await Promise.all(rows.map((r) => this.toListItemDto(r))),
      total,
      page,
      pageSize,
    };
  }

  /**
   * 内部活动目录与旧 `/available` 刻意分面：它不要求公开报名、也不按活动结束时刻
   * 收缩，但仍只读 published，在数据库分页之前按三档活动范围过滤。
   */
  async listDirectoryForMember(
    memberId: string,
    query: AppActivityDirectoryQueryDto,
    user: CurrentUserPayload,
  ): Promise<PageResultDto<AppActivityDirectoryListItemDto>> {
    const filters: Prisma.ActivityWhereInput[] = [];
    if (query.q !== undefined) {
      filters.push({ title: { contains: query.q, mode: 'insensitive' } });
    }
    if (query.type !== undefined) filters.push({ activityTypeCode: query.type });
    if (query.organization !== undefined) filters.push({ organizationId: query.organization });
    if (query.date !== undefined) {
      const dayStart = new Date(`${query.date}T00:00:00.000Z`);
      const dayEnd = new Date(dayStart);
      dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);
      // 与该 UTC 自然日有交集：活动在日末前开始、且在日初后结束。
      filters.push({ startAt: { lt: dayEnd }, endAt: { gt: dayStart } });
    }

    // 先按本人邀请过滤，再在同一快照中取本页和计数。签发期间到期则整页重读一次。
    for (let attempt = 0; attempt < 2; attempt++) {
      const { rows, total, invited } = await this.prisma.$transaction(
        async (tx) => {
          const scope = await this.authz.getActivityManagementScope(user, tx);
          const now = new Date();
          const invited = await departmentInvitationReads(tx, user, memberId, now, scope, {
            AND: filters,
          });
          const where = notDeletedWhere({
            statusCode: 'published',
            AND: [memberActivityVisibilityWhere(memberId, now, scope, invited), ...filters],
          });
          const rows = await tx.activity.findMany({
            where,
            select: { ...appActivityDirectorySelect, ...selectPlaceAudience(memberId) },
            orderBy: [{ startAt: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }],
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize,
          });
          return { rows, total: await tx.activity.count({ where }), invited };
        },
        { isolationLevel: 'RepeatableRead' },
      );
      const items = await Promise.all(
        rows.map((row) => this.toDirectoryListItemDto(row, invited.get(row.id)?.readUntil)),
      );
      const at = Date.now();
      if (![...invited.values()].some((access) => access.readUntil <= at)) {
        return { items, total, page: query.page, pageSize: query.pageSize };
      }
    }
    throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
  }

  // 关键铁律(沿评审稿 §8.3 / D-P2-4-3 / 风险 13.9):
  // - statusCode='published' 直接在 where 子句过滤,**不**走"先查再判断"模式
  //   (避免存在性侧信道:draft / cancelled / completed / softDeleted / 不存在均走同一
  //   查询 → null → throw,SQL plan 一致)
  // - findFirst 命中 null 统一抛 ACTIVITY_NOT_FOUND(D-P2-4-3 v0.1 锁定 404,不返 403)
  async findVisibleByIdForMember(
    id: string,
    memberId: string,
    user?: CurrentUserPayload,
  ): Promise<AppActivityDetailDto> {
    return this.prisma.$transaction(
      async (tx) => {
        const scope = user ? await this.authz.getActivityManagementScope(user, tx) : undefined;
        const now = new Date();
        const invited = await departmentInvitationReads(tx, user, memberId, now, scope, { id });
        const grant = invited.get(id);
        const [row, passCount, invitations] = await Promise.all([
          tx.activity.findFirst({
            where: visibleMemberActivityWhere(id, memberId, now, scope, invited),
            select: { ...appActivityDetailSelect, ...selectPlaceAudience(memberId) },
          }),
          tx.activityRegistration.count({
            where: notDeletedWhere({ activityId: id, statusCode: 'pass' }),
          }),
          tx.activityInvitation.findMany({
            where: { activityId: id, memberId },
            select: {
              id: true,
              sessionId: true,
              positionId: true,
              statusCode: true,
              expiresAt: true,
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }),
        ]);

        if (row === null) {
          throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
        }

        if (grant) {
          if (Date.now() >= grant.readUntil) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
          row.sessions = invitedSessions(row.sessions, grant, Date.now());
        }
        const positionIds = row.sessions.flatMap((session) =>
          session.positions.map(({ id }) => id),
        );
        const positionBuckets =
          row.isPublicRegistration &&
          (await this.canReadPositionAvailability(
            tx,
            grant ? 'invitation' : row.visibilityCode,
            memberId,
          ))
            ? new Map(
                (positionIds.length === 0
                  ? []
                  : await tx.activityCapacityBucket.findMany({
                      where: {
                        activityId: row.id,
                        scopeTypeCode: 'position_participation',
                        scopeId: { in: positionIds },
                      },
                      select: { scopeId: true, capacity: true, occupied: true },
                    })
                ).map((bucket) => [bucket.scopeId, bucket]),
              )
            : null;
        const qualification = await this.qualificationEvaluator.evaluate({
          activity: row,
          memberId,
          targets: row.sessions.flatMap((session) => [
            { sessionId: session.id, positionId: null },
            ...session.positions.map((position) => ({
              sessionId: session.id,
              positionId: position.id,
            })),
          ]),
          tx,
        });
        await this.qualificationEvaluator.appendSnapshots({
          evaluation: qualification,
          phase: 'display',
          registrationRevisionId: null,
          tx,
        });

        // invitation rows here already require the viewer's effective invitation.
        // Registration eligibility must not depend on whether capacity details were loaded.
        const publicRegistrationOpen =
          !grant &&
          qualification.activity.resultCode !== 'fail' &&
          this.activityParticipationPolicy.canRegisterSelf(row, now).allowed;
        return this.toDetailDto(
          row,
          passCount,
          invitations,
          now,
          qualification,
          positionBuckets,
          publicRegistrationOpen,
          grant,
        );
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async registrationInsuranceForMember(id: string, memberId: string, user: CurrentUserPayload) {
    return this.prisma.$transaction(
      async (tx) => {
        const scope = await this.authz.getActivityManagementScope(user, tx);
        const now = new Date();
        const invited = await departmentInvitationReads(tx, user, memberId, now, scope, { id });
        const activity = await tx.activity.findFirst({
          where: visibleMemberActivityWhere(id, memberId, now, scope, invited),
          select: { requiresInsurance: true, startAt: true, endAt: true },
        });
        if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
        const eligible =
          !activity.requiresInsurance ||
          (await this.insurance.isMemberInsuredForActivity(memberId, activity, tx));
        if (Date.now() >= (invited.get(id)?.readUntil ?? Infinity))
          throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
        return { required: activity.requiresInsurance, eligible };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async listPositionsForMember(
    activityId: string,
    memberId: string,
    user?: CurrentUserPayload,
  ): Promise<AppActivityPositionDto[]> {
    const scope = user ? await this.authz.getActivityManagementScope(user) : undefined;
    return this.prisma.$transaction(async (tx) => {
      const [activity, genderCode, activeRegistration] = await Promise.all([
        tx.activity.findFirst({
          where: notDeletedWhere({
            id: activityId,
            statusCode: 'published',
            isPublicRegistration: true,
            ...memberActivityVisibilityWhere(memberId, new Date(), scope),
          }),
          select: {
            id: true,
            startAt: true,
            visibilityCode: true,
            statusCode: true,
            isPublicRegistration: true,
            registrationModeCode: true,
            registrationDeadline: true,
            endAt: true,
            genderRequirementCode: true,
            activityPositions: {
              where: { deletedAt: null },
              select: {
                id: true,
                name: true,
                attendanceRoleCode: true,
                capacity: true,
                startAt: true,
                endAt: true,
                genderRequirementCode: true,
                description: true,
                sortOrder: true,
                _count: {
                  select: {
                    registrations: { where: { statusCode: 'pass', deletedAt: null } },
                  },
                },
              },
              orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
            },
          },
        }),
        readRegistrationGender(tx, memberId),
        tx.activityRegistration.findFirst({
          where: {
            activityId,
            memberId,
            deletedAt: null,
            statusCode: { not: 'cancelled' },
          },
          select: { id: true },
        }),
      ]);
      if (
        activity === null ||
        !(await this.canReadPositionAvailability(tx, activity.visibilityCode, memberId))
      ) {
        throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      }

      const activityCanRegister =
        this.activityParticipationPolicy.canRegisterSelf(activity).allowed;
      const matchesGender = (genderRequirementCode: string | null): boolean =>
        genderRequirementCode === null ||
        genderRequirementCode === 'any' ||
        genderCode === genderRequirementCode;
      // This endpoint lists activity-level positions. Session and position rules are
      // evaluated against the member's selected targets when the registration is submitted.
      const qualification = await this.qualificationEvaluator.evaluate({ activity, memberId, tx });
      const commonCanRegister =
        qualification.activity.resultCode !== 'fail' &&
        activityCanRegister &&
        activeRegistration === null &&
        matchesGender(activity.genderRequirementCode);

      return activity.activityPositions.map((activityPosition) => ({
        activityPositionId: activityPosition.id,
        name: activityPosition.name,
        attendanceRoleCode: activityPosition.attendanceRoleCode,
        capacity: activityPosition.capacity,
        remainingCapacity:
          activityPosition.capacity === null
            ? null
            : Math.max(activityPosition.capacity - activityPosition._count.registrations, 0),
        startAt: activityPosition.startAt,
        endAt: activityPosition.endAt,
        genderRequirementCode: activityPosition.genderRequirementCode,
        description: activityPosition.description,
        sortOrder: activityPosition.sortOrder,
        canRegister: commonCanRegister && matchesGender(activityPosition.genderRequirementCode),
      }));
    });
  }

  // 私有 mapper(沿评审稿 §8.3.3;第一版不抽独立 Presenter class)。
  /** The grade preference applies to ordinary activities. Keep the existing
   * capacity disclosure boundary for invited viewers. */
  private async canReadPositionAvailability(
    tx: Prisma.TransactionClient,
    visibility: string | null,
    memberId: string,
  ) {
    if (visibility !== 'invitation') return true;
    const member = await tx.member.findFirst({
      where: { id: memberId, status: 'ACTIVE', deletedAt: null },
      select: { gradeCode: true },
    });
    return isFormalMemberGradeCode(member?.gradeCode);
  }

  private async toListItemDto(row: AppActivityListRow): Promise<AppAvailableActivityListItemDto> {
    const { coverImageUrl } = await this.images.signCover(row);
    return {
      id: row.id,
      title: row.title,
      activityTypeCode: row.activityTypeCode,
      statusCode: row.statusCode,
      startAt: row.startAt,
      endAt: row.endAt,
      location: visibleLocation(row, row.location, null),
      capacity: deriveEffectiveActivityCapacity(row.capacity, row.activityPositions),
      registrationDeadline: row.registrationDeadline,
      coverImageUrl,
      createdAt: row.createdAt,
    };
  }

  private async toDetailDto(
    row: AppActivityDetailRow,
    passCount: number,
    invitations: AppActivityDetailInvitationRow[],
    now: Date,
    qualification: ActivityQualificationEvaluation,
    positionBuckets: ReadonlyMap<string, { capacity: number | null; occupied: number }> | null,
    publicRegistrationOpen: boolean,
    grant?: DepartmentInvitationAccess,
  ): Promise<AppActivityDetailDto> {
    const [{ coverImageUrl }, content] = await Promise.all([
      this.images.signCover(row, grant?.readUntil),
      isActivityMarkdown(row.content)
        ? this.images.signMarkdown(row.id, row.content, grant?.readUntil)
        : null,
    ]);
    if (grant) {
      now = new Date();
      if (now.getTime() >= grant.readUntil) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      row.sessions = invitedSessions(row.sessions, grant, now.getTime());
    }
    const activeForm = row.registrationFormVersions[0] ?? null;
    const registrationForm = activeForm
      ? {
          version: activeForm.version,
          fields: registrationFormPublicDefinition(
            registrationFormDefinitionFromStoredFields(activeForm.fields).definition,
          ).fields,
        }
      : null;
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      content,
      activityTypeCode: row.activityTypeCode,
      allocationMode: row.allocationModeCode,
      isOnline: row.isOnline,
      locationSupplement: visibleLocation(row, row.location, null) ? row.locationSupplement : null,
      statusCode: row.statusCode,
      phase: deriveActivityPhase(row.startAt, row.endAt),
      startAt: row.startAt,
      endAt: row.endAt,
      location: visibleLocation(row, row.location, null),
      capacity: deriveEffectiveActivityCapacity(row.capacity, row.activityPositions),
      registrationDeadline: row.registrationDeadline,
      registrationNotes: row.registrationNotes,
      genderRequirementCode: row.genderRequirementCode,
      requiresInsurance: row.requiresInsurance,
      passCount,
      coverImageUrl,
      createdAt: row.createdAt,
      registrationMode: row.registrationModeCode,
      visibilityCode: isActivityVisibility(row.visibilityCode)
        ? row.visibilityCode
        : DEFAULT_ACTIVITY_VISIBILITY,
      publicRegistrationOpen,
      formVersion: registrationForm?.version ?? null,
      registrationForm,
      qualification: qualification.activity,
      myInvitations: invitations.map((invitation) => ({
        invitationId: invitation.id,
        sessionId: invitation.sessionId,
        positionId: invitation.positionId,
        scope:
          invitation.positionId !== null
            ? 'position'
            : invitation.sessionId !== null
              ? 'session'
              : 'activity',
        status:
          invitation.statusCode === 'pending' && invitation.expiresAt.getTime() <= now.getTime()
            ? 'expired'
            : invitation.statusCode,
        expiresAt: invitation.expiresAt,
      })),
      sessions: row.sessions.map((session) => ({
        id: session.id,
        code: session.code,
        name: session.name,
        startAt: session.startAt,
        endAt: session.endAt,
        locationText: visibleLocation(row, session.locationText, session.id),
        locationSupplement: visibleLocation(row, session.locationText, session.id)
          ? session.locationSupplement
          : null,
        locationRequired: session.locationRequired,
        capacity: session.capacity,
        qualification: this.sessionQualification(qualification, session.id),
        positions: session.positions.map((position) => {
          const bucket = positionBuckets?.get(position.id);
          const remainingCapacity =
            positionBuckets === null
              ? undefined
              : position.capacity === null
                ? null
                : bucket?.capacity === position.capacity && bucket.occupied >= 0
                  ? Math.max(0, bucket.capacity - bucket.occupied)
                  : undefined;
          return {
            id: position.id,
            code: position.code,
            name: position.name,
            attendanceRoleCode: position.attendanceRoleCode,
            capacity: position.capacity,
            ...(remainingCapacity === undefined ? {} : { remainingCapacity }),
            startAt: position.startAt,
            endAt: position.endAt,
            genderRequirementCode: position.genderRequirementCode,
            description: position.description,
            equipmentNotes: position.equipmentNotes,
            sortOrder: position.sortOrder,
            qualification: this.positionQualification(qualification, position.id),
          };
        }),
      })),
    };
  }

  private sessionQualification(
    evaluation: ActivityQualificationEvaluation,
    sessionId: string,
  ): QualificationProjection {
    return evaluation.sessions.get(sessionId) ?? evaluation.activity;
  }

  private positionQualification(
    evaluation: ActivityQualificationEvaluation,
    positionId: string,
  ): QualificationProjection {
    return evaluation.positions.get(positionId) ?? evaluation.activity;
  }

  private async toDirectoryListItemDto(
    row: AppActivityDirectoryRow,
    readUntil?: number,
  ): Promise<AppActivityDirectoryListItemDto> {
    const cover = await this.images.signCover(row, readUntil);
    return {
      id: row.id,
      title: row.title,
      activityTypeCode: row.activityTypeCode,
      // where 已钉 published，DTO 用 literal 是为了不把未来状态意外露到 App。
      statusCode: 'published',
      startAt: row.startAt,
      endAt: row.endAt,
      location: visibleLocation(row, row.location, null),
      registrationMode: row.registrationModeCode,
      createdAt: row.createdAt,
      coverImageUrl: cover.coverImageUrl,
    };
  }
}
