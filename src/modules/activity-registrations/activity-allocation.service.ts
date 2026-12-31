import {
  reviewPlans,
  sessionApplication,
  lockedReviewBudget,
} from './activity-registration-session-review';
import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MemberStatus, Prisma, UserStatus } from '@prisma/client';

import type { JwtConfig } from '../../config/jwt.config';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { hasActivityStarted } from '../activities/activity-phase';
import {
  assertProjectedReservationsExact,
  firstComeWaitlistRank,
  lockApplicationProjections,
  lockBatchWaitlistHead,
  lockFirstComeWaitlistHead,
  readReservationAnchors,
} from './activity-allocation-locks';
import {
  asObject,
  assertPendingSource,
  assertPreparingCandidates,
  assertVoidLiveFacts,
  initialPreferencePositions,
  decimalString,
  readReceiptBatchStatusCode,
  targetProjection,
} from './activity-allocation-policy';
import { RESPONSE_SCHEMA_VERSION } from './activity-allocation.types';
import type {
  AllocationCommandCode,
  FreedAllocationSlot,
  PrismaTx,
  AllocationResultCode,
  CandidateSource,
  LockedBatch,
  PersistedCandidate,
  ReceiptBatchStatusCode,
} from './activity-allocation.types';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { lockAndReadLiveMemberLifecycle } from '../members/member-lifecycle-lock';
import { AuthzService } from '../authz/authz.service';
import { RbacService } from '../permissions/rbac.service';
import { ActivityRegistrationAuditRecorder } from './activity-registration-audit-recorder';
import { ActivityRegistrationLifecycleService } from './activity-registration-lifecycle.service';
import {
  activityNoticeChannels,
  type ActivityNoticeChannels,
} from '../notifications/activity-notice-channels';
import { ActivityRegistrationNotificationProducer } from './activity-registration-notification-producer';
import {
  ActivityQualificationEvaluatorService,
  type ActivityQualificationEvaluation,
} from './activity-qualification-evaluator.service';
import {
  CapacityReservationService,
  type CapacityReservationReserveResult,
} from './capacity-reservation.service';
import {
  compareUtf8,
  createAllocationResponseHash,
  createCandidateSnapshotHash,
  createLotteryCommitment,
  createQualificationSnapshotHash,
  deriveLotterySeed,
  hashAllocationCommand,
  sha256Canonical,
  type AllocationModeCode,
  type AllocationQualificationRuleSetOutcome,
} from './activity-allocation-request-hash';
import type {
  AppActivityAllocationBatchDto,
  AppActivityAllocationCommandReceiptDto,
  CommitAppManagedActivityAllocationBatchDto,
  PrepareAppManagedActivityAllocationBatchDto,
  VoidAppManagedActivityAllocationBatchDto,
} from './dto/app/app-activity-allocation-batch.dto';
type QualificationModeCode = AllocationModeCode | 'first_come';

const ALLOCATION_ALGORITHM_VERSION = 'allocation-v1';

type LockedActivity = {
  genderRequirementCode: string | null;
  id: string;
  title: string;
  statusCode: string;
  registrationDeadline: Date | null;
  allocationModeCode: string;
  startAt: Date;
  endAt: Date;
};

type FrozenQualification = {
  aggregateResultCode: 'pass' | 'warn' | 'fail';
  penalty: number | null;
  qualificationScore: string | null;
  qualificationSnapshotHash: string;
  explanation: Prisma.InputJsonObject;
};

type FrozenCandidateQualification = FrozenQualification & {
  qualifiedPositions: ReadonlyArray<string | null>;
};

type FrozenCandidate = CandidateSource &
  FrozenCandidateQualification & {
    participationIdentityId: string;
    tieBreakKey: string;
  };

type CheckedCandidate = PersistedCandidate &
  CandidateSource & {
    frozen: FrozenCandidateQualification;
  };

type AllocationPromotionResult = {
  handled: boolean;
  activityTitle: string;
  promoted: Array<{ registrationId: string; memberId: string }>;
};

function isAllocationMode(value: string): value is AllocationModeCode {
  return value === 'qualification_rank' || value === 'lottery';
}

function candidateQualificationResult(value: Prisma.JsonValue): 'pass' | 'warn' | 'fail' {
  const explanation = asObject(value);
  const result = explanation?.aggregateResultCode;
  if (result === 'pass' || result === 'warn' || result === 'fail') return result;
  throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
}

function hasPositionPreference(value: Prisma.JsonValue | null, positionId: string): boolean {
  const snapshot = value === null ? null : asObject(value);
  const positions = snapshot?.positionIds;
  return Array.isArray(positions) && positions.some((position) => position === positionId);
}

/**
 * The coordinator owns allocation state only. Reservation/bucket occupancy remains entirely in
 * CapacityReservationService; all command writes run under the Activity aggregate transaction.
 */
