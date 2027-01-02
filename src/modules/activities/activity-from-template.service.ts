import { registrationWriteColumns } from './activity-registration-write';
import type { ActivityCreationLogin } from './activity-creation-login';
import { assertDraftVisible } from './activity-draft-privacy';
import {
  DEFAULT_ACTIVITY_VISIBILITY,
  type ActivityVisibilityCode,
} from './activity-visibility-codes';
import {
  assertStoredMapLocations,
  cleanSupplement,
  readTemplatePoint,
  templatePointHash,
} from './activity-map-location';
import { assertActivityMarkdownReferences } from './activity-markdown';
import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import appConfig from '../../config/app.config';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import {
  ActivityTemplateDefinitionV1Error,
  parseActivityTemplateDefinitionV1,
  type ActivityTemplateDefinitionV1,
} from './activity-template-definition-v1';
import {
  parseActivityTemplateDefinitionV2,
  type ActivityTemplateDefinitionV2,
} from './activity-template-definition-v2';
import {
  ActivityAccessService,
  ACTIVITY_STATUS_DRAFT,
  DICT_TYPE_ACTIVITY_TYPE,
  DICT_TYPE_GENDER_REQUIREMENT,
  activitySafeSelect,
  type ActivityFullRow,
} from './activity-access.service';
import { ActivityAllocationModeService } from './activity-allocation-mode.service';
import { ActivityAuditRecorder } from './activity-audit-recorder';
import { ActivityImageSigningService } from './activity-image-signing.service';
import { ActivityInitiationPolicy } from './activity-initiation-policy';
import {
  parseSimpleActivityInstance,
  simpleActivityOverrideColumns,
  simpleDraftLayout,
  isSimpleDraftTemplate,
  type SimpleActivityInstance,
} from './activity-simple-draft-plan';
import { ActivityResponseDto } from './activities.dto';
import { toResponseDto } from './activity-presenter';
import { matchesActivityTemplateDefinitionHash } from './activity-template-definition';
import { canonicalize, type CanonicalValue } from './settlement-content-hash';
import { RegistrationFormVersionService } from './registration-form-version.service';
import {
  parseActivityTemplateDefinitionV3,
  type ActivityTemplateDefinitionV3,
} from './activity-template-definition-v3';
import {
  materializeActivityTemplateTimePolicySelection,
  parseActivityTemplateDefinitionV4,
  type ActivityTemplateDefinitionV4,
  type ActivityTemplateTimePolicyMaterializationSession,
} from './activity-template-definition-v4';
import {
  materializeActivityTemplateContributionPolicySelection,
  parseActivityTemplateDefinitionV5,
  type ActivityTemplateDefinitionV5,
} from './activity-template-definition-v5';
import {
  ActivityMetricSelectionAccess,
  lockMetricSelectionReference,
} from './activity-metric-selection-access';
import { metricSelectionColumns } from './activity-metric-selection';
import { ActivityTimePolicySelectionAccess } from './activity-time-policy-selection-access';
import { ActivityTimePolicySelectionService } from './activity-time-policy-selection.service';
import type {
  ActivityTimePolicyPointer,
  ActivityTimePolicySelectionDocument,
} from './activity-time-policy-selection';
import { ActivityContributionPolicySelectionAccess } from './activity-contribution-policy-selection-access';
import { ActivityContributionPolicySelectionService } from './activity-contribution-policy-selection.service';
import type {
  ActivityContributionPolicyPointer,
  ActivityContributionPolicySelectionDocument,
  ActivityContributionPolicyTemplateSelection,
} from './activity-contribution-policy-selection';

const DICT_TYPE_ATTENDANCE_ROLE = 'attendance_role';
const CREATE_FROM_TEMPLATE_OPERATION = 'activity.create.from_template';
const CREATE_FROM_TEMPLATE_UNIQUE_INDEX = 'activity_create_from_template_operation_key_key';
const MILLISECONDS_PER_MINUTE = 60_000;

/**
 * A6 仅是模块内 application command，刻意不做 HTTP DTO / Swagger / Controller。
 * B6 接外部入口时必须先把其 DTO 显式转换为这个闭合输入，不能直接把请求体透传进来。
 */
export interface CreateActivityFromTemplateCommand {
  readonly templateVersionId: string;
  readonly title: string;
  readonly organizationId: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly location: string;
  readonly isOnline?: boolean;
  readonly locationLongitude?: number;
  readonly locationLatitude?: number;
  readonly locationSupplement?: string;
  readonly registrationDeadline?: string | null;
  readonly initiatorMemberId?: string;
  readonly operationKey: string;
}

/**
 * A7 只能通过这个受限模式跳过“由调用者担任发起人”的责任工作流。
 * 这不是泛化开关：Series 生成的 Activity 按已拍板合同必须没有 initiatorMemberId。
 */
export type ActivityFromTemplateInitiatorMode = 'resolve' | 'leave-empty-for-series';

export interface ValidatedActivityTemplateVersion {
  readonly id: string;
  readonly definitionHash: string;
  /** Only V3 supplies the current identity checked by the caller transaction. */
  readonly actor?: CurrentUserPayload;
}

export interface MaterializedActivityFromTemplate {
  readonly created: ActivityFullRow;
  readonly templateVersionId: string;
  readonly definitionHash: string;
  readonly actor?: CurrentUserPayload;
  readonly revalidateSimpleCreation?: () => Promise<CurrentUserPayload>;
  readonly usesSimpleLayout?: boolean;
  readonly simpleLocationPolicy?: { locationRequired: boolean; radiusMeters: number | null };
  /** The outer command supplies its real source receipt/review before persisting this fact. */
  readonly timePolicySelectionInitialization?: {
    readonly selection: ActivityTimePolicySelectionDocument;
    readonly templateId: string;
    readonly templateDefinitionHash: string;
    readonly revalidate: () => Promise<CurrentUserPayload>;
  };
  readonly contributionPolicySelectionInitialization?: {
    readonly selection: ActivityContributionPolicySelectionDocument;
    readonly templateSelection: ActivityContributionPolicyTemplateSelection;
    readonly templateId: string;
    readonly templateDefinitionHash: string;
    readonly revalidate: () => Promise<CurrentUserPayload>;
  };
}

interface NormalizedCreateActivityFromTemplateCommand {
  readonly templateVersionId: string;
  readonly title: string;
  readonly organizationId: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly location: string;
  readonly isOnline?: boolean;
  readonly locationLongitude?: number;
  readonly locationLatitude?: number;
  readonly locationSupplement?: string;
  readonly registrationDeadline: Date | null;
  readonly initiatorMemberId: string | undefined;
  readonly operationKey: string;
}

