import { readFrozenReviewMetrics } from './activity-review-metrics';
import { verifiedSubmissionIds } from './activity-publish-review-visibility';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import { ActivityTypeReferenceQueryService } from '../dictionaries/activity-type-reference-query.service';
import {
  AdminActivityPublishReviewReadResponseDto,
  ListActivityPublishReviewsQueryDto,
} from './activity-publish-review.dto';
import {
  ActivityPublishReviewPresenter,
  closedInitialStatuses,
  historicalOrganization,
  activityPublishReviewViewSelect,
} from './activity-publish-review-presenter';
import { parseActivityPublishProposalV7MetricFields } from './activity-publish-proposal-v7';
import { parseActivityPublishProposalV8TimePolicyFields } from './activity-publish-proposal-v8';
import { parseActivityPublishProposalV9ContributionPolicyFields } from './activity-publish-proposal-v9';

const adminReviewReadSelect = {
  ...activityPublishReviewViewSelect,
  activity: {
    select: {
      ...activityPublishReviewViewSelect.activity.select,
      organization: { select: { name: true } },
    },
  },
  submittedBy: { select: { nickname: true, member: { select: { id: true, realName: true } } } },
} as const satisfies Prisma.ActivityPublishReviewSelect;

type AdminReviewReadRow = Prisma.ActivityPublishReviewGetPayload<{
  select: typeof adminReviewReadSelect;
}>;

const V7_ROOT_KEYS = [
  'schemaVersion',
  'baseWorkflowRevision',
  'baseSnapshotHash',
  'snapshotHash',
  'base',
  'templateVersionId',
  'resolvedConfig',
  'activity',
  'sessions',
  'registrationForm',
  'qualificationRuleSets',
  'categoryCode',
  'plannedSemanticAssignments',
  'selectedTemplateVersionId',
  'activityPlaces',
  'timePolicyPointers',
  'contributionPolicyPointers',
  'metricSetPointer',
  'contentVisibilitySummary',
  'metricRequirementCode',
  'metricSelectionRevision',
  'metricSelectionExplicit',
] as const;
const V7_BASE_KEYS = V7_ROOT_KEYS.filter(
  (key) =>
    key !== 'schemaVersion' &&
    key !== 'baseWorkflowRevision' &&
    key !== 'baseSnapshotHash' &&
    key !== 'snapshotHash' &&
    key !== 'base' &&
    key !== 'metricSelectionExplicit',
);
const V8_ROOT_KEYS = [...V7_ROOT_KEYS, 'timePolicySelectionExplicit'] as const;
const V8_BASE_KEYS = V7_BASE_KEYS;
const V9_ROOT_KEYS = [...V8_ROOT_KEYS, 'contributionPolicySelectionExplicit'] as const;
const V9_BASE_KEYS = V8_BASE_KEYS;
const V7_SAFE_ACTIVITY_FIELDS = [
  'activityTypeCode',
  'allocationModeCode',
  'archiveWaitingDays',
  'capacity',
  'content',
  'coverImageUrl',
  'defaultCheckInRadiusMeters',
  'defaultLocationRequired',
  'description',
  'endAt',
  'galleryImageUrls',
  'genderRequirementCode',
  'isPublicRegistration',
  'location',
  'isOnline',
  'locationSupplement',
  'locationLatitude',
  'locationLongitude',
  'organizationId',
  'registrationDeadline',
  'registrationModeCode',
  'registrationNotes',
  'registrationSchema',
  'requiresInsurance',
  'startAt',
  'title',
  'visibilityCode',
] as const;

