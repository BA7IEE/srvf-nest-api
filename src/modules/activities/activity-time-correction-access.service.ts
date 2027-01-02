import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma, Role } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { AuthzService } from '../authz/authz.service';
import { getActivityOrganizationEligibility } from '../organizations/organization-publish-readiness.primitive';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import {
  assertAttendanceReviewerInTx,
  lockAttendanceReviewerIdentityInTx,
} from './attendance-review-eligibility';
import { ActivityTimeSettlementAccessService } from './activity-time-settlement-access.service';
import { ActivityResponsibilityPolicy } from './activity-responsibility-policy';
import { requiresTwoCorrectionReviews } from './correction-review-separation';
import { HumanCorrectionItemAuthority } from './human-correction-item-authority';

export async function lockCorrectionIdentity(
  tx: Prisma.TransactionClient,
  actor: CurrentUserPayload,
  authority?: HumanCorrectionItemAuthority,
) {
  if (!authority?.hasConnectionBinding) return lockAttendanceReviewerIdentityInTx(tx, actor);
  if (!actor.memberId) throw new BizException(BizCode.RBAC_FORBIDDEN);
  const locked = await authority.lockReviewerInTx(tx, actor.id, actor.memberId);
  if (locked === 'account-unavailable') throw new BizException(BizCode.UNAUTHORIZED);
  if (locked !== true) throw new BizException(BizCode.RBAC_FORBIDDEN);
}

export type CorrectionStage = 'first' | 'final';
const REVIEW = {
  first: 'activity.settlement-first-review.record',
  final: 'activity.settlement-final-review.record',
} as const;

// 只在判权时排除超管自动放行，审核步骤和审计保留真实身份。
function explicitReviewer(actor: CurrentUserPayload): CurrentUserPayload {
  return actor.role === Role.SUPER_ADMIN ? { ...actor, role: Role.USER } : actor;
}

/**
 * D7-2 Human access boundary.  It is intentionally separate from the legacy
 * internal correction entry: an HTTP caller never becomes trusted merely by
 * reaching a correction service method.
 */
@Injectable()
export class ActivityTimeCorrectionAccessService {
  constructor(
    private readonly settlementAccess: ActivityTimeSettlementAccessService,
    private readonly identities: AppIdentityResolver,
    private readonly authz: AuthzService,
    private readonly responsibility: ActivityResponsibilityPolicy,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly items?: HumanCorrectionItemAuthority,
  ) {}

  /** 负责人保留原组合权限。仅完结后，指定审核员可用精确版本上的资格发起。 */
  async authorizeSubmission(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
    schemaVersion: number,
    completedBaseId?: string,
  ): Promise<CurrentUserPayload> {
    // The Human surface accepts only the two fact-correction versions.  Do not
    // rely on an upstream parser alone: an unknown number must never fall into
    // the legacy branch and silently avoid V3's allocation-recognition grant.
    if (schemaVersion !== 2 && schemaVersion !== 3)
      throw new BizException(BizCode.CORRECTION_CHANGE_SET_INVALID);
    let owner;
    try {
      owner = await this.settlementAccess.authorize(
        tx,
        user,
        activityId,
        'submit',
        undefined,
        'correction',
      );
    } catch (error) {
      if (
        !completedBaseId ||
        !(error instanceof BizException) ||
        error.biz !== BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE
      )
        throw error;
      const actor = await this.authorizeReviewer(
        tx,
        user,
        activityId,
        completedBaseId,
        'either',
        true,
      );
      if (schemaVersion === 3) {
        // 指定审核不隐含分摊权，仍需本人显式组织授权。
        const code = 'activity.time-allocation.recognize';
        const reviewer = explicitReviewer(actor);
        const scope = await this.authz.getExplicitVisibleOrganizationScope(reviewer, code, tx);
        const activity = await tx.activity.findFirst({
          where: { id: activityId, deletedAt: null },
          select: { organizationId: true },
        });
        if (
          !activity ||
          !scope.hasPermission ||
          (!scope.global && !scope.organizationIds.includes(activity.organizationId)) ||
          !(await this.authz.can(reviewer, code, { type: 'activity', id: activityId }, tx))
        )
          throw new BizException(BizCode.RBAC_FORBIDDEN);
      }
      return actor;
    }
    if (schemaVersion === 3)
      await this.settlementAccess.authorize(
        tx,
        owner.actor,
        activityId,
        'allocate',
        undefined,
        'correction',
      );
    return owner.actor;
  }

  async authorizeReview(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
    baseSettlementVersionId: string,
    stage: CorrectionStage | 'either' = 'either',
  ): Promise<CurrentUserPayload> {
    return this.authorizeReviewer(tx, user, activityId, baseSettlementVersionId, stage);
  }

