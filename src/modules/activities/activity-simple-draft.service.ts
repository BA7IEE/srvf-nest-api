import {
  QualificationRuleSetVersionService,
  readActivityGrades,
} from './qualification-rule-set-version.service';
import { CREATION_PLACE_VISIBILITIES } from './dto/app/app-managed-activity-creation-place.dto';
import { assertStoredMapLocations } from './activity-map-location';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import appConfig from '../../config/app.config';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { assertActivityMarkdownReferences, isActivityMarkdown } from './activity-markdown';
import { ActivityAccessService } from './activity-access.service';
import {
  mayReadInitialSubmission,
  reviewIdentitySelect,
} from './activity-publish-review-visibility';
import { ActivityCreationService } from './activity-creation.service';
import { mapCreationPlace, mapQuickCreation } from './activity-creation-command';
import { ActivityDraftAuditRecorder } from './activity-draft-audit-recorder';
import { ActivityFromTemplateService } from './activity-from-template.service';
import { ActivityInitiationPolicy } from './activity-initiation-policy';
import {
  ActivityMetricSelectionAccess,
  lockMetricSelectionReference,
} from './activity-metric-selection-access';
import { parseActivityMetricSelection } from './activity-metric-selection';
import { writeSimpleDraftPlaces } from './activity-place-writer';
import {
  parseSimpleActivityInstance,
  simpleActivityOverrideColumns,
  simpleDraftHash,
  simpleDraftLayout,
} from './activity-simple-draft-plan';
import { parseStoredTemplateVersion } from './activity-template-version-presenter';
import { DIRECT_CREATION } from './activity-simple-origin';
import { DIRECT_SESSION, DIRECT_POSITION } from './activity-simple-direct';
import { matchesSimpleReviewProfile } from './activity-simple-review-profile';
import { ActivityTimePolicySelectionAccess } from './activity-time-policy-selection-access';
import { ActivityTimePolicySelectionService } from './activity-time-policy-selection.service';
import { ActivityContributionPolicySelectionAccess } from './activity-contribution-policy-selection-access';
import { ActivityContributionPolicySelectionService } from './activity-contribution-policy-selection.service';
import { readStoredActivityTimePolicySelection } from './activity-time-policy-selection-presenter';
import { readStoredActivityContributionPolicySelection } from './activity-contribution-policy-selection-presenter';
import type {
  AdminCreateDirectActivityDto,
  AdminCreateSimpleActivityDto,
  AdminSaveSimpleActivityDto,
} from './dto/admin/admin-simple-activity.dto';
import type { CanonicalValue } from './settlement-content-hash';
import { AppManagedActivitiesService } from './app-managed-activities.service';
import { ActivityPublishReviewSubmitService } from './activity-publish-review-submit.service';
import type { AdminSubmitSimpleActivityReviewDto } from './dto/admin/admin-simple-activity.dto';

const ACTIVITY = {
  id: true,
  updatedAt: true,
  title: true,
  organizationId: true,
  activityTypeCode: true,
  startAt: true,
  endAt: true,
  location: true,
  isOnline: true,
  locationSupplement: true,
  description: true,
  capacity: true,
  registrationDeadline: true,
  registrationNotes: true,
  content: true,
  statusCode: true,
  initiatorMemberId: true,
  workflowRevision: true,
  selectedTemplateVersionId: true,
  allocationModeCode: true,
  genderRequirementCode: true,
  requiresInsurance: true,
  isPublicRegistration: true,
  registrationModeCode: true,
  registrationSchema: true,
  visibilityCode: true,
  defaultLocationRequired: true,
  defaultCheckInRadiusMeters: true,
  metricRequirementCode: true,
  selectedMetricSetVersionId: true,
  selectedMetricSetDefinitionHash: true,
  metricSelectionRevision: true,
  timePolicySelectionRevision: true,
  currentTimePolicySelectionRevisionId: true,
  contributionPolicySelectionRevision: true,
  currentContributionPolicySelectionRevisionId: true,
  locationLongitude: true,
  locationLatitude: true,
} as const satisfies Prisma.ActivitySelect;
type ActivityRow = Prisma.ActivityGetPayload<{ select: typeof ACTIVITY }>;
type Tx = Prisma.TransactionClient;

