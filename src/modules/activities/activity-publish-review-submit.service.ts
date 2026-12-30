import { assertRegistrationPublishable } from './activity-registration-write';
import { mayReadInitialSubmission } from './activity-publish-review-visibility';
import { lockSubmissionMember } from './activity-publish-review-identity';
import { assertDraftVisible } from './activity-draft-privacy';
import { assertEmergencyFormalPublicationAllowed } from './activity-emergency-publication-policy';
import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import {
  ActivityPublishReviewResponseDto,
  ChangeReviewDto,
  SubmitAppInitialActivityPublishReviewDto,
} from './activity-publish-review.dto';
import { ActivityPublishReviewAuditRecorder } from './activity-publish-review-audit-recorder';
import {
  ActivityPublishReviewPresenter,
  type ActivityPublishReviewViewRow,
  activityPublishReviewViewSelect,
} from './activity-publish-review-presenter';
import { ActivityPublishReviewStateMachine } from './activity-publish-review-state-machine';
import { ActivityResponsibilityPolicy } from './activity-responsibility-policy';
import type { UpdateActivityDto } from './activities.dto';
import type { AppActivityChangePositionDto } from './dto/app/app-managed-activity.dto';
import { ActivityProposalValidator } from './activity-proposal-validator';
import { ActivityAllocationModeService } from './activity-allocation-mode.service';
import { ActivityTimePolicySelectionAccess } from './activity-time-policy-selection-access';
import {
  ActivityPublishProposalV2Service,
  type ActivityTemplateResolution,
} from './activity-publish-proposal-v2.service';
import { assertActiveOrganizationIds } from '../organizations/organization-audience-scope';
import {
  buildProposalSnapshot,
  ensureInitialPublishable,
  lockActivity,
  resolveActiveAudienceTagIds,
  type PrismaTx,
} from './activity-publish-review-access';
import {
  activityPublishReviewIdempotencySelect,
  hashCanonical,
} from './activity-publish-review-idempotency';

/** An adapter's opt-in concurrency guard; authorization remains a separate pre-replay check. */
export interface InitialProposalConfirmation {
  expectedDraftHash: string;
  assertCurrent: (
    tx: PrismaTx,
  ) => Promise<
    | void
    | ((proposal: Awaited<ReturnType<ActivityPublishProposalV2Service['buildInitial']>>) => void)
  >;
}

/**
 * 发布审核 —— **提交/直发命令族**。
 *
 * 边界:活动发起人侧的 initial submit / change submit / V2 proposal / 模板解析 /
 * 兼容直发(含受众标签)。审核侧(approve / return / withdraw / cancel)留在
 * ActivityPublishReviewService,两者共用 activity-publish-review-access 的事务原语
 * 与 activity-publish-review-idempotency 的哈希/重放投影。
 *
 * ⚠️ 本类**自持**提交路径的 `prisma.$transaction`(与拆分前逐字一致),
 * 这不是把事务所有权下放给 Query/Policy —— 它就是提交命令的 application service。
 * 锁序仍为 Activity → review,不得反转。
 */
@Injectable()
export class ActivityPublishReviewSubmitService {
  private readonly logger = new Logger(ActivityPublishReviewSubmitService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stateMachine: ActivityPublishReviewStateMachine,
    private readonly presenter: ActivityPublishReviewPresenter,
    private readonly audit: ActivityPublishReviewAuditRecorder,
    private readonly responsibilityPolicy: ActivityResponsibilityPolicy,
    private readonly proposalValidator: ActivityProposalValidator,
    private readonly proposalV2: ActivityPublishProposalV2Service,
    private readonly allocationModes: ActivityAllocationModeService,
    private readonly identities: AppIdentityResolver,
    private readonly timePolicySelections: ActivityTimePolicySelectionAccess,
  ) {}

