import { parseGradeCodes } from './activity-registration-grade';
import { createHash } from 'node:crypto';
import type { SimpleActivityInstance } from './activity-simple-draft-plan';
import { instanceToPlain } from 'class-transformer';
import { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { CreateActivityDto } from './activities.dto';
import type { AppActivityCreationPlaceDto } from './dto/app/app-managed-activity-creation-place.dto';
import type {
  AppQuickActivityCreationDto,
  AppEmergencyActivityCreationDto,
} from './dto/app/app-managed-activity-creation.dto';
import type { AppProfessionalActivityCreationDto } from './dto/app/app-managed-activity-creation-professional.dto';
import type { RegistrationFormDefinitionInput } from './registration-form-definition';
import { parseActivityMetricSelection } from './activity-metric-selection';
import {
  createActivityTimePolicySelectionDocument,
  parseActivityTimePolicySelectionValue,
  type ActivityTimePolicyPointer,
  type ActivityTimePolicySelectionDocument,
  type ActivityTimePolicySelectionItem,
  type ActivityTimePolicySelectionValue,
} from './activity-time-policy-selection';
import { timePolicyObject, timePolicyText } from './activity-time-policy-command';
import {
  createActivityContributionPolicySelectionDocument,
  parseActivityContributionPolicySelectionValue,
  type ActivityContributionPolicyPointer,
  type ActivityContributionPolicySelectionDocument,
  type ActivityContributionPolicySelectionItem,
  type ActivityContributionPolicySelectionValue,
} from './activity-contribution-policy-selection';
import {
  contributionPolicyObject,
  contributionPolicyText,
} from './activity-contribution-policy-command';

function optionalMetricSelection(value: unknown) {
  if (value === undefined) return {};
  try {
    return { metricSelection: parseActivityMetricSelection(instanceToPlain(value)) };
  } catch (error) {
    if (error instanceof TypeError)
      throw new BizException(BizCode.ACTIVITY_METRIC_SELECTION_INVALID);
    throw error;
  }
}

export interface CreationTimePolicySessionOverride {
  readonly sessionCode: string;
  readonly selection: ActivityTimePolicySelectionValue;
}

export interface CreationTimePolicyPositionOverride {
  readonly sessionCode: string;
  readonly positionCode: string;
  readonly selection: ActivityTimePolicySelectionValue;
}

export interface CreationTimePolicySelection {
  readonly activity: ActivityTimePolicySelectionValue;
  readonly sessionOverrides: readonly CreationTimePolicySessionOverride[];
  readonly positionOverrides: readonly CreationTimePolicyPositionOverride[];
}

export interface CreationTimePolicyMaterializationSession {
  readonly id: string;
  readonly code: string;
  readonly positions: readonly { id: string; code: string }[];
}

function creationTimePolicyCode(value: unknown): string {
  const parsed = timePolicyText(value, 64);
  if (!/^[a-z][a-z0-9_]*$/u.test(parsed)) throw new TypeError('invalid creation time-policy code');
  return parsed;
}

function parseCreationTimePolicySelection(value: unknown): CreationTimePolicySelection {
  const root = timePolicyObject(value, ['activity', 'sessionOverrides', 'positionOverrides']);
  if (!Array.isArray(root.sessionOverrides) || !Array.isArray(root.positionOverrides)) {
    throw new TypeError('creation time-policy overrides must be arrays');
  }
  if (root.sessionOverrides.length > 100 || root.positionOverrides.length > 10_000) {
    throw new TypeError('creation time-policy overrides exceed their bounded input size');
  }
  const sessionOverrides = root.sessionOverrides.map((raw) => {
    const item = timePolicyObject(raw, ['sessionCode', 'selection']);
    return {
      sessionCode: creationTimePolicyCode(item.sessionCode),
      selection: parseActivityTimePolicySelectionValue(item.selection),
    };
  });
  const positionOverrides = root.positionOverrides.map((raw) => {
    const item = timePolicyObject(raw, ['sessionCode', 'positionCode', 'selection']);
    return {
      sessionCode: creationTimePolicyCode(item.sessionCode),
      positionCode: creationTimePolicyCode(item.positionCode),
      selection: parseActivityTimePolicySelectionValue(item.selection),
    };
  });
  if (new Set(sessionOverrides.map((item) => item.sessionCode)).size !== sessionOverrides.length) {
    throw new TypeError('duplicate creation session selection');
  }
  if (
    new Set(positionOverrides.map((item) => JSON.stringify([item.sessionCode, item.positionCode])))
      .size !== positionOverrides.length
  ) {
    throw new TypeError('duplicate creation position selection');
  }
  return {
    activity: parseActivityTimePolicySelectionValue(root.activity),
    sessionOverrides: [...sessionOverrides].sort((left, right) =>
      left.sessionCode.localeCompare(right.sessionCode),
    ),
    positionOverrides: [...positionOverrides].sort(
      (left, right) =>
        left.sessionCode.localeCompare(right.sessionCode) ||
        left.positionCode.localeCompare(right.positionCode),
    ),
  };
}

function optionalTimePolicySelection(value: unknown) {
  if (value === undefined) return {};
  try {
    return {
      timePolicySelection: parseCreationTimePolicySelection(
        instanceToPlain(value, { exposeUnsetFields: false }),
      ),
    };
  } catch (error) {
    if (error instanceof TypeError)
      throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_INVALID);
    throw error;
  }
}