// 仅用于判权，不把创建账号或政策来源加入已有的草稿指纹和响应。
const POLICY_SOURCE = {
  select: { originCode: true, templateId: true, createdByUserId: true },
} as const;

@Injectable()
export class ActivitySimpleDraftService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly creation: ActivityCreationService,
    private readonly access: ActivityAccessService,
    private readonly identities: ActivityMetricSelectionAccess,
    private readonly initiation: ActivityInitiationPolicy,
    private readonly templates: ActivityFromTemplateService,
    private readonly timeAccess: ActivityTimePolicySelectionAccess,
    private readonly timePolicies: ActivityTimePolicySelectionService,
    private readonly contributionAccess: ActivityContributionPolicySelectionAccess,
    private readonly contributionPolicies: ActivityContributionPolicySelectionService,
    private readonly audit: ActivityDraftAuditRecorder,
    private readonly managed: AppManagedActivitiesService,
    private readonly reviewSubmit: ActivityPublishReviewSubmitService,
    @Inject(appConfig.KEY) private readonly config: ConfigType<typeof appConfig>,
    private readonly qualifications: QualificationRuleSetVersionService,
  ) {}

  activityTypes(user: CurrentUserPayload) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.identities.current(tx, user, 'app');
        return this.access.listAuthoringActivityTypes(tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  organizationOptions(user: CurrentUserPayload) {
    return this.prisma.$transaction(
      async (tx) => {
        const actor = await this.identities.current(tx, user, 'app');
        if (!actor.memberId) throw new BizException(BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
        const eligible = await this.managed.organizationOptions(actor, actor.memberId, tx);
        const scope = await this.access.creationOrganizationScope(actor, tx);
        if (!scope.hasPermission) return [];
        if (scope.global) return eligible;
        const ids = new Set(scope.organizationIds);
        const options = eligible.filter((option) => ids.has(option.organizationId));
        return options;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  submitReview(
    activityId: string,
    input: AdminSubmitSimpleActivityReviewDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ) {
    if (
      input.expectedDraftHash !== undefined &&
      (typeof input.expectedDraftHash !== 'string' ||
        !/^[0-9a-f]{64}$/u.test(input.expectedDraftHash))
    )
      throw new BizException(BizCode.BAD_REQUEST);
    return this.reviewSubmit.submitInitialProposal(
      activityId,
      { operationKey: input.operationKey, confirmation: input.confirmation },
      user,
      meta,
      async (tx) => {
        await this.authorize(tx, activityId, user, 'read');
      },
      input.expectedDraftHash === undefined
        ? undefined
        : {
            expectedDraftHash: input.expectedDraftHash,
            assertCurrent: async (tx) => {
              const { activity } = await this.authorize(tx, activityId, user, 'read');
              // Called after exact replay under the Activity lock, also held by rule writers.
              const bundle = await this.readBundle(tx, activity);
              if (!bundle.grades.simple)
                throw new BizException(BizCode.ACTIVITY_SIMPLE_REVIEW_REQUIRES_PROFESSIONAL_FLOW);
              this.assertSimple(bundle);
              if (this.hash(bundle) !== input.expectedDraftHash)
                throw new BizException(BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
              const template = bundle.template ? parseStoredTemplateVersion(bundle.template) : null;
              return (proposal) => {
                if (!matchesSimpleReviewProfile(proposal, template, bundle.places))
                  throw new BizException(BizCode.ACTIVITY_SIMPLE_REVIEW_REQUIRES_PROFESSIONAL_FLOW);
              };
            },
          },
    );
  }

  async createDirect(
    input: AdminCreateDirectActivityDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ) {
    const result = await this.creation.createDirect(input, user, meta);
    return {
      activityId: result.activity.activityId,
      createdAt: result.activity.createdAt,
      createdStatusCode: result.activity.createdStatusCode,
      replayed: result.replayed,
    };
  }

  async create(input: AdminCreateSimpleActivityDto, user: CurrentUserPayload, meta: AuditMeta) {
    const command = {
      ...mapQuickCreation({
        operationKey: input.operationKey,
        templateVersionId: input.templateVersionId,
        title: input.title,
        organizationId: input.organizationId,
        startAt: input.startAt,
        endAt: input.endAt,
        location: input.location,
        isOnline: input.isOnline,
        confirmedCapacity: input.confirmedCapacity,
        defaultPlaceVisibilityCode: input.defaultPlaceVisibilityCode,
        places: input.places,
      }),
      ...(input.instance === undefined
        ? {}
        : { instance: parseSimpleActivityInstance(input.instance) }),
    };
    const result = await this.creation.createQuick(command, user, meta, true);
    return {
      activityId: result.activity.activityId,
      createdAt: result.activity.createdAt,
      createdStatusCode: result.activity.createdStatusCode,
      replayed: result.replayed,
    };
  }

  get(activityId: string, user: CurrentUserPayload) {
    return this.prisma.$transaction(
      async (tx) => {
        const { activity, actor } = await this.authorize(tx, activityId, user, 'read');
        const bundle = await this.readBundle(tx, activity);
        this.assertSimple(bundle);
        return this.present(tx, bundle, actor);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  save(
    activityId: string,
    input: AdminSaveSimpleActivityDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ) {
    const instance = parseSimpleActivityInstance(input.instance, true);
    if (!/^[0-9a-f]{64}$/u.test(input.expectedDraftHash))
      throw new BizException(BizCode.BAD_REQUEST);
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { id: string; organizationId: string }[]
      >`SELECT "id", "organizationId" FROM "Activity" WHERE "id" = ${activityId} AND "deletedAt" IS NULL FOR UPDATE`;
      if (locked.length !== 1) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      // 以根锁下的原组织为准，避免改派写入后，锁后复核把这次操作当作原组织内保存。
      const intent = locked[0].organizationId === input.organizationId ? 'save' : 'transfer';
      let current = await this.authorize(tx, activityId, user, intent);
      const revalidate = async () => {
        current = await this.authorize(tx, activityId, user, intent);
      };
      await tx.$queryRaw`SELECT "id" FROM "ActivitySession" WHERE "activityId" = ${activityId} AND "deletedAt" IS NULL ORDER BY "id" FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "ActivitySessionPosition" WHERE "activityId" = ${activityId} AND "deletedAt" IS NULL ORDER BY "id" FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "ActivityPlace" WHERE "activityId" = ${activityId} ORDER BY "id" FOR UPDATE`;
      await revalidate();
      const before = await this.readBundle(tx, current.activity);
      this.assertSimple(before);
      if (this.hash(before) !== input.expectedDraftHash)
        throw new BizException(BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
      const selected = before.template
        ? await this.templates.simpleDraftTemplateWithinTransaction(
            tx,
            before.template.id,
            revalidate,
          )
        : null;
      if (selected?.definitionHash !== before.template?.definitionHash)
        throw new BizException(BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
      const startAt = new Date(input.startAt),
        endAt = new Date(input.endAt);
      this.access.assertStartEndValid(startAt, endAt);
      this.access.assertRegistrationDeadlineValid(
        instance.registrationDeadline === null ? null : new Date(instance.registrationDeadline),
        startAt,
      );
      const layout = simpleDraftLayout(
        selected?.definition ?? null,
        startAt,
        endAt,
        instance.capacity,
        input.location,
      );
      if (!current.canUseCreationGrant) {
        await this.initiation.resolveInitiator(current.actor, input.organizationId, undefined, tx);
        await this.access.assertCanOrThrow(
          current.actor,
          'activity.update.record',
          { type: 'organization', id: input.organizationId },
          tx,
        );
      }
      const session = before.sessions[0],
        position = before.positions[0];
      if (instance.genderRequirementCode != null) {
        await this.access.assertDictItemValid(
          'gender_requirement',
          instance.genderRequirementCode,
          BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
          tx,
        );
      }
      if (instance.content !== undefined) {
        await assertActivityMarkdownReferences(
          tx,
          activityId,
          instance.content,
          current.activity.content,
        );
      }
      const changeLocationPolicy =
        instance.defaultLocationRequired !== undefined ||
        instance.defaultCheckInRadiusMeters !== undefined;
      const locationRequired = instance.defaultLocationRequired ?? session.locationRequired;
      if (locationRequired && position.locationRequired === false) {
        throw new BizException(BizCode.ACTIVITY_SESSION_LOCATION_POLICY_INVALID);
      }
      const overrides = simpleActivityOverrideColumns(instance, current.activity);
      await tx.activity.update({
        where: { id: activityId },
        data: {
          title: input.title,
          organizationId: input.organizationId,
          startAt,
          endAt,
          location: input.location,
          isOnline: input.isOnline ?? current.activity.isOnline,
          ...overrides,
          registrationDeadline:
            instance.registrationDeadline === null ? null : new Date(instance.registrationDeadline),
        },
      });
      const gradesChanged =
        instance.gradeCodes !== undefined &&
        (await this.qualifications.setDraftGrades(tx, activityId, instance.gradeCodes));
      await tx.activitySession.update({ where: { id: session.id }, data: layout.session });
      await tx.activitySessionPosition.update({
        where: { id: position.id },
        data: layout.position,
      });
      const places = input.places.map((place) => {
        const existing = before.places.find(
          (row) => row.sessionId === null && row.roleCode === place.roleCode,
        );
        // 编辑旧受限地点时，省略范围表示不改变原值。
        const mapped = mapCreationPlace(place);
        if (place.visibilityCode === undefined && existing) {
          const visibility = CREATION_PLACE_VISIBILITIES.find(
            (code) => code === existing.visibilityCode,
          );
          if (!visibility) throw new BizException(BizCode.BAD_REQUEST);
          mapped.visibilityCode = visibility;
        }
        return mapped;
      });
      await writeSimpleDraftPlaces(tx, {
        actorUserId: user.id,
        isOnline: input.isOnline ?? current.activity.isOnline,
        activityId,
        revalidate,
        sessions: [
          {
            id: session.id,
            code: session.code,
            locationText: input.location,
            hasLegacyCoordinates: session.longitude != null && session.latitude != null,
          },
        ],
        ...(changeLocationPolicy || locationRequired
          ? {
              simpleLocationPolicy: {
                locationRequired,
                locationPolicySourceCode: changeLocationPolicy
                  ? 'activity'
                  : session.locationPolicySourceCode,
                radiusMeters: locationRequired
                  ? changeLocationPolicy
                    ? ((instance.defaultCheckInRadiusMeters === undefined
                        ? current.activity.defaultCheckInRadiusMeters
                        : instance.defaultCheckInRadiusMeters) ??
                      this.config.attendance.checkInRadiusMeters)
                    : session.radiusMeters
                  : null,
              },
            }
          : {}),
        places: places.flatMap((place) => [place, { ...place, sessionCode: session.code }]),
      });
      await assertStoredMapLocations(tx, activityId);
      await revalidate();
      if (current.activity.metricRequirementCode !== null) {
        const pointer =
          current.activity.selectedMetricSetVersionId === null
            ? null
            : await tx.activityMetricSetVersion.findFirst({
                where: { id: current.activity.selectedMetricSetVersionId },
              });
        const selection = parseActivityMetricSelection(
          current.activity.metricRequirementCode === 'not_required'
            ? { metricRequirementCode: 'not_required', metricSetPointer: null }
            : {
                metricRequirementCode: current.activity.metricRequirementCode,
                metricSetPointer: pointer && {
                  id: pointer.id,
                  code: pointer.code,
                  version: pointer.version,
                  schemaVersion: pointer.schemaVersion,
                  definitionHash: current.activity.selectedMetricSetDefinitionHash,
                },
              },
        );
        await lockMetricSelectionReference(tx, selection, revalidate);
      }
      await this.timePolicies.assertCurrentForDraftWithinTransaction(
        tx,
        current.activity,
        revalidate,
      );
      await this.contributionPolicies.assertCurrentForDraftWithinTransaction(
        tx,
        current.activity,
        revalidate,
      );
      await revalidate();
      await this.audit.log({
        activityId,
        sessionId: session.id,
        positionId: position.id,
        operation: 'simple-draft-update',
        actorUserId: current.actor.id,
        actorRoleSnap: current.actor.role,
        changedFields: [
          'title',
          'organizationId',
          'startAt',
          'endAt',
          'location',
          'capacity',
          'registrationDeadline',
          'description',
          'registrationNotes',
          ...(gradesChanged ? ['qualificationRuleSets'] : []),
          ...Object.keys(overrides).filter(
            (field) => !['capacity', 'description', 'registrationNotes'].includes(field),
          ),
          'places',
        ],
        auditMeta: meta,
        tx,
      });
      const after = await this.readBundle(tx, current.activity);
      this.assertSimple(after);
      return this.present(tx, after, current.actor);
    });
  }

  // 草稿发起人可以移交。直接创建有唯一命令回执，模板创建则在同一事务写入创建审计。
  // 只检查本人是否创建，不读取审计内容。无法确认来源时仍须使用更新权。
  private async isOriginalCreator(tx: Tx, activity: ActivityRow, userId: string): Promise<boolean> {
    if (activity.selectedTemplateVersionId === null) {
      const receipt = await tx.activityCreationCommandReceipt.findUnique({
        where: { activityId: activity.id },
        select: { commandCode: true, actorUserId: true },
      });
      return receipt?.commandCode === DIRECT_CREATION && receipt.actorUserId === userId;
    }
    const creation = await tx.auditLog.findFirst({
      where: {
        resourceType: 'activity',
        resourceId: activity.id,
        event: 'activity.publish',
        success: true,
        actorUserId: userId,
        OR: [
          { context: { path: ['extra', 'operation'], equals: 'create_quick' } },
          { context: { path: ['extra', 'operation'], equals: 'create_from_template' } },
        ],
      },
      select: { id: true },
    });
    return creation !== null;
  }

  private async authorize(
    tx: Tx,
    activityId: string,
    user: CurrentUserPayload,
    intent: 'read' | 'save' | 'transfer',
  ) {
    if (!this.config.activityResponsibilityWorkflow.enabled)
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    const actor = await this.identities.current(tx, user, 'app');
    if (actor.memberId !== user.memberId) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const row = await tx.activity.findFirst({
      where: notDeletedWhere({ id: activityId }),
      select: {
        ...ACTIVITY,
        currentTimePolicySelectionRevision: POLICY_SOURCE,
        currentContributionPolicySelectionRevision: POLICY_SOURCE,
      },
    });
    if (!row || !actor.memberId || actor.memberId !== row.initiatorMemberId)
      throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const {
      currentTimePolicySelectionRevision: time,
      currentContributionPolicySelectionRevision: contribution,
      ...activity
    } = row;
    await this.initiation.resolveInitiator(actor, activity.organizationId, undefined, tx);
    const write = intent !== 'read';
    const pending =
      write &&
      activity.statusCode === 'draft' &&
      (await tx.activityPublishReview.findFirst({
        where: { activityId, status: 'pending' },
        select: { id: true },
      }));
    // 仅当前发起人仍是创建者时，才可沿用创建权。读请求只在展示模板政策时需要判断。
    const canUseCreationGrant =
      intent !== 'transfer' &&
      (write || time != null || contribution != null) &&
      activity.statusCode === 'draft' &&
      !pending &&
      (await this.access.canCreateInOrganization(actor, activity.organizationId, tx)) &&
      (await this.isOriginalCreator(tx, activity, actor.id));
    if (write && !canUseCreationGrant) {
      await this.access.assertCanOrThrow(
        actor,
        'activity.update.record',
        { type: 'activity', id: activityId },
        tx,
      );
      if (activity.statusCode !== 'draft')
        throw new BizException(
          activity.statusCode === 'published'
            ? BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED
            : BizCode.ACTIVITY_STATUS_INVALID,
        );
      if (pending) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    }
    // 简单草稿不接受政策修改，仅允许回显和保留本人从所选模板继承的版本。
    const inherited = (source: typeof time) =>
      canUseCreationGrant &&
      activity.selectedTemplateVersionId !== null &&
      source?.originCode === 'template_creation' &&
      source.templateId === activity.selectedTemplateVersionId &&
      source.createdByUserId === actor.id;
    if (activity.timePolicySelectionRevision > 0 && !inherited(time)) {
      await this.timeAccess.authorize(tx, actor, 'admin', activityId, 'activity.time-policy.read');
      if (write)
        await this.timeAccess.authorize(
          tx,
          actor,
          'admin',
          activityId,
          'activity.time-policy.select',
        );
    }
    if (activity.contributionPolicySelectionRevision > 0 && !inherited(contribution)) {
      await this.contributionAccess.authorize(
        tx,
        actor,
        'admin',
        activityId,
        'activity.contribution-policy.read',
      );
      if (write)
        await this.contributionAccess.authorize(
          tx,
          actor,
          'admin',
          activityId,
          'activity.contribution-policy.select',
        );
    }
    return { actor, activity, canUseCreationGrant };
  }

  private async readBundle(tx: Tx, activity: ActivityRow) {
    const template = activity.selectedTemplateVersionId
      ? await tx.activityTemplate.findFirst({
          where: { id: activity.selectedTemplateVersionId },
          include: { family: true },
        })
      : null;
    if (!template) {
      if (activity.selectedTemplateVersionId !== null) throw new BizException(BizCode.BAD_REQUEST);
      const receipt = await tx.activityCreationCommandReceipt.findUnique({
        where: { activityId: activity.id },
        select: { commandCode: true },
      });
      if (receipt?.commandCode !== DIRECT_CREATION) throw new BizException(BizCode.BAD_REQUEST);
    }
    const [sessions, positions, places, forms, review, time, contribution, grades] =
      await Promise.all([
        tx.activitySession.findMany({
          where: notDeletedWhere({ activityId: activity.id }),
          orderBy: { id: 'asc' },
          take: 2,
        }),
        tx.activitySessionPosition.findMany({
          where: notDeletedWhere({ activityId: activity.id }),
          orderBy: { id: 'asc' },
          take: 2,
        }),
        tx.activityPlace.findMany({
          where: { activityId: activity.id },
          orderBy: { id: 'asc' },
          take: 13,
        }),
        tx.registrationFormVersion.findMany({
          where: { activityId: activity.id },
          include: { fields: { orderBy: { id: 'asc' } } },
          orderBy: { id: 'asc' },
        }),
        // Keep the original three-field, time-ordered fingerprint for existing clients.
        tx.activityPublishReview.findFirst({
          where: { activityId: activity.id },
          select: { id: true, status: true, requestType: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        activity.currentTimePolicySelectionRevisionId
          ? tx.activityTimePolicySelectionRevision.findFirst({
              where: {
                id: activity.currentTimePolicySelectionRevisionId,
                activityId: activity.id,
                revision: activity.timePolicySelectionRevision,
              },
              include: {
                items: {
                  include: { version: { include: { policy: true } } },
                  orderBy: { id: 'asc' },
                },
              },
            })
          : null,
        activity.currentContributionPolicySelectionRevisionId
          ? tx.activityContributionPolicySelectionRevision.findFirst({
              where: {
                id: activity.currentContributionPolicySelectionRevisionId,
                activityId: activity.id,
                revision: activity.contributionPolicySelectionRevision,
              },
              include: {
                items: {
                  include: { version: { include: { policy: true } } },
                  orderBy: { id: 'asc' },
                },
              },
            })
          : null,
        readActivityGrades(tx, activity.id, activity.statusCode),
      ]);
    if (
      activity.timePolicySelectionRevision > 0 !== (time !== null) ||
      activity.contributionPolicySelectionRevision > 0 !== (contribution !== null) ||
      (activity.timePolicySelectionRevision === 0) !==
        (activity.currentTimePolicySelectionRevisionId === null) ||
      (activity.contributionPolicySelectionRevision === 0) !==
        (activity.currentContributionPolicySelectionRevisionId === null)
    )
      throw new BizException(BizCode.BAD_REQUEST);
    if (time) readStoredActivityTimePolicySelection(time);
    if (contribution) readStoredActivityContributionPolicySelection(contribution);
    return {
      activity,
      template,
      sessions,
      positions,
      places,
      forms,
      review,
      time,
      contribution,
      grades,
    };
  }

  private assertSimple(bundle: Awaited<ReturnType<ActivitySimpleDraftService['readBundle']>>) {
    const { activity, sessions, positions, places, template } = bundle;
    if (
      sessions.length !== 1 ||
      positions.length !== 1 ||
      places.length < 2 ||
      places.length > 12 ||
      activity.allocationModeCode !== 'first_come'
    )
      throw new BizException(BizCode.BAD_REQUEST);
    const definition = (() => {
      try {
        return template ? parseStoredTemplateVersion(template) : null;
      } catch {
        throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
      }
    })();
    const expected = simpleDraftLayout(
      definition,
      activity.startAt,
      activity.endAt,
      activity.capacity,
      activity.location,
    );
    const session = sessions[0],
      position = positions[0];
    const sameInstant = (left: Date | null, right: Date | null) =>
      (left?.getTime() ?? null) === (right?.getTime() ?? null);
    if (
      position.sessionId !== session.id ||
      (activity.statusCode === 'draft' && session.statusCode !== 'scheduled') ||
      position.qualificationRuleSetId !== null ||
      session.startAt.getTime() !== activity.startAt.getTime() ||
      session.endAt.getTime() !== activity.endAt.getTime() ||
      session.capacity !== activity.capacity ||
      position.capacity !== activity.capacity ||
      !sameInstant(position.startAt, expected.position.startAt) ||
      !sameInstant(position.endAt, expected.position.endAt) ||
      !sameInstant(session.preparationStartAt, expected.session.preparationStartAt) ||
      position.code !==
        (definition ? definition.sessions[0].positions[0].code : DIRECT_POSITION.code) ||
      session.code !== (definition ? definition.sessions[0].code : DIRECT_SESSION.code) ||
      (!definition &&
        (position.attendanceRoleCode !== DIRECT_POSITION.attendanceRoleCode ||
          activity.metricRequirementCode !== 'not_required' ||
          activity.timePolicySelectionRevision !== 0 ||
          activity.contributionPolicySelectionRevision !== 0))
    )
      throw new BizException(BizCode.BAD_REQUEST);
    const root = places.filter((place) => place.sessionId === null),
      local = places.filter((place) => place.sessionId === session.id);
    if (
      root.length + local.length !== places.length ||
      root.length !== local.length ||
      new Set(root.map((place) => place.roleCode)).size !== root.length ||
      new Set(local.map((place) => place.roleCode)).size !== local.length ||
      root.filter((place) => place.roleCode === 'primary').length !== 1
    )
      throw new BizException(BizCode.BAD_REQUEST);
    for (const row of root) {
      const other = local.find((place) => place.roleCode === row.roleCode);
      const projection = (place: typeof row) => ({
        activityId: place.activityId,
        roleCode: place.roleCode,
        name: place.name,
        addressText: place.addressText,
        instruction: place.instruction,
        longitude: place.longitude,
        latitude: place.latitude,
        coordinateSystemCode: place.coordinateSystemCode,
        providerCode: place.providerCode,
        providerPlaceId: place.providerPlaceId,
        visibilityCode: place.visibilityCode,
        checkInEligible: place.checkInEligible,
        radiusMeters: place.radiusMeters,
        sourcePresetId: place.sourcePresetId,
      });
      if (!other || JSON.stringify(projection(row)) !== JSON.stringify(projection(other)))
        throw new BizException(BizCode.BAD_REQUEST);
    }
  }

  private hash(bundle: Awaited<ReturnType<ActivitySimpleDraftService['readBundle']>>) {
    const { activity, template, sessions, positions, places, forms, review, time, contribution } =
      bundle;
    return simpleDraftHash(
      JSON.parse(
        JSON.stringify({
          activity,
          template: template && {
            id: template.id,
            definitionHash: template.definitionHash,
            statusCode: template.statusCode,
            family: template.family,
          },
          sessions,
          positions,
          places,
          forms,
          review,
          time: time?.selectionHash ?? null,
          contribution: contribution?.selectionHash ?? null,
          grades: bundle.grades.fingerprint,
        }),
      ) as CanonicalValue,
    );
  }

  private async present(
    tx: Tx,
    bundle: Awaited<ReturnType<ActivitySimpleDraftService['readBundle']>>,
    actor: CurrentUserPayload,
  ) {
    const { activity: row, template, sessions, positions, places, time, contribution } = bundle;
    // Version order, not timestamp or CUID order, decides which application is current.
    // A hidden pending application still freezes the draft.
    const latest = bundle.review
      ? await tx.activityPublishReview.findFirst({
          where: { activityId: row.id },
          orderBy: [{ requestVersion: 'desc' }],
          select: reviewIdentitySelect,
        })
      : null;
    const review =
      latest &&
      (latest.requestType !== 'initial' ||
        latest.directPublish ||
        (await mayReadInitialSubmission(tx, latest, actor, row.initiatorMemberId)))
        ? { id: latest.id, status: latest.status, requestType: latest.requestType }
        : null;
    const session = sessions[0],
      position = positions[0];
    const policy = (kind: 'time' | 'contribution', revision: typeof time | typeof contribution) =>
      (revision?.items ?? []).map((item) => ({
        kind,
        layerCode: item.layerCode,
        mode: item.mode,
        name: item.version?.policy.name ?? null,
        version: item.version?.version ?? null,
        effectiveFrom: item.version?.effectiveFrom.toISOString() ?? null,
        effectiveUntil: item.version?.effectiveUntil?.toISOString() ?? null,
      }));
    return {
      activityId: row.id,
      title: row.title,
      organizationId: row.organizationId,
      activityTypeCode: row.activityTypeCode,
      allocationModeCode: row.allocationModeCode,
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
      location: row.location,
      isOnline: row.isOnline,
      locationSupplement: row.locationSupplement,
      instance: {
        capacity: row.capacity,
        registrationDeadline: row.registrationDeadline?.toISOString() ?? null,
        description: row.description,
        registrationNotes: row.registrationNotes,
        ...(isActivityMarkdown(row.content) ? { content: { ...row.content } } : {}),
        genderRequirementCode: row.genderRequirementCode,
        gradeCodes: bundle.grades.codes,
        requiresInsurance: row.requiresInsurance,
        registrationModeCode: row.registrationModeCode ?? undefined,
        visibilityCode: row.visibilityCode ?? undefined,
        defaultLocationRequired: row.defaultLocationRequired ?? undefined,
        defaultCheckInRadiusMeters: row.defaultCheckInRadiusMeters,
      },
      statusCode: row.statusCode,
      review,
      editable:
        row.statusCode === 'draft' &&
        latest?.status !== 'pending' &&
        (!template || template.statusCode === 'active'),
      draftHash: this.hash(bundle),
      selectedTemplateVersionId: template?.id ?? null,
      definitionHash: template?.definitionHash ?? null,
      session: {
        id: session.id,
        code: session.code,
        name: session.name,
        startAt: session.startAt.toISOString(),
        endAt: session.endAt.toISOString(),
        capacity: session.capacity,
        checkInOpenAt: session.checkInOpenAt.toISOString(),
        checkInCloseAt: session.checkInCloseAt.toISOString(),
        checkOutOpenAt: session.checkOutOpenAt.toISOString(),
        checkOutCloseAt: session.checkOutCloseAt.toISOString(),
        preparationStartAt: session.preparationStartAt?.toISOString() ?? null,
      },
      position: {
        id: position.id,
        code: position.code,
        name: position.name,
        attendanceRoleCode: position.attendanceRoleCode,
        capacity: position.capacity,
        startAt: position.startAt?.toISOString() ?? null,
        endAt: position.endAt?.toISOString() ?? null,
      },
      places: places
        .filter((place) => place.sessionId === null)
        .map((place) => ({
          roleCode: place.roleCode,
          visibilityCode: place.visibilityCode,
          inline: {
            name: place.name,
            addressText: place.addressText,
            ...(place.instruction === null ? {} : { instruction: place.instruction }),
            ...(place.longitude === null ||
            place.latitude === null ||
            place.coordinateSystemCode === null
              ? {}
              : {
                  coordinate: {
                    longitude: Number(place.longitude),
                    latitude: Number(place.latitude),
                    coordinateSystemCode: place.coordinateSystemCode,
                  },
                }),
            ...(place.providerCode === null ? {} : { providerCode: place.providerCode }),
            ...(place.providerPlaceId === null ? {} : { providerPlaceId: place.providerPlaceId }),
            checkInEligible: place.checkInEligible,
            ...(place.radiusMeters === null ? {} : { radiusMeters: place.radiusMeters }),
          },
        })),
      policies: [...policy('time', time), ...policy('contribution', contribution)],
    };
  }
}