interface LockedTemplateVersion {
  readonly id: string;
  readonly familyId: string | null;
  readonly activityTypeCode: string;
  readonly statusCode: string;
  readonly schemaVersion: number | null;
  readonly definitionJson: Prisma.JsonValue | null;
  readonly definitionHash: string | null;
  readonly effectiveFrom: Date | null;
  readonly effectiveTo: Date | null;
}

interface MaterializedSessionPosition {
  readonly code: string;
  readonly name: string;
  readonly attendanceRoleCode: string;
  readonly capacity: number | null;
  readonly startAt: Date | null;
  readonly endAt: Date | null;
  readonly genderRequirementCode: string | null;
  readonly locationRequired: boolean | null;
  readonly radiusMeters: number | null;
  readonly description: string | null;
  readonly equipmentNotes: string | null;
  readonly sortOrder: number;
}

interface MaterializedSession {
  readonly code: string;
  readonly name: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly locationText: string;
  readonly capacity: number | null;
  readonly checkInOpenAt: Date;
  readonly checkInCloseAt: Date;
  readonly checkOutOpenAt: Date;
  readonly checkOutCloseAt: Date;
  readonly preparationStartAt: Date | null;
  readonly lateGraceMinutes: number;
  readonly earlyLeaveThresholdMinutes: number;
  readonly sortOrder: number;
  readonly positions: readonly MaterializedSessionPosition[];
}

type ParsedActivityTemplateDefinition =
  | ActivityTemplateDefinitionV1
  | ActivityTemplateDefinitionV2
  | ActivityTemplateDefinitionV3
  | ActivityTemplateDefinitionV4
  | ActivityTemplateDefinitionV5;

function templateTimePolicyPointers(
  definition: ActivityTemplateDefinitionV4,
): readonly ActivityTimePolicyPointer[] {
  return [
    definition.timePolicySelection.default,
    ...definition.timePolicySelection.sessionOverrides.map((item) => item.selection),
    ...definition.timePolicySelection.positionOverrides.map((item) => item.selection),
  ].flatMap((selection) => (selection.pointer ? [selection.pointer] : []));
}

function hasMetricSelection(
  definition: ParsedActivityTemplateDefinition,
): definition is ActivityTemplateDefinitionV3 | ActivityTemplateDefinitionV4 {
  return 'metricSelection' in definition;
}

function isTemplateDefinitionV4(
  definition: ParsedActivityTemplateDefinition,
): definition is ActivityTemplateDefinitionV4 {
  return 'timePolicySelection' in definition;
}

function isTemplateDefinitionV5(
  definition: ParsedActivityTemplateDefinition,
): definition is ActivityTemplateDefinitionV5 {
  return 'contributionPolicySelection' in definition;
}

function templateContributionPolicyPointers(
  definition: ActivityTemplateDefinitionV5,
): readonly ActivityContributionPolicyPointer[] {
  return [
    definition.contributionPolicySelection.activityDefault,
    ...definition.contributionPolicySelection.positionOverrides.map((item) => item.selection),
  ].flatMap((selection) => (selection.pointer ? [selection.pointer] : []));
}

function hasRegistrationForm(
  definition: ParsedActivityTemplateDefinition,
): definition is
  | ActivityTemplateDefinitionV2
  | ActivityTemplateDefinitionV3
  | ActivityTemplateDefinitionV4 {
  return 'registrationForm' in definition;
}

function badRequest(): never {
  throw new BizException(BizCode.BAD_REQUEST);
}

function requireString(value: unknown, min: number, max: number): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) badRequest();
  return value;
}

function requireDate(value: unknown): Date {
  if (typeof value !== 'string') badRequest();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) badRequest();
  return date;
}

function optionalDate(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  return requireDate(value);
}

function addMinutes(base: Date, offsetMinutes: number): Date {
  const timestamp = base.getTime() + offsetMinutes * MILLISECONDS_PER_MINUTE;
  if (!Number.isSafeInteger(timestamp) || Number.isNaN(timestamp)) {
    throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
  }
  return date;
}

function toHashPayload(
  command: NormalizedCreateActivityFromTemplateCommand,
  actorUserId: string,
  definitionHash: string,
): CanonicalValue {
  return {
    action: CREATE_FROM_TEMPLATE_OPERATION,
    actorUserId,
    operationKey: command.operationKey,
    templateVersionId: command.templateVersionId,
    definitionHash,
    title: command.title,
    organizationId: command.organizationId,
    startAt: command.startAt.toISOString(),
    endAt: command.endAt.toISOString(),
    location: command.location,
    ...templatePointHash(command),
    registrationDeadline: command.registrationDeadline?.toISOString() ?? null,
    initiatorMemberId: command.initiatorMemberId ?? null,
  };
}

function buildRequestHash(
  command: NormalizedCreateActivityFromTemplateCommand,
  actorUserId: string,
  definitionHash: string,
  creationContextHash?: string,
): string {
  return createHash('sha256')
    .update(
      canonicalize(
        creationContextHash === undefined
          ? toHashPayload(command, actorUserId, definitionHash)
          : { a6: toHashPayload(command, actorUserId, definitionHash), creationContextHash },
      ),
      'utf8',
    )
    .digest('hex');
}