export function creationTimePolicyPointers(
  selection: CreationTimePolicySelection,
): readonly ActivityTimePolicyPointer[] {
  return [
    selection.activity,
    ...selection.sessionOverrides.map((item) => item.selection),
    ...selection.positionOverrides.map((item) => item.selection),
  ].flatMap((item) => (item.pointer ? [item.pointer] : []));
}

export function materializeCreationTimePolicySelection(
  selection: CreationTimePolicySelection,
  sessions: readonly CreationTimePolicyMaterializationSession[],
): ActivityTimePolicySelectionDocument {
  const sessionsByCode = new Map<string, CreationTimePolicyMaterializationSession>();
  const positionsByCode = new Map<string, { sessionId: string; positionId: string }>();
  for (const session of sessions) {
    if (sessionsByCode.has(session.code)) {
      throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_INVALID);
    }
    sessionsByCode.set(session.code, session);
    for (const position of session.positions) {
      const key = JSON.stringify([session.code, position.code]);
      if (positionsByCode.has(key)) {
        throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_INVALID);
      }
      positionsByCode.set(key, { sessionId: session.id, positionId: position.id });
    }
  }
  const items: ActivityTimePolicySelectionItem[] = [
    {
      scope: { layerCode: 'activity', sessionId: null, positionId: null },
      selection: selection.activity,
    },
  ];
  for (const override of selection.sessionOverrides) {
    const session = sessionsByCode.get(override.sessionCode);
    if (!session) throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_INVALID);
    if (override.selection.mode === 'inherit') continue;
    items.push({
      scope: { layerCode: 'session', sessionId: session.id, positionId: null },
      selection: override.selection,
    });
  }
  for (const override of selection.positionOverrides) {
    const position = positionsByCode.get(
      JSON.stringify([override.sessionCode, override.positionCode]),
    );
    if (!position) throw new BizException(BizCode.ACTIVITY_TIME_POLICY_SELECTION_INVALID);
    if (override.selection.mode === 'inherit') continue;
    items.push({
      scope: {
        layerCode: 'position',
        sessionId: position.sessionId,
        positionId: position.positionId,
      },
      selection: override.selection,
    });
  }
  return createActivityTimePolicySelectionDocument(items, { allowTemplate: false });
}

export interface CreationContributionPolicyPositionOverride {
  readonly sessionCode: string;
  readonly positionCode: string;
  readonly selection: ActivityContributionPolicySelectionValue;
}

export interface CreationContributionPolicySelection {
  readonly activity: ActivityContributionPolicySelectionValue;
  readonly positionOverrides: readonly CreationContributionPolicyPositionOverride[];
}

function creationContributionPolicyCode(value: unknown): string {
  const parsed = contributionPolicyText(value, 64);
  if (!/^[a-z][a-z0-9_]*$/u.test(parsed)) {
    throw new TypeError('invalid creation contribution-policy code');
  }
  return parsed;
}

function parseCreationContributionPolicySelection(
  value: unknown,
): CreationContributionPolicySelection {
  const root = contributionPolicyObject(value, ['activity', 'positionOverrides']);
  if (!Array.isArray(root.positionOverrides) || root.positionOverrides.length > 10_000) {
    throw new TypeError('creation contribution-policy overrides must be a bounded array');
  }
  const positionOverrides = root.positionOverrides.map((raw) => {
    const item = contributionPolicyObject(raw, ['sessionCode', 'positionCode', 'selection']);
    return {
      sessionCode: creationContributionPolicyCode(item.sessionCode),
      positionCode: creationContributionPolicyCode(item.positionCode),
      selection: parseActivityContributionPolicySelectionValue(item.selection),
    };
  });
  if (
    new Set(positionOverrides.map((item) => JSON.stringify([item.sessionCode, item.positionCode])))
      .size !== positionOverrides.length
  ) {
    throw new TypeError('duplicate creation contribution-policy position selection');
  }
  return {
    activity: parseActivityContributionPolicySelectionValue(root.activity),
    positionOverrides: [...positionOverrides].sort(
      (left, right) =>
        left.sessionCode.localeCompare(right.sessionCode) ||
        left.positionCode.localeCompare(right.positionCode),
    ),
  };
}