  async submitInitial(
    activityId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityPublishReviewResponseDto> {
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await lockActivity(activityId, tx);
        const activity = await tx.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: {
            statusCode: true,
            workflowRevision: true,
            visibilityCode: true,
            registrationModeCode: true,
            isPublicRegistration: true,
            allocationModeCode: true,
            initiatorMemberId: true,
            startAt: true,
            endAt: true,
            registrationDeadline: true,
          },
        });
        if (!user.memberId || activity.initiatorMemberId !== user.memberId) {
          throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
        }
        assertEmergencyFormalPublicationAllowed(
          await tx.activityEmergencyInitiation.findUnique({
            where: { activityId },
            select: { id: true },
          }),
        );
        await this.allocationModes.assertLockedActivityConsistent(tx, {
          id: activityId,
          allocationModeCode: activity.allocationModeCode,
        });
        ensureInitialPublishable(activity);
        assertRegistrationPublishable(activity);
        const decision = this.stateMachine.decide('submit');
        if (!decision.allowed) throw new BizException(decision.biz);
        const submissionMemberId = await lockSubmissionMember(tx, user);
        const requestVersion = await this.nextRequestVersion(activityId, tx);
        const snapshot = await buildProposalSnapshot(activityId, tx);
        const submittedAt = new Date();
        ensureInitialPublishable(activity, submittedAt);
        const review = await tx.activityPublishReview.create({
          data: {
            activityId,
            requestType: 'initial',
            requestVersion,
            submittedAt,
            createdAt: submittedAt,
            baseRevision: activity.workflowRevision,
            status: decision.nextStatus,
            snapshot,
            submittedByUserId: user.id,
          },
          select: activityPublishReviewViewSelect,
        });
        await this.audit.log({
          activityId,
          reviewId: review.id,
          operation: 'publish-review-submit',
          submissionMemberId,
          requestVersion: review.requestVersion,
          requestType: review.requestType,
          directPublish: false,
          actorUserId: user.id,
          actorRoleSnap: user.role,
          auditMeta,
          tx,
        });
        return review;
      });
      return this.presenter.toDto(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
      }
      throw error;
    }
  }

  async submitChange(
    activityId: string,
    activityPatch: UpdateActivityDto,
    positions: AppActivityChangePositionDto[] | undefined,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityPublishReviewResponseDto> {
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await lockActivity(activityId, tx);
        const activity = await tx.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: {
            statusCode: true,
            workflowRevision: true,
            allocationModeCode: true,
            timePolicySelectionRevision: true,
            currentTimePolicySelectionRevisionId: true,
            contributionPolicySelectionRevision: true,
            currentContributionPolicySelectionRevisionId: true,
          },
        });
        if (activity.statusCode !== 'published') {
          throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
        }
        // This compatibility endpoint produces a pre-V8/V9 snapshot and therefore cannot
        // preserve Activity-owned time/contribution selections in the later RuleSnapshot.
        if (
          activity.timePolicySelectionRevision !== 0 ||
          activity.currentTimePolicySelectionRevisionId !== null ||
          activity.contributionPolicySelectionRevision !== 0 ||
          activity.currentContributionPolicySelectionRevisionId !== null
        ) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        await this.allocationModes.assertLockedActivityConsistent(tx, {
          id: activityId,
          allocationModeCode: activity.allocationModeCode,
        });
        await this.responsibilityPolicy.assertOwner(tx, activityId, user);
        const pendingCount = await tx.activityPublishReview.count({
          where: { activityId, status: 'pending' },
        });
        if (pendingCount > 0) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
        }
        const decision = this.stateMachine.decide('submit');
        if (!decision.allowed) throw new BizException(decision.biz);
        const snapshot = await this.proposalValidator.buildChangeSnapshot(
          tx,
          activityId,
          activityPatch,
          positions,
        );
        await this.allocationModes.assertLockedActivityConsistent(tx, {
          id: activityId,
          allocationModeCode: snapshot.activity.allocationModeCode ?? activity.allocationModeCode,
        });
        const submissionMemberId = await lockSubmissionMember(tx, user);
        const review = await tx.activityPublishReview.create({
          data: {
            activityId,
            requestType: 'change',
            requestVersion: await this.nextRequestVersion(activityId, tx),
            baseRevision: activity.workflowRevision,
            status: decision.nextStatus,
            snapshot: JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonValue,
            submittedByUserId: user.id,
          },
          select: activityPublishReviewViewSelect,
        });
        await this.audit.log({
          activityId,
          reviewId: review.id,
          operation: 'publish-review-submit',
          submissionMemberId,
          requestVersion: review.requestVersion,
          requestType: review.requestType,
          directPublish: false,
          actorUserId: user.id,
          actorRoleSnap: user.role,
          auditMeta,
          tx,
        });
        return review;
      });
      return this.presenter.toDto(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
      }
      throw error;
    }
  }

  /** V2 App endpoint: the initial proposal is a server-side snapshot under the Activity row lock. */
  async submitInitialProposal(
    activityId: string,
    dto: SubmitAppInitialActivityPublishReviewDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    revalidateAdapter?: (tx: PrismaTx) => Promise<void>,
    confirmation?: InitialProposalConfirmation,
  ): Promise<ActivityPublishReviewResponseDto> {
    return this.submitInitialProposalInternal(
      activityId,
      dto,
      user,
      auditMeta,
      null,
      [],
      revalidateAdapter,
      confirmation,
    );
  }

  /** V2 App endpoint: a single collection command covers session/position create, update and cancel. */
  async submitChangeProposal(
    activityId: string,
    dto: ChangeReviewDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityPublishReviewResponseDto> {
    // Keep the stored request hash replayable for clients that omitted the revision.
    const { expectedWorkflowRevision, ...legacyPayload } = dto;
    const requestHash = this.submitRequestHash(
      'change',
      activityId,
      expectedWorkflowRevision === undefined ? legacyPayload : dto,
    );
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await lockActivity(activityId, tx);
        const activity = await tx.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: {
            statusCode: true,
            workflowRevision: true,
            organizationId: true,
            allocationModeCode: true,
          },
        });
        // Ownership precedes lifecycle disclosure on the App surface: callers outside the
        // responsibility graph must not distinguish a draft from a published activity.
        await this.assertOwnerHidden(tx, activityId, user);
        await this.allocationModes.assertLockedActivityConsistent(tx, {
          id: activityId,
          allocationModeCode: activity.allocationModeCode,
        });
        if (activity.statusCode !== 'published') {
          throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
        }
        if (dto.timePolicySelectionChanges !== undefined) {
          await this.timePolicySelections.authorize(
            tx,
            user,
            'app',
            activityId,
            'activity.time-policy.select',
          );
        }
        const replay = await this.findSubmitReplay(tx, dto.operationKey, requestHash, user.id);
        if (replay) return replay;
        if (
          expectedWorkflowRevision !== undefined &&
          expectedWorkflowRevision !== activity.workflowRevision
        ) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        const pending = await tx.activityPublishReview.count({
          where: { activityId, status: 'pending' },
        });
        if (pending > 0) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
        const decision = this.stateMachine.decide('submit');
        if (!decision.allowed) throw new BizException(decision.biz);
        let actor = user;
        const snapshot = await this.proposalV2.buildChange(tx, activityId, dto, async () => {
          actor = await this.revalidateChangeProposalSubmission(
            tx,
            activityId,
            user,
            dto.timePolicySelectionChanges !== undefined,
          );
        });
        await this.allocationModes.assertLockedActivityConsistent(tx, {
          id: activityId,
          allocationModeCode: snapshot.activity.allocationModeCode,
        });
        this.proposalValidator.assertOrganizationUnchanged(
          activity.organizationId,
          snapshot.activity.organizationId,
        );
        const submissionMemberId = await lockSubmissionMember(tx, user);
        const review = await tx.activityPublishReview.create({
          data: {
            activityId,
            requestType: 'change',
            requestVersion: await this.nextRequestVersion(activityId, tx),
            baseRevision: activity.workflowRevision,
            status: decision.nextStatus,
            snapshot: JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonValue,
            submittedByUserId: user.id,
            operationKey: dto.operationKey,
            requestHash,
          },
          select: activityPublishReviewViewSelect,
        });
        await this.audit.log({
          activityId,
          reviewId: review.id,
          operation: 'publish-review-submit',
          submissionMemberId,
          requestVersion: review.requestVersion,
          requestType: review.requestType,
          directPublish: false,
          actorUserId: actor.id,
          actorRoleSnap: actor.role,
          auditMeta,
          tx,
        });
        return review;
      });
      return this.presenter.toDto(row);
    } catch (error) {
      return this.rethrowSubmitOperationKeyConflict(error, dto.operationKey, requestHash, user.id);
    }
  }

  async templateResolution(
    activityId: string,
    user: CurrentUserPayload,
  ): Promise<ActivityTemplateResolution> {
    return this.prisma.$transaction(async (tx) => {
      await lockActivity(activityId, tx);
      const activity = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          initiatorMemberId: true,
          statusCode: true,
          archivedFromStatusCode: true,
          publishedAt: true,
        },
      });
      assertDraftVisible(activity, user.memberId);
      if (!user.memberId || activity.initiatorMemberId !== user.memberId) {
        const owner = await tx.activityResponsibilityAssignment.findFirst({
          where: {
            activityId,
            memberId: user.memberId ?? '__missing__',
            responsibilityType: 'owner',
            status: 'active',
          },
          select: { id: true },
        });
        if (!owner) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      }
      return this.proposalV2.getTemplateResolution(tx, activityId);
    });
  }

  async compatibilityPublish(
    activityId: string,
    _dto: { requiresInsuranceConfirmed?: boolean },
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityPublishReviewResponseDto> {
    const activity = await this.prisma.activity.findFirst({
      where: { id: activityId, deletedAt: null },
      select: { initiatorMemberId: true, statusCode: true },
    });
    if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    if (!user.memberId || activity.initiatorMemberId !== user.memberId) {
      throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    }
    const pending = await this.prisma.activityPublishReview.findFirst({
      where: { activityId, requestType: 'initial', status: 'pending' },
      select: { id: true },
    });
    if (pending) {
      // Compatibility routes may only guide the caller into the review workflow. They never approve.
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    }
    if (activity.statusCode !== 'draft') throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    // Old direct-publish routes lack a client key, therefore this bridge makes a fresh submit attempt.
    // The locked submit path still rejects concurrent attempts once one pending review exists.
    return this.submitInitialProposal(
      activityId,
      { operationKey: `compat-publish:${randomUUID()}`, confirmation: true },
      user,
      auditMeta,
    );
  }

  async compatibilityPublishWithAudienceTags(
    activityId: string,
    dto: {
      requiresInsuranceConfirmed?: boolean;
      audienceTagCodes: string[];
      audienceOrganizationIds: string[];
    },
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityPublishReviewResponseDto> {
    const activity = await this.prisma.activity.findFirst({
      where: { id: activityId, deletedAt: null },
      select: { initiatorMemberId: true, statusCode: true },
    });
    if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    if (!user.memberId || activity.initiatorMemberId !== user.memberId) {
      throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    }
    const pending = await this.prisma.activityPublishReview.findFirst({
      where: { activityId, requestType: 'initial', status: 'pending' },
      select: { id: true },
    });
    if (pending) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    }
    if (activity.statusCode !== 'draft') throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    return this.submitInitialProposalInternal(
      activityId,
      { operationKey: `compat-publish-audience:${randomUUID()}`, confirmation: true },
      user,
      auditMeta,
      dto.audienceTagCodes,
      dto.audienceOrganizationIds,
    );
  }

  private async submitInitialProposalInternal(
    activityId: string,
    dto: SubmitAppInitialActivityPublishReviewDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    audienceTagCodes: string[] | null,
    audienceOrganizationIds: string[] = [],
    revalidateAdapter?: (tx: PrismaTx) => Promise<void>,
    confirmation?: InitialProposalConfirmation,
  ): Promise<ActivityPublishReviewResponseDto> {
    // 幂等哈希:不按组织定向时 payload 逐字节沿用本刀之前的形状 —— 否则同一 operationKey 的
    // 存量 pending 提交会算出新哈希,replay 对不上,当场变成「幂等键冲突」而不是幂等命中。
    const { expectedRegistrationFormVersion, expectedInitialDraftHash, ...legacyPayload } = dto;
    const draftPayload =
      expectedInitialDraftHash === undefined
        ? legacyPayload
        : { ...legacyPayload, expectedInitialDraftHash };
    const payload =
      expectedRegistrationFormVersion === undefined
        ? draftPayload
        : { ...draftPayload, expectedRegistrationFormVersion };
    const requestHash =
      audienceTagCodes === null
        ? this.submitRequestHash(
            'initial',
            activityId,
            confirmation
              ? { ...payload, expectedDraftHash: confirmation.expectedDraftHash }
              : payload,
          )
        : audienceOrganizationIds.length === 0
          ? hashCanonical({ requestType: 'initial', activityId, dto, audienceTagCodes })
          : hashCanonical({
              requestType: 'initial',
              activityId,
              dto,
              audienceTagCodes,
              audienceOrganizationIds,
            });
    // A unique-key collision rolls back the first transaction. Reacquire the same locks and
    // check the live initiator and submission evidence before returning any stored snapshot.
    const readLockedSubmission = async (tx: PrismaTx) => {
      await lockActivity(activityId, tx);
      await revalidateAdapter?.(tx);
      const activity = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          statusCode: true,
          workflowRevision: true,
          allocationModeCode: true,
          initiatorMemberId: true,
          startAt: true,
          endAt: true,
          registrationDeadline: true,
          isPublicRegistration: true,
        },
      });
      if (!user.memberId || activity.initiatorMemberId !== user.memberId) {
        throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      }
      assertEmergencyFormalPublicationAllowed(
        await tx.activityEmergencyInitiation.findUnique({
          where: { activityId },
          select: { id: true },
        }),
      );
      await this.allocationModes.assertLockedActivityConsistent(tx, {
        id: activityId,
        allocationModeCode: activity.allocationModeCode,
      });
      const replay = await this.findSubmitReplay(tx, dto.operationKey, requestHash, user.id);
      if (replay) {
        await lockSubmissionMember(tx, user);
        if (!(await this.identities.resolve(user, tx)).canUseApp) {
          throw new BizException(BizCode.FORBIDDEN);
        }
        if (
          replay.activityId !== activityId ||
          !(await mayReadInitialSubmission(tx, replay, user, activity.initiatorMemberId))
        ) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT);
        }
      }
      return { activity, replay };
    };
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const { activity, replay } = await readLockedSubmission(tx);
        if (replay) return replay;
        // The successful submission itself changes simple-draft's review component.
        // Only new submissions compare the confirmed version, while still holding Activity.
        const assertConfirmedProposal = await confirmation?.assertCurrent(tx);
        ensureInitialPublishable(activity);
        if (audienceTagCodes !== null) {
          if (!activity.isPublicRegistration) throw new BizException(BizCode.BAD_REQUEST);
          await resolveActiveAudienceTagIds(tx, audienceTagCodes);
          await assertActiveOrganizationIds(tx, audienceOrganizationIds);
        }
        const pending = await tx.activityPublishReview.count({
          where: { activityId, status: 'pending' },
        });
        if (pending > 0) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
        const decision = this.stateMachine.decide('submit');
        if (!decision.allowed) throw new BizException(decision.biz);
        let actor = user;
        const snapshot = await this.proposalV2.buildInitial(
          tx,
          activityId,
          async () => {
            await revalidateAdapter?.(tx);
            actor = await this.revalidateInitialProposalSubmission(
              tx,
              activityId,
              user,
              audienceTagCodes,
              audienceOrganizationIds,
            );
          },
          expectedRegistrationFormVersion,
        );
        // Inspect the exact snapshot after the builder's reference locks, before any review write.
        if (assertConfirmedProposal) assertConfirmedProposal(snapshot);
        const submissionMemberId = await lockSubmissionMember(tx, user);
        if (expectedInitialDraftHash !== undefined) {
          if (!(await this.identities.resolve(user, tx)).canUseApp)
            throw new BizException(BizCode.FORBIDDEN);
          const actual = await this.proposalV2.initialDraftHash(tx, activityId, user, snapshot);
          if (actual !== expectedInitialDraftHash) {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
          }
        }
        const requestVersion = await this.nextRequestVersion(activityId, tx);
        const submittedAt = new Date();
        ensureInitialPublishable(activity, submittedAt);
        const review = await tx.activityPublishReview.create({
          data: {
            activityId,
            requestType: 'initial',
            requestVersion,
            submittedAt,
            createdAt: submittedAt,
            baseRevision: activity.workflowRevision,
            status: decision.nextStatus,
            snapshot: JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonValue,
            submittedByUserId: user.id,
            operationKey: dto.operationKey,
            requestHash,
            ...(audienceTagCodes === null
              ? {}
              : {
                  audienceTagCodes: JSON.parse(
                    JSON.stringify(audienceTagCodes),
                  ) as Prisma.InputJsonValue,
                }),
            // 组织定向:不按组织收窄时**整列不写**,存量与新行一律留 NULL,读回即 legacy 语义。
            ...(audienceTagCodes === null || audienceOrganizationIds.length === 0
              ? {}
              : {
                  audienceOrganizationIds: JSON.parse(
                    JSON.stringify(audienceOrganizationIds),
                  ) as Prisma.InputJsonValue,
                }),
          },
          select: activityPublishReviewViewSelect,
        });
        await this.audit.log({
          activityId,
          reviewId: review.id,
          operation: 'publish-review-submit',
          submissionMemberId,
          requestVersion: review.requestVersion,
          requestType: review.requestType,
          directPublish: false,
          actorUserId: actor.id,
          actorRoleSnap: actor.role,
          auditMeta,
          tx,
        });
        return review;
      });
      return this.presenter.toDto(row);
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
        throw error;
      }
      const { replay } = await this.prisma.$transaction(readLockedSubmission);
      if (!replay) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT);
      return this.presenter.toDto(replay);
    }
  }

  /** App-owned proposal routes follow the draft surface's NOT_FOUND masking contract. */
  private async assertOwnerHidden(
    tx: PrismaTx,
    activityId: string,
    user: CurrentUserPayload,
  ): Promise<void> {
    if (!user.memberId) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const owner = await tx.activityResponsibilityAssignment.findFirst({
      where: {
        activityId,
        memberId: user.memberId,
        responsibilityType: 'owner',
        status: 'active',
      },
      select: { id: true },
    });
    if (!owner) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
  }

  /** Metric catalogue waits are allowed to outlive a token/ownership change; recheck in-tx. */
  private async revalidateChangeProposalSubmission(
    tx: PrismaTx,
    activityId: string,
    user: CurrentUserPayload,
    requiresTimePolicySelection = false,
  ): Promise<CurrentUserPayload> {
    const actor = await loadActiveUserIdentityInTx(tx, user.id);
    if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
    if (!(await this.identities.resolve(actor, tx)).canUseApp) {
      throw new BizException(BizCode.FORBIDDEN);
    }
    await this.assertOwnerHidden(tx, activityId, actor);
    const activity = await tx.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: { statusCode: true, allocationModeCode: true },
    });
    if (activity.statusCode !== 'published') {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }
    await this.allocationModes.assertLockedActivityConsistent(tx, {
      id: activityId,
      allocationModeCode: activity.allocationModeCode,
    });
    const pending = await tx.activityPublishReview.count({
      where: { activityId, status: 'pending' },
    });
    if (pending > 0) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    if (requiresTimePolicySelection) {
      await this.timePolicySelections.authorize(
        tx,
        actor,
        'app',
        activityId,
        'activity.time-policy.select',
      );
    }
    return actor;
  }

  private async revalidateInitialProposalSubmission(
    tx: PrismaTx,
    activityId: string,
    user: CurrentUserPayload,
    audienceTagCodes: string[] | null,
    audienceOrganizationIds: string[],
  ): Promise<CurrentUserPayload> {
    const actor = await loadActiveUserIdentityInTx(tx, user.id);
    if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
    if (!(await this.identities.resolve(actor, tx)).canUseApp) {
      throw new BizException(BizCode.FORBIDDEN);
    }
    const activity = await tx.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: {
        statusCode: true,
        allocationModeCode: true,
        initiatorMemberId: true,
        startAt: true,
        endAt: true,
        registrationDeadline: true,
        isPublicRegistration: true,
      },
    });
    if (!actor.memberId || activity.initiatorMemberId !== actor.memberId) {
      throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    }
    assertEmergencyFormalPublicationAllowed(
      await tx.activityEmergencyInitiation.findUnique({
        where: { activityId },
        select: { id: true },
      }),
    );
    await this.allocationModes.assertLockedActivityConsistent(tx, {
      id: activityId,
      allocationModeCode: activity.allocationModeCode,
    });
    ensureInitialPublishable(activity);
    if (audienceTagCodes !== null) {
      if (!activity.isPublicRegistration) throw new BizException(BizCode.BAD_REQUEST);
      await resolveActiveAudienceTagIds(tx, audienceTagCodes);
      await assertActiveOrganizationIds(tx, audienceOrganizationIds);
    }
    const pending = await tx.activityPublishReview.count({
      where: { activityId, status: 'pending' },
    });
    if (pending > 0) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    return actor;
  }

  private async findSubmitReplay(
    tx: PrismaTx,
    operationKey: string,
    requestHash: string,
    submitterId: string,
  ): Promise<ActivityPublishReviewViewRow | null> {
    const existing = await tx.activityPublishReview.findUnique({
      where: { operationKey },
      select: activityPublishReviewIdempotencySelect,
    });
    if (!existing) return null;
    if (existing.requestHash !== requestHash || existing.submittedByUserId !== submitterId) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT);
    }
    return existing;
  }

  private async nextRequestVersion(activityId: string, tx: PrismaTx): Promise<number> {
    const latest = await tx.activityPublishReview.aggregate({
      where: { activityId },
      _max: { requestVersion: true },
    });
    return (latest._max.requestVersion ?? 0) + 1;
  }

  private async rethrowSubmitOperationKeyConflict(
    error: unknown,
    operationKey: string,
    requestHash: string,
    submitterId: string,
  ): Promise<ActivityPublishReviewResponseDto> {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      throw error;
    }
    const existing = await this.prisma.activityPublishReview.findUnique({
      where: { operationKey },
      select: activityPublishReviewIdempotencySelect,
    });
    if (
      existing &&
      existing.requestHash === requestHash &&
      existing.submittedByUserId === submitterId
    ) {
      return this.presenter.toDto(existing);
    }
    throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT);
  }

  private submitRequestHash(
    action: 'initial' | 'change',
    activityId: string,
    dto:
      | (SubmitAppInitialActivityPublishReviewDto & { expectedDraftHash?: string })
      | ChangeReviewDto,
  ): string {
    return hashCanonical({
      action: `publish-review-submit:${action}`,
      activityId,
      payload: dto,
    });
  }
}