@Injectable()
export class ActivityFromTemplateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ActivityAccessService,
    private readonly allocationModes: ActivityAllocationModeService,
    private readonly initiationPolicy: ActivityInitiationPolicy,
    private readonly auditRecorder: ActivityAuditRecorder,
    private readonly registrationForms: RegistrationFormVersionService,
    private readonly images: ActivityImageSigningService,
    @Inject(appConfig.KEY) private readonly config: ConfigType<typeof appConfig>,
    private readonly metricAccess: ActivityMetricSelectionAccess,
    private readonly timePolicyAccess: ActivityTimePolicySelectionAccess,
    private readonly timePolicySelections: ActivityTimePolicySelectionService,
    private readonly contributionPolicyAccess: ActivityContributionPolicySelectionAccess,
    private readonly contributionPolicySelections: ActivityContributionPolicySelectionService,
  ) {}

  /**
   * 唯一写入口：权限 → 同一事务内幂等 / 模板锁 / 复制 / 审计。
   *
   * `ActivityWriteService.create` 与 `ActivityDraftService` 都各自拥有 transaction，不能在
   * 这里嵌套调用；A6 必须让 Activity、sessions、positions 与 audit 成败一致。
   */
  async createFromTemplate(
    command: CreateActivityFromTemplateCommand,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityResponseDto> {
    await this.access.assertCanOrThrow(user, 'activity.create.record');
    const input = this.normalizeCommand(command);

    let row: ActivityFullRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        // 幂等重放必须先于「当前模板是否可选」判定。已成功命令在模板后来 retired 后仍返回原结果。
        const replay = await this.findReplay(tx, input, user.id, undefined, user);
        if (replay) return replay;

        const materialized = await this.materializeNormalizedWithinTransaction({
          tx,
          input,
          user,
          initiatorMode: 'resolve',
        });

        if (materialized.timePolicySelectionInitialization) {
          await this.timePolicySelections.initializeWithinTransaction({
            tx,
            activityId: materialized.created.id,
            selection: materialized.timePolicySelectionInitialization.selection,
            actor: materialized.actor ?? user,
            meta: auditMeta,
            source: {
              originCode: 'template_creation',
              templateId: materialized.timePolicySelectionInitialization.templateId,
              templateDefinitionHash:
                materialized.timePolicySelectionInitialization.templateDefinitionHash,
            },
            revalidate: materialized.timePolicySelectionInitialization.revalidate,
          });
        }
        if (materialized.contributionPolicySelectionInitialization) {
          await this.contributionPolicySelections.initializeWithinTransaction({
            tx,
            activityId: materialized.created.id,
            selection: materialized.contributionPolicySelectionInitialization.selection,
            templateSelection:
              materialized.contributionPolicySelectionInitialization.templateSelection,
            actor: materialized.actor ?? user,
            meta: auditMeta,
            source: {
              originCode: 'template_creation',
              templateId: materialized.contributionPolicySelectionInitialization.templateId,
              templateDefinitionHash:
                materialized.contributionPolicySelectionInitialization.templateDefinitionHash,
            },
            revalidate: materialized.contributionPolicySelectionInitialization.revalidate,
          });
        }

        await this.auditRecorder.logCreateFromTemplate({
          created: materialized.created,
          actorUserId: (materialized.actor ?? user).id,
          actorRoleSnap: (materialized.actor ?? user).role,
          templateVersionId: materialized.templateVersionId,
          definitionHash: materialized.definitionHash,
          nextStatusCode: ACTIVITY_STATUS_DRAFT,
          auditMeta,
          tx,
        });
        return materialized.created;
      });
    } catch (error) {
      if (!this.isOperationKeyConflict(error)) throw error;
      const replay = await this.prisma.$transaction((tx) =>
        this.findReplay(tx, input, user.id, undefined, user),
      );
      if (!replay) {
        throw new BizException(BizCode.ACTIVITY_CREATE_FROM_TEMPLATE_OPERATION_KEY_CONFLICT);
      }
      row = replay;
    }

    return toResponseDto(row, await this.images.signImages(row));
  }

  /**
   * 供 A7 在自己持有的根事务中复用 A6 的模板锁、校验和 Activity/Session/Position 物化。
   * 它不查 A6 operationKey 重放，也不写 audit；两者必须由调用方同一根事务统一处理。
   */
  async materializeWithinTransaction(args: {
    readonly tx: Prisma.TransactionClient;
    readonly command: CreateActivityFromTemplateCommand;
    readonly user: CurrentUserPayload;
    readonly initiatorMode: ActivityFromTemplateInitiatorMode;
    readonly expectedDefinitionHash?: string;
    readonly creationContextHash?: string;
    readonly confirmedCapacity?: number | null;
    readonly simple?: boolean;
    readonly useActivityScheduleForSimpleTemplate?: boolean;
    readonly quickVisibility?: ActivityVisibilityCode;
    readonly instance?: SimpleActivityInstance;
    readonly creationSurface?: 'admin' | 'app';
  }): Promise<MaterializedActivityFromTemplate> {
    return this.materializeNormalizedWithinTransaction({
      tx: args.tx,
      input: this.normalizeCommand(args.command),
      user: args.user,
      initiatorMode: args.initiatorMode,
      expectedDefinitionHash: args.expectedDefinitionHash,
      creationContextHash: args.creationContextHash,
      confirmedCapacity: args.confirmedCapacity,
      useActivityScheduleForSimpleTemplate: args.useActivityScheduleForSimpleTemplate,
      quickVisibility: args.quickVisibility,
      ...(args.simple
        ? {
            simple: true,
            instance:
              args.instance === undefined ? undefined : parseSimpleActivityInstance(args.instance),
            creationSurface: args.creationSurface,
          }
        : {}),
    });
  }

  /** B6 root transaction owns replay, places and the minimal creation audit together. */
  async findCreationReplayWithinTransaction(
    tx: Prisma.TransactionClient,
    command: CreateActivityFromTemplateCommand,
    actorUserId: string,
    creationContextHash: string,
    user: CurrentUserPayload,
    simple: boolean,
    login: ActivityCreationLogin,
  ): Promise<ActivityFullRow | null> {
    return this.findReplay(
      tx,
      this.normalizeCommand(command),
      actorUserId,
      creationContextHash,
      user,
      simple,
      login,
    );
  }

  isCreationOperationKeyConflict(error: unknown): boolean {
    return this.isOperationKeyConflict(error);
  }

  /** Caller owns the aggregate lock, current authorization and all writes. */
  async simpleDraftTemplateWithinTransaction(
    tx: Prisma.TransactionClient,
    templateVersionId: string,
    revalidate: () => Promise<void>,
  ) {
    const template = await this.lockTemplateVersion(tx, templateVersionId);
    await revalidate();
    const selected = this.selectDefinitionOrThrow(template);
    await this.assertGovernedTemplateFamily(tx, template.familyId);
    return selected;
  }

  /**
   * 只校验并锁定精确 Version，给 A7 写 Revision 时冻结 definitionHash 使用。
   * 不暴露 Prisma row，也不让 Series 自己复制 A3/A6 的可选 Version 判定。
   */
  async validateExactTemplateVersionWithinTransaction(args: {
    readonly tx: Prisma.TransactionClient;
    readonly templateVersionId: string;
    readonly user?: CurrentUserPayload;
    readonly organizationId?: string;
  }): Promise<ValidatedActivityTemplateVersion> {
    const template = await this.lockTemplateVersion(args.tx, args.templateVersionId);
    const { definitionHash, definition } = this.selectDefinitionOrThrow(template);
    let currentActor: CurrentUserPayload | undefined;
    if (
      hasMetricSelection(definition) ||
      isTemplateDefinitionV4(definition) ||
      isTemplateDefinitionV5(definition)
    ) {
      const actor = args.user;
      const organizationId = args.organizationId;
      if (!actor || !organizationId) throw new BizException(BizCode.BAD_REQUEST);
      const revalidate = async () => {
        if (hasMetricSelection(definition)) {
          const current = await this.metricAccess.authorizeCreation(
            args.tx,
            actor,
            'admin',
            organizationId,
            undefined,
            false,
          );
          currentActor = current.actor;
        }
        if (isTemplateDefinitionV4(definition)) {
          currentActor = await this.timePolicyAccess.authorizeCreation(
            args.tx,
            actor,
            'admin',
            organizationId,
            undefined,
            false,
          );
        }
        if (isTemplateDefinitionV5(definition)) {
          currentActor = await this.contributionPolicyAccess.authorizeCreation(
            args.tx,
            actor,
            'admin',
            organizationId,
            undefined,
            false,
          );
        }
        await this.assertGovernedTemplateFamily(args.tx, template.familyId);
      };
      await revalidate();
      if (hasMetricSelection(definition)) {
        await lockMetricSelectionReference(args.tx, definition.metricSelection, revalidate);
      }
      if (isTemplateDefinitionV4(definition)) {
        await this.timePolicySelections.assertPointersAvailableWithinTransaction(
          args.tx,
          templateTimePolicyPointers(definition),
          revalidate,
        );
      }
      if (isTemplateDefinitionV5(definition)) {
        await this.contributionPolicySelections.assertPointersAvailableWithinTransaction(
          args.tx,
          templateContributionPolicyPointers(definition),
          revalidate,
        );
      }
    }
    return { id: template.id, definitionHash, ...(currentActor ? { actor: currentActor } : {}) };
  }

  private async materializeNormalizedWithinTransaction(args: {
    readonly tx: Prisma.TransactionClient;
    readonly input: NormalizedCreateActivityFromTemplateCommand;
    readonly user: CurrentUserPayload;
    readonly initiatorMode: ActivityFromTemplateInitiatorMode;
    readonly expectedDefinitionHash?: string;
    readonly creationContextHash?: string;
    readonly confirmedCapacity?: number | null;
    readonly simple?: boolean;
    readonly useActivityScheduleForSimpleTemplate?: boolean;
    readonly quickVisibility?: ActivityVisibilityCode;
    readonly instance?: SimpleActivityInstance;
    readonly creationSurface?: 'admin' | 'app';
  }): Promise<MaterializedActivityFromTemplate> {
    const template = await this.lockTemplateVersion(args.tx, args.input.templateVersionId);
    const { definition, definitionHash } = this.selectDefinitionOrThrow(template);
    let actor = args.user;
    let authorizedInitiator: string | undefined;
    let policyRevalidate: (() => Promise<CurrentUserPayload>) | undefined;
    if (args.simple) {
      const current = await this.metricAccess.authorizeSimpleCreation(
        args.tx,
        args.user,
        args.input.organizationId,
      );
      actor = current.actor;
      authorizedInitiator = current.initiatorMemberId;
      if (!hasMetricSelection(definition))
        throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
    }
    if (
      hasMetricSelection(definition) ||
      isTemplateDefinitionV4(definition) ||
      isTemplateDefinitionV5(definition)
    ) {
      const revalidate = async () => {
        const surface =
          args.creationSurface ?? (args.creationContextHash === undefined ? 'admin' : 'app');
        const requireInitiator =
          args.initiatorMode === 'resolve' && this.config.activityResponsibilityWorkflow.enabled;
        if (hasMetricSelection(definition)) {
          const current = args.simple
            ? await this.metricAccess.authorizeSimpleCreation(
                args.tx,
                args.user,
                args.input.organizationId,
              )
            : await this.metricAccess.authorizeCreation(
                args.tx,
                args.user,
                surface,
                args.input.organizationId,
                args.input.initiatorMemberId,
                requireInitiator,
              );
          actor = current.actor;
          authorizedInitiator = current.initiatorMemberId;
        }
        // 后台简单创建只能继承模板预设。上面已在目标组织复核创建权，下面仍锁定并校验政策引用。
        if (!args.simple && isTemplateDefinitionV4(definition)) {
          actor = await this.timePolicyAccess.authorizeCreation(
            args.tx,
            args.user,
            surface,
            args.input.organizationId,
            args.input.initiatorMemberId,
            requireInitiator,
          );
        }
        if (!args.simple && isTemplateDefinitionV5(definition)) {
          actor = await this.contributionPolicyAccess.authorizeCreation(
            args.tx,
            args.user,
            surface,
            args.input.organizationId,
            args.input.initiatorMemberId,
            requireInitiator,
          );
        }
        await this.assertGovernedTemplateFamily(args.tx, template.familyId);
        return actor;
      };
      policyRevalidate = revalidate;
      await revalidate();
      if (hasMetricSelection(definition)) {
        await lockMetricSelectionReference(args.tx, definition.metricSelection, async () => {
          await revalidate();
        });
      }
      if (isTemplateDefinitionV4(definition)) {
        await this.timePolicySelections.assertPointersAvailableWithinTransaction(
          args.tx,
          templateTimePolicyPointers(definition),
          async () => {
            await revalidate();
          },
        );
      }
      if (isTemplateDefinitionV5(definition)) {
        await this.contributionPolicySelections.assertPointersAvailableWithinTransaction(
          args.tx,
          templateContributionPolicyPointers(definition),
          async () => {
            await revalidate();
          },
        );
      }
    }
    if (
      args.expectedDefinitionHash !== undefined &&
      args.expectedDefinitionHash !== definitionHash
    ) {
      throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
    }
    if (
      args.confirmedCapacity !== undefined &&
      args.confirmedCapacity !== (definition.activity.capacity ?? null)
    ) {
      throw new BizException(BizCode.BAD_REQUEST);
    }
    const requestHash = buildRequestHash(
      args.input,
      args.user.id,
      definitionHash,
      args.creationContextHash,
    );

    this.allocationModes.assertValidMode(definition.activity.allocationModeCode);
    this.access.assertStartEndValid(args.input.startAt, args.input.endAt);
    const materializedInput =
      args.instance?.registrationDeadline === undefined
        ? args.input
        : {
            ...args.input,
            registrationDeadline:
              args.instance.registrationDeadline === null
                ? null
                : new Date(args.instance.registrationDeadline),
          };
    this.access.assertRegistrationDeadlineValid(
      materializedInput.registrationDeadline,
      materializedInput.endAt,
    );
    // The layout hint never changes the App permission checks or accepts admin instance overrides.
    const usesSimpleLayout =
      args.simple ||
      (args.useActivityScheduleForSimpleTemplate && isSimpleDraftTemplate(definition));
    const sessions = usesSimpleLayout
      ? this.materializeSimpleSessions(
          definition,
          args.input.startAt,
          args.input.endAt,
          args.instance?.capacity === undefined
            ? (definition.activity.capacity ?? null)
            : args.instance.capacity,
          args.input.location,
        )
      : this.materializeSessions(definition, args.input.startAt, args.input.endAt);
    await this.access.assertDictItemValid(
      DICT_TYPE_ACTIVITY_TYPE,
      template.activityTypeCode,
      BizCode.ACTIVITY_TYPE_CODE_INVALID,
      args.tx,
    );
    const genderRequirementCode =
      args.instance?.genderRequirementCode === undefined
        ? definition.activity.genderRequirementCode
        : args.instance.genderRequirementCode;
    if (genderRequirementCode !== undefined && genderRequirementCode !== null) {
      await this.access.assertDictItemValid(
        DICT_TYPE_GENDER_REQUIREMENT,
        genderRequirementCode,
        BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
        args.tx,
      );
    }
    await this.access.assertOrganizationValidAndNonRoot(args.input.organizationId, args.tx);
    await this.assertMaterializedReferences(args.tx, sessions);

    if (
      args.initiatorMode === 'leave-empty-for-series' &&
      args.input.initiatorMemberId !== undefined
    ) {
      badRequest();
    }
    // Quick V1/V2 have no metric/policy selector to recheck creation after the
    // template lock. Keep the standalone and series initiator rules separate.
    const quick = args.creationContextHash !== undefined;
    if (quick && !hasMetricSelection(definition)) {
      const current = await this.metricAccess.authorizeCreation(
        args.tx,
        args.user,
        'app',
        args.input.organizationId,
        args.input.initiatorMemberId,
      );
      actor = current.actor;
      authorizedInitiator = current.initiatorMemberId;
    }
    if (quick && actor.memberId !== args.user.memberId) throw new BizException(BizCode.FORBIDDEN);
    const initiatorMemberId =
      args.initiatorMode === 'leave-empty-for-series'
        ? undefined
        : this.config.activityResponsibilityWorkflow.enabled
          ? quick || hasMetricSelection(definition)
            ? authorizedInitiator
            : await this.initiationPolicy.resolveInitiator(
                actor,
                args.input.organizationId,
                args.input.initiatorMemberId,
                args.tx,
              )
          : undefined;
    if (args.instance?.content !== undefined) {
      await assertActivityMarkdownReferences(args.tx, null, args.instance.content);
    }
    const defaults = this.activityCreateData({
      input: materializedInput,
      templateVersionId: template.id,
      activityTypeCode: template.activityTypeCode,
      definition,
      requestHash,
      initiatorMemberId,
    });
    const overrides = {
      ...(args.quickVisibility === undefined ? {} : { visibilityCode: args.quickVisibility }),
      ...args.instance,
    };
    const created = await args.tx.activity.create({
      data: {
        ...defaults,
        // 与原始模板比较，避免把模板内的冲突先收窄后又误判为主动重新开放。
        ...simpleActivityOverrideColumns(overrides, definition.activity),
        ...(hasMetricSelection(definition)
          ? metricSelectionColumns(definition.metricSelection)
          : {}),
      },
      select: activitySafeSelect,
    });

    if (
      usesSimpleLayout &&
      created.defaultLocationRequired &&
      sessions[0].positions[0].locationRequired === false
    ) {
      throw new BizException(BizCode.ACTIVITY_SESSION_LOCATION_POLICY_INVALID);
    }
    const timePolicySessions: ActivityTemplateTimePolicyMaterializationSession[] = [];
    for (const session of sessions) {
      const usePoint =
        args.creationContextHash === undefined &&
        (sessions.length === 1 || session.locationText.trim() === created.location);
      const createdSession = await args.tx.activitySession.create({
        data: {
          activityId: created.id,
          code: session.code,
          name: session.name,
          startAt: session.startAt,
          endAt: session.endAt,
          locationText: usePoint ? created.location : session.locationText,
          locationSupplement: usePoint ? created.locationSupplement : null,
          meetingPoint: null,
          executionPoint: null,
          evacuationPoint: null,
          longitude: usePoint ? created.locationLongitude : null,
          latitude: usePoint ? created.locationLatitude : null,
          capacity: session.capacity,
          checkInOpenAt: session.checkInOpenAt,
          checkInCloseAt: session.checkInCloseAt,
          checkOutOpenAt: session.checkOutOpenAt,
          checkOutCloseAt: session.checkOutCloseAt,
          preparationStartAt: session.preparationStartAt,
          locationRequired: false,
          radiusMeters: null,
          locationPolicySourceCode: 'template',
          lateGraceMinutes: session.lateGraceMinutes,
          earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
          statusCode: 'scheduled',
          sortOrder: session.sortOrder,
        },
        select: { id: true },
      });
      const positions: { id: string; code: string }[] = [];
      for (const position of session.positions) {
        const createdPosition = await args.tx.activitySessionPosition.create({
          data: {
            activityId: created.id,
            sessionId: createdSession.id,
            code: position.code,
            name: position.name,
            attendanceRoleCode: position.attendanceRoleCode,
            capacity: position.capacity,
            startAt: position.startAt,
            endAt: position.endAt,
            genderRequirementCode: position.genderRequirementCode,
            locationRequired: position.locationRequired,
            radiusMeters: position.radiusMeters,
            leaderMemberId: null,
            description: position.description,
            equipmentNotes: position.equipmentNotes,
            sortOrder: position.sortOrder,
          },
          select: { id: true },
        });
        positions.push({ id: createdPosition.id, code: position.code });
      }
      timePolicySessions.push({ id: createdSession.id, code: session.code, positions });
    }

    // External creation resolves request-local preset/inline overrides before validation.
    if (args.creationContextHash === undefined) await assertStoredMapLocations(args.tx, created.id);

    // V2 owns a new Activity-local draft Form v1. This invocation shares the exact root
    // transaction with Activity / Session / Position creation, so a governed Form failure cannot
    // leave a partial Activity behind. V1 intentionally has no registrationForm property.
    if (hasRegistrationForm(definition) && definition.registrationForm !== null) {
      await this.registrationForms.materializeTemplateDraft(
        args.tx,
        created.id,
        definition.registrationForm,
      );
    }

    const timePolicySelectionInitialization = isTemplateDefinitionV4(definition)
      ? {
          selection: materializeActivityTemplateTimePolicySelection(
            definition.timePolicySelection,
            timePolicySessions,
          ),
          templateId: template.id,
          templateDefinitionHash: definitionHash,
          revalidate: policyRevalidate ?? (() => Promise.resolve(actor)),
        }
      : undefined;

    const contributionPolicyMaterialization = isTemplateDefinitionV5(definition)
      ? materializeActivityTemplateContributionPolicySelection(
          definition.contributionPolicySelection,
          timePolicySessions,
        )
      : undefined;
    const contributionPolicySelectionInitialization = contributionPolicyMaterialization
      ? {
          selection: contributionPolicyMaterialization.document,
          templateSelection: contributionPolicyMaterialization.templateSelection,
          templateId: template.id,
          templateDefinitionHash: definitionHash,
          revalidate: policyRevalidate ?? (() => Promise.resolve(actor)),
        }
      : undefined;

    return {
      created,
      templateVersionId: template.id,
      definitionHash,
      ...(quick || hasMetricSelection(definition) ? { actor } : {}),
      ...(args.simple
        ? {
            revalidateSimpleCreation:
              policyRevalidate ??
              (async () =>
                (
                  await this.metricAccess.authorizeSimpleCreation(
                    args.tx,
                    args.user,
                    args.input.organizationId,
                  )
                ).actor),
          }
        : {}),
      ...(usesSimpleLayout ? { usesSimpleLayout: true } : {}),
      ...(usesSimpleLayout &&
      (created.defaultLocationRequired || args.instance?.defaultLocationRequired !== undefined)
        ? {
            simpleLocationPolicy: {
              locationRequired: !!created.defaultLocationRequired,
              radiusMeters: created.defaultLocationRequired
                ? (created.defaultCheckInRadiusMeters ?? this.config.attendance.checkInRadiusMeters)
                : null,
            },
          }
        : {}),
      ...(timePolicySelectionInitialization ? { timePolicySelectionInitialization } : {}),
      ...(contributionPolicySelectionInitialization
        ? { contributionPolicySelectionInitialization }
        : {}),
    };
  }

  private normalizeCommand(
    command: CreateActivityFromTemplateCommand,
  ): NormalizedCreateActivityFromTemplateCommand {
    if (command === null || typeof command !== 'object' || Array.isArray(command)) badRequest();
    const input = command as unknown as Record<string, unknown>;
    const allowedKeys = new Set([
      'templateVersionId',
      'title',
      'organizationId',
      'startAt',
      'endAt',
      'location',
      'isOnline',
      'locationLongitude',
      'locationLatitude',
      'locationSupplement',
      'registrationDeadline',
      'initiatorMemberId',
      'operationKey',
    ]);
    if (Object.keys(input).some((key) => !allowedKeys.has(key))) badRequest();
    const initiatorMemberId = input.initiatorMemberId;
    if (
      initiatorMemberId !== undefined &&
      (typeof initiatorMemberId !== 'string' ||
        initiatorMemberId.length < 8 ||
        initiatorMemberId.length > 64)
    ) {
      badRequest();
    }
    return {
      templateVersionId: requireString(input.templateVersionId, 8, 64),
      title: requireString(input.title, 1, 100),
      organizationId: requireString(input.organizationId, 8, 64),
      startAt: requireDate(input.startAt),
      endAt: requireDate(input.endAt),
      location: requireString(input.location, 1, 200),
      ...readTemplatePoint(input),
      registrationDeadline: optionalDate(input.registrationDeadline),
      initiatorMemberId,
      operationKey: requireString(input.operationKey, 8, 128),
    };
  }

  private async findReplay(
    tx: Prisma.TransactionClient,
    input: NormalizedCreateActivityFromTemplateCommand,
    actorUserId: string,
    creationContextHash: string | undefined,
    user: CurrentUserPayload,
    simple = false,
    login?: ActivityCreationLogin,
  ): Promise<ActivityFullRow | null> {
    const where = { createFromTemplateOperationKey: input.operationKey };
    const read = () =>
      tx.activity.findUnique({
        where,
        select: {
          ...activitySafeSelect,
          deletedAt: true,
          createFromTemplateRequestHash: true,
          selectedTemplateVersion: { select: { definitionHash: true, schemaVersion: true } },
        },
      });
    const initial = login ? null : await read();
    const candidate = login
      ? await tx.activity.findUnique({ where, select: { id: true } })
      : initial;
    if (!candidate) return null;
    // App and simple creation must also serialize V1/V2 receipts. The standalone A6
    // service retains its original workflow-off, no-member path for those versions.
    const locked =
      login !== undefined ||
      [3, 4, 5].includes(initial?.selectedTemplateVersion?.schemaVersion ?? 0);
    if (locked) {
      await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${candidate.id} FOR UPDATE`;
    }
    const actor = login ? await login.lock(tx) : user;
    const existing = locked ? await read() : initial;
    if (!existing || existing.id !== candidate.id)
      throw new BizException(BizCode.ACTIVITY_CREATE_FROM_TEMPLATE_OPERATION_KEY_CONFLICT);
    if (simple) {
      await this.metricAccess.authorizeSimpleCreation(tx, actor, input.organizationId);
    } else if (locked) {
      const surface = creationContextHash === undefined ? 'admin' : 'app';
      await this.metricAccess.authorizeCreation(
        tx,
        actor,
        surface,
        input.organizationId,
        input.initiatorMemberId,
        this.config.activityResponsibilityWorkflow.enabled,
      );
      if (
        existing.selectedTemplateVersion?.schemaVersion === 4 ||
        existing.selectedTemplateVersion?.schemaVersion === 5
      ) {
        await this.timePolicyAccess.authorizeCreation(
          tx,
          actor,
          surface,
          input.organizationId,
          input.initiatorMemberId,
          this.config.activityResponsibilityWorkflow.enabled,
        );
      }
      if (existing.selectedTemplateVersion?.schemaVersion === 5) {
        await this.contributionPolicyAccess.authorizeCreation(
          tx,
          actor,
          surface,
          input.organizationId,
          input.initiatorMemberId,
          this.config.activityResponsibilityWorkflow.enabled,
        );
      }
      // Replay keeps the original materialization; retired references are not newly selected here.
    }
    const definitionHash = existing.selectedTemplateVersion?.definitionHash;
    if (typeof definitionHash !== 'string') {
      throw new BizException(BizCode.ACTIVITY_CREATE_FROM_TEMPLATE_OPERATION_KEY_CONFLICT);
    }
    const expectedRequestHash = buildRequestHash(
      input,
      actorUserId,
      definitionHash,
      creationContextHash,
    );
    if (existing.createFromTemplateRequestHash !== expectedRequestHash) {
      throw new BizException(BizCode.ACTIVITY_CREATE_FROM_TEMPLATE_OPERATION_KEY_CONFLICT);
    }
    if (existing.initiatorMemberId || (login && !existing.deletedAt))
      assertDraftVisible(existing, actor.memberId);
    if (login) {
      await this.metricAccess.assertOrdinaryCreation(
        tx,
        actor,
        existing.organizationId,
        input.initiatorMemberId,
      );
    }
    return existing;
  }

  private async lockTemplateVersion(
    tx: Prisma.TransactionClient,
    templateVersionId: string,
  ): Promise<LockedTemplateVersion> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "ActivityTemplate"
      WHERE "id" = ${templateVersionId}
      FOR UPDATE
    `;
    if (locked.length !== 1) {
      throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
    }
    const template = await tx.activityTemplate.findUnique({
      where: { id: templateVersionId },
      select: {
        id: true,
        familyId: true,
        activityTypeCode: true,
        statusCode: true,
        schemaVersion: true,
        definitionJson: true,
        definitionHash: true,
        effectiveFrom: true,
        effectiveTo: true,
      },
    });
    if (!template) throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
    return template;
  }

  private selectDefinitionOrThrow(template: LockedTemplateVersion): {
    definition: ParsedActivityTemplateDefinition;
    definitionHash: string;
  } {
    if (
      template.familyId === null ||
      template.statusCode !== 'active' ||
      (template.schemaVersion !== 1 &&
        template.schemaVersion !== 2 &&
        template.schemaVersion !== 3 &&
        template.schemaVersion !== 4 &&
        template.schemaVersion !== 5) ||
      template.definitionJson === null ||
      template.definitionHash === null ||
      template.effectiveFrom === null ||
      Number.isNaN(template.effectiveFrom.getTime()) ||
      (template.effectiveTo !== null &&
        (Number.isNaN(template.effectiveTo.getTime()) ||
          template.effectiveTo.getTime() <= template.effectiveFrom.getTime()))
    ) {
      throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
    }
    try {
      if (
        !matchesActivityTemplateDefinitionHash(
          { schemaVersion: template.schemaVersion, definition: template.definitionJson },
          template.definitionHash,
        )
      ) {
        throw new ActivityTemplateDefinitionV1Error('definitionHash', 'does not match definition');
      }
      return {
        definition:
          template.schemaVersion === 1
            ? parseActivityTemplateDefinitionV1(template.definitionJson)
            : template.schemaVersion === 2
              ? parseActivityTemplateDefinitionV2(template.definitionJson)
              : template.schemaVersion === 3
                ? parseActivityTemplateDefinitionV3(template.definitionJson)
                : template.schemaVersion === 4
                  ? parseActivityTemplateDefinitionV4(template.definitionJson)
                  : parseActivityTemplateDefinitionV5(template.definitionJson),
        definitionHash: template.definitionHash,
      };
    } catch (error) {
      if (error instanceof ActivityTemplateDefinitionV1Error || error instanceof TypeError) {
        throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
      }
      throw error;
    }
  }

  private async assertGovernedTemplateFamily(
    tx: Prisma.TransactionClient,
    familyId: string | null,
  ) {
    const family = familyId
      ? await tx.activityTemplateFamily.findFirst({
          where: {
            id: familyId,
            scopeTypeCode: 'global',
            ownerOrganizationId: null,
            statusCode: 'active',
          },
          select: { id: true },
        })
      : null;
    if (!family) throw new BizException(BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
  }

  private materializeSimpleSessions(
    definition: ActivityTemplateDefinitionV1,
    startAt: Date,
    endAt: Date,
    capacity: number | null,
    location: string,
  ): readonly MaterializedSession[] {
    const layout = simpleDraftLayout(definition, startAt, endAt, capacity, location);
    const originalEnd = addMinutes(startAt, definition.sessions[0].endOffsetMinutes);
    const [source] = this.materializeSessions(definition, startAt, originalEnd);
    const session = {
      ...source,
      ...layout.session,
      checkInCloseAt: endAt,
      checkOutCloseAt: endAt,
      positions: [{ ...source.positions[0], ...layout.position }],
    };
    this.assertSessionValid(session, startAt, endAt);
    this.assertPositionValid(session.positions[0], session);
    return [session];
  }

  private materializeSessions(
    definition: ActivityTemplateDefinitionV1,
    activityStartAt: Date,
    activityEndAt: Date,
  ): readonly MaterializedSession[] {
    return definition.sessions.map((session) => {
      const startAt = addMinutes(activityStartAt, session.startOffsetMinutes);
      const endAt = addMinutes(activityStartAt, session.endOffsetMinutes);
      const checkInOpenAt = activityStartAt;
      const checkInCloseAt = activityEndAt;
      const checkOutOpenAt = activityStartAt;
      const checkOutCloseAt = activityEndAt;
      const preparationStartAt =
        session.preparationStartOffsetMinutes === undefined ||
        session.preparationStartOffsetMinutes === null
          ? null
          : addMinutes(startAt, session.preparationStartOffsetMinutes);
      const positions = session.positions.map((position) => {
        const startOffset = position.startOffsetMinutes;
        const endOffset = position.endOffsetMinutes;
        const startAt =
          startOffset === undefined || startOffset === null
            ? null
            : addMinutes(activityStartAt, startOffset);
        const endAt =
          endOffset === undefined || endOffset === null
            ? null
            : addMinutes(activityStartAt, endOffset);
        const materialized: MaterializedSessionPosition = {
          code: position.code,
          name: position.name,
          attendanceRoleCode: position.attendanceRoleCode,
          capacity: position.capacity ?? null,
          startAt,
          endAt,
          genderRequirementCode: position.genderRequirementCode ?? null,
          locationRequired: position.locationRequired ?? null,
          radiusMeters: position.radiusMeters ?? null,
          description: position.description ?? null,
          equipmentNotes: position.equipmentNotes ?? null,
          sortOrder: position.sortOrder,
        };
        return materialized;
      });
      const materialized: MaterializedSession = {
        code: session.code,
        name: session.name,
        startAt,
        endAt,
        locationText: session.locationText,
        capacity: session.capacity ?? null,
        checkInOpenAt,
        checkInCloseAt,
        checkOutOpenAt,
        checkOutCloseAt,
        preparationStartAt,
        lateGraceMinutes: session.lateGraceMinutes,
        earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
        sortOrder: session.sortOrder,
        positions,
      };
      this.assertSessionValid(materialized, activityStartAt, activityEndAt);
      for (const position of positions) {
        this.assertPositionValid(position, materialized);
      }
      return materialized;
    });
  }

  private assertSessionValid(
    session: MaterializedSession,
    activityStartAt: Date,
    activityEndAt: Date,
  ): void {
    if (
      session.startAt.getTime() >= session.endAt.getTime() ||
      session.startAt.getTime() < activityStartAt.getTime() ||
      session.endAt.getTime() > activityEndAt.getTime()
    ) {
      throw new BizException(BizCode.ACTIVITY_SESSION_TIME_RANGE_INVALID);
    }
    if (
      session.capacity !== null &&
      (!Number.isInteger(session.capacity) || session.capacity < 1)
    ) {
      throw new BizException(BizCode.ACTIVITY_SESSION_CAPACITY_INVALID);
    }
    if (
      session.checkInOpenAt.getTime() > session.checkInCloseAt.getTime() ||
      session.checkInCloseAt.getTime() > session.checkOutCloseAt.getTime() ||
      session.checkOutOpenAt.getTime() > session.checkOutCloseAt.getTime() ||
      session.checkInOpenAt.getTime() < activityStartAt.getTime() ||
      session.checkOutOpenAt.getTime() < activityStartAt.getTime() ||
      session.checkOutCloseAt.getTime() > activityEndAt.getTime() ||
      (session.preparationStartAt !== null &&
        (session.preparationStartAt.getTime() > session.startAt.getTime() ||
          session.preparationStartAt.getTime() < activityStartAt.getTime())) ||
      !Number.isInteger(session.lateGraceMinutes) ||
      !Number.isInteger(session.earlyLeaveThresholdMinutes) ||
      session.lateGraceMinutes < 0 ||
      session.lateGraceMinutes > 60 ||
      session.earlyLeaveThresholdMinutes < 0 ||
      session.earlyLeaveThresholdMinutes > 60
    ) {
      throw new BizException(BizCode.ACTIVITY_SESSION_WINDOW_INVALID);
    }
  }

  private assertPositionValid(
    position: MaterializedSessionPosition,
    session: Pick<MaterializedSession, 'startAt' | 'endAt'>,
  ): void {
    if (
      position.capacity !== null &&
      (!Number.isInteger(position.capacity) || position.capacity < 1)
    ) {
      throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_CAPACITY_INVALID);
    }
    if (
      (position.startAt === null) !== (position.endAt === null) ||
      (position.startAt !== null &&
        position.endAt !== null &&
        (position.startAt.getTime() >= position.endAt.getTime() ||
          position.startAt.getTime() < session.startAt.getTime() ||
          position.endAt.getTime() > session.endAt.getTime()))
    ) {
      throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_TIME_RANGE_INVALID);
    }
    if (
      (position.locationRequired === false && position.radiusMeters !== null) ||
      (position.radiusMeters !== null &&
        (!Number.isInteger(position.radiusMeters) ||
          position.radiusMeters < 50 ||
          position.radiusMeters > 10_000))
    ) {
      throw new BizException(BizCode.ACTIVITY_SESSION_POSITION_LOCATION_POLICY_INVALID);
    }
  }

  private async assertMaterializedReferences(
    tx: Prisma.TransactionClient,
    sessions: readonly MaterializedSession[],
  ): Promise<void> {
    for (const session of sessions) {
      for (const position of session.positions) {
        await this.access.assertDictItemValid(
          DICT_TYPE_ATTENDANCE_ROLE,
          position.attendanceRoleCode,
          BizCode.ATTENDANCE_ROLE_CODE_INVALID,
          tx,
        );
        if (position.genderRequirementCode !== null) {
          await this.access.assertDictItemValid(
            DICT_TYPE_GENDER_REQUIREMENT,
            position.genderRequirementCode,
            BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
            tx,
          );
        }
      }
    }
  }

  private activityCreateData(args: {
    input: NormalizedCreateActivityFromTemplateCommand;
    templateVersionId: string;
    activityTypeCode: string;
    definition: ActivityTemplateDefinitionV1;
    requestHash: string;
    initiatorMemberId: string | undefined;
  }): Prisma.ActivityUncheckedCreateInput {
    const activity = args.definition.activity;
    const data: Prisma.ActivityUncheckedCreateInput = {
      title: args.input.title,
      activityTypeCode: args.activityTypeCode,
      allocationModeCode: activity.allocationModeCode,
      organizationId: args.input.organizationId,
      startAt: args.input.startAt,
      endAt: args.input.endAt,
      location: args.input.location.trim(),
      isOnline: args.input.isOnline ?? false,
      locationLongitude: args.input.locationLongitude,
      locationLatitude: args.input.locationLatitude,
      locationSupplement: cleanSupplement(args.input.locationSupplement),
      statusCode: ACTIVITY_STATUS_DRAFT,
      selectedTemplateVersionId: args.templateVersionId,
      createFromTemplateOperationKey: args.input.operationKey,
      createFromTemplateRequestHash: args.requestHash,
      ...(args.initiatorMemberId === undefined
        ? {}
        : { initiatorMemberId: args.initiatorMemberId }),
    };
    if (activity.description !== undefined) data.description = activity.description;
    if (activity.capacity !== undefined) data.capacity = activity.capacity;
    if (activity.genderRequirementCode !== undefined) {
      data.genderRequirementCode = activity.genderRequirementCode;
    }
    if (activity.registrationNotes !== undefined)
      data.registrationNotes = activity.registrationNotes;
    if (activity.requiresInsurance !== undefined)
      data.requiresInsurance = activity.requiresInsurance;
    Object.assign(
      data,
      registrationWriteColumns(
        {},
        { ...activity, visibilityCode: activity.visibilityCode ?? DEFAULT_ACTIVITY_VISIBILITY },
      ),
    );
    if (activity.defaultLocationRequired !== undefined) {
      data.defaultLocationRequired = activity.defaultLocationRequired;
    }
    if (activity.defaultCheckInRadiusMeters !== undefined) {
      data.defaultCheckInRadiusMeters = activity.defaultCheckInRadiusMeters;
    }
    if (activity.archiveWaitingDays !== undefined) {
      data.archiveWaitingDays = activity.archiveWaitingDays;
    }
    if (args.input.registrationDeadline !== null) {
      data.registrationDeadline = args.input.registrationDeadline;
    }
    return data;
  }

  private isOperationKeyConflict(error: unknown): boolean {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      return false;
    }
    const target = error.meta?.target;
    const text = Array.isArray(target)
      ? target.filter((item): item is string => typeof item === 'string').join(',')
      : typeof target === 'string'
        ? target
        : '';
    // Activity 新建时没有其它可由外部输入撞到的 unique；driver 未给 target 时也必须
    // 回读幂等锚，不能把竞争重试泄露成 500。
    return (
      text === '' ||
      text.includes(CREATE_FROM_TEMPLATE_UNIQUE_INDEX) ||
      text.includes('createFromTemplateOperationKey')
    );
  }
}
