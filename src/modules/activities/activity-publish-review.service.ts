import {
  assertRegistrationPublishable,
  registrationIsConsistent,
} from './activity-registration-write';
import { assertIndependentReviewer } from './activity-publish-review-identity';
import {
  EffectivePreviewDto,
  ConfirmEffectiveDto,
  EffectiveComparisonDto,
  EffectiveTargetsDto,
  EffectiveReceiptDto,
} from './activity-effective.dto';
import { assertMapLocations } from './activity-map-location';
import { assertEmergencyFormalPublicationAllowed } from './activity-emergency-publication-policy';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { MemberStatus, Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import appConfig from '../../config/app.config';
import { AuthzService } from '../authz/authz.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { revalidateActivityMarkdownForPublication } from './activity-markdown';
import {
  ApproveActivityPublishReviewDto,
  ActivityPublishReviewResponseDto,
  ReturnActivityPublishReviewDto,
} from './activity-publish-review.dto';
import { ActivityPublishReviewAuditRecorder } from './activity-publish-review-audit-recorder';
import {
  ActivityPublishReviewPresenter,
  readActivityPublishReviewAudienceOrganizationIds,
  readActivityPublishReviewAudienceTagCodes,
  activityPublishReviewViewSelect,
} from './activity-publish-review-presenter';
import { ActivityPublishReviewStateMachine } from './activity-publish-review-state-machine';
import { ActivityResponsibilityService } from './activity-responsibility.service';
import { ActivityResponsibilityPolicy } from './activity-responsibility-policy';
import { ActivityProposalValidator } from './activity-proposal-validator';
import { ActivityProposalApplier } from './activity-proposal-applier';
import { periodChanged, rescheduledRecipients } from './activity-notification-reschedule';
import { ActivityNotificationProducer } from './activity-notification-producer';
import {
  freezeAudienceTags,
  freezeRegistrationRoster,
  freezeResponsibility,
  isFrozenCohort,
  type FrozenAudience,
  type FrozenRecipientCohort,
} from './activity-recipient-freeze';
import { ACTIVE_REGISTRATION_STATUS_CODES } from './activity-access.service';
import { ActivityAllocationModeService } from './activity-allocation-mode.service';
import {
  ActivityPublishProposalV2Service,
  type ActivityTemplateResolution,
  type ActivityTemplateResolutionWithRegistrationForm,
  type ActivityTemplateResolutionWithQualificationRules,
  type ActivityTemplateResolutionWithSnapshotV6,
  type ActivityTemplateResolutionWithSnapshotV7,
  type ActivityTemplateResolutionWithSnapshotV8,
  type ActivityTemplateResolutionWithSnapshotV9,
  type ActivityPublishProposalSnapshotV7,
  type ActivityPublishProposalSnapshotV8,
  type ActivityPublishProposalSnapshotV9,
} from './activity-publish-proposal-v2.service';
import { lockActivityPublishMetricSelections } from './activity-publish-metric-selection';
import {
  activitySelectionFromV7MetricFields,
  assertActivityPublishProposalV7MetricTransition,
  parseActivityPublishProposalV7MetricFields,
} from './activity-publish-proposal-v7';
import {
  assertActivityPublishProposalV8TimePolicyTransition,
  parseActivityPublishProposalV8TimePolicyFields,
} from './activity-publish-proposal-v8';
import {
  assertActivityPublishProposalV9ContributionPolicyTransition,
  parseActivityPublishProposalV9ContributionPolicyFields,
} from './activity-publish-proposal-v9';
import {
  buildProposalSnapshot,
  ensureInitialPublishable,
  lockActivity,
  type PrismaTx,
} from './activity-publish-review-access';
import {
  activityPublishReviewIdempotencySelect,
  canonicalJson,
  hashCanonical,
} from './activity-publish-review-idempotency';
import { ActivityPublishReviewSubmitService } from './activity-publish-review-submit.service';
import {
  parseActivityProposalSnapshot,
  type ActivityProposalSnapshot,
} from './activity-proposal.types';

interface PublishedActivityEffect {
  visibilityCode: string | null;
  organizationId: string;
  activityId: string;
  activityTitle: string;
  startAt: Date;
  publishedAt: Date;
  requiresInsurance: boolean;
  isPublicRegistration: boolean;
  initiatorMemberId: string | null;
}

@Injectable()
export class ActivityPublishReviewService {
  private readonly logger = new Logger(ActivityPublishReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly stateMachine: ActivityPublishReviewStateMachine,
    private readonly presenter: ActivityPublishReviewPresenter,
    private readonly audit: ActivityPublishReviewAuditRecorder,
    private readonly notificationProducer: ActivityNotificationProducer,
    private readonly responsibilities: ActivityResponsibilityService,
    private readonly responsibilityPolicy: ActivityResponsibilityPolicy,
    private readonly proposalValidator: ActivityProposalValidator,
    private readonly proposalApplier: ActivityProposalApplier,
    private readonly proposalV2: ActivityPublishProposalV2Service,
    private readonly allocationModes: ActivityAllocationModeService,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
    private readonly submit: ActivityPublishReviewSubmitService,
  ) {}

  async submitInitial(
    ...args: Parameters<ActivityPublishReviewSubmitService['submitInitial']>
  ): ReturnType<ActivityPublishReviewSubmitService['submitInitial']> {
    return this.submit.submitInitial(...args);
  }

  async submitChange(
    ...args: Parameters<ActivityPublishReviewSubmitService['submitChange']>
  ): ReturnType<ActivityPublishReviewSubmitService['submitChange']> {
    return this.submit.submitChange(...args);
  }

  async submitInitialProposal(
    ...args: Parameters<ActivityPublishReviewSubmitService['submitInitialProposal']>
  ): ReturnType<ActivityPublishReviewSubmitService['submitInitialProposal']> {
    return this.submit.submitInitialProposal(...args);
  }

  async submitChangeProposal(
    ...args: Parameters<ActivityPublishReviewSubmitService['submitChangeProposal']>
  ): ReturnType<ActivityPublishReviewSubmitService['submitChangeProposal']> {
    return this.submit.submitChangeProposal(...args);
  }

  async templateResolution(
    ...args: Parameters<ActivityPublishReviewSubmitService['templateResolution']>
  ): ReturnType<ActivityPublishReviewSubmitService['templateResolution']> {
    return this.submit.templateResolution(...args);
  }

  async compatibilityPublish(
    ...args: Parameters<ActivityPublishReviewSubmitService['compatibilityPublish']>
  ): ReturnType<ActivityPublishReviewSubmitService['compatibilityPublish']> {
    return this.submit.compatibilityPublish(...args);
  }

  async compatibilityPublishWithAudienceTags(
    ...args: Parameters<ActivityPublishReviewSubmitService['compatibilityPublishWithAudienceTags']>
  ): ReturnType<ActivityPublishReviewSubmitService['compatibilityPublishWithAudienceTags']> {
    return this.submit.compatibilityPublishWithAudienceTags(...args);
  }

  private async lockReview(reviewId: string, tx: PrismaTx): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM activity_publish_reviews WHERE id = ${reviewId} FOR UPDATE
    `;
    if (rows.length === 0) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND);
    }
  }

  private assertAudienceTagsHttpEnabled(): void {
    if (!this.config.activityAudienceTags.httpEnabled) {
      throw new BizException(BizCode.SERVICE_UNAVAILABLE);
    }
  }

  /**
   * 审核结果通知的收件人(0 或 1 人)也要走冻结入口 —— 单人不是「不用冻结」的理由:
   * 重放时 owner 已经换人,不冻结就会发给新 owner,而当初通知的是老 owner。
   */
  private async freezeReviewOutcomeRecipient(
    tx: PrismaTx,
    reviewId: string,
    recipientMemberId: string | null,
    at: Date,
  ): Promise<FrozenRecipientCohort> {
    return freezeResponsibility(tx, {
      cohortKey: `activity-review-outcome:${reviewId}:${at.toISOString()}`,
      aggregateType: 'activity_publish_review',
      aggregateIds: [reviewId],
      basisRef: [`review:${reviewId}`],
      memberIds: [recipientMemberId],
      at,
    });
  }

  private freezeDefaultAudience(
    tx: PrismaTx,
    publication: PublishedActivityEffect,
  ): Promise<FrozenAudience> {
    return freezeAudienceTags(tx, {
      publication,
      activityId: publication.activityId,
      audienceTagCodes: null,
      at: publication.publishedAt,
    });
  }

  // Direct commands never transition a pending review. Discovery and confirmation both
  // require an organization grant. Published activities cannot take the publish transition.
  async effectiveTargets(
    user: CurrentUserPayload,
    activityId?: string,
  ): Promise<EffectiveTargetsDto> {
    if (!this.config.activityResponsibilityWorkflow.enabled) return { items: [] };
    return this.prisma.$transaction(async (tx) => {
      const actor = await loadActiveUserIdentityInTx(tx, user.id);
      if (!actor) throw new BizException(BizCode.RBAC_FORBIDDEN);
      const scope = await this.authz.getVisibleOrganizationScope(
        actor,
        'activity.publish.record',
        tx,
      );
      if (!scope.hasPermission) return { items: [] };
      const activities = await tx.activity.findMany({
        where: {
          id: activityId,
          deletedAt: null,
          AND: [
            {
              OR: [
                { statusCode: 'published' },
                ...(actor.memberId ? [{ initiatorMemberId: actor.memberId }] : []),
              ],
            },
          ],
          organizationId: scope.global ? undefined : { in: scope.organizationIds },
          OR: [
            { visibilityCode: null },
            { visibilityCode: { not: 'invitation' } },
            { isPublicRegistration: false },
            { statusCode: 'published' },
          ],
          statusCode: activityId ? { in: ['draft', 'published'] } : 'draft',
          emergencyInitiation: null,
          publishReviews: { none: { status: 'pending' } },
        },
        select: {
          id: true,
          title: true,
          statusCode: true,
          organizationId: true,
          requiresInsurance: true,
          isPublicRegistration: true,
          visibilityCode: true,
          registrationModeCode: true,
          isOnline: true,
          organization: { select: { name: true } },
          startAt: true,
          endAt: true,
          location: true,
          locationSupplement: true,
          locationLongitude: true,
          locationLatitude: true,
          capacity: true,
          sessions: {
            where: { deletedAt: null, statusCode: 'scheduled' },
            orderBy: { startAt: 'asc' },
            select: {
              id: true,
              name: true,
              startAt: true,
              endAt: true,
              locationText: true,
              locationSupplement: true,
              capacity: true,
              longitude: true,
              latitude: true,
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
      });
      const items: EffectiveTargetsDto['items'] = [];
      for (const {
        id,
        sessions,
        organization,
        startAt,
        endAt,
        location,
        locationSupplement,
        locationLongitude,
        locationLatitude,
        capacity,
        ...data
      } of activities) {
        if (data.statusCode === 'draft' && !registrationIsConsistent(data)) continue;
        if (
          !(await this.authz.can(
            actor,
            data.statusCode === 'draft' ? 'activity.publish.record' : 'activity.update.record',
            { type: 'activity', id },
            tx,
          ))
        )
          continue;
        items.push({
          ...data,
          organizationName: organization.name,
          visibilityCode: data.visibilityCode ?? 'internal',
          registrationModeCode: data.registrationModeCode ?? '',
          overview: {
            startAt: startAt.toISOString(),
            endAt: endAt.toISOString(),
            location,
            locationSupplement: locationSupplement ?? '',
            locationLatitude: locationLatitude?.toString() ?? null,
            locationLongitude: locationLongitude?.toString() ?? null,
            capacity,
          },
          activityId: id,
          sessions: sessions.map((s) => ({
            sessionId: s.id,
            name: s.name,
            startAt: s.startAt.toISOString(),
            endAt: s.endAt.toISOString(),
            locationText: s.locationText,
            locationSupplement: s.locationSupplement ?? '',
            capacity: s.capacity,
            longitude: s.longitude?.toString() ?? null,
            latitude: s.latitude?.toString() ?? null,
          })),
        });
      }
      return { items };
    });
  }

  async effective(
    activityId: string,
    dto: EffectivePreviewDto,
    user: CurrentUserPayload,
  ): Promise<EffectiveComparisonDto>;
  async effective(
    activityId: string,
    dto: ConfirmEffectiveDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<EffectiveReceiptDto>;
  async effective(
    activityId: string,
    dto: EffectivePreviewDto,
    user: CurrentUserPayload,
    auditMeta?: AuditMeta,
  ): Promise<EffectiveComparisonDto | EffectiveReceiptDto> {
    const command = auditMeta ? (dto as ConfirmEffectiveDto) : undefined;
    const initial = dto.intent === 'publish_now';
    if (
      !this.config.activityResponsibilityWorkflow.enabled ||
      (!initial && dto.intent !== 'change_now') ||
      (initial
        ? dto.change !== undefined || dto.activityChange !== undefined
        : !dto.change && !dto.activityChange) ||
      (command &&
        (command.confirmation !== true || !command.operationKey || !command.expectedSnapshotHash))
    )
      throw new BizException(BizCode.BAD_REQUEST);
    const mismatch = () =>
      new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
    const deny = () => new BizException(BizCode.RBAC_FORBIDDEN);
    return this.prisma.$transaction(async (tx) => {
      await lockActivity(activityId, tx);
      const a = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        include: { organization: { select: { name: true } } },
      });
      const authorize = async (replay = false) => {
        const actor = await loadActiveUserIdentityInTx(tx, user.id);
        if (!actor) throw deny();
        if (a.statusCode === 'draft' && (!actor.memberId || actor.memberId !== a.initiatorMemberId))
          throw deny();
        const scope = await this.authz.getVisibleOrganizationScope(
          actor,
          'activity.publish.record',
          tx,
        );
        if (
          !scope.hasPermission ||
          (!scope.global && !scope.organizationIds.includes(a.organizationId))
        )
          throw deny();
        if (
          !(initial && replay) &&
          !(await this.authz.can(
            actor,
            initial ? 'activity.publish.record' : 'activity.update.record',
            { type: 'activity', id: activityId },
            tx,
          ))
        )
          throw deny();
        return actor;
      };
      const requestHash = hashCanonical({ activityId, actor: user.id, dto });
      const previous = command
        ? await tx.activityPublishReview.findUnique({
            where: { operationKey: command.operationKey },
          })
        : null;
      await authorize(!!previous);
      if (previous) {
        if (
          !previous.directPublish ||
          previous.activityId !== activityId ||
          previous.submittedByUserId !== user.id ||
          previous.requestHash !== requestHash
        )
          throw mismatch();
        return { activityId, receiptId: previous.id };
      }
      assertEmergencyFormalPublicationAllowed(
        await tx.activityEmergencyInitiation.findUnique({
          where: { activityId },
          select: { id: true },
        }),
      );
      if (await tx.activityPublishReview.count({ where: { activityId, status: 'pending' } }))
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
      if (initial) assertRegistrationPublishable(a);
      if (initial) ensureInitialPublishable(a);
      else if (a.statusCode !== 'published') throw mismatch();
      const check = async () => {
        await authorize();
      };
      const snapshot = initial
        ? await this.proposalV2.buildInitial(tx, activityId, check)
        : await this.proposalV2.buildChange(
            tx,
            activityId,
            {
              activityPatch: dto.activityChange ?? {},
              confirmation: true,
              operationKey: command?.operationKey ?? 'preview-only',
              sessions: { create: [], update: dto.change ? [dto.change] : [], cancel: [] },
              positions: { create: [], update: [], cancel: [] },
            },
            check,
          );
      this.proposalValidator.assertOrganizationUnchanged(
        a.organizationId,
        snapshot.activity.organizationId,
      );
      await this.allocationModes.assertLockedActivityConsistent(tx, a);
      if (snapshot.baseWorkflowRevision !== a.workflowRevision) throw mismatch();
      assertMapLocations(snapshot.activity, snapshot.sessions);
      await revalidateActivityMarkdownForPublication(
        tx,
        activityId,
        snapshot.activity.content,
        initial ? undefined : a.content,
      );
      const visible = (rows: typeof snapshot.sessions) =>
        rows
          .filter((s) => s.statusCode === 'scheduled' && s.sessionId)
          .map((s) => ({
            sessionId: s.sessionId!,
            name: s.name,
            startAt: s.startAt,
            endAt: s.endAt,
            locationText: s.locationText,
            locationSupplement: s.locationSupplement ?? '',
            longitude: s.longitude,
            latitude: s.latitude,
            capacity: s.capacity,
          }));
      const before = visible(snapshot.base.sessions);
      const sessions = visible(snapshot.sessions);
      if (!sessions.length)
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_LIVE_SESSION_REQUIRED);
      const overviewOf = (v: typeof snapshot.activity) => ({
        startAt: v.startAt,
        endAt: v.endAt,
        location: v.location,
        locationSupplement: v.locationSupplement ?? '',
        locationLongitude: v.locationLongitude,
        locationLatitude: v.locationLatitude,
        capacity: v.capacity,
      });
      const previousOverview = overviewOf(snapshot.base.activity);
      const overview = overviewOf(snapshot.activity);
      const coordinate = (value: string | null) => (value == null ? null : Number(value));
      const allChanged =
        periodChanged(previousOverview, overview) ||
        previousOverview.location !== overview.location ||
        previousOverview.locationSupplement !== overview.locationSupplement ||
        coordinate(previousOverview.locationLongitude) !== coordinate(overview.locationLongitude) ||
        coordinate(previousOverview.locationLatitude) !== coordinate(overview.locationLatitude);
      if (dto.activityChange && !allChanged && previousOverview.capacity === overview.capacity)
        throw new BizException(BizCode.BAD_REQUEST);
      let memberIds: string[] = [];
      if (allChanged && !initial) {
        const active = await tx.activityRegistration.findMany({
          where: {
            activityId,
            deletedAt: null,
            statusCode: { in: [...ACTIVE_REGISTRATION_STATUS_CODES] },
          },
          select: { memberId: true },
        });
        memberIds = [...new Set(active.map((r) => r.memberId))].sort();
      }
      if (dto.change) {
        const old = before.find((s) => s.sessionId === dto.change?.sessionId);
        const next = sessions.find((s) => s.sessionId === dto.change?.sessionId);
        if (!old || !next || canonicalJson(old) === canonicalJson(next))
          throw new BizException(BizCode.BAD_REQUEST);
        if (
          !allChanged &&
          (periodChanged(old, next) ||
            old.locationText !== next.locationText ||
            old.locationSupplement !== next.locationSupplement ||
            coordinate(old.longitude) !== coordinate(next.longitude) ||
            coordinate(old.latitude) !== coordinate(next.latitude))
        ) {
          const people = await tx.activityParticipationIdentity.findMany({
            where: {
              activityId,
              sessionId: old.sessionId,
              registration: {
                deletedAt: null,
                statusCode: { in: [...ACTIVE_REGISTRATION_STATUS_CODES] },
              },
              currentStatusCode: { in: ['pending', 'waitlisted', 'pass', 'attended', 'settled'] },
            },
            select: { memberId: true },
          });
          memberIds = [...new Set(people.map((x) => x.memberId))].sort();
        }
      }
      const existingOwner = initial
        ? await tx.activityResponsibilityAssignment.findFirst({
            where: { activityId, responsibilityType: 'owner', status: 'active', endedAt: null },
            select: { id: true, memberId: true },
          })
        : null;
      const snapshotHash = hashCanonical({
        existingOwner,
        actor: user.id,
        intent: dto.intent,
        activityId,
        snapshot,
        updated: a.updatedAt.toISOString(),
        memberIds,
      });
      if (!command || !auditMeta)
        return {
          snapshotHash,
          previousOverview,
          overview,
          organizationName: a.organization.name,
          visibilityCode: a.visibilityCode ?? 'internal',
          registrationModeCode: a.registrationModeCode ?? '',
          isOnline: a.isOnline,
          activityId,
          title: a.title,
          organizationId: a.organizationId,
          statusCode: a.statusCode,
          requiresInsurance: a.requiresInsurance,
          isPublicRegistration: a.isPublicRegistration,
          before,
          sessions,
          recipientCount: memberIds.length,
        };
      if (snapshotHash !== command.expectedSnapshotHash) throw mismatch();
      const requestVersion =
        ((
          await tx.activityPublishReview.aggregate({
            where: { activityId },
            _max: { requestVersion: true },
          })
        )._max.requestVersion ?? 0) + 1;
      const actor = await authorize();
      const now = new Date();
      if (initial) ensureInitialPublishable(a, now);
      // The database requires the same actor in both provenance fields for a direct effect.
      const row = await tx.activityPublishReview.create({
        data: {
          activityId,
          directPublish: true,
          ...(initial ? { submittedAt: now, createdAt: now } : {}),
          requestVersion,
          requestType: initial ? 'initial' : 'change',
          status: 'approved',
          baseRevision: a.workflowRevision,
          snapshot: JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonValue,
          submittedByUserId: actor.id,
          reviewedByUserId: actor.id,
          reviewedAt: now,
          requestHash,
          operationKey: command.operationKey,
          // One confirmed command is the source of both the proposal and its effect.
          reviewOperationKey: command.operationKey,
          reviewRequestHash: requestHash,
        },
      });
      const versionKey = 'direct:' + row.id;
      const revalidate = async () => {
        const current = await authorize();
        if (initial) ensureInitialPublishable(a);
        return current;
      };
      const applied = await this.proposalV2.apply(tx, activityId, snapshot, {
        publish: initial,
        publishedByUserId: actor.id,
        publishedByUserRole: actor.role,
        at: now,
        versionKey,
        auditMeta,
        ...(snapshot.schemaVersion >= 8 &&
        'timePolicyPointers' in snapshot &&
        snapshot.timePolicyPointers
          ? {
              timePolicyPublishReview: {
                reviewId: row.id,
                expectedSelectionRevision: snapshot.timePolicyPointers.selectionRevision,
                proposalSelectionHash: snapshot.timePolicyPointers.proposalSelectionHash,
                actor,
                revalidate,
              },
            }
          : {}),
        ...(snapshot.schemaVersion === 9 && snapshot.contributionPolicyPointers
          ? {
              contributionPolicyPublishReview: {
                reviewId: row.id,
                expectedSelectionRevision: snapshot.contributionPolicyPointers.selectionRevision,
                proposalSelectionHash: snapshot.contributionPolicyPointers.proposalSelectionHash,
                actor,
                revalidate,
              },
            }
          : {}),
      });
      // A transferred draft may already have an owner. The activity lock serializes
      // assignment changes, so only fill an empty seat, never replace or re-grant it.
      if (initial && !existingOwner)
        await this.responsibilities.createOwnerForPublish(
          tx,
          activityId,
          a.initiatorMemberId,
          actor.id,
          now,
          actor.role,
          auditMeta,
        );
      await this.writeRuleSnapshot(tx, activityId, row.id, {
        expectedWorkflowRevision: applied.workflowRevision,
        resolvedConfig: applied.resolvedConfig,
        schemaVersion: snapshot.schemaVersion,
      });
      await this.audit.log({
        activityId,
        reviewId: row.id,
        operation: initial ? 'activity-direct-publish' : 'activity-direct-change',
        requestVersion,
        requestType: row.requestType,
        directPublish: true,
        actorUserId: actor.id,
        actorRoleSnap: actor.role,
        auditMeta,
        tx,
      });
      if (initial) {
        const effect = await this.loadPublishedEffect(activityId, tx);
        await this.notificationProducer.enqueuePublished(tx, {
          ...effect,
          audience: await this.freezeDefaultAudience(tx, effect),
        });
      } else if (memberIds.length) {
        await this.notificationProducer.enqueueScheduleChange(tx, {
          activityId,
          activityTitle: a.title,
          versionKey,
          requiresInsurance: a.requiresInsurance,
          before: null,
          after: null,
          rescheduled: 'all',
          directSessionName: allChanged
            ? null
            : sessions.find((s) => s.sessionId === dto.change?.sessionId)!.name,
          cohort: await freezeRegistrationRoster(tx, {
            cohortKey: 'activity-change:' + activityId + ':' + versionKey,
            aggregateType: 'activity',
            aggregateIds: [activityId],
            basisRef: [versionKey],
            memberIds,
            at: now,
          }),
        });
      }
      return { activityId, receiptId: row.id };
    });
  }

  async approve(
    reviewId: string,
    dto: ApproveActivityPublishReviewDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityPublishReviewResponseDto> {
    const reviewRequestHash =
      dto.operationKey === undefined ? null : this.reviewRequestHash('approve', reviewId, dto);
    const authz = await this.authz.explain(user, 'activity.publish.record', {
      type: 'activity_publish_review',
      id: reviewId,
    });
    if (!authz.allow) {
      throw new BizException(
        authz.reason === 'resource_not_found'
          ? BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND
          : BizCode.RBAC_FORBIDDEN,
      );
    }
    const seed = await this.prisma.activityPublishReview.findUnique({
      where: { id: reviewId },
      select: { activityId: true },
    });
    if (!seed) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND);

    let result: { dto: ActivityPublishReviewResponseDto; missingChangeOwner: boolean };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        await lockActivity(seed.activityId, tx);
        await this.lockReview(reviewId, tx);
        await this.revalidateReviewActor(tx, reviewId, user);
        assertEmergencyFormalPublicationAllowed(
          await tx.activityEmergencyInitiation.findUnique({
            where: { activityId: seed.activityId },
            select: { id: true },
          }),
        );
        const review = await tx.activityPublishReview.findUniqueOrThrow({
          where: { id: reviewId },
        });
        const audienceTagCodes = readActivityPublishReviewAudienceTagCodes(review.audienceTagCodes);
        const audienceOrganizationIds =
          readActivityPublishReviewAudienceOrganizationIds(review.audienceOrganizationIds) ?? [];
        if (audienceTagCodes !== null) this.assertAudienceTagsHttpEnabled();
        if (this.proposalV2.isSnapshot(review.snapshot) && dto.operationKey === undefined) {
          throw new BizException(BizCode.BAD_REQUEST);
        }
        if (review.submittedByUserId === user.id) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN);
        }
        const activity = await tx.activity.findUniqueOrThrow({
          where: { id: review.activityId },
          select: {
            statusCode: true,
            workflowRevision: true,
            organizationId: true,
            startAt: true,
            endAt: true,
            registrationDeadline: true,
            initiatorMemberId: true,
            visibilityCode: true,
            registrationModeCode: true,
            isPublicRegistration: true,
            content: true,
            allocationModeCode: true,
          },
        });
        await this.allocationModes.assertLockedActivityConsistent(tx, {
          id: review.activityId,
          allocationModeCode: activity.allocationModeCode,
        });
        if (dto.operationKey !== undefined && reviewRequestHash !== null) {
          const replay = await this.findReviewReplay(
            tx,
            dto.operationKey,
            reviewRequestHash,
            user.id,
          );
          if (replay) return { dto: replay, missingChangeOwner: false };
        }
        if (this.proposalV2.isSnapshot(review.snapshot)) {
          return this.approveV2Locked(
            tx,
            review,
            activity,
            dto,
            reviewRequestHash,
            user,
            auditMeta,
            audienceTagCodes,
            audienceOrganizationIds,
          );
        }
        const decision = this.stateMachine.decide('approve', review.status);
        if (!decision.allowed) throw new BizException(decision.biz);
        if (
          !['initial', 'change'].includes(review.requestType) ||
          review.baseRevision !== activity.workflowRevision
        ) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        let changeSnapshot: ActivityProposalSnapshot | null = null;
        if (review.requestType === 'initial') {
          const currentSnapshot = await buildProposalSnapshot(review.activityId, tx);
          if (canonicalJson(currentSnapshot) !== canonicalJson(review.snapshot)) {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
          }
          ensureInitialPublishable(activity);
          await revalidateActivityMarkdownForPublication(tx, review.activityId, activity.content);
        } else {
          if (activity.statusCode !== 'published') {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
          }
          try {
            changeSnapshot = parseActivityProposalSnapshot(review.snapshot);
          } catch {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
          }
          this.proposalValidator.assertOrganizationUnchanged(
            activity.organizationId,
            changeSnapshot.activity.organizationId,
          );
          await this.proposalValidator.validate(tx, review.activityId, changeSnapshot);
          await revalidateActivityMarkdownForPublication(
            tx,
            review.activityId,
            changeSnapshot.activity.content,
            activity.content,
          );
          await this.allocationModes.assertLockedActivityConsistent(tx, {
            id: review.activityId,
            allocationModeCode:
              changeSnapshot.activity.allocationModeCode ?? activity.allocationModeCode,
          });
        }
        assertRegistrationPublishable({
          ...activity,
          isPublicRegistration:
            changeSnapshot?.activity.isPublicRegistration ?? activity.isPublicRegistration,
        });
        const liveSessionCount = await tx.activitySession.count({
          where: { activityId: review.activityId, deletedAt: null, statusCode: 'scheduled' },
        });
        if (liveSessionCount === 0) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_LIVE_SESSION_REQUIRED);
        }
        await assertIndependentReviewer(tx, review, user);
        await this.revalidateReviewActor(tx, reviewId, user);
        const now = new Date();
        if (review.requestType === 'initial') ensureInitialPublishable(activity, now);
        const updatedReview = await tx.activityPublishReview.update({
          where: { id: review.id },
          data: {
            status: decision.nextStatus,
            reviewedByUserId: user.id,
            reviewedAt: now,
            reviewNote: dto.reviewNote ?? null,
            ...(dto.operationKey === undefined || reviewRequestHash === null
              ? {}
              : { reviewOperationKey: dto.operationKey, reviewRequestHash }),
          },
          select: activityPublishReviewViewSelect,
        });
        if (review.requestType === 'initial') {
          const initiator = await tx.activity.findUniqueOrThrow({
            where: { id: review.activityId },
            select: { initiatorMemberId: true },
          });
          await this.responsibilities.createOwnerForPublish(
            tx,
            review.activityId,
            initiator.initiatorMemberId,
            user.id,
            now,
            user.role,
            auditMeta,
          );
          await tx.activity.update({
            where: { id: review.activityId },
            data: {
              statusCode: 'published',
              publishedBy: user.id,
              publishedAt: now,
              workflowRevision: { increment: 1 },
            },
          });
        }
        const changeEffect =
          changeSnapshot === null
            ? null
            : await this.proposalApplier.apply(
                tx,
                review.activityId,
                changeSnapshot,
                user,
                auditMeta,
              );
        await this.writeRuleSnapshot(tx, review.activityId, review.id);
        const publishedEffect =
          review.requestType === 'initial'
            ? await this.loadPublishedEffect(review.activityId, tx)
            : null;
        let audienceRecipientMemberIds: string[] | null = null;
        let audienceCohort: FrozenRecipientCohort | null = null;
        if (audienceTagCodes !== null) {
          if (review.requestType !== 'initial') {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
          }
          if (!publishedEffect?.isPublicRegistration) throw new BizException(BizCode.BAD_REQUEST);
          const cohort = await freezeAudienceTags(tx, {
            activityId: review.activityId,
            publication: publishedEffect,
            audienceTagCodes,
            audienceOrganizationIds,
            at: publishedEffect.publishedAt,
          });
          if (!isFrozenCohort(cohort)) throw new BizException(BizCode.BAD_REQUEST);
          audienceCohort = cohort;
          audienceRecipientMemberIds = [...cohort.memberIds];
          await this.audit.logAudienceTagsApproved({
            activityId: review.activityId,
            reviewId: review.id,
            requestVersion: review.requestVersion,
            actorUserId: user.id,
            actorRoleSnap: user.role,
            audienceTagCodes,
            audienceOrganizationIds,
            recipientCount: audienceRecipientMemberIds.length,
            auditMeta,
            tx,
          });
        } else {
          await this.audit.log({
            activityId: review.activityId,
            reviewId: review.id,
            operation: 'publish-review-approve',
            requestVersion: review.requestVersion,
            requestType: review.requestType,
            directPublish: false,
            actorUserId: user.id,
            actorRoleSnap: user.role,
            auditMeta,
            tx,
          });
        }
        const recipientMemberId = await this.resolveReviewOutcomeRecipient(tx, {
          activityId: review.activityId,
          requestType: review.requestType,
          initiatorMemberId: activity.initiatorMemberId,
          at: now,
        });
        const activityTitle = publishedEffect?.activityTitle ?? changeEffect?.activityTitle;
        if (!activityTitle) {
          throw new Error(`activity review effect disappeared: ${review.id}`);
        }
        await this.notificationProducer.enqueueReviewOutcome(tx, {
          reviewId: review.id,
          activityId: review.activityId,
          activityTitle,
          reviewedAt: now,
          cohort: await this.freezeReviewOutcomeRecipient(tx, review.id, recipientMemberId, now),
          approved: true,
        });
        if (publishedEffect) {
          if (audienceCohort === null) {
            await this.notificationProducer.enqueuePublished(tx, {
              ...publishedEffect,
              audience: await this.freezeDefaultAudience(tx, publishedEffect),
            });
          } else {
            await this.notificationProducer.enqueuePublishedWithAudienceTags(tx, {
              ...publishedEffect,
              cohort: audienceCohort,
            });
          }
        }
        if (changeEffect) {
          const changeCohort = await freezeRegistrationRoster(tx, {
            cohortKey: `activity-change:${changeEffect.activityId}:review:${review.id}`,
            aggregateType: 'activity',
            aggregateIds: [changeEffect.activityId],
            basisRef: [`review:${review.id}`],
            memberIds: changeEffect.notificationMemberIds,
            at: now,
          });
          await this.notificationProducer.enqueueScheduleChange(tx, {
            activityId: changeEffect.activityId,
            activityTitle: changeEffect.activityTitle,
            versionKey: `review:${review.id}`,
            before: null,
            after: null,
            rescheduled:
              changeSnapshot && periodChanged(activity, changeSnapshot.activity)
                ? 'all'
                : new Set<string>(),
            requiresInsurance: false,
            cohort: changeCohort,
          });
          await this.notificationProducer.enqueueWaitlistPromotions(tx, {
            activityTitle: changeEffect.activityTitle,
            promoted: changeEffect.promoted,
            cohort: await freezeRegistrationRoster(tx, {
              cohortKey: `waitlist-promote:review:${review.id}`,
              aggregateType: 'activity_registration',
              aggregateIds: changeEffect.promoted.map((item) => item.registrationId),
              basisRef: [`review:${review.id}`],
              memberIds: changeEffect.promoted.map((item) => item.memberId),
              at: now,
            }),
          });
        }
        return {
          dto: this.presenter.toDto(updatedReview),
          missingChangeOwner: review.requestType === 'change' && recipientMemberId === null,
        };
      });
    } catch (error) {
      if (dto.operationKey === undefined || reviewRequestHash === null) throw error;
      result = {
        dto: await this.rethrowReviewOperationKeyConflict(
          error,
          dto.operationKey,
          reviewRequestHash,
          user.id,
        ),
        missingChangeOwner: false,
      };
    }
    if (result.missingChangeOwner) {
      this.logger.warn(
        `activity review outcome recipient missing (activity=${seed.activityId}, review=${reviewId})`,
      );
    }
    return result.dto;
  }

  private async lockV7MetricSelectionForApproval(
    tx: PrismaTx,
    review: {
      id: string;
      activityId: string;
      requestType: string;
      baseRevision: number;
    },
    snapshot: ActivityPublishProposalSnapshotV7,
    user: CurrentUserPayload,
  ): Promise<CurrentUserPayload> {
    try {
      let actor = user;
      const baseMetric = parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: snapshot.base.metricRequirementCode,
        metricSetPointer: snapshot.base.metricSetPointer,
        metricSelectionRevision: snapshot.base.metricSelectionRevision,
      });
      const targetMetric = parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: snapshot.metricRequirementCode,
        metricSetPointer: snapshot.metricSetPointer,
        metricSelectionRevision: snapshot.metricSelectionRevision,
      });
      const selection = activitySelectionFromV7MetricFields(targetMetric);
      const writesSelection = assertActivityPublishProposalV7MetricTransition(
        baseMetric,
        targetMetric,
      );
      if (
        (review.requestType === 'initial' && !snapshot.metricSelectionExplicit) ||
        (writesSelection && !snapshot.metricSelectionExplicit)
      ) {
        throw new TypeError('V7 selection write lacks explicit submission intent');
      }
      if (review.requestType === 'initial' && selection === null) {
        throw new TypeError('initial V7 proposal carries an unconfigured selection');
      }
      // A pending initial proposal and every explicit change-selection write need a live
      // catalogue reference. A no-op change proposal may retain an already published historic
      // reference so retirement never erases its interpretation.
      await lockActivityPublishMetricSelections(
        tx,
        selection === null
          ? []
          : [
              {
                selection,
                historical: review.requestType === 'change' && !snapshot.metricSelectionExplicit,
              },
            ],
        async () => {
          actor = await this.revalidateV7Approval(tx, review, snapshot, user);
        },
      );
      return actor;
    } catch (error) {
      if (error instanceof BizException) throw error;
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private async revalidateV7Approval(
    tx: PrismaTx,
    review: {
      id: string;
      activityId: string;
      requestType: string;
      baseRevision: number;
    },
    snapshot:
      | ActivityPublishProposalSnapshotV7
      | ActivityPublishProposalSnapshotV8
      | ActivityPublishProposalSnapshotV9,
    user: CurrentUserPayload,
  ): Promise<CurrentUserPayload> {
    const actor = await this.revalidateReviewActor(tx, review.id, user);
    const activity = await tx.activity.findUniqueOrThrow({
      where: { id: review.activityId },
      select: {
        statusCode: true,
        workflowRevision: true,
        organizationId: true,
        startAt: true,
        endAt: true,
        registrationDeadline: true,
        allocationModeCode: true,
      },
    });
    this.proposalValidator.assertOrganizationUnchanged(
      activity.organizationId,
      snapshot.activity.organizationId,
    );
    await this.allocationModes.assertLockedActivityConsistent(tx, {
      id: review.activityId,
      allocationModeCode: snapshot.activity.allocationModeCode,
    });
    const current = await this.proposalV2.rebuildCurrent(
      tx,
      review.activityId,
      snapshot.schemaVersion,
    );
    if (
      review.baseRevision !== activity.workflowRevision ||
      snapshot.baseWorkflowRevision !== review.baseRevision ||
      snapshot.baseSnapshotHash !== current.snapshotHash
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
    }
    if (review.requestType === 'initial') {
      ensureInitialPublishable(activity);
    } else if (review.requestType !== 'change' || activity.statusCode !== 'published') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
    }
    return actor;
  }

  /** Recheck only the reviewer fact after the target snapshot has started applying.  The full
   * stale-snapshot guard above is intentionally before mutation; rerunning it after a legitimate
   * change patch has updated Activity would compare the proposal base against its own target. */
  private async revalidateReviewActor(
    tx: PrismaTx,
    reviewId: string,
    user: CurrentUserPayload,
    permission:
      | 'activity.publish.record'
      | 'activity-review.return.request' = 'activity.publish.record',
  ): Promise<CurrentUserPayload> {
    const actor = await loadActiveUserIdentityInTx(tx, user.id);
    if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
    if (actor.memberId !== user.memberId || actor.role !== user.role)
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    const authz = await this.authz.explain(
      actor,
      permission,
      { type: 'activity_publish_review', id: reviewId },
      tx,
    );
    if (!authz.allow) {
      throw new BizException(
        authz.reason === 'resource_not_found'
          ? BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND
          : BizCode.RBAC_FORBIDDEN,
      );
    }
    return actor;
  }

  /** V8 retains V7's metric gate and then takes the time-policy shared locks in the documented
   * order.  The reviewer never needs the submitter's select code; approval reuses publish scope. */
  private async lockV8TimePolicySelectionForApproval(
    tx: PrismaTx,
    review: {
      id: string;
      activityId: string;
      requestType: string;
      baseRevision: number;
    },
    snapshot: ActivityPublishProposalSnapshotV8,
    user: CurrentUserPayload,
  ): Promise<CurrentUserPayload> {
    try {
      let actor = await this.lockV7MetricSelectionForApproval(
        tx,
        review,
        snapshot as unknown as ActivityPublishProposalSnapshotV7,
        user,
      );
      const base = parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: snapshot.base.timePolicyPointers,
      });
      const target = parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: snapshot.timePolicyPointers,
      });
      const writesSelection = assertActivityPublishProposalV8TimePolicyTransition(base, target);
      if (
        (review.requestType === 'initial' &&
          (!snapshot.timePolicySelectionExplicit || target.timePolicyPointers === null)) ||
        (writesSelection && !snapshot.timePolicySelectionExplicit)
      ) {
        throw new TypeError('V8 time-policy selection lacks explicit submission intent');
      }
      await this.proposalV2.assertV8TimePolicySnapshotAvailable(tx, snapshot, async () => {
        actor = await this.revalidateV7Approval(tx, review, snapshot, user);
      });
      return actor;
    } catch (error) {
      if (error instanceof BizException) throw error;
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  /** V9 keeps V7 metric and V8 time-policy approval locks, then re-resolves the contribution
   * selection against the locked Activity topology and active policy catalogue. */
  private async lockV9ContributionPolicySelectionForApproval(
    tx: PrismaTx,
    review: {
      id: string;
      activityId: string;
      requestType: string;
      baseRevision: number;
    },
    snapshot: ActivityPublishProposalSnapshotV9,
    user: CurrentUserPayload,
  ): Promise<CurrentUserPayload> {
    try {
      let actor = await this.lockV7MetricSelectionForApproval(
        tx,
        review,
        snapshot as unknown as ActivityPublishProposalSnapshotV7,
        user,
      );
      const baseTime = parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: snapshot.base.timePolicyPointers,
      });
      const targetTime = parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: snapshot.timePolicyPointers,
      });
      const writesTime = assertActivityPublishProposalV8TimePolicyTransition(baseTime, targetTime);
      if (
        (targetTime.timePolicyPointers !== null &&
          review.requestType === 'initial' &&
          !snapshot.timePolicySelectionExplicit) ||
        (writesTime && !snapshot.timePolicySelectionExplicit)
      ) {
        throw new TypeError('V9 time-policy selection lacks explicit submission intent');
      }
      if (targetTime.timePolicyPointers !== null) {
        await this.proposalV2.assertV8TimePolicySnapshotAvailable(
          tx,
          snapshot as unknown as ActivityPublishProposalSnapshotV8,
          async () => {
            actor = await this.revalidateV7Approval(tx, review, snapshot, user);
          },
        );
      }
      const base = parseActivityPublishProposalV9ContributionPolicyFields({
        contributionPolicyPointers: snapshot.base.contributionPolicyPointers,
      });
      const target = parseActivityPublishProposalV9ContributionPolicyFields({
        contributionPolicyPointers: snapshot.contributionPolicyPointers,
      });
      const writesSelection = assertActivityPublishProposalV9ContributionPolicyTransition(
        base,
        target,
      );
      if (
        (review.requestType === 'initial' &&
          (!snapshot.contributionPolicySelectionExplicit ||
            target.contributionPolicyPointers === null)) ||
        (writesSelection && !snapshot.contributionPolicySelectionExplicit)
      ) {
        throw new TypeError('V9 contribution-policy selection lacks explicit submission intent');
      }
      await this.proposalV2.assertV9ContributionPolicySnapshotAvailable(
        tx,
        review.activityId,
        snapshot,
        async () => {
          actor = await this.revalidateV7Approval(tx, review, snapshot, user);
        },
      );
      return actor;
    } catch (error) {
      if (error instanceof BizException) throw error;
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private async approveV2Locked(
    tx: PrismaTx,
    review: {
      id: string;
      activityId: string;
      requestType: string;
      requestVersion: number;
      baseRevision: number;
      status: string;
      snapshot: Prisma.JsonValue;
      submittedByUserId: string;
      submittedAt: Date;
    },
    activity: {
      statusCode: string;
      workflowRevision: number;
      organizationId: string;
      startAt: Date;
      endAt: Date;
      registrationDeadline: Date | null;
      initiatorMemberId: string | null;
      allocationModeCode: string;
      content?: Prisma.JsonValue;
    },
    dto: ApproveActivityPublishReviewDto,
    reviewRequestHash: string | null,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    audienceTagCodes: string[] | null,
    audienceOrganizationIds: string[],
  ): Promise<{ dto: ActivityPublishReviewResponseDto; missingChangeOwner: boolean }> {
    const decision = this.stateMachine.decide('approve', review.status);
    if (!decision.allowed) throw new BizException(decision.biz);
    if (review.requestType !== 'initial' && review.requestType !== 'change') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    const snapshot = await this.proposalV2.parseStoredSnapshot(
      tx,
      review.activityId,
      review.snapshot,
    );
    // V8/V9 selection revisions are database-anchored to this approval's idempotent review
    // receipt. Historical V2-V7 approvals retain their optional operationKey contract.
    if (
      (snapshot.schemaVersion === 8 || snapshot.schemaVersion === 9) &&
      (dto.operationKey === undefined || reviewRequestHash === null)
    ) {
      throw new BizException(BizCode.BAD_REQUEST);
    }
    this.proposalValidator.assertOrganizationUnchanged(
      activity.organizationId,
      snapshot.activity.organizationId,
    );
    const reviewer =
      snapshot.schemaVersion === 9
        ? await this.lockV9ContributionPolicySelectionForApproval(tx, review, snapshot, user)
        : snapshot.schemaVersion === 8
          ? await this.lockV8TimePolicySelectionForApproval(tx, review, snapshot, user)
          : snapshot.schemaVersion === 7
            ? await this.lockV7MetricSelectionForApproval(tx, review, snapshot, user)
            : user;
    const current = await this.proposalV2.rebuildCurrent(
      tx,
      review.activityId,
      snapshot.schemaVersion,
    );
    if (
      review.baseRevision !== activity.workflowRevision ||
      snapshot.baseWorkflowRevision !== review.baseRevision ||
      snapshot.baseSnapshotHash !== current.snapshotHash
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
    }
    await this.allocationModes.assertLockedActivityConsistent(tx, {
      id: review.activityId,
      allocationModeCode:
        snapshot.schemaVersion === 4 ||
        snapshot.schemaVersion === 5 ||
        snapshot.schemaVersion === 6 ||
        snapshot.schemaVersion === 7 ||
        snapshot.schemaVersion === 8 ||
        snapshot.schemaVersion === 9
          ? snapshot.activity.allocationModeCode
          : activity.allocationModeCode,
    });
    if (review.requestType === 'initial') {
      ensureInitialPublishable(activity);
    } else if (activity.statusCode !== 'published') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
    }
    assertRegistrationPublishable(snapshot.activity);
    if (!snapshot.sessions.some((session) => session.statusCode === 'scheduled')) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_LIVE_SESSION_REQUIRED);
    }
    await revalidateActivityMarkdownForPublication(
      tx,
      review.activityId,
      snapshot.activity.content,
      review.requestType === 'initial' ? undefined : activity.content,
    );

    await assertIndependentReviewer(tx, review, user);
    await this.revalidateReviewActor(tx, review.id, user);
    const now = new Date();
    if (review.requestType === 'initial') ensureInitialPublishable(activity, now);
    // V8/V9 revisions use the review itself as their immutable origin. Migrations validate the
    // approved reviewer/key/hash at commit, so mark this review first in the same transaction;
    // any later failure rolls this state back together with the selection and RuleSnapshot.
    let updatedReview =
      (snapshot.schemaVersion === 8 && snapshot.timePolicyPointers !== null) ||
      snapshot.schemaVersion === 9
        ? await tx.activityPublishReview.update({
            where: { id: review.id },
            data: {
              status: decision.nextStatus,
              reviewedByUserId: reviewer.id,
              reviewedAt: now,
              reviewNote: dto.reviewNote ?? null,
              ...(dto.operationKey === undefined || reviewRequestHash === null
                ? {}
                : { reviewOperationKey: dto.operationKey, reviewRequestHash }),
            },
            select: activityPublishReviewViewSelect,
          })
        : null;
    assertMapLocations(snapshot.activity, snapshot.sessions);
    const revalidate = async () => {
      const currentActor = await this.revalidateReviewActor(tx, review.id, user);
      if (review.requestType === 'initial') ensureInitialPublishable(activity);
      return currentActor;
    };
    const applied = await this.proposalV2.apply(tx, review.activityId, snapshot, {
      publish: review.requestType === 'initial',
      publishedByUserId: reviewer.id,
      publishedByUserRole: reviewer.role,
      at: now,
      // 审核 id 是这批联动效应的稳定批次键:同一次审批重放落在同一个 eventKey / cohortKey 上,
      // 不用墙钟(墙钟每次都是新批次,冻结与去重同时失效)。
      versionKey: `review:${review.id}`,
      auditMeta,
      ...((snapshot.schemaVersion === 8 || snapshot.schemaVersion === 9) &&
      snapshot.timePolicyPointers !== null
        ? {
            timePolicyPublishReview: {
              reviewId: review.id,
              expectedSelectionRevision: snapshot.timePolicyPointers.selectionRevision,
              proposalSelectionHash: snapshot.timePolicyPointers.proposalSelectionHash,
              actor: reviewer,
              revalidate,
            },
          }
        : {}),
      ...(snapshot.schemaVersion === 9 && snapshot.contributionPolicyPointers !== null
        ? {
            contributionPolicyPublishReview: {
              reviewId: review.id,
              expectedSelectionRevision: snapshot.contributionPolicyPointers.selectionRevision,
              proposalSelectionHash: snapshot.contributionPolicyPointers.proposalSelectionHash,
              actor: reviewer,
              revalidate,
            },
          }
        : {}),
    });
    if (review.requestType === 'initial') {
      await this.responsibilities.createOwnerForPublish(
        tx,
        review.activityId,
        activity.initiatorMemberId,
        reviewer.id,
        now,
        reviewer.role,
        auditMeta,
      );
    }
    // RuleSnapshot freezes the proposal's resolved template/activity/system values, not a later
    // template lookup. The Activity lock serializes the aggregate; this preserves the proposal's
    // templateVersionId even if template administration changes between submit and approval.
    await this.writeRuleSnapshot(tx, review.activityId, review.id, {
      expectedWorkflowRevision: applied.workflowRevision,
      resolvedConfig:
        snapshot.schemaVersion === 2 ? snapshot.resolvedConfig : applied.resolvedConfig,
      schemaVersion: snapshot.schemaVersion,
    });
    updatedReview ??= await tx.activityPublishReview.update({
      where: { id: review.id },
      data: {
        status: decision.nextStatus,
        reviewedByUserId: reviewer.id,
        reviewedAt: now,
        reviewNote: dto.reviewNote ?? null,
        ...(dto.operationKey === undefined || reviewRequestHash === null
          ? {}
          : { reviewOperationKey: dto.operationKey, reviewRequestHash }),
      },
      select: activityPublishReviewViewSelect,
    });
    const effect = await this.loadPublishedEffect(review.activityId, tx);
    let audienceRecipientMemberIds: string[] | null = null;
    let audienceCohort: FrozenRecipientCohort | null = null;
    if (audienceTagCodes !== null) {
      if (review.requestType !== 'initial') {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      if (!effect.isPublicRegistration) throw new BizException(BizCode.BAD_REQUEST);
      const cohort = await freezeAudienceTags(tx, {
        activityId: review.activityId,
        publication: effect,
        audienceTagCodes,
        audienceOrganizationIds,
        at: effect.publishedAt,
      });
      if (!isFrozenCohort(cohort)) throw new BizException(BizCode.BAD_REQUEST);
      audienceCohort = cohort;
      audienceRecipientMemberIds = [...cohort.memberIds];
      await this.audit.logAudienceTagsApproved({
        activityId: review.activityId,
        reviewId: review.id,
        requestVersion: review.requestVersion,
        actorUserId: reviewer.id,
        actorRoleSnap: reviewer.role,
        audienceTagCodes,
        audienceOrganizationIds,
        recipientCount: audienceRecipientMemberIds.length,
        auditMeta,
        tx,
      });
    } else {
      await this.audit.log({
        activityId: review.activityId,
        reviewId: review.id,
        operation: 'publish-review-approve',
        requestVersion: review.requestVersion,
        requestType: review.requestType,
        directPublish: false,
        actorUserId: reviewer.id,
        actorRoleSnap: reviewer.role,
        auditMeta,
        tx,
      });
    }
    const recipientMemberId = await this.resolveReviewOutcomeRecipient(tx, {
      activityId: review.activityId,
      requestType: review.requestType,
      initiatorMemberId: activity.initiatorMemberId,
      at: now,
    });
    await this.notificationProducer.enqueueReviewOutcome(tx, {
      reviewId: review.id,
      activityId: review.activityId,
      activityTitle: effect.activityTitle,
      reviewedAt: now,
      cohort: await this.freezeReviewOutcomeRecipient(tx, review.id, recipientMemberId, now),
      approved: true,
    });
    if (review.requestType === 'initial') {
      if (audienceCohort === null) {
        await this.notificationProducer.enqueuePublished(tx, {
          ...effect,
          audience: await this.freezeDefaultAudience(tx, effect),
        });
      } else {
        await this.notificationProducer.enqueuePublishedWithAudienceTags(tx, {
          ...effect,
          cohort: audienceCohort,
        });
      }
    } else {
      const activeRegistrations = await tx.activityRegistration.findMany({
        where: {
          activityId: review.activityId,
          deletedAt: null,
          statusCode: { in: [...ACTIVE_REGISTRATION_STATUS_CODES] },
        },
        select: { memberId: true },
      });
      await this.notificationProducer.enqueueScheduleChange(tx, {
        activityId: review.activityId,
        activityTitle: effect.activityTitle,
        versionKey: `review:${review.id}`,
        before: null,
        after: null,
        rescheduled: await rescheduledRecipients(tx, review.activityId, snapshot),
        requiresInsurance: effect.requiresInsurance,
        cohort: await freezeRegistrationRoster(tx, {
          cohortKey: `activity-change:${review.activityId}:review:${review.id}`,
          aggregateType: 'activity',
          aggregateIds: [review.activityId],
          basisRef: [`review:${review.id}`],
          memberIds: activeRegistrations.map((registration) => registration.memberId),
          at: now,
        }),
      });
    }
    return {
      dto: this.presenter.toDto(updatedReview),
      missingChangeOwner: review.requestType === 'change' && recipientMemberId === null,
    };
  }

  async returnReview(
    reviewId: string,
    dto: ReturnActivityPublishReviewDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityPublishReviewResponseDto> {
    if (!dto.reviewNote.trim()) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_NOTE_REQUIRED);
    }
    const reviewRequestHash =
      dto.operationKey === undefined ? null : this.reviewRequestHash('return', reviewId, dto);
    const authz = await this.authz.explain(user, 'activity-review.return.request', {
      type: 'activity_publish_review',
      id: reviewId,
    });
    if (!authz.allow) {
      throw new BizException(
        authz.reason === 'resource_not_found'
          ? BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND
          : BizCode.RBAC_FORBIDDEN,
      );
    }
    const seed = await this.prisma.activityPublishReview.findUnique({
      where: { id: reviewId },
      select: { activityId: true },
    });
    if (!seed) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND);
    let result: { dto: ActivityPublishReviewResponseDto; missingChangeOwner: boolean };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        await lockActivity(seed.activityId, tx);
        await this.lockReview(reviewId, tx);
        const actor = await this.revalidateReviewActor(
          tx,
          reviewId,
          user,
          'activity-review.return.request',
        );
        const review = await tx.activityPublishReview.findUniqueOrThrow({
          where: { id: reviewId },
        });
        if (this.proposalV2.isSnapshot(review.snapshot) && dto.operationKey === undefined) {
          throw new BizException(BizCode.BAD_REQUEST);
        }
        if (dto.operationKey !== undefined && reviewRequestHash !== null) {
          const replay = await this.findReviewReplay(
            tx,
            dto.operationKey,
            reviewRequestHash,
            user.id,
          );
          if (replay) return { dto: replay, missingChangeOwner: false };
        }
        if (review.submittedByUserId === actor.id) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN);
        }
        const decision = this.stateMachine.decide('return', review.status);
        if (!decision.allowed) throw new BizException(decision.biz);
        await assertIndependentReviewer(tx, review, actor);
        await this.revalidateReviewActor(tx, reviewId, user, 'activity-review.return.request');
        const reviewedAt = new Date();
        const updated = await tx.activityPublishReview.update({
          where: { id: review.id },
          data: {
            status: decision.nextStatus,
            reviewedByUserId: actor.id,
            reviewedAt,
            reviewNote: dto.reviewNote.trim(),
            ...(dto.operationKey === undefined || reviewRequestHash === null
              ? {}
              : { reviewOperationKey: dto.operationKey, reviewRequestHash }),
          },
          select: activityPublishReviewViewSelect,
        });
        await this.audit.log({
          activityId: review.activityId,
          reviewId: review.id,
          operation: 'publish-review-return',
          requestVersion: review.requestVersion,
          requestType: review.requestType,
          directPublish: false,
          actorUserId: actor.id,
          actorRoleSnap: actor.role,
          auditMeta,
          tx,
        });
        const activity = await tx.activity.findUniqueOrThrow({
          where: { id: review.activityId },
          select: { title: true, initiatorMemberId: true },
        });
        const recipientMemberId = await this.resolveReviewOutcomeRecipient(tx, {
          activityId: review.activityId,
          requestType: review.requestType,
          initiatorMemberId: activity.initiatorMemberId,
          at: reviewedAt,
        });
        await this.notificationProducer.enqueueReviewOutcome(tx, {
          reviewId: review.id,
          activityId: review.activityId,
          activityTitle: activity.title,
          reviewedAt,
          cohort: await this.freezeReviewOutcomeRecipient(
            tx,
            review.id,
            recipientMemberId,
            reviewedAt,
          ),
          approved: false,
          reviewNote: dto.reviewNote.trim(),
        });
        return {
          dto: this.presenter.toDto(updated),
          missingChangeOwner: review.requestType === 'change' && recipientMemberId === null,
        };
      });
    } catch (error) {
      if (dto.operationKey === undefined || reviewRequestHash === null) throw error;
      result = {
        dto: await this.rethrowReviewOperationKeyConflict(
          error,
          dto.operationKey,
          reviewRequestHash,
          user.id,
        ),
        missingChangeOwner: false,
      };
    }
    if (result.missingChangeOwner) {
      this.logger.warn(
        `activity review outcome recipient missing (activity=${seed.activityId}, review=${reviewId})`,
      );
    }
    return result.dto;
  }

  async withdraw(
    reviewId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityPublishReviewResponseDto> {
    const seed = await this.prisma.activityPublishReview.findUnique({
      where: { id: reviewId },
      select: { activityId: true },
    });
    if (!seed) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND);
    const row = await this.prisma.$transaction(async (tx) => {
      await lockActivity(seed.activityId, tx);
      await this.lockReview(reviewId, tx);
      const review = await tx.activityPublishReview.findUniqueOrThrow({ where: { id: reviewId } });
      if (review.submittedByUserId !== user.id) throw new BizException(BizCode.RBAC_FORBIDDEN);
      const decision = this.stateMachine.decide('withdraw', review.status);
      if (!decision.allowed) throw new BizException(decision.biz);
      const updated = await tx.activityPublishReview.update({
        where: { id: review.id },
        data: { status: decision.nextStatus },
        select: activityPublishReviewViewSelect,
      });
      await this.audit.log({
        activityId: review.activityId,
        reviewId: review.id,
        operation: 'publish-review-withdraw',
        requestVersion: review.requestVersion,
        requestType: review.requestType,
        directPublish: false,
        actorUserId: user.id,
        actorRoleSnap: user.role,
        auditMeta,
        tx,
      });
      return updated;
    });
    return this.presenter.toDto(row);
  }

  async cancelPendingForActivity(activityId: string, tx: PrismaTx): Promise<void> {
    const pending = await tx.activityPublishReview.findFirst({
      where: { activityId, status: 'pending' },
      select: { id: true, status: true },
    });
    if (!pending) return;
    await this.lockReview(pending.id, tx);
    const decision = this.stateMachine.decide('activity-cancel', pending.status);
    if (!decision.allowed) throw new BizException(decision.biz);
    await tx.activityPublishReview.update({
      where: { id: pending.id },
      data: { status: decision.nextStatus },
    });
  }

  async assertNoPendingChangeReview(activityId: string, tx: PrismaTx): Promise<void> {
    const count = await tx.activityPublishReview.count({
      where: { activityId, requestType: 'change', status: 'pending' },
    });
    if (count > 0) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
  }

  private reviewRequestHash(
    action: 'approve' | 'return',
    reviewId: string,
    dto: ApproveActivityPublishReviewDto | ReturnActivityPublishReviewDto,
  ): string {
    return hashCanonical({
      action: `publish-review-${action}`,
      reviewId,
      payload: dto,
    });
  }

  private async findReviewReplay(
    tx: PrismaTx,
    operationKey: string,
    requestHash: string,
    reviewerId: string,
  ): Promise<ActivityPublishReviewResponseDto | null> {
    const existing = await tx.activityPublishReview.findUnique({
      where: { reviewOperationKey: operationKey },
      select: activityPublishReviewIdempotencySelect,
    });
    if (!existing) return null;
    if (existing.reviewRequestHash !== requestHash || existing.reviewedByUserId !== reviewerId) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT);
    }
    return this.presenter.toDto(existing);
  }

  private async rethrowReviewOperationKeyConflict(
    error: unknown,
    operationKey: string,
    requestHash: string,
    reviewerId: string,
  ): Promise<ActivityPublishReviewResponseDto> {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      throw error;
    }
    const existing = await this.prisma.activityPublishReview.findUnique({
      where: { reviewOperationKey: operationKey },
      select: activityPublishReviewIdempotencySelect,
    });
    if (
      existing &&
      existing.reviewRequestHash === requestHash &&
      existing.reviewedByUserId === reviewerId
    ) {
      return this.presenter.toDto(existing);
    }
    throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT);
  }

  private async writeRuleSnapshot(
    tx: PrismaTx,
    activityId: string,
    reviewId: string,
    options: {
      expectedWorkflowRevision?: number;
      resolvedConfig?:
        | ActivityTemplateResolution
        | ActivityTemplateResolutionWithRegistrationForm
        | ActivityTemplateResolutionWithQualificationRules
        | ActivityTemplateResolutionWithSnapshotV6
        | ActivityTemplateResolutionWithSnapshotV7
        | ActivityTemplateResolutionWithSnapshotV8
        | ActivityTemplateResolutionWithSnapshotV9;
      schemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
    } = {},
  ): Promise<void> {
    const activity = await tx.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: { workflowRevision: true },
    });
    if (
      options.expectedWorkflowRevision !== undefined &&
      activity.workflowRevision !== options.expectedWorkflowRevision
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
    }
    const resolvedConfig =
      options.resolvedConfig ?? (await this.proposalV2.getTemplateResolution(tx, activityId));
    const v8Config =
      options.schemaVersion === 8 || options.schemaVersion === 9
        ? (resolvedConfig as ActivityTemplateResolutionWithSnapshotV8)
        : null;
    const v9Config =
      options.schemaVersion === 9
        ? (resolvedConfig as ActivityTemplateResolutionWithSnapshotV9)
        : null;
    await tx.activityRuleSnapshot.create({
      data: {
        activityId,
        workflowRevision: activity.workflowRevision,
        templateVersionId: resolvedConfig.templateVersionId,
        timePolicySelectionRevisionId: v8Config?.timePolicyPointers?.selectionRevisionId ?? null,
        contributionPolicySelectionRevisionId:
          v9Config?.contributionPolicyPointers?.selectionRevisionId ?? null,
        resolvedConfig: JSON.parse(JSON.stringify(resolvedConfig)) as Prisma.InputJsonValue,
        snapshotHash: hashCanonical({ schemaVersion: options.schemaVersion ?? 2, resolvedConfig }),
        createdByReviewId: reviewId,
      },
    });
  }

  private async loadPublishedEffect(
    activityId: string,
    tx?: PrismaTx,
  ): Promise<PublishedActivityEffect> {
    const client = tx ?? this.prisma;
    const activity = await client.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: {
        id: true,
        title: true,
        startAt: true,
        publishedAt: true,
        requiresInsurance: true,
        isPublicRegistration: true,
        visibilityCode: true,
        organizationId: true,
        initiatorMemberId: true,
      },
    });
    if (activity.publishedAt === null) {
      throw new Error(`published activity has no publishedAt: ${activityId}`);
    }
    return {
      activityId: activity.id,
      activityTitle: activity.title,
      startAt: activity.startAt,
      visibilityCode: activity.visibilityCode,
      organizationId: activity.organizationId,
      publishedAt: activity.publishedAt,
      requiresInsurance: activity.requiresInsurance,
      isPublicRegistration: activity.isPublicRegistration,
      initiatorMemberId: activity.initiatorMemberId,
    };
  }

  private async resolveReviewOutcomeRecipient(
    tx: PrismaTx,
    input: {
      activityId: string;
      requestType: string;
      initiatorMemberId: string | null;
      at: Date;
    },
  ): Promise<string | null> {
    if (input.requestType === 'initial') return input.initiatorMemberId;
    const owner = await tx.activityResponsibilityAssignment.findFirst({
      where: {
        activityId: input.activityId,
        responsibilityType: 'owner',
        status: 'active',
        startedAt: { lte: input.at },
        endedAt: null,
        member: { status: MemberStatus.ACTIVE, deletedAt: null },
      },
      select: { memberId: true },
    });
    return owner?.memberId ?? null;
  }
}
