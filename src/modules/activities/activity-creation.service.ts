import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import appConfig from '../../config/app.config';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { ActivityCreationLogin } from './activity-creation-login';
import { assertDraftVisible } from './activity-draft-privacy';
import { ActivityAccessService } from './activity-access.service';
import { ActivityControlPlaneGate } from './activity-control-plane.gate';
import { AppManagedActivitiesService } from './app-managed-activities.service';
import { ActivityFromTemplateService } from './activity-from-template.service';
import { ActivityCreationQuick } from './activity-creation-quick';
import { ActivityCreationProfessional } from './activity-creation-professional';
import { ActivityCreationEmergency } from './activity-creation-emergency';
import { ActivityAuditRecorder } from './activity-audit-recorder';
import {
  creationContributionPolicyPointers,
  creationRequestHash,
  quickCreationRequestHash,
  creationTimePolicyPointers,
  isCreationReceiptConflict,
  materializeCreationContributionPolicySelection,
  materializeCreationTimePolicySelection,
  type QuickCreationCommand,
  type ProfessionalCreationCommand,
  type EmergencyCreationCommand,
} from './activity-creation-command';
import { presentActivityCreation } from './activity-creation-presenter';
import { reconcileEmergencyFollowUps } from './activity-emergency-follow-up';
import type { AppActivityCreationResultDto } from './dto/app/app-managed-activity-creation.dto';
import {
  ActivityMetricSelectionAccess,
  lockMetricSelectionReference,
} from './activity-metric-selection-access';
import { ActivityMetricSelectionService } from './activity-metric-selection.service';
import { ActivityTimePolicySelectionAccess } from './activity-time-policy-selection-access';
import { ActivityTimePolicySelectionService } from './activity-time-policy-selection.service';
import { ActivityContributionPolicySelectionAccess } from './activity-contribution-policy-selection-access';
import { ActivityContributionPolicySelectionService } from './activity-contribution-policy-selection.service';

import { DIRECT_CREATION } from './activity-simple-origin';
import { directCommand } from './activity-simple-direct';
import type { AdminCreateDirectActivityDto } from './dto/admin/admin-simple-activity.dto';

type ReceiptCommand =
  | { mode: 'professional'; command: ProfessionalCreationCommand; direct?: true }
  | { mode: 'emergency'; command: EmergencyCreationCommand };

