import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import {
  loadActiveUserIdentityInTx,
  lockUserMemberIdentityInTx,
} from '../users/user-active-identity.query';
import { lockActivity } from './activity-publish-review-access';
import { ActivityPublishReviewAuditRecorder } from './activity-publish-review-audit-recorder';
import { ActivityPublishReviewStateMachine } from './activity-publish-review-state-machine';
import {
  type OwnedReview,
  type PendingReviewPageRow,
  type WithdrawalTarget,
  ownedReviewQuery,
  pendingReviewsQuery,
} from './my-activity-publish-review.query';

const notFound = BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND;

@Injectable()
export class MyActivityPublishReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: AppIdentityResolver,
    private readonly stateMachine: ActivityPublishReviewStateMachine,
    private readonly audit: ActivityPublishReviewAuditRecorder,
  ) {}

  private async currentIdentity(tx: Prisma.TransactionClient, user: CurrentUserPayload) {
    const current = await loadActiveUserIdentityInTx(tx, user.id);
    if (!current) throw new BizException(BizCode.UNAUTHORIZED);
    const access = await this.identity.resolve(current, tx);
    // The JWT guard already authenticated this request. Administrative revocation advances
    // this existing marker under the User lock, even if the account is re-enabled meanwhile.
    const security = await tx.userLoginSecurity.findUnique({
      where: { userId: current.id },
      select: { loginValidFrom: true, phoneChangeHold: true },
    });
    if (security?.phoneChangeHold) throw new BizException(BizCode.UNAUTHORIZED);
    if (
      !access.canUseApp ||
      !user.memberId ||
      current.memberId !== user.memberId ||
      current.role !== user.role
    ) {
      throw new BizException(BizCode.FORBIDDEN);
    }
    return {
      userId: current.id,
      memberId: user.memberId,
      loginValidFrom: security?.loginValidFrom?.getTime() ?? null,
    };
  }

  pending(query: PaginationQueryDto, user: CurrentUserPayload) {
    return this.prisma.$transaction(
      async (tx) => {
        const actor = await this.currentIdentity(tx, user);
        const rows = await tx.$queryRaw<PendingReviewPageRow[]>(pendingReviewsQuery(actor, query));
        const items = rows.flatMap((row) =>
          row.id === null
            ? []
            : [
                {
                  id: row.id,
                  activityId: row.activityId,
                  requestType: row.requestType,
                  requestVersion: row.requestVersion,
                  submittedAt: row.submittedAt,
                  title: row.title?.trim() ? row.title : null,
                },
              ],
        );
        return { items, total: rows[0].total, page: query.page, pageSize: query.pageSize };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  withdraw(target: WithdrawalTarget, user: CurrentUserPayload, auditMeta: AuditMeta) {
    const { activityId, reviewId } = target;
    return this.prisma.$transaction(async (tx) => {
      const initial = await this.currentIdentity(tx, user);
      try {
        await lockActivity(activityId, tx);
      } catch (error) {
        if (error instanceof BizException && error.biz === BizCode.ACTIVITY_NOT_FOUND) {
          throw new BizException(notFound);
        }
        throw error;
      }
      // Lock exactly this activity's request. Never resolve a newer pending request by activity.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "activity_publish_reviews"
        WHERE "activityId" = ${activityId} AND id = ${reviewId} AND "submittedByUserId" = ${user.id}
        FOR UPDATE
      `;
      if (!locked.length) throw new BizException(notFound);
      await lockUserMemberIdentityInTx(tx, {
        actorUserId: initial.userId,
        actorMemberId: initial.memberId,
      });
      const actor = await this.currentIdentity(tx, user);
      if (initial.loginValidFrom !== actor.loginValidFrom) {
        throw new BizException(BizCode.UNAUTHORIZED);
      }
      const [review] = await tx.$queryRaw<OwnedReview[]>(ownedReviewQuery(actor, target));
      if (!review) throw new BizException(notFound);

      const decision = this.stateMachine.decide('withdraw', review.status);
      if (!decision.allowed) throw new BizException(decision.biz);
      const { requestType, requestVersion } = review;
      const updated = await tx.activityPublishReview.updateMany({
        where: {
          id: reviewId,
          activityId,
          requestType,
          requestVersion,
          submittedByUserId: actor.userId,
          status: 'pending',
          directPublish: false,
        },
        data: { status: decision.nextStatus },
      });
      if (updated.count !== 1) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID);
      }
      await this.audit.log({
        activityId,
        reviewId,
        requestType,
        requestVersion,
        operation: 'publish-review-withdraw',
        actorUserId: actor.userId,
        actorRoleSnap: user.role,
        directPublish: false,
        auditMeta,
        tx,
      });
      return {
        id: reviewId,
        activityId,
        requestType,
        requestVersion,
        status: 'withdrawn' as const,
      };
    });
  }
}
