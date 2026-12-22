import { parseGradeCodes } from './activity-registration-grade';
import { isActivityVisibility } from './activity-visibility-codes';
import { createHash } from 'node:crypto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { assertActivityMarkdown, type ActivityMarkdown } from './activity-markdown';
import type { ActivityTemplateDefinitionV1 } from './activity-template-definition-v1';
import { canonicalize, type CanonicalValue } from './settlement-content-hash';

/** Explicit activity fields; omitted creation overrides keep the template's values. */
export interface SimpleActivityInstance {
  readonly capacity?: number | null;
  readonly registrationDeadline?: string | null;
  readonly description?: string | null;
  readonly registrationNotes?: string | null;
  readonly content?: ActivityMarkdown;
  readonly genderRequirementCode?: string | null;
  readonly gradeCodes?: string[];
  readonly requiresInsurance?: boolean;
  readonly registrationModeCode?: string;
  readonly visibilityCode?: string;
  readonly defaultLocationRequired?: boolean;
  readonly defaultCheckInRadiusMeters?: number | null;
}

function invalid(): never {
  throw new BizException(BizCode.BAD_REQUEST);
}

const ORIGINAL_INSTANCE_FIELDS = [
  'capacity',
  'registrationDeadline',
  'description',
  'registrationNotes',
];
const OPTIONAL_INSTANCE_FIELDS = [
  'content',
  'genderRequirementCode',
  'gradeCodes',
  'requiresInsurance',
  'registrationModeCode',
  'visibilityCode',
  'defaultLocationRequired',
  'defaultCheckInRadiusMeters',
];

export function parseSimpleActivityInstance(
  value: unknown,
  saving: true,
): SimpleActivityInstance &
  Required<
    Pick<
      SimpleActivityInstance,
      'capacity' | 'registrationDeadline' | 'description' | 'registrationNotes'
    >
  >;
export function parseSimpleActivityInstance(value: unknown): SimpleActivityInstance;
export function parseSimpleActivityInstance(
  value: unknown,
  saving = false,
): SimpleActivityInstance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const input = value as Record<string, unknown>;
  const keys = new Set([...ORIGINAL_INSTANCE_FIELDS, ...OPTIONAL_INSTANCE_FIELDS]);
  if (
    Object.keys(input).some((key) => !keys.has(key)) ||
    (saving && ORIGINAL_INSTANCE_FIELDS.some((key) => !Object.hasOwn(input, key)))
  )
    invalid();

  const capacity = input.capacity;
  if (
    capacity !== undefined &&
    capacity !== null &&
    (!Number.isInteger(capacity) || Number(capacity) < 1 || Number(capacity) > 2147483647)
  )
    invalid();
  const text = (key: string, limit: number) => {
    const value = input[key];
    if (
      value !== undefined &&
      value !== null &&
      (typeof value !== 'string' || value.length > limit)
    )
      invalid();
    return value;
  };
  const registrationDeadline = text('registrationDeadline', 64);
  if (
    typeof registrationDeadline === 'string' &&
    !Number.isFinite(new Date(registrationDeadline).getTime())
  )
    invalid();
  const registrationModeCode = text('registrationModeCode', 32);
  if (
    registrationModeCode !== undefined &&
    !['open_apply', 'invitation_only', 'admin_only', 'paused'].some(
      (code) => code === registrationModeCode,
    )
  )
    invalid();
  const visibilityCode = text('visibilityCode', 32);
  if (visibilityCode !== undefined && !isActivityVisibility(visibilityCode)) invalid();
  const genderRequirementCode = text('genderRequirementCode', 64);
  if (genderRequirementCode === '') invalid();
  const boolean = (key: string) => {
    const value = input[key];
    if (value !== undefined && typeof value !== 'boolean') invalid();
    return value;
  };
  const requiresInsurance = boolean('requiresInsurance');
  const defaultLocationRequired = boolean('defaultLocationRequired');
  const radius = input.defaultCheckInRadiusMeters;
  if (
    radius !== undefined &&
    radius !== null &&
    (!Number.isInteger(radius) || Number(radius) < 1 || Number(radius) > 2147483647)
  )
    invalid();
  const content = input.content;
  if (content !== undefined) assertActivityMarkdown(content);
  const description = text('description', 2000);
  const registrationNotes = text('registrationNotes', 2000);
  return {
    ...(capacity === undefined ? {} : { capacity: capacity as number | null }),
    ...(registrationDeadline === undefined
      ? {}
      : {
          registrationDeadline:
            registrationDeadline === null ? null : new Date(registrationDeadline).toISOString(),
        }),
    ...(description === undefined ? {} : { description }),
    ...(registrationNotes === undefined ? {} : { registrationNotes }),
    ...(content === undefined ? {} : { content }),
    ...(genderRequirementCode === undefined ? {} : { genderRequirementCode }),
    ...(input.gradeCodes === undefined ? {} : { gradeCodes: parseGradeCodes(input.gradeCodes) }),
    ...(requiresInsurance === undefined ? {} : { requiresInsurance }),
    ...(registrationModeCode == null ? {} : { registrationModeCode }),
    ...(visibilityCode === undefined ? {} : { visibilityCode }),
    ...(defaultLocationRequired === undefined ? {} : { defaultLocationRequired }),
    ...(radius === undefined ? {} : { defaultCheckInRadiusMeters: radius as number | null }),
  };
}