@Injectable()
export class ActivityPublishReviewQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly presenter: ActivityPublishReviewPresenter,
    private readonly activityTypes: ActivityTypeReferenceQueryService,
  ) {}

  async list(
    query: ListActivityPublishReviewsQueryDto,
    user: CurrentUserPayload,
  ): Promise<PageResultDto<AdminActivityPublishReviewReadResponseDto>> {
    const scope = await this.authz.getVisibleOrganizationScope(
      user,
      'activity-review.read.request',
    );
    if (!scope.hasPermission) throw new BizException(BizCode.RBAC_FORBIDDEN);

    let requestedOrgIds: string[] | undefined;
    if (query.organizationId) {
      requestedOrgIds = query.includeDescendants
        ? (
            await this.prisma.organizationClosure.findMany({
              where: { ancestorId: query.organizationId },
              select: { descendantId: true },
            })
          ).map((row) => row.descendantId)
        : [query.organizationId];
    }
    const visibleOrgIds = scope.global
      ? requestedOrgIds
      : requestedOrgIds
        ? requestedOrgIds.filter((id) => scope.organizationIds.includes(id))
        : scope.organizationIds;

    // 现有资源范围继续生效。历史初次申请还须命中送审范围，不能用新发起人的姓名反查。
    const closedInitial = { requestType: 'initial', status: { in: closedInitialStatuses } };
    const where: Prisma.ActivityPublishReviewWhereInput = {
      ...(query.initiatorQ
        ? { NOT: closedInitial }
        : visibleOrgIds
          ? {
              OR: [
                { NOT: closedInitial },
                ...visibleOrgIds.map((id) => ({
                  snapshot: { path: ['activity', 'organizationId'], equals: id },
                })),
              ],
            }
          : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.requestType ? { requestType: query.requestType } : {}),
      ...(query.submittedFrom || query.submittedTo
        ? {
            submittedAt: {
              ...(query.submittedFrom ? { gte: new Date(query.submittedFrom) } : {}),
              ...(query.submittedTo ? { lte: new Date(query.submittedTo) } : {}),
            },
          }
        : {}),
      ...(query.activityQ
        ? {
            snapshot: {
              path: ['activity', 'title'],
              string_contains: query.activityQ,
              mode: 'insensitive',
            },
          }
        : {}),
      activity: {
        ...(visibleOrgIds ? { organizationId: { in: visibleOrgIds } } : {}),
        ...(query.initiatorQ
          ? {
              initiator: {
                OR: [
                  { realName: { contains: query.initiatorQ, mode: 'insensitive' } },
                  { memberNo: { contains: query.initiatorQ, mode: 'insensitive' } },
                ],
              },
            }
          : {}),
      },
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.activityPublishReview.findMany({
        where,
        select: adminReviewReadSelect,
        orderBy: { submittedAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.activityPublishReview.count({ where }),
    ]);
    const [activityTypeLabels, verified] = await Promise.all([
      this.readActivityTypeLabels(rows),
      this.verifiedNames(rows),
    ]);
    return {
      items: rows.map((row) => this.toAdminReadDto(row, activityTypeLabels, verified)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async findOne(
    id: string,
    user: CurrentUserPayload,
  ): Promise<AdminActivityPublishReviewReadResponseDto> {
    const decision = await this.authz.explain(user, 'activity-review.read.request', {
      type: 'activity_publish_review',
      id,
    });
    if (!decision.allow) {
      throw new BizException(
        decision.reason === 'resource_not_found'
          ? BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND
          : BizCode.RBAC_FORBIDDEN,
      );
    }
    const row = await this.prisma.activityPublishReview.findUnique({
      where: { id },
      select: adminReviewReadSelect,
    });
    if (!row) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND);
    if (decision.resource?.organizationId !== row.activity.organizationId) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
    const frozenOrg = historicalOrganization(row);
    if (frozenOrg && frozenOrg !== row.activity.organizationId) {
      const scope = await this.authz.getVisibleOrganizationScope(
        user,
        'activity-review.read.request',
      );
      if (!scope.hasPermission || (!scope.global && !scope.organizationIds.includes(frozenOrg)))
        throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
    const affectedMembers = await this.prisma.activityParticipationIdentity.findMany({
      where: { activityId: row.activityId, populationIncluded: true },
      distinct: ['memberId'],
      select: { memberId: true },
    });
    const [metrics, activityTypeLabels, verified] = await Promise.all([
      readFrozenReviewMetrics(this.prisma, row.snapshot),
      this.readActivityTypeLabels([row]),
      this.verifiedNames([row]),
    ]);
    return {
      ...this.toAdminReadDto(row, activityTypeLabels, verified),
      ...(metrics.length ? { frozenMetricSets: metrics } : {}),
      changeDiff: this.changeDiff(row.snapshot),
      affectedMemberCount: affectedMembers.length,
    };
  }

  private readActivityTypeLabels(rows: AdminReviewReadRow[]): Promise<Map<string, string>> {
    const codes = rows.flatMap((row) => {
      const code = this.frozenActivityTypeCode(row.snapshot);
      return code === undefined ? [] : [code];
    });
    return this.activityTypes.findDisplayLabels(codes);
  }

  private frozenActivityTypeCode(snapshot: Prisma.JsonValue): string | undefined {
    if (!this.isRecord(snapshot) || !this.isRecord(snapshot.activity)) return undefined;
    const code = snapshot.activity.activityTypeCode;
    return typeof code === 'string' && code.length > 0 ? code : undefined;
  }

  private verifiedNames(rows: AdminReviewReadRow[]) {
    return verifiedSubmissionIds(
      this.prisma,
      rows.flatMap((review) =>
        review.submittedBy.member?.id
          ? [
              {
                review,
                memberId: review.submittedBy.member.id,
                initiatorMemberId: review.activity.initiatorMemberId,
              },
            ]
          : [],
      ),
    );
  }

  private toAdminReadDto(
    row: AdminReviewReadRow,
    activityTypeLabels: ReadonlyMap<string, string>,
    verified: ReadonlySet<string>,
  ): AdminActivityPublishReviewReadResponseDto {
    const activity = this.isRecord(row.snapshot) ? row.snapshot.activity : null;
    const frozenOrganizationId = this.isRecord(activity) ? activity.organizationId : undefined;
    const activityTypeCode = this.frozenActivityTypeCode(row.snapshot);
    return {
      ...this.presenter.toDto(row),
      activityTypeDisplayName:
        activityTypeCode === undefined
          ? null
          : activityTypeLabels.get(activityTypeCode)?.trim() || null,
      submittedByDisplayName: verified.has(row.id)
        ? row.submittedBy.member?.realName.trim() || row.submittedBy.nickname?.trim() || null
        : row.status === 'pending' && !row.submittedBy.member
          ? row.submittedBy.nickname?.trim() || null
          : null,
      organizationDisplayName:
        frozenOrganizationId === undefined || frozenOrganizationId === row.activity.organizationId
          ? row.activity.organization.name.trim() || null
          : null,
    };
  }

  private changeDiff(snapshot: Prisma.JsonValue): Record<string, unknown> {
    if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      return { kind: 'unparseable' };
    }
    const record = snapshot as Record<string, unknown>;
    // v3 adds Form, v4 adds allocation mode, v5 adds typed qualification RuleSets, v6 adds
    // frozen local facts, V7 adds a safe metric-selection field summary, V8 adds time-policy,
    // and V9 adds contribution-policy field names only. No pointer payload is disclosed here.
    if (
      (record.schemaVersion !== 2 &&
        record.schemaVersion !== 3 &&
        record.schemaVersion !== 4 &&
        record.schemaVersion !== 5 &&
        record.schemaVersion !== 6 &&
        record.schemaVersion !== 7 &&
        record.schemaVersion !== 8 &&
        record.schemaVersion !== 9) ||
      !this.isRecord(record.base)
    ) {
      return { kind: 'legacy', requestSchemaVersion: record.schemaVersion ?? null };
    }
    if (record.schemaVersion === 7 && !this.isSafeV7Snapshot(record)) {
      return { kind: 'unparseable' };
    }
    if (record.schemaVersion === 8 && !this.isSafeV8Snapshot(record)) {
      return { kind: 'unparseable' };
    }
    if (record.schemaVersion === 9 && !this.isSafeV9Snapshot(record)) {
      return { kind: 'unparseable' };
    }
    const base = record.base;
    const activity = this.isRecord(record.activity) ? record.activity : {};
    const baseActivity = this.isRecord(base.activity) ? base.activity : {};
    return {
      kind:
        record.schemaVersion === 9
          ? 'proposal-v9'
          : record.schemaVersion === 8
            ? 'proposal-v8'
            : record.schemaVersion === 7
              ? 'proposal-v7'
              : record.schemaVersion === 6
                ? 'proposal-v6'
                : record.schemaVersion === 5
                  ? 'proposal-v5'
                  : 'proposal-v2',
      activityFields:
        record.schemaVersion === 7 || record.schemaVersion === 8 || record.schemaVersion === 9
          ? this.v7ActivityChangedFieldNames(baseActivity, activity)
          : Object.keys(activity)
              .filter((key) => JSON.stringify(activity[key]) !== JSON.stringify(baseActivity[key]))
              .sort(),
      sessions: this.collectionDiff(
        Array.isArray(base.sessions) ? base.sessions : [],
        Array.isArray(record.sessions) ? record.sessions : [],
        'sessionId',
      ),
      ...(record.schemaVersion === 5 ||
      record.schemaVersion === 6 ||
      record.schemaVersion === 7 ||
      record.schemaVersion === 8 ||
      record.schemaVersion === 9
        ? {
            qualificationRuleSets: this.qualificationRuleSetDiff(
              base.qualificationRuleSets,
              record.qualificationRuleSets,
            ),
          }
        : {}),
      ...(record.schemaVersion === 6
        ? {
            v6Fields: {
              changedFields: this.v6ChangedFieldNames(base, record),
            },
          }
        : {}),
      ...(record.schemaVersion === 7 || record.schemaVersion === 8 || record.schemaVersion === 9
        ? {
            v7Fields: {
              changedFields: this.v7ChangedFieldNames(
                base,
                record,
                record.schemaVersion === 8 || record.schemaVersion === 9,
                record.schemaVersion === 9,
              ),
            },
          }
        : {}),
      ...(record.schemaVersion === 8 || record.schemaVersion === 9
        ? {
            timePolicyFields: {
              changedFields: this.v8TimePolicyChangedFieldNames(base, record),
            },
          }
        : {}),
      ...(record.schemaVersion === 9
        ? {
            contributionPolicyFields: {
              changedFields: this.v9ContributionPolicyChangedFieldNames(base, record),
            },
          }
        : {}),
    };
  }

  /** V6 review details expose field names only; never duplicate frozen place or form contents. */
  private v6ChangedFieldNames(
    base: Record<string, unknown>,
    target: Record<string, unknown>,
  ): string[] {
    return [
      'activityPlaces',
      'categoryCode',
      'contentVisibilitySummary',
      'contributionPolicyPointers',
      'metricSetPointer',
      'plannedSemanticAssignments',
      'selectedTemplateVersionId',
      'timePolicyPointers',
    ].filter((field) => JSON.stringify(base[field]) !== JSON.stringify(target[field]));
  }

  /** V7 adds only field names for Activity-owned metric selection; never its definition or data. */
  private v7ChangedFieldNames(
    base: Record<string, unknown>,
    target: Record<string, unknown>,
    omitTimePolicy = false,
    omitContributionPolicy = false,
  ): string[] {
    return [
      ...this.v6ChangedFieldNames(base, target).filter(
        (field) =>
          field !== 'metricSetPointer' &&
          (!omitTimePolicy || field !== 'timePolicyPointers') &&
          (!omitContributionPolicy || field !== 'contributionPolicyPointers'),
      ),
      ...['metricRequirementCode', 'metricSetPointer', 'metricSelectionRevision'].filter(
        (field) => JSON.stringify(base[field]) !== JSON.stringify(target[field]),
      ),
    ];
  }

  /** V8 deliberately discloses only which safe selection-facing fields changed, never pointers. */
  private v8TimePolicyChangedFieldNames(
    base: Record<string, unknown>,
    target: Record<string, unknown>,
  ): string[] {
    return ['timePolicyPointers', 'timePolicySelectionExplicit'].filter(
      (field) => JSON.stringify(base[field]) !== JSON.stringify(target[field]),
    );
  }

  /** V9 follows the same minimum-disclosure rule: names only, never policy pointers. */
  private v9ContributionPolicyChangedFieldNames(
    base: Record<string, unknown>,
    target: Record<string, unknown>,
  ): string[] {
    return ['contributionPolicyPointers', 'contributionPolicySelectionExplicit'].filter(
      (field) => JSON.stringify(base[field]) !== JSON.stringify(target[field]),
    );
  }

  private v7ActivityChangedFieldNames(
    base: Record<string, unknown>,
    target: Record<string, unknown>,
  ): string[] {
    return V7_SAFE_ACTIVITY_FIELDS.filter(
      (field) => JSON.stringify(base[field]) !== JSON.stringify(target[field]),
    );
  }

  private isSafeV7Snapshot(record: Record<string, unknown>): boolean {
    const base = record.base;
    if (
      !this.hasExactKeys(record, V7_ROOT_KEYS) ||
      !this.isRecord(base) ||
      !this.hasExactKeys(base, V7_BASE_KEYS) ||
      !this.isRecord(record.activity) ||
      !this.isRecord(base.activity) ||
      !Array.isArray(record.sessions) ||
      !Array.isArray(base.sessions) ||
      typeof record.metricSelectionExplicit !== 'boolean'
    ) {
      return false;
    }
    try {
      parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: record.metricRequirementCode,
        metricSetPointer: record.metricSetPointer,
        metricSelectionRevision: record.metricSelectionRevision,
      });
      parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: base.metricRequirementCode,
        metricSetPointer: base.metricSetPointer,
        metricSelectionRevision: base.metricSelectionRevision,
      });
      return true;
    } catch {
      return false;
    }
  }

  private isSafeV8Snapshot(record: Record<string, unknown>): boolean {
    const base = record.base;
    if (
      !this.hasExactKeys(record, V8_ROOT_KEYS) ||
      !this.isRecord(base) ||
      !this.hasExactKeys(base, V8_BASE_KEYS) ||
      !this.isRecord(record.activity) ||
      !this.isRecord(base.activity) ||
      !Array.isArray(record.sessions) ||
      !Array.isArray(base.sessions) ||
      typeof record.metricSelectionExplicit !== 'boolean' ||
      typeof record.timePolicySelectionExplicit !== 'boolean'
    ) {
      return false;
    }
    try {
      parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: record.metricRequirementCode,
        metricSetPointer: record.metricSetPointer,
        metricSelectionRevision: record.metricSelectionRevision,
      });
      parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: base.metricRequirementCode,
        metricSetPointer: base.metricSetPointer,
        metricSelectionRevision: base.metricSelectionRevision,
      });
      parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: record.timePolicyPointers,
      });
      parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: base.timePolicyPointers,
      });
      return true;
    } catch {
      return false;
    }
  }

  private isSafeV9Snapshot(record: Record<string, unknown>): boolean {
    const base = record.base;
    if (
      !this.hasExactKeys(record, V9_ROOT_KEYS) ||
      !this.isRecord(base) ||
      !this.hasExactKeys(base, V9_BASE_KEYS) ||
      !this.isRecord(record.activity) ||
      !this.isRecord(base.activity) ||
      !Array.isArray(record.sessions) ||
      !Array.isArray(base.sessions) ||
      typeof record.metricSelectionExplicit !== 'boolean' ||
      typeof record.timePolicySelectionExplicit !== 'boolean' ||
      typeof record.contributionPolicySelectionExplicit !== 'boolean'
    ) {
      return false;
    }
    try {
      parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: record.metricRequirementCode,
        metricSetPointer: record.metricSetPointer,
        metricSelectionRevision: record.metricSelectionRevision,
      });
      parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: base.metricRequirementCode,
        metricSetPointer: base.metricSetPointer,
        metricSelectionRevision: base.metricSelectionRevision,
      });
      parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: record.timePolicyPointers,
      });
      parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: base.timePolicyPointers,
      });
      parseActivityPublishProposalV9ContributionPolicyFields({
        contributionPolicyPointers: record.contributionPolicyPointers,
      });
      parseActivityPublishProposalV9ContributionPolicyFields({
        contributionPolicyPointers: base.contributionPolicyPointers,
      });
      return true;
    } catch {
      return false;
    }
  }

  private hasExactKeys(this: void, value: Record<string, unknown>, expected: readonly string[]) {
    const keys = Object.keys(value);
    return (
      keys.length === expected.length &&
      keys.every((key) => expected.includes(key)) &&
      expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
    );
  }

  /** Safe administrative summary: scopes and change kind, never evaluator input facts. */
  private qualificationRuleSetDiff(before: unknown, after: unknown): Record<string, unknown> {
    const rows = (value: unknown): Record<string, unknown>[] => {
      if (!this.isRecord(value) || !Array.isArray(value.ruleSets)) return [];
      return value.ruleSets.filter(this.isRecord);
    };
    const scope = (row: Record<string, unknown>): Record<string, unknown> | null =>
      this.isRecord(row.scope)
        ? {
            sessionId: row.scope.sessionId ?? null,
            positionId: row.scope.positionId ?? null,
          }
        : null;
    const key = (row: Record<string, unknown>): string | null => {
      const value = scope(row);
      return value === null ? null : JSON.stringify([value.sessionId, value.positionId]);
    };
    const beforeByScope = new Map(
      rows(before).flatMap((row) => {
        const identity = key(row);
        return identity === null ? [] : [[identity, row] as const];
      }),
    );
    const afterByScope = new Map(
      rows(after).flatMap((row) => {
        const identity = key(row);
        return identity === null ? [] : [[identity, row] as const];
      }),
    );
    return {
      create: [...afterByScope.entries()]
        .filter(([identity]) => !beforeByScope.has(identity))
        .map(([, row]) => scope(row)),
      update: [...afterByScope.entries()]
        .filter(([identity, row]) => {
          const previous = beforeByScope.get(identity);
          return (
            previous !== undefined && JSON.stringify(previous.rules) !== JSON.stringify(row.rules)
          );
        })
        .map(([, row]) => scope(row)),
      cancel: [...beforeByScope.entries()]
        .filter(([identity]) => !afterByScope.has(identity))
        .map(([, row]) => scope(row)),
    };
  }

  private collectionDiff(
    before: unknown[],
    after: unknown[],
    idKey: 'sessionId' | 'positionId',
  ): Record<string, unknown> {
    const beforeById = new Map(
      before
        .filter(this.isRecord)
        .map((item) => [String(item[idKey] ?? item.clientRef ?? item.code), item]),
    );
    return {
      create: after
        .filter(this.isRecord)
        .filter((item) => !beforeById.has(String(item[idKey] ?? item.clientRef ?? item.code)))
        .map((item) => ({ id: item[idKey] ?? item.clientRef ?? item.code, code: item.code })),
      update: after.filter(this.isRecord).flatMap((item) => {
        const id = String(item[idKey] ?? item.clientRef ?? item.code);
        const previous = beforeById.get(id);
        if (!previous) return [];
        const changedFields = Object.keys(item)
          .filter((key) => key !== 'positions')
          .filter((key) => JSON.stringify(item[key]) !== JSON.stringify(previous[key]))
          .sort();
        const result: Record<string, unknown> = { id, changedFields };
        if (idKey === 'sessionId') {
          result.positions = this.collectionDiff(
            Array.isArray(previous.positions) ? previous.positions : [],
            Array.isArray(item.positions) ? item.positions : [],
            'positionId',
          );
        }
        return [result];
      }),
      cancel: after
        .filter(this.isRecord)
        .filter((item) => item.cancelled === true || item.statusCode === 'cancelled')
        .map((item) => ({ id: item[idKey] ?? item.clientRef ?? item.code, code: item.code })),
    };
  }

  private isRecord(this: void, value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
}
