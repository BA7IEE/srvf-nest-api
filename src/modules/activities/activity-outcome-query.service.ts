import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { metricDefinitionDocument } from './activity-metric-presenter';
import { assertMetricSelectionReference } from './activity-metric-selection';
import { ActivityOutcomeAccessService } from './activity-outcome-access.service';
import { nextActivityOutcomeRevision } from './activity-outcome-policy';
import {
  presentActivityOutcomeDetail,
  presentActivityOutcomeSummary,
} from './activity-outcome-presenter';

@Injectable()
export class ActivityOutcomeQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ActivityOutcomeAccessService,
  ) {}

  async list(activityId: string, query: PaginationQueryDto, user: CurrentUserPayload) {
    const { page, pageSize } = query;
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      !Number.isSafeInteger((page - 1) * pageSize)
    )
      throw new BizException(BizCode.BAD_REQUEST);
    return this.prisma.$transaction(
      async (tx) => {
        await this.access.authorize(tx, user, activityId, 'activity.outcome.read');
        const where = { activityId };
        const total = await tx.activityOutcomeRevision.count({ where });
        const rows = await tx.activityOutcomeRevision.findMany({
          where,
          orderBy: { revision: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        });
        await this.access.authorize(tx, user, activityId, 'activity.outcome.read');
        return { items: rows.map(presentActivityOutcomeSummary), total, page, pageSize };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async entryContext(activityId: string, user: CurrentUserPayload) {
    return this.prisma.$transaction(async (tx) => {
      const { activity } = await this.access.authorize(
        tx,
        user,
        activityId,
        'activity.outcome.record',
      );
      const { selectedMetricSetVersionId, selectedMetricSetDefinitionHash } = activity;
      if (
        activity.metricRequirementCode !== 'required' ||
        !selectedMetricSetVersionId ||
        !selectedMetricSetDefinitionHash
      ) {
        throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
      }

      const latest = await tx.activityOutcomeRevision.findFirst({
        where: { activityId },
        orderBy: { revision: 'desc' },
        select: { id: true, revision: true, statusCode: true },
      });
      const expectedRevision = latest?.revision ?? 0;
      const set = await tx.activityMetricSetVersion.findFirst({
        where: { id: selectedMetricSetVersionId },
        include: {
          items: { take: 101, orderBy: { sortOrder: 'asc' }, include: { metricDefinition: true } },
        },
      });
      const { activity: current } = await this.access.authorize(
        tx,
        user,
        activityId,
        'activity.outcome.record',
      );
      if (
        current.metricRequirementCode !== 'required' ||
        current.selectedMetricSetVersionId !== selectedMetricSetVersionId ||
        current.selectedMetricSetDefinitionHash !== selectedMetricSetDefinitionHash
      ) {
        throw new BizException(BizCode.ACTIVITY_OUTCOME_STALE);
      }
      nextActivityOutcomeRevision(current.statusCode, expectedRevision, latest);
      if (!set || set.items.length > 100) {
        throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
      }
      try {
        assertMetricSelectionReference(
          {
            metricRequirementCode: 'required',
            metricSetPointer: {
              id: selectedMetricSetVersionId,
              code: set.code,
              version: set.version,
              schemaVersion: 1,
              definitionHash: selectedMetricSetDefinitionHash,
            },
          },
          set,
        );
        const definitions = set.items.flatMap((item) => {
          const definition = metricDefinitionDocument(item.metricDefinition);
          if (definition.configuration.kindCode === 'short_text') {
            if (item.required) throw new TypeError('required outcome kind is unavailable');
            return [];
          }
          return [
            { metricDefinitionId: item.metricDefinitionId, definition, required: item.required },
          ];
        });
        return {
          metricSetVersionId: selectedMetricSetVersionId,
          metricSetDefinitionHash: selectedMetricSetDefinitionHash,
          expectedRevision,
          definitions,
        };
      } catch (error) {
        if (error instanceof TypeError)
          throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
        throw error;
      }
    });
  }

  async get(activityId: string, outcomeRevisionId: string, user: CurrentUserPayload) {
    return this.prisma.$transaction(async (tx) => {
      await this.access.authorize(tx, user, activityId, 'activity.outcome.read');
      const row = await tx.activityOutcomeRevision.findFirst({
        where: { id: outcomeRevisionId, activityId },
        include: {
          metricSetVersion: {
            include: { items: { take: 101, include: { metricDefinition: true } } },
          },
          values: { take: 101, include: { evidence: { take: 21, orderBy: { sortOrder: 'asc' } } } },
        },
      });
      if (!row) throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
      await this.access.authorize(tx, user, activityId, 'activity.outcome.read');
      try {
        return presentActivityOutcomeDetail(row);
      } catch (error) {
        if (error instanceof TypeError)
          throw new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE);
        throw error;
      }
    });
  }
}
