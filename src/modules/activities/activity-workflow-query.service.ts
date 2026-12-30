import {
  ActivityInitialDraftConfirmationService,
  hasCompleteDraftImages,
} from './activity-initial-draft-confirmation.service';
import {
  mayReadInitialSubmission,
  reviewIdentitySelect,
} from './activity-publish-review-visibility';
import type { ActivityCreationLogin } from './activity-creation-login';
import { draftVisibility } from './activity-draft-privacy';
import { ActivityWorkflowGate } from '../../common/activity-workflow/activity-workflow.gate';
import {
  attendanceWriteBarrier,
  offersOnsiteParticipation,
} from '../../common/activity-workflow/attendance-cutoff';
import { readActivityGrades } from './qualification-rule-set-version.service';
import { directCreationReceipt, hasDirectReceipt } from './activity-simple-origin';
import { isActivityMarkdown } from './activity-markdown';
import { Injectable } from '@nestjs/common';
import { toMemberLabelFields } from '../../common/identity/member-label.util';
import { Role, type Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import { ActivityClosurePolicy } from './activity-closure-policy';
import type {
  AppManagedActivitiesQueryDto,
  AppManagedActivityDetailDto,
  AppManagedActivityListItemDto,
  AppManagedActivityProjectionDto,
} from './dto/app/app-managed-activity.dto';
import { ActivityImageSigningService } from './activity-image-signing.service';
import { ACTIVITY_STATUS_ARCHIVED } from './activity-state-machine';
import { isStaleDraft } from './activity-archive-policy';
import { ActivityArchiveService } from './activity-archive.service';
import { ActivityOutcomeAccessService } from './activity-outcome-access.service';

export const managedActivitySelect = {
  id: true,
  title: true,
  activityTypeCode: true,
  allocationModeCode: true,
  selectedTemplateVersionId: true,
  creationCommandReceipts: directCreationReceipt,
  organizationId: true,
  startAt: true,
  endAt: true,
  location: true,
  isOnline: true,
  locationSupplement: true,
  description: true,
  registrationNotes: true,
  registrationDeadline: true,
  genderRequirementCode: true,
  locationLongitude: true,
  locationLatitude: true,
  content: true,
  capacity: true,
  statusCode: true,
  emergencyInitiation: { select: { id: true } },
  workflowRevision: true,
  requiresInsurance: true,
  isPublicRegistration: true,
  registrationModeCode: true,
  visibilityCode: true,
  defaultCheckInRadiusMeters: true,
  defaultLocationRequired: true,
  archiveWaitingDays: true,
  // P2-14 刀 A:封面 / 图集按 key 现签(不读裸 URL 遗留列)。
  coverImageKey: true,
  galleryImageKeys: true,
  galleryAttachmentIds: true,
  coverAttachmentId: true,
  currentClosureRevision: true,
  createdAt: true,
  updatedAt: true,
  initiator: {
    select: { id: true, memberNo: true, realName: true, nickname: true, gradeCode: true },
  },
  responsibilityAssignments: {
    where: { status: 'active' },
    select: {
      memberId: true,
      responsibilityType: true,
      canManageRegistrations: true,
      canManageAttendance: true,
      member: {
        select: { id: true, memberNo: true, realName: true, nickname: true, gradeCode: true },
      },
    },
  },
  publishReviews: {
    orderBy: [{ requestVersion: 'desc' }],
    take: 1,
    select: {
      ...reviewIdentitySelect,
      reviewNote: true,
    },
  },
  _count: {
    select: {
      registrations: { where: { deletedAt: null } },
      sessions: { where: { deletedAt: null } },
    },
  },
} as const satisfies Prisma.ActivitySelect;

export type ManagedActivityRow = Prisma.ActivityGetPayload<{
  select: typeof managedActivitySelect;
}>;

@Injectable()
export class ActivityWorkflowQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly closurePolicy: ActivityClosurePolicy,
    // P2-14 刀 A:封面 / 图集现签。
    private readonly images: ActivityImageSigningService,
    private readonly archives: ActivityArchiveService,
    private readonly outcomeAccess: ActivityOutcomeAccessService,
    private readonly workflowGate: ActivityWorkflowGate,
    private readonly confirmations?: ActivityInitialDraftConfirmationService,
  ) {}

  async list(
    memberId: string,
    query: AppManagedActivitiesQueryDto,
  ): Promise<PageResultDto<AppManagedActivityListItemDto>> {
    const where: Prisma.ActivityWhereInput = {
      deletedAt: null,
      AND: draftVisibility(memberId),
      // 归档默认不显示(维护者 2026-08-25 拍板②)。这是 AC-004 说的那个「负责人工作台」——
      // 归档动作就在本列表的行上,列表自己不排除已归档 = 归档了还留在原地。
      // ⚠️ 显式传 statusCode(含 'archived')时按传的来,`includeArchived` 只管默认视图那一格。
      ...(query.statusCode
        ? { statusCode: query.statusCode }
        : query.includeArchived
          ? {}
          : { statusCode: { not: ACTIVITY_STATUS_ARCHIVED } }),
      OR: [
        { initiatorMemberId: memberId },
        { responsibilityAssignments: { some: { memberId, status: 'active' } } },
      ],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.activity.findMany({
        where,
        select: managedActivitySelect,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.activity.count({ where }),
    ]);
    const activityIds = rows.map((row) => row.id);
    const registrationGroups =
      activityIds.length === 0
        ? []
        : await this.prisma.activityRegistration.groupBy({
            by: ['activityId', 'statusCode'],
            where: {
              activityId: { in: activityIds },
              deletedAt: null,
              statusCode: { in: ['pending', 'waitlisted'] },
            },
            _count: { _all: true },
          });
    const pendingByActivity = new Map<string, number>();
    for (const group of registrationGroups) {
      if (group.statusCode === 'pending') {
        pendingByActivity.set(group.activityId, group._count._all);
      }
    }
    const now = new Date();

    return {
      items: rows.map((row) => {
        const assignment = row.responsibilityAssignments.find((item) => item.memberId === memberId);
        const relationship =
          assignment?.responsibilityType === 'owner'
            ? 'owner'
            : assignment?.responsibilityType === 'collaborator'
              ? 'collaborator'
              : 'initiator';
        const closure = this.closurePolicy.decide(this.toClosureInput(row), now);
        return {
          activityId: row.id,
          title: row.title,
          statusCode: row.statusCode,
          startAt: row.startAt,
          endAt: row.endAt,
          relationship,
          pendingRegistrations: pendingByActivity.get(row.id) ?? 0,
          nextAction: closure.nextAction,
          // AC-004「长期未处理草稿在工作台**提示**」的后端半格。
          // 判据与归档闸共用 `isStaleDraft` —— 两处各写一遍必然漂移,而漂移的形态是
          // 「亮着可归档、点下去被 20155 拒」或「能归档却不提示」,两种都没人会发现。
          staleDraft: isStaleDraft(row.statusCode, row.updatedAt, now),
        };
      }),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async detail(
    activityId: string,
    memberId: string,
    request: CurrentUserPayload,
    creation?: ActivityCreationLogin,
    includeInitialDraftConfirmation = false,
  ): Promise<AppManagedActivityDetailDto> {
    const { row, gradeCodes, latest, user, confirmation } = await this.prisma.$transaction(
      async (tx) => {
        // The creation transaction has already committed. Check the binding again in the
        // snapshot that supplies the body, even if there has never been a review.
        const user = creation ? await creation.current(tx) : request;
        if (
          user.memberId !== memberId ||
          (!creation &&
            !(await tx.user.findFirst({
              where: {
                id: user.id,
                role: user.role,
                status: 'ACTIVE',
                deletedAt: null,
                memberId,
                member: { status: 'ACTIVE', deletedAt: null },
              },
              select: { id: true },
            })))
        )
          throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
        const row = await this.loadManaged(activityId, memberId, user.role, tx);
        const [requestReview] = row.publishReviews;
        let latest: (typeof row.publishReviews)[number] | null = requestReview ?? null;
        if (requestReview?.requestType === 'initial' && !requestReview.directPublish) {
          if (!(await mayReadInitialSubmission(tx, requestReview, user, row.initiator?.id ?? null)))
            latest = null;
        }
        const gradeCodes =
          row.statusCode === 'draft' && row.initiator?.id === memberId
            ? (await readActivityGrades(tx, activityId)).codes
            : undefined;
        const confirmation =
          includeInitialDraftConfirmation &&
          row.statusCode === 'draft' &&
          row.initiator?.id === memberId &&
          !row.emergencyInitiation &&
          requestReview?.status !== 'pending' &&
          gradeCodes !== undefined
            ? await this.confirmations?.read(tx, activityId, user)
            : undefined;
        return { row, gradeCodes, latest, user, confirmation };
      },
      { isolationLevel: 'RepeatableRead' },
    );
    const registrationGroups = await this.prisma.activityRegistration.groupBy({
      by: ['statusCode'],
      where: {
        activityId,
        deletedAt: null,
        statusCode: { in: ['pending', 'waitlisted'] },
      },
      _count: { _all: true },
    });
    const registrationCount = (statusCode: string) =>
      registrationGroups.find((group) => group.statusCode === statusCode)?._count._all ?? 0;
    const owner = row.responsibilityAssignments.find(
      (assignment) => assignment.responsibilityType === 'owner',
    );
    const mine = row.responsibilityAssignments.find(
      (assignment) => assignment.memberId === memberId,
    );
    const closure = this.closurePolicy.decide(this.toClosureInput(row));
    const settledArchiveReadiness =
      mine?.responsibilityType === 'owner' && closure.status === 'closed'
        ? await this.archives.readSettledReadiness(row)
        : undefined;

    // 只提示当前活动可读的入口，列表和收尾接口仍会分别重新判权。
    const canReadRegistrations =
      user.memberId === memberId &&
      mine?.canManageRegistrations === true &&
      (await this.authz.can(user, 'activity-registration.read.record', {
        type: 'activity',
        id: activityId,
      }));

    const canAddOnsiteParticipation =
      ['published', 'terminated'].includes(row.statusCode) &&
      canReadRegistrations &&
      (await this.authz.can(user, 'activity-registration.create.record', {
        type: 'activity',
        id: activityId,
      })) &&
      (await offersOnsiteParticipation(
        this.prisma,
        activityId,
        this.workflowGate.isV11Enabled() && !this.workflowGate.isReadonlyMaintenance(),
      )) &&
      !(await attendanceWriteBarrier(this.prisma, activityId));

    const activity = await this.toProjection(row);
    return {
      activity,
      ...(confirmation && hasCompleteDraftImages(row, activity)
        ? { initialDraftConfirmation: confirmation }
        : {}),
      ...(row.statusCode === 'published' &&
      row.initiator?.id === memberId &&
      user.memberId === memberId
        ? {
            editableGalleryAttachmentIds: row.galleryAttachmentIds,
            editableCoverAttachmentId: row.coverAttachmentId,
          }
        : {}),
      ...(row.statusCode === 'draft' && row.initiator?.id === memberId
        ? {
            gradeCodes,
            draftCreationMode:
              row.selectedTemplateVersionId != null
                ? ('template' as const)
                : hasDirectReceipt(row)
                  ? ('direct' as const)
                  : ('managed' as const),
          }
        : {}),
      canReadRegistrations,
      canAddOnsiteParticipation,
      canReadEndingWorkbench: await this.canReadEndingWorkbench(activityId, user),
      staleDraft: isStaleDraft(row.statusCode, row.updatedAt, new Date()),
      ...(settledArchiveReadiness ? { settledArchiveReadiness } : {}),
      // issue #1048 T1:`label` 由后端拼装,Prisma 行里没有。
      initiator:
        row.initiator === null
          ? null
          : {
              id: row.initiator.id,
              gradeCode: row.initiator.gradeCode,
              ...toMemberLabelFields(row.initiator),
            },
      owner:
        owner?.member == null
          ? null
          : {
              id: owner.member.id,
              gradeCode: owner.member.gradeCode,
              ...toMemberLabelFields(owner.member),
            },
      myResponsibility: mine
        ? {
            responsibilityType: mine.responsibilityType === 'owner' ? 'owner' : 'collaborator',
            canManageRegistrations: mine.canManageRegistrations,
            canManageAttendance: mine.canManageAttendance,
          }
        : null,
      publishReview: {
        ...(row.statusCode === 'draft' && row.emergencyInitiation ? { emergencyDraft: true } : {}),
        latestRequestId: latest?.id ?? null,
        requestType:
          latest?.requestType === 'initial' || latest?.requestType === 'change'
            ? latest.requestType
            : null,
        status:
          latest?.status === 'pending' ||
          latest?.status === 'approved' ||
          latest?.status === 'returned' ||
          latest?.status === 'withdrawn' ||
          latest?.status === 'cancelled'
            ? latest.status
            : null,
        reviewNote: latest?.reviewNote ?? null,
        // 第 3 批第二刀封死 directPublish：发布能力只表示可发起审核，不再表示可直接 approved。
        canDirectPublish: false,
      },
      counts: {
        sessions: row._count.sessions,
        pendingRegistrations: registrationCount('pending'),
        waitlistedRegistrations: registrationCount('waitlisted'),
      },
      closure,
    };
  }

  private async canReadEndingWorkbench(
    activityId: string,
    user: CurrentUserPayload,
  ): Promise<boolean> {
    try {
      // 复用收尾工作台对显式组织授权、当前身份、草稿发起人和负责人的完整判断。
      await this.outcomeAccess.authorize(this.prisma, user, activityId, 'activity.outcome.read');
      return true;
    } catch (error) {
      if (
        error instanceof BizException &&
        error.biz.code === BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE.code
      ) {
        return false;
      }
      throw error;
    }
  }

  async loadOwned(activityId: string, memberId: string): Promise<ManagedActivityRow> {
    const activity = await this.prisma.activity.findFirst({
      where: {
        id: activityId,
        deletedAt: null,
        AND: draftVisibility(memberId),
        responsibilityAssignments: {
          some: { memberId, responsibilityType: 'owner', status: 'active' },
        },
      },
      select: managedActivitySelect,
    });
    if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    return activity;
  }

  async loadManaged(
    activityId: string,
    memberId: string,
    role: Role = Role.USER,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<ManagedActivityRow> {
    const activity = await client.activity.findFirst({
      where: {
        id: activityId,
        deletedAt: null,
        AND: draftVisibility(memberId),
        ...(role === Role.SUPER_ADMIN
          ? {}
          : {
              OR: [
                { initiatorMemberId: memberId },
                { responsibilityAssignments: { some: { memberId, status: 'active' } } },
              ],
            }),
      },
      select: managedActivitySelect,
    });
    if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    return activity;
  }

  private toClosureInput(row: ManagedActivityRow) {
    return {
      statusCode: row.statusCode,
      endAt: row.endAt,
      currentClosureRevision: row.currentClosureRevision,
      emergencyDraft: Boolean(row.emergencyInitiation),
      latestPublishReviewStatus: row.publishReviews[0]?.status ?? null,
    };
  }

  private async toProjection(row: ManagedActivityRow): Promise<AppManagedActivityProjectionDto> {
    const content = isActivityMarkdown(row.content) ? row.content : null;
    const [signed, imageUrls] = await Promise.all([
      this.images.signImages(row),
      content ? this.images.markdownImageUrls(row.id, content.body) : null,
    ]);
    return {
      id: row.id,
      title: row.title,
      activityTypeCode: row.activityTypeCode,
      allocationModeCode: row.allocationModeCode,
      organizationId: row.organizationId,
      startAt: row.startAt,
      endAt: row.endAt,
      location: row.location,
      isOnline: row.isOnline,
      locationSupplement: row.locationSupplement,
      description: row.description,
      registrationNotes: row.registrationNotes,
      registrationDeadline: row.registrationDeadline,
      genderRequirementCode: row.genderRequirementCode,
      locationLongitude: row.locationLongitude == null ? null : Number(row.locationLongitude),
      locationLatitude: row.locationLatitude == null ? null : Number(row.locationLatitude),
      content,
      contentImageUrls: Object.fromEntries(
        [...(imageUrls ?? [])].flatMap(([id, url]) => (url ? [[id, url]] : [])),
      ),
      capacity: row.capacity,
      statusCode: row.statusCode,
      workflowRevision: row.workflowRevision,
      requiresInsurance: row.requiresInsurance,
      isPublicRegistration: row.isPublicRegistration,
      registrationModeCode: row.registrationModeCode,
      visibilityCode: row.visibilityCode,
      defaultCheckInRadiusMeters: row.defaultCheckInRadiusMeters,
      defaultLocationRequired: row.defaultLocationRequired,
      archiveWaitingDays: row.archiveWaitingDays,
      coverImageUrl: signed.coverImageUrl,
      galleryImageUrls: signed.galleryImageUrls ?? [],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