  /** Prepare remains distinct from review but has the same final-review qualification. */
  async authorizePrepare(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
    baseSettlementVersionId: string,
  ): Promise<CurrentUserPayload> {
    return this.authorizeReviewer(tx, user, activityId, baseSettlementVersionId, 'final');
  }

  /** Commit and every replay re-run the same current qualification. */
  async authorizeCommit(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
    baseSettlementVersionId: string,
  ): Promise<CurrentUserPayload> {
    return this.authorizeReviewer(tx, user, activityId, baseSettlementVersionId, 'final');
  }

  /**
   * Read keeps the existing reviewed-version visibility contract.  Detail
   * masking is decided by the query service with the locked request row.
   */
  async authorizeRead(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
    baseSettlementVersionId: string,
  ): Promise<CurrentUserPayload> {
    return (
      await this.settlementAccess.authorize(
        tx,
        user,
        activityId,
        'read',
        baseSettlementVersionId,
        'correction',
      )
    ).actor;
  }

  /**
   * A list can be broad only for the current owner.  A reviewer supplies one
   * exact base version, so list filtering remains a single bounded query
   * rather than an unsafe per-row authorization loop.
   */
  async authorizeListRead(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
    baseSettlementVersionId?: string,
  ): Promise<{ actor: CurrentUserPayload; baseSettlementVersionId: string | null }> {
    const context = await this.settlementAccess.authorize(
      tx,
      user,
      activityId,
      'read',
      baseSettlementVersionId,
      'correction',
    );
    try {
      await this.responsibility.assertOwner(tx, activityId, context.actor);
      return { actor: context.actor, baseSettlementVersionId: baseSettlementVersionId ?? null };
    } catch (error) {
      if (!(error instanceof BizException)) throw error;
      if (!baseSettlementVersionId)
        throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);
      return { actor: context.actor, baseSettlementVersionId };
    }
  }

  async canReadTargetLabel(
    tx: Prisma.TransactionClient,
    actor: CurrentUserPayload,
    activityId: string,
  ) {
    return await this.authz.can(
      actor,
      'attendance.read.sheet',
      { type: 'activity', id: activityId },
      tx,
    );
  }

  private async authorizeReviewer(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
    baseSettlementVersionId: string,
    stage: CorrectionStage | 'either',
    completedOnly = false,
  ): Promise<CurrentUserPayload> {
    const actor = await loadActiveUserIdentityInTx(tx, user.id);
    if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
    if (!(await this.identities.resolve(actor, tx)).canUseApp)
      throw new BizException(BizCode.FORBIDDEN);

    const activity = await tx.activity.findFirst({
      where: { id: activityId, deletedAt: null },
      select: { organizationId: true, statusCode: true },
    });
    if (
      !activity ||
      (await getActivityOrganizationEligibility(tx, activity.organizationId)) !== 'eligible'
    )
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);

    const version = await tx.attendanceSettlementVersion.findFirst({
      where: { id: baseSettlementVersionId, settlementRun: { activityId } },
      select: { id: true },
    });
    if (!version) throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);

    const completed = requiresTwoCorrectionReviews(activity.statusCode);
    if (!completed && (completedOnly || stage === 'first'))
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    let current = actor;
    if (completed) {
      if (!actor.memberId || actor.memberId !== user.memberId)
        throw new BizException(BizCode.RBAC_FORBIDDEN);
      await lockCorrectionIdentity(tx, actor, this.items);
      const locked = await loadActiveUserIdentityInTx(tx, user.id);
      if (
        !locked ||
        locked.memberId !== actor.memberId ||
        !(await this.identities.resolve(locked, tx)).canUseApp
      )
        throw new BizException(BizCode.RBAC_FORBIDDEN);
      const department = this.config?.get<string | null>('app.attendance.reviewOrganizationId');
      if (this.items?.hasConnectionBinding) {
        if (!department || !(await this.items.currentPrimaryInTx(tx, actor.memberId, department)))
          throw new BizException(BizCode.RBAC_FORBIDDEN);
      } else {
        await assertAttendanceReviewerInTx(tx, locked, department);
      }
      current = locked;
    }
    const reviewer = completed ? explicitReviewer(current) : current;
    const candidates: CorrectionStage[] =
      stage === 'either' ? (completed ? ['first', 'final'] : ['final']) : [stage];
    for (const candidate of candidates) {
      // 核岗可能等锁。锁前的全局范围与锁后仅覆盖该版本的权限不能拼成终审权。
      const permission = REVIEW[candidate];
      const scope = await this.authz.getExplicitVisibleOrganizationScope(reviewer, permission, tx);
      if (
        !scope.hasPermission ||
        (!scope.global &&
          (candidate === 'final' || !scope.organizationIds.includes(activity.organizationId)))
      )
        continue;
      if (
        await this.authz.can(
          reviewer,
          permission,
          { type: 'attendance_settlement_version', id: version.id },
          tx,
        )
      )
        return current;
    }
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }
}
