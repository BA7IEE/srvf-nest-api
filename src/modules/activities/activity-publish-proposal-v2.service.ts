import {
  lockExpandedReviewTargets,
  restoreReviewQueue,
} from '../activity-registrations/activity-review-queue';
import { ActivityRegistrationAuditRecorder } from '../activity-registrations/activity-registration-audit-recorder';
import { freezeRegistrationRoster } from './activity-recipient-freeze';
import { registrationDeadlineFits } from './activity-registration-deadline';
import {
  assertRegistrationPublishable,
  registrationWriteColumns,
} from './activity-registration-write';
import {
  assertMapLocations,
  assertLocationEdit,
  cleanSupplement,
  invalidMapLocation,
} from './activity-map-location';
import { templateChoiceReceipt, skipsImplicitTemplate } from './activity-simple-origin';
import { assertActivityMarkdown, assertActivityMarkdownReferences } from './activity-markdown';
import { syncApprovedActivityPlace, syncOrdinaryPrimaryPlace } from './activity-place-writer';
import { assertEmergencyFormalPublicationAllowed } from './activity-emergency-publication-policy';
import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { instanceToPlain } from 'class-transformer';
import { Prisma, type Role } from '@prisma/client';
import type { AppConfig } from '../../config/app.config';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { canonicalize, type CanonicalValue } from './settlement-content-hash';
import {
  canonicalizeRegistrationFormDefinition,
  canonicalizeRegistrationFormDefinitionForB3,
} from './registration-form-definition';
import {
  RegistrationFormVersionService,
  type RegistrationFormResolvedConfig,
  type RegistrationFormTarget,
} from './registration-form-version.service';
import {
  QualificationRuleSetVersionService,
  type QualificationRuleSetResolvedConfig,
} from './qualification-rule-set-version.service';
import {
  canonicalizeQualificationRuleSets,
  qualificationRuleSetsInputFromCanonical,
  type CanonicalQualificationRuleSetsDefinition,
  type QualificationRuleScope,
  type QualificationRuleSetInput,
} from './qualification-rule-set-definition';
import { ActivityCapacityBucketProjector } from './activity-capacity-bucket-projector';
import { activitySessionRescheduleEffects } from './activity-session-reschedule-effects';
import { activitySessionCancellationEffects } from './activity-session-cancellation-effects';
import { ActivityNotificationProducer } from './activity-notification-producer';
import { isActivityAllocationModeCode } from './activity-allocation-mode';
import { LEGACY_ACTIVITY_TYPE_MIGRATION_REGISTRY } from './activity-type-migration.registry';
import {
  parseActivityMetricSelection,
  readActivityMetricSelection,
  type ActivityMetricSelection,
} from './activity-metric-selection';
import { metricInteger } from './activity-metric-definition';
import { lockActivityPublishMetricSelections } from './activity-publish-metric-selection';
import {
  activitySelectionFromV7MetricFields,
  assertActivityPublishProposalV7MetricTransition,
  metricFieldsFromActivitySelection,
  nextActivityPublishProposalV7MetricRevision,
  parseActivityPublishProposalV7MetricFields,
  sameActivityPublishProposalV7MetricFields,
  type ActivityPublishProposalV7MetricFields,
} from './activity-publish-proposal-v7';
import {
  assertActivityPublishProposalV8TimePolicyTransition,
  parseActivityPublishProposalV8TimePolicyFields,
  type ActivityPublishProposalV8TimePolicyFields,
  type ActivityPublishProposalV8TimePolicyPointers,
  type ActivityRuleSnapshotV8TimePolicyPointers,
} from './activity-publish-proposal-v8';
import {
  assertActivityPublishProposalV9ContributionPolicyTransition,
  parseActivityPublishProposalV9ContributionPolicyFields,
  type ActivityPublishProposalV9ContributionPolicyFields,
  type ActivityPublishProposalV9ContributionPolicyPointers,
  type ActivityRuleSnapshotV9ContributionPolicyPointers,
} from './activity-publish-proposal-v9';
import {
  activityTimePolicySelectionHash,
  activityTimePolicySelectionScopeKey,
  applyActivityTimePolicySelectionChanges,
  createActivityTimePolicySelectionDocument,
  emptyActivityTimePolicySelectionDocument,
  parseActivityTimePolicySelectionDocument,
  parseActivityTimePolicySelectionValue,
  resolveActivityTimePolicySelection,
  type ActivityTimePolicySelectionDocument,
  type ActivityTimePolicySelectionScope,
} from './activity-time-policy-selection';
import { timePolicyVersionDocument } from './activity-time-policy-presenter';
import { ActivityTimePolicySelectionService } from './activity-time-policy-selection.service';
import {
  activityContributionPolicySelectionHash,
  activityContributionPolicySelectionScopeKey,
  omitArchivedActivityContributionPolicyPositions,
  applyActivityContributionPolicySelectionChanges,
  createActivityContributionPolicySelectionDocument,
  emptyActivityContributionPolicySelectionDocument,
  parseActivityContributionPolicySelectionDocument,
  parseActivityContributionPolicySelectionValue,
  resolveActivityContributionPolicySelection,
  type ActivityContributionPolicySelectionDocument,
  type ActivityContributionPolicySelectionScope,
  type ActivityContributionPolicyTemplateSelection,
} from './activity-contribution-policy-selection';
import {
  contributionPolicyPositionReferenceKey,
  readArchivedContributionPolicyPositions,
  readArchivedContributionPolicyTemplatePositions,
} from './activity-contribution-policy-selection-topology';
import { contributionPolicyVersionDocument } from './activity-contribution-policy-presenter';
import { ActivityContributionPolicySelectionService } from './activity-contribution-policy-selection.service';
import {
  activityTemplateContributionPolicyRuntimeSelection,
  parseActivityTemplateDefinitionV5,
} from './activity-template-definition-v5';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import type {
  ChangeReviewDto,
  ChangeReviewQualificationRuleScopeDto,
  ChangeReviewQualificationRuleSetCollectionsDto,
  ChangeReviewQualificationRuleSetUpsertDto,
  ChangeReviewSessionCreateDto,
  ChangeReviewSessionPositionCreateDto,
  ChangeReviewSessionPositionUpdateDto,
  ChangeReviewSessionUpdateDto,
  ChangeReviewContributionPolicySelectionScopeDto,
  ChangeReviewTimePolicySelectionScopeDto,
} from './activity-publish-review.dto';

type PrismaTx = Prisma.TransactionClient;

type ResolutionSource = 'template' | 'activity' | 'system-default';

interface ProposalActivity {
  title: string;
  activityTypeCode: string;
  allocationModeCode: string;
  organizationId: string;
  startAt: string;
  endAt: string;
  location: string;
  isOnline?: boolean;
  locationSupplement?: string | null;
  description: string | null;
  capacity: number | null;
  genderRequirementCode: string | null;
  registrationDeadline: string | null;
  registrationNotes: string | null;
  isPublicRegistration: boolean;
  requiresInsurance: boolean;
  registrationSchema: Prisma.JsonValue | null;
  // 🔴 **不是漏改** —— 维护者 2026-08-25 拍板「留着不动」(P2-14 刀 B)。
  // 对应 DB 列已 DROP,构造时一律写字面 `null`;键本身必须留着,否则
  // `snapshotHash = sha256(unsigned)` 与**已持久化**快照重算比对时不再相等,
  // 在途审核单全部当场 SNAPSHOT_INVALID。完整理由见
  // `activity-proposal.types.ts` 同名两键上的注释。
  coverImageUrl: string | null;
  galleryImageUrls: Prisma.JsonValue | null;
  content: Prisma.JsonValue | null;
  locationLongitude: string | null;
  locationLatitude: string | null;
  registrationModeCode: string | null;
  visibilityCode: string | null;
  defaultCheckInRadiusMeters: number | null;
  defaultLocationRequired: boolean | null;
  archiveWaitingDays: number;
}

type ProposalActivityWithoutAllocationMode = Omit<ProposalActivity, 'allocationModeCode'>;
type ProposalActivityInput = ProposalActivityWithoutAllocationMode & {
  allocationModeCode?: string;
};

interface ProposalPosition {
  positionId: string | null;
  clientRef: string | null;
  code: string;
  name: string;
  attendanceRoleCode: string;
  capacity: number | null;
  startAt: string | null;
  endAt: string | null;
  genderRequirementCode: string | null;
  qualificationRuleSetId: string | null;
  locationRequired: boolean | null;
  radiusMeters: number | null;
  leaderMemberId: string | null;
  description: string | null;
  equipmentNotes: string | null;
  sortOrder: number;
  cancelled: boolean;
}

interface ProposalSession {
  sessionId: string | null;
  clientRef: string | null;
  code: string;
  name: string;
  startAt: string;
  endAt: string;
  locationText: string;
  locationSupplement?: string | null;
  meetingPoint: string | null;
  executionPoint: string | null;
  evacuationPoint: string | null;
  longitude: string | null;
  latitude: string | null;
  capacity: number | null;
  checkInOpenAt: string;
  checkInCloseAt: string;
  checkOutOpenAt: string;
  checkOutCloseAt: string;
  preparationStartAt: string | null;
  locationRequired: boolean;
  radiusMeters: number | null;
  locationPolicySourceCode: string;
  accuracyWarningMeters: number;
  lateGraceMinutes: number;
  earlyLeaveThresholdMinutes: number;
  statusCode: string;
  sortOrder: number;
  positions: ProposalPosition[];
}

interface ResolvedValue<T> {
  value: T;
  source: ResolutionSource;
}

export interface ActivityTemplateResolution {
  templateVersionId: string | null;
  activity: {
    registrationModeCode: ResolvedValue<string>;
    locationRequired: ResolvedValue<boolean>;
    checkInRadiusMeters: ResolvedValue<number>;
    archiveWaitingDays: ResolvedValue<number>;
  };
  sessions: Array<{
    sessionId: string | null;
    code: string;
    statusCode: string;
    locationRequired: boolean;
    radiusMeters: number | null;
    locationPolicySourceCode: string;
    checkInOpenAt: string;
    checkInCloseAt: string;
    checkOutOpenAt: string;
    checkOutCloseAt: string;
    lateGraceMinutes: number;
    earlyLeaveThresholdMinutes: number;
    resolution: {
      locationRequired: ResolvedValue<boolean>;
      radiusMeters: ResolvedValue<number | null>;
      checkInOpenAt: ResolvedValue<string>;
      checkInCloseAt: ResolvedValue<string>;
      checkOutOpenAt: ResolvedValue<string>;
      checkOutCloseAt: ResolvedValue<string>;
      lateGraceMinutes: ResolvedValue<number>;
      earlyLeaveThresholdMinutes: ResolvedValue<number>;
    };
    positions: Array<{
      positionId: string | null;
      code: string;
      cancelled: boolean;
      locationRequired: boolean;
      radiusMeters: number | null;
      locationPolicySourceCode: string;
      resolution: {
        locationRequired: ResolvedValue<boolean>;
        radiusMeters: ResolvedValue<number | null>;
      };
    }>;
  }>;
}

/** RuleSnapshot may append only the frozen active Form pointer, never question definitions. */
export interface ActivityTemplateResolutionWithRegistrationForm extends ActivityTemplateResolution {
  registrationForm: RegistrationFormResolvedConfig | null;
}

/** RuleSnapshot holds only active RuleSet pointers/hashes, never full rule definitions. */
export interface ActivityTemplateResolutionWithQualificationRules extends ActivityTemplateResolutionWithRegistrationForm {
  qualificationRuleSets: QualificationRuleSetResolvedConfig[];
}

export interface PlannedSemanticAssignment {
  dimensionCode: string;
  optionCode: string;
}

/** B1/B2's ActivityPlace local plan snapshot. It deliberately has no PlacePreset relation. */
export interface ActivityPlaceSnapshot {
  id: string;
  sessionId: string | null;
  roleCode: string;
  name: string;
  addressText: string;
  instruction: string | null;
  longitude: string | null;
  latitude: string | null;
  coordinateSystemCode: string | null;
  providerCode: string | null;
  providerPlaceId: string | null;
  visibilityCode: string;
  checkInEligible: boolean;
  radiusMeters: number | null;
  sourcePresetId: string | null;
  workflowRevision: number;
}

export interface ActivityPublishProposalSnapshotV6Fields {
  categoryCode: string | null;
  plannedSemanticAssignments: PlannedSemanticAssignment[];
  /** Raw stored selection, never the A5 fallback-resolved templateVersionId. */
  selectedTemplateVersionId: string | null;
  activityPlaces: ActivityPlaceSnapshot[];
  timePolicyPointers: null;
  contributionPolicyPointers: null;
  metricSetPointer: null;
  contentVisibilitySummary: {
    visibilityCode: string | null;
    isPublicRegistration: boolean;
  };
}

/** RuleSnapshot's v6 branch freezes all approved V6 facts alongside its compact v5 pointers. */
export interface ActivityTemplateResolutionWithSnapshotV6
  extends
    ActivityTemplateResolutionWithQualificationRules,
    ActivityPublishProposalSnapshotV6Fields {}

export type ActivityPublishProposalSnapshotV7Fields = Omit<
  ActivityPublishProposalSnapshotV6Fields,
  'metricSetPointer'
> &
  ActivityPublishProposalV7MetricFields;

/** RuleSnapshot V7 adds only the Activity-owned metric selection pointer/revision. */
export interface ActivityTemplateResolutionWithSnapshotV7
  extends
    ActivityTemplateResolutionWithQualificationRules,
    ActivityPublishProposalSnapshotV7Fields {}

/** V8's RuleSnapshot adds the database identity of the immutable selection revision.  The
 * proposal envelope intentionally does not expose that physical id before approval. */
export interface ActivityTemplateResolutionWithSnapshotV8 extends Omit<
  ActivityTemplateResolutionWithSnapshotV7,
  'timePolicyPointers'
> {
  timePolicyPointers: ActivityRuleSnapshotV8TimePolicyPointers | null;
}

/** V9 adds the database identity of the immutable contribution selection revision. */
export interface ActivityTemplateResolutionWithSnapshotV9 extends Omit<
  ActivityTemplateResolutionWithSnapshotV8,
  'contributionPolicyPointers'
> {
  contributionPolicyPointers: ActivityRuleSnapshotV9ContributionPolicyPointers | null;
}

export interface ActivityPublishProposalSnapshotV2 {
  schemaVersion: 2;
  baseWorkflowRevision: number;
  baseSnapshotHash: string;
  snapshotHash: string;
  base: {
    templateVersionId: string | null;
    resolvedConfig: ActivityTemplateResolution;
    activity: ProposalActivityWithoutAllocationMode;
    sessions: ProposalSession[];
  };
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  activity: ProposalActivityWithoutAllocationMode;
  sessions: ProposalSession[];
}

/**
 * v3 is additive over the v2 proposal envelope. The full target is canonical and hash-bound in
 * the snapshot; it is not copied into RuleSnapshot after approval.
 */
export interface ActivityPublishProposalSnapshotV3 {
  schemaVersion: 3;
  baseWorkflowRevision: number;
  baseSnapshotHash: string;
  snapshotHash: string;
  base: {
    templateVersionId: string | null;
    resolvedConfig: ActivityTemplateResolution;
    activity: ProposalActivityWithoutAllocationMode;
    sessions: ProposalSession[];
    registrationForm: RegistrationFormTarget | null;
  };
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  activity: ProposalActivityWithoutAllocationMode;
  sessions: ProposalSession[];
  registrationForm: RegistrationFormTarget | null;
}

/** v4 adds the Activity allocation mode to both target/base and to every stale hash. */
export interface ActivityPublishProposalSnapshotV4 {
  schemaVersion: 4;
  baseWorkflowRevision: number;
  baseSnapshotHash: string;
  snapshotHash: string;
  base: {
    templateVersionId: string | null;
    resolvedConfig: ActivityTemplateResolution;
    activity: ProposalActivity;
    sessions: ProposalSession[];
    registrationForm: RegistrationFormTarget | null;
  };
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  activity: ProposalActivity;
  sessions: ProposalSession[];
  registrationForm: RegistrationFormTarget | null;
}

/** v5 adds the canonical qualification RuleSet target to base and target. */
export interface ActivityPublishProposalSnapshotV5 {
  schemaVersion: 5;
  baseWorkflowRevision: number;
  baseSnapshotHash: string;
  snapshotHash: string;
  base: {
    templateVersionId: string | null;
    resolvedConfig: ActivityTemplateResolution;
    activity: ProposalActivity;
    sessions: ProposalSession[];
    registrationForm: RegistrationFormTarget | null;
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
  };
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  activity: ProposalActivity;
  sessions: ProposalSession[];
  registrationForm: RegistrationFormTarget | null;
  qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
}

/**
 * v6 retains the complete v5 envelope and adds the current representable Activity OS facts.
 * Any later field evolution must use v7 instead of changing this persisted representation.
 */
export interface ActivityPublishProposalSnapshotV6 extends ActivityPublishProposalSnapshotV6Fields {
  schemaVersion: 6;
  baseWorkflowRevision: number;
  baseSnapshotHash: string;
  snapshotHash: string;
  base: {
    templateVersionId: string | null;
    resolvedConfig: ActivityTemplateResolution;
    activity: ProposalActivity;
    sessions: ProposalSession[];
    registrationForm: RegistrationFormTarget | null;
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
  } & ActivityPublishProposalSnapshotV6Fields;
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  activity: ProposalActivity;
  sessions: ProposalSession[];
  registrationForm: RegistrationFormTarget | null;
  qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
}

/** V7 retains the V6 frozen facts and binds the Activity-owned metric selection in both sides. */
export interface ActivityPublishProposalSnapshotV7 extends ActivityPublishProposalSnapshotV7Fields {
  schemaVersion: 7;
  baseWorkflowRevision: number;
  baseSnapshotHash: string;
  /**
   * Hash-bound submission intent, not an Activity field. It distinguishes an omitted published
   * selection (which may retain a retired historic pointer) from an explicit same-pointer
   * selection (which must be rechecked as a new selection again during approval).
   */
  metricSelectionExplicit: boolean;
  snapshotHash: string;
  base: {
    templateVersionId: string | null;
    resolvedConfig: ActivityTemplateResolution;
    activity: ProposalActivity;
    sessions: ProposalSession[];
    registrationForm: RegistrationFormTarget | null;
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
  } & ActivityPublishProposalSnapshotV7Fields;
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  activity: ProposalActivity;
  sessions: ProposalSession[];
  registrationForm: RegistrationFormTarget | null;
  qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
}

export type ActivityPublishProposalSnapshotV8Fields = Omit<
  ActivityPublishProposalSnapshotV7Fields,
  'timePolicyPointers'
> & {
  readonly timePolicyPointers: ActivityPublishProposalV8TimePolicyPointers | null;
};

/** V8 keeps every V7 field byte-for-byte and freezes the Activity selection fact separately. */
export interface ActivityPublishProposalSnapshotV8 extends ActivityPublishProposalSnapshotV8Fields {
  schemaVersion: 8;
  baseWorkflowRevision: number;
  baseSnapshotHash: string;
  timePolicySelectionExplicit: boolean;
  snapshotHash: string;
  base: {
    templateVersionId: string | null;
    resolvedConfig: ActivityTemplateResolution;
    activity: ProposalActivity;
    sessions: ProposalSession[];
    registrationForm: RegistrationFormTarget | null;
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
  } & ActivityPublishProposalSnapshotV8Fields;
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  activity: ProposalActivity;
  sessions: ProposalSession[];
  registrationForm: RegistrationFormTarget | null;
  qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
}

export type ActivityPublishProposalSnapshotV9Fields = Omit<
  ActivityPublishProposalSnapshotV8Fields,
  'contributionPolicyPointers'
> & {
  readonly contributionPolicyPointers: ActivityPublishProposalV9ContributionPolicyPointers | null;
};

/** V9 keeps every V8 field byte-for-byte and freezes the contribution selection separately. */
export interface ActivityPublishProposalSnapshotV9 extends ActivityPublishProposalSnapshotV9Fields {
  schemaVersion: 9;
  baseWorkflowRevision: number;
  baseSnapshotHash: string;
  metricSelectionExplicit: boolean;
  timePolicySelectionExplicit: boolean;
  contributionPolicySelectionExplicit: boolean;
  snapshotHash: string;
  base: {
    templateVersionId: string | null;
    resolvedConfig: ActivityTemplateResolution;
    activity: ProposalActivity;
    sessions: ProposalSession[];
    registrationForm: RegistrationFormTarget | null;
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
  } & ActivityPublishProposalSnapshotV9Fields;
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  activity: ProposalActivity;
  sessions: ProposalSession[];
  registrationForm: RegistrationFormTarget | null;
  qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
}

export type ActivityPublishProposalSnapshot =
  | ActivityPublishProposalSnapshotV2
  | ActivityPublishProposalSnapshotV3
  | ActivityPublishProposalSnapshotV4
  | ActivityPublishProposalSnapshotV5
  | ActivityPublishProposalSnapshotV6
  | ActivityPublishProposalSnapshotV7
  | ActivityPublishProposalSnapshotV8
  | ActivityPublishProposalSnapshotV9;

interface CurrentProposalState {
  workflowRevision: number;
  activity: ProposalActivity;
  sessions: ProposalSession[];
  directCreation: boolean;
  /** Stored selection fact; unlike templateVersionId it is never synthesized from fallback. */
  selectedTemplateVersionId: string | null;
  templateVersionId: string | null;
  resolvedConfig: ActivityTemplateResolution;
  registrationForm: RegistrationFormTarget | null;
  qualificationRuleSets: CanonicalQualificationRuleSetsDefinition;
  activityPlaces: ActivityPlaceSnapshot[];
  metricSelection?: ActivityPublishProposalV7MetricFields;
  timePolicySelection?: {
    readonly id: string;
    readonly revision: number;
    readonly selectionHash: string;
    readonly selectionJson: Prisma.JsonValue;
    readonly itemCount: number;
  } | null;
  contributionPolicySelection?: {
    readonly id: string;
    readonly revision: number;
    readonly selectionHash: string;
    readonly selectionJson: Prisma.JsonValue;
    readonly itemCount: number;
    readonly templateId: string | null;
    readonly templateDefinitionHash: string | null;
  } | null;
}

interface TemplateRow {
  id: string;
  defaultRegistrationModeCode: string | null;
  defaultLocationRequired: boolean | null;
  defaultCheckInRadiusMeters: number | null;
  defaultArchiveWaitingDays: number | null;
}

const proposalActivitySelect = {
  id: true,
  statusCode: true,
  workflowRevision: true,
  title: true,
  activityTypeCode: true,
  selectedTemplateVersionId: true,
  creationCommandReceipts: templateChoiceReceipt,
  allocationModeCode: true,
  organizationId: true,
  startAt: true,
  endAt: true,
  location: true,
  isOnline: true,
  locationSupplement: true,
  description: true,
  capacity: true,
  genderRequirementCode: true,
  registrationDeadline: true,
  registrationNotes: true,
  isPublicRegistration: true,
  requiresInsurance: true,
  registrationSchema: true,
  content: true,
  locationLongitude: true,
  locationLatitude: true,
  registrationModeCode: true,
  visibilityCode: true,
  defaultCheckInRadiusMeters: true,
  defaultLocationRequired: true,
  archiveWaitingDays: true,
  sessions: {
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      code: true,
      name: true,
      startAt: true,
      endAt: true,
      locationText: true,
      locationSupplement: true,
      meetingPoint: true,
      executionPoint: true,
      evacuationPoint: true,
      longitude: true,
      latitude: true,
      capacity: true,
      checkInOpenAt: true,
      checkInCloseAt: true,
      checkOutOpenAt: true,
      checkOutCloseAt: true,
      preparationStartAt: true,
      locationRequired: true,
      radiusMeters: true,
      locationPolicySourceCode: true,
      accuracyWarningMeters: true,
      lateGraceMinutes: true,
      earlyLeaveThresholdMinutes: true,
      statusCode: true,
      sortOrder: true,
      positions: {
        where: { deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          code: true,
          name: true,
          attendanceRoleCode: true,
          capacity: true,
          startAt: true,
          endAt: true,
          genderRequirementCode: true,
          qualificationRuleSetId: true,
          locationRequired: true,
          radiusMeters: true,
          leaderMemberId: true,
          description: true,
          equipmentNotes: true,
          sortOrder: true,
        },
      },
    },
  },
} as const satisfies Prisma.ActivitySelect;

