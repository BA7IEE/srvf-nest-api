import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { AuthzService } from '../authz/authz.service';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { getActivityOrganizationEligibility } from '../organizations/organization-publish-readiness.primitive';
import { ActivityResponsibilityPolicy } from './activity-responsibility-policy';
import { isOutcomeFinalizable } from './activity-outcome-finalization-policy';

export type ActivityOutcomePermission =
  | 'activity.outcome.record'
  | 'activity.outcome.read'
  | 'activity.outcome.confirm'
  | 'activity.outcome.correct'
  | 'activity.outcome.calculate';

@Injectable()
export class ActivityOutcomeAccessService {
  constructor(
    private readonly identities: AppIdentityResolver,
    private readonly authz: AuthzService,
    private readonly responsibility: ActivityResponsibilityPolicy,
  ) {}

  /** Activity-owned evidence uses the current owner, even after handover or completion. */
  async assertEvidenceUpload(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
  ): Promise<void> {
    const formal = await tx.activityOutcomeRevision.findFirst({
      where: { activityId, statusCode: 'confirmed' },
      select: { id: true },
    });
    const { activity } = await this.authorize(
      tx,
      user,
      activityId,
      formal ? 'activity.outcome.correct' : 'activity.outcome.record',
    );
    if (
      (!isOutcomeFinalizable(activity.statusCode) &&
        (formal || activity.statusCode !== 'published')) ||
      activity.metricRequirementCode !== 'required' ||
      !activity.selectedMetricSetVersionId ||
      !activity.selectedMetricSetDefinitionHash
    )
      throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
  }

  /** Call again after every lock wait; never accepts a previously-authorized actor as evidence. */
  async authorize(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    activityId: string,
    permission: ActivityOutcomePermission,
  ) {
    const actor = await loadActiveUserIdentityInTx(tx, user.id);
    if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
    if (!(await this.identities.resolve(actor, tx)).canUseApp)
      throw new BizException(BizCode.FORBIDDEN);
    const activity = await tx.activity.findFirst({ where: { id: activityId, deletedAt: null } });
    if (!activity) throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
    const scope = await this.authz.getExplicitVisibleOrganizationScope(actor, permission, tx);
    if (
      !scope.hasPermission ||
      (!scope.global && !scope.organizationIds.includes(activity.organizationId)) ||
      !(await this.authz.can(actor, permission, { type: 'activity', id: activityId }, tx)) ||
      (await getActivityOrganizationEligibility(tx, activity.organizationId)) !== 'eligible'
    )
      throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
    const responsibilityStatus =
      activity.statusCode === 'archived' ? activity.archivedFromStatusCode : activity.statusCode;
    if (responsibilityStatus === 'draft') {
      if (!actor.memberId || actor.memberId !== activity.initiatorMemberId)
        throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
    } else {
      try {
        await this.responsibility.assertOwner(tx, activityId, actor);
      } catch (error) {
        if (error instanceof BizException)
          throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
        throw error;
      }
    }
    return { actor, activity };
  }
}