/** The sole B6 transaction owner: no nested service transactions and no post-commit "repairs". */
@Injectable()
export class ActivityCreationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ActivityAccessService,
    private readonly managed: AppManagedActivitiesService,
    private readonly templates: ActivityFromTemplateService,
    private readonly quick: ActivityCreationQuick,
    private readonly professional: ActivityCreationProfessional,
    private readonly emergency: ActivityCreationEmergency,
    private readonly audit: ActivityAuditRecorder,
    @Inject(appConfig.KEY) private readonly config: ConfigType<typeof appConfig>,
    private readonly controlPlane: ActivityControlPlaneGate,
    private readonly metricAccess: ActivityMetricSelectionAccess,
    private readonly metricSelection: ActivityMetricSelectionService,
    private readonly timePolicyAccess: ActivityTimePolicySelectionAccess,
    private readonly timePolicySelection: ActivityTimePolicySelectionService,
    private readonly contributionPolicyAccess: ActivityContributionPolicySelectionAccess,
    private readonly contributionPolicySelection: ActivityContributionPolicySelectionService,
  ) {}

  async createQuick(
    command: QuickCreationCommand,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    simple = false,
  ): Promise<AppActivityCreationResultDto> {
    if (command.instance !== undefined && !simple) throw new BizException(BizCode.BAD_REQUEST);
    await this.assertAccess(user, simple ? command.template.organizationId : undefined);
    this.controlPlane.assertCreationAvailable();
    const requestHash = quickCreationRequestHash(user.id, command, simple);
    const login = new ActivityCreationLogin(user);
    const replay = async (tx: Prisma.TransactionClient) => {
      const current = await login.current(tx);
      if (simple) {
        await this.metricAccess.authorizeSimpleCreation(
          tx,
          current,
          command.template.organizationId,
        );
      }
      const activity = await this.templates.findCreationReplayWithinTransaction(
        tx,
        command.template,
        user.id,
        requestHash,
        current,
        simple,
        login,
      );
      return activity ? presentActivityCreation({ activity, mode: 'quick', replayed: true }) : null;
    };
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await replay(tx);
        if (existing) return existing;
        const result = simple
          ? await this.quick.create(tx, command, user, requestHash, true)
          : await this.quick.create(tx, command, user, requestHash);
        let actor = result.actor ?? user;
        if (result.timePolicySelectionInitialization) {
          await this.timePolicySelection.initializeWithinTransaction({
            tx,
            activityId: result.activity.id,
            selection: result.timePolicySelectionInitialization.selection,
            actor,
            meta: auditMeta,
            source: {
              originCode: 'template_creation',
              templateId: result.timePolicySelectionInitialization.templateId,
              templateDefinitionHash:
                result.timePolicySelectionInitialization.templateDefinitionHash,
            },
            revalidate: async () => {
              actor = await result.timePolicySelectionInitialization!.revalidate();
              return actor;
            },
          });
        }
        if (result.contributionPolicySelectionInitialization) {
          await this.contributionPolicySelection.initializeWithinTransaction({
            tx,
            activityId: result.activity.id,
            selection: result.contributionPolicySelectionInitialization.selection,
            templateSelection: result.contributionPolicySelectionInitialization.templateSelection,
            actor,
            meta: auditMeta,
            source: {
              originCode: 'template_creation',
              templateId: result.contributionPolicySelectionInitialization.templateId,
              templateDefinitionHash:
                result.contributionPolicySelectionInitialization.templateDefinitionHash,
            },
            revalidate: async () => {
              actor = await result.contributionPolicySelectionInitialization!.revalidate();
              return actor;
            },
          });
        }
        // An exact template, place or selected policy may have blocked the first write.
        // Recheck before committing, without consulting a retired template on a retry.
        const current = await login.lock(tx);
        if (simple) {
          actor = (
            await this.metricAccess.authorizeSimpleCreation(
              tx,
              current,
              command.template.organizationId,
            )
          ).actor;
        } else if (result.timePolicySelectionInitialization) {
          actor = await result.timePolicySelectionInitialization.revalidate();
        } else {
          actor = (
            await this.metricAccess.authorizeCreation(
              tx,
              current,
              'app',
              command.template.organizationId,
              command.template.initiatorMemberId,
            )
          ).actor;
        }
        await this.metricAccess.assertOrdinaryCreation(
          tx,
          actor,
          command.template.organizationId,
          command.template.initiatorMemberId,
        );
        await this.audit.logCreationCommand({
          tx,
          activityId: result.activity.id,
          organizationId: command.template.organizationId,
          actorUserId: actor.id,
          actorRoleSnap: actor.role,
          auditMeta,
          operation: 'create_quick',
          requestHash,
          placeCount: result.placeCount,
        });
        return presentActivityCreation({
          activity: result.activity,
          mode: 'quick',
          replayed: false,
        });
      });
    } catch (error) {
      if (!this.templates.isCreationOperationKeyConflict(error)) throw error;
      const result = await this.prisma.$transaction(replay);
      if (!result)
        throw new BizException(BizCode.ACTIVITY_CREATE_FROM_TEMPLATE_OPERATION_KEY_CONFLICT);
      return result;
    }
  }

  /** Closed server-owned plan. This form uses the same organization-scoped grant as from-template. */
  async createDirect(
    input: AdminCreateDirectActivityDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ) {
    await this.assertAccess(user, input.organizationId);
    this.controlPlane.assertCreationAvailable();
    return this.runReceiptCommand(
      { mode: 'professional', direct: true, command: directCommand(input) },
      user,
      meta,
    );
  }

  async createProfessional(
    command: ProfessionalCreationCommand,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    await this.assertAccess(user);
    this.controlPlane.assertCreationAvailable();
    return this.runReceiptCommand({ mode: 'professional', command }, user, auditMeta);
  }

  async createEmergency(
    command: EmergencyCreationCommand,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    await this.assertAccess(user);
    await this.access.assertCanOrThrow(user, 'activity.create.emergency.record');
    this.controlPlane.assertCreationAvailable();
    const { organizationIds, memberIds } = command;
    if (
      (organizationIds === undefined) === (memberIds === undefined) ||
      organizationIds?.length === 0 ||
      memberIds?.length === 0
    )
      throw new BizException(BizCode.BAD_REQUEST);
    return this.runReceiptCommand({ mode: 'emergency', command }, user, auditMeta);
  }

  private async assertAccess(user: CurrentUserPayload, organizationId?: string): Promise<void> {
    if (!user.memberId) throw new BizException(BizCode.FORBIDDEN);
    if (!this.config.activityResponsibilityWorkflow.enabled)
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    if (organizationId === undefined)
      await this.access.assertCanOrThrow(user, 'activity.create.record');
    else
      await this.access.assertCanOrThrow(user, 'activity.create.record', {
        type: 'organization',
        id: organizationId,
      });
  }

  private async runReceiptCommand(
    input: ReceiptCommand,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<AppActivityCreationResultDto> {
    const direct = input.mode === 'professional' && input.direct;
    const requestHash = creationRequestHash(
      direct ? 'admin_simple_direct' : input.mode,
      user.id,
      input.command,
    );
    const commandCode = direct
      ? DIRECT_CREATION
      : input.mode === 'professional'
        ? 'create_professional'
        : 'create_emergency';
    const identity = {
      actorUserId: user.id,
      commandCode,
      operationKey: input.command.operationKey,
    };
    const login = input.mode === 'professional' ? new ActivityCreationLogin(user) : undefined;
    const authorize = async (tx: Prisma.TransactionClient, current: CurrentUserPayload) => {
      // Creating a professional activity requires the base grant even when the command
      // has no metric selection. A policy-specific grant cannot substitute for it.
      let actor = current;
      if (input.mode === 'professional' || input.command.metricSelection !== undefined)
        actor = await this.revalidateBaseCreation(tx, input, current);
      if (input.command.timePolicySelection !== undefined)
        actor = await this.revalidateTimePolicyCreation(tx, input, current);
      if (input.command.contributionPolicySelection !== undefined)
        actor = await this.revalidateContributionPolicyCreation(tx, input, current);
      if (login && actor.memberId !== user.memberId) throw new BizException(BizCode.FORBIDDEN);
      return actor;
    };
    const replay = async (tx: Prisma.TransactionClient) => {
      await login?.current(tx);
      const receipt = await tx.activityCreationCommandReceipt.findUnique({
        where: { actorUserId_commandCode_operationKey: identity },
      });
      if (!receipt) return null;
      if (receipt.requestHash !== requestHash) throw new BizException(BizCode.BAD_REQUEST);
      await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${receipt.activityId} FOR UPDATE`;
      const current = login ? await login.lock(tx) : user;
      const actor = await authorize(tx, current);
      if (input.mode === 'emergency') {
        await reconcileEmergencyFollowUps(tx, receipt.activityId, user.id);
      } else {
        const row = await tx.activity.findUniqueOrThrow({
          where: { id: receipt.activityId },
          select: {
            id: true,
            createdAt: true,
            organizationId: true,
            statusCode: true,
            archivedFromStatusCode: true,
            publishedAt: true,
            deletedAt: true,
            initiatorMemberId: true,
          },
        });
        // A verified delegation may recover its immutable professional receipt only.
        // Neither a receipt nor the requested initiator authorizes reading the draft.
        if (!row.deletedAt) {
          const delegate = input.direct ? undefined : input.command.activity.initiatorMemberId;
          assertDraftVisible(row, delegate ?? actor.memberId);
        }
        if (input.direct) {
          await this.metricAccess.assertOrdinaryCreation(tx, actor, row.organizationId);
        }
        return presentActivityCreation({ activity: row, mode: input.mode, replayed: true });
      }
      return this.result(tx, receipt.activityId, input.mode, true);
    };
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const existing = await replay(tx);
          if (existing) return existing;
          let actor = await authorize(tx, user);
          const revalidateCreation = async () => {
            actor = await authorize(tx, user);
            return actor;
          };
          if (input.command.metricSelection !== undefined) {
            await lockMetricSelectionReference(tx, input.command.metricSelection, async () => {
              await revalidateCreation();
            });
          }
          if (input.command.timePolicySelection !== undefined) {
            await this.timePolicySelection.assertPointersAvailableWithinTransaction(
              tx,
              creationTimePolicyPointers(input.command.timePolicySelection),
              async () => {
                await revalidateCreation();
              },
            );
          }
          if (input.command.contributionPolicySelection !== undefined) {
            await this.contributionPolicySelection.assertPointersAvailableWithinTransaction(
              tx,
              creationContributionPolicyPointers(input.command.contributionPolicySelection),
              async () => {
                await revalidateCreation();
              },
            );
          }
          let result: {
            activity: Awaited<ReturnType<ActivityCreationEmergency['createDraft']>>;
            placeCount: number;
          };
          let timePolicySelection;
          let contributionPolicySelection;
          if (input.mode === 'professional') {
            const plan = input.command;
            const professional = input.direct
              ? await this.professional.create(tx, plan, actor, {
                  locationRequired: plan.activity.defaultLocationRequired ?? false,
                  radiusMeters: plan.activity.defaultLocationRequired
                    ? (plan.activity.defaultCheckInRadiusMeters ??
                      this.config.attendance.checkInRadiusMeters)
                    : null,
                  locationPolicySourceCode: 'activity',
                })
              : await this.professional.create(tx, plan, actor);
            result = professional;
            timePolicySelection = professional.timePolicySelection;
            contributionPolicySelection = professional.contributionPolicySelection;
          } else {
            result = {
              activity: await this.emergency.createDraft(tx, input.command, actor),
              placeCount: 0,
            };
            timePolicySelection =
              input.command.timePolicySelection === undefined
                ? undefined
                : materializeCreationTimePolicySelection(input.command.timePolicySelection, []);
            contributionPolicySelection =
              input.command.contributionPolicySelection === undefined
                ? undefined
                : materializeCreationContributionPolicySelection(
                    input.command.contributionPolicySelection,
                    [],
                  );
          }
          if (input.command.metricSelection !== undefined) {
            await this.metricSelection.initializeWithinTransaction({
              tx,
              activityId: result.activity.id,
              selection: input.command.metricSelection,
              actor,
              meta: auditMeta,
              source: input.mode,
              revalidate: async () => {
                return revalidateCreation();
              },
            });
          }
          if (direct) actor = await revalidateCreation();
          const receipt = await tx.activityCreationCommandReceipt.create({
            data: { ...identity, requestHash, activityId: result.activity.id },
          });
          if (timePolicySelection !== undefined) {
            await this.timePolicySelection.initializeWithinTransaction({
              tx,
              activityId: result.activity.id,
              selection: timePolicySelection,
              actor,
              meta: auditMeta,
              source: { originCode: 'creation_receipt', creationReceiptId: receipt.id },
              revalidate: revalidateCreation,
            });
          }
          if (contributionPolicySelection !== undefined) {
            await this.contributionPolicySelection.initializeWithinTransaction({
              tx,
              activityId: result.activity.id,
              selection: contributionPolicySelection,
              templateSelection: null,
              actor,
              meta: auditMeta,
              source: { originCode: 'creation_receipt', creationReceiptId: receipt.id },
              revalidate: revalidateCreation,
            });
          }
          // Keep the first login marker through P2002. Acquire identity locks only after
          // the activity and unique receipt, so two concurrent attempts can converge.
          if (login) actor = await authorize(tx, await login.lock(tx));
          if (direct) {
            await this.metricAccess.assertOrdinaryCreation(
              tx,
              actor,
              input.command.activity.organizationId,
            );
          }
          const auditBase = {
            tx,
            activityId: result.activity.id,
            organizationId: input.command.activity.organizationId,
            actorUserId: actor.id,
            actorRoleSnap: actor.role,
            auditMeta,
            requestHash,
            commandId: receipt.id,
          };
          if (input.mode === 'emergency') {
            // Existing options implement membership + scoped cross-org authorization; never derive scope from Role.
            const options = await this.managed.organizationOptions(actor, actor.memberId!, tx);
            const recipientCount = await this.emergency.queueCall(tx, {
              command: input.command,
              activityId: result.activity.id,
              receiptId: receipt.id,
              requestHash,
              user: actor,
              authorizedOrganizationIds: options.map((option) => option.organizationId),
            });
            await this.audit.logCreationCommand({
              ...auditBase,
              operation: 'emergency_call',
              recipientCount,
            });
          }
          await this.audit.logCreationCommand({
            ...auditBase,
            operation: commandCode,
            placeCount: result.placeCount,
          });
          return this.result(tx, result.activity.id, input.mode, false);
        },
        { timeout: 30_000 },
      );
    } catch (error) {
      if (!isCreationReceiptConflict(error)) throw error;
      const result = await this.prisma.$transaction(replay);
      if (!result) throw new BizException(BizCode.BAD_REQUEST);
      return result;
    }
  }

  private async result(
    tx: Prisma.TransactionClient,
    activityId: string,
    mode: 'professional' | 'emergency',
    replayed: boolean,
  ) {
    const activity = await tx.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: { id: true, createdAt: true },
    });
    const followUpItems =
      mode === 'emergency'
        ? await tx.activityEmergencyFollowUpItem.findMany({
            where: { emergencyInitiation: { activityId } },
            select: { itemCode: true, statusCode: true },
            orderBy: { itemCode: 'asc' },
          })
        : [];
    return presentActivityCreation({ activity, mode, replayed, followUpItems });
  }

  private async revalidateBaseCreation(
    tx: Prisma.TransactionClient,
    input: ReceiptCommand,
    user: CurrentUserPayload,
  ) {
    if (input.mode === 'professional' && input.direct) {
      return (
        await this.metricAccess.authorizeSimpleCreation(
          tx,
          user,
          input.command.activity.organizationId,
        )
      ).actor;
    }
    const { actor } = await this.metricAccess.authorizeCreation(
      tx,
      user,
      'app',
      input.command.activity.organizationId,
      input.command.activity.initiatorMemberId,
    );
    if (input.mode === 'emergency')
      await this.access.assertCanOrThrow(actor, 'activity.create.emergency.record', undefined, tx);
    return actor;
  }

  private async revalidateTimePolicyCreation(
    tx: Prisma.TransactionClient,
    input: ReceiptCommand,
    user: CurrentUserPayload,
  ) {
    const actor = await this.timePolicyAccess.authorizeCreation(
      tx,
      user,
      'app',
      input.command.activity.organizationId,
      input.command.activity.initiatorMemberId,
    );
    if (input.mode === 'emergency')
      await this.access.assertCanOrThrow(actor, 'activity.create.emergency.record', undefined, tx);
    return actor;
  }

  private async revalidateContributionPolicyCreation(
    tx: Prisma.TransactionClient,
    input: ReceiptCommand,
    user: CurrentUserPayload,
  ) {
    const actor = await this.contributionPolicyAccess.authorizeCreation(
      tx,
      user,
      'app',
      input.command.activity.organizationId,
      input.command.activity.initiatorMemberId,
    );
    if (input.mode === 'emergency') {
      await this.access.assertCanOrThrow(actor, 'activity.create.emergency.record', undefined, tx);
    }
    return actor;
  }
}