/** Only current per-activity columns are overridden; the selected template is immutable. */
export function simpleActivityOverrideColumns(instance: SimpleActivityInstance) {
  return {
    ...(instance.capacity === undefined ? {} : { capacity: instance.capacity }),
    ...(instance.description === undefined ? {} : { description: instance.description }),
    ...(instance.registrationNotes === undefined
      ? {}
      : { registrationNotes: instance.registrationNotes }),
    ...(instance.content === undefined ? {} : { content: { ...instance.content } }),
    ...(instance.genderRequirementCode === undefined
      ? {}
      : { genderRequirementCode: instance.genderRequirementCode }),
    ...(instance.requiresInsurance === undefined
      ? {}
      : { requiresInsurance: instance.requiresInsurance }),
    ...(instance.registrationModeCode === undefined
      ? {}
      : {
          registrationModeCode: instance.registrationModeCode,
          isPublicRegistration: instance.registrationModeCode === 'open_apply',
        }),
    ...(instance.visibilityCode === undefined ? {} : { visibilityCode: instance.visibilityCode }),
    ...(instance.defaultLocationRequired === undefined
      ? {}
      : { defaultLocationRequired: instance.defaultLocationRequired }),
    ...(instance.defaultCheckInRadiusMeters === undefined
      ? {}
      : { defaultCheckInRadiusMeters: instance.defaultCheckInRadiusMeters }),
  };
}

/** A deliberately narrow layout. No extra sessions, shortened duties or differentiated capacities. */
export function simpleDraftLayout(
  definition: ActivityTemplateDefinitionV1 | null,
  startAt: Date,
  endAt: Date,
  capacity: number | null,
  location: string,
) {
  if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || startAt >= endAt)
    invalid();
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 2147483647))
    invalid();
  if (!definition) {
    return {
      session: { startAt, endAt, capacity, locationText: location, preparationStartAt: null },
      position: { capacity, startAt: null, endAt: null },
    };
  }
  const session = definition.sessions[0];
  const position = session?.positions[0];
  for (const key of ['timePolicySelection', 'contributionPolicySelection']) {
    const selection = (definition as unknown as Record<string, unknown>)[key];
    if (selection && typeof selection === 'object') {
      for (const [field, overrides] of Object.entries(selection)) {
        if (field.endsWith('Overrides') && Array.isArray(overrides) && overrides.length > 0)
          invalid();
      }
    }
  }
  if (
    definition.activity.allocationModeCode !== 'first_come' ||
    definition.sessions.length !== 1 ||
    !session ||
    session.positions.length !== 1 ||
    !position ||
    session.startOffsetMinutes !== 0 ||
    (session.capacity ?? null) !== (definition.activity.capacity ?? null) ||
    (position.capacity ?? null) !== (definition.activity.capacity ?? null) ||
    !position.attendanceRoleCode ||
    !(
      (position.startOffsetMinutes == null && position.endOffsetMinutes == null) ||
      (position.startOffsetMinutes === 0 && position.endOffsetMinutes === session.endOffsetMinutes)
    )
  )
    invalid();
  const add = (date: Date, minutes: number) => new Date(date.getTime() + minutes * 60000);
  const planned = {
    startAt,
    endAt,
    capacity,
    locationText: location,
    preparationStartAt:
      session.preparationStartOffsetMinutes == null
        ? null
        : add(startAt, session.preparationStartOffsetMinutes),
  };
  if (
    planned.preparationStartAt !== null &&
    (planned.preparationStartAt < startAt || planned.preparationStartAt > startAt)
  )
    throw new BizException(BizCode.ACTIVITY_SESSION_WINDOW_INVALID);
  return {
    session: planned,
    position: {
      capacity,
      startAt: position.startOffsetMinutes == null ? null : startAt,
      endAt: position.endOffsetMinutes == null ? null : endAt,
    },
  };
}

/** Fixed caller-selected aggregate projection; never an identity, authorization or request receipt. */
export function isSimpleDraftTemplate(definition: ActivityTemplateDefinitionV1): boolean {
  const start = new Date('2000-01-01T00:00:00.000Z');
  const end = new Date(start.getTime() + (definition.sessions[0]?.endOffsetMinutes ?? 0) * 60000);
  try {
    simpleDraftLayout(definition, start, end, definition.activity.capacity ?? null, 'template');
    return true;
  } catch (error) {
    if (error instanceof BizException) return false;
    throw error;
  }
}

export function simpleDraftHash(facts: CanonicalValue): string {
  return createHash('sha256').update(canonicalize(facts)).digest('hex');
}
