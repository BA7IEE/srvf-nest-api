import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../database/prisma.service';
import { ActivityPublishReadinessService } from './activity-publish-readiness.service';
import { ActivityTimePolicySelectionAccess } from './activity-time-policy-selection-access';

const TIME_ISSUES = new Set([
  'TIME_POLICY_UNREPRESENTABLE',
  'TIME_POLICY_TARGET_INVALID',
  'TIME_POLICY_REFERENCE_UNAVAILABLE',
  'TIME_POLICY_COVERAGE_INCOMPLETE',
]);

@Injectable()
export class ActivityTimePolicyReadinessQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ActivityTimePolicySelectionAccess,
    private readonly readiness: ActivityPublishReadinessService,
  ) {}

  /** Current draft selection only; never reinterprets snapshots from historical check-ins. */
  async get(activityId: string, user: CurrentUserPayload) {
    const checkedAt = new Date();
    const result = await this.prisma.$transaction(
      async (tx) => {
        await this.access.authorize(tx, user, 'app', activityId, 'activity.time-policy.read');
        const activity = await tx.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: { timePolicySelectionRevision: true },
        });
        const readiness = await this.readiness.evaluateWithinTransaction(tx, activityId, checkedAt);
        await this.access.authorize(tx, user, 'app', activityId, 'activity.time-policy.read');
        return {
          revision: activity.timePolicySelectionRevision,
          checkedAt,
          issueCodes: readiness.blockers
            .filter((issue) => TIME_ISSUES.has(issue.code))
            .map((issue) => issue.code),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    // A fresh read catches permission or responsibility revocation during the snapshot read.
    await this.prisma.$transaction((tx) =>
      this.access.authorize(tx, user, 'app', activityId, 'activity.time-policy.read'),
    );
    return result;
  }
}
