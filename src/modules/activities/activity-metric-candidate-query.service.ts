import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { ActivityOutcomeAccessService } from './activity-outcome-access.service';
import { parseMetricCandidateReceipt } from './activity-metric-candidate-command';
import { ActivityMetricCandidateSourceQuery } from './activity-metric-candidate-source.query';
import { presentMetricCandidate } from './activity-metric-candidate-presenter';
import { replayRetainedMetricCandidate } from './activity-metric-candidate-replay';
import { assertMetricSelectionReference } from './activity-metric-selection';
import { metricDefinitionDocument } from './activity-metric-presenter';
import { resolveActivityMetricRuleBinding } from './activity-metric-rule';
import type { AppActivityMetricCandidateDirectoryDto } from './dto/app/app-activity-metric-candidate.dto';

const PAGE_SIZE = 20;

@Injectable()
export class ActivityMetricCandidateQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ActivityOutcomeAccessService,
    private readonly source: ActivityMetricCandidateSourceQuery,
  ) {}

  async list(
    activityId: string,
    beforeRevision: number | undefined,
    user: CurrentUserPayload,
  ): Promise<AppActivityMetricCandidateDirectoryDto> {
    return this.prisma.$transaction(
      async (tx) => {
        const { activity } = await this.access.authorize(
          tx,
          user,
          activityId,
          'activity.outcome.read',
        );
        const rows = await tx.activityMetricCandidate.findMany({
          where: {
            activityId,
            ...(beforeRevision === undefined ? {} : { candidateRevision: { lt: beforeRevision } }),
          },
          orderBy: { candidateRevision: 'desc' },
          select: { id: true, candidateRevision: true, createdAt: true },
          take: PAGE_SIZE + 1,
        });
        const latest =
          beforeRevision === undefined
            ? rows[0]
            : await tx.activityMetricCandidate.findFirst({
                where: { activityId },
                orderBy: { candidateRevision: 'desc' },
                select: { candidateRevision: true },
              });
        const outcome = await tx.activityOutcomeRevision.findFirst({
          where: { activityId },
          orderBy: { revision: 'desc' },
          select: { revision: true },
        });
        const directory: AppActivityMetricCandidateDirectoryDto = {
          latestCandidateRevision: latest?.candidateRevision ?? 0,
          latestOutcomeRevision: outcome?.revision ?? 0,
          calculationStatus: 'read_only',
          rules: [],
          candidates: rows.slice(0, PAGE_SIZE).map((row) => ({
            candidateId: row.id,
            revision: row.candidateRevision,
            createdAt: row.createdAt.toISOString(),
          })),
          ...(rows.length > PAGE_SIZE
            ? { nextBeforeRevision: rows[PAGE_SIZE - 1].candidateRevision }
            : {}),
        };
        if (!['draft', 'published', 'completed', 'terminated'].includes(activity.statusCode))
          return directory;
        try {
          await this.access.authorize(tx, user, activityId, 'activity.outcome.calculate');
        } catch (error) {
          if (
            error instanceof BizException &&
            error.biz.code === BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE.code
          )
            return directory;
          throw error;
        }
        if (activity.metricRequirementCode !== 'required') {
          directory.calculationStatus =
            activity.metricRequirementCode === 'not_required' ? 'not_required' : 'unconfigured';
          return directory;
        }
        directory.calculationStatus = 'set_unavailable';
        if (!activity.selectedMetricSetVersionId || !activity.selectedMetricSetDefinitionHash)
          return directory;
        const set = await tx.activityMetricSetVersion.findUnique({
          where: { id: activity.selectedMetricSetVersionId },
          include: {
            items: {
              include: {
                metricDefinition: { include: { ruleBindings: { orderBy: { id: 'asc' } } } },
              },
              take: 101,
              orderBy: { sortOrder: 'asc' },
            },
          },
        });
        if (!set || !set.items.length || set.items.length > 100) return directory;
        try {
          assertMetricSelectionReference(
            {
              metricRequirementCode: 'required',
              metricSetPointer: {
                id: set.id,
                code: set.code,
                version: set.version,
                schemaVersion: 1,
                definitionHash: activity.selectedMetricSetDefinitionHash,
              },
            },
            set,
          );
        } catch (error) {
          if (error instanceof TypeError) return directory;
          throw error;
        }
        for (const { metricDefinition: definition } of set.items) {
          for (const binding of definition.ruleBindings) {
            try {
              const expected = resolveActivityMetricRuleBinding(
                definition.id,
                metricDefinitionDocument(definition),
                binding.definitionHash,
                binding.ruleCode,
                binding.evaluatorVersion,
              );
              if (
                expected.bindingHash !== binding.bindingHash ||
                expected.ruleDigest !== binding.ruleDigest ||
                expected.unitCode !== binding.unitCode ||
                expected.scale !== binding.scale
              )
                continue;
              directory.rules.push({
                bindingId: binding.id,
                metricDefinitionId: definition.id,
                name: definition.name,
                ruleCode: expected.ruleCode,
              });
            } catch (error) {
              if (!(error instanceof TypeError)) throw error;
            }
          }
        }
        directory.calculationStatus = directory.rules.length ? 'ready' : 'no_rules';
        directory.metricSetVersionId = set.id;
        directory.metricSetDefinitionHash = set.definitionHash;
        return directory;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async get(activityId: string, candidateId: string, user: CurrentUserPayload) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.access.authorize(tx, user, activityId, 'activity.outcome.read');
        await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${activityId} AND "deletedAt" IS NULL FOR UPDATE`;
        const context = await this.access.authorize(tx, user, activityId, 'activity.outcome.read');
        const candidate = await tx.activityMetricCandidate.findFirst({
          where: { id: candidateId, activityId },
          include: {
            metricSetVersion: { select: { statusCode: true } },
            values: {
              take: 101,
              orderBy: { definitionId: 'asc' },
              include: { binding: { include: { definition: true } } },
            },
            sources: { take: 10001, orderBy: { ordinal: 'asc' } },
          },
        });
        if (!candidate)
          throw new BizException(BizCode.ACTIVITY_METRIC_CANDIDATE_REFERENCE_UNAVAILABLE);
        const creation = parseMetricCandidateReceipt(
          {
            schemaVersion: 1,
            candidateId,
            activityId,
            revision: candidate.candidateRevision,
            metricSetVersionId: candidate.metricSetVersionId,
            metricSetDefinitionHash: candidate.metricSetDefinitionHash,
            createdStatusCode: 'candidate',
            sourceCode: 'system',
            valueCount: candidate.valueCount,
            sourceCount: candidate.sourceCount,
            createdAt: candidate.createdAt.toISOString(),
          },
          activityId,
          candidateId,
        );
        const { values, reproducible } = replayRetainedMetricCandidate(candidate);
        let freshness: 'fresh' | 'stale' | 'unavailable' = 'unavailable';
        if (reproducible) {
          const latestOutcome = await tx.activityOutcomeRevision.findFirst({
            where: { activityId },
            orderBy: { revision: 'desc' },
            select: { revision: true },
          });
          if (
            context.activity.metricRequirementCode !== 'required' ||
            context.activity.selectedMetricSetVersionId !== candidate.metricSetVersionId ||
            context.activity.selectedMetricSetDefinitionHash !==
              candidate.metricSetDefinitionHash ||
            (latestOutcome?.revision ?? 0) !== candidate.expectedOutcomeRevision ||
            candidate.metricSetVersion.statusCode !== 'active' ||
            candidate.values.some((row) => row.binding.definition.statusCode !== 'active')
          ) {
            freshness = 'stale';
          } else {
            try {
              const current = await this.source.readTrusted(tx, activityId);
              freshness = current.sourceDigest === candidate.sourceDigest ? 'fresh' : 'stale';
            } catch (error) {
              if (
                !(error instanceof BizException) ||
                ![
                  BizCode.ACTIVITY_METRIC_SOURCE_UNAVAILABLE.code,
                  BizCode.ACTIVITY_METRIC_SOURCE_INCOMPLETE.code,
                  BizCode.ACTIVITY_METRIC_SOURCE_LIMIT_EXCEEDED.code,
                ].some((code) => code === error.biz.code)
              )
                throw error;
            }
          }
        }
        return presentMetricCandidate(creation, freshness, reproducible, values);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30000 },
    );
  }
}