function optionalContributionPolicySelection(value: unknown) {
  if (value === undefined) return {};
  try {
    return {
      contributionPolicySelection: parseCreationContributionPolicySelection(
        instanceToPlain(value, { exposeUnsetFields: false }),
      ),
    };
  } catch (error) {
    if (error instanceof TypeError) {
      throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_INVALID);
    }
    throw error;
  }
}

export function creationContributionPolicyPointers(
  selection: CreationContributionPolicySelection,
): readonly ActivityContributionPolicyPointer[] {
  return [selection.activity, ...selection.positionOverrides.map((item) => item.selection)].flatMap(
    (item) => (item.pointer ? [item.pointer] : []),
  );
}

export function materializeCreationContributionPolicySelection(
  selection: CreationContributionPolicySelection,
  sessions: readonly CreationTimePolicyMaterializationSession[],
): ActivityContributionPolicySelectionDocument {
  const positionsByCode = new Map<string, { sessionId: string; positionId: string }>();
  for (const session of sessions) {
    for (const position of session.positions) {
      const key = JSON.stringify([session.code, position.code]);
      if (positionsByCode.has(key)) {
        throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_INVALID);
      }
      positionsByCode.set(key, { sessionId: session.id, positionId: position.id });
    }
  }
  const items: ActivityContributionPolicySelectionItem[] = [
    {
      scope: { layerCode: 'activity', sessionId: null, positionId: null },
      selection: selection.activity,
    },
  ];
  for (const override of selection.positionOverrides) {
    const position = positionsByCode.get(
      JSON.stringify([override.sessionCode, override.positionCode]),
    );
    if (!position) {
      throw new BizException(BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_INVALID);
    }
    if (override.selection.mode === 'inherit') continue;
    items.push({
      scope: {
        layerCode: 'position',
        sessionId: position.sessionId,
        positionId: position.positionId,
      },
      selection: override.selection,
    });
  }
  return createActivityContributionPolicySelectionDocument(items);
}

function iso(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new BizException(BizCode.BAD_REQUEST);
  return date.toISOString();
}
function dateOrNull(value: string | null | undefined): string | null {
  return value == null ? null : iso(value);
}

/** Explicit wire -> command mapping. Unknown fields can never become Prisma inputs/hash omissions. */
export function mapCreationPlace(dto: AppActivityCreationPlaceDto) {
  return {
    sessionCode: dto.sessionCode,
    roleCode: dto.roleCode,
    visibilityCode: dto.visibilityCode ?? 'public',
    presetId: dto.presetId,
    inline:
      dto.inline === undefined
        ? undefined
        : {
            name: dto.inline.name,
            addressText: dto.inline.addressText,
            instruction: dto.inline.instruction,
            coordinate:
              dto.inline.coordinate === undefined
                ? undefined
                : {
                    longitude: dto.inline.coordinate.longitude,
                    latitude: dto.inline.coordinate.latitude,
                    coordinateSystemCode: dto.inline.coordinate.coordinateSystemCode,
                  },
            providerCode: dto.inline.providerCode,
            providerPlaceId: dto.inline.providerPlaceId,
            checkInEligible: dto.inline.checkInEligible,
            radiusMeters: dto.inline.radiusMeters,
          },
  };
}
export type CreationPlaceCommand = ReturnType<typeof mapCreationPlace>;

