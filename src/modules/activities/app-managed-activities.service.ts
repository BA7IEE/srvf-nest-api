import { DEFAULT_ACTIVITY_VISIBILITY, isActivityVisibility } from './activity-visibility-codes';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { MemberStatus, MembershipStatus, OrganizationStatus, Prisma } from '@prisma/client';
import { toMemberLabelFields } from '../../common/identity/member-label.util';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import appConfig from '../../config/app.config';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AuthzService } from '../authz/authz.service';
import { FORMAL_MEMBER_GRADE_CODES, isFormalMemberGradeCode } from '../members/member-grade';
import { ActivityDraftService } from './activity-draft.service';
import { ActivityCreationLogin, lockManagedDraftReceipt } from './activity-creation-login';
import { MANAGED_DRAFT_CREATION_COMMAND } from './activity-creation-command';
import type {
  CreateActivityPositionDto,
  UpdateActivityPositionDto,
} from './activity-positions.dto';
import { ActivityPositionsService } from './activity-positions.service';
import { ActivityPublishReviewService } from './activity-publish-review.service';
import type {
  ChangeReviewDto,
  SubmitAppInitialActivityPublishReviewDto,
} from './activity-publish-review.dto';
import { ActivityWorkflowQueryService } from './activity-workflow-query.service';
import type {
  CreateActivityCollaboratorDto,
  TransferActivityInitiatorDto,
  TransferActivityOwnerDto,
} from './activity-responsibility.dto';
import { ActivityResponsibilityService } from './activity-responsibility.service';
import type { CreateActivityDto, UpdateActivityDto } from './activities.dto';
import { ActivitiesService } from './activities.service';
import type {
  AppActivityChangePositionDto,
  AppActivityInitiationOrganizationOptionDto,
  AppCollaboratorOptionsQueryDto,
  AppCollaboratorOptionsResponseDto,
  AppManagedActivitiesQueryDto,
  AppManagedActivityDetailDto,
  AppManagedActivityProjectionDto,
} from './dto/app/app-managed-activity.dto';
import type {
  AppManagedActivitySessionPositionsQueryDto,
  AppManagedActivitySessionsQueryDto,
  CreateAppManagedActivitySessionDto,
  CreateAppManagedActivitySessionPositionDto,
  UpdateAppManagedActivitySessionDto,
  UpdateAppManagedActivitySessionPositionDto,
} from './dto/app/app-managed-activity-draft.dto';