// Kept separate so historical V2–V6 stale-guard reconstruction never acquires a catalogue read
// dependency. V7 alone snapshots the Activity-owned selection and its bounded exact closure.
const proposalActivitySelectV7 = {
  ...proposalActivitySelect,
  metricRequirementCode: true,
  selectedMetricSetVersionId: true,
  selectedMetricSetDefinitionHash: true,
  metricSelectionRevision: true,
  selectedMetricSetVersion: {
    include: {
      items: {
        include: { metricDefinition: true },
        take: 101,
        orderBy: { sortOrder: 'asc' },
      },
    },
  },
} as const satisfies Prisma.ActivitySelect;

type ProposalActivityV7Row = Prisma.ActivityGetPayload<{
  select: typeof proposalActivitySelectV7;
}>;

function sha256(value: unknown): string {
  return createHash('sha256')
    .update(canonicalize(value as CanonicalValue), 'utf8')
    .digest('hex');
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function decimal(value: { toString(): string } | null): string | null {
  return value === null ? null : value.toString();
}

function decimalInput(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
  }
  return String(value);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isCanonicalDecimalString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return new Prisma.Decimal(value).toString() === value;
  } catch {
    return false;
  }
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => expected.includes(key)) &&
    expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function dateInput(
  value: unknown,
  biz: typeof BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
): string {
  if (typeof value !== 'string') throw new BizException(biz);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new BizException(biz);
  return parsed.toISOString();
}