@Injectable()
export class ActivityAllocationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly rbac: RbacService,
    private readonly qualificationEvaluator: ActivityQualificationEvaluatorService,
    private readonly capacityReservations: CapacityReservationService,
    private readonly lifecycle: ActivityRegistrationLifecycleService,
    private readonly registrationAudit: ActivityRegistrationAuditRecorder,
    private readonly notifications: ActivityRegistrationNotificationProducer,
    private readonly config: ConfigService,
  ) {}

  async prepare(
    activityId: string,
    dto: PrepareAppManagedActivityAllocationBatchDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<AppActivityAllocationCommandReceiptDto> {
    await this.assertAction(currentUser, 'activity-registration.approve.record', activityId);
    const positionId = dto.positionId ?? null;
    const requestHash = hashAllocationCommand({
      commandCode: 'prepare',
      activityId,
      allocationBatchId: null,
      operationKey: dto.operationKey,
      sessionId: dto.sessionId,
      positionId,
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const activity = await this.lockActivity(tx, activityId);
        await this.assertAppAdmissionStillLive(tx, currentUser.id, currentUser.memberId);
        await this.assertManagedResponsibility(tx, activityId, currentUser);
        const replay = await this.findReplay(
          tx,
          activityId,
          'prepare',
          dto.operationKey,
          requestHash,
        );
        if (replay) return replay;

        if (!isAllocationMode(activity.allocationModeCode)) {
          throw new BizException(BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT);
        }
        if (
          activity.registrationDeadline === null ||
          new Date().getTime() <= activity.registrationDeadline.getTime()
        ) {
          throw new BizException(BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED);
        }
        await this.assertAllHistoricalBatchModes(tx, activityId, activity.allocationModeCode);
        await this.assertTargetShape(tx, activityId, dto.sessionId, positionId);
        await this.assertNoUnvoidedTargetBatch(tx, activityId, dto.sessionId, positionId);

        // Activity -> target session/position -> batch -> candidate identity/header/revision is fixed.
        const sources = await this.lockCandidateSources(tx, activityId, dto.sessionId);
        const selected = sources.filter(
          (source) =>
            source.identityStatusCode === 'pending' &&
            (positionId === null || hasPositionPreference(source.preferenceSnapshot, positionId)),
        );
        const frozen: FrozenCandidate[] = [];
        for (const source of selected) {
          assertPendingSource(source);
          const qualification = await this.freezeCandidateQualification({
            tx,
            activity,
            memberId: source.memberId,
            sessionId: dto.sessionId,
            positionId,
            preferenceSnapshot: source.preferenceSnapshot,
            modeCode: activity.allocationModeCode,
          });
          frozen.push({
            ...source,
            ...qualification,
            participationIdentityId: source.id,
            tieBreakKey: source.id,
          });
        }

        const batchId = randomUUID();
        const candidateSnapshotHash = createCandidateSnapshotHash({
          activityId,
          sessionId: dto.sessionId,
          positionId,
          modeCode: activity.allocationModeCode,
          algorithmVersionCode: ALLOCATION_ALGORITHM_VERSION,
          candidates: frozen.map((candidate) => ({
            participationIdentityId: candidate.participationIdentityId,
            registrationId: candidate.registrationId,
            registrationRevisionId: candidate.registrationRevisionId,
            acceptedAt: candidate.acceptedAt,
            qualificationSnapshotHash: candidate.qualificationSnapshotHash,
            qualificationScore: candidate.qualificationScore,
            tieBreakKey: candidate.tieBreakKey,
          })),
        });
        const lotterySeed =
          activity.allocationModeCode === 'lottery'
            ? this.deriveLotterySeed({
                activityId,
                allocationBatchId: batchId,
                algorithmVersionCode: ALLOCATION_ALGORITHM_VERSION,
              })
            : null;
        const created = await tx.activityAllocationBatch.create({
          data: {
            id: batchId,
            activityId,
            sessionId: dto.sessionId,
            positionId,
            modeCode: activity.allocationModeCode,
            candidateSnapshotHash,
            algorithmVersionCode: ALLOCATION_ALGORITHM_VERSION,
            randomCommitment: lotterySeed === null ? null : createLotteryCommitment(lotterySeed),
            statusCode: 'preparing',
            operationKey: dto.operationKey,
            requestHash,
            createdByUserId: currentUser.id,
          },
          select: { id: true },
        });
        if (frozen.length > 0) {
          await tx.activityAllocationCandidate.createMany({
            data: frozen.map((candidate) => ({
              allocationBatchId: created.id,
              activityId: candidate.activityId,
              sessionId: candidate.sessionId,
              participationIdentityId: candidate.participationIdentityId,
              registrationId: candidate.registrationId,
              registrationRevisionId: candidate.registrationRevisionId,
              acceptedAt: candidate.acceptedAt,
              qualificationSnapshotHash: candidate.qualificationSnapshotHash,
              qualificationScore: candidate.qualificationScore,
              tieBreakKey: candidate.tieBreakKey,
              explanation: candidate.explanation,
            })),
          });
        }
        const receipt = await this.writeReceipt(tx, {
          activityId,
          allocationBatchId: created.id,
          commandCode: 'prepare',
          operationKey: dto.operationKey,
          requestHash,
          actorUserId: currentUser.id,
          batchStatusCode: 'preparing',
        });
        await this.registrationAudit.logAllocationCommand({
          activityId,
          allocationBatchId: created.id,
          commandCode: 'prepare',
          actorUserId: currentUser.id,
          actorRoleSnap: currentUser.role,
          auditMeta,
          tx,
        });
        return receipt;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.resolveReplayRace(activityId, 'prepare', dto.operationKey, requestHash);
      }
      throw error;
    }
  }

  async get(
    activityId: string,
    batchId: string,
    currentUser: CurrentUserPayload,
  ): Promise<AppActivityAllocationBatchDto> {
    await this.assertAction(currentUser, 'activity-registration.read.record', activityId);
    return this.prisma.$transaction(async (tx) => {
      await this.lockActivity(tx, activityId);
      await this.assertAppAdmissionStillLive(tx, currentUser.id, currentUser.memberId);
      await this.assertManagedResponsibility(tx, activityId, currentUser);
      return this.loadBatchDto(tx, activityId, batchId);
    });
  }

  /**
   * D84's database default is a compatibility bridge for activities published before the
   * capacity-bucket projection existed.  Under the already-held Activity root lock, an entirely
   * absent topology means that legacy first_come registration retains its pre-allocation pending
   * behavior.  A non-empty topology is deliberately not validated here: the CapacityReservation
   * service must see and fail-close every partial or drifted topology itself.
   */
  async hasInitializedCapacityTopologyInTransactionTrusted(
    tx: PrismaTx,
    activityId: string,
  ): Promise<boolean> {
    const bucketCount = await tx.activityCapacityBucket.count({ where: { activityId } });
    return bucketCount > 0;
  }

  /**
   * Canonical/invitation registration callers invoke this only after their common Form,
   * qualification, insurance, permanent-identity and pointer chain has been written under the
   * Activity root lock.  first_come never creates an allocation batch: its durable facts are the
   * next immutable participation revision, CapacityReservation rows, audit and outbox intent.
   */
  async applyFirstComeAfterSubmissionInTransactionTrusted(
    tx: PrismaTx,
    input: {
      activity: LockedActivity;
      memberId: string;
      identities: readonly { id: string; sessionId: string }[];
      currentUser: CurrentUserPayload;
      sourceCode: 'self' | 'invitation';
      requestKey: string;
      requestHash: string;
      occurredAt: Date;
      auditMeta: AuditMeta;
    },
  ): Promise<void> {
    if (input.activity.allocationModeCode !== 'first_come') {
      throw new BizException(BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT);
    }
    const uniqueTargets = new Map<string, { id: string; sessionId: string }>();
    for (const identity of input.identities) {
      if (!identity.id || !identity.sessionId || uniqueTargets.has(identity.id)) {
        throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
      }
      uniqueTargets.set(identity.id, identity);
    }
    const sources: CandidateSource[] = [];
    for (const target of [...uniqueTargets.values()].sort(
      (left, right) =>
        compareUtf8(left.sessionId, right.sessionId) || compareUtf8(left.id, right.id),
    )) {
      const rows = await this.lockCandidateSources(tx, input.activity.id, target.sessionId, [
        target.id,
      ]);
      const source = rows[0];
      if (rows.length !== 1 || !source || source.memberId !== input.memberId) {
        throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
      }
      assertPendingSource(source);
      sources.push(source);
    }

    let populationChanged = false;
    const outcomesByRegistration = new Map<string, { allocated: number; waitlisted: number }>();
    const channels = await activityNoticeChannels(tx);
    for (const source of sources.sort(
      (left, right) =>
        compareUtf8(left.sessionId, right.sessionId) || compareUtf8(left.id, right.id),
    )) {
      const qualification = await this.freezeQualification({
        tx,
        activity: input.activity,
        memberId: source.memberId,
        sessionId: source.sessionId,
        positionId: null,
        modeCode: 'first_come',
      });
      if (qualification.aggregateResultCode === 'fail') {
        throw new BizException(BizCode.ACTIVITY_QUALIFICATION_NOT_MET);
      }
      const selection = await this.reserveInitialPreference(tx, {
        activityId: input.activity.id,
        memberId: source.memberId,
        participationIdentityId: source.id,
        preferenceSnapshot: source.preferenceSnapshot,
        batchPositionId: null,
        sessionId: source.sessionId,
        protectedBudget: await lockedReviewBudget(tx, input.activity.id),
      });
      const allocated = selection.reservation !== null;
      const resultCode: Extract<AllocationResultCode, 'allocated' | 'waitlisted'> = allocated
        ? 'allocated'
        : 'waitlisted';
      const waitlistRank = allocated
        ? null
        : await firstComeWaitlistRank(tx, {
            activityId: input.activity.id,
            sessionId: source.sessionId,
            positionId: selection.waitlistPositionId,
            participationIdentityId: source.id,
            acceptedAt: source.acceptedAt,
          });
      const anchors = allocated
        ? await readReservationAnchors(
            tx,
            source.id,
            selection.positionId,
            selection.reservation as Extract<
              CapacityReservationReserveResult,
              { outcome: 'reserved' }
            >,
          )
        : null;
      const nextRevision = source.identityRevision + 1;
      await tx.activityParticipationRevision.create({
        data: {
          identityId: source.id,
          revision: nextRevision,
          statusCode: allocated ? 'pass' : 'waitlisted',
          positionId: allocated ? selection.positionId : selection.waitlistPositionId,
          preferenceSnapshot: source.preferenceSnapshot ?? Prisma.JsonNull,
          waitlistRank,
          effectiveAt: source.acceptedAt,
          createdByUserId: input.currentUser.id,
          sourceCode: input.sourceCode,
          requestKey: input.requestKey,
          requestHash: input.requestHash,
        },
      });
      const updated = await tx.activityParticipationIdentity.updateMany({
        where: {
          id: source.id,
          currentRevision: source.identityRevision,
          version: source.identityVersion,
        },
        data: {
          currentRevision: nextRevision,
          currentStatusCode: allocated ? 'pass' : 'waitlisted',
          currentPositionId: allocated ? selection.positionId : null,
          capacityReservationId: anchors?.sessionReservationId ?? null,
          populationIncluded: allocated,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1)
        throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
      populationChanged ||= allocated;
      const outcomes = outcomesByRegistration.get(source.registrationId) ?? {
        allocated: 0,
        waitlisted: 0,
      };
      outcomes[resultCode] += 1;
      outcomesByRegistration.set(source.registrationId, outcomes);
      await this.notifications.enqueueAllocationOutcome(tx, {
        channels,
        allocationKey: `first-come:${source.registrationRevisionId}`,
        participationIdentityId: source.id,
        registrationId: source.registrationId,
        memberId: source.memberId,
        activityTitle: input.activity.title,
        resultCode,
      });
    }
    if (populationChanged) {
      await this.lifecycle.incrementPopulationRevisionInTransactionTrusted(
        tx,
        input.activity.id,
        input.occurredAt,
      );
    }
    await this.reconcileRegistrationHeaders(tx, new Set(outcomesByRegistration.keys()));
    for (const [registrationId, outcomeCounts] of [...outcomesByRegistration.entries()].sort(
      ([left], [right]) => compareUtf8(left, right),
    )) {
      await this.registrationAudit.logFirstComeAllocation({
        registrationId,
        activityId: input.activity.id,
        actorUserId: input.currentUser.id,
        actorRoleSnap: input.currentUser.role,
        outcomeCounts,
        auditMeta: input.auditMeta,
        tx,
      });
    }
  }

  // 原申请已经人工通过后取消，或由候补恢复的待审退出。只允许这两类旧事实唤起下一位。
  async advanceSessionReviewInTransactionTrusted(
    tx: PrismaTx,
    input: {
      activityId: string;
      registrationId: string;
      actorUser: CurrentUserPayload;
      promotedAt: Date;
      auditMeta: AuditMeta;
    },
  ): Promise<boolean> {
    const exited = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT i.id FROM "ActivityParticipationIdentity" i
      JOIN "Activity" a ON a.id=i."activityId" AND a."allocationModeCode"='first_come'
      JOIN "ActivityRegistration" r ON r.id=i."registrationId" AND r."memberId"=i."memberId" AND r."activityId"=a.id
      JOIN "ActivityParticipationRevision" ended ON ended."identityId"=i.id AND ended.revision=i."currentRevision"
        AND ended."statusCode"=i."currentStatusCode" AND ended."effectiveAt"=${input.promotedAt}
      JOIN "ActivityParticipationRevision" prior ON prior."identityId"=i.id AND prior.revision=ended.revision-1
        AND prior."allocationBatchId" IS NULL
      JOIN "ActivityParticipationRevision" pr ON pr."identityId"=i.id
        AND pr.revision=prior.revision-CASE WHEN prior."statusCode"='pass' THEN 1 ELSE 0 END
      ${sessionApplication}
      JOIN "ActivityRegistrationRevision" rr ON rr."registrationId"=r.id AND rr."sourceCode"=submitted."sourceCode"
        AND rr."requestKey"=submitted."requestKey" AND rr."requestHash"=submitted."requestHash"
      WHERE i."registrationId"=${input.registrationId} AND a.id=${input.activityId}
        AND ((ended."statusCode"='cancelled' AND prior."statusCode"='pass' AND prior."sourceCode"='admin'
          AND prior."reviewedAt" IS NOT NULL AND prior."reviewedByUserId" IS NOT NULL)
        OR (ended."statusCode" IN ('cancelled','rejected') AND prior."statusCode"='pending'
          AND EXISTS (SELECT 1 FROM "ActivityParticipationRevision" w WHERE w."identityId"=i.id
            AND w.revision=prior.revision-1 AND w."statusCode"='waitlisted' AND w."allocationBatchId" IS NULL
            AND w."requestKey"=prior."requestKey" AND w."requestHash"=prior."requestHash")))
      LIMIT 1
    `);
    if (!exited.length) return false;
    const activity = await this.lockActivity(tx, input.activityId);
    if (activity.statusCode !== 'published' || activity.endAt <= input.promotedAt) return true;
    const plan = (await reviewPlans(tx, [activity.id])).get(activity.id);
    if (!plan) return true;
    const promoted = new Map<string, { registrationId: string; memberId: string }>();
    for (const row of plan.queue) {
      if (row.statusCode !== 'waitlisted' || !plan.allowed(row) || row.startAt <= input.promotedAt)
        continue;
      if (!(await this.promotionCandidateStillLive(tx, row.memberId))) continue;
      if (
        !(await this.qualificationEvaluator.meetsProfileRestrictions({
          tx,
          activity,
          memberId: row.memberId,
          targets: [{ sessionId: row.sessionId, positionId: row.positionId }],
        }))
      )
        continue;
      const revision = row.revision + 1;
      await tx.activityParticipationRevision.create({
        data: {
          identityId: row.id,
          revision,
          statusCode: 'pending',
          positionId: row.positionId,
          preferenceSnapshot: row.preferenceSnapshot ?? Prisma.JsonNull,
          effectiveAt: input.promotedAt,
          createdByUserId: input.actorUser.id,
          sourceCode: row.sourceCode,
          requestKey: row.requestKey,
          requestHash: row.requestHash,
        },
      });
      const changed = await tx.activityParticipationIdentity.updateMany({
        where: {
          id: row.id,
          currentRevision: row.revision,
          currentStatusCode: 'waitlisted',
          version: row.version,
          capacityReservationId: null,
          currentPositionId: null,
          populationIncluded: false,
        },
        data: {
          currentRevision: revision,
          currentStatusCode: 'pending',
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1)
        throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
      promoted.set(row.registrationId, {
        registrationId: row.registrationId,
        memberId: row.memberId,
      });
      await this.registrationAudit.logAllocationPromotion({
        registrationId: row.registrationId,
        activityId: activity.id,
        allocationBatchId: null,
        modeCode: 'first_come',
        actorUserId: input.actorUser.id,
        actorRoleSnap: input.actorUser.role,
        tx,
        auditMeta: input.auditMeta,
      });
    }
    await this.reconcileRegistrationHeaders(tx, new Set(promoted.keys()));
    await this.notifications.enqueueWaitlistPromotions(tx, {
      activityTitle: activity.title,
      promoted: [...promoted.values()],
    });
    return true;
  }

  /**
   * The legacy registration cancellation caller delegates here only after it has released the
   * cancelled allocation pass under the Activity root lock.  Batch candidates remain immutable:
   * a promotion appends a new participation revision and never rewrites the committed result.
   */
  async promoteAfterCancellationInTransactionTrusted(
    tx: PrismaTx,
    input: {
      activityId: string;
      registrationId: string;
      actorUser: CurrentUserPayload;
      promotedAt: Date;
      auditMeta: AuditMeta;
    },
  ): Promise<AllocationPromotionResult> {
    const activity = await this.lockActivity(tx, input.activityId);
    if (
      activity.allocationModeCode === 'first_come' &&
      (await this.advanceSessionReviewInTransactionTrusted(tx, input))
    ) {
      return { handled: true, activityTitle: activity.title, promoted: [] };
    }
    // 已开场时也要截住旧队列的回退路径，管理端取消本身照常提交。
    if (activity.statusCode !== 'published' || hasActivityStarted(activity)) {
      return { handled: true, activityTitle: activity.title, promoted: [] };
    }
    const modeCode = activity.allocationModeCode;
    if (modeCode !== 'first_come' && !isAllocationMode(modeCode)) {
      return { handled: false, activityTitle: activity.title, promoted: [] };
    }
    const slots = await this.lockCancelledAllocationSlots(
      tx,
      input.activityId,
      input.registrationId,
    );
    const allocationSlots = slots.filter(
      (slot) =>
        slot.allocationBatchId !== null ||
        (modeCode === 'first_come' &&
          (slot.priorSourceCode === 'self' || slot.priorSourceCode === 'invitation') &&
          slot.priorRequestKey !== null),
    );
    if (allocationSlots.length === 0) {
      return { handled: false, activityTitle: activity.title, promoted: [] };
    }

    const promoted: Array<{ registrationId: string; memberId: string }> = [];
    const touchedRegistrations = new Set<string>();
    let populationChanged = false;
    let channels: ActivityNoticeChannels | undefined;
    for (const slot of allocationSlots.sort(
      (left, right) =>
        compareUtf8(left.sessionId, right.sessionId) ||
        compareUtf8(left.participationIdentityId, right.participationIdentityId),
    )) {
      const candidate =
        slot.allocationBatchId === null
          ? modeCode === 'first_come'
            ? await lockFirstComeWaitlistHead(tx, input.activityId, slot)
            : null
          : isAllocationMode(modeCode)
            ? await lockBatchWaitlistHead(tx, input.activityId, slot, modeCode)
            : null;
      if (candidate === null) continue;
      // 旧直录释放仍按原规则补位，但不能消耗其他人工审核已经保留的名额。
      if (modeCode === 'first_come') {
        const plan = (await reviewPlans(tx, [activity.id])).get(activity.id);
        if (
          plan?.queue.some((row) => row.statusCode === 'pending') &&
          !plan.allowed({
            id: candidate.participationIdentityId,
            memberId: candidate.memberId,
            sessionId: slot.sessionId,
            positionId: candidate.positionId,
          })
        )
          continue;
      }
      // 锁后重验:队首是在**本事务内**才被 `lockFirstComeWaitlistHead` / `lockBatchWaitlistHead`
      // 选出的,但那两把锁只押住 identity / revision,押不住 Member —— 候选在被选中到写入 pass
      // 之间仍可能离队、被软删或转非 ACTIVE。必须在**占名额之前**锁 Member 聚合再读一次生命周期
      // 真相,否则已离队的人会被自动录取、占掉名额并被投影进 populationIncluded。
      // 锁序沿本模块既有次序 Activity → 报名头 / permanent identity → **Member** → capacity。
      if (!(await this.promotionCandidateStillLive(tx, candidate.memberId))) continue;
      if (
        !(await this.qualificationEvaluator.meetsProfileRestrictions({
          tx,
          activity,
          memberId: candidate.memberId,
          targets: [{ sessionId: slot.sessionId, positionId: candidate.positionId }],
        }))
      )
        continue;
      if (hasActivityStarted(activity)) break;
      const reservation = await this.capacityReservations.reserveInTransactionTrusted(tx, {
        activityId: input.activityId,
        memberId: candidate.memberId,
        selections: [
          { identityId: candidate.participationIdentityId, positionId: candidate.positionId },
        ],
      });
      if (reservation.outcome !== 'reserved') continue;
      const anchors = await readReservationAnchors(
        tx,
        candidate.participationIdentityId,
        candidate.positionId,
        reservation,
      );
      const nextRevision = candidate.identityRevision + 1;
      await tx.activityParticipationRevision.create({
        data: {
          identityId: candidate.participationIdentityId,
          revision: nextRevision,
          statusCode: 'pass',
          positionId: candidate.positionId,
          preferenceSnapshot: candidate.preferenceSnapshot ?? Prisma.JsonNull,
          waitlistRank: null,
          allocationBatchId: candidate.allocationBatchId,
          effectiveAt: input.promotedAt,
          createdByUserId: input.actorUser.id,
          sourceCode: 'admin',
        },
        select: { id: true },
      });
      const updated = await tx.activityParticipationIdentity.updateMany({
        where: {
          id: candidate.participationIdentityId,
          currentRevision: candidate.identityRevision,
          version: candidate.identityVersion,
        },
        data: {
          currentRevision: nextRevision,
          currentStatusCode: 'pass',
          currentPositionId: candidate.positionId,
          capacityReservationId: anchors.sessionReservationId,
          populationIncluded: true,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1)
        throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
      populationChanged = true;
      touchedRegistrations.add(candidate.registrationId);
      promoted.push({ registrationId: candidate.registrationId, memberId: candidate.memberId });
      const promotionKey = `${candidate.allocationBatchId ?? 'first-come'}:${nextRevision}`;
      channels ??= await activityNoticeChannels(tx);
      await this.notifications.enqueueAllocationPromotion(tx, {
        channels,
        promotionKey,
        participationIdentityId: candidate.participationIdentityId,
        registrationId: candidate.registrationId,
        memberId: candidate.memberId,
        activityTitle: activity.title,
      });
      await this.registrationAudit.logAllocationPromotion({
        registrationId: candidate.registrationId,
        activityId: input.activityId,
        allocationBatchId: candidate.allocationBatchId,
        modeCode: candidate.allocationBatchId === null ? 'first_come' : modeCode,
        actorUserId: input.actorUser.id,
        actorRoleSnap: input.actorUser.role,
        auditMeta: input.auditMeta,
        tx,
      });
    }
    if (populationChanged) {
      await this.lifecycle.incrementPopulationRevisionInTransactionTrusted(
        tx,
        input.activityId,
        input.promotedAt,
      );
    }
    await this.reconcileRegistrationHeaders(tx, touchedRegistrations);
    return { handled: true, activityTitle: activity.title, promoted };
  }

  async commit(
    activityId: string,
    batchId: string,
    dto: CommitAppManagedActivityAllocationBatchDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<AppActivityAllocationCommandReceiptDto> {
    await this.assertAction(currentUser, 'activity-registration.approve.record', activityId);
    const requestHash = hashAllocationCommand({
      commandCode: 'commit',
      activityId,
      allocationBatchId: batchId,
      operationKey: dto.operationKey,
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const activity = await this.lockActivity(tx, activityId);
        await this.assertAppAdmissionStillLive(tx, currentUser.id, currentUser.memberId);
        await this.assertManagedResponsibility(tx, activityId, currentUser);
        const replay = await this.findReplay(
          tx,
          activityId,
          'commit',
          dto.operationKey,
          requestHash,
        );
        if (replay) return replay;
        if (!isAllocationMode(activity.allocationModeCode)) {
          throw new BizException(BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT);
        }
        await this.assertAllHistoricalBatchModes(tx, activityId, activity.allocationModeCode);
        const batch = await this.lockBatch(tx, activityId, batchId);
        if (
          batch.statusCode !== 'preparing' ||
          batch.modeCode !== activity.allocationModeCode ||
          batch.algorithmVersionCode !== ALLOCATION_ALGORITHM_VERSION
        ) {
          throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
        }
        await this.assertTargetShape(tx, activityId, batch.sessionId, batch.positionId);
        const candidates = await this.lockPersistedCandidates(tx, batch.id);
        assertPreparingCandidates(batch, candidates);
        const candidateIds = candidates.map((candidate) => candidate.participationIdentityId);
        const sources = await this.lockCandidateSources(
          tx,
          activityId,
          batch.sessionId,
          candidateIds,
        );
        if (sources.length !== candidates.length) {
          throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
        }
        const sourceByIdentity = new Map(sources.map((source) => [source.id, source]));
        const checked: CheckedCandidate[] = [];
        for (const candidate of candidates) {
          const source = sourceByIdentity.get(candidate.participationIdentityId);
          if (!source) throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
          assertPendingSource(source);
          if (
            source.registrationId !== candidate.registrationId ||
            source.registrationRevisionId !== candidate.registrationRevisionId ||
            source.acceptedAt.getTime() !== candidate.acceptedAt.getTime() ||
            source.id !== candidate.tieBreakKey
          ) {
            throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
          }
          const qualification = await this.freezeCandidateQualification({
            tx,
            activity,
            memberId: source.memberId,
            sessionId: batch.sessionId,
            positionId: batch.positionId,
            preferenceSnapshot: source.preferenceSnapshot,
            modeCode: activity.allocationModeCode,
          });
          if (
            qualification.qualificationSnapshotHash !== candidate.qualificationSnapshotHash ||
            qualification.qualificationScore !== decimalString(candidate.qualificationScore) ||
            qualification.aggregateResultCode !==
              candidateQualificationResult(candidate.explanation)
          ) {
            throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
          }
          checked.push({ ...candidate, ...source, frozen: qualification });
        }

        const lotteryOrderByCandidateId = new Map<string, number>();
        const eligible = checked.filter(
          (candidate) => candidate.frozen.aggregateResultCode !== 'fail',
        );
        const notSelected = checked.filter(
          (candidate) => candidate.frozen.aggregateResultCode === 'fail',
        );
        let allocationOrder: CheckedCandidate[];
        let lotterySeed: string | null = null;
        if (batch.modeCode === 'qualification_rank') {
          if (batch.randomCommitment !== null || batch.randomSeedReveal !== null) {
            throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
          }
          allocationOrder = [...eligible].sort((left, right) => {
            const score =
              Number(right.frozen.qualificationScore) - Number(left.frozen.qualificationScore);
            if (score !== 0) return score;
            const accepted = left.acceptedAt.getTime() - right.acceptedAt.getTime();
            if (accepted !== 0) return accepted;
            return compareUtf8(left.participationIdentityId, right.participationIdentityId);
          });
        } else if (batch.modeCode === 'lottery') {
          lotterySeed = this.deriveLotterySeed({
            activityId,
            allocationBatchId: batch.id,
            algorithmVersionCode: batch.algorithmVersionCode,
          });
          if (
            batch.randomCommitment === null ||
            batch.randomSeedReveal !== null ||
            createLotteryCommitment(lotterySeed) !== batch.randomCommitment
          ) {
            throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
          }
          allocationOrder = [...eligible].sort((left, right) => {
            const leftDraw = sha256Canonical({
              seed: lotterySeed!,
              identityId: left.participationIdentityId,
            });
            const rightDraw = sha256Canonical({
              seed: lotterySeed!,
              identityId: right.participationIdentityId,
            });
            const draw = compareUtf8(leftDraw, rightDraw);
            return draw !== 0
              ? draw
              : compareUtf8(left.participationIdentityId, right.participationIdentityId);
          });
          allocationOrder.forEach((candidate, index) => {
            lotteryOrderByCandidateId.set(candidate.allocationCandidateId, index + 1);
          });
        } else {
          throw new BizException(BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT);
        }

        const now = new Date();
        const nextWaitlistRankByPosition = new Map<string | null, number>();
        let populationChanged = false;
        const touchedRegistrationIds = new Set<string>();
        const channels = await activityNoticeChannels(tx);
        for (const candidate of allocationOrder) {
          const selection = await this.reserveInitialPreference(tx, {
            activityId,
            memberId: candidate.memberId,
            participationIdentityId: candidate.participationIdentityId,
            preferenceSnapshot: candidate.preferenceSnapshot,
            batchPositionId: batch.positionId,
            sessionId: candidate.sessionId,
            qualifiedPositions: candidate.frozen.qualifiedPositions,
          });
          const resultCode: AllocationResultCode = selection.reservation
            ? 'allocated'
            : 'waitlisted';
          let waitlistRank: number | null = null;
          if (resultCode === 'waitlisted') {
            const waitlistPositionId = selection.waitlistPositionId;
            waitlistRank = nextWaitlistRankByPosition.get(waitlistPositionId) ?? 1;
            nextWaitlistRankByPosition.set(waitlistPositionId, waitlistRank + 1);
          }
          await this.persistCommittedCandidate(tx, {
            channels,
            activity,
            batch,
            candidate,
            resultCode,
            waitlistRank,
            lotteryOrder: lotteryOrderByCandidateId.get(candidate.allocationCandidateId) ?? null,
            reservation: selection.reservation,
            positionId: selection.positionId,
            waitlistPositionId: selection.waitlistPositionId,
            now,
            currentUser,
            requestHash,
            operationKey: dto.operationKey,
          });
          populationChanged ||= resultCode === 'allocated';
          touchedRegistrationIds.add(candidate.registrationId);
        }
        for (const candidate of notSelected) {
          await this.persistCommittedCandidate(tx, {
            channels,
            activity,
            batch,
            candidate,
            resultCode: 'not_selected',
            waitlistRank: null,
            lotteryOrder: lotteryOrderByCandidateId.get(candidate.allocationCandidateId) ?? null,
            reservation: null,
            positionId: null,
            waitlistPositionId: null,
            now,
            currentUser,
            requestHash,
            operationKey: dto.operationKey,
          });
          touchedRegistrationIds.add(candidate.registrationId);
        }
        if (populationChanged) {
          await this.lifecycle.incrementPopulationRevisionInTransactionTrusted(tx, activityId, now);
        }
        await this.reconcileRegistrationHeaders(tx, touchedRegistrationIds);
        const committed = await tx.activityAllocationBatch.updateMany({
          where: { id: batch.id, statusCode: 'preparing' },
          data: {
            statusCode: 'committed',
            committedAt: now,
            ...(lotterySeed === null ? {} : { randomSeedReveal: lotterySeed }),
          },
        });
        if (committed.count !== 1)
          throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
        const receipt = await this.writeReceipt(tx, {
          activityId,
          allocationBatchId: batch.id,
          commandCode: 'commit',
          operationKey: dto.operationKey,
          requestHash,
          actorUserId: currentUser.id,
          batchStatusCode: 'committed',
        });
        await this.registrationAudit.logAllocationCommand({
          activityId,
          allocationBatchId: batch.id,
          commandCode: 'commit',
          actorUserId: currentUser.id,
          actorRoleSnap: currentUser.role,
          auditMeta,
          tx,
        });
        return receipt;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.resolveReplayRace(activityId, 'commit', dto.operationKey, requestHash);
      }
      throw error;
    }
  }

  async void(
    activityId: string,
    batchId: string,
    dto: VoidAppManagedActivityAllocationBatchDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<AppActivityAllocationCommandReceiptDto> {
    await this.assertAction(currentUser, 'activity-registration.cancel.record', activityId);
    const reason = dto.reason.trim();
    if (!reason) throw new BizException(BizCode.BAD_REQUEST);
    const requestHash = hashAllocationCommand({
      commandCode: 'void',
      activityId,
      allocationBatchId: batchId,
      operationKey: dto.operationKey,
      reason,
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const activity = await this.lockActivity(tx, activityId);
        await this.assertAppAdmissionStillLive(tx, currentUser.id, currentUser.memberId);
        await this.assertManagedResponsibility(tx, activityId, currentUser);
        const replay = await this.findReplay(tx, activityId, 'void', dto.operationKey, requestHash);
        if (replay) return replay;
        if (!isAllocationMode(activity.allocationModeCode)) {
          throw new BizException(BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT);
        }
        await this.assertAllHistoricalBatchModes(tx, activityId, activity.allocationModeCode);
        const batch = await this.lockBatch(tx, activityId, batchId);
        if (
          batch.modeCode !== activity.allocationModeCode ||
          batch.statusCode === 'voided' ||
          (batch.statusCode !== 'preparing' && batch.statusCode !== 'committed')
        ) {
          throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
        }
        const candidates = await this.lockPersistedCandidates(tx, batch.id);
        const now = new Date();
        let populationChanged = false;
        const registrationIds = new Set<string>();
        if (batch.statusCode === 'committed') {
          const projections = await lockApplicationProjections(tx, batch.id);
          const sources = await this.lockCandidateSources(
            tx,
            activityId,
            batch.sessionId,
            candidates.map((candidate) => candidate.participationIdentityId),
          );
          assertVoidLiveFacts({ batch, candidates, projections, sources });
          await assertProjectedReservationsExact(tx, activityId, projections);
          const allocatedByMember = new Map<string, string[]>();
          for (const projection of projections) {
            registrationIds.add(
              candidates.find(
                (candidate) => candidate.allocationCandidateId === projection.allocationCandidateId,
              )!.registrationId,
            );
            if (projection.appliedResultCode === 'allocated') {
              const identities = allocatedByMember.get(projection.memberId) ?? [];
              identities.push(projection.participationIdentityId);
              allocatedByMember.set(projection.memberId, identities);
              populationChanged = true;
            }
          }
          for (const [memberId, identityIds] of [...allocatedByMember.entries()].sort(
            (left, right) => compareUtf8(left[0], right[0]),
          )) {
            await this.capacityReservations.releaseInTransactionTrusted(tx, {
              activityId,
              memberId,
              identityIds: identityIds.sort(compareUtf8),
              releaseReason: 'allocation_batch_voided',
            });
          }
          const sourceByIdentity = new Map(sources.map((source) => [source.id, source]));
          for (const candidate of candidates) {
            const source = sourceByIdentity.get(candidate.participationIdentityId);
            if (!source) throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
            await tx.activityParticipationRevision.create({
              data: {
                identityId: source.id,
                revision: source.identityRevision + 1,
                statusCode: 'pending',
                preferenceSnapshot: source.preferenceSnapshot ?? Prisma.JsonNull,
                effectiveAt: now,
                createdByUserId: currentUser.id,
                sourceCode: 'admin',
                requestKey: dto.operationKey,
                requestHash,
              },
            });
            const cleared = await tx.activityParticipationIdentity.updateMany({
              where: {
                id: source.id,
                currentRevision: source.identityRevision,
                version: source.identityVersion,
              },
              data: {
                currentRevision: source.identityRevision + 1,
                currentStatusCode: 'pending',
                currentPositionId: null,
                capacityReservationId: null,
                populationIncluded: false,
                version: { increment: 1 },
              },
            });
            if (cleared.count !== 1)
              throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
          }
        } else {
          // No participation changes were applied, so preserve the current registration status.
          assertPreparingCandidates(batch, candidates);
        }
        if (populationChanged) {
          await this.lifecycle.incrementPopulationRevisionInTransactionTrusted(tx, activityId, now);
        }
        await this.reconcileRegistrationHeaders(tx, registrationIds);
        const voided = await tx.activityAllocationBatch.updateMany({
          where: { id: batch.id, statusCode: batch.statusCode },
          data: { statusCode: 'voided', voidReason: reason, voidedAt: now },
        });
        if (voided.count !== 1)
          throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
        const receipt = await this.writeReceipt(tx, {
          activityId,
          allocationBatchId: batch.id,
          commandCode: 'void',
          operationKey: dto.operationKey,
          requestHash,
          actorUserId: currentUser.id,
          batchStatusCode: 'voided',
        });
        await this.registrationAudit.logAllocationCommand({
          activityId,
          allocationBatchId: batch.id,
          commandCode: 'void',
          actorUserId: currentUser.id,
          actorRoleSnap: currentUser.role,
          auditMeta,
          tx,
        });
        return receipt;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.resolveReplayRace(activityId, 'void', dto.operationKey, requestHash);
      }
      throw error;
    }
  }

  private async lockActivity(tx: PrismaTx, activityId: string): Promise<LockedActivity> {
    const rows = await tx.$queryRaw<LockedActivity[]>(Prisma.sql`
      SELECT "id", "title", "statusCode", "registrationDeadline", "allocationModeCode", "startAt", "endAt", "genderRequirementCode"
      FROM "Activity"
      WHERE "id" = ${activityId} AND "deletedAt" IS NULL
      FOR UPDATE
    `);
    const activity = rows[0];
    if (rows.length !== 1 || !activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    return activity;
  }

  private async lockBatch(tx: PrismaTx, activityId: string, batchId: string): Promise<LockedBatch> {
    const rows = await tx.$queryRaw<LockedBatch[]>(Prisma.sql`
      SELECT
        "id", "activityId", "sessionId", "positionId", "modeCode", "candidateSnapshotHash",
        "algorithmVersionCode", "randomCommitment", "randomSeedReveal", "statusCode",
        "operationKey", "requestHash", "committedAt", "voidReason", "voidedAt"
      FROM "ActivityAllocationBatch"
      WHERE "id" = ${batchId} AND "activityId" = ${activityId}
      FOR UPDATE
    `);
    const batch = rows[0];
    if (rows.length !== 1 || !batch) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    return batch;
  }

  private async lockPersistedCandidates(
    tx: PrismaTx,
    allocationBatchId: string,
  ): Promise<PersistedCandidate[]> {
    return tx.$queryRaw<PersistedCandidate[]>(Prisma.sql`
      SELECT
        "id" AS "allocationCandidateId", "activityId", "sessionId", "waitlistPositionId",
        "participationIdentityId", "registrationId", "registrationRevisionId", "acceptedAt",
        "qualificationSnapshotHash", "qualificationScore", "tieBreakKey", "lotteryOrder",
        "resultCode", "waitlistRank", "explanation"
      FROM "ActivityAllocationCandidate"
      WHERE "allocationBatchId" = ${allocationBatchId}
      ORDER BY "participationIdentityId" ASC
      FOR UPDATE
    `);
  }

  private async lockCancelledAllocationSlots(
    tx: PrismaTx,
    activityId: string,
    registrationId: string,
  ): Promise<FreedAllocationSlot[]> {
    const rows = await tx.$queryRaw<FreedAllocationSlot[]>(Prisma.sql`
      SELECT
        i."id" AS "participationIdentityId", i."sessionId",
        prior."positionId", prior."allocationBatchId", prior."sourceCode" AS "priorSourceCode",
        prior."requestKey" AS "priorRequestKey", i."currentStatusCode",
        current_revision."statusCode" AS "currentRevisionStatusCode", i."currentPositionId",
        i."capacityReservationId", i."populationIncluded"
      FROM "ActivityParticipationIdentity" i
      INNER JOIN "ActivityParticipationRevision" current_revision
        ON current_revision."identityId" = i."id"
          AND current_revision."revision" = i."currentRevision"
      INNER JOIN "ActivityParticipationRevision" prior
        ON prior."identityId" = i."id"
          AND prior."revision" = i."currentRevision" - 1
      WHERE i."activityId" = ${activityId}
        AND i."registrationId" = ${registrationId}
        AND i."currentStatusCode" = 'cancelled'
        AND current_revision."statusCode" = 'cancelled'
        AND prior."statusCode" = 'pass'
      ORDER BY i."id" ASC
      FOR UPDATE OF i, current_revision, prior
    `);
    if (
      rows.some(
        (row) =>
          row.currentStatusCode !== 'cancelled' ||
          row.currentRevisionStatusCode !== 'cancelled' ||
          row.currentPositionId !== null ||
          row.capacityReservationId !== null ||
          row.populationIncluded,
      )
    ) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    return rows;
  }

  /**
   * A session-level batch consumes only the applicant's immutable submitted preference order.
   * It may fall through during this initial allocation; after a waitlist result no later caller
   * may substitute a different position without a new user command.
   */
  private async reserveInitialPreference(
    tx: PrismaTx,
    input: {
      activityId: string;
      memberId: string;
      sessionId: string;
      participationIdentityId: string;
      preferenceSnapshot: Prisma.JsonValue | null;
      batchPositionId: string | null;
      qualifiedPositions?: ReadonlyArray<string | null>;
      protectedBudget?: Awaited<ReturnType<typeof lockedReviewBudget>>;
    },
  ): Promise<{
    reservation: Extract<CapacityReservationReserveResult, { outcome: 'reserved' }> | null;
    positionId: string | null;
    waitlistPositionId: string | null;
  }> {
    const positions =
      input.qualifiedPositions ??
      initialPreferencePositions(input.preferenceSnapshot, input.batchPositionId);
    for (const positionId of positions) {
      if (
        input.protectedBudget &&
        !input.protectedBudget({
          id: input.participationIdentityId,
          sessionId: input.sessionId,
          memberId: input.memberId,
          positionId,
        })
      )
        continue;
      const reservation = await this.capacityReservations.reserveInTransactionTrusted(tx, {
        activityId: input.activityId,
        memberId: input.memberId,
        selections: [{ identityId: input.participationIdentityId, positionId }],
      });
      if (reservation.outcome === 'reserved') {
        return { reservation, positionId, waitlistPositionId: null };
      }
    }
    return { reservation: null, positionId: null, waitlistPositionId: positions[0] ?? null };
  }

  private async persistCommittedCandidate(
    tx: PrismaTx,
    input: {
      activity: LockedActivity;
      batch: LockedBatch;
      candidate: CheckedCandidate;
      channels: ActivityNoticeChannels;
      resultCode: AllocationResultCode;
      waitlistRank: number | null;
      lotteryOrder: number | null;
      reservation: CapacityReservationReserveResult | null;
      positionId: string | null;
      waitlistPositionId: string | null;
      now: Date;
      currentUser: CurrentUserPayload;
      requestHash: string;
      operationKey: string;
    },
  ): Promise<void> {
    const allocated = input.resultCode === 'allocated';
    if (allocated !== (input.reservation?.outcome === 'reserved')) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    if (!allocated && input.reservation !== null) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    if (input.resultCode !== 'waitlisted' && input.waitlistPositionId !== null) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    if (
      (input.resultCode === 'waitlisted' &&
        (input.waitlistRank === null ||
          input.waitlistRank < 1 ||
          (input.batch.positionId !== null &&
            input.waitlistPositionId !== input.batch.positionId))) ||
      (input.resultCode !== 'waitlisted' && input.waitlistRank !== null)
    ) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    const anchors = allocated
      ? await readReservationAnchors(
          tx,
          input.candidate.participationIdentityId,
          input.positionId,
          input.reservation as Extract<CapacityReservationReserveResult, { outcome: 'reserved' }>,
        )
      : null;
    await tx.activityAllocationCandidate.update({
      where: { id: input.candidate.allocationCandidateId },
      data: {
        resultCode: input.resultCode,
        waitlistRank: input.waitlistRank,
        waitlistPositionId: input.waitlistPositionId,
        lotteryOrder: input.lotteryOrder,
      },
    });
    const participationRevision = await tx.activityParticipationRevision.create({
      data: {
        identityId: input.candidate.participationIdentityId,
        revision: input.candidate.identityRevision + 1,
        statusCode:
          input.resultCode === 'allocated'
            ? 'pass'
            : input.resultCode === 'waitlisted'
              ? 'waitlisted'
              : 'not_selected',
        positionId: allocated
          ? input.positionId
          : input.resultCode === 'waitlisted'
            ? input.waitlistPositionId
            : null,
        preferenceSnapshot: input.candidate.preferenceSnapshot ?? Prisma.JsonNull,
        waitlistRank: input.waitlistRank,
        allocationBatchId: input.batch.id,
        effectiveAt: input.now,
        createdByUserId: input.currentUser.id,
        sourceCode: 'admin',
        requestKey: input.operationKey,
        requestHash: input.requestHash,
      },
      select: { id: true },
    });
    const pointer = await tx.activityParticipationIdentity.updateMany({
      where: {
        id: input.candidate.participationIdentityId,
        currentRevision: input.candidate.identityRevision,
        version: input.candidate.identityVersion,
      },
      data: {
        currentRevision: input.candidate.identityRevision + 1,
        currentStatusCode:
          input.resultCode === 'allocated'
            ? 'pass'
            : input.resultCode === 'waitlisted'
              ? 'waitlisted'
              : 'not_selected',
        currentPositionId: allocated ? input.positionId : null,
        capacityReservationId: anchors?.sessionReservationId ?? null,
        populationIncluded: allocated,
        version: { increment: 1 },
      },
    });
    if (pointer.count !== 1)
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    await tx.activityAllocationApplicationProjection.create({
      data: {
        appliedAt: input.now,
        activityId: input.activity.id,
        sessionId: input.batch.sessionId,
        allocationBatchId: input.batch.id,
        allocationCandidateId: input.candidate.allocationCandidateId,
        participationIdentityId: input.candidate.participationIdentityId,
        memberId: input.candidate.memberId,
        appliedParticipationRevisionId: participationRevision.id,
        appliedResultCode: input.resultCode,
        appliedStatusCode:
          input.resultCode === 'allocated'
            ? 'pass'
            : input.resultCode === 'waitlisted'
              ? 'waitlisted'
              : 'not_selected',
        positionId: allocated ? input.positionId : null,
        populationIncluded: allocated,
        expectedIdentityCapacityReservationId: anchors?.sessionReservationId ?? null,
        activityPersonReservationId: anchors?.activityPersonReservationId ?? null,
        activityPersonBucketId: anchors?.activityPersonBucketId ?? null,
        sessionReservationId: anchors?.sessionReservationId ?? null,
        sessionBucketId: anchors?.sessionBucketId ?? null,
        positionReservationId: anchors?.positionReservationId ?? null,
        positionBucketId: anchors?.positionBucketId ?? null,
      },
    });
    await this.notifications.enqueueAllocationOutcome(tx, {
      channels: input.channels,
      allocationKey: input.batch.id,
      participationIdentityId: input.candidate.participationIdentityId,
      registrationId: input.candidate.registrationId,
      memberId: input.candidate.memberId,
      activityTitle: input.activity.title,
      resultCode: input.resultCode,
    });
  }

  private async reconcileRegistrationHeaders(
    tx: PrismaTx,
    registrationIds: ReadonlySet<string>,
  ): Promise<void> {
    for (const registrationId of [...registrationIds].sort(compareUtf8)) {
      const identities = await tx.activityParticipationIdentity.findMany({
        where: { registrationId },
        select: { currentStatusCode: true },
      });
      if (identities.length === 0)
        throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
      const statuses = identities.map((identity) => identity.currentStatusCode);
      const statusCode = statuses.some(
        (status) => status === 'pass' || status === 'attended' || status === 'settled',
      )
        ? 'pass'
        : statuses.some((status) => status === 'pending')
          ? 'pending'
          : statuses.some((status) => status === 'waitlisted')
            ? 'waitlisted'
            : 'reject';
      const updated = await tx.activityRegistration.updateMany({
        where: { id: registrationId, deletedAt: null },
        data: {
          statusCode,
          statusSummaryCode: statusCode === 'reject' ? 'not_selected' : 'active',
        },
      });
      if (updated.count !== 1)
        throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
  }

  private async assertAction(
    currentUser: CurrentUserPayload,
    action: string,
    activityId: string,
  ): Promise<void> {
    const decision = await this.authz.explain(currentUser, action, {
      type: 'activity',
      id: activityId,
    });
    if (decision.allow) return;
    if (decision.reason === 'resource_not_found' && (await this.rbac.can(currentUser, action))) {
      return;
    }
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }

  private async assertManagedResponsibility(
    tx: PrismaTx,
    activityId: string,
    currentUser: CurrentUserPayload,
  ): Promise<void> {
    if (currentUser.memberId === null) throw new BizException(BizCode.RBAC_FORBIDDEN);
    const assignment = await tx.activityResponsibilityAssignment.findFirst({
      where: {
        activityId,
        memberId: currentUser.memberId,
        status: 'active',
        canManageRegistrations: true,
      },
      select: { id: true },
    });
    if (assignment === null) throw new BizException(BizCode.RBAC_FORBIDDEN);
  }

  private async assertAppAdmissionStillLive(
    tx: PrismaTx,
    userId: string,
    memberId: string | null,
  ): Promise<void> {
    if (memberId === null) throw new BizException(BizCode.FORBIDDEN);
    const members = await tx.$queryRaw<
      Array<{ id: string; status: MemberStatus; deletedAt: Date | null }>
    >(
      Prisma.sql`
        SELECT "id", "status", "deletedAt" FROM "Member"
        WHERE "id" = ${memberId}
        FOR SHARE
      `,
    );
    const users = await tx.$queryRaw<
      Array<{ id: string; status: UserStatus; deletedAt: Date | null }>
    >(Prisma.sql`
      SELECT "id", "status", "deletedAt" FROM "User"
      WHERE "id" = ${userId}
        AND "memberId" = ${memberId}
      FOR SHARE
    `);
    if (
      members.length !== 1 ||
      members[0]?.deletedAt !== null ||
      members[0]?.status !== MemberStatus.ACTIVE ||
      users.length !== 1 ||
      users[0]?.deletedAt !== null ||
      users[0]?.status !== UserStatus.ACTIVE
    ) {
      throw new BizException(BizCode.FORBIDDEN);
    }
  }

  /**
   * 候补递补的**锁后**队员生命周期重验 —— 与 `promoteActivityWaitlist`(另一条候补出队循环)
   * 同款:先锁 Member 聚合,再从同一事务读 live 真相。软删行按 `member-lifecycle-lock` 的既有
   * 语义返 null(物理行锁住了,业务上视为不存在)。
   *
   * 返回布尔而不是抛异常,是刻意的:递补是**批量**动作,挂在取消 / 驳回主业务事务上。一个队首
   * 不合格只应让**这个名额**本轮空着(候选保持 waitlisted,等下一次释放或管理员安排),
   * 绝不能把已经成功的取消回滚掉。同循环里 `candidate === null` 与占名额失败也都是 `continue`。
   */
  private async promotionCandidateStillLive(tx: PrismaTx, memberId: string): Promise<boolean> {
    const member = await lockAndReadLiveMemberLifecycle(tx, memberId);
    return member !== null && member.status === MemberStatus.ACTIVE;
  }

  private async assertAllHistoricalBatchModes(
    tx: PrismaTx,
    activityId: string,
    modeCode: string,
  ): Promise<void> {
    const mismatch = await tx.activityAllocationBatch.findFirst({
      where: { activityId, modeCode: { not: modeCode } },
      select: { id: true },
    });
    if (mismatch !== null) throw new BizException(BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT);
  }

  private async assertNoUnvoidedTargetBatch(
    tx: PrismaTx,
    activityId: string,
    sessionId: string,
    positionId: string | null,
  ): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "ActivityAllocationBatch"
      WHERE "activityId" = ${activityId}
        AND "sessionId" = ${sessionId}
        AND "positionId" IS NOT DISTINCT FROM ${positionId}
        AND "statusCode" IN ('preparing', 'committed')
      FOR UPDATE
    `);
    if (rows.length !== 0) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
  }

  private async assertTargetShape(
    tx: PrismaTx,
    activityId: string,
    sessionId: string,
    positionId: string | null,
  ): Promise<void> {
    const sessions = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "ActivitySession"
      WHERE "id" = ${sessionId} AND "activityId" = ${activityId}
        AND "deletedAt" IS NULL AND "statusCode" = 'scheduled'
      FOR UPDATE
    `);
    if (sessions.length !== 1)
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    if (positionId !== null) {
      const positions = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id" FROM "ActivitySessionPosition"
        WHERE "id" = ${positionId} AND "activityId" = ${activityId}
          AND "sessionId" = ${sessionId} AND "deletedAt" IS NULL
        FOR UPDATE
      `);
      if (positions.length !== 1)
        throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
      return;
    }
  }

  private async lockCandidateSources(
    tx: PrismaTx,
    activityId: string,
    sessionId: string,
    identityIds?: readonly string[],
  ): Promise<CandidateSource[]> {
    if (identityIds?.length === 0) return [];
    const identityPredicate =
      identityIds === undefined
        ? Prisma.empty
        : Prisma.sql`AND i."id" IN (${Prisma.join(identityIds)})`;
    return tx.$queryRaw<CandidateSource[]>(Prisma.sql`
      SELECT
        i."id", i."activityId", i."memberId", i."sessionId", i."registrationId",
        i."currentRevision" AS "identityRevision", i."currentStatusCode" AS "identityStatusCode",
        i."currentPositionId", i."capacityReservationId", i."populationIncluded",
        i."version" AS "identityVersion",
        r."currentRevision" AS "registrationCurrentRevision",
        rr."id" AS "registrationRevisionId", rr."submittedAt" AS "acceptedAt",
        pr."id" AS "participationRevisionId", pr."statusCode" AS "participationRevisionStatusCode",
        pr."positionId" AS "participationRevisionPositionId",
        pr."waitlistRank" AS "participationRevisionWaitlistRank",
        pr."allocationBatchId" AS "participationRevisionAllocationBatchId", pr."preferenceSnapshot"
      FROM "ActivityParticipationIdentity" i
      INNER JOIN "ActivityRegistration" r ON r."id" = i."registrationId" AND r."deletedAt" IS NULL
      INNER JOIN "ActivityRegistrationRevision" rr
        ON rr."registrationId" = r."id" AND rr."revision" = r."currentRevision"
      INNER JOIN "ActivityParticipationRevision" pr
        ON pr."identityId" = i."id" AND pr."revision" = i."currentRevision"
      WHERE i."activityId" = ${activityId} AND i."sessionId" = ${sessionId}
      ${identityPredicate}
      ORDER BY i."id" ASC
      FOR UPDATE OF i, r, rr, pr
    `);
  }

  private async freezeQualification(input: {
    tx: PrismaTx;
    activity: LockedActivity;
    memberId: string;
    sessionId: string;
    positionId: string | null;
    modeCode: QualificationModeCode;
  }): Promise<FrozenQualification> {
    const evaluation = await this.qualificationEvaluator.evaluate({
      activity: input.activity,
      memberId: input.memberId,
      targets: [{ sessionId: input.sessionId, positionId: input.positionId }],
      tx: input.tx,
    });
    const ruleSets = await this.freezeRuleSets(input.tx, evaluation);
    return this.freezeTargetQualification(input, evaluation, ruleSets);
  }

  private async freezeCandidateQualification(input: {
    tx: PrismaTx;
    activity: LockedActivity;
    memberId: string;
    sessionId: string;
    positionId: string | null;
    preferenceSnapshot: Prisma.JsonValue | null;
    modeCode: QualificationModeCode;
  }): Promise<FrozenCandidateQualification> {
    const positions = initialPreferencePositions(input.preferenceSnapshot, input.positionId);
    if (input.positionId !== null || positions[0] === null) {
      const frozen = await this.freezeQualification(input);
      return {
        ...frozen,
        qualifiedPositions: frozen.aggregateResultCode === 'fail' ? [] : positions,
      };
    }

    const evaluation = await this.qualificationEvaluator.evaluate({
      activity: input.activity,
      memberId: input.memberId,
      targets: positions.map((positionId) => ({ sessionId: input.sessionId, positionId })),
      tx: input.tx,
    });
    const ruleSets = await this.freezeRuleSets(input.tx, evaluation);
    const preferences = positions.map((positionId) => ({
      positionId,
      qualification: this.freezeTargetQualification(
        { ...input, positionId },
        evaluation,
        ruleSets.filter(
          (ruleSet) => ruleSet.scope.positionId === null || ruleSet.scope.positionId === positionId,
        ),
      ),
    }));
    const qualified = preferences.filter(
      ({ qualification }) => qualification.aggregateResultCode !== 'fail',
    );
    // Rank by the first qualified preference. If it is full, only later qualified preferences may
    // receive a seat or be selected as the waitlist target.
    const preferred = (qualified[0] ?? preferences[0]).qualification;
    return {
      ...preferred,
      qualifiedPositions: qualified.map(({ positionId }) => positionId),
      qualificationSnapshotHash: sha256Canonical({
        version: 'allocation_session_preference_qualification/v1',
        preferences: preferences.map(
          ({ qualification }) => qualification.qualificationSnapshotHash,
        ),
      }),
      explanation: {
        ...preferred.explanation,
        preferences: preferences.map(({ qualification }) => qualification.explanation),
      },
    };
  }

  private freezeTargetQualification(
    input: {
      activity: LockedActivity;
      sessionId: string;
      positionId: string | null;
      modeCode: QualificationModeCode;
    },
    evaluation: ActivityQualificationEvaluation,
    ruleSets: AllocationQualificationRuleSetOutcome[],
  ): FrozenQualification {
    const projection = targetProjection(evaluation, input.sessionId, input.positionId);
    const seenRuleIds = new Set<string>();
    const warnings: number[] = [];
    for (const ruleSet of ruleSets) {
      for (const rule of ruleSet.rules) {
        if (seenRuleIds.has(rule.ruleId)) {
          throw new BizException(BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID);
        }
        seenRuleIds.add(rule.ruleId);
        if (rule.resultCode === 'warn') {
          if (
            rule.warnScore === null ||
            !Number.isInteger(rule.warnScore) ||
            rule.warnScore < 0 ||
            rule.warnScore > 100
          ) {
            throw new BizException(BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID);
          }
          warnings.push(rule.warnScore);
        }
      }
    }
    let penalty: number | null = null;
    let qualificationScore: string | null = null;
    if (input.modeCode === 'qualification_rank' && projection.resultCode !== 'fail') {
      penalty = warnings.reduce((sum, warning) => sum + warning, 0);
      qualificationScore = Math.max(0, 100 - penalty).toFixed(4);
    }
    const target = {
      activityId: input.activity.id,
      sessionId: input.sessionId,
      positionId: input.positionId,
    };
    const qualificationSnapshotHash = createQualificationSnapshotHash({
      algorithmVersionCode: ALLOCATION_ALGORITHM_VERSION,
      target,
      aggregateResultCode: projection.resultCode,
      penalty,
      qualificationScore,
      ruleSets,
    });
    return {
      aggregateResultCode: projection.resultCode,
      penalty,
      qualificationScore,
      qualificationSnapshotHash,
      explanation: {
        version: 'allocation_candidate_explanation/v1',
        target,
        aggregateResultCode: projection.resultCode,
        penalty,
        qualificationScore,
        ruleSets,
      },
    };
  }

  private async freezeRuleSets(
    tx: PrismaTx,
    evaluation: ActivityQualificationEvaluation,
  ): Promise<AllocationQualificationRuleSetOutcome[]> {
    const ids = evaluation.snapshotCandidates.flatMap((ruleSet) =>
      ruleSet.rules.map((rule) => rule.id),
    );
    const rows =
      ids.length === 0
        ? []
        : await tx.activityQualificationRule.findMany({
            where: { id: { in: ids } },
            select: { id: true, warnScore: true },
          });
    if (rows.length !== ids.length) {
      throw new BizException(BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID);
    }
    const scoreById = new Map(rows.map((row) => [row.id, row.warnScore]));
    return [...evaluation.snapshotCandidates]
      .sort((left, right) => compareUtf8(left.ruleSetVersionId, right.ruleSetVersionId))
      .map((ruleSet) => ({
        ruleSetVersionId: ruleSet.ruleSetVersionId,
        scope: { sessionId: ruleSet.scope.sessionId, positionId: ruleSet.scope.positionId },
        inputFactsHash: ruleSet.inputFactsHash,
        resultCode: ruleSet.resultCode,
        rules: [...ruleSet.rules]
          .sort((left, right) => compareUtf8(left.id, right.id))
          .map((rule) => ({
            ruleId: rule.id,
            resultCode: rule.resultCode,
            warnScore: scoreById.get(rule.id) ?? null,
          })),
      }));
  }

  private deriveLotterySeed(input: {
    activityId: string;
    allocationBatchId: string;
    algorithmVersionCode: string;
  }): string {
    const jwt = this.config.get<JwtConfig>('jwt');
    if (!jwt?.secret) throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    return deriveLotterySeed(jwt.secret, input);
  }

  private async findReplay(
    tx: PrismaTx,
    activityId: string,
    commandCode: AllocationCommandCode,
    operationKey: string,
    requestHash: string,
  ): Promise<AppActivityAllocationCommandReceiptDto | null> {
    const receipt = await tx.activityAllocationCommandReceipt.findFirst({
      where: { activityId, commandCode, operationKey },
      select: {
        requestHash: true,
        responseSchemaVersion: true,
        responseHash: true,
        responseReceipt: true,
        allocationBatchId: true,
      },
    });
    if (receipt === null) return null;
    if (receipt.requestHash !== requestHash) {
      throw new BizException(BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT);
    }
    const receiptBatchStatusCode = readReceiptBatchStatusCode({
      activityId,
      allocationBatchId: receipt.allocationBatchId,
      commandCode,
      responseHash: receipt.responseHash,
      responseSchemaVersion: receipt.responseSchemaVersion,
      responseReceipt: receipt.responseReceipt,
    });
    return {
      commandCode,
      responseHash: receipt.responseHash,
      batch: await this.loadBatchDto(
        tx,
        activityId,
        receipt.allocationBatchId,
        receiptBatchStatusCode,
      ),
    };
  }

  private async resolveReplayRace(
    activityId: string,
    commandCode: AllocationCommandCode,
    operationKey: string,
    requestHash: string,
  ): Promise<AppActivityAllocationCommandReceiptDto> {
    return this.prisma.$transaction(async (tx) => {
      const replay = await this.findReplay(tx, activityId, commandCode, operationKey, requestHash);
      if (replay) return replay;
      throw new BizException(BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT);
    });
  }

  private async writeReceipt(
    tx: PrismaTx,
    input: {
      activityId: string;
      allocationBatchId: string;
      commandCode: AllocationCommandCode;
      operationKey: string;
      requestHash: string;
      actorUserId: string;
      batchStatusCode: 'preparing' | 'committed' | 'voided';
    },
  ): Promise<AppActivityAllocationCommandReceiptDto> {
    const responseHash = createAllocationResponseHash(input);
    await tx.activityAllocationCommandReceipt.create({
      data: {
        activityId: input.activityId,
        allocationBatchId: input.allocationBatchId,
        commandCode: input.commandCode,
        operationKey: input.operationKey,
        requestHash: input.requestHash,
        responseSchemaVersion: RESPONSE_SCHEMA_VERSION,
        responseHash,
        responseReceipt: {
          activityId: input.activityId,
          allocationBatchId: input.allocationBatchId,
          commandCode: input.commandCode,
          batchStatusCode: input.batchStatusCode,
          responseSchemaVersion: RESPONSE_SCHEMA_VERSION,
          responseHash,
        },
        actorUserId: input.actorUserId,
      },
    });
    return {
      commandCode: input.commandCode,
      responseHash,
      batch: await this.loadBatchDto(tx, input.activityId, input.allocationBatchId),
    };
  }

  private async loadBatchDto(
    tx: PrismaTx,
    activityId: string,
    batchId: string,
    receiptBatchStatusCode?: ReceiptBatchStatusCode,
  ): Promise<AppActivityAllocationBatchDto> {
    const batch = await tx.activityAllocationBatch.findFirst({
      where: { id: batchId, activityId },
      select: {
        id: true,
        activityId: true,
        sessionId: true,
        positionId: true,
        modeCode: true,
        statusCode: true,
        algorithmVersionCode: true,
        randomSeedReveal: true,
        committedAt: true,
        voidReason: true,
        voidedAt: true,
        candidates: {
          select: {
            participationIdentityId: true,
            registrationId: true,
            acceptedAt: true,
            qualificationScore: true,
            explanation: true,
            lotteryOrder: true,
            resultCode: true,
            waitlistRank: true,
            waitlistPositionId: true,
          },
          orderBy: { participationIdentityId: 'asc' },
        },
      },
    });
    if (batch === null) throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    const isPrepareReceipt = receiptBatchStatusCode === 'preparing';
    const statusCode = receiptBatchStatusCode ?? batch.statusCode;
    return {
      batchId: batch.id,
      activityId: batch.activityId,
      sessionId: batch.sessionId,
      positionId: batch.positionId,
      modeCode: batch.modeCode,
      statusCode,
      algorithmVersionCode: batch.algorithmVersionCode,
      randomSeedReveal: statusCode === 'committed' ? batch.randomSeedReveal : null,
      committedAt: isPrepareReceipt ? null : batch.committedAt,
      voidReason: statusCode === 'voided' ? batch.voidReason : null,
      voidedAt: statusCode === 'voided' ? batch.voidedAt : null,
      candidates: [...batch.candidates]
        .sort((left, right) =>
          compareUtf8(left.participationIdentityId, right.participationIdentityId),
        )
        .map((candidate) => ({
          participationIdentityId: candidate.participationIdentityId,
          registrationId: candidate.registrationId,
          acceptedAt: candidate.acceptedAt,
          qualificationScore: decimalString(candidate.qualificationScore),
          qualificationResultCode: candidateQualificationResult(candidate.explanation),
          lotteryOrder: isPrepareReceipt ? null : candidate.lotteryOrder,
          resultCode: isPrepareReceipt ? null : candidate.resultCode,
          waitlistRank: isPrepareReceipt ? null : candidate.waitlistRank,
          waitlistPositionId: isPrepareReceipt ? null : candidate.waitlistPositionId,
        })),
    };
  }
}