export function mapQuickCreation(dto: AppQuickActivityCreationDto) {
  return {
    template: {
      templateVersionId: dto.templateVersionId,
      title: dto.title,
      organizationId: dto.organizationId,
      startAt: iso(dto.startAt),
      endAt: iso(dto.endAt),
      location: dto.location,
      ...(dto.isOnline === undefined ? {} : { isOnline: dto.isOnline }),
      ...(dto.registrationDeadline === undefined
        ? {}
        : { registrationDeadline: dto.registrationDeadline }),
      initiatorMemberId: dto.initiatorMemberId,
      operationKey: dto.operationKey,
    },
    confirmedCapacity: dto.confirmedCapacity,
    ...(dto.gradeCodes === undefined ? {} : { gradeCodes: parseGradeCodes(dto.gradeCodes) }),
    ...(dto.visibilityCode === undefined ? {} : { visibilityCode: dto.visibilityCode }),
    ...(dto.useActivityScheduleForSimpleTemplate === true
      ? { useActivityScheduleForSimpleTemplate: true }
      : {}),
    ...(dto.useActivityLocationForUnmappedSessions === true
      ? { useActivityLocationForUnmappedSessions: true }
      : {}),
    defaultPlaceVisibilityCode: dto.defaultPlaceVisibilityCode ?? 'public',
    places: (dto.places ?? []).map(mapCreationPlace),
  };
}
export type QuickCreationCommand = ReturnType<typeof mapQuickCreation> & {
  readonly instance?: SimpleActivityInstance;
};

export function mapProfessionalCreation(dto: AppProfessionalActivityCreationDto) {
  const activity: CreateActivityDto = {
    title: dto.title,
    organizationId: dto.organizationId,
    startAt: iso(dto.startAt),
    endAt: iso(dto.endAt),
    location: dto.location,
    isOnline: dto.isOnline,
    locationSupplement: dto.locationSupplement,
    activityTypeCode: dto.activityTypeCode,
    allocationModeCode: dto.allocationModeCode,
    initiatorMemberId: dto.initiatorMemberId,
    description: dto.description,
    capacity: dto.capacity ?? undefined,
    genderRequirementCode: dto.genderRequirementCode,
    registrationDeadline: dateOrNull(dto.registrationDeadline),
    registrationNotes: dto.registrationNotes,
    content: dto.content,
    locationLongitude: dto.locationLongitude,
    locationLatitude: dto.locationLatitude,
    isPublicRegistration: dto.isPublicRegistration,
    requiresInsurance: dto.requiresInsurance,
    registrationModeCode: dto.registrationModeCode,
    visibilityCode: dto.visibilityCode,
    defaultLocationRequired: dto.defaultLocationRequired,
    defaultCheckInRadiusMeters: dto.defaultCheckInRadiusMeters,
    archiveWaitingDays: dto.archiveWaitingDays,
  };
  const form: RegistrationFormDefinitionInput | undefined =
    dto.form === undefined
      ? undefined
      : {
          fields: dto.form.fields.map((field) => ({
            fieldCode: field.fieldCode,
            typeCode: field.typeCode,
            label: field.label,
            helpText: field.helpText,
            required: field.required,
            visibilityCode: field.visibilityCode,
            exportable: field.exportable,
            sortOrder: field.sortOrder,
            minValue: field.minValue,
            maxValue: field.maxValue,
            minLength: field.minLength,
            maxLength: field.maxLength,
            maxSelections: field.maxSelections,
            options: field.options?.map((option) => ({ value: option.value, label: option.label })),
            governance:
              field.governance == null
                ? field.governance
                : {
                    purposeCode: field.governance.purposeCode,
                    dataClassCode: field.governance.dataClassCode,
                    retentionPolicyCode: field.governance.retentionPolicyCode,
                    maskingPolicyCode: field.governance.maskingPolicyCode,
                    prefillSourceCode: field.governance.prefillSourceCode,
                  },
          })),
        };
  const sessions = dto.sessions.map(({ session: s, positions }) => ({
    session: {
      code: s.code,
      name: s.name,
      startAt: iso(s.startAt),
      endAt: iso(s.endAt),
      locationText: s.locationText,
      locationSupplement: s.locationSupplement,
      meetingPoint: s.meetingPoint,
      executionPoint: s.executionPoint,
      evacuationPoint: s.evacuationPoint,
      longitude: s.longitude,
      latitude: s.latitude,
      capacity: s.capacity,
      checkInOpenAt: iso(s.checkInOpenAt),
      checkInCloseAt: iso(s.checkInCloseAt),
      checkOutOpenAt: iso(s.checkOutOpenAt),
      checkOutCloseAt: iso(s.checkOutCloseAt),
      preparationStartAt: dateOrNull(s.preparationStartAt),
      locationRequired: s.locationRequired,
      radiusMeters: s.radiusMeters,
      lateGraceMinutes: s.lateGraceMinutes,
      earlyLeaveThresholdMinutes: s.earlyLeaveThresholdMinutes,
      sortOrder: s.sortOrder,
    },
    positions: positions.map((p) => ({
      code: p.code,
      name: p.name,
      attendanceRoleCode: p.attendanceRoleCode,
      capacity: p.capacity,
      startAt: dateOrNull(p.startAt),
      endAt: dateOrNull(p.endAt),
      genderRequirementCode: p.genderRequirementCode,
      locationRequired: p.locationRequired,
      radiusMeters: p.radiusMeters,
      leaderMemberId: p.leaderMemberId,
      description: p.description,
      equipmentNotes: p.equipmentNotes,
      sortOrder: p.sortOrder,
    })),
  }));
  const qualificationRuleSets = (dto.qualificationRuleSets ?? []).map((set) => ({
    sessionCode: set.sessionCode,
    positionCode: set.positionCode,
    rules: set.rules.map((rule) => ({
      ruleTypeCode: rule.ruleTypeCode,
      enforcementCode: rule.enforcementCode,
      operator: rule.operator,
      codes: rule.codes?.slice().sort(),
      organizationIds: rule.organizationIds?.slice().sort(),
      standardIds: rule.standardIds?.slice().sort(),
      minYears: rule.minYears,
      maxYears: rule.maxYears,
      warnScore: rule.warnScore,
      message: rule.message,
      sortOrder: rule.sortOrder,
    })),
  }));
  return {
    operationKey: dto.operationKey,
    activity,
    form,
    places: (dto.places ?? []).map(mapCreationPlace),
    sessions,
    qualificationRuleSets,
    ...optionalMetricSelection(dto.metricSelection),
    ...optionalTimePolicySelection(dto.timePolicySelection),
    ...optionalContributionPolicySelection(dto.contributionPolicySelection),
  };
}
export type ProfessionalCreationCommand = ReturnType<typeof mapProfessionalCreation>;