function nullableDateInput(value: unknown): string | null {
  if (value === null) return null;
  return dateInput(value, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
}

function assignDefined<T extends object>(target: T, source: Partial<T>): void {
  for (const key of Object.keys(source) as Array<keyof T>) {
    const value = source[key];
    if (value !== undefined) target[key] = value;
  }
}

function compareIdentity(
  left: { sortOrder: number; id: string },
  right: { sortOrder: number; id: string },
): number {
  return left.sortOrder - right.sortOrder || left.id.localeCompare(right.id);
}

function qualificationScopeKey(scope: QualificationRuleScope): string {
  return JSON.stringify([scope.sessionId, scope.positionId]);
}

const V6_ROOT_KEYS = [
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
] as const;

const V6_BASE_KEYS = [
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
] as const;

const V7_ROOT_KEYS = [
  ...V6_ROOT_KEYS,
  'metricRequirementCode',
  'metricSelectionRevision',
  'metricSelectionExplicit',
] as const;
const V7_BASE_KEYS = [...V6_BASE_KEYS, 'metricRequirementCode', 'metricSelectionRevision'] as const;
const V8_ROOT_KEYS = [...V7_ROOT_KEYS, 'timePolicySelectionExplicit'] as const;
const V8_BASE_KEYS = [...V7_BASE_KEYS] as const;
const V9_ROOT_KEYS = [...V8_ROOT_KEYS, 'contributionPolicySelectionExplicit'] as const;
const V9_BASE_KEYS = [...V8_BASE_KEYS] as const;

const V6_PLANNED_ASSIGNMENT_KEYS = ['dimensionCode', 'optionCode'] as const;
const V6_ACTIVITY_PLACE_KEYS = [
  'id',
  'sessionId',
  'roleCode',
  'name',
  'addressText',
  'instruction',
  'longitude',
  'latitude',
  'coordinateSystemCode',
  'providerCode',
  'providerPlaceId',
  'visibilityCode',
  'checkInEligible',
  'radiusMeters',
  'sourcePresetId',
  'workflowRevision',
] as const;
const V6_CONTENT_VISIBILITY_SUMMARY_KEYS = ['visibilityCode', 'isPublicRegistration'] as const;

function capacityIncreased(snapshot: ActivityPublishProposalSnapshot): boolean {
  const grows = (old: number | null | undefined, next: number | null) =>
    old != null && (next === null || next > old);
  if (grows(snapshot.base.activity.capacity, snapshot.activity.capacity)) return true;
  const oldSessions = new Map(snapshot.base.sessions.map((s) => [s.sessionId, s]));
  return snapshot.sessions.some((s) => {
    if (!s.sessionId || s.statusCode !== 'scheduled') return false;
    const old = oldSessions.get(s.sessionId);
    if (!old || old.statusCode !== 'scheduled') return false;
    if (grows(old.capacity, s.capacity)) return true;
    const caps = new Map(old.positions.map((p) => [p.positionId, p.capacity]));
    return s.positions.some(
      (p) => p.positionId && !p.cancelled && grows(caps.get(p.positionId), p.capacity),
    );
  });
}

@Injectable()
export class ActivityPublishProposalV2Service {
  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly registrationForms: RegistrationFormVersionService,
    private readonly qualificationRules: QualificationRuleSetVersionService,
    private readonly capacityBuckets: ActivityCapacityBucketProjector,
    // ADV-018 场次取消联动的两个协作者。**刻意直接注在既有 provider 上**而不是新建一个
    // provider:新 provider 要登进 activities.module.ts,而 harness/domain-map.json 的
    // inputDigest 覆盖全部 *.module.ts ⇒ 动一行 module 就要改红区。
    private readonly notificationProducer: ActivityNotificationProducer,
    private readonly auditLogs: AuditLogsService,
    private readonly timePolicySelections: ActivityTimePolicySelectionService,
    private readonly contributionPolicySelections: ActivityContributionPolicySelectionService,
  ) {}

  // Read in the detail snapshot without publish/reference locks. At submission use the
  // actual proposal after its reference checks, never a second, reconstructed proposal.
  async initialDraftForConfirmation(tx: PrismaTx, activityId: string, actor: CurrentUserPayload) {
    const current = await this.currentState(tx, activityId, true, true, true, true, true, true);
    return {
      templateResolution: current.resolvedConfig,
      hash: await this.initialDraftHash(tx, activityId, actor, current),
    };
  }

  async initialDraftHash(
    tx: PrismaTx,
    activityId: string,
    actor: CurrentUserPayload,
    current:
      | CurrentProposalState
      | ActivityPublishProposalSnapshotV7
      | ActivityPublishProposalSnapshotV8
      | ActivityPublishProposalSnapshotV9,
  ): Promise<string> {
    const extra = await tx.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: {
        coverAttachmentId: true,
        galleryAttachmentIds: true,
        coverImageKey: true,
        galleryImageKeys: true,
        qualificationRuleSets: {
          where: { statusCode: 'draft' },
          orderBy: { id: 'asc' },
          select: { id: true, version: true },
        },
        registrationFormVersions: {
          where: { statusCode: 'draft' },
          orderBy: [{ version: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { id: true, version: true },
        },
        publishReviews: {
          orderBy: { requestVersion: 'desc' },
          take: 1,
          select: { requestVersion: true, status: true },
        },
      },
    });
    const selected =
      'schemaVersion' in current
        ? {
            revision: current.baseWorkflowRevision,
            metric: {
              metricRequirementCode: current.metricRequirementCode,
              metricSetPointer: current.metricSetPointer,
              metricSelectionRevision: current.metricSelectionRevision,
            },
            time: current.timePolicyPointers && {
              revision: current.timePolicyPointers.selectionRevision,
              selection: current.timePolicyPointers.selection,
            },
            contribution: current.contributionPolicyPointers && {
              revision: current.contributionPolicyPointers.selectionRevision,
              selection: current.contributionPolicyPointers.selection,
            },
          }
        : {
            revision: current.workflowRevision,
            metric: current.metricSelection,
            time: current.timePolicySelection && {
              revision: current.timePolicySelection.revision,
              selection: current.timePolicySelection.selectionJson,
            },
            contribution: current.contributionPolicySelection && {
              revision: current.contributionPolicySelection.revision,
              selection: current.contributionPolicySelection.selectionJson,
            },
          };
    return sha256({
      scope: 'app-initial-draft-v1',
      activityId,
      userId: actor.id,
      memberId: actor.memberId,
      activity: current.activity,
      sessions: current.sessions,
      selectedTemplateVersionId: current.selectedTemplateVersionId,
      templateVersionId: current.templateVersionId,
      resolvedConfig: current.resolvedConfig,
      registrationForm: current.registrationForm,
      qualificationRuleSets: current.qualificationRuleSets,
      activityPlaces: current.activityPlaces,
      selected,
      cover: extra.coverAttachmentId,
      gallery: extra.galleryAttachmentIds,
      coverKey: extra.coverImageKey,
      galleryKeys: extra.galleryImageKeys,
      form: extra.registrationFormVersions,
      ruleVersions: extra.qualificationRuleSets,
      review: extra.publishReviews,
    });
  }

  async buildInitial(
    tx: PrismaTx,
    activityId: string,
    revalidate: () => Promise<void> = () => Promise.resolve(),
    expectedRegistrationFormVersion?: number | null,
  ): Promise<
    | ActivityPublishProposalSnapshotV7
    | ActivityPublishProposalSnapshotV8
    | ActivityPublishProposalSnapshotV9
  > {
    const current = await this.currentState(
      tx,
      activityId,
      true,
      true,
      true,
      true,
      true,
      true,
      expectedRegistrationFormVersion,
    );
    assertRegistrationPublishable(current.activity);
    this.assertProposalValid(current.activity, current.sessions);
    assertMapLocations(current.activity, current.sessions);
    const metric = this.currentV7MetricSelection(current);
    if (metric.selection === null) {
      throw new BizException(BizCode.ACTIVITY_METRIC_SELECTION_INVALID);
    }
    await lockActivityPublishMetricSelections(
      tx,
      [{ selection: metric.selection, historical: false }],
      revalidate,
    );
    const timePolicy = await this.currentV8TimePolicySelection(
      tx,
      current,
      current.activity,
      current.sessions,
      revalidate,
    );
    const contributionPolicy = await this.currentV9ContributionPolicySelection(
      tx,
      activityId,
      current,
      current.activity,
      current.sessions,
      revalidate,
    );
    if (contributionPolicy !== null) {
      return this.toSnapshotV9(
        current,
        current.activity,
        current.sessions,
        current.templateVersionId,
        current.resolvedConfig,
        current.registrationForm,
        current.qualificationRuleSets,
        metric.fields,
        metric.fields,
        true,
        timePolicy?.fields ?? { timePolicyPointers: null },
        timePolicy?.fields ?? { timePolicyPointers: null },
        timePolicy !== null,
        contributionPolicy.fields,
        contributionPolicy.fields,
        true,
      );
    }
    // Legacy activities still use their exact V7 write path.  Once an Activity owns a
    // time-policy selection, V8 is mandatory so the later RuleSnapshot cannot lose that fact.
    if (timePolicy !== null) {
      return this.toSnapshotV8(
        current,
        current.activity,
        current.sessions,
        current.templateVersionId,
        current.resolvedConfig,
        current.registrationForm,
        current.qualificationRuleSets,
        metric.fields,
        metric.fields,
        true,
        timePolicy.fields,
        timePolicy.fields,
        true,
      );
    }
    return this.toSnapshotV7(
      current,
      current.activity,
      current.sessions,
      current.templateVersionId,
      current.resolvedConfig,
      current.registrationForm,
      current.qualificationRuleSets,
      metric.fields,
      metric.fields,
      true,
    );
  }

  async buildChange(
    tx: PrismaTx,
    activityId: string,
    dto: ChangeReviewDto,
    revalidate: () => Promise<void> = () => Promise.resolve(),
  ): Promise<
    | ActivityPublishProposalSnapshotV7
    | ActivityPublishProposalSnapshotV8
    | ActivityPublishProposalSnapshotV9
  > {
    // Legacy activities retain the complete V7 envelope.  A configured time-policy selection is
    // an Activity-owned fact, so its next review must use V8 rather than silently dropping it.
    const current = await this.currentState(tx, activityId, true, true, true, true, true, true);
    const activity = clone(current.activity);
    const sessions = clone(current.sessions);
    if (dto.activityPatch.content !== undefined) {
      await assertActivityMarkdownReferences(
        tx,
        activityId,
        dto.activityPatch.content,
        current.activity.content,
      );
    }
    const nextOnline = dto.activityPatch.isOnline ?? activity.isOnline ?? false;
    const modeChanged = nextOnline !== (activity.isOnline ?? false);
    assertLocationEdit(
      nextOnline,
      {
        address: activity.location,
        longitude: activity.locationLongitude,
        latitude: activity.locationLatitude,
      },
      {
        address: dto.activityPatch.location?.trim(),
        longitude: dto.activityPatch.locationLongitude,
        latitude: dto.activityPatch.locationLatitude,
        locationSupplement: dto.activityPatch.locationSupplement,
        modeChanged,
      },
    );
    for (const patch of dto.sessions.update) {
      const session = sessions.find((s) => s.sessionId === patch.sessionId);
      if (session)
        assertLocationEdit(
          nextOnline,
          {
            address: session.locationText,
            longitude: session.longitude,
            latitude: session.latitude,
          },
          {
            address: patch.locationText?.trim(),
            longitude: patch.longitude,
            latitude: patch.latitude,
            locationSupplement: patch.locationSupplement,
            modeChanged,
          },
        );
    }
    this.applyActivityPatch(activity, dto.activityPatch as unknown as Partial<ProposalActivity>);
    if (modeChanged && nextOnline) {
      activity.locationLongitude = activity.locationLatitude = null;
      activity.locationSupplement = cleanSupplement(dto.activityPatch.locationSupplement);
      for (const session of sessions) {
        if (
          session.statusCode !== 'scheduled' ||
          dto.sessions.cancel.some((item) => item.sessionId === session.sessionId)
        )
          continue;
        // Do not turn a street address into an online meeting instruction on approval.
        const change = dto.sessions.update.find((item) => item.sessionId === session.sessionId);
        if (!change?.locationText?.trim()) invalidMapLocation();
        session.locationSupplement = cleanSupplement(change.locationSupplement);
        session.longitude = session.latitude = null;
      }
    }
    this.applySessionCollections(sessions, dto);
    this.applyPositionCollections(sessions, dto);
    this.sortCollections(sessions);
    assertRegistrationPublishable(activity);
    this.assertProposalValid(activity, sessions);
    assertMapLocations(activity, sessions);

    const template = current.directCreation
      ? null
      : await this.findTemplate(tx, current.selectedTemplateVersionId, activity.activityTypeCode);
    const resolvedConfig = this.resolveConfig(activity, sessions, template);
    const registrationForm =
      dto.registrationForm === undefined
        ? current.registrationForm
        : dto.registrationForm === null
          ? null
          : (() => {
              const canonical = canonicalizeRegistrationFormDefinitionForB3(dto.registrationForm);
              // Existing legacy change-review clients remain valid for legacy Forms, but cannot
              // replace a B3 governed active Form with an object that omits governance.
              if (
                current.registrationForm !== null &&
                canonical.mode === 'legacy' &&
                canonicalizeRegistrationFormDefinition(current.registrationForm.definition).mode ===
                  'governed'
              ) {
                throw new BizException(BizCode.BAD_REQUEST);
              }
              return { definition: canonical.definition, schemaHash: canonical.schemaHash };
            })();
    const qualificationRuleSets = this.applyQualificationRuleSetCollections(
      sessions,
      dto.qualificationRuleSets,
      current.qualificationRuleSets,
    );
    const baseMetric = this.currentV7MetricSelection(current);
    const targetMetric = this.targetV7MetricSelection(baseMetric, dto);
    await lockActivityPublishMetricSelections(
      tx,
      targetMetric.selection === null
        ? []
        : [
            {
              selection: targetMetric.selection,
              historical: !targetMetric.explicit,
            },
          ],
      revalidate,
    );
    const baseTimePolicy = await this.currentV8TimePolicySelection(
      tx,
      current,
      current.activity,
      current.sessions,
      revalidate,
    );
    const targetTimePolicy = await this.targetV8TimePolicySelection(
      tx,
      baseTimePolicy,
      dto,
      activity,
      sessions,
      revalidate,
    );
    const baseContributionPolicy = await this.currentV9ContributionPolicySelection(
      tx,
      activityId,
      current,
      current.activity,
      current.sessions,
      revalidate,
    );
    const targetContributionPolicy = await this.targetV9ContributionPolicySelection(
      tx,
      activityId,
      baseContributionPolicy,
      dto,
      activity,
      sessions,
      revalidate,
    );
    if (baseContributionPolicy !== null || targetContributionPolicy !== null) {
      if (targetContributionPolicy === null) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      const snapshot = this.toSnapshotV9(
        current,
        activity,
        sessions,
        template?.id ?? null,
        resolvedConfig,
        registrationForm,
        qualificationRuleSets,
        baseMetric.fields,
        targetMetric.fields,
        targetMetric.explicit,
        baseTimePolicy?.fields ?? { timePolicyPointers: null },
        targetTimePolicy?.fields ?? { timePolicyPointers: null },
        targetTimePolicy?.explicit ?? false,
        baseContributionPolicy?.fields ?? { contributionPolicyPointers: null },
        targetContributionPolicy.fields,
        targetContributionPolicy.explicit,
      );
      if (
        this.hashTargetV9(
          activity,
          sessions,
          template?.id ?? null,
          resolvedConfig,
          registrationForm,
          qualificationRuleSets,
          this.v9Fields(
            current,
            activity,
            targetMetric.fields,
            targetTimePolicy?.fields ?? { timePolicyPointers: null },
            targetContributionPolicy.fields,
          ),
        ) === snapshot.baseSnapshotHash
      ) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      return snapshot;
    }
    if (baseTimePolicy !== null || targetTimePolicy !== null) {
      if (targetTimePolicy === null) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      const snapshot = this.toSnapshotV8(
        current,
        activity,
        sessions,
        template?.id ?? null,
        resolvedConfig,
        registrationForm,
        qualificationRuleSets,
        baseMetric.fields,
        targetMetric.fields,
        targetMetric.explicit,
        baseTimePolicy?.fields ?? { timePolicyPointers: null },
        targetTimePolicy.fields,
        targetTimePolicy.explicit,
      );
      if (
        this.hashTargetV8(
          activity,
          sessions,
          template?.id ?? null,
          resolvedConfig,
          registrationForm,
          qualificationRuleSets,
          this.v8Fields(current, activity, targetMetric.fields, targetTimePolicy.fields),
        ) === snapshot.baseSnapshotHash
      ) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      return snapshot;
    }
    const snapshot = this.toSnapshotV7(
      current,
      activity,
      sessions,
      template?.id ?? null,
      resolvedConfig,
      registrationForm,
      qualificationRuleSets,
      baseMetric.fields,
      targetMetric.fields,
      targetMetric.explicit,
    );
    if (
      this.hashTargetV7(
        activity,
        sessions,
        template?.id ?? null,
        resolvedConfig,
        registrationForm,
        qualificationRuleSets,
        this.v7Fields(current, activity, targetMetric.fields),
      ) === snapshot.baseSnapshotHash
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    return snapshot;
  }

  async rebuildCurrent(
    tx: PrismaTx,
    activityId: string,
    schemaVersion: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9,
  ): Promise<{ workflowRevision: number; snapshotHash: string }> {
    // Historical v2 approvals must retain their former read/hashing behavior: do not touch the
    // Form tables at all while reconstructing a v2 stale guard.
    // Keep the historic call shapes literal: several old schema branches intentionally prove
    // which facts they do *not* read. V7 is the only branch that loads the Activity-owned
    // metric-selection columns and catalogue closure.
    const current =
      schemaVersion === 7 || schemaVersion === 8 || schemaVersion === 9
        ? await this.currentState(
            tx,
            activityId,
            true,
            true,
            true,
            true,
            schemaVersion === 8 || schemaVersion === 9,
            schemaVersion === 9,
          )
        : await this.currentState(
            tx,
            activityId,
            schemaVersion !== 2,
            schemaVersion === 5 || schemaVersion === 6,
            schemaVersion === 6,
          );
    const currentTimePolicy =
      schemaVersion === 8 || schemaVersion === 9
        ? await this.currentV8TimePolicySelection(tx, current, current.activity, current.sessions)
        : null;
    const currentContributionPolicy =
      schemaVersion === 9
        ? await this.currentV9ContributionPolicySelection(
            tx,
            activityId,
            current,
            current.activity,
            current.sessions,
          )
        : null;
    return {
      workflowRevision: current.workflowRevision,
      snapshotHash:
        schemaVersion === 2
          ? this.hashTarget(
              current.activity,
              current.sessions,
              current.templateVersionId,
              current.resolvedConfig,
            )
          : schemaVersion === 3
            ? this.hashTargetV3(
                current.activity,
                current.sessions,
                current.templateVersionId,
                current.resolvedConfig,
                current.registrationForm,
              )
            : schemaVersion === 4
              ? this.hashTargetV4(
                  current.activity,
                  current.sessions,
                  current.templateVersionId,
                  current.resolvedConfig,
                  current.registrationForm,
                )
              : schemaVersion === 5
                ? this.hashTargetV5(
                    current.activity,
                    current.sessions,
                    current.templateVersionId,
                    current.resolvedConfig,
                    current.registrationForm,
                    current.qualificationRuleSets,
                  )
                : schemaVersion === 6
                  ? this.hashTargetV6(
                      current.activity,
                      current.sessions,
                      current.templateVersionId,
                      current.resolvedConfig,
                      current.registrationForm,
                      current.qualificationRuleSets,
                      this.v6Fields(current, current.activity),
                    )
                  : schemaVersion === 7
                    ? this.hashTargetV7(
                        current.activity,
                        current.sessions,
                        current.templateVersionId,
                        current.resolvedConfig,
                        current.registrationForm,
                        current.qualificationRuleSets,
                        this.v7Fields(
                          current,
                          current.activity,
                          this.currentV7MetricSelection(current).fields,
                        ),
                      )
                    : schemaVersion === 8
                      ? this.hashTargetV8(
                          current.activity,
                          current.sessions,
                          current.templateVersionId,
                          current.resolvedConfig,
                          current.registrationForm,
                          current.qualificationRuleSets,
                          this.v8Fields(
                            current,
                            current.activity,
                            this.currentV7MetricSelection(current).fields,
                            currentTimePolicy?.fields ?? { timePolicyPointers: null },
                          ),
                        )
                      : this.hashTargetV9(
                          current.activity,
                          current.sessions,
                          current.templateVersionId,
                          current.resolvedConfig,
                          current.registrationForm,
                          current.qualificationRuleSets,
                          this.v9Fields(
                            current,
                            current.activity,
                            this.currentV7MetricSelection(current).fields,
                            currentTimePolicy?.fields ?? { timePolicyPointers: null },
                            currentContributionPolicy?.fields ?? {
                              contributionPolicyPointers: null,
                            },
                          ),
                        ),
    };
  }

  async getTemplateResolution(
    tx: PrismaTx,
    activityId: string,
  ): Promise<ActivityTemplateResolution> {
    // Resolved template config has no Form dependency. Keeping this false preserves the
    // historical v2 approval read path; v3/v4 read the active Form pointer through their
    // snapshot-specific paths.
    return (await this.currentState(tx, activityId, false, false)).resolvedConfig;
  }

  isSnapshot(value: Prisma.JsonValue): boolean {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const row = value as Record<string, unknown>;
    return (
      (row.schemaVersion === 2 ||
        row.schemaVersion === 3 ||
        row.schemaVersion === 4 ||
        row.schemaVersion === 5 ||
        row.schemaVersion === 6 ||
        row.schemaVersion === 7 ||
        row.schemaVersion === 8 ||
        row.schemaVersion === 9) &&
      typeof row.snapshotHash === 'string'
    );
  }

  async parseStoredSnapshot(
    tx: PrismaTx,
    activityId: string,
    value: Prisma.JsonValue,
  ): Promise<ActivityPublishProposalSnapshot> {
    if (!this.isSnapshot(value) || (value as { schemaVersion: number }).schemaVersion !== 9) {
      return this.parseSnapshot(value);
    }
    try {
      const snapshot = value as unknown as ActivityPublishProposalSnapshotV9;
      const archived = await Promise.all(
        [snapshot.base, snapshot].map(async (fields) => {
          const { contributionPolicyPointers: pointers } =
            parseActivityPublishProposalV9ContributionPolicyFields({
              contributionPolicyPointers: fields.contributionPolicyPointers,
            });
          return pointers === null
            ? []
            : readArchivedContributionPolicyPositions(
                tx,
                activityId,
                pointers.selection,
                this.v9PositionTargets(fields.sessions),
              );
        }),
      );
      const verifiedArchives = new Set(
        archived
          .flat()
          .map(({ sessionId, id }) =>
            contributionPolicyPositionReferenceKey({ sessionId, positionId: id }),
          ),
      );
      return this.parseSnapshotWithArchives(value, verifiedArchives);
    } catch (error) {
      if (error instanceof TypeError)
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      throw error;
    }
  }

  parseSnapshot(value: Prisma.JsonValue): ActivityPublishProposalSnapshot {
    return this.parseSnapshotWithArchives(value, new Set());
  }

  private parseSnapshotWithArchives(
    value: Prisma.JsonValue,
    verifiedArchives: ReadonlySet<string>,
  ): ActivityPublishProposalSnapshot {
    if (!this.isSnapshot(value))
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    const snapshot = value as unknown as ActivityPublishProposalSnapshot;
    try {
      if (snapshot.schemaVersion === 6) this.assertSnapshotV6Envelope(snapshot);
      if (snapshot.schemaVersion === 7) this.assertSnapshotV7Envelope(snapshot);
      if (snapshot.schemaVersion === 8) this.assertSnapshotV8Envelope(snapshot);
      if (snapshot.schemaVersion === 9) this.assertSnapshotV9Envelope(snapshot);
      const { snapshotHash, ...unsigned } = snapshot;
      if (sha256(unsigned) !== snapshotHash) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      this.assertProposalValid(snapshot.activity, snapshot.sessions);
      if (
        snapshot.schemaVersion === 3 ||
        snapshot.schemaVersion === 4 ||
        snapshot.schemaVersion === 5 ||
        snapshot.schemaVersion === 6 ||
        snapshot.schemaVersion === 7 ||
        snapshot.schemaVersion === 8 ||
        snapshot.schemaVersion === 9
      ) {
        this.assertSnapshotFormTarget(snapshot.registrationForm);
        this.assertSnapshotFormTarget(snapshot.base.registrationForm);
      }
      if (
        (snapshot.schemaVersion === 4 ||
          snapshot.schemaVersion === 5 ||
          snapshot.schemaVersion === 6 ||
          snapshot.schemaVersion === 7 ||
          snapshot.schemaVersion === 8 ||
          snapshot.schemaVersion === 9) &&
        (!isActivityAllocationModeCode(snapshot.activity.allocationModeCode) ||
          !isActivityAllocationModeCode(snapshot.base.activity.allocationModeCode))
      ) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      if (
        snapshot.schemaVersion === 5 ||
        snapshot.schemaVersion === 6 ||
        snapshot.schemaVersion === 7 ||
        snapshot.schemaVersion === 8 ||
        snapshot.schemaVersion === 9
      ) {
        this.assertSnapshotQualificationTarget(snapshot.qualificationRuleSets);
        this.assertSnapshotQualificationTarget(snapshot.base.qualificationRuleSets);
      }
      if (snapshot.schemaVersion === 6) {
        this.assertProposalValid(snapshot.base.activity, snapshot.base.sessions);
        this.assertSnapshotV6Fields(snapshot, snapshot.activity);
        this.assertSnapshotV6Fields(snapshot.base, snapshot.base.activity);
        if (
          snapshot.baseSnapshotHash !==
          this.hashTargetV6(
            snapshot.base.activity,
            snapshot.base.sessions,
            snapshot.base.templateVersionId,
            snapshot.base.resolvedConfig,
            snapshot.base.registrationForm,
            snapshot.base.qualificationRuleSets,
            snapshot.base,
          )
        ) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
      }
      if (snapshot.schemaVersion === 7) {
        this.assertProposalValid(snapshot.base.activity, snapshot.base.sessions);
        this.assertSnapshotV7Fields(snapshot, snapshot.activity);
        this.assertSnapshotV7Fields(snapshot.base, snapshot.base.activity);
        try {
          assertActivityPublishProposalV7MetricTransition(
            this.snapshotV7MetricFields(snapshot.base),
            this.snapshotV7MetricFields(snapshot),
          );
        } catch (error) {
          if (error instanceof TypeError) {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
          }
          throw error;
        }
        if (
          snapshot.baseSnapshotHash !==
          this.hashTargetV7(
            snapshot.base.activity,
            snapshot.base.sessions,
            snapshot.base.templateVersionId,
            snapshot.base.resolvedConfig,
            snapshot.base.registrationForm,
            snapshot.base.qualificationRuleSets,
            this.snapshotV7Fields(snapshot.base),
          )
        ) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
      }
      if (snapshot.schemaVersion === 8) {
        this.assertProposalValid(snapshot.base.activity, snapshot.base.sessions);
        this.assertSnapshotV8Fields(snapshot, snapshot.activity);
        this.assertSnapshotV8Fields(snapshot.base, snapshot.base.activity);
        try {
          assertActivityPublishProposalV7MetricTransition(
            this.snapshotV7MetricFields(snapshot.base),
            this.snapshotV7MetricFields(snapshot),
          );
          this.assertV8TimePolicyTransition(snapshot.base, snapshot);
          this.assertV8TimePolicyTargets(
            snapshot.base,
            snapshot.base.activity,
            snapshot.base.sessions,
          );
          this.assertV8TimePolicyTargets(snapshot, snapshot.activity, snapshot.sessions);
        } catch (error) {
          if (error instanceof TypeError) {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
          }
          throw error;
        }
        if (
          snapshot.baseSnapshotHash !==
          this.hashTargetV8(
            snapshot.base.activity,
            snapshot.base.sessions,
            snapshot.base.templateVersionId,
            snapshot.base.resolvedConfig,
            snapshot.base.registrationForm,
            snapshot.base.qualificationRuleSets,
            this.snapshotV8Fields(snapshot.base),
          )
        ) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
      }
      if (snapshot.schemaVersion === 9) {
        this.assertProposalValid(snapshot.base.activity, snapshot.base.sessions);
        this.assertSnapshotV9Fields(snapshot, snapshot.activity);
        this.assertSnapshotV9Fields(snapshot.base, snapshot.base.activity);
        try {
          assertActivityPublishProposalV7MetricTransition(
            this.snapshotV7MetricFields(snapshot.base),
            this.snapshotV7MetricFields(snapshot),
          );
          this.assertV8TimePolicyTransition(snapshot.base, snapshot);
          this.assertV8TimePolicyTargets(
            snapshot.base,
            snapshot.base.activity,
            snapshot.base.sessions,
          );
          this.assertV8TimePolicyTargets(snapshot, snapshot.activity, snapshot.sessions);
          this.assertV9ContributionPolicyTransition(snapshot.base, snapshot);
          this.assertV9ContributionPolicyTargets(
            snapshot.base,
            snapshot.base.activity,
            snapshot.base.sessions,
            verifiedArchives,
          );
          this.assertV9ContributionPolicyTargets(
            snapshot,
            snapshot.activity,
            snapshot.sessions,
            verifiedArchives,
          );
        } catch (error) {
          if (error instanceof TypeError) {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
          }
          throw error;
        }
        if (
          snapshot.baseSnapshotHash !==
          this.hashTargetV9(
            snapshot.base.activity,
            snapshot.base.sessions,
            snapshot.base.templateVersionId,
            snapshot.base.resolvedConfig,
            snapshot.base.registrationForm,
            snapshot.base.qualificationRuleSets,
            this.snapshotV9Fields(snapshot.base),
          )
        ) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
      }
      return snapshot;
    } catch (error) {
      // New V6/V7 are structurally strict: malformed JSON must never turn a corrupt persisted
      // snapshot into an unexpected 500. Historical parser behavior is intentionally untouched.
      if (
        (snapshot.schemaVersion === 6 ||
          snapshot.schemaVersion === 7 ||
          snapshot.schemaVersion === 8 ||
          snapshot.schemaVersion === 9) &&
        !(error instanceof BizException)
      ) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  /**
   * Apply order is intentionally visible and mechanically asserted by the batch-3 suite:
   * Activity → Sessions → Positions → batch-4 Form/Rules → batch-4 capacity projector →
   * session-cancellation effects → population revision. Do not fold steps into a neighbouring
   * write.
   *
   * ⚠️ 场次取消联动必须排在 `capacityBuckets.apply()` **之后**:投影器对「掉出目标集但
   * occupied ≠ 0 的桶」是 failClosed —— 也就是「该场次还有人占着名额就不许取消」这条闸。
   * 先跑投影器,联动才只会看到已经过闸的场次。
   */
  async apply(
    tx: PrismaTx,
    activityId: string,
    snapshot: ActivityPublishProposalSnapshot,
    input: {
      publish: boolean;
      publishedByUserId: string;
      publishedByUserRole: Role;
      at: Date;
      /** 稳定批次键(审核 id),让取消通知的 eventKey / cohortKey 在重放时不漂。 */
      versionKey: string;
      auditMeta: AuditMeta;
      timePolicyPublishReview?: {
        readonly reviewId: string;
        readonly expectedSelectionRevision: number;
        readonly proposalSelectionHash: string;
        readonly actor: CurrentUserPayload;
        readonly revalidate: () => Promise<CurrentUserPayload>;
      };
      contributionPolicyPublishReview?: {
        readonly reviewId: string;
        readonly expectedSelectionRevision: number;
        readonly proposalSelectionHash: string;
        readonly actor: CurrentUserPayload;
        readonly revalidate: () => Promise<CurrentUserPayload>;
      };
    },
  ): Promise<{
    workflowRevision: number;
    resolvedConfig:
      | ActivityTemplateResolution
      | ActivityTemplateResolutionWithRegistrationForm
      | ActivityTemplateResolutionWithQualificationRules
      | ActivityTemplateResolutionWithSnapshotV6
      | ActivityTemplateResolutionWithSnapshotV7
      | ActivityTemplateResolutionWithSnapshotV8
      | ActivityTemplateResolutionWithSnapshotV9;
  }> {
    if (input.publish) {
      assertEmergencyFormalPublicationAllowed(
        await tx.activityEmergencyInitiation.findUnique({
          where: { activityId },
          select: { id: true },
        }),
      );
    }
    assertRegistrationPublishable(snapshot.activity);
    // 「本次由 scheduled 变成 cancelled」的场次必须在 applySessions 落库**之前**读 ——
    // 落库之后 DB 里全是 cancelled,分不出「这次刚取消」与「上次就已经取消」,联动会对
    // 早已取消的场次重复发通知。一次查完,不逐个场次查。
    const newlyCancelledSessionIds = await this.resolveNewlyCancelledSessionIds(
      tx,
      activityId,
      snapshot.sessions,
    );
    // AC-010:改期检测必须在 applySessions **之前**取(取的是「旧窗 vs 提案窗」的差异),
    // 联动本身在 apply 之后落(重签冻结的是新窗)。
    const rescheduledSessionIds = await this.resolveRescheduledSessionIds(
      tx,
      activityId,
      snapshot.sessions,
      snapshot.base.activity.startAt !== snapshot.activity.startAt ||
        snapshot.base.activity.endAt !== snapshot.activity.endAt,
    );
    await this.applyActivity(
      tx,
      activityId,
      snapshot.activity,
      snapshot.schemaVersion === 4 ||
        snapshot.schemaVersion === 5 ||
        snapshot.schemaVersion === 6 ||
        snapshot.schemaVersion === 7 ||
        snapshot.schemaVersion === 8 ||
        snapshot.schemaVersion === 9
        ? snapshot.activity.allocationModeCode
        : undefined,
      (snapshot.schemaVersion === 7 ||
        snapshot.schemaVersion === 8 ||
        snapshot.schemaVersion === 9) &&
        this.v7MetricSelectionWrites(snapshot)
        ? this.snapshotV7MetricFields(snapshot)
        : undefined,
    );
    if (!input.publish && snapshot.base) {
      await syncApprovedActivityPlace(tx, activityId, snapshot.base.activity, snapshot.activity);
    }
    const sessionIds = await this.applySessions(
      tx,
      activityId,
      snapshot.sessions,
      input.at,
      input.publish ? undefined : snapshot.base?.sessions,
    );
    const positionIds = await this.applyPositions(
      tx,
      activityId,
      snapshot.sessions,
      sessionIds,
      input.at,
    );
    let v8TimePolicyPointers: ActivityRuleSnapshotV8TimePolicyPointers | null = null;
    if (snapshot.schemaVersion === 8 || snapshot.schemaVersion === 9) {
      const proposal = parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: snapshot.timePolicyPointers,
      }).timePolicyPointers;
      if (proposal !== null) {
        if (!input.timePolicyPublishReview) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        const physicalSelection = this.materializeV8Selection(
          proposal.selection,
          proposal.referenceKinds,
          sessionIds,
          positionIds,
        );
        const frozen = await this.timePolicySelections.applyPublishReviewSelectionWithinTransaction(
          {
            tx,
            activityId,
            selection: physicalSelection,
            expectedSelectionRevision: input.timePolicyPublishReview.expectedSelectionRevision,
            actor: input.timePolicyPublishReview.actor,
            meta: input.auditMeta,
            publishReviewId: input.timePolicyPublishReview.reviewId,
            proposalSelectionHash: input.timePolicyPublishReview.proposalSelectionHash,
            revalidate: input.timePolicyPublishReview.revalidate,
          },
        );
        const physicalSessions = this.materializeV8Sessions(
          snapshot.sessions,
          sessionIds,
          positionIds,
        );
        const physical = await this.resolveV8TimePolicySelection(
          tx,
          frozen.selection,
          frozen.revision,
          snapshot.activity,
          physicalSessions,
          async () => {
            await input.timePolicyPublishReview!.revalidate();
          },
        );
        const resolved = physical.fields.timePolicyPointers;
        if (resolved === null) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        v8TimePolicyPointers = {
          ...resolved,
          proposalSelectionHash: proposal.proposalSelectionHash,
          selectionRevisionId: frozen.selectionRevisionId,
          selectionRevision: frozen.revision,
          selectionHash: frozen.selectionHash,
          selection: frozen.selection,
        };
      }
    }
    let v9ContributionPolicyPointers: ActivityRuleSnapshotV9ContributionPolicyPointers | null =
      null;
    if (snapshot.schemaVersion === 9) {
      const proposal = this.snapshotV9Fields(snapshot).contributionPolicyPointers;
      if (proposal === null || !input.contributionPolicyPublishReview) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      const archived = await readArchivedContributionPolicyPositions(
        tx,
        activityId,
        proposal.selection,
        this.v9PositionTargets(snapshot.sessions),
      );
      const physicalSelection = this.materializeV9Selection(
        proposal.selection,
        proposal.referenceKinds,
        sessionIds,
        positionIds,
        archived,
      );
      const frozen =
        await this.contributionPolicySelections.applyPublishReviewSelectionWithinTransaction({
          tx,
          activityId,
          selection: physicalSelection,
          expectedSelectionRevision:
            input.contributionPolicyPublishReview.expectedSelectionRevision,
          actor: input.contributionPolicyPublishReview.actor,
          meta: input.auditMeta,
          publishReviewId: input.contributionPolicyPublishReview.reviewId,
          proposalSelectionHash: input.contributionPolicyPublishReview.proposalSelectionHash,
          revalidate: input.contributionPolicyPublishReview.revalidate,
        });
      const revision = await tx.activityContributionPolicySelectionRevision.findUniqueOrThrow({
        where: { id: frozen.selectionRevisionId },
        select: { templateId: true, templateDefinitionHash: true },
      });
      const templateSelection = await this.loadV9TemplateSelection(
        tx,
        revision.templateId,
        revision.templateDefinitionHash,
      );
      const physicalSessions = this.materializeV8Sessions(
        snapshot.sessions,
        sessionIds,
        positionIds,
      );
      const physical = await this.resolveV9ContributionPolicySelection(
        tx,
        activityId,
        frozen.selection,
        templateSelection,
        frozen.revision,
        snapshot.activity,
        physicalSessions,
        async () => {
          await input.contributionPolicyPublishReview!.revalidate();
        },
      );
      const resolved = physical.fields.contributionPolicyPointers;
      if (resolved === null) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      v9ContributionPolicyPointers = {
        ...resolved,
        proposalSelectionHash: activityContributionPolicySelectionHash(frozen.selection),
        selectionRevisionId: frozen.selectionRevisionId,
        selectionRevision: frozen.revision,
        selectionHash: frozen.selectionHash,
        selection: frozen.selection,
      };
    }
    let registrationForm: RegistrationFormResolvedConfig | null = null;
    if (
      snapshot.schemaVersion === 3 ||
      snapshot.schemaVersion === 4 ||
      snapshot.schemaVersion === 5 ||
      snapshot.schemaVersion === 6 ||
      snapshot.schemaVersion === 7 ||
      snapshot.schemaVersion === 8 ||
      snapshot.schemaVersion === 9
    ) {
      const currentActivity = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { workflowRevision: true },
      });
      registrationForm = await this.registrationForms.applyPublishedTarget(tx, {
        activityId,
        requestType: input.publish ? 'initial' : 'change',
        target: snapshot.registrationForm,
        nextWorkflowRevision: currentActivity.workflowRevision + 1,
        at: input.at,
      });
    } else {
      await this.applyFormAndRulesPlaceholder(tx, activityId);
    }
    const qualificationRuleSets =
      snapshot.schemaVersion === 5 ||
      snapshot.schemaVersion === 6 ||
      snapshot.schemaVersion === 7 ||
      snapshot.schemaVersion === 8 ||
      snapshot.schemaVersion === 9
        ? await this.qualificationRules.applyPublishedTarget(tx, {
            activityId,
            requestType: input.publish ? 'initial' : 'change',
            target: snapshot.qualificationRuleSets,
            sessionIds,
            positionIds,
          })
        : [];
    const expanded =
      !input.publish && capacityIncreased(snapshot)
        ? await lockExpandedReviewTargets(tx, activityId, input.at)
        : undefined;
    await this.capacityBuckets.apply(tx, activityId);
    // ADV-018 / AC-010：单场次取消的人员 / 二维码 / 通知 / 结算人口四格联动。
    // 第 5 批交付了二维码链却没回来接这个位置（原为 applyQrCredentialsPlaceholder 空桩）。
    await activitySessionCancellationEffects.applyInTransactionTrusted(
      tx,
      { notificationProducer: this.notificationProducer, auditLogs: this.auditLogs },
      {
        activityId,
        cancelledSessionIds: newlyCancelledSessionIds,
        versionKey: input.versionKey,
        at: input.at,
        actorUserId: input.publishedByUserId,
        actorRoleSnap: input.publishedByUserRole,
        auditMeta: input.auditMeta,
      },
    );
    // AC-010 改期联动(维护者 2026-08-28 拍板「作废旧码重签」):排在 applySessions 之后,
    // 与取消联动同一事务;通知 / 人口 / 名额格不重复动(见该文件头注的格子对照表)。
    if (rescheduledSessionIds.length > 0) {
      // 惰性读取:没有改期就不需要密钥(单元测试的 ConfigService 桩可能没提供 jwt 段)。
      // 本服务的 ConfigService 是按 activities 侧 AppConfig 收窄的类型,其 Path 不含 jwt 段;
      // 密钥真源与 AttendanceQrCredentialService 同一处 —— 这里一次性窄 cast 取值,
      // 不引入第二份配置读取(改全局 AppConfig 形状属另一刀)。
      const jwt = (this.config as unknown as import('@nestjs/config').ConfigService).get<{
        secret: string;
      }>('jwt');
      if (jwt === undefined || typeof jwt.secret !== 'string') {
        throw new Error('jwt.config 未加载');
      }
      await activitySessionRescheduleEffects.applyInTransactionTrusted(
        { auditLogs: this.auditLogs },
        tx,
        {
          activityId,
          rescheduledSessionIds,
          versionKey: input.versionKey,
          at: input.at,
          actorUserId: input.publishedByUserId,
          actorRoleSnap: input.publishedByUserRole,
          auditMeta: input.auditMeta,
          jwtSecret: jwt.secret,
        },
      );
    }
    if (expanded?.size) {
      const promotedAt = new Date();
      const current = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { id: true, title: true, endAt: true, statusCode: true },
      });
      const promoted = await restoreReviewQueue(
        tx,
        current,
        {
          promotedAt,
          actorUser: { id: input.publishedByUserId, role: input.publishedByUserRole },
          auditMeta: input.auditMeta,
        },
        new ActivityRegistrationAuditRecorder(this.auditLogs),
        expanded,
      );
      if (promoted.length) {
        await this.notificationProducer.enqueueWaitlistPromotions(tx, {
          activityTitle: current.title,
          promoted,
          cohort: await freezeRegistrationRoster(tx, {
            cohortKey: 'waitlist-promote:' + input.versionKey,
            aggregateType: 'activity_registration',
            aggregateIds: promoted.map((item) => item.registrationId),
            memberIds: promoted.map((item) => item.memberId),
            basisRef: [input.versionKey],
            at: promotedAt,
          }),
        });
      }
    }
    const activity = await tx.activity.update({
      where: { id: activityId },
      data: {
        ...(input.publish
          ? { statusCode: 'published', publishedBy: input.publishedByUserId, publishedAt: input.at }
          : {}),
        workflowRevision: { increment: 1 },
        currentPopulationRevision: { increment: 1 },
      },
      select: { workflowRevision: true },
    });
    // The existing rule resolution is frozen when the proposal is submitted. v3/v4 append this
    // approval's compact active Form pointer; they must not re-resolve a template that changed
    // while the review was pending.
    const policySessions =
      snapshot.schemaVersion === 8 || snapshot.schemaVersion === 9
        ? this.freezePolicySnapshotSessions(snapshot, sessionIds, positionIds)
        : undefined;
    const resolvedConfig =
      snapshot.schemaVersion === 5
        ? { ...snapshot.resolvedConfig, registrationForm, qualificationRuleSets }
        : snapshot.schemaVersion === 6
          ? {
              ...snapshot.resolvedConfig,
              registrationForm,
              qualificationRuleSets,
              ...this.snapshotV6Fields(snapshot),
            }
          : snapshot.schemaVersion === 7
            ? {
                ...snapshot.resolvedConfig,
                registrationForm,
                qualificationRuleSets,
                ...this.snapshotV7Fields(snapshot),
              }
            : snapshot.schemaVersion === 8
              ? {
                  ...snapshot.resolvedConfig,
                  sessions: policySessions!,
                  registrationForm,
                  qualificationRuleSets,
                  ...this.snapshotV8Fields(snapshot),
                  timePolicyPointers: v8TimePolicyPointers,
                }
              : snapshot.schemaVersion === 9
                ? {
                    ...snapshot.resolvedConfig,
                    sessions: policySessions!,
                    registrationForm,
                    qualificationRuleSets,
                    ...this.snapshotV9Fields(snapshot),
                    timePolicyPointers: v8TimePolicyPointers,
                    contributionPolicyPointers: v9ContributionPolicyPointers,
                  }
                : snapshot.schemaVersion === 3 || snapshot.schemaVersion === 4
                  ? { ...snapshot.resolvedConfig, registrationForm }
                  : await this.getTemplateResolution(tx, activityId);
    return { workflowRevision: activity.workflowRevision, resolvedConfig };
  }

  private async currentState(
    tx: PrismaTx,
    activityId: string,
    includeRegistrationForm: boolean = true,
    includeQualificationRules: boolean = true,
    includeV6Facts: boolean = false,
    includeV7Facts: boolean = false,
    includeV8Facts: boolean = false,
    includeV9Facts: boolean = false,
    expectedRegistrationFormVersion?: number | null,
  ): Promise<CurrentProposalState> {
    const row = await tx.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: includeV7Facts ? proposalActivitySelectV7 : proposalActivitySelect,
    });
    const activity: ProposalActivity = {
      title: row.title,
      activityTypeCode: row.activityTypeCode,
      allocationModeCode: row.allocationModeCode,
      organizationId: row.organizationId,
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
      location: row.location,
      ...(row.isOnline ? { isOnline: true } : {}),
      ...(row.locationSupplement ? { locationSupplement: row.locationSupplement } : {}),
      description: row.description,
      capacity: row.capacity,
      genderRequirementCode: row.genderRequirementCode,
      registrationDeadline: iso(row.registrationDeadline),
      registrationNotes: row.registrationNotes,
      isPublicRegistration: row.isPublicRegistration,
      requiresInsurance: row.requiresInsurance,
      registrationSchema: clone(row.registrationSchema),
      // P2-14 刀 B:两列已 DROP;此前它们恒为 null(零写入路径 + 起刀当日全库实测非空计数为 0),
      // 写死 `null` 与原来的 `row.coverImageUrl` / `clone(row.galleryImageUrls)` 取值逐字相同,
      // 于是 `snapshotHash` 一位不变。键为何不能删见 `activity-proposal.types.ts` 注释。
      coverImageUrl: null,
      galleryImageUrls: null,
      content: clone(row.content),
      locationLongitude: decimal(row.locationLongitude),
      locationLatitude: decimal(row.locationLatitude),
      registrationModeCode: row.registrationModeCode,
      visibilityCode: row.visibilityCode,
      defaultCheckInRadiusMeters: row.defaultCheckInRadiusMeters,
      defaultLocationRequired: row.defaultLocationRequired,
      archiveWaitingDays: row.archiveWaitingDays,
    };
    const sessions: ProposalSession[] = row.sessions.map((session) => ({
      sessionId: session.id,
      clientRef: null,
      code: session.code,
      name: session.name,
      startAt: session.startAt.toISOString(),
      endAt: session.endAt.toISOString(),
      locationText: session.locationText,
      ...(session.locationSupplement ? { locationSupplement: session.locationSupplement } : {}),
      meetingPoint: session.meetingPoint,
      executionPoint: session.executionPoint,
      evacuationPoint: session.evacuationPoint,
      longitude: decimal(session.longitude),
      latitude: decimal(session.latitude),
      capacity: session.capacity,
      checkInOpenAt: session.checkInOpenAt.toISOString(),
      checkInCloseAt: session.checkInCloseAt.toISOString(),
      checkOutOpenAt: session.checkOutOpenAt.toISOString(),
      checkOutCloseAt: session.checkOutCloseAt.toISOString(),
      preparationStartAt: iso(session.preparationStartAt),
      locationRequired: session.locationRequired,
      radiusMeters: session.radiusMeters,
      locationPolicySourceCode: session.locationPolicySourceCode,
      accuracyWarningMeters: session.accuracyWarningMeters,
      lateGraceMinutes: session.lateGraceMinutes,
      earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
      statusCode: session.statusCode,
      sortOrder: session.sortOrder,
      positions: session.positions.map((position) => ({
        positionId: position.id,
        clientRef: null,
        code: position.code,
        name: position.name,
        attendanceRoleCode: position.attendanceRoleCode,
        capacity: position.capacity,
        startAt: iso(position.startAt),
        endAt: iso(position.endAt),
        genderRequirementCode: position.genderRequirementCode,
        qualificationRuleSetId: position.qualificationRuleSetId,
        locationRequired: position.locationRequired,
        radiusMeters: position.radiusMeters,
        leaderMemberId: position.leaderMemberId,
        description: position.description,
        equipmentNotes: position.equipmentNotes,
        sortOrder: position.sortOrder,
        cancelled: false,
      })),
    }));
    this.sortCollections(sessions);
    const directCreation = skipsImplicitTemplate(row);
    const template = directCreation
      ? null
      : await this.findTemplate(tx, row.selectedTemplateVersionId, activity.activityTypeCode);
    let timePolicySelection: CurrentProposalState['timePolicySelection'];
    if (includeV8Facts) {
      const pointer = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          timePolicySelectionRevision: true,
          currentTimePolicySelectionRevisionId: true,
        },
      });
      if (
        (pointer.timePolicySelectionRevision === 0) !==
        (pointer.currentTimePolicySelectionRevisionId === null)
      ) {
        throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_REFERENCE_UNAVAILABLE);
      }
      if (pointer.timePolicySelectionRevision === 0) {
        timePolicySelection = null;
      } else {
        const revision = await tx.activityTimePolicySelectionRevision.findFirst({
          where: {
            id: pointer.currentTimePolicySelectionRevisionId!,
            activityId,
            revision: pointer.timePolicySelectionRevision,
          },
          select: {
            id: true,
            revision: true,
            selectionHash: true,
            selectionJson: true,
            itemCount: true,
          },
        });
        if (!revision) {
          throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_REFERENCE_UNAVAILABLE);
        }
        timePolicySelection = revision;
      }
    }
    let contributionPolicySelection: CurrentProposalState['contributionPolicySelection'];
    if (includeV9Facts) {
      const pointer = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          contributionPolicySelectionRevision: true,
          currentContributionPolicySelectionRevisionId: true,
        },
      });
      if (
        (pointer.contributionPolicySelectionRevision === 0) !==
        (pointer.currentContributionPolicySelectionRevisionId === null)
      ) {
        throw new BizException(
          BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_REFERENCE_UNAVAILABLE,
        );
      }
      if (pointer.contributionPolicySelectionRevision === 0) {
        contributionPolicySelection = null;
      } else {
        const revision = await tx.activityContributionPolicySelectionRevision.findFirst({
          where: {
            id: pointer.currentContributionPolicySelectionRevisionId!,
            activityId,
            revision: pointer.contributionPolicySelectionRevision,
          },
          select: {
            id: true,
            revision: true,
            selectionHash: true,
            selectionJson: true,
            itemCount: true,
            templateId: true,
            templateDefinitionHash: true,
          },
        });
        if (!revision) {
          throw new BizException(
            BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_REFERENCE_UNAVAILABLE,
          );
        }
        contributionPolicySelection = revision;
      }
    }
    return {
      workflowRevision: row.workflowRevision,
      activity,
      sessions,
      directCreation,
      selectedTemplateVersionId: row.selectedTemplateVersionId,
      templateVersionId: template?.id ?? null,
      resolvedConfig: this.resolveConfig(activity, sessions, template),
      registrationForm: includeRegistrationForm
        ? await this.registrationForms.currentTarget(
            tx,
            activityId,
            row.statusCode,
            expectedRegistrationFormVersion,
          )
        : null,
      qualificationRuleSets: includeQualificationRules
        ? await this.qualificationRules.currentTarget(tx, activityId, row.statusCode)
        : { ruleSets: [] },
      // v2-v5 must not touch ActivityPlace at all. v6 alone reads this minimal local projection;
      // no PlacePreset relation is selected or dereferenced.
      activityPlaces: includeV6Facts ? await this.currentActivityPlaces(tx, activityId) : [],
      metricSelection: includeV7Facts
        ? this.v7MetricFieldsFromActivityRow(row as ProposalActivityV7Row)
        : undefined,
      timePolicySelection,
      contributionPolicySelection,
    };
  }

  private async currentActivityPlaces(
    tx: PrismaTx,
    activityId: string,
  ): Promise<ActivityPlaceSnapshot[]> {
    const rows = await tx.activityPlace.findMany({
      where: { activityId },
      select: {
        id: true,
        sessionId: true,
        roleCode: true,
        name: true,
        addressText: true,
        instruction: true,
        longitude: true,
        latitude: true,
        coordinateSystemCode: true,
        providerCode: true,
        providerPlaceId: true,
        visibilityCode: true,
        checkInEligible: true,
        radiusMeters: true,
        sourcePresetId: true,
        workflowRevision: true,
      },
    });
    const places = rows.map((place) => ({
      id: place.id,
      sessionId: place.sessionId,
      roleCode: place.roleCode,
      name: place.name,
      addressText: place.addressText,
      instruction: place.instruction,
      longitude: decimal(place.longitude),
      latitude: decimal(place.latitude),
      coordinateSystemCode: place.coordinateSystemCode,
      providerCode: place.providerCode,
      providerPlaceId: place.providerPlaceId,
      visibilityCode: place.visibilityCode,
      checkInEligible: place.checkInEligible,
      radiusMeters: place.radiusMeters,
      sourcePresetId: place.sourcePresetId,
      workflowRevision: place.workflowRevision,
    }));
    return this.sortActivityPlaces(places);
  }

  private sortActivityPlaces(places: ActivityPlaceSnapshot[]): ActivityPlaceSnapshot[] {
    return places.sort((left, right) => this.compareActivityPlace(left, right));
  }

  private async findTemplate(
    tx: PrismaTx,
    selectedTemplateVersionId: string | null,
    activityTypeCode: string,
  ): Promise<TemplateRow | null> {
    if (selectedTemplateVersionId !== null) {
      // A4's FK makes this an integrity invariant. Do not mask a broken explicit selection by
      // silently falling back to the current active template; a retired target is still valid
      // historical input and is deliberately queried without lifecycle or Family filters.
      return tx.activityTemplate.findUniqueOrThrow({
        where: { id: selectedTemplateVersionId },
        select: {
          id: true,
          defaultRegistrationModeCode: true,
          defaultLocationRequired: true,
          defaultCheckInRadiusMeters: true,
          defaultArchiveWaitingDays: true,
        },
      });
    }
    return tx.activityTemplate.findFirst({
      where: { activityTypeCode, statusCode: 'active' },
      orderBy: [{ version: 'desc' }, { code: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        defaultRegistrationModeCode: true,
        defaultLocationRequired: true,
        defaultCheckInRadiusMeters: true,
        defaultArchiveWaitingDays: true,
      },
    });
  }

  private toSnapshot(
    current: CurrentProposalState,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
  ): ActivityPublishProposalSnapshotV2 {
    const baseSnapshotHash = this.hashTarget(
      current.activity,
      current.sessions,
      current.templateVersionId,
      current.resolvedConfig,
    );
    const unsigned = {
      schemaVersion: 2 as const,
      baseWorkflowRevision: current.workflowRevision,
      baseSnapshotHash,
      base: {
        templateVersionId: current.templateVersionId,
        resolvedConfig: current.resolvedConfig,
        activity: this.withoutAllocationMode(current.activity),
        sessions: current.sessions,
      },
      templateVersionId,
      resolvedConfig,
      activity: this.withoutAllocationMode(activity),
      sessions,
    };
    return { ...unsigned, snapshotHash: sha256(unsigned) };
  }

  private toSnapshotV6(
    current: CurrentProposalState,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
  ): ActivityPublishProposalSnapshotV6 {
    const baseV6Fields = this.v6Fields(current, current.activity);
    const targetV6Fields = this.v6Fields(current, activity);
    const baseSnapshotHash = this.hashTargetV6(
      current.activity,
      current.sessions,
      current.templateVersionId,
      current.resolvedConfig,
      current.registrationForm,
      current.qualificationRuleSets,
      baseV6Fields,
    );
    const unsigned = {
      schemaVersion: 6 as const,
      baseWorkflowRevision: current.workflowRevision,
      baseSnapshotHash,
      base: {
        templateVersionId: current.templateVersionId,
        resolvedConfig: current.resolvedConfig,
        activity: current.activity,
        sessions: current.sessions,
        registrationForm: current.registrationForm,
        qualificationRuleSets: current.qualificationRuleSets,
        ...baseV6Fields,
      },
      templateVersionId,
      resolvedConfig,
      activity,
      sessions,
      registrationForm,
      qualificationRuleSets,
      ...targetV6Fields,
    };
    return { ...unsigned, snapshotHash: sha256(unsigned) };
  }

  private toSnapshotV7(
    current: CurrentProposalState,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
    baseMetricFields: ActivityPublishProposalV7MetricFields,
    targetMetricFields: ActivityPublishProposalV7MetricFields,
    metricSelectionExplicit: boolean,
  ): ActivityPublishProposalSnapshotV7 {
    const baseV7Fields = this.v7Fields(current, current.activity, baseMetricFields);
    const targetV7Fields = this.v7Fields(current, activity, targetMetricFields);
    const baseSnapshotHash = this.hashTargetV7(
      current.activity,
      current.sessions,
      current.templateVersionId,
      current.resolvedConfig,
      current.registrationForm,
      current.qualificationRuleSets,
      baseV7Fields,
    );
    const unsigned = {
      schemaVersion: 7 as const,
      baseWorkflowRevision: current.workflowRevision,
      baseSnapshotHash,
      metricSelectionExplicit,
      base: {
        templateVersionId: current.templateVersionId,
        resolvedConfig: current.resolvedConfig,
        activity: current.activity,
        sessions: current.sessions,
        registrationForm: current.registrationForm,
        qualificationRuleSets: current.qualificationRuleSets,
        ...baseV7Fields,
      },
      templateVersionId,
      resolvedConfig,
      activity,
      sessions,
      registrationForm,
      qualificationRuleSets,
      ...targetV7Fields,
    };
    return { ...unsigned, snapshotHash: sha256(unsigned) };
  }

  private toSnapshotV8(
    current: CurrentProposalState,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
    baseMetricFields: ActivityPublishProposalV7MetricFields,
    targetMetricFields: ActivityPublishProposalV7MetricFields,
    metricSelectionExplicit: boolean,
    baseTimePolicyFields: ActivityPublishProposalV8TimePolicyFields,
    targetTimePolicyFields: ActivityPublishProposalV8TimePolicyFields,
    timePolicySelectionExplicit: boolean,
  ): ActivityPublishProposalSnapshotV8 {
    const baseV8Fields = this.v8Fields(
      current,
      current.activity,
      baseMetricFields,
      baseTimePolicyFields,
    );
    const targetV8Fields = this.v8Fields(
      current,
      activity,
      targetMetricFields,
      targetTimePolicyFields,
    );
    const baseSnapshotHash = this.hashTargetV8(
      current.activity,
      current.sessions,
      current.templateVersionId,
      current.resolvedConfig,
      current.registrationForm,
      current.qualificationRuleSets,
      baseV8Fields,
    );
    const unsigned = {
      schemaVersion: 8 as const,
      baseWorkflowRevision: current.workflowRevision,
      baseSnapshotHash,
      metricSelectionExplicit,
      timePolicySelectionExplicit,
      base: {
        templateVersionId: current.templateVersionId,
        resolvedConfig: current.resolvedConfig,
        activity: current.activity,
        sessions: current.sessions,
        registrationForm: current.registrationForm,
        qualificationRuleSets: current.qualificationRuleSets,
        ...baseV8Fields,
      },
      templateVersionId,
      resolvedConfig,
      activity,
      sessions,
      registrationForm,
      qualificationRuleSets,
      ...targetV8Fields,
    };
    return { ...unsigned, snapshotHash: sha256(unsigned) };
  }

  private toSnapshotV9(
    current: CurrentProposalState,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
    baseMetricFields: ActivityPublishProposalV7MetricFields,
    targetMetricFields: ActivityPublishProposalV7MetricFields,
    metricSelectionExplicit: boolean,
    baseTimePolicyFields: ActivityPublishProposalV8TimePolicyFields,
    targetTimePolicyFields: ActivityPublishProposalV8TimePolicyFields,
    timePolicySelectionExplicit: boolean,
    baseContributionPolicyFields: ActivityPublishProposalV9ContributionPolicyFields,
    targetContributionPolicyFields: ActivityPublishProposalV9ContributionPolicyFields,
    contributionPolicySelectionExplicit: boolean,
  ): ActivityPublishProposalSnapshotV9 {
    const baseV9Fields = this.v9Fields(
      current,
      current.activity,
      baseMetricFields,
      baseTimePolicyFields,
      baseContributionPolicyFields,
    );
    const targetV9Fields = this.v9Fields(
      current,
      activity,
      targetMetricFields,
      targetTimePolicyFields,
      targetContributionPolicyFields,
    );
    const baseSnapshotHash = this.hashTargetV9(
      current.activity,
      current.sessions,
      current.templateVersionId,
      current.resolvedConfig,
      current.registrationForm,
      current.qualificationRuleSets,
      baseV9Fields,
    );
    const unsigned = {
      schemaVersion: 9 as const,
      baseWorkflowRevision: current.workflowRevision,
      baseSnapshotHash,
      metricSelectionExplicit,
      timePolicySelectionExplicit,
      contributionPolicySelectionExplicit,
      base: {
        templateVersionId: current.templateVersionId,
        resolvedConfig: current.resolvedConfig,
        activity: current.activity,
        sessions: current.sessions,
        registrationForm: current.registrationForm,
        qualificationRuleSets: current.qualificationRuleSets,
        ...baseV9Fields,
      },
      templateVersionId,
      resolvedConfig,
      activity,
      sessions,
      registrationForm,
      qualificationRuleSets,
      ...targetV9Fields,
    };
    return { ...unsigned, snapshotHash: sha256(unsigned) };
  }

  /**
   * Reads the current immutable selection only for a V8 path.  A missing selection is the one
   * legitimate legacy shape; every other malformed pointer/hash combination is fail-closed.
   */
  private async currentV8TimePolicySelection(
    tx: PrismaTx,
    current: CurrentProposalState,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    revalidate: () => Promise<void> = () => Promise.resolve(),
  ): Promise<{
    readonly selectionRevisionId: string;
    readonly revision: number;
    readonly selectionHash: string;
    readonly document: ActivityTimePolicySelectionDocument;
    readonly fields: ActivityPublishProposalV8TimePolicyFields;
  } | null> {
    if (current.timePolicySelection === undefined) {
      throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_REFERENCE_UNAVAILABLE);
    }
    if (current.timePolicySelection === null) return null;
    try {
      const document = parseActivityTimePolicySelectionDocument(
        current.timePolicySelection.selectionJson,
      );
      const selectionHash = activityTimePolicySelectionHash(document);
      if (
        selectionHash !== current.timePolicySelection.selectionHash ||
        Object.keys(document.items).length !== current.timePolicySelection.itemCount
      ) {
        throw new TypeError('stored V8 selection is inconsistent');
      }
      const resolved = await this.resolveV8TimePolicySelection(
        tx,
        document,
        current.timePolicySelection.revision,
        activity,
        sessions,
        revalidate,
      );
      return {
        selectionRevisionId: current.timePolicySelection.id,
        revision: current.timePolicySelection.revision,
        selectionHash,
        document,
        fields: resolved.fields,
      };
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_REFERENCE_UNAVAILABLE);
      }
      throw error;
    }
  }

  private async targetV8TimePolicySelection(
    tx: PrismaTx,
    base: {
      readonly revision: number;
      readonly document: ActivityTimePolicySelectionDocument;
      readonly fields: ActivityPublishProposalV8TimePolicyFields;
    } | null,
    dto: ChangeReviewDto,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    revalidate: () => Promise<void>,
  ): Promise<{
    readonly fields: ActivityPublishProposalV8TimePolicyFields;
    readonly explicit: boolean;
  } | null> {
    if (dto.timePolicySelectionChanges === undefined) {
      if (dto.expectedTimePolicySelectionRevision !== undefined) {
        throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_STALE);
      }
      if (base === null) return null;
      return {
        fields: (
          await this.resolveV8TimePolicySelection(
            tx,
            base.document,
            base.revision,
            activity,
            sessions,
            revalidate,
          )
        ).fields,
        explicit: false,
      };
    }
    const expectedRevision = dto.expectedTimePolicySelectionRevision;
    const currentRevision = base?.revision ?? 0;
    if (
      expectedRevision === undefined ||
      expectedRevision !== currentRevision ||
      expectedRevision >= 2147483647
    ) {
      throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_STALE);
    }
    const currentDocument = base?.document ?? emptyActivityTimePolicySelectionDocument();
    let next: ActivityTimePolicySelectionDocument;
    try {
      const changes = dto.timePolicySelectionChanges.map((change) => ({
        scope: this.resolveV8ChangeScope(sessions, change.scope),
        // Nested DTOs are class instances on the real HTTP path.  The selection canonicalizer
        // intentionally accepts only plain JSON, so normalize here just as the standalone PATCH
        // command does before it hashes the immutable selection document.
        selection: parseActivityTimePolicySelectionValue(
          instanceToPlain(change.selection, { exposeUnsetFields: false }),
        ),
      }));
      next = applyActivityTimePolicySelectionChanges(currentDocument, changes);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
    if (
      activityTimePolicySelectionHash(next) === activityTimePolicySelectionHash(currentDocument)
    ) {
      throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_UNCHANGED);
    }
    return {
      fields: (
        await this.resolveV8TimePolicySelection(
          tx,
          next,
          currentRevision + 1,
          activity,
          sessions,
          revalidate,
        )
      ).fields,
      explicit: true,
    };
  }

  private resolveV8ChangeScope(
    sessions: ProposalSession[],
    input: ChangeReviewTimePolicySelectionScopeDto,
  ): ActivityTimePolicySelectionScope {
    const exactKeys = (expected: readonly string[]): void => {
      const inputRecord = input as unknown as Record<string, unknown>;
      const keys = Object.keys(input).filter((key) => inputRecord[key] !== undefined);
      if (
        keys.length !== expected.length ||
        keys.some((key) => !expected.includes(key)) ||
        expected.some((key) => !keys.includes(key))
      ) {
        throw new TypeError('invalid V8 time-policy scope keys');
      }
    };
    if (input.layerCode === 'activity') {
      exactKeys(['layerCode']);
      return { layerCode: 'activity', sessionId: null, positionId: null };
    }
    const pick = (
      id: string | undefined,
      clientRef: string | undefined,
      field: string,
    ): { readonly value: string; readonly kind: 'id' | 'clientRef' } => {
      if ((id === undefined) === (clientRef === undefined)) {
        throw new TypeError(`V8 ${field} reference is ambiguous`);
      }
      return id === undefined
        ? { value: clientRef!, kind: 'clientRef' }
        : { value: id, kind: 'id' };
    };
    const sessionRef = pick(input.sessionId, input.sessionClientRef, 'session');
    const session = sessions.find((candidate) =>
      sessionRef.kind === 'id'
        ? candidate.sessionId === sessionRef.value
        : candidate.clientRef === sessionRef.value,
    );
    if (!session) throw new TypeError('V8 time-policy session target is unknown');
    if (input.layerCode === 'session') {
      exactKeys(['layerCode', sessionRef.kind === 'id' ? 'sessionId' : 'sessionClientRef']);
      return { layerCode: 'session', sessionId: sessionRef.value, positionId: null };
    }
    if (input.layerCode !== 'position') throw new TypeError('unknown V8 time-policy layer');
    const positionRef = pick(input.positionId, input.positionClientRef, 'position');
    exactKeys([
      'layerCode',
      sessionRef.kind === 'id' ? 'sessionId' : 'sessionClientRef',
      positionRef.kind === 'id' ? 'positionId' : 'positionClientRef',
    ]);
    const position = session.positions.find((candidate) =>
      positionRef.kind === 'id'
        ? candidate.positionId === positionRef.value
        : candidate.clientRef === positionRef.value,
    );
    if (!position) throw new TypeError('V8 time-policy position target is unknown');
    return {
      layerCode: 'position',
      sessionId: sessionRef.value,
      positionId: positionRef.value,
    };
  }

  /** Validates and freezes every runtime target after policy/version shared locks. */
  private async resolveV8TimePolicySelection(
    tx: PrismaTx,
    document: ActivityTimePolicySelectionDocument,
    revision: number,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    revalidate: () => Promise<void>,
  ): Promise<{ readonly fields: ActivityPublishProposalV8TimePolicyFields }> {
    let resolved;
    try {
      resolved = resolveActivityTimePolicySelection(
        document,
        sessions.map((session) => ({
          sessionId: this.sessionReference(session),
          positionIds: session.positions.map((position) => this.positionReference(position)),
        })),
      );
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_REFERENCE_UNAVAILABLE);
      }
      throw error;
    }
    if (resolved.some((entry) => entry.pointer === null || entry.sourceScope === null)) {
      throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_POLICY_UNAVAILABLE);
    }
    const pointers = resolved.map((entry) => entry.pointer!);
    // This is intentionally after the V7 metric lock in both submit and approval callers.
    await this.timePolicySelections.assertPointersAvailableWithinTransaction(
      tx,
      pointers,
      revalidate,
    );
    const versionIds = [...new Set(pointers.map((pointer) => pointer.versionId))];
    const versions = versionIds.length
      ? await tx.timePolicyVersion.findMany({ where: { id: { in: versionIds } } })
      : [];
    const versionsById = new Map(versions.map((version) => [version.id, version]));
    const intervalByScope = this.v8Intervals(activity, sessions);
    const frozen = resolved.map((entry) => {
      const pointer = entry.pointer!;
      const sourceScope = entry.sourceScope!;
      const interval = intervalByScope.get(this.v8ScopeKey(entry.scope));
      const version = versionsById.get(pointer.versionId);
      if (!interval || !version) {
        throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_POLICY_UNAVAILABLE);
      }
      try {
        const versionDocument = timePolicyVersionDocument(version);
        if (
          version.policyId !== pointer.policyId ||
          versionDocument.definitionHash !== pointer.definitionHash ||
          version.effectiveFrom > interval.startAt ||
          (version.effectiveUntil !== null && version.effectiveUntil < interval.endAt)
        ) {
          throw new TypeError('time-policy pointer does not cover target interval');
        }
      } catch (error) {
        if (error instanceof TypeError || error instanceof BizException) {
          throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_POLICY_UNAVAILABLE);
        }
        throw error;
      }
      return {
        scope: entry.scope,
        pointer,
        evaluatorVersion: 1 as const,
        sourceScope,
        effectiveFrom: interval.startAt.toISOString(),
        effectiveUntil: interval.endAt.toISOString(),
      };
    });
    const selection = parseActivityTimePolicySelectionDocument(document);
    return {
      fields: {
        timePolicyPointers: {
          schemaVersion: 1,
          selectionRevision: revision,
          proposalSelectionHash: activityTimePolicySelectionHash(selection),
          selection,
          // The V8 envelope parser normalizes resolved targets by scope key.  Freeze them in
          // that same order before snapshot hashing, otherwise a real session/position pair
          // can submit successfully yet fail its own later approval as a false stale snapshot.
          resolved: [...frozen].sort((left, right) =>
            activityTimePolicySelectionScopeKey(left.scope).localeCompare(
              activityTimePolicySelectionScopeKey(right.scope),
            ),
          ),
          referenceKinds: this.v8ReferenceKinds(selection, frozen, sessions),
        },
      },
    };
  }

  /** Approval owns the actor revalidation; this public wrapper keeps parsing and catalogue
   * validation in the proposal service so submission and approval cannot drift. */
  async assertV8TimePolicySnapshotAvailable(
    tx: PrismaTx,
    snapshot: ActivityPublishProposalSnapshotV8,
    revalidate: () => Promise<void>,
  ): Promise<void> {
    const fields = this.snapshotV8Fields(snapshot);
    if (fields.timePolicyPointers === null) {
      throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_POLICY_UNAVAILABLE);
    }
    const frozen = await this.resolveV8TimePolicySelection(
      tx,
      fields.timePolicyPointers.selection,
      fields.timePolicyPointers.selectionRevision,
      snapshot.activity,
      snapshot.sessions,
      revalidate,
    );
    // `resolveV8TimePolicySelection` deliberately returns the V8 time-policy fragment only;
    // compare it with the same fragment from the full proposal, not with unrelated V7 fields
    // such as metric selection and content visibility.
    if (
      canonicalize(frozen.fields as unknown as CanonicalValue) !==
      canonicalize({ timePolicyPointers: fields.timePolicyPointers } as unknown as CanonicalValue)
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
  }

  /** Reads the current immutable contribution selection and resolves the anchored V5 template
   * source, if any. A missing revision is the only legacy shape accepted here. */
  private async currentV9ContributionPolicySelection(
    tx: PrismaTx,
    activityId: string,
    current: CurrentProposalState,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    revalidate: () => Promise<void> = () => Promise.resolve(),
  ): Promise<{
    readonly selectionRevisionId: string;
    readonly revision: number;
    readonly selectionHash: string;
    readonly document: ActivityContributionPolicySelectionDocument;
    readonly templateSelection: ActivityContributionPolicyTemplateSelection | null;
    readonly fields: ActivityPublishProposalV9ContributionPolicyFields;
  } | null> {
    if (current.contributionPolicySelection === undefined) {
      throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_REFERENCE_UNAVAILABLE);
    }
    if (current.contributionPolicySelection === null) return null;
    try {
      const stored = current.contributionPolicySelection;
      const document = parseActivityContributionPolicySelectionDocument(stored.selectionJson);
      const selectionHash = activityContributionPolicySelectionHash(document);
      if (
        selectionHash !== stored.selectionHash ||
        Object.keys(document.items).length !== stored.itemCount
      ) {
        throw new TypeError('stored V9 selection is inconsistent');
      }
      const templateSelection = await this.loadV9TemplateSelection(
        tx,
        stored.templateId,
        stored.templateDefinitionHash,
      );
      const resolved = await this.resolveV9ContributionPolicySelection(
        tx,
        activityId,
        document,
        templateSelection,
        stored.revision,
        activity,
        sessions,
        revalidate,
      );
      return {
        selectionRevisionId: stored.id,
        revision: stored.revision,
        selectionHash,
        document,
        templateSelection,
        fields: resolved.fields,
      };
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(
          BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_REFERENCE_UNAVAILABLE,
        );
      }
      throw error;
    }
  }

  private async loadV9TemplateSelection(
    tx: PrismaTx,
    templateId: string | null,
    templateDefinitionHash: string | null,
  ): Promise<ActivityContributionPolicyTemplateSelection | null> {
    if (templateId === null && templateDefinitionHash === null) return null;
    if (templateId === null || templateDefinitionHash === null) {
      throw new TypeError('incomplete V9 template anchor');
    }
    const template = await tx.activityTemplate.findFirst({
      where: { id: templateId, definitionHash: templateDefinitionHash },
      select: { schemaVersion: true, definitionJson: true, definitionHash: true },
    });
    if (
      !template ||
      template.schemaVersion !== 5 ||
      template.definitionJson === null ||
      template.definitionHash !== templateDefinitionHash
    ) {
      throw new TypeError('V9 template anchor is unavailable');
    }
    return activityTemplateContributionPolicyRuntimeSelection(
      parseActivityTemplateDefinitionV5(template.definitionJson).contributionPolicySelection,
    );
  }

  private async targetV9ContributionPolicySelection(
    tx: PrismaTx,
    activityId: string,
    base: {
      readonly revision: number;
      readonly document: ActivityContributionPolicySelectionDocument;
      readonly templateSelection: ActivityContributionPolicyTemplateSelection | null;
      readonly fields: ActivityPublishProposalV9ContributionPolicyFields;
    } | null,
    dto: ChangeReviewDto,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    revalidate: () => Promise<void>,
  ): Promise<{
    readonly fields: ActivityPublishProposalV9ContributionPolicyFields;
    readonly explicit: boolean;
  } | null> {
    if (dto.contributionPolicySelectionChanges === undefined) {
      if (dto.expectedContributionPolicySelectionRevision !== undefined) {
        throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_STALE);
      }
      if (base === null) return null;
      return {
        fields: (
          await this.resolveV9ContributionPolicySelection(
            tx,
            activityId,
            base.document,
            base.templateSelection,
            base.revision,
            activity,
            sessions,
            revalidate,
          )
        ).fields,
        explicit: false,
      };
    }
    const expectedRevision = dto.expectedContributionPolicySelectionRevision;
    const currentRevision = base?.revision ?? 0;
    if (
      expectedRevision === undefined ||
      expectedRevision !== currentRevision ||
      expectedRevision >= 2_147_483_647
    ) {
      throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_STALE);
    }
    const currentDocument = base?.document ?? emptyActivityContributionPolicySelectionDocument();
    let next: ActivityContributionPolicySelectionDocument;
    try {
      const changes = dto.contributionPolicySelectionChanges.map((change) => ({
        scope: this.resolveV9ChangeScope(sessions, change.scope),
        selection: parseActivityContributionPolicySelectionValue(
          instanceToPlain(change.selection, { exposeUnsetFields: false }),
        ),
      }));
      const changed = applyActivityContributionPolicySelectionChanges(currentDocument, changes);
      next = omitArchivedActivityContributionPolicyPositions(
        changed,
        await readArchivedContributionPolicyPositions(
          tx,
          activityId,
          changed,
          this.v9PositionTargets(sessions),
        ),
      );
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
    if (
      activityContributionPolicySelectionHash(next) ===
      activityContributionPolicySelectionHash(currentDocument)
    ) {
      throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_UNCHANGED);
    }
    return {
      fields: (
        await this.resolveV9ContributionPolicySelection(
          tx,
          activityId,
          next,
          base?.templateSelection ?? null,
          currentRevision + 1,
          activity,
          sessions,
          revalidate,
        )
      ).fields,
      explicit: true,
    };
  }

  private resolveV9ChangeScope(
    sessions: ProposalSession[],
    input: ChangeReviewContributionPolicySelectionScopeDto,
  ): ActivityContributionPolicySelectionScope {
    const exactKeys = (expected: readonly string[]): void => {
      const inputRecord = input as unknown as Record<string, unknown>;
      const keys = Object.keys(input).filter((key) => inputRecord[key] !== undefined);
      if (
        keys.length !== expected.length ||
        keys.some((key) => !expected.includes(key)) ||
        expected.some((key) => !keys.includes(key))
      ) {
        throw new TypeError('invalid V9 contribution-policy scope keys');
      }
    };
    if (input.layerCode === 'activity') {
      exactKeys(['layerCode']);
      return { layerCode: 'activity', sessionId: null, positionId: null };
    }
    if (input.layerCode !== 'position') {
      throw new TypeError('unknown V9 contribution-policy layer');
    }
    const pick = (
      id: string | undefined,
      clientRef: string | undefined,
      field: string,
    ): { readonly value: string; readonly kind: 'id' | 'clientRef' } => {
      if ((id === undefined) === (clientRef === undefined)) {
        throw new TypeError(`V9 ${field} reference is ambiguous`);
      }
      return id === undefined
        ? { value: clientRef!, kind: 'clientRef' }
        : { value: id, kind: 'id' };
    };
    const sessionRef = pick(input.sessionId, input.sessionClientRef, 'session');
    const session = sessions.find((candidate) =>
      sessionRef.kind === 'id'
        ? candidate.sessionId === sessionRef.value
        : candidate.clientRef === sessionRef.value,
    );
    if (!session) throw new TypeError('V9 contribution-policy session target is unknown');
    const positionRef = pick(input.positionId, input.positionClientRef, 'position');
    exactKeys([
      'layerCode',
      sessionRef.kind === 'id' ? 'sessionId' : 'sessionClientRef',
      positionRef.kind === 'id' ? 'positionId' : 'positionClientRef',
    ]);
    const position = session.positions.find((candidate) =>
      positionRef.kind === 'id'
        ? candidate.positionId === positionRef.value
        : candidate.clientRef === positionRef.value,
    );
    if (!position) throw new TypeError('V9 contribution-policy position target is unknown');
    return {
      layerCode: 'position',
      sessionId: sessionRef.value,
      positionId: positionRef.value,
    };
  }

  private async resolveV9ContributionPolicySelection(
    tx: PrismaTx,
    activityId: string,
    document: ActivityContributionPolicySelectionDocument,
    templateSelection: ActivityContributionPolicyTemplateSelection | null,
    revision: number,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    revalidate: () => Promise<void>,
  ): Promise<{ readonly fields: ActivityPublishProposalV9ContributionPolicyFields }> {
    const targets = this.v9PositionTargets(sessions);
    const archived = await readArchivedContributionPolicyPositions(
      tx,
      activityId,
      document,
      targets,
    );
    // The immutable selection identity and hash remain tied to their original rows. Only
    // the current effective topology drops proven archives.
    const effective = omitArchivedActivityContributionPolicyPositions(document, archived);
    const archivedTemplateTargets = await readArchivedContributionPolicyTemplatePositions(
      tx,
      activityId,
      templateSelection,
      targets,
    );
    let resolved;
    try {
      resolved = resolveActivityContributionPolicySelection(
        effective,
        templateSelection,
        targets,
        archivedTemplateTargets,
      );
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(
          BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_REFERENCE_UNAVAILABLE,
        );
      }
      throw error;
    }
    if (resolved.some((entry) => entry.pointer === null || entry.sourceLayerCode === null)) {
      throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_POLICY_UNAVAILABLE);
    }
    const pointers = resolved.map((entry) => entry.pointer!);
    await this.contributionPolicySelections.assertPointersAvailableWithinTransaction(
      tx,
      pointers,
      revalidate,
    );
    const versionIds = [...new Set(pointers.map((pointer) => pointer.versionId))];
    const versions = versionIds.length
      ? await tx.contributionPolicyVersion.findMany({ where: { id: { in: versionIds } } })
      : [];
    const versionsById = new Map(versions.map((version) => [version.id, version]));
    const intervalByScope = this.v9Intervals(activity, sessions);
    const frozen = resolved.map((entry) => {
      const pointer = entry.pointer!;
      const interval = intervalByScope.get(
        activityContributionPolicySelectionScopeKey(entry.scope),
      );
      const version = versionsById.get(pointer.versionId);
      if (!interval || !version) {
        throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_POLICY_UNAVAILABLE);
      }
      try {
        const versionDocument = contributionPolicyVersionDocument(version);
        if (
          version.policyId !== pointer.policyId ||
          version.definitionHash !== pointer.definitionHash ||
          version.evaluatorVersion !== pointer.evaluatorVersion ||
          versionDocument.definitionHash !== pointer.definitionHash ||
          version.statusCode !== 'active' ||
          version.effectiveFrom > interval.startAt ||
          (version.effectiveUntil !== null && version.effectiveUntil < interval.endAt)
        ) {
          throw new TypeError('contribution-policy pointer does not cover target interval');
        }
      } catch (error) {
        if (error instanceof TypeError || error instanceof BizException) {
          throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_POLICY_UNAVAILABLE);
        }
        throw error;
      }
      return {
        scope: entry.scope,
        pointer,
        sourceLayerCode: entry.sourceLayerCode!,
        effectiveFrom: version.effectiveFrom.toISOString(),
        effectiveUntil: version.effectiveUntil?.toISOString() ?? null,
      };
    });
    const selection = parseActivityContributionPolicySelectionDocument(document);
    return {
      fields: {
        contributionPolicyPointers: {
          schemaVersion: 1,
          selectionRevision: revision,
          proposalSelectionHash: activityContributionPolicySelectionHash(selection),
          selection,
          resolved: [...frozen].sort((left, right) =>
            activityContributionPolicySelectionScopeKey(left.scope).localeCompare(
              activityContributionPolicySelectionScopeKey(right.scope),
            ),
          ),
          referenceKinds: {
            ...this.v9ReferenceKinds(effective, frozen, sessions),
            ...Object.fromEntries(
              archived.map(({ id, sessionId }) => [
                activityContributionPolicySelectionScopeKey({
                  layerCode: 'position',
                  sessionId,
                  positionId: id,
                }),
                { sessionRefKind: 'id' as const, positionRefKind: 'id' as const },
              ]),
            ),
          },
        },
      },
    };
  }

  async assertV9ContributionPolicySnapshotAvailable(
    tx: PrismaTx,
    activityId: string,
    snapshot: ActivityPublishProposalSnapshotV9,
    revalidate: () => Promise<void>,
  ): Promise<void> {
    const fields = this.snapshotV9Fields(snapshot);
    const proposal = fields.contributionPolicyPointers;
    if (proposal === null) {
      throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_POLICY_UNAVAILABLE);
    }
    const pointer = await tx.activity.findFirst({
      where: { id: activityId, deletedAt: null },
      select: {
        contributionPolicySelectionRevision: true,
        currentContributionPolicySelectionRevisionId: true,
      },
    });
    const baseProposal = parseActivityPublishProposalV9ContributionPolicyFields({
      contributionPolicyPointers: snapshot.base.contributionPolicyPointers,
    }).contributionPolicyPointers;
    if (!pointer) throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_STALE);
    const {
      contributionPolicySelectionRevision: currentRevision,
      currentContributionPolicySelectionRevisionId: currentRevisionId,
    } = pointer;
    let templateSelection: ActivityContributionPolicyTemplateSelection | null = null;
    if (currentRevision === 0) {
      if (
        currentRevisionId !== null ||
        baseProposal !== null ||
        proposal.selectionRevision !== 1 ||
        !snapshot.contributionPolicySelectionExplicit
      ) {
        throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_STALE);
      }
    } else {
      const currentProposal =
        currentRevision === proposal.selectionRevision
          ? proposal
          : proposal.selectionRevision === currentRevision + 1 &&
              baseProposal?.selectionRevision === currentRevision
            ? baseProposal
            : null;
      if (currentProposal === null || !currentRevisionId) {
        throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_STALE);
      }
      const revision = await tx.activityContributionPolicySelectionRevision.findFirst({
        where: { id: currentRevisionId, activityId, revision: currentRevision },
        select: {
          selectionJson: true,
          selectionHash: true,
          itemCount: true,
          templateId: true,
          templateDefinitionHash: true,
        },
      });
      if (!revision) {
        throw new BizException(
          BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_REFERENCE_UNAVAILABLE,
        );
      }
      const stored = parseActivityContributionPolicySelectionDocument(revision.selectionJson);
      if (
        activityContributionPolicySelectionHash(stored) !== revision.selectionHash ||
        Object.keys(stored.items).length !== revision.itemCount ||
        revision.selectionHash !== currentProposal.proposalSelectionHash
      ) {
        throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_STALE);
      }
      templateSelection = await this.loadV9TemplateSelection(
        tx,
        revision.templateId,
        revision.templateDefinitionHash,
      );
    }
    const frozen = await this.resolveV9ContributionPolicySelection(
      tx,
      activityId,
      proposal.selection,
      templateSelection,
      proposal.selectionRevision,
      snapshot.activity,
      snapshot.sessions,
      revalidate,
    );
    if (
      canonicalize(frozen.fields as unknown as CanonicalValue) !==
      canonicalize({ contributionPolicyPointers: proposal } as unknown as CanonicalValue)
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
  }

  private v9PositionTargets(sessions: ProposalSession[]) {
    return sessions.flatMap((session) =>
      session.positions.map((position) => ({
        sessionId: this.sessionReference(session),
        sessionCode: session.code,
        positionId: this.positionReference(position),
        positionCode: position.code,
      })),
    );
  }

  private v9Intervals(
    activity: ProposalActivity,
    sessions: ProposalSession[],
  ): Map<string, { startAt: Date; endAt: Date }> {
    const result = new Map<string, { startAt: Date; endAt: Date }>();
    result.set(
      activityContributionPolicySelectionScopeKey({
        layerCode: 'activity',
        sessionId: null,
        positionId: null,
      }),
      { startAt: new Date(activity.startAt), endAt: new Date(activity.endAt) },
    );
    for (const session of sessions) {
      const sessionId = this.sessionReference(session);
      for (const position of session.positions) {
        result.set(
          activityContributionPolicySelectionScopeKey({
            layerCode: 'position',
            sessionId,
            positionId: this.positionReference(position),
          }),
          {
            startAt:
              position.startAt === null ? new Date(session.startAt) : new Date(position.startAt),
            endAt: position.endAt === null ? new Date(session.endAt) : new Date(position.endAt),
          },
        );
      }
    }
    return result;
  }

  private v9ReferenceKinds(
    selection: ActivityContributionPolicySelectionDocument,
    resolved: readonly { scope: ActivityContributionPolicySelectionScope }[],
    sessions: ProposalSession[],
  ): Readonly<
    Record<
      string,
      { sessionRefKind: 'id' | 'clientRef' | null; positionRefKind: 'id' | 'clientRef' | null }
    >
  > {
    const scopes = new Map<string, ActivityContributionPolicySelectionScope>();
    for (const item of Object.values(selection.items)) {
      scopes.set(activityContributionPolicySelectionScopeKey(item.scope), item.scope);
    }
    for (const entry of resolved) {
      scopes.set(activityContributionPolicySelectionScopeKey(entry.scope), entry.scope);
    }
    const result: Record<
      string,
      { sessionRefKind: 'id' | 'clientRef' | null; positionRefKind: 'id' | 'clientRef' | null }
    > = {};
    for (const [key, scope] of [...scopes.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      let session: ProposalSession | null = null;
      if (scope.sessionId !== null) {
        session =
          sessions.find(
            (candidate) =>
              candidate.sessionId === scope.sessionId || candidate.clientRef === scope.sessionId,
          ) ?? null;
        if (!session) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
      }
      const position =
        scope.positionId === null || session === null
          ? null
          : session.positions.find(
              (candidate) =>
                candidate.positionId === scope.positionId ||
                candidate.clientRef === scope.positionId,
            );
      if (scope.positionId !== null && !position) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      result[key] = {
        sessionRefKind:
          scope.sessionId === null
            ? null
            : session!.sessionId === scope.sessionId
              ? 'id'
              : 'clientRef',
        positionRefKind:
          scope.positionId === null
            ? null
            : position!.positionId === scope.positionId
              ? 'id'
              : 'clientRef',
      };
    }
    return result;
  }

  private materializeV9Selection(
    selection: ActivityContributionPolicySelectionDocument,
    referenceKinds: Readonly<
      Record<
        string,
        { sessionRefKind: 'id' | 'clientRef' | null; positionRefKind: 'id' | 'clientRef' | null }
      >
    >,
    sessionIds: ReadonlyMap<string, string>,
    positionIds: ReadonlyMap<string, string>,
    archived: readonly { sessionId: string; id: string }[],
  ): ActivityContributionPolicySelectionDocument {
    const archivedKeys = new Set(
      archived.map(({ sessionId, id }) =>
        contributionPolicyPositionReferenceKey({ sessionId, positionId: id }),
      ),
    );
    try {
      const materializeReference = (
        value: string | null,
        kind: 'id' | 'clientRef' | null,
        ids: ReadonlyMap<string, string>,
        label: 'session' | 'position',
      ): string | null => {
        if (value === null) {
          if (kind !== null) throw new TypeError(`V9 ${label} reference kind has no value`);
          return null;
        }
        if (kind === null) throw new TypeError(`V9 ${label} reference lacks a kind`);
        const materialized = ids.get(value);
        if (!materialized) throw new TypeError(`V9 ${label} reference did not materialize`);
        if (kind === 'id' && materialized !== value) {
          throw new TypeError(`V9 ${label} id reference materialized to another row`);
        }
        return materialized;
      };
      return createActivityContributionPolicySelectionDocument(
        Object.values(selection.items).map((item) => {
          const kinds = referenceKinds[activityContributionPolicySelectionScopeKey(item.scope)];
          if (!kinds) throw new TypeError('V9 selection scope lacks reference kind');
          const { sessionId, positionId } = item.scope;
          if (
            sessionId !== null &&
            positionId !== null &&
            archivedKeys.has(contributionPolicyPositionReferenceKey({ sessionId, positionId }))
          ) {
            if (kinds.sessionRefKind !== 'id' || kinds.positionRefKind !== 'id') {
              throw new TypeError('V9 archived selection must retain its physical IDs');
            }
            return item;
          }
          return {
            scope: {
              layerCode: item.scope.layerCode,
              sessionId: materializeReference(
                item.scope.sessionId,
                kinds.sessionRefKind,
                sessionIds,
                'session',
              ),
              positionId: materializeReference(
                item.scope.positionId,
                kinds.positionRefKind,
                positionIds,
                'position',
              ),
            },
            selection: item.selection,
          };
        }),
      );
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private sessionReference(session: ProposalSession): string {
    const reference = session.sessionId ?? session.clientRef;
    if (reference === null) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    return reference;
  }

  private positionReference(position: ProposalPosition): string {
    const reference = position.positionId ?? position.clientRef;
    if (reference === null) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    return reference;
  }

  private v8ScopeKey(scope: ActivityTimePolicySelectionScope): string {
    return JSON.stringify([scope.layerCode, scope.sessionId, scope.positionId]);
  }

  private v8Intervals(
    activity: ProposalActivity,
    sessions: ProposalSession[],
  ): Map<string, { startAt: Date; endAt: Date }> {
    const result = new Map<string, { startAt: Date; endAt: Date }>();
    result.set(this.v8ScopeKey({ layerCode: 'activity', sessionId: null, positionId: null }), {
      startAt: new Date(activity.startAt),
      endAt: new Date(activity.endAt),
    });
    for (const session of sessions) {
      const sessionId = this.sessionReference(session);
      const sessionInterval = {
        startAt: new Date(session.startAt),
        endAt: new Date(session.endAt),
      };
      result.set(
        this.v8ScopeKey({ layerCode: 'session', sessionId, positionId: null }),
        sessionInterval,
      );
      for (const position of session.positions) {
        const positionId = this.positionReference(position);
        result.set(this.v8ScopeKey({ layerCode: 'position', sessionId, positionId }), {
          startAt: position.startAt === null ? sessionInterval.startAt : new Date(position.startAt),
          endAt: position.endAt === null ? sessionInterval.endAt : new Date(position.endAt),
        });
      }
    }
    return result;
  }

  private v8ReferenceKinds(
    selection: ActivityTimePolicySelectionDocument,
    resolved: readonly {
      scope: ActivityTimePolicySelectionScope;
      sourceScope: ActivityTimePolicySelectionScope;
    }[],
    sessions: ProposalSession[],
  ): Readonly<
    Record<
      string,
      { sessionRefKind: 'id' | 'clientRef' | null; positionRefKind: 'id' | 'clientRef' | null }
    >
  > {
    const scopes = new Map<string, ActivityTimePolicySelectionScope>();
    for (const item of Object.values(selection.items)) {
      scopes.set(activityTimePolicySelectionScopeKey(item.scope), item.scope);
    }
    for (const entry of resolved) {
      scopes.set(activityTimePolicySelectionScopeKey(entry.scope), entry.scope);
      scopes.set(activityTimePolicySelectionScopeKey(entry.sourceScope), entry.sourceScope);
    }
    const result: Record<
      string,
      { sessionRefKind: 'id' | 'clientRef' | null; positionRefKind: 'id' | 'clientRef' | null }
    > = {};
    for (const [key, scope] of [...scopes.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      let session: ProposalSession | null = null;
      if (scope.sessionId !== null) {
        session =
          sessions.find(
            (candidate) =>
              candidate.sessionId === scope.sessionId || candidate.clientRef === scope.sessionId,
          ) ?? null;
        if (session === null) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
      }
      const position =
        scope.positionId === null || session === null
          ? null
          : session.positions.find(
              (candidate) =>
                candidate.positionId === scope.positionId ||
                candidate.clientRef === scope.positionId,
            );
      if (scope.positionId !== null && !position) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      result[key] = {
        sessionRefKind:
          scope.sessionId === null
            ? null
            : session!.sessionId === scope.sessionId
              ? 'id'
              : 'clientRef',
        positionRefKind:
          scope.positionId === null
            ? null
            : position!.positionId === scope.positionId
              ? 'id'
              : 'clientRef',
      };
    }
    return result;
  }

  private materializeV8Selection(
    selection: ActivityTimePolicySelectionDocument,
    referenceKinds: Readonly<
      Record<
        string,
        { sessionRefKind: 'id' | 'clientRef' | null; positionRefKind: 'id' | 'clientRef' | null }
      >
    >,
    sessionIds: ReadonlyMap<string, string>,
    positionIds: ReadonlyMap<string, string>,
  ): ActivityTimePolicySelectionDocument {
    try {
      const materializeReference = (
        value: string | null,
        kind: 'id' | 'clientRef' | null,
        ids: ReadonlyMap<string, string>,
        label: 'session' | 'position',
      ): string | null => {
        if (value === null) {
          if (kind !== null) throw new TypeError(`V8 ${label} reference kind has no value`);
          return null;
        }
        if (kind === null) throw new TypeError(`V8 ${label} reference lacks a kind`);
        const materialized = ids.get(value);
        if (!materialized) throw new TypeError(`V8 ${label} reference did not materialize`);
        // Existing IDs must remain an identity mapping. This prevents a clientRef-shaped value
        // from being silently accepted as an existing row when the proposal is materialised.
        if (kind === 'id' && materialized !== value) {
          throw new TypeError(`V8 ${label} id reference materialized to another row`);
        }
        return materialized;
      };
      const items = Object.values(selection.items).map((item) => {
        const kinds = referenceKinds[activityTimePolicySelectionScopeKey(item.scope)];
        if (!kinds) throw new TypeError('V8 selection scope lacks reference kind');
        const sessionId = materializeReference(
          item.scope.sessionId,
          kinds.sessionRefKind,
          sessionIds,
          'session',
        );
        const positionId = materializeReference(
          item.scope.positionId,
          kinds.positionRefKind,
          positionIds,
          'position',
        );
        return {
          scope: { layerCode: item.scope.layerCode, sessionId, positionId },
          selection: item.selection,
        };
      });
      return createActivityTimePolicySelectionDocument(items, { allowTemplate: true });
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  /** Policy allocation reads roles only from the approved RuleSnapshot, never today's positions.
   * Keep proposal/config hashing unchanged; enrich only the approval's final physical snapshot. */
  private freezePolicySnapshotSessions(
    snapshot: ActivityPublishProposalSnapshotV8 | ActivityPublishProposalSnapshotV9,
    sessionIds: ReadonlyMap<string, string>,
    positionIds: ReadonlyMap<string, string>,
  ): ActivityTemplateResolution['sessions'] {
    const invalid = (): never => {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    };
    const key = (id: string | null, code: string) => JSON.stringify([id, code]);
    const unique = <T>(rows: readonly T[], identify: (row: T) => string): Map<string, T> => {
      const result = new Map(rows.map((row) => [identify(row), row]));
      if (result.size !== rows.length) return invalid();
      return result;
    };
    const approved = unique(snapshot.sessions, (session) => key(session.sessionId, session.code));
    const physical = unique(
      this.materializeV8Sessions(snapshot.sessions, sessionIds, positionIds),
      (session) => session.sessionId ?? '',
    );
    const configs = snapshot.resolvedConfig.sessions;
    if (unique(configs, (session) => key(session.sessionId, session.code)).size !== approved.size)
      return invalid();
    return configs.map((config) => {
      const source = approved.get(key(config.sessionId, config.code));
      if (!source) return invalid();
      const target = physical.get(sessionIds.get(this.sessionReference(source)) ?? '');
      if (!target || target.code !== config.code) return invalid();
      const sourcePositions = unique(source.positions, (position) =>
        key(position.positionId, position.code),
      );
      const targetPositions = unique(target.positions, (position) => position.positionId ?? '');
      if (
        unique(config.positions, (position) => key(position.positionId, position.code)).size !==
        sourcePositions.size
      )
        return invalid();
      return {
        ...config,
        sessionId: target.sessionId,
        positions: config.positions.map((position) => {
          const sourcePosition = sourcePositions.get(key(position.positionId, position.code));
          if (!sourcePosition) return invalid();
          const targetPosition = targetPositions.get(
            positionIds.get(this.positionReference(sourcePosition)) ?? '',
          );
          if (!targetPosition || targetPosition.code !== position.code) return invalid();
          return {
            ...position,
            positionId: targetPosition.positionId,
            attendanceRoleCode: targetPosition.attendanceRoleCode,
          };
        }),
      };
    });
  }

  private materializeV8Sessions(
    sessions: ProposalSession[],
    sessionIds: ReadonlyMap<string, string>,
    positionIds: ReadonlyMap<string, string>,
  ): ProposalSession[] {
    return sessions.map((session) => {
      const sessionRef = this.sessionReference(session);
      const sessionId = sessionIds.get(sessionRef);
      if (!sessionId) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      return {
        ...session,
        sessionId,
        clientRef: null,
        positions: session.positions.map((position) => {
          const positionRef = this.positionReference(position);
          const positionId = positionIds.get(positionRef);
          if (!positionId) {
            throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
          }
          return { ...position, positionId, clientRef: null };
        }),
      };
    });
  }

  private withoutAllocationMode(
    activity: ProposalActivityInput,
  ): ProposalActivityWithoutAllocationMode {
    const withoutAllocationMode = { ...activity };
    delete withoutAllocationMode.allocationModeCode;
    return withoutAllocationMode;
  }

  private hashTarget(
    activity: ProposalActivityInput,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
  ): string {
    return sha256({
      activity: this.withoutAllocationMode(activity),
      sessions,
      templateVersionId,
      resolvedConfig,
    });
  }

  private hashTargetV3(
    activity: ProposalActivityInput,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
  ): string {
    return sha256({
      activity: this.withoutAllocationMode(activity),
      sessions,
      templateVersionId,
      resolvedConfig,
      registrationForm,
    });
  }

  private hashTargetV4(
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
  ): string {
    return sha256({ activity, sessions, templateVersionId, resolvedConfig, registrationForm });
  }

  private hashTargetV5(
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
  ): string {
    return sha256({
      activity,
      sessions,
      templateVersionId,
      resolvedConfig,
      registrationForm,
      qualificationRuleSets,
    });
  }

  private hashTargetV6(
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
    v6Fields: ActivityPublishProposalSnapshotV6Fields,
  ): string {
    return sha256({
      activity,
      sessions,
      templateVersionId,
      resolvedConfig,
      registrationForm,
      qualificationRuleSets,
      categoryCode: v6Fields.categoryCode,
      plannedSemanticAssignments: v6Fields.plannedSemanticAssignments,
      selectedTemplateVersionId: v6Fields.selectedTemplateVersionId,
      activityPlaces: v6Fields.activityPlaces,
      timePolicyPointers: v6Fields.timePolicyPointers,
      contributionPolicyPointers: v6Fields.contributionPolicyPointers,
      metricSetPointer: v6Fields.metricSetPointer,
      contentVisibilitySummary: v6Fields.contentVisibilitySummary,
    });
  }

  private hashTargetV7(
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
    v7Fields: ActivityPublishProposalSnapshotV7Fields,
  ): string {
    return sha256({
      activity,
      sessions,
      templateVersionId,
      resolvedConfig,
      registrationForm,
      qualificationRuleSets,
      categoryCode: v7Fields.categoryCode,
      plannedSemanticAssignments: v7Fields.plannedSemanticAssignments,
      selectedTemplateVersionId: v7Fields.selectedTemplateVersionId,
      activityPlaces: v7Fields.activityPlaces,
      timePolicyPointers: v7Fields.timePolicyPointers,
      contributionPolicyPointers: v7Fields.contributionPolicyPointers,
      metricRequirementCode: v7Fields.metricRequirementCode,
      metricSetPointer: v7Fields.metricSetPointer,
      metricSelectionRevision: v7Fields.metricSelectionRevision,
      contentVisibilitySummary: v7Fields.contentVisibilitySummary,
    });
  }

  private hashTargetV8(
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
    v8Fields: ActivityPublishProposalSnapshotV8Fields,
  ): string {
    return sha256({
      activity,
      sessions,
      templateVersionId,
      resolvedConfig,
      registrationForm,
      qualificationRuleSets,
      categoryCode: v8Fields.categoryCode,
      plannedSemanticAssignments: v8Fields.plannedSemanticAssignments,
      selectedTemplateVersionId: v8Fields.selectedTemplateVersionId,
      activityPlaces: v8Fields.activityPlaces,
      timePolicyPointers: v8Fields.timePolicyPointers,
      contributionPolicyPointers: v8Fields.contributionPolicyPointers,
      metricRequirementCode: v8Fields.metricRequirementCode,
      metricSetPointer: v8Fields.metricSetPointer,
      metricSelectionRevision: v8Fields.metricSelectionRevision,
      contentVisibilitySummary: v8Fields.contentVisibilitySummary,
    });
  }

  private hashTargetV9(
    activity: ProposalActivity,
    sessions: ProposalSession[],
    templateVersionId: string | null,
    resolvedConfig: ActivityTemplateResolution,
    registrationForm: RegistrationFormTarget | null,
    qualificationRuleSets: CanonicalQualificationRuleSetsDefinition,
    v9Fields: ActivityPublishProposalSnapshotV9Fields,
  ): string {
    return sha256({
      activity,
      sessions,
      templateVersionId,
      resolvedConfig,
      registrationForm,
      qualificationRuleSets,
      categoryCode: v9Fields.categoryCode,
      plannedSemanticAssignments: v9Fields.plannedSemanticAssignments,
      selectedTemplateVersionId: v9Fields.selectedTemplateVersionId,
      activityPlaces: v9Fields.activityPlaces,
      timePolicyPointers: v9Fields.timePolicyPointers,
      contributionPolicyPointers: v9Fields.contributionPolicyPointers,
      metricRequirementCode: v9Fields.metricRequirementCode,
      metricSetPointer: v9Fields.metricSetPointer,
      metricSelectionRevision: v9Fields.metricSelectionRevision,
      contentVisibilitySummary: v9Fields.contentVisibilitySummary,
    });
  }

  private assertSnapshotV6Envelope(snapshot: ActivityPublishProposalSnapshotV6): void {
    const root = snapshot as unknown as Record<string, unknown>;
    const base = root.base;
    if (
      !hasExactKeys(root, V6_ROOT_KEYS) ||
      !isRecord(base) ||
      !hasExactKeys(base, V6_BASE_KEYS) ||
      !Number.isInteger(root.baseWorkflowRevision) ||
      (root.baseWorkflowRevision as number) < 0 ||
      typeof root.baseSnapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(root.baseSnapshotHash) ||
      typeof root.snapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(root.snapshotHash) ||
      !isStringOrNull(root.templateVersionId) ||
      !isRecord(root.resolvedConfig) ||
      !isRecord(root.activity) ||
      !Array.isArray(root.sessions) ||
      !isStringOrNull(base.templateVersionId) ||
      !isRecord(base.resolvedConfig) ||
      !isRecord(base.activity) ||
      !Array.isArray(base.sessions)
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
  }

  private assertSnapshotV7Envelope(snapshot: ActivityPublishProposalSnapshotV7): void {
    const root = snapshot as unknown as Record<string, unknown>;
    const base = root.base;
    if (
      !hasExactKeys(root, V7_ROOT_KEYS) ||
      !isRecord(base) ||
      !hasExactKeys(base, V7_BASE_KEYS) ||
      !Number.isInteger(root.baseWorkflowRevision) ||
      (root.baseWorkflowRevision as number) < 0 ||
      typeof root.metricSelectionExplicit !== 'boolean' ||
      typeof root.baseSnapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(root.baseSnapshotHash) ||
      typeof root.snapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(root.snapshotHash) ||
      !isStringOrNull(root.templateVersionId) ||
      !isRecord(root.resolvedConfig) ||
      !isRecord(root.activity) ||
      !Array.isArray(root.sessions) ||
      !isStringOrNull(base.templateVersionId) ||
      !isRecord(base.resolvedConfig) ||
      !isRecord(base.activity) ||
      !Array.isArray(base.sessions)
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
  }

  private assertSnapshotV8Envelope(snapshot: ActivityPublishProposalSnapshotV8): void {
    const root = snapshot as unknown as Record<string, unknown>;
    const base = root.base;
    if (
      !hasExactKeys(root, V8_ROOT_KEYS) ||
      !isRecord(base) ||
      !hasExactKeys(base, V8_BASE_KEYS) ||
      !Number.isInteger(root.baseWorkflowRevision) ||
      (root.baseWorkflowRevision as number) < 0 ||
      typeof root.metricSelectionExplicit !== 'boolean' ||
      typeof root.timePolicySelectionExplicit !== 'boolean' ||
      typeof root.baseSnapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(root.baseSnapshotHash) ||
      typeof root.snapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(root.snapshotHash) ||
      !isStringOrNull(root.templateVersionId) ||
      !isRecord(root.resolvedConfig) ||
      !isRecord(root.activity) ||
      !Array.isArray(root.sessions) ||
      !isStringOrNull(base.templateVersionId) ||
      !isRecord(base.resolvedConfig) ||
      !isRecord(base.activity) ||
      !Array.isArray(base.sessions)
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
  }

  private assertSnapshotV9Envelope(snapshot: ActivityPublishProposalSnapshotV9): void {
    const root = snapshot as unknown as Record<string, unknown>;
    const base = root.base;
    if (
      !hasExactKeys(root, V9_ROOT_KEYS) ||
      !isRecord(base) ||
      !hasExactKeys(base, V9_BASE_KEYS) ||
      !Number.isInteger(root.baseWorkflowRevision) ||
      (root.baseWorkflowRevision as number) < 0 ||
      typeof root.metricSelectionExplicit !== 'boolean' ||
      typeof root.timePolicySelectionExplicit !== 'boolean' ||
      typeof root.contributionPolicySelectionExplicit !== 'boolean' ||
      typeof root.baseSnapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(root.baseSnapshotHash) ||
      typeof root.snapshotHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(root.snapshotHash) ||
      !isStringOrNull(root.templateVersionId) ||
      !isRecord(root.resolvedConfig) ||
      !isRecord(root.activity) ||
      !Array.isArray(root.sessions) ||
      !isStringOrNull(base.templateVersionId) ||
      !isRecord(base.resolvedConfig) ||
      !isRecord(base.activity) ||
      !Array.isArray(base.sessions)
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
  }

  private assertSnapshotV6Fields(
    value: ActivityPublishProposalSnapshotV6Fields,
    activity: ProposalActivity,
  ): void {
    if (
      typeof activity.activityTypeCode !== 'string' ||
      !isStringOrNull(activity.visibilityCode) ||
      typeof activity.isPublicRegistration !== 'boolean' ||
      !isStringOrNull(value.categoryCode) ||
      !isStringOrNull(value.selectedTemplateVersionId) ||
      !Array.isArray(value.plannedSemanticAssignments) ||
      !Array.isArray(value.activityPlaces) ||
      value.timePolicyPointers !== null ||
      value.contributionPolicyPointers !== null ||
      value.metricSetPointer !== null
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    this.assertSnapshotV6PlannedSemanticAssignments(value.plannedSemanticAssignments);
    const expected = this.v6SemanticFields(activity.activityTypeCode);
    if (
      value.categoryCode !== expected.categoryCode ||
      canonicalize(value.plannedSemanticAssignments as unknown as CanonicalValue) !==
        canonicalize(expected.plannedSemanticAssignments as unknown as CanonicalValue)
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    this.assertSnapshotV6ActivityPlaces(value.activityPlaces);
    const summary = value.contentVisibilitySummary;
    if (
      !isRecord(summary) ||
      !hasExactKeys(summary, V6_CONTENT_VISIBILITY_SUMMARY_KEYS) ||
      !isStringOrNull(summary.visibilityCode) ||
      typeof summary.isPublicRegistration !== 'boolean' ||
      summary.visibilityCode !== activity.visibilityCode ||
      summary.isPublicRegistration !== activity.isPublicRegistration
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
  }

  private assertSnapshotV7Fields(
    value: ActivityPublishProposalSnapshotV7Fields,
    activity: ProposalActivity,
  ): void {
    this.assertSnapshotV6Fields({ ...value, metricSetPointer: null }, activity);
    try {
      parseActivityPublishProposalV7MetricFields({
        metricRequirementCode: value.metricRequirementCode,
        metricSetPointer: value.metricSetPointer,
        metricSelectionRevision: value.metricSelectionRevision,
      });
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private assertSnapshotV8Fields(
    value: ActivityPublishProposalSnapshotV8Fields,
    activity: ProposalActivity,
  ): void {
    // V8 retains every V7 field except the old hard-coded `timePolicyPointers: null` invariant.
    this.assertSnapshotV7Fields({ ...value, timePolicyPointers: null }, activity);
    try {
      parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: value.timePolicyPointers,
      });
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private assertSnapshotV9Fields(
    value: ActivityPublishProposalSnapshotV9Fields,
    activity: ProposalActivity,
  ): void {
    this.assertSnapshotV8Fields({ ...value, contributionPolicyPointers: null }, activity);
    try {
      parseActivityPublishProposalV9ContributionPolicyFields({
        contributionPolicyPointers: value.contributionPolicyPointers,
      });
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private assertSnapshotV6PlannedSemanticAssignments(
    assignments: PlannedSemanticAssignment[],
  ): void {
    let previous: PlannedSemanticAssignment | null = null;
    for (const assignment of assignments) {
      const row = assignment as unknown as Record<string, unknown>;
      if (
        !isRecord(row) ||
        !hasExactKeys(row, V6_PLANNED_ASSIGNMENT_KEYS) ||
        typeof row.dimensionCode !== 'string' ||
        typeof row.optionCode !== 'string'
      ) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      if (
        previous !== null &&
        (previous.dimensionCode.localeCompare(assignment.dimensionCode) > 0 ||
          (previous.dimensionCode === assignment.dimensionCode &&
            previous.optionCode.localeCompare(assignment.optionCode) >= 0))
      ) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      previous = assignment;
    }
  }

  private assertSnapshotV6ActivityPlaces(places: ActivityPlaceSnapshot[]): void {
    let previous: ActivityPlaceSnapshot | null = null;
    for (const place of places) {
      const row = place as unknown as Record<string, unknown>;
      if (!isRecord(row)) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      const hasCoordinates = typeof row.longitude === 'string';
      const longitude = hasCoordinates ? Number(row.longitude) : null;
      const latitude = hasCoordinates ? Number(row.latitude) : null;
      if (
        !hasExactKeys(row, V6_ACTIVITY_PLACE_KEYS) ||
        typeof row.id !== 'string' ||
        !isStringOrNull(row.sessionId) ||
        !['primary', 'meeting', 'execution', 'evacuation', 'parking', 'other'].includes(
          row.roleCode as string,
        ) ||
        typeof row.name !== 'string' ||
        typeof row.addressText !== 'string' ||
        !isStringOrNull(row.instruction) ||
        !(row.longitude === null || isCanonicalDecimalString(row.longitude)) ||
        !(row.latitude === null || isCanonicalDecimalString(row.latitude)) ||
        !isStringOrNull(row.coordinateSystemCode) ||
        !isStringOrNull(row.providerCode) ||
        !isStringOrNull(row.providerPlaceId) ||
        !['public', 'accepted', 'staff', 'command'].includes(row.visibilityCode as string) ||
        typeof row.checkInEligible !== 'boolean' ||
        (row.radiusMeters !== null &&
          (!Number.isInteger(row.radiusMeters) || (row.radiusMeters as number) < 0)) ||
        !isStringOrNull(row.sourcePresetId) ||
        !Number.isInteger(row.workflowRevision) ||
        (row.workflowRevision as number) < 0 ||
        hasCoordinates !== (typeof row.latitude === 'string') ||
        hasCoordinates !== (typeof row.coordinateSystemCode === 'string') ||
        (typeof row.coordinateSystemCode === 'string' &&
          !['wgs84', 'gcj02', 'bd09'].includes(row.coordinateSystemCode)) ||
        (hasCoordinates &&
          (longitude === null ||
            latitude === null ||
            !Number.isFinite(longitude) ||
            !Number.isFinite(latitude) ||
            longitude < -180 ||
            longitude > 180 ||
            latitude < -90 ||
            latitude > 90))
      ) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      if (previous !== null && this.compareActivityPlace(previous, place) >= 0) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      previous = place;
    }
  }

  private compareActivityPlace(left: ActivityPlaceSnapshot, right: ActivityPlaceSnapshot): number {
    if (left.sessionId === null && right.sessionId !== null) return -1;
    if (left.sessionId !== null && right.sessionId === null) return 1;
    return (
      (left.sessionId ?? '').localeCompare(right.sessionId ?? '') ||
      left.roleCode.localeCompare(right.roleCode) ||
      left.id.localeCompare(right.id)
    );
  }

  private v6SemanticFields(
    activityTypeCode: string,
  ): Pick<ActivityPublishProposalSnapshotV6Fields, 'categoryCode' | 'plannedSemanticAssignments'> {
    const entry = LEGACY_ACTIVITY_TYPE_MIGRATION_REGISTRY.find(
      (candidate) => candidate.legacyActivityTypeCode === activityTypeCode,
    );
    return {
      categoryCode: entry?.categoryCode ?? null,
      plannedSemanticAssignments: (entry?.facets ?? [])
        .map((facet) => ({
          dimensionCode: facet.dimensionCode,
          optionCode: facet.optionCode,
        }))
        .sort(
          (left, right) =>
            left.dimensionCode.localeCompare(right.dimensionCode) ||
            left.optionCode.localeCompare(right.optionCode),
        ),
    };
  }

  private v6Fields(
    current: Pick<CurrentProposalState, 'selectedTemplateVersionId' | 'activityPlaces'>,
    activity: Pick<
      ProposalActivity,
      'activityTypeCode' | 'visibilityCode' | 'isPublicRegistration'
    >,
  ): ActivityPublishProposalSnapshotV6Fields {
    return {
      ...this.v6SemanticFields(activity.activityTypeCode),
      selectedTemplateVersionId: current.selectedTemplateVersionId,
      activityPlaces: this.sortActivityPlaces(
        current.activityPlaces.map((place) => ({ ...place })),
      ),
      timePolicyPointers: null,
      contributionPolicyPointers: null,
      metricSetPointer: null,
      contentVisibilitySummary: {
        visibilityCode: activity.visibilityCode,
        isPublicRegistration: activity.isPublicRegistration,
      },
    };
  }

  private v7Fields(
    current: Pick<CurrentProposalState, 'selectedTemplateVersionId' | 'activityPlaces'>,
    activity: Pick<
      ProposalActivity,
      'activityTypeCode' | 'visibilityCode' | 'isPublicRegistration'
    >,
    metricFields: ActivityPublishProposalV7MetricFields,
  ): ActivityPublishProposalSnapshotV7Fields {
    const parsed = parseActivityPublishProposalV7MetricFields(metricFields);
    return {
      ...this.v6Fields(current, activity),
      metricRequirementCode: parsed.metricRequirementCode,
      metricSetPointer: parsed.metricSetPointer === null ? null : { ...parsed.metricSetPointer },
      metricSelectionRevision: parsed.metricSelectionRevision,
    };
  }

  private v8Fields(
    current: Pick<CurrentProposalState, 'selectedTemplateVersionId' | 'activityPlaces'>,
    activity: Pick<
      ProposalActivity,
      'activityTypeCode' | 'visibilityCode' | 'isPublicRegistration'
    >,
    metricFields: ActivityPublishProposalV7MetricFields,
    timePolicyFields: ActivityPublishProposalV8TimePolicyFields,
  ): ActivityPublishProposalSnapshotV8Fields {
    const parsed = parseActivityPublishProposalV8TimePolicyFields(timePolicyFields);
    return {
      ...this.v7Fields(current, activity, metricFields),
      timePolicyPointers: parsed.timePolicyPointers,
    };
  }

  private v9Fields(
    current: Pick<CurrentProposalState, 'selectedTemplateVersionId' | 'activityPlaces'>,
    activity: Pick<
      ProposalActivity,
      'activityTypeCode' | 'visibilityCode' | 'isPublicRegistration'
    >,
    metricFields: ActivityPublishProposalV7MetricFields,
    timePolicyFields: ActivityPublishProposalV8TimePolicyFields,
    contributionPolicyFields: ActivityPublishProposalV9ContributionPolicyFields,
  ): ActivityPublishProposalSnapshotV9Fields {
    const parsed = parseActivityPublishProposalV9ContributionPolicyFields(contributionPolicyFields);
    return {
      ...this.v8Fields(current, activity, metricFields, timePolicyFields),
      contributionPolicyPointers: parsed.contributionPolicyPointers,
    };
  }

  private snapshotV6Fields(
    snapshot: ActivityPublishProposalSnapshotV6,
  ): ActivityPublishProposalSnapshotV6Fields {
    return {
      categoryCode: snapshot.categoryCode,
      plannedSemanticAssignments: snapshot.plannedSemanticAssignments,
      selectedTemplateVersionId: snapshot.selectedTemplateVersionId,
      activityPlaces: snapshot.activityPlaces,
      timePolicyPointers: snapshot.timePolicyPointers,
      contributionPolicyPointers: snapshot.contributionPolicyPointers,
      metricSetPointer: snapshot.metricSetPointer,
      contentVisibilitySummary: snapshot.contentVisibilitySummary,
    };
  }

  private snapshotV7Fields(
    snapshot: ActivityPublishProposalSnapshotV7Fields,
  ): ActivityPublishProposalSnapshotV7Fields {
    return {
      categoryCode: snapshot.categoryCode,
      plannedSemanticAssignments: snapshot.plannedSemanticAssignments,
      selectedTemplateVersionId: snapshot.selectedTemplateVersionId,
      activityPlaces: snapshot.activityPlaces,
      timePolicyPointers: snapshot.timePolicyPointers,
      contributionPolicyPointers: snapshot.contributionPolicyPointers,
      metricRequirementCode: snapshot.metricRequirementCode,
      metricSetPointer: snapshot.metricSetPointer,
      metricSelectionRevision: snapshot.metricSelectionRevision,
      contentVisibilitySummary: snapshot.contentVisibilitySummary,
    };
  }

  private snapshotV8Fields(
    snapshot: ActivityPublishProposalSnapshotV8Fields,
  ): ActivityPublishProposalSnapshotV8Fields {
    return {
      ...this.snapshotV7Fields({ ...snapshot, timePolicyPointers: null }),
      timePolicyPointers: parseActivityPublishProposalV8TimePolicyFields({
        timePolicyPointers: snapshot.timePolicyPointers,
      }).timePolicyPointers,
    };
  }

  private snapshotV9Fields(
    snapshot: ActivityPublishProposalSnapshotV9Fields,
  ): ActivityPublishProposalSnapshotV9Fields {
    return {
      ...this.snapshotV8Fields({ ...snapshot, contributionPolicyPointers: null }),
      contributionPolicyPointers: parseActivityPublishProposalV9ContributionPolicyFields({
        contributionPolicyPointers: snapshot.contributionPolicyPointers,
      }).contributionPolicyPointers,
    };
  }

  private snapshotV7MetricFields(
    value: Pick<
      ActivityPublishProposalSnapshotV7Fields,
      'metricRequirementCode' | 'metricSetPointer' | 'metricSelectionRevision'
    >,
  ): ActivityPublishProposalV7MetricFields {
    return parseActivityPublishProposalV7MetricFields({
      metricRequirementCode: value.metricRequirementCode,
      metricSetPointer: value.metricSetPointer,
      metricSelectionRevision: value.metricSelectionRevision,
    });
  }

  private assertV8TimePolicyTransition(
    base: Pick<ActivityPublishProposalSnapshotV8Fields, 'timePolicyPointers'>,
    target: Pick<ActivityPublishProposalSnapshotV8Fields, 'timePolicyPointers'>,
  ): void {
    assertActivityPublishProposalV8TimePolicyTransition(
      { timePolicyPointers: base.timePolicyPointers },
      { timePolicyPointers: target.timePolicyPointers },
    );
  }

  private assertV8TimePolicyTargets(
    fields: Pick<ActivityPublishProposalSnapshotV8Fields, 'timePolicyPointers'>,
    activity: ProposalActivity,
    sessions: ProposalSession[],
  ): void {
    const parsed = parseActivityPublishProposalV8TimePolicyFields({
      timePolicyPointers: fields.timePolicyPointers,
    }).timePolicyPointers;
    if (parsed === null) return;
    const resolved = resolveActivityTimePolicySelection(
      parsed.selection,
      sessions.map((session) => ({
        sessionId: this.sessionReference(session),
        positionIds: session.positions.map((position) => this.positionReference(position)),
      })),
    );
    if (resolved.some((entry) => entry.pointer === null || entry.sourceScope === null)) {
      throw new TypeError('V8 selection leaves a runtime target unresolved');
    }
    const intervals = this.v8Intervals(activity, sessions);
    const expected = resolved
      .map((entry) => {
        const interval = intervals.get(this.v8ScopeKey(entry.scope));
        if (!interval) throw new TypeError('V8 target interval is missing');
        return {
          scope: entry.scope,
          pointer: entry.pointer,
          evaluatorVersion: 1,
          sourceScope: entry.sourceScope,
          effectiveFrom: interval.startAt.toISOString(),
          effectiveUntil: interval.endAt.toISOString(),
        };
      })
      .sort((left, right) =>
        activityTimePolicySelectionScopeKey(left.scope).localeCompare(
          activityTimePolicySelectionScopeKey(right.scope),
        ),
      );
    if (
      canonicalize(expected as unknown as CanonicalValue) !==
      canonicalize(parsed.resolved as unknown as CanonicalValue)
    ) {
      throw new TypeError('V8 resolved selection does not match its target graph');
    }
  }

  private assertV9ContributionPolicyTransition(
    base: ActivityPublishProposalSnapshotV9Fields,
    target: ActivityPublishProposalSnapshotV9Fields,
  ): void {
    assertActivityPublishProposalV9ContributionPolicyTransition(
      { contributionPolicyPointers: base.contributionPolicyPointers },
      { contributionPolicyPointers: target.contributionPolicyPointers },
    );
  }

  private assertV9ContributionPolicyTargets(
    fields: ActivityPublishProposalSnapshotV9Fields,
    activity: ProposalActivity,
    sessions: ProposalSession[],
    verifiedArchives: ReadonlySet<string>,
  ): void {
    const parsed = parseActivityPublishProposalV9ContributionPolicyFields({
      contributionPolicyPointers: fields.contributionPolicyPointers,
    }).contributionPolicyPointers;
    if (parsed === null) return;
    const expectedScopes = new Set(this.v9Intervals(activity, sessions).keys());
    const resolvedByScope = new Map(
      parsed.resolved.map((entry) => [
        activityContributionPolicySelectionScopeKey(entry.scope),
        entry,
      ]),
    );
    if (
      resolvedByScope.size !== expectedScopes.size ||
      [...expectedScopes].some((key) => !resolvedByScope.has(key))
    ) {
      throw new TypeError('V9 resolved selection does not match its target graph');
    }
    const rootScope = {
      layerCode: 'activity' as const,
      sessionId: null,
      positionId: null,
    };
    const root = parsed.selection.items[activityContributionPolicySelectionScopeKey(rootScope)];
    if (!root) throw new TypeError('V9 selection has no activity root');
    for (const item of Object.values(parsed.selection.items)) {
      const key = activityContributionPolicySelectionScopeKey(item.scope);
      if (!expectedScopes.has(key)) {
        const { sessionId, positionId } = item.scope;
        const kinds = parsed.referenceKinds[key];
        if (
          item.scope.layerCode === 'position' &&
          sessionId !== null &&
          positionId !== null &&
          kinds.sessionRefKind === 'id' &&
          kinds.positionRefKind === 'id' &&
          verifiedArchives.has(contributionPolicyPositionReferenceKey({ sessionId, positionId }))
        )
          continue;
        throw new TypeError('V9 selection references an unknown target');
      }
      const resolved = resolvedByScope.get(key)!;
      if (item.selection.mode === 'explicit') {
        if (
          resolved.sourceLayerCode !== item.scope.layerCode ||
          canonicalize(resolved.pointer as unknown as CanonicalValue) !==
            canonicalize(item.selection.pointer as unknown as CanonicalValue)
        ) {
          throw new TypeError('V9 explicit selection does not match resolved pointer');
        }
      }
    }
    if (root.selection.mode === 'explicit') {
      for (const entry of parsed.resolved) {
        const item =
          parsed.selection.items[activityContributionPolicySelectionScopeKey(entry.scope)];
        if (entry.scope.layerCode === 'position' && item === undefined) {
          if (
            entry.sourceLayerCode !== 'activity' ||
            canonicalize(entry.pointer as unknown as CanonicalValue) !==
              canonicalize(root.selection.pointer as unknown as CanonicalValue)
          ) {
            throw new TypeError('V9 activity inheritance does not match resolved pointer');
          }
        }
      }
    } else {
      for (const entry of parsed.resolved) {
        const item =
          parsed.selection.items[activityContributionPolicySelectionScopeKey(entry.scope)];
        if (item?.selection.mode !== 'explicit' && entry.sourceLayerCode !== 'template') {
          throw new TypeError('V9 template inheritance has an invalid source layer');
        }
      }
    }
  }

  private currentV7MetricSelection(current: CurrentProposalState): {
    fields: ActivityPublishProposalV7MetricFields;
    selection: ActivityMetricSelection | null;
  } {
    try {
      if (current.metricSelection === undefined) {
        throw new TypeError('V7 metric facts were not loaded');
      }
      const fields = parseActivityPublishProposalV7MetricFields(current.metricSelection);
      const selection = activitySelectionFromV7MetricFields(fields);
      return { fields, selection };
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_METRIC_SELECTION_INVALID);
      }
      throw error;
    }
  }

  private targetV7MetricSelection(
    base: {
      fields: ActivityPublishProposalV7MetricFields;
      selection: ActivityMetricSelection | null;
    },
    dto: ChangeReviewDto,
  ): {
    fields: ActivityPublishProposalV7MetricFields;
    selection: ActivityMetricSelection | null;
    explicit: boolean;
  } {
    if (dto.metricSelection === undefined) {
      if (dto.expectedMetricSelectionRevision !== undefined) {
        throw new BizException(BizCode.ACTIVITY_METRIC_SELECTION_INVALID);
      }
      return { ...base, explicit: false };
    }
    try {
      const expected = metricInteger(dto.expectedMetricSelectionRevision, 0, 2147483647);
      if (expected !== base.fields.metricSelectionRevision || expected === 2147483647) {
        throw new BizException(BizCode.ACTIVITY_METRIC_SELECTION_STALE);
      }
      const selection = parseActivityMetricSelection(instanceToPlain(dto.metricSelection));
      const sameSelectionFields =
        base.selection === null ? null : metricFieldsFromActivitySelection(selection, expected);
      return {
        // An explicit same selection must still obtain the live catalogue lock below, but it is
        // not a new Activity selection write. Keeping its revision preserves the existing
        // no-effective-change guard and lets unrelated edits retain their historic reference.
        fields:
          sameSelectionFields !== null &&
          sameActivityPublishProposalV7MetricFields(base.fields, sameSelectionFields)
            ? sameSelectionFields
            : metricFieldsFromActivitySelection(
                selection,
                nextActivityPublishProposalV7MetricRevision(expected),
              ),
        selection,
        explicit: true,
      };
    } catch (error) {
      if (error instanceof BizException) throw error;
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_METRIC_SELECTION_INVALID);
      }
      throw error;
    }
  }

  private v7MetricSelectionWrites(
    snapshot:
      | ActivityPublishProposalSnapshotV7
      | ActivityPublishProposalSnapshotV8
      | ActivityPublishProposalSnapshotV9,
  ): boolean {
    try {
      return assertActivityPublishProposalV7MetricTransition(
        this.snapshotV7MetricFields(snapshot.base),
        this.snapshotV7MetricFields(snapshot),
      );
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private v7MetricFieldsFromActivityRow(
    row: ProposalActivityV7Row,
  ): ActivityPublishProposalV7MetricFields {
    try {
      const selection = readActivityMetricSelection(
        {
          metricRequirementCode: row.metricRequirementCode,
          selectedMetricSetVersionId: row.selectedMetricSetVersionId,
          selectedMetricSetDefinitionHash: row.selectedMetricSetDefinitionHash,
          metricSelectionRevision: row.metricSelectionRevision,
        },
        row.selectedMetricSetVersion,
      );
      return metricFieldsFromActivitySelection(selection, row.metricSelectionRevision);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_METRIC_SELECTION_INVALID);
      }
      throw error;
    }
  }

  private assertSnapshotFormTarget(target: RegistrationFormTarget | null): void {
    if (target === null) return;
    if (!target || typeof target !== 'object' || typeof target.schemaHash !== 'string') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    try {
      const canonical = canonicalizeRegistrationFormDefinition(target.definition);
      if (canonical.schemaHash !== target.schemaHash) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
    } catch (error) {
      if (error instanceof BizException) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private assertSnapshotQualificationTarget(
    target: CanonicalQualificationRuleSetsDefinition,
  ): void {
    if (!target || typeof target !== 'object' || !Array.isArray(target.ruleSets)) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    try {
      const canonical = canonicalizeQualificationRuleSets(
        qualificationRuleSetsInputFromCanonical(target),
        'ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID',
      );
      // PostgreSQL JSONB preserves values but not object insertion order. Compare
      // the two fully canonical payloads so a key-order-only round trip cannot
      // invalidate an otherwise frozen review snapshot.
      if (
        canonicalize(canonical.definition as unknown as CanonicalValue) !==
        canonicalize(target as unknown as CanonicalValue)
      ) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
    } catch (error) {
      if (error instanceof BizException) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      throw error;
    }
  }

  private applyActivityPatch(activity: ProposalActivity, patch: Partial<ProposalActivity>): void {
    const {
      startAt,
      endAt,
      registrationDeadline,
      locationLongitude,
      locationLatitude,
      ...directValues
    } = patch;
    if (directValues.content !== undefined) assertActivityMarkdown(directValues.content);
    const registration = registrationWriteColumns(activity, patch);
    assignDefined(activity, directValues);
    Object.assign(activity, registration);
    if (patch.location !== undefined) activity.location = patch.location.trim();
    if (patch.locationSupplement !== undefined)
      activity.locationSupplement = cleanSupplement(patch.locationSupplement);
    if (startAt !== undefined) {
      activity.startAt = dateInput(startAt, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    if (endAt !== undefined) {
      activity.endAt = dateInput(endAt, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    if (registrationDeadline !== undefined) {
      activity.registrationDeadline = nullableDateInput(registrationDeadline);
    }
    if (locationLongitude !== undefined) {
      activity.locationLongitude = decimalInput(locationLongitude);
    }
    if (locationLatitude !== undefined) {
      activity.locationLatitude = decimalInput(locationLatitude);
    }
  }

  private applySessionCollections(sessions: ProposalSession[], dto: ChangeReviewDto): void {
    const seen = new Set<string>();
    for (const patch of dto.sessions.update) {
      if (seen.has(patch.sessionId))
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      seen.add(patch.sessionId);
      const session = sessions.find((item) => item.sessionId === patch.sessionId);
      if (!session) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      this.mergeSession(session, patch);
    }
    for (const item of dto.sessions.cancel) {
      if (seen.has(item.sessionId))
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      seen.add(item.sessionId);
      const session = sessions.find((candidate) => candidate.sessionId === item.sessionId);
      if (!session) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      session.statusCode = 'cancelled';
      for (const position of session.positions) position.cancelled = true;
    }
    // A proposal-local clientRef must never alias a persisted session id: position commands accept
    // either kind of reference, so allowing that collision would silently attach children to the
    // wrong session.
    const refs = new Set<string>(
      sessions.flatMap((session) =>
        [session.sessionId, session.clientRef].filter((value): value is string => value !== null),
      ),
    );
    for (const input of dto.sessions.create) {
      const clientRef = input.clientRef ?? `create:${input.code}`;
      if (refs.has(clientRef))
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      refs.add(clientRef);
      sessions.push(this.createSession(input, clientRef));
    }
  }

  private applyPositionCollections(sessions: ProposalSession[], dto: ChangeReviewDto): void {
    const seen = new Set<string>();
    for (const patch of dto.positions.update) {
      const key = `${patch.sessionId}:${patch.positionId}`;
      if (seen.has(key)) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      seen.add(key);
      const position = this.findPosition(sessions, patch.sessionId, patch.positionId);
      this.mergePosition(position, patch);
    }
    for (const item of dto.positions.cancel) {
      const key = `${item.sessionId}:${item.positionId}`;
      if (seen.has(key)) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      seen.add(key);
      this.findPosition(sessions, item.sessionId, item.positionId).cancelled = true;
    }
    const positionRefs = new Set<string>(
      sessions.flatMap((session) =>
        session.positions
          .flatMap((position) => [position.positionId, position.clientRef])
          .filter((value): value is string => value !== null),
      ),
    );
    for (const input of dto.positions.create) {
      const session = sessions.find(
        (candidate) =>
          candidate.sessionId === input.sessionId || candidate.clientRef === input.sessionId,
      );
      if (!session || session.statusCode !== 'scheduled') {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      if (input.clientRef !== undefined) {
        if (positionRefs.has(input.clientRef)) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        positionRefs.add(input.clientRef);
      }
      session.positions.push(this.createPosition(input));
    }
  }

  /**
   * V5 keeps a full canonical target in the review snapshot. Persisted ids and proposal-local
   * refs deliberately share this short-lived representation; `applyPositions` resolves every
   * local ref to a real database id before the RuleSet version service writes anything.
   */
  private applyQualificationRuleSetCollections(
    sessions: ProposalSession[],
    commands: ChangeReviewQualificationRuleSetCollectionsDto | undefined,
    current: CanonicalQualificationRuleSetsDefinition,
  ): CanonicalQualificationRuleSetsDefinition {
    const targets = new Map<string, QualificationRuleSetInput>();
    for (const ruleSet of qualificationRuleSetsInputFromCanonical(current).ruleSets) {
      targets.set(qualificationScopeKey(ruleSet.scope), ruleSet);
    }
    if (commands !== undefined) {
      const seen = new Set<string>();
      const applyUpsert = (
        input: ChangeReviewQualificationRuleSetUpsertDto,
        kind: 'create' | 'update',
      ): void => {
        const scope = this.resolveQualificationScope(sessions, input.scope);
        const key = qualificationScopeKey(scope);
        if (seen.has(key)) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        seen.add(key);
        if ((kind === 'create' && targets.has(key)) || (kind === 'update' && !targets.has(key))) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        targets.set(key, {
          scope,
          rules: input.rules.map((rule) => ({ ...rule })),
        });
      };
      for (const input of commands.create) applyUpsert(input, 'create');
      for (const input of commands.update) applyUpsert(input, 'update');
      for (const input of commands.cancel) {
        const scope = this.resolveQualificationScope(sessions, input.scope);
        const key = qualificationScopeKey(scope);
        if (seen.has(key) || !targets.has(key)) {
          throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
        }
        seen.add(key);
        targets.delete(key);
      }
    }
    const canonical = canonicalizeQualificationRuleSets(
      { ruleSets: [...targets.values()] },
      'ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID',
    ).definition;
    this.assertQualificationScopeTargetsLive(sessions, canonical);
    return canonical;
  }

  private resolveQualificationScope(
    sessions: ProposalSession[],
    input: ChangeReviewQualificationRuleScopeDto,
  ): QualificationRuleScope {
    if (!input || typeof input !== 'object') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    if (input.sessionId === null) {
      if (input.positionId !== null) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      return { sessionId: null, positionId: null };
    }
    if (typeof input.sessionId !== 'string') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    const session = sessions.find(
      (candidate) =>
        candidate.sessionId === input.sessionId || candidate.clientRef === input.sessionId,
    );
    const sessionId = session?.sessionId ?? session?.clientRef;
    if (!session || typeof sessionId !== 'string') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    if (input.positionId === null) return { sessionId, positionId: null };
    if (typeof input.positionId !== 'string') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    const position = session.positions.find(
      (candidate) =>
        candidate.positionId === input.positionId || candidate.clientRef === input.positionId,
    );
    const positionId = position?.positionId ?? position?.clientRef;
    if (!position || typeof positionId !== 'string') {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    return { sessionId, positionId };
  }

  private assertQualificationScopeTargetsLive(
    sessions: ProposalSession[],
    definition: CanonicalQualificationRuleSetsDefinition,
  ): void {
    for (const ruleSet of definition.ruleSets) {
      if (ruleSet.scope.sessionId === null) continue;
      const session = sessions.find(
        (candidate) =>
          candidate.sessionId === ruleSet.scope.sessionId ||
          candidate.clientRef === ruleSet.scope.sessionId,
      );
      if (!session || session.statusCode !== 'scheduled') {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
      if (ruleSet.scope.positionId === null) continue;
      const position = session.positions.find(
        (candidate) =>
          candidate.positionId === ruleSet.scope.positionId ||
          candidate.clientRef === ruleSet.scope.positionId,
      );
      if (!position || position.cancelled) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      }
    }
  }

  private mergeSession(session: ProposalSession, patch: ChangeReviewSessionUpdateDto): void {
    if (patch.name !== undefined) session.name = patch.name;
    if (patch.startAt !== undefined) {
      session.startAt = dateInput(patch.startAt, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    if (patch.endAt !== undefined) {
      session.endAt = dateInput(patch.endAt, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    if (patch.locationText !== undefined) session.locationText = patch.locationText.trim();
    if (patch.locationSupplement !== undefined)
      session.locationSupplement = cleanSupplement(patch.locationSupplement);
    if (patch.meetingPoint !== undefined) session.meetingPoint = patch.meetingPoint;
    if (patch.executionPoint !== undefined) session.executionPoint = patch.executionPoint;
    if (patch.evacuationPoint !== undefined) session.evacuationPoint = patch.evacuationPoint;
    if (patch.longitude !== undefined) session.longitude = decimalInput(patch.longitude);
    if (patch.latitude !== undefined) session.latitude = decimalInput(patch.latitude);
    if (patch.capacity !== undefined) session.capacity = patch.capacity;
    if (patch.checkInOpenAt !== undefined) {
      session.checkInOpenAt = dateInput(
        patch.checkInOpenAt,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      );
    }
    if (patch.checkInCloseAt !== undefined) {
      session.checkInCloseAt = dateInput(
        patch.checkInCloseAt,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      );
    }
    if (patch.checkOutOpenAt !== undefined) {
      session.checkOutOpenAt = dateInput(
        patch.checkOutOpenAt,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      );
    }
    if (patch.checkOutCloseAt !== undefined) {
      session.checkOutCloseAt = dateInput(
        patch.checkOutCloseAt,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      );
    }
    if (patch.preparationStartAt !== undefined) {
      session.preparationStartAt = nullableDateInput(patch.preparationStartAt);
    }
    if (patch.locationRequired !== undefined) session.locationRequired = patch.locationRequired;
    if (patch.radiusMeters !== undefined) session.radiusMeters = patch.radiusMeters;
    if (patch.lateGraceMinutes !== undefined) session.lateGraceMinutes = patch.lateGraceMinutes;
    if (patch.earlyLeaveThresholdMinutes !== undefined) {
      session.earlyLeaveThresholdMinutes = patch.earlyLeaveThresholdMinutes;
    }
    if (patch.sortOrder !== undefined) session.sortOrder = patch.sortOrder;
  }

  private mergePosition(
    position: ProposalPosition,
    patch: ChangeReviewSessionPositionUpdateDto,
  ): void {
    if (patch.name !== undefined) position.name = patch.name;
    if (patch.attendanceRoleCode !== undefined) {
      position.attendanceRoleCode = patch.attendanceRoleCode;
    }
    if (patch.capacity !== undefined) position.capacity = patch.capacity;
    if (patch.startAt !== undefined) position.startAt = nullableDateInput(patch.startAt);
    if (patch.endAt !== undefined) position.endAt = nullableDateInput(patch.endAt);
    if (patch.genderRequirementCode !== undefined) {
      position.genderRequirementCode = patch.genderRequirementCode;
    }
    if (patch.locationRequired !== undefined) position.locationRequired = patch.locationRequired;
    if (patch.radiusMeters !== undefined) position.radiusMeters = patch.radiusMeters;
    if (patch.leaderMemberId !== undefined) position.leaderMemberId = patch.leaderMemberId;
    if (patch.description !== undefined) position.description = patch.description;
    if (patch.equipmentNotes !== undefined) position.equipmentNotes = patch.equipmentNotes;
    if (patch.sortOrder !== undefined) position.sortOrder = patch.sortOrder;
  }

  private createSession(input: ChangeReviewSessionCreateDto, clientRef: string): ProposalSession {
    return {
      sessionId: null,
      clientRef,
      code: input.code,
      name: input.name,
      startAt: dateInput(input.startAt, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID),
      endAt: dateInput(input.endAt, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID),
      locationText: input.locationText.trim(),
      locationSupplement: cleanSupplement(input.locationSupplement),
      meetingPoint: input.meetingPoint ?? null,
      executionPoint: input.executionPoint ?? null,
      evacuationPoint: input.evacuationPoint ?? null,
      longitude: input.longitude === undefined ? null : decimalInput(input.longitude),
      latitude: input.latitude === undefined ? null : decimalInput(input.latitude),
      capacity: input.capacity ?? null,
      checkInOpenAt: dateInput(
        input.checkInOpenAt,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      ),
      checkInCloseAt: dateInput(
        input.checkInCloseAt,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      ),
      checkOutOpenAt: dateInput(
        input.checkOutOpenAt,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      ),
      checkOutCloseAt: dateInput(
        input.checkOutCloseAt,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      ),
      preparationStartAt:
        input.preparationStartAt === undefined ? null : nullableDateInput(input.preparationStartAt),
      locationRequired: input.locationRequired,
      radiusMeters: input.radiusMeters ?? null,
      locationPolicySourceCode: 'session',
      accuracyWarningMeters: 100,
      lateGraceMinutes: input.lateGraceMinutes ?? 15,
      earlyLeaveThresholdMinutes: input.earlyLeaveThresholdMinutes ?? 15,
      statusCode: 'scheduled',
      sortOrder: input.sortOrder ?? 0,
      positions: [],
    };
  }

  private createPosition(input: ChangeReviewSessionPositionCreateDto): ProposalPosition {
    return {
      positionId: null,
      clientRef: input.clientRef ?? null,
      code: input.code,
      name: input.name,
      attendanceRoleCode: input.attendanceRoleCode,
      capacity: input.capacity ?? null,
      startAt: input.startAt === undefined ? null : nullableDateInput(input.startAt),
      endAt: input.endAt === undefined ? null : nullableDateInput(input.endAt),
      genderRequirementCode: input.genderRequirementCode ?? null,
      qualificationRuleSetId: null,
      locationRequired: input.locationRequired ?? null,
      radiusMeters: input.radiusMeters ?? null,
      leaderMemberId: input.leaderMemberId ?? null,
      description: input.description ?? null,
      equipmentNotes: input.equipmentNotes ?? null,
      sortOrder: input.sortOrder ?? 0,
      cancelled: false,
    };
  }

  private findPosition(
    sessions: ProposalSession[],
    sessionRef: string,
    positionId: string,
  ): ProposalPosition {
    const session = sessions.find(
      (candidate) => candidate.sessionId === sessionRef || candidate.clientRef === sessionRef,
    );
    const position = session?.positions.find((candidate) => candidate.positionId === positionId);
    if (!position) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    return position;
  }

  private sortCollections(sessions: ProposalSession[]): void {
    sessions.sort((left, right) =>
      compareIdentity(
        { sortOrder: left.sortOrder, id: left.sessionId ?? left.clientRef ?? left.code },
        { sortOrder: right.sortOrder, id: right.sessionId ?? right.clientRef ?? right.code },
      ),
    );
    for (const session of sessions) {
      session.positions.sort((left, right) =>
        compareIdentity(
          { sortOrder: left.sortOrder, id: left.positionId ?? left.clientRef ?? left.code },
          { sortOrder: right.sortOrder, id: right.positionId ?? right.clientRef ?? right.code },
        ),
      );
    }
  }

  private assertProposalValid(activity: ProposalActivityInput, sessions: ProposalSession[]): void {
    if (
      activity.allocationModeCode !== undefined &&
      !isActivityAllocationModeCode(activity.allocationModeCode)
    ) {
      throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    }
    const activityStart = new Date(activity.startAt);
    const activityEnd = new Date(activity.endAt);
    if (activityStart >= activityEnd) throw new BizException(BizCode.ACTIVITY_START_END_INVALID);
    if (
      activity.registrationDeadline !== null &&
      !registrationDeadlineFits(new Date(activity.registrationDeadline), activityEnd)
    ) {
      throw new BizException(BizCode.ACTIVITY_REGISTRATION_DEADLINE_INVALID);
    }
    const sessionCodes = new Set<string>();
    const sessionNames = new Set<string>();
    for (const session of sessions) {
      if (sessionCodes.has(session.code))
        throw new BizException(BizCode.ACTIVITY_SESSION_CODE_ALREADY_EXISTS);
      if (sessionNames.has(session.name))
        throw new BizException(BizCode.ACTIVITY_SESSION_NAME_ALREADY_EXISTS);
      sessionCodes.add(session.code);
      sessionNames.add(session.name);
      const startAt = new Date(session.startAt);
      const endAt = new Date(session.endAt);
      if (startAt >= endAt || startAt < activityStart || endAt > activityEnd) {
        throw new BizException(BizCode.ACTIVITY_SESSION_TIME_RANGE_INVALID);
      }
      if (
        session.capacity !== null &&
        (!Number.isInteger(session.capacity) || session.capacity < 1)
      ) {
        throw new BizException(BizCode.ACTIVITY_SESSION_CAPACITY_INVALID);
      }
      const checkInOpenAt = new Date(session.checkInOpenAt);
      const checkInCloseAt = new Date(session.checkInCloseAt);
      const checkOutOpenAt = new Date(session.checkOutOpenAt);
      const checkOutCloseAt = new Date(session.checkOutCloseAt);
      if (
        checkInOpenAt > checkInCloseAt ||
        checkInCloseAt > checkOutCloseAt ||
        checkOutOpenAt > checkOutCloseAt ||
        (session.preparationStartAt !== null && new Date(session.preparationStartAt) > startAt) ||
        session.lateGraceMinutes < 0 ||
        session.lateGraceMinutes > 60 ||
        session.earlyLeaveThresholdMinutes < 0 ||
        session.earlyLeaveThresholdMinutes > 60
      ) {
        throw new BizException(BizCode.ACTIVITY_SESSION_WINDOW_INVALID);
      }
      if (
        (session.locationRequired &&
          (session.radiusMeters === null ||
            !Number.isInteger(session.radiusMeters) ||
            session.radiusMeters < 50 ||
            session.radiusMeters > 10000)) ||
        (!session.locationRequired && session.radiusMeters !== null)
      ) {
        throw new BizException(BizCode.ACTIVITY_SESSION_LOCATION_POLICY_INVALID);
      }
      const positionCodes = new Set<string>();
      const positionNames = new Set<string>();
      for (const position of session.positions) {
        if (positionCodes.has(position.code)) {
          throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_CODE_ALREADY_EXISTS);
        }
        if (positionNames.has(position.name)) {
          throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_NAME_ALREADY_EXISTS);
        }
        positionCodes.add(position.code);
        positionNames.add(position.name);
        if (position.cancelled) continue;
        if (
          position.capacity !== null &&
          (!Number.isInteger(position.capacity) || position.capacity < 1)
        ) {
          throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_CAPACITY_INVALID);
        }
        if ((position.startAt === null) !== (position.endAt === null)) {
          throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_TIME_RANGE_INVALID);
        }
        if (
          position.startAt !== null &&
          position.endAt !== null &&
          (new Date(position.startAt) >= new Date(position.endAt) ||
            new Date(position.startAt) < startAt ||
            new Date(position.endAt) > endAt)
        ) {
          throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_TIME_RANGE_INVALID);
        }
        const effectiveRequired = position.locationRequired ?? session.locationRequired;
        const effectiveRadius = position.radiusMeters ?? session.radiusMeters;
        if (
          (effectiveRequired &&
            (effectiveRadius === null ||
              !Number.isInteger(effectiveRadius) ||
              effectiveRadius < 50 ||
              effectiveRadius > 10000)) ||
          (!effectiveRequired && position.radiusMeters !== null)
        ) {
          throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_LOCATION_POLICY_INVALID);
        }
      }
    }
    // Capacity-bucket application is deliberately deferred to batch 4, but this aggregate's
    // existing static parent/child capacity invariant still applies before a proposal can freeze.
    const parentCapacity = activity.capacity;
    if (parentCapacity !== null) {
      const liveSessions = sessions.filter((session) => session.statusCode === 'scheduled');
      if (
        liveSessions.some(
          (session) => session.capacity !== null && session.capacity > parentCapacity,
        )
      ) {
        throw new BizException(BizCode.ACTIVITY_SESSION_CAPACITY_INVALID);
      }
      const livePositions = liveSessions.flatMap((session) =>
        session.positions.filter((position) => !position.cancelled),
      );
      if (
        livePositions.length > 0 &&
        (livePositions.some((position) => position.capacity === null) ||
          livePositions.reduce((sum, position) => sum + (position.capacity ?? 0), 0) >
            parentCapacity)
      ) {
        throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_CAPACITY_INVALID);
      }
    }
  }

  private resolveConfig(
    activity: ProposalActivity,
    sessions: ProposalSession[],
    template: TemplateRow | null,
  ): ActivityTemplateResolution {
    const systemRadius = this.config.get('attendance.checkInRadiusMeters', { infer: true }) ?? 500;
    const from = <T extends string | number | boolean>(
      activityValue: T | null,
      templateValue: T | null,
      systemValue: T,
    ): ResolvedValue<T> => {
      if (activityValue !== null) return { value: activityValue, source: 'activity' };
      if (templateValue !== null) return { value: templateValue, source: 'template' };
      return { value: systemValue, source: 'system-default' };
    };
    const locationRequired = from(
      activity.defaultLocationRequired,
      template?.defaultLocationRequired ?? null,
      false,
    );
    const radius = from(
      activity.defaultCheckInRadiusMeters,
      template?.defaultCheckInRadiusMeters ?? null,
      systemRadius,
    );
    const sourceFromFrozenPolicy = (policySource: string): ResolutionSource => {
      if (policySource === 'template') return 'template';
      if (policySource === 'system') return 'system-default';
      // `activity` / `session` / `position` all are persisted activity-aggregate choices.
      // The public resolution contract deliberately reduces them to the three documented sources.
      return 'activity';
    };
    return {
      templateVersionId: template?.id ?? null,
      activity: {
        registrationModeCode: from(
          activity.registrationModeCode,
          template?.defaultRegistrationModeCode ?? null,
          'open_apply',
        ),
        locationRequired,
        checkInRadiusMeters: radius,
        archiveWaitingDays: from(
          activity.archiveWaitingDays,
          template?.defaultArchiveWaitingDays ?? null,
          7,
        ),
      },
      sessions: sessions.map((session) => {
        const source = sourceFromFrozenPolicy(session.locationPolicySourceCode);
        return {
          sessionId: session.sessionId,
          code: session.code,
          statusCode: session.statusCode,
          locationRequired: session.locationRequired,
          radiusMeters: session.radiusMeters,
          locationPolicySourceCode: session.locationPolicySourceCode,
          checkInOpenAt: session.checkInOpenAt,
          checkInCloseAt: session.checkInCloseAt,
          checkOutOpenAt: session.checkOutOpenAt,
          checkOutCloseAt: session.checkOutCloseAt,
          lateGraceMinutes: session.lateGraceMinutes,
          earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
          resolution: {
            locationRequired: { value: session.locationRequired, source },
            radiusMeters: { value: session.radiusMeters, source },
            checkInOpenAt: { value: session.checkInOpenAt, source },
            checkInCloseAt: { value: session.checkInCloseAt, source },
            checkOutOpenAt: { value: session.checkOutOpenAt, source },
            checkOutCloseAt: { value: session.checkOutCloseAt, source },
            lateGraceMinutes: { value: session.lateGraceMinutes, source },
            earlyLeaveThresholdMinutes: { value: session.earlyLeaveThresholdMinutes, source },
          },
          positions: session.positions.map((position) => {
            const locationRequiredFromPosition = position.locationRequired !== null;
            const radiusFromPosition = position.radiusMeters !== null;
            const locationPolicySourceCode =
              !locationRequiredFromPosition && !radiusFromPosition
                ? session.locationPolicySourceCode
                : 'position';
            return {
              positionId: position.positionId,
              code: position.code,
              cancelled: position.cancelled,
              locationRequired: position.locationRequired ?? session.locationRequired,
              radiusMeters: position.radiusMeters ?? session.radiusMeters,
              locationPolicySourceCode,
              resolution: {
                locationRequired: {
                  value: position.locationRequired ?? session.locationRequired,
                  source: locationRequiredFromPosition ? 'activity' : source,
                },
                radiusMeters: {
                  value: position.radiusMeters ?? session.radiusMeters,
                  source: radiusFromPosition ? 'activity' : source,
                },
              },
            };
          }),
        };
      }),
    };
  }

  private async applyActivity(
    tx: PrismaTx,
    activityId: string,
    activity: ProposalActivityInput,
    allocationModeCode: string | undefined,
    metricSelection: ActivityPublishProposalV7MetricFields | undefined,
  ): Promise<void> {
    await tx.activity.update({
      where: { id: activityId },
      data: {
        title: activity.title,
        activityTypeCode: activity.activityTypeCode,
        ...(allocationModeCode === undefined ? {} : { allocationModeCode }),
        organizationId: activity.organizationId,
        startAt: new Date(activity.startAt),
        endAt: new Date(activity.endAt),
        location: activity.location,
        isOnline: activity.isOnline ?? false,
        locationSupplement: activity.locationSupplement ?? null,
        description: activity.description,
        capacity: activity.capacity,
        genderRequirementCode: activity.genderRequirementCode,
        registrationDeadline:
          activity.registrationDeadline === null ? null : new Date(activity.registrationDeadline),
        registrationNotes: activity.registrationNotes,
        isPublicRegistration: activity.isPublicRegistration,
        requiresInsurance: activity.requiresInsurance,
        registrationSchema:
          activity.registrationSchema === null
            ? Prisma.DbNull
            : (activity.registrationSchema as Prisma.InputJsonValue),
        // P2-14 刀 B:两列已 DROP,不再回写(快照里的同名键恒 null,只服务哈希兼容)。
        content:
          activity.content === null ? Prisma.DbNull : (activity.content as Prisma.InputJsonValue),
        locationLongitude: activity.locationLongitude,
        locationLatitude: activity.locationLatitude,
        registrationModeCode: activity.registrationModeCode,
        visibilityCode: activity.visibilityCode,
        defaultCheckInRadiusMeters: activity.defaultCheckInRadiusMeters,
        defaultLocationRequired: activity.defaultLocationRequired,
        archiveWaitingDays: activity.archiveWaitingDays,
        ...(metricSelection === undefined
          ? {}
          : {
              metricRequirementCode: metricSelection.metricRequirementCode,
              selectedMetricSetVersionId: metricSelection.metricSetPointer?.id ?? null,
              selectedMetricSetDefinitionHash:
                metricSelection.metricSetPointer?.definitionHash ?? null,
              metricSelectionRevision: metricSelection.metricSelectionRevision,
            }),
      },
    });
  }

  private async applySessions(
    tx: PrismaTx,
    activityId: string,
    sessions: ProposalSession[],
    at: Date,
    baseSessions: readonly ProposalSession[] = [],
  ): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    // Approval verifies the signed base against the locked Activity before applying.
    const baseById = new Map(baseSessions.map((session) => [session.sessionId, session]));
    for (const session of sessions) {
      const data = {
        name: session.name,
        startAt: new Date(session.startAt),
        endAt: new Date(session.endAt),
        locationText: session.locationText,
        locationSupplement: session.locationSupplement ?? null,
        meetingPoint: session.meetingPoint,
        executionPoint: session.executionPoint,
        evacuationPoint: session.evacuationPoint,
        longitude: session.longitude,
        latitude: session.latitude,
        capacity: session.capacity,
        checkInOpenAt: new Date(session.checkInOpenAt),
        checkInCloseAt: new Date(session.checkInCloseAt),
        checkOutOpenAt: new Date(session.checkOutOpenAt),
        checkOutCloseAt: new Date(session.checkOutCloseAt),
        preparationStartAt:
          session.preparationStartAt === null ? null : new Date(session.preparationStartAt),
        locationRequired: session.locationRequired,
        radiusMeters: session.radiusMeters,
        locationPolicySourceCode: session.locationPolicySourceCode,
        accuracyWarningMeters: session.accuracyWarningMeters,
        lateGraceMinutes: session.lateGraceMinutes,
        earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
        statusCode: session.statusCode,
        sortOrder: session.sortOrder,
      };
      if (session.sessionId === null) {
        const created = await tx.activitySession.create({
          data: { activityId, code: session.code, ...data },
          select: { id: true },
        });
        ids.set(session.clientRef ?? session.code, created.id);
      } else {
        await tx.activitySession.update({
          where: { id: session.sessionId },
          data: { ...data, workflowRevision: { increment: 1 } },
        });
        const base = baseById.get(session.sessionId);
        if (base && session.statusCode === 'scheduled') {
          await this.syncApprovedSessionPlace(tx, activityId, session.sessionId, base, session);
        }
        ids.set(session.sessionId, session.sessionId);
      }
      if (session.statusCode === 'cancelled') {
        // `deletedAt` is intentionally untouched: published cancellation preserves the execution row.
        void at;
      }
    }
    return ids;
  }

  private async syncApprovedSessionPlace(
    tx: PrismaTx,
    activityId: string,
    sessionId: string,
    base: ProposalSession,
    target: ProposalSession,
  ): Promise<void> {
    // An omitted legacy field is not a request to clear a place.
    const locationChanged =
      base.locationText !== undefined &&
      target.locationText !== undefined &&
      target.locationText !== base.locationText;
    const coordinate = (value: string | null | undefined) =>
      value == null ? value : new Prisma.Decimal(value).toDecimalPlaces(7);
    const longitude = coordinate(target.longitude);
    const latitude = coordinate(target.latitude);
    const beforeLongitude = coordinate(base.longitude);
    const beforeLatitude = coordinate(base.latitude);
    const coordinatesChanged =
      longitude !== undefined &&
      latitude !== undefined &&
      beforeLongitude !== undefined &&
      beforeLatitude !== undefined &&
      (decimal(longitude) !== decimal(beforeLongitude) ||
        decimal(latitude) !== decimal(beforeLatitude));
    await syncOrdinaryPrimaryPlace(tx, {
      activityId,
      sessionId,
      ...(locationChanged ? { addressText: target.locationText } : {}),
      ...(base.locationSupplement !== target.locationSupplement
        ? { instruction: target.locationSupplement ?? null }
        : {}),
      ...(coordinatesChanged ? { coordinate: { longitude, latitude } } : {}),
    });
  }

  private async applyPositions(
    tx: PrismaTx,
    activityId: string,
    sessions: ProposalSession[],
    sessionIds: Map<string, string>,
    at: Date,
  ): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    for (const session of sessions) {
      const key = session.sessionId ?? session.clientRef ?? session.code;
      const sessionId = sessionIds.get(key);
      if (!sessionId) throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
      for (const position of session.positions) {
        if (position.positionId === null) {
          if (position.cancelled) continue;
          const created = await tx.activitySessionPosition.create({
            data: {
              activityId,
              sessionId,
              code: position.code,
              name: position.name,
              attendanceRoleCode: position.attendanceRoleCode,
              capacity: position.capacity,
              startAt: position.startAt === null ? null : new Date(position.startAt),
              endAt: position.endAt === null ? null : new Date(position.endAt),
              genderRequirementCode: position.genderRequirementCode,
              qualificationRuleSetId: position.qualificationRuleSetId,
              locationRequired: position.locationRequired,
              radiusMeters: position.radiusMeters,
              leaderMemberId: position.leaderMemberId,
              description: position.description,
              equipmentNotes: position.equipmentNotes,
              sortOrder: position.sortOrder,
            },
            select: { id: true },
          });
          if (position.clientRef !== null) ids.set(position.clientRef, created.id);
          continue;
        }
        ids.set(position.positionId, position.positionId);
        if (position.cancelled) {
          await tx.activitySessionPosition.update({
            where: { id: position.positionId },
            data: { deletedAt: at },
          });
          continue;
        }
        await tx.activitySessionPosition.update({
          where: { id: position.positionId },
          data: {
            name: position.name,
            attendanceRoleCode: position.attendanceRoleCode,
            capacity: position.capacity,
            startAt: position.startAt === null ? null : new Date(position.startAt),
            endAt: position.endAt === null ? null : new Date(position.endAt),
            genderRequirementCode: position.genderRequirementCode,
            qualificationRuleSetId: position.qualificationRuleSetId,
            locationRequired: position.locationRequired,
            radiusMeters: position.radiusMeters,
            leaderMemberId: position.leaderMemberId,
            description: position.description,
            equipmentNotes: position.equipmentNotes,
            sortOrder: position.sortOrder,
          },
        });
      }
    }
    return ids;
  }

  private applyFormAndRulesPlaceholder(tx: PrismaTx, activityId: string): Promise<void> {
    void tx;
    void activityId;
    // 第 4 批：Form / Rules proposal application。此刀必须显式经过但不得抢跑实装。
    return Promise.resolve();
  }

  /**
   * 本次审批里**刚**从非 cancelled 变成 cancelled 的既有场次。
   *
   * 提案快照每次都带**全量**场次,一个上次就取消掉的场次在这次快照里仍然是 cancelled ——
   * 只看快照会把它当成「又取消了一次」,联动就会重复发通知。因此判据取 DB 现状:
   * 「快照说 cancelled」且「库里还不是 cancelled」。
   *
   * 新建场次(`sessionId === null`)不进这里:它此刻不可能有报名、二维码或人口贡献。
   */
  /**
   * AC-010 改期检测:提案里点名保留(sessionId 非空且非 cancelled)、但任一**时间窗列**
   * (startAt / endAt / checkIn* / checkOut*)与当前库值不同的场次。只比时间窗 ——
   * 改名 / 改地点 / 改容量不是改期,不触发二维码作废重签。
   */
  private async resolveRescheduledSessionIds(
    tx: PrismaTx,
    activityId: string,
    sessions: readonly ProposalSession[],
    activityPeriodChanged: boolean,
  ): Promise<string[]> {
    // 旧 schemaVersion 的快照可能不带 sessions;防御性收窄 —— 没有场次就没有改期。
    const proposedKept = (sessions ?? []).filter(
      (session) => session.sessionId !== null && session.statusCode !== 'cancelled',
    );
    if (proposedKept.length === 0) return [];
    const rows = await tx.activitySession.findMany({
      where: { activityId, id: { in: proposedKept.map((s) => s.sessionId as string) } },
      select: {
        id: true,
        startAt: true,
        endAt: true,
        checkInOpenAt: true,
        checkInCloseAt: true,
        checkOutOpenAt: true,
        checkOutCloseAt: true,
      },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const changed: string[] = [];
    for (const session of proposedKept) {
      const current = byId.get(session.sessionId as string);
      if (current === undefined) continue;
      const windowChanged =
        activityPeriodChanged ||
        new Date(session.startAt).getTime() !== current.startAt.getTime() ||
        new Date(session.endAt).getTime() !== current.endAt.getTime() ||
        new Date(session.checkInOpenAt).getTime() !== current.checkInOpenAt.getTime() ||
        new Date(session.checkInCloseAt).getTime() !== current.checkInCloseAt.getTime() ||
        new Date(session.checkOutOpenAt).getTime() !== current.checkOutOpenAt.getTime() ||
        new Date(session.checkOutCloseAt).getTime() !== current.checkOutCloseAt.getTime();
      if (windowChanged) changed.push(current.id);
    }
    return changed.sort();
  }

  private async resolveNewlyCancelledSessionIds(
    tx: PrismaTx,
    activityId: string,
    sessions: readonly ProposalSession[],
  ): Promise<string[]> {
    const proposedCancelledIds = sessions.flatMap((session) =>
      session.sessionId !== null && session.statusCode === 'cancelled' ? [session.sessionId] : [],
    );
    if (proposedCancelledIds.length === 0) return [];
    const rows = await tx.activitySession.findMany({
      where: {
        activityId,
        id: { in: proposedCancelledIds },
        statusCode: { not: 'cancelled' },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }
}