@Injectable()
export class AppManagedActivitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly activities: ActivitiesService,
    private readonly positions: ActivityPositionsService,
    private readonly drafts: ActivityDraftService,
    readonly reviews: ActivityPublishReviewService,
    private readonly responsibilities: ActivityResponsibilityService,
    private readonly workflowQuery: ActivityWorkflowQueryService,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  async organizationOptions(
    user: CurrentUserPayload,
    memberId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<AppActivityInitiationOrganizationOptionDto[]> {
    await this.assertFormalMember(memberId, tx);
    const now = new Date();
    const [memberships, crossOrgScope] = await Promise.all([
      (tx ?? this.prisma).memberOrganizationMembership.findMany({
        where: {
          memberId,
          status: MembershipStatus.ACTIVE,
          deletedAt: null,
          startedAt: { lte: now },
          OR: [{ endedAt: null }, { endedAt: { gt: now } }],
          organization: {
            status: OrganizationStatus.ACTIVE,
            deletedAt: null,
            parentId: { not: null },
          },
        },
        select: {
          organizationId: true,
          membershipType: true,
          organization: { select: { id: true, name: true, parentId: true } },
        },
      }),
      this.authz.getVisibleOrganizationScope(user, 'activity.create.cross-org', tx),
    ]);
    const membershipByOrg = new Map(memberships.map((row) => [row.organizationId, row]));
    const crossOrgIds = crossOrgScope.hasPermission
      ? crossOrgScope.global
        ? undefined
        : crossOrgScope.organizationIds
      : [];
    const organizations = await (tx ?? this.prisma).organization.findMany({
      where: {
        status: OrganizationStatus.ACTIVE,
        deletedAt: null,
        parentId: { not: null },
        ...(crossOrgIds === undefined
          ? {}
          : { id: { in: [...new Set([...membershipByOrg.keys(), ...crossOrgIds])] } }),
      },
      select: { id: true, name: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    const closureRows =
      organizations.length === 0
        ? []
        : await (tx ?? this.prisma).organizationClosure.findMany({
            where: { descendantId: { in: organizations.map((organization) => organization.id) } },
            select: {
              descendantId: true,
              depth: true,
              ancestor: { select: { name: true } },
            },
            orderBy: [{ descendantId: 'asc' }, { depth: 'desc' }],
          });
    const pathPartsByOrg = new Map<string, string[]>();
    for (const row of closureRows) {
      const parts = pathPartsByOrg.get(row.descendantId) ?? [];
      parts.push(row.ancestor.name);
      pathPartsByOrg.set(row.descendantId, parts);
    }
    return organizations
      .filter((organization) => membershipByOrg.has(organization.id) || crossOrgScope.hasPermission)
      .map((organization) => {
        const membership = membershipByOrg.get(organization.id);
        return {
          organizationId: organization.id,
          name: organization.name,
          pathLabel: (pathPartsByOrg.get(organization.id) ?? [organization.name]).join(' / '),
          source: membership ? 'membership' : 'cross-org-grant',
          membershipType: membership?.membershipType ?? null,
        };
      });
  }

  async list(memberId: string, query: AppManagedActivitiesQueryDto) {
    return this.workflowQuery.list(memberId, query);
  }

  async detail(
    activityId: string,
    memberId: string,
    user: CurrentUserPayload,
    includeInitialDraftConfirmation = false,
  ): Promise<AppManagedActivityDetailDto> {
    return includeInitialDraftConfirmation
      ? this.workflowQuery.detail(activityId, memberId, user, undefined, true)
      : this.workflowQuery.detail(activityId, memberId, user);
  }

  async create(
    dto: CreateActivityDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    operationKey?: string,
  ): Promise<AppManagedActivityDetailDto> {
    if (!this.config.activityResponsibilityWorkflow.enabled) {
      throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_WORKFLOW_NOT_ENABLED);
    }
    if (!user.memberId) throw new BizException(BizCode.FORBIDDEN);
    // 仅兼容既有的 App 管理草稿默认字段；allocationModeCode 不在这里兜底，所有新建
    // 活动都必须由 DTO 与 ActivitiesService 显式确认闭集值。
    const normalizedDto: CreateActivityDto = {
      ...dto,
      registrationModeCode: dto.registrationModeCode ?? 'open_apply',
      visibilityCode: dto.visibilityCode ?? DEFAULT_ACTIVITY_VISIBILITY,
      defaultLocationRequired: dto.defaultLocationRequired ?? false,
    };
    this.assertManagedDraftConfiguration(normalizedDto);
    const login = new ActivityCreationLogin(user);
    const created = await this.activities.create(
      normalizedDto,
      user,
      auditMeta,
      'managed',
      operationKey,
      login,
    );
    return this.workflowQuery.detail(created.id, user.memberId, user, login);
  }

  async readDraftCreationReceipt(memberId: string, user: CurrentUserPayload, operationKey: string) {
    if (memberId !== user.memberId) throw new BizException(BizCode.FORBIDDEN);
    const login = new ActivityCreationLogin(user);
    return this.prisma.$transaction(async (tx) => {
      await login.current(tx);
      const receipt = await tx.activityCreationCommandReceipt.findUnique({
        where: {
          actorUserId_commandCode_operationKey: {
            actorUserId: user.id,
            commandCode: MANAGED_DRAFT_CREATION_COMMAND,
            operationKey,
          },
        },
        select: { activityId: true },
      });
      if (!receipt) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      await lockManagedDraftReceipt(tx, receipt.activityId);
      const actor = await login.lock(tx);
      await this.workflowQuery.loadManaged(receipt.activityId, actor.memberId, actor.role, tx);
      return receipt;
    });
  }

  async update(
    activityId: string,
    dto: UpdateActivityDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    expectedDraftUpdatedAt?: string,
  ): Promise<AppManagedActivityDetailDto> {
    if (!user.memberId) throw new BizException(BizCode.FORBIDDEN);
    await this.activities.update(
      activityId,
      dto,
      user,
      auditMeta,
      'managed',
      expectedDraftUpdatedAt,
    );
    return this.detail(activityId, user.memberId, user);
  }

  async softDelete(
    activityId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<AppManagedActivityProjectionDto> {
    const deleted = await this.activities.softDelete(activityId, user, auditMeta, 'managed');
    return {
      id: deleted.id,
      title: deleted.title,
      activityTypeCode: deleted.activityTypeCode,
      allocationModeCode: deleted.allocationModeCode,
      organizationId: deleted.organizationId,
      startAt: deleted.startAt,
      endAt: deleted.endAt,
      location: deleted.location,
      isOnline: deleted.isOnline,
      locationSupplement: deleted.locationSupplement,
      description: deleted.description,
      capacity: deleted.capacity,
      statusCode: deleted.statusCode,
      workflowRevision: deleted.workflowRevision,
      requiresInsurance: deleted.requiresInsurance,
      isPublicRegistration: deleted.isPublicRegistration,
      registrationModeCode: deleted.registrationModeCode,
      visibilityCode: deleted.visibilityCode,
      defaultCheckInRadiusMeters: deleted.defaultCheckInRadiusMeters,
      defaultLocationRequired: deleted.defaultLocationRequired,
      archiveWaitingDays: deleted.archiveWaitingDays,
      // P2-14 刀 A:softDelete 的返回是「已删活动的投影」。封面 / 图集在这里恒空 ——
      // 活动已软删,再签一次短时效 URL 没有消费者,也不该给已删资源发放访问凭据。
      coverImageUrl: null,
      galleryImageUrls: [],
      createdAt: deleted.createdAt,
      updatedAt: deleted.updatedAt,
    };
  }

  async listSessions(
    activityId: string,
    query: AppManagedActivitySessionsQueryDto,
    user: CurrentUserPayload,
  ) {
    return this.drafts.listSessions(activityId, query, user);
  }

  async createSession(
    activityId: string,
    dto: CreateAppManagedActivitySessionDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.drafts.createSession(activityId, dto, user, auditMeta);
  }

  async updateSession(
    activityId: string,
    sessionId: string,
    dto: UpdateAppManagedActivitySessionDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.drafts.updateSession(activityId, sessionId, dto, user, auditMeta);
  }

  async deleteSession(
    activityId: string,
    sessionId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.drafts.deleteSession(activityId, sessionId, user, auditMeta);
  }

  async listSessionPositions(
    activityId: string,
    sessionId: string,
    query: AppManagedActivitySessionPositionsQueryDto,
    user: CurrentUserPayload,
  ) {
    return this.drafts.listPositions(activityId, sessionId, query, user);
  }

  async createSessionPosition(
    activityId: string,
    sessionId: string,
    dto: CreateAppManagedActivitySessionPositionDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.drafts.createPosition(activityId, sessionId, dto, user, auditMeta);
  }

  async updateSessionPosition(
    activityId: string,
    sessionId: string,
    positionId: string,
    dto: UpdateAppManagedActivitySessionPositionDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.drafts.updatePosition(activityId, sessionId, positionId, dto, user, auditMeta);
  }

  async deleteSessionPosition(
    activityId: string,
    sessionId: string,
    positionId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.drafts.deletePosition(activityId, sessionId, positionId, user, auditMeta);
  }

  async submitInitial(activityId: string, user: CurrentUserPayload, auditMeta: AuditMeta) {
    return this.reviews.submitInitial(activityId, user, auditMeta);
  }

  async submitInitialProposal(
    activityId: string,
    dto: SubmitAppInitialActivityPublishReviewDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.reviews.submitInitialProposal(activityId, dto, user, auditMeta);
  }

  async submitChange(
    activityId: string,
    activityPatch: UpdateActivityDto,
    positions: AppActivityChangePositionDto[] | undefined,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.reviews.submitChange(activityId, activityPatch, positions, user, auditMeta);
  }

  async submitChangeProposal(
    activityId: string,
    dto: ChangeReviewDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.reviews.submitChangeProposal(activityId, dto, user, auditMeta);
  }

  async templateResolution(activityId: string, user: CurrentUserPayload) {
    return this.reviews.templateResolution(activityId, user);
  }

  async directPublish(
    activityId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<AppManagedActivityDetailDto> {
    if (!user.memberId) throw new BizException(BizCode.FORBIDDEN);
    await this.reviews.compatibilityPublish(activityId, {}, user, auditMeta);
    return this.detail(activityId, user.memberId, user);
  }

  async withdraw(activityId: string, user: CurrentUserPayload, auditMeta: AuditMeta) {
    const pending = await this.prisma.activityPublishReview.findFirst({
      where: { activityId, status: 'pending', submittedByUserId: user.id },
      orderBy: { requestVersion: 'desc' },
      select: { id: true },
    });
    if (!pending) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND);
    return this.reviews.withdraw(pending.id, user, auditMeta);
  }

  async listPositions(activityId: string, memberId: string) {
    await this.workflowQuery.loadManaged(activityId, memberId);
    return this.positions.listAfterAccessCheck(activityId);
  }

  async createPosition(
    activityId: string,
    dto: CreateActivityPositionDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.positions.create(activityId, dto, user, auditMeta, 'managed');
  }

  async updatePosition(
    activityId: string,
    activityPositionId: string,
    dto: UpdateActivityPositionDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.positions.update(activityId, activityPositionId, dto, user, auditMeta, 'managed');
  }

  async deletePosition(
    activityId: string,
    activityPositionId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.positions.softDelete(activityId, activityPositionId, user, auditMeta, 'managed');
  }

  /**
   * AC-030 —— 协办候选选择器。合同追踪矩阵 E07:「协作候选人搜索＋page/pageSize分页,
   * 取消200人截断」。改造前 `take: 200` 且无任何入参 ⇒ 第 201 个候选人不可达。
   *
   * 🔴 可见集合红线:下面这段 `where` 与改造前**逐字一致**;`q` 只能挂在 `AND` 上做
   *    收窄,绝不允许挂 `OR`(会放宽)也绝不允许改任何一个既有子句。本方法只让候选人
   *    「翻得到」,不改「看得到谁」—— 配套 spec 用「扩面前后可见 id 集合逐个相同」钉住。
   *
   * 🔴 合同 §11.4:过滤与排序全部在 SQL 里做;`eligibilitySource` 改用**当前页批量 IN**
   *    取,不再把整场 pass 报名的 memberId 拉进应用内存(改造前那一版对 10000 人活动会
   *    一次性取回 10000 行,正是 §11.4「不加载整场 identity ids 到应用内存」点名禁止的)。
   *    查询次数因此恒为 3 次(count + 当前页 + 当前页 IN),与总人数和页大小都无关。
   */
  async collaboratorOptions(
    activityId: string,
    memberId: string,
    query: AppCollaboratorOptionsQueryDto,
  ): Promise<AppCollaboratorOptionsResponseDto> {
    // Ordinary drafts have no owner until publish. Candidate discovery for their existing
    // initiator-transfer action is limited to the acting initiator's stable, unreviewed draft.
    const draftTransferScope = {
      id: activityId,
      statusCode: 'draft',
      deletedAt: null,
      initiatorMemberId: memberId,
      publishReviews: { none: { status: 'pending' } },
      responsibilityAssignments: { none: { responsibilityType: 'owner', status: 'active' } },
      organization: { status: OrganizationStatus.ACTIVE, deletedAt: null, parentId: { not: null } },
    } satisfies Prisma.ActivityWhereInput;
    const draft = this.config.activityResponsibilityWorkflow.enabled
      ? await this.prisma.activity.findFirst({
          where: draftTransferScope,
          select: { organizationId: true },
        })
      : null;
    const activity = draft ?? (await this.workflowQuery.loadOwned(activityId, memberId));
    const now = new Date();
    const { page, pageSize } = query;
    // trim 在 DTO 层做;trim 完是空串等同于「没搜」,免得空串 contains 变成全表扫描的噪音。
    const keyword = query.q === undefined || query.q === '' ? undefined : query.q;
    const currentMembership = {
      organizationId: activity.organizationId,
      status: MembershipStatus.ACTIVE,
      deletedAt: null,
      startedAt: { lte: now },
      OR: [{ endedAt: null }, { endedAt: { gt: now } }],
    };

    const where: Prisma.MemberWhereInput = {
      status: MemberStatus.ACTIVE,
      deletedAt: null,
      users: { some: { status: 'ACTIVE', deletedAt: null } },
      activityResponsibilities: {
        none: { activityId, status: 'active' },
      },
      ...(draft
        ? {
            id: { not: memberId },
            gradeCode: { in: [...FORMAL_MEMBER_GRADE_CODES] },
            memberOrganizationMemberships: {
              some: {
                ...currentMembership,
                organization: { activities: { some: draftTransferScope } },
              },
            },
          }
        : {
            OR: [
              {
                activityRegistrations: {
                  some: { activityId, statusCode: 'pass', deletedAt: null },
                },
              },
              { memberOrganizationMemberships: { some: currentMembership } },
            ],
          }),
      ...(keyword === undefined
        ? {}
        : {
            AND: [
              {
                OR: [
                  { realName: { contains: keyword, mode: 'insensitive' as const } },
                  { memberNo: { contains: keyword, mode: 'insensitive' as const } },
                ],
              },
            ],
          }),
    };

    const [total, members] = await Promise.all([
      this.prisma.member.count({ where }),
      this.prisma.member.findMany({
        where,
        select: {
          id: true,
          memberNo: true,
          realName: true,
          nickname: true,
          gradeCode: true,
        },
        orderBy: [{ memberNo: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    // 空页也照发这一次查询:查询次数必须与结果多少无关(不变量 3),不能省成条件分支。
    const participantRows = draft
      ? []
      : await this.prisma.activityRegistration.findMany({
          where: {
            activityId,
            statusCode: 'pass',
            deletedAt: null,
            memberId: { in: members.map((member) => member.id) },
          },
          select: { memberId: true },
          distinct: ['memberId'],
        });
    const participantMemberIds = new Set(participantRows.map((row) => row.memberId));
    return {
      items: members.map((member) => ({
        id: member.id,
        gradeCode: member.gradeCode,
        ...toMemberLabelFields(member),
        eligibilitySource: participantMemberIds.has(member.id)
          ? 'participant'
          : 'organization-member',
      })),
      total,
      page,
      pageSize,
    };
  }

  async listResponsibilities(activityId: string, memberId: string) {
    return this.responsibilities.listManaged(activityId, memberId);
  }

  async addCollaborator(
    activityId: string,
    dto: CreateActivityCollaboratorDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.responsibilities.addCollaborator(activityId, dto, user, auditMeta, 'owner');
  }

  async endCollaborator(
    activityId: string,
    assignmentId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.responsibilities.endCollaborator(
      activityId,
      assignmentId,
      user,
      auditMeta,
      'owner',
    );
  }

  async transferOwner(
    activityId: string,
    dto: TransferActivityOwnerDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.responsibilities.transferOwner(activityId, dto, user, auditMeta, 'owner');
  }

  async transferInitiator(
    activityId: string,
    dto: TransferActivityInitiatorDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    return this.responsibilities.transferInitiator(activityId, dto, user, auditMeta);
  }

  private assertManagedDraftConfiguration(dto: CreateActivityDto): void {
    const registrationModes = ['open_apply', 'invitation_only', 'admin_only', 'paused'];
    if (
      dto.registrationModeCode === undefined ||
      dto.visibilityCode === undefined ||
      dto.defaultLocationRequired === undefined ||
      !registrationModes.includes(dto.registrationModeCode) ||
      !isActivityVisibility(dto.visibilityCode)
    ) {
      throw new BizException(BizCode.ACTIVITY_DRAFT_CONFIGURATION_INVALID);
    }
  }

  private async assertFormalMember(memberId: string, tx?: Prisma.TransactionClient): Promise<void> {
    const member = await (tx ?? this.prisma).member.findFirst({
      where: { id: memberId, status: MemberStatus.ACTIVE, deletedAt: null },
      select: { gradeCode: true },
    });
    if (!isFormalMemberGradeCode(member?.gradeCode)) {
      throw new BizException(BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
    }
  }
}