export function mapEmergencyCreation(dto: AppEmergencyActivityCreationDto) {
  return {
    operationKey: dto.operationKey,
    activity: {
      title: dto.title,
      organizationId: dto.organizationId,
      startAt: iso(dto.startAt),
      endAt: iso(dto.endAt),
      location: dto.location,
      isOnline: dto.isOnline,
      locationLongitude: dto.locationLongitude,
      locationLatitude: dto.locationLatitude,
      locationSupplement: dto.locationSupplement,
      activityTypeCode: dto.activityTypeCode,
      allocationModeCode: dto.allocationModeCode,
      initiatorMemberId: dto.initiatorMemberId,
    },
    coarseLocation: dto.coarseLocation,
    organizationIds: dto.organizationIds?.slice().sort(),
    memberIds: dto.memberIds?.slice().sort(),
    ...optionalMetricSelection(dto.metricSelection),
    ...optionalTimePolicySelection(
      dto.timePolicySelection === undefined
        ? undefined
        : {
            activity: dto.timePolicySelection.activity,
            sessionOverrides: [],
            positionOverrides: [],
          },
    ),
    ...optionalContributionPolicySelection(
      dto.contributionPolicySelection === undefined
        ? undefined
        : {
            activity: dto.contributionPolicySelection.activity,
            positionOverrides: [],
          },
    ),
  };
}
export type EmergencyCreationCommand = ReturnType<typeof mapEmergencyCreation>;

/** Creation requests contain decimal coordinates/form bounds, not settlement amounts. */
function canonicalInput(input: unknown): string {
  if (input === null || typeof input === 'string' || typeof input === 'boolean')
    return JSON.stringify(input);
  if (typeof input === 'number' && Number.isFinite(input)) return JSON.stringify(input);
  if (Array.isArray(input)) {
    const items: readonly unknown[] = input;
    return `[${items.map(canonicalInput).join(',')}]`;
  }
  if (typeof input === 'object' && input !== null) {
    const record = input as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalInput(record[key])}`).join(',')}}`;
  }
  throw new BizException(BizCode.BAD_REQUEST);
}

export const MANAGED_DRAFT_CREATION_COMMAND = 'create_managed_draft';

export function creationRequestHash(mode: string, actorUserId: string, command: unknown): string {
  return createHash('sha256').update(canonicalInput({ mode, actorUserId, command })).digest('hex');
}

/** The new Admin intent changes materialization semantics; it cannot alias an old App command. */
export function quickCreationRequestHash(
  actorUserId: string,
  command: QuickCreationCommand,
  simple: boolean,
): string {
  return creationRequestHash(
    'quick',
    actorUserId,
    simple ? { ...command, layoutMode: 'single_session_v1' } : command,
  );
}

export function isCreationReceiptConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002')
    return false;
  const target = error.meta?.target;
  return (
    target === 'activity_creation_command_receipt_actor_command_key' ||
    (Array.isArray(target) &&
      target.length === 3 &&
      ['actorUserId', 'commandCode', 'operationKey'].every((field) => target.includes(field)))
  );
}
