import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import { Injectable, Optional } from '@nestjs/common';
import { instanceToPlain } from 'class-transformer';
import { Prisma, type ActivitySettlementTimeRevision } from '@prisma/client';
import { ActivityWorkflowGate } from '../../common/activity-workflow/activity-workflow.gate';
import { assertNativeContributionLaunchCount } from './activity-contribution-launch-policy';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { ParticipationSegmentFacade } from '../attendances/participation-segment.facade';
import { fingerprintMetricEnvelope } from './activity-metric-definition';
import { ActivityTimeAllocationService } from './activity-time-allocation.service';
import {
  ActivityTimeSettlementAccessService,
  type TimeSettlementAccess,
} from './activity-time-settlement-access.service';
import { ActivityTimeSettlementAuditRecorder } from './activity-time-settlement-audit-recorder';
import {
  parseTimeSettlementAllocationCommand,
  parseTimeSettlementPrepareCommand,
  parseTimeSettlementSubmitCommand,
  parseTimeSettlementReceipt,
  timeSettlementAllocationRequestHash,
  timeSettlementPrepareRequestHash,
  timeSettlementSubmitRequestHash,
  TIME_SETTLEMENT_ALLOCATION_OPERATION,
  TIME_SETTLEMENT_PREPARE_OPERATION,
  TIME_SETTLEMENT_SUBMIT_OPERATION,
  type TimeSettlementDraftExpectation,
  type TimeSettlementReceiptResult,
} from './activity-time-settlement-command';
import type {
  TimeSettlementBucket,
  TimeSettlementDraftProof,
} from './activity-time-settlement-policy';
import {
  ActivityTimeSettlementQueryService,
  requireTimeSettlementDraft,
  timeSettlementError,
  type TimeSettlementSourceSet,
} from './activity-time-settlement-query.service';
import {
  SettlementSubmitService,
  SETTLEMENT_SUBMIT_TX_TIMEOUT_MS,
} from './settlement-submit.service';
import {
  ActivityContributionSettlementService,
  frozenContributionRegime,
} from './activity-contribution-settlement.service';
import type { ContributionRegimeCode } from './activity-contribution-settlement-policy';

// Release 5 feasibility candidate, scoped to classified prepare only. The original
// D4 plan initially chose 30s; the full source-proof workload requires calibration
// on representative hardware. This is not an end-to-end HTTP deadline or an SLO.
// Allocation, submit, member lock waits and Human commit retain their own budgets.
export const TIME_SETTLEMENT_PREPARE_TX_TIMEOUT_MS = 60_000;

// These wire layouts are internal to the two bulk statements; persisted values are unchanged.
const bucketWireKeys = [
  'id',
  'participationIdentityId',
  'categoryCode',
  'calculatedSeconds',
  'recognizedSeconds',
  'adjustmentReason',
  'timePolicyVersionId',
  'definitionHash',
  'evaluatorVersion',
  'quantumSeconds',
  'rawCalculatedMilliseconds',
  'rawRecognizedMilliseconds',
  'emptyReasonCode',
] as const;
const sourceWireKeys = [
  'allocationRevisionId',
  'sourceSegmentId',
  'sourceSegmentRevision',
  'rawCalculatedMilliseconds',
  'rawRecognizedMilliseconds',
] as const;
function wireScalar(value: unknown): boolean {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}
function ordinaryWireArray(value: unknown): value is unknown[] {
  if (
    types.isProxy(value) ||
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    'toJSON' in value
  )
    return false;
  if (Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++)
    if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, index) ?? {}, 'value')) return false;
  return true;
}
function compactAdjustmentReason(value: unknown): boolean {
  if (value === null) return true;
  if (!ordinaryWireArray(value)) return false;
  return value.every((reason) => {
    if (
      !reason ||
      typeof reason !== 'object' ||
      types.isProxy(reason) ||
      Object.getPrototypeOf(reason) !== Object.prototype ||
      'toJSON' in reason
    )
      return false;
    if (Reflect.ownKeys(reason).length !== 2) return false;
    return ['allocationRevisionId', 'manualReason'].every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(reason, key);
      return descriptor?.enumerable === true && typeof descriptor.value === 'string';
    });
  });
}

type Tx = Prisma.TransactionClient;
type Reauthorize = () => Promise<CurrentUserPayload>;
type Operation = typeof TIME_SETTLEMENT_PREPARE_OPERATION | typeof TIME_SETTLEMENT_SUBMIT_OPERATION;

@Injectable()
export class ActivityTimeSettlementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ActivityTimeSettlementAccessService,
    private readonly queries: ActivityTimeSettlementQueryService,
    private readonly segments: ParticipationSegmentFacade,
    private readonly allocations: ActivityTimeAllocationService,
    private readonly settlements: SettlementSubmitService,
    private readonly audit: ActivityTimeSettlementAuditRecorder,
    private readonly gate: ActivityWorkflowGate,
    @Optional() private readonly contributions?: ActivityContributionSettlementService,
  ) {}

  private async write<T>(
    activityId: string,
    user: CurrentUserPayload,
    access: TimeSettlementAccess,
    operationCode: string,
    operationKey: string,
    timeout: number,
    execute: (tx: Tx, reauthorize: Reauthorize) => Promise<T>,
  ): Promise<T> {
    this.gate.assertV11WriteAllowed();
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const reauthorize = async () =>
            (await this.access.authorize(tx, user, activityId, access)).actor;
          const actor = await reauthorize();
          const lockKey = JSON.stringify([
            'activity-time-settlement',
            actor.id,
            operationCode,
            operationKey,
          ]);
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
          await reauthorize();
          await this.segments.lockActivityForTimeAllocationWrite(tx, activityId);
          await reauthorize();
          const runs = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "AttendanceSettlementRun" WHERE "activityId" = ${activityId} FOR UPDATE
        `;
          await reauthorize();
          if (runs.length !== 1)
            throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY);
          const result = await execute(tx, reauthorize);
          await reauthorize();
          return result;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 2000, timeout },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_COMMAND_CONFLICT);
      return timeSettlementError(error);
    }
  }

  private async lockedProof(
    tx: Tx,
    activityId: string,
    expected: TimeSettlementDraftExpectation,
    reauthorize: Reauthorize,
    captureRegime?: (regime: ContributionRegimeCode) => void,
  ): Promise<TimeSettlementDraftProof> {
    const initial = requireTimeSettlementDraft(
      activityId,
      await this.queries.readDraftContextInTx(tx, activityId),
    );
    await tx.$queryRaw`SELECT id FROM "AttendanceSettlementVersion" WHERE id = ${initial.settlementDraftVersionId} FOR SHARE`;
    await reauthorize();
    await tx.$queryRaw`SELECT id FROM "EvidenceSeal" WHERE id = ${initial.evidenceSealId} FOR SHARE`;
    await reauthorize();
    await tx.$queryRaw`SELECT id FROM "ActivityEvidenceState" WHERE "activityId" = ${activityId} FOR SHARE`;
    await reauthorize();
    const context = await this.queries.readDraftContextInTx(tx, activityId);
    const proof = requireTimeSettlementDraft(activityId, context);
    if (
      context?.draftVersion !== expected.expectedDraftVersion ||
      proof.evidenceSealId !== expected.expectedEvidenceSealId
    )
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);
    captureRegime?.(frozenContributionRegime(context?.contributionRegimeCode));
    return proof;
  }

  private async lockedSources(
    tx: Tx,
    proof: TimeSettlementDraftProof,
    reauthorize: Reauthorize,
    launchAdmission = false,
  ): Promise<TimeSettlementSourceSet> {
    const set = await this.queries.readSourceSetInTx(tx, proof, true);
    const identities = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "ActivityParticipationIdentity"
      WHERE "activityId" = ${proof.activityId} ORDER BY id FOR SHARE`;
    await reauthorize();
    if (launchAdmission) assertNativeContributionLaunchCount(identities.length, 'identities');
    await tx.$queryRaw`SELECT id FROM "ParticipantServiceSegmentRevision"
      WHERE id = ANY(${set.segments.map((row) => row.id)}::text[]) ORDER BY id FOR SHARE`;
    await reauthorize();
    await tx.$queryRaw`SELECT id FROM "ActivityRuleSnapshot"
      WHERE id = ANY(${[...new Set(set.latest.map((row) => row.ruleSnapshotId))]}::text[]) ORDER BY id FOR SHARE`;
    await reauthorize();
    await tx.$queryRaw`SELECT id FROM "TimePolicyVersion"
      WHERE id = ANY(${[...new Set(set.latest.map((row) => row.policyVersionId))]}::text[]) ORDER BY id FOR SHARE`;
    await reauthorize();
    // A lock can wait: discard the pre-wait collection and read current rows again.
    return await this.queries.readSourceSetInTx(tx, proof);
  }

  private async replay(
    tx: Tx,
    activityId: string,
    actor: CurrentUserPayload,
    operationCode: Operation,
    operationKey: string,
    requestHash: string,
    meta: AuditMeta,
    reauthorize: Reauthorize,
  ): Promise<TimeSettlementReceiptResult | null> {
    const receipt = await tx.activitySettlementTimeCommandReceipt.findUnique({
      where: {
        actorUserId_operationCode_operationKey: {
          actorUserId: actor.id,
          operationCode,
          operationKey,
        },
      },
      include: { timeRevision: true },
    });
    if (!receipt) return null;
    if (receipt.activityId !== activityId || receipt.requestHash !== requestHash)
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_COMMAND_CONFLICT);
    if (
      receipt.timeRevision.activityId !== activityId ||
      receipt.timeRevision.id !== receipt.timeRevisionId ||
      receipt.timeRevision.createdByUserId !== actor.id
    )
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_INVALID);
    const result = parseTimeSettlementReceipt(
      receipt.resultJson,
      activityId,
      receipt.timeRevisionId,
    );
    await this.audit.log(tx, await reauthorize(), meta, operationCode, result, true);
    return result;
  }

  async allocate(activityId: string, input: unknown, user: CurrentUserPayload, meta: AuditMeta) {
    this.gate.assertV11WriteAllowed();
    try {
      const command = parseTimeSettlementAllocationCommand(
        instanceToPlain(input, { exposeUnsetFields: false }),
      );
      const requestHash = timeSettlementAllocationRequestHash(activityId, user.id, command);
      return await this.write(
        activityId,
        user,
        'allocate',
        TIME_SETTLEMENT_ALLOCATION_OPERATION,
        command.allocation.operationKey,
        30000,
        async (tx, reauthorize) => {
          return await this.allocations.recognizeSealedDraftInTx(
            tx,
            activityId,
            command.allocation,
            requestHash,
            meta,
            reauthorize,
            async () => {
              const frozen: { regime: ContributionRegimeCode } = { regime: 'legacy' };
              const proof = await this.lockedProof(
                tx,
                activityId,
                command,
                reauthorize,
                (value) => {
                  frozen.regime = value;
                },
              );
              if (frozen.regime === 'policy_v1') {
                if (!this.contributions)
                  throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY);
                this.contributions.assertNativeWriteAllowed();
              }
              if (
                proof.evidenceRevision !== command.expectedEvidenceRevision ||
                proof.populationRevision !== command.expectedPopulationRevision ||
                proof.workflowRevision !== command.expectedWorkflowRevision
              )
                throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);
              return {
                settlementDraftVersionId: proof.settlementDraftVersionId,
                settlementEvidenceSealId: proof.evidenceSealId,
                settlementEvidenceRevision: proof.evidenceRevision,
                settlementPopulationRevision: proof.populationRevision,
                settlementWorkflowRevision: proof.workflowRevision,
                settlementDraftContentHash: proof.draftContentHash,
              };
            },
          );
        },
      );
    } catch (error) {
      return timeSettlementError(error);
    }
  }

  async prepare(
    activityId: string,
    input: unknown,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<TimeSettlementReceiptResult> {
    this.gate.assertV11WriteAllowed();
    try {
      const command = parseTimeSettlementPrepareCommand(
        instanceToPlain(input, { exposeUnsetFields: false }),
      );
      const requestHash = timeSettlementPrepareRequestHash(activityId, user.id, command);
      return await this.write(
        activityId,
        user,
        'prepare',
        TIME_SETTLEMENT_PREPARE_OPERATION,
        command.operationKey,
        TIME_SETTLEMENT_PREPARE_TX_TIMEOUT_MS,
        async (tx, reauthorize) => {
          const replay = await this.replay(
            tx,
            activityId,
            await reauthorize(),
            TIME_SETTLEMENT_PREPARE_OPERATION,
            command.operationKey,
            requestHash,
            meta,
            reauthorize,
          );
          if (replay) return replay;
          const frozen: { regime: ContributionRegimeCode } = { regime: 'legacy' };
          const proof = await this.lockedProof(tx, activityId, command, reauthorize, (value) => {
            frozen.regime = value;
          });
          if (frozen.regime === 'policy_v1') {
            if (!this.contributions)
              throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY);
            this.contributions.assertNativeWriteAllowed();
            await this.contributions.assertNewNativeActivityInTx(
              tx,
              activityId,
              proof.workflowRevision,
            );
          }
          const launchAdmission =
            frozen.regime === 'policy_v1' && this.contributions?.usesLaunchAdmission === true;
          const set = await this.lockedSources(tx, proof, reauthorize, launchAdmission);
          const evaluated = await this.queries.evaluateInTx(tx, set, launchAdmission);
          const previous = await tx.activitySettlementTimeRevision.findFirst({
            where: { settlementRunId: proof.settlementRunId },
            orderBy: { revision: 'desc' },
            select: { id: true, revision: true },
          });
          if ((previous?.revision ?? 0) !== command.expectedTimeRevision)
            throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);
          const actor = await reauthorize();
          const createdAt = new Date();
          const revision = await tx.activitySettlementTimeRevision.create({
            data: {
              activityId,
              settlementRunId: proof.settlementRunId,
              settlementVersionId: proof.settlementDraftVersionId,
              revision: command.expectedTimeRevision + 1,
              previousTimeRevisionId: previous?.id ?? null,
              kindCode: 'draft',
              sourceDraftTimeRevisionId: null,
              evidenceSealId: proof.evidenceSealId,
              evidenceRevision: proof.evidenceRevision,
              populationRevision: proof.populationRevision,
              workflowRevision: proof.workflowRevision,
              draftContentHash: proof.draftContentHash,
              sourceSetHash: set.sourceSetHash,
              bucketContentHash: evaluated.bucketContentHash,
              bucketCount: evaluated.bucketCount,
              sourceCount: evaluated.sourceCount,
              createdByUserId: actor.id,
              createdAt,
            },
          });
          await this.insertBuckets(tx, revision, evaluated.buckets);
          const contribution = await this.contributions?.prepareTimeInTx(
            tx,
            revision,
            frozen.regime,
            { operationKey: command.operationKey, requestHash },
            reauthorize,
          );
          const result = this.result(
            revision,
            command.expectedDraftVersion,
            proof.draftContentHash,
          );
          await reauthorize();
          await this.receipt(
            tx,
            actor.id,
            TIME_SETTLEMENT_PREPARE_OPERATION,
            command.operationKey,
            requestHash,
            result,
            createdAt,
          );
          await this.audit.log(
            tx,
            await reauthorize(),
            meta,
            TIME_SETTLEMENT_PREPARE_OPERATION,
            result,
            false,
            contribution,
          );
          if (frozen.regime === 'policy_v1') {
            // Run only these queued native-prepare checks before leaving the callback.
            // write() still reauthorizes after this barrier and awaits the actual COMMIT.
            // No business writes may follow the barrier.
            await tx.$executeRaw`SET CONSTRAINTS public.astr_parent_complete_guard,
              public.e4_revision_complete_guard IMMEDIATE`;
          }
          return result;
        },
      );
    } catch (error) {
      return timeSettlementError(error);
    }
  }

  async submit(
    activityId: string,
    input: unknown,
    user: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<TimeSettlementReceiptResult> {
    this.gate.assertV11WriteAllowed();
    try {
      const command = parseTimeSettlementSubmitCommand(
        instanceToPlain(input, { exposeUnsetFields: false }),
      );
      const requestHash = timeSettlementSubmitRequestHash(activityId, user.id, command);
      return await this.write(
        activityId,
        user,
        'submit',
        TIME_SETTLEMENT_SUBMIT_OPERATION,
        command.operationKey,
        SETTLEMENT_SUBMIT_TX_TIMEOUT_MS,
        async (tx, reauthorize) => {
          const replay = await this.replay(
            tx,
            activityId,
            await reauthorize(),
            TIME_SETTLEMENT_SUBMIT_OPERATION,
            command.operationKey,
            requestHash,
            meta,
            reauthorize,
          );
          if (replay) return replay;
          const frozen: { regime: ContributionRegimeCode } = { regime: 'legacy' };
          const proof = await this.lockedProof(tx, activityId, command, reauthorize, (value) => {
            frozen.regime = value;
          });
          if (frozen.regime === 'policy_v1') {
            if (!this.contributions)
              throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY);
            this.contributions.assertNativeWriteAllowed();
          }
          const prepared = await tx.activitySettlementTimeRevision.findFirst({
            where: { activityId, settlementRunId: proof.settlementRunId },
            orderBy: { revision: 'desc' },
          });
          if (
            !prepared ||
            prepared.id !== command.timeRevisionId ||
            prepared.kindCode !== 'draft' ||
            prepared.settlementVersionId !== proof.settlementDraftVersionId ||
            prepared.bucketContentHash !== command.expectedBucketContentHash ||
            prepared.draftContentHash !== proof.draftContentHash ||
            prepared.evidenceSealId !== proof.evidenceSealId ||
            prepared.evidenceRevision !== proof.evidenceRevision ||
            prepared.populationRevision !== proof.populationRevision ||
            prepared.workflowRevision !== proof.workflowRevision ||
            prepared.revision >= 2147483647
          )
            throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);
          const set = await this.lockedSources(tx, proof, reauthorize);
          if (set.sourceSetHash !== prepared.sourceSetHash)
            throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);
          const bucketHash = await tx.$queryRaw<
            { hash: string }[]
          >`SELECT astr_bucket_content_hash(${prepared.id}) AS hash`;
          if (bucketHash[0]?.hash !== prepared.bucketContentHash)
            throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_INVALID);
          const contribution = await this.contributions?.loadPreparedTimeInTx(
            tx,
            prepared,
            frozen.regime,
          );
          const internalKey =
            'time-settlement:' +
            fingerprintMetricEnvelope('activity-time-settlement-submit-link-v1', {
              actorUserId: user.id,
              operationKey: command.operationKey,
            }).definitionHash;
          let result: TimeSettlementReceiptResult | undefined;
          await this.settlements.submitTimeSettlementInTx(
            tx,
            {
              activityId,
              operationKey: internalKey,
              requestHash,
              expectedDraftVersion: command.expectedDraftVersion,
              expectedEvidenceSealId: command.expectedEvidenceSealId,
            },
            await reauthorize(),
            meta,
            {
              bucketContentHash: prepared.bucketContentHash,
              sourceSetHash: prepared.sourceSetHash,
              contributionProof: contribution ?? undefined,
              reauthorize,
              copyPrepared: async (submitTx, target) => {
                if (submitTx !== tx || target.draftVersionId !== prepared.settlementVersionId)
                  throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);
                const actor = await reauthorize(),
                  createdAt = new Date();
                const { id: _id, createdAt: _at, createdByUserId: _actor, ...basis } = prepared;
                void _id;
                void _at;
                void _actor;
                const submitted = await tx.activitySettlementTimeRevision.create({
                  data: {
                    ...basis,
                    settlementVersionId: target.settlementVersionId,
                    revision: prepared.revision + 1,
                    previousTimeRevisionId: prepared.id,
                    kindCode: 'submitted',
                    sourceDraftTimeRevisionId: prepared.id,
                    createdAt,
                    createdByUserId: actor.id,
                  },
                });
                await this.copyBuckets(tx, prepared, submitted);
                const submittedContribution = contribution
                  ? await this.contributions?.copySubmittedTimeInTx(
                      tx,
                      contribution,
                      submitted,
                      { operationKey: command.operationKey, requestHash },
                      reauthorize,
                    )
                  : null;
                result = this.result(submitted, target.settlementVersion, target.contentHash);
                await reauthorize();
                await this.receipt(
                  tx,
                  actor.id,
                  TIME_SETTLEMENT_SUBMIT_OPERATION,
                  command.operationKey,
                  requestHash,
                  result,
                  createdAt,
                );
                await this.audit.log(
                  tx,
                  await reauthorize(),
                  meta,
                  TIME_SETTLEMENT_SUBMIT_OPERATION,
                  result,
                  false,
                  submittedContribution,
                );
              },
            },
          );
          if (!result) throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_INVALID);
          return result;
        },
      );
    } catch (error) {
      return timeSettlementError(error);
    }
  }

  /** Activity, Run and submitted version are already locked by first review.
   * D4 requires the latest prepared draft immediately before each submission.
   * Copy both immutable bucket sets and issue fresh receipts against the same source. */
  async copyForFirstReview(
    tx: Tx,
    source: ActivitySettlementTimeRevision,
    target: { id: string; version: number; contentHash: string },
    requestHash: string,
    reauthorize: () => Promise<CurrentUserPayload>,
  ) {
    const draft = await tx.activitySettlementTimeRevision.findFirst({
      where: {
        id: source.sourceDraftTimeRevisionId ?? '',
        settlementRunId: source.settlementRunId,
        kindCode: 'draft',
      },
      include: { settlementVersion: { select: { version: true, contentHash: true } } },
    });
    if (
      !draft ||
      draft.bucketContentHash !== source.bucketContentHash ||
      draft.sourceSetHash !== source.sourceSetHash ||
      draft.draftContentHash !== source.draftContentHash
    )
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);

    const { id: _id, createdAt: _at, createdByUserId: _actor, ...basis } = source;
    void _id;
    void _at;
    void _actor;
    let previous = source;
    for (const kindCode of ['draft', 'submitted'] as const) {
      const actor = await reauthorize();
      const preparing = kindCode === 'draft';
      const copy = await tx.activitySettlementTimeRevision.create({
        data: {
          ...basis,
          kindCode,
          settlementVersionId: preparing ? draft.settlementVersionId : target.id,
          previousTimeRevisionId: previous.id,
          revision: previous.revision + 1,
          sourceDraftTimeRevisionId: preparing ? null : previous.id,
          createdAt: new Date(),
          createdByUserId: actor.id,
        },
      });
      await this.copyBuckets(tx, source, copy);
      const version = preparing ? draft.settlementVersion : target;
      await this.receipt(
        tx,
        actor.id,
        preparing ? TIME_SETTLEMENT_PREPARE_OPERATION : TIME_SETTLEMENT_SUBMIT_OPERATION,
        `review-time:${target.id}:${kindCode}`,
        requestHash,
        this.result(copy, version.version, version.contentHash),
        copy.createdAt,
      );
      previous = copy;
    }
    return previous;
  }

  private result(
    revision: ActivitySettlementTimeRevision,
    settlementVersion: number,
    contentHash: string,
  ): TimeSettlementReceiptResult {
    return parseTimeSettlementReceipt(
      {
        schemaVersion: 1,
        activityId: revision.activityId,
        timeRevisionId: revision.id,
        revision: revision.revision,
        kindCode: revision.kindCode,
        settlementRunId: revision.settlementRunId,
        settlementVersionId: revision.settlementVersionId,
        settlementVersion,
        contentHash,
        bucketContentHash: revision.bucketContentHash,
        bucketCount: revision.bucketCount,
        sourceCount: revision.sourceCount,
        createdAt: revision.createdAt.toISOString(),
      },
      revision.activityId,
      revision.id,
    );
  }

  private async receipt(
    tx: Tx,
    actorUserId: string,
    operationCode: Operation,
    operationKey: string,
    requestHash: string,
    result: TimeSettlementReceiptResult,
    createdAt: Date,
  ): Promise<void> {
    await tx.activitySettlementTimeCommandReceipt.create({
      data: {
        actorUserId,
        activityId: result.activityId,
        operationCode,
        operationKey,
        requestHash,
        timeRevisionId: result.timeRevisionId,
        resultJson: result as unknown as Prisma.InputJsonValue,
        createdAt,
      },
    });
  }

  private async insertBuckets(
    tx: Tx,
    revision: ActivitySettlementTimeRevision,
    buckets: readonly TimeSettlementBucket[],
  ): Promise<void> {
    const rows = buckets.map((row) => ({
      ...row,
      id: randomUUID(),
      rawCalculatedMilliseconds: row.rawCalculatedMilliseconds?.toString() ?? null,
      rawRecognizedMilliseconds: row.rawRecognizedMilliseconds.toString(),
      sources: row.sources.map((source) => ({
        ...source,
        rawCalculatedMilliseconds: source.rawCalculatedMilliseconds?.toString() ?? null,
        rawRecognizedMilliseconds: source.rawRecognizedMilliseconds.toString(),
      })),
    }));
    // Check only the fresh records built above. Unusual values retain the original record
    // serialization, including failures for unknown BigInts or key-dependent toJSON methods.
    const compact =
      ordinaryWireArray(rows) &&
      rows.every(
        (row) =>
          !('toJSON' in row) &&
          Object.keys(row).length === bucketWireKeys.length + 1 &&
          bucketWireKeys.every(
            (key) =>
              Object.hasOwn(row, key) &&
              (key === 'adjustmentReason'
                ? compactAdjustmentReason(row[key])
                : wireScalar(row[key])),
          ) &&
          ordinaryWireArray(row.sources) &&
          row.sources.every(
            (source) =>
              !('toJSON' in source) &&
              Object.keys(source).length === sourceWireKeys.length &&
              sourceWireKeys.every((key) => Object.hasOwn(source, key) && wireScalar(source[key])),
          ),
      );
    // Reuse only the fully checked ordinary JSON reasons, within this call. Four categories
    // often carry equal reason arrays; the wire dictionary does not change the bucket values.
    const serializedAdjustments: string[] = [];
    const adjustmentIndexes = new Map<string, number>();
    const adjustmentIndex = (value: TimeSettlementBucket['adjustmentReason']): number => {
      const serialized = JSON.stringify(value);
      const previous = adjustmentIndexes.get(serialized);
      if (previous !== undefined) return previous;
      const index = serializedAdjustments.length;
      serializedAdjustments.push(serialized);
      adjustmentIndexes.set(serialized, index);
      return index;
    };
    // All payloads must finish serialization before either statement can write.
    const bucketJson = JSON.stringify(
      rows.map(({ sources, ...bucket }) => {
        void sources;
        return compact
          ? bucketWireKeys.map((key) =>
              key === 'adjustmentReason' ? adjustmentIndex(bucket[key]) : bucket[key],
            )
          : bucket;
      }),
    );
    const adjustmentJson = compact ? '[' + serializedAdjustments.join(',') + ']' : null;
    const sourceJson = JSON.stringify(
      rows.map(({ id, sources }) =>
        compact
          ? [id, sources.map((source) => sourceWireKeys.map((key) => source[key]))]
          : { id, sources },
      ),
    );
    const bucketRows = compact
      ? Prisma.sql`
      WITH adjustment_wire AS MATERIALIZED (SELECT ${adjustmentJson}::jsonb AS reasons)
      SELECT item->>0 AS id, item->>1 AS "participationIdentityId", item->>2 AS "categoryCode",
        (item->>3)::INTEGER AS "calculatedSeconds", (item->>4)::INTEGER AS "recognizedSeconds",
        nullif(adjustment_wire.reasons -> ((item->>5)::INTEGER), 'null'::jsonb) AS "adjustmentReason", item->>6 AS "timePolicyVersionId",
        item->>7 AS "definitionHash", (item->>8)::INTEGER AS "evaluatorVersion", (item->>9)::INTEGER AS "quantumSeconds",
        (item->>10)::BIGINT AS "rawCalculatedMilliseconds", (item->>11)::BIGINT AS "rawRecognizedMilliseconds"
      FROM adjustment_wire CROSS JOIN LATERAL jsonb_array_elements(${bucketJson}::jsonb) AS item
    `
      : Prisma.sql`
      SELECT * FROM jsonb_to_recordset(${bucketJson}::jsonb) AS x(id TEXT, "participationIdentityId" TEXT, "categoryCode" TEXT,
        "calculatedSeconds" INTEGER, "recognizedSeconds" INTEGER, "adjustmentReason" JSONB, "timePolicyVersionId" TEXT,
        "definitionHash" TEXT, "evaluatorVersion" INTEGER, "quantumSeconds" INTEGER,
        "rawCalculatedMilliseconds" BIGINT, "rawRecognizedMilliseconds" BIGINT)
    `;
    const sourceRows = compact
      ? Prisma.sql`
      SELECT b.item->>0 AS id, s.item->>0 AS "allocationRevisionId", s.item->>1 AS "sourceSegmentId",
        (s.item->>2)::INTEGER AS "sourceSegmentRevision", (s.item->>3)::BIGINT AS "rawCalculatedMilliseconds",
        (s.item->>4)::BIGINT AS "rawRecognizedMilliseconds"
      FROM jsonb_array_elements(${sourceJson}::jsonb) AS b(item)
      CROSS JOIN LATERAL jsonb_array_elements(b.item->1) AS s(item)
    `
      : Prisma.sql`
      SELECT b.id, s.* FROM jsonb_to_recordset(${sourceJson}::jsonb) AS b(id TEXT, sources JSONB)
      CROSS JOIN LATERAL jsonb_to_recordset(b.sources) AS s("allocationRevisionId" TEXT, "sourceSegmentId" TEXT,
        "sourceSegmentRevision" INTEGER, "rawCalculatedMilliseconds" BIGINT, "rawRecognizedMilliseconds" BIGINT)
    `;
    const bucketCount = await tx.$executeRaw(Prisma.sql`
      INSERT INTO "ParticipantSettlementTimeBucket" (id, "timeRevisionId", "activityId", "participationIdentityId",
        "categoryCode", "calculatedSeconds", "recognizedSeconds", "adjustmentReason", "timePolicyVersionId",
        "definitionHash", "evaluatorVersion", "quantumSeconds", "rawCalculatedMilliseconds", "rawRecognizedMilliseconds")
      SELECT x.id, ${revision.id}, ${revision.activityId}, x."participationIdentityId", x."categoryCode", x."calculatedSeconds",
        x."recognizedSeconds", nullif(x."adjustmentReason", 'null'::jsonb), x."timePolicyVersionId", x."definitionHash", x."evaluatorVersion",
        x."quantumSeconds", x."rawCalculatedMilliseconds", x."rawRecognizedMilliseconds"
      FROM (${bucketRows}) x
    `);
    const sourceCount = await tx.$executeRaw(Prisma.sql`
      INSERT INTO "ParticipantSettlementTimeBucketSource" (id, "bucketId", "timeRevisionId", "activityId",
        "allocationRevisionId", "sourceSegmentId", "sourceSegmentRevision", "rawCalculatedMilliseconds", "rawRecognizedMilliseconds")
      SELECT gen_random_uuid()::text, x.id, ${revision.id}, ${revision.activityId}, x."allocationRevisionId", x."sourceSegmentId",
        x."sourceSegmentRevision", x."rawCalculatedMilliseconds", x."rawRecognizedMilliseconds"
      FROM (${sourceRows}) x
    `);
    if (bucketCount !== revision.bucketCount || sourceCount !== revision.sourceCount)
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_INVALID);
  }

  private async copyBuckets(
    tx: Tx,
    source: ActivitySettlementTimeRevision,
    target: ActivitySettlementTimeRevision,
  ): Promise<void> {
    const bucketCount = await tx.$executeRaw`
      INSERT INTO "ParticipantSettlementTimeBucket" (id, "timeRevisionId", "activityId", "participationIdentityId",
        "categoryCode", "calculatedSeconds", "recognizedSeconds", "adjustmentReason", "timePolicyVersionId",
        "definitionHash", "evaluatorVersion", "quantumSeconds", "rawCalculatedMilliseconds", "rawRecognizedMilliseconds")
      SELECT gen_random_uuid()::text, ${target.id}, "activityId", "participationIdentityId", "categoryCode",
        "calculatedSeconds", "recognizedSeconds", "adjustmentReason", "timePolicyVersionId", "definitionHash",
        "evaluatorVersion", "quantumSeconds", "rawCalculatedMilliseconds", "rawRecognizedMilliseconds"
      FROM "ParticipantSettlementTimeBucket" WHERE "timeRevisionId" = ${source.id} AND "activityId" = ${source.activityId}
    `;
    // Each map is one statement-local row; avoid repeatedly joining bulk children
    // when freshly inserted revisions still have single-row planner estimates.
    const sourceCount = await tx.$executeRaw`
      WITH target_bucket_map AS MATERIALIZED (
        SELECT jsonb_object_agg(jsonb_build_array("participationIdentityId", "categoryCode")::text, id) AS ids
        FROM "ParticipantSettlementTimeBucket"
        WHERE "timeRevisionId" = ${target.id} AND "activityId" = ${source.activityId}
      ), bucket_map AS MATERIALIZED (
        SELECT jsonb_object_agg(old_bucket.id,
          target_bucket_map.ids ->> jsonb_build_array(old_bucket."participationIdentityId", old_bucket."categoryCode")::text) AS ids
        FROM "ParticipantSettlementTimeBucket" old_bucket CROSS JOIN target_bucket_map
        WHERE old_bucket."timeRevisionId" = ${source.id} AND old_bucket."activityId" = ${source.activityId}
      )
      INSERT INTO "ParticipantSettlementTimeBucketSource" (id, "bucketId", "timeRevisionId", "activityId",
        "allocationRevisionId", "sourceSegmentId", "sourceSegmentRevision", "rawCalculatedMilliseconds", "rawRecognizedMilliseconds")
      SELECT gen_random_uuid()::text, bucket_map.ids ->> s."bucketId", ${target.id}, s."activityId", s."allocationRevisionId",
        s."sourceSegmentId", s."sourceSegmentRevision", s."rawCalculatedMilliseconds", s."rawRecognizedMilliseconds"
      FROM "ParticipantSettlementTimeBucketSource" s CROSS JOIN bucket_map
      WHERE s."timeRevisionId" = ${source.id} AND s."activityId" = ${source.activityId}
        AND bucket_map.ids ->> s."bucketId" IS NOT NULL
    `;
    if (bucketCount !== target.bucketCount || sourceCount !== target.sourceCount)
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_INVALID);
  }
}
