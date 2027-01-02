import {
  approvedTrail,
  assertCorrectionReviewer,
  type CorrectionTrail,
  pendingStage,
  readCorrectionSteps,
  returnedTo,
} from './correction-steps';
import {
  evaluateCorrectionReviewSeparation,
  requiresTwoCorrectionReviews,
} from './correction-review-separation';
import { formatMemberLabel } from '../../common/identity/member-label.util';
import { Injectable, Optional } from '@nestjs/common';
import { HumanCorrectionItemAuthority } from './human-correction-item-authority';
import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { ActivityTimeCorrectionAccessService } from './activity-time-correction-access.service';
import {
  presentActivityTimeCorrectionDetail,
  presentActivityTimeCorrectionListItem,
} from './activity-time-correction.presenter';
import { effectiveCorrectionAllocation } from './correction-effective-allocation';
import { presentTimeSettlementAllocation } from './activity-time-settlement.presenter';
import { parseCorrectionChangeSet } from './correction-change-set';
import type {
  AppActivityTimeCorrectionSourceQueryDto,
  AppActivityTimeCorrectionDetailQueryDto,
  AppActivityTimeCorrectionListQueryDto,
} from './dto/app/app-activity-time-correction.dto';

type CorrectionListRow = {
  id: string;
  version: number;
  baseSettlementVersionId: string;
  statusCode: string;
  submittedAt: Date;
  reviewedAt: Date | null;
};

@Injectable()
export class ActivityTimeCorrectionQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ActivityTimeCorrectionAccessService,
    @Optional() private readonly items?: HumanCorrectionItemAuthority,
  ) {}

  async list(
    activityId: string,
    query: AppActivityTimeCorrectionListQueryDto,
    user: CurrentUserPayload,
  ) {
    return await this.prisma.$transaction(async (tx) => {
      const access = await this.access.authorizeListRead(
        tx,
        user,
        activityId,
        query.baseSettlementVersionId,
      );
      const page = query.page ?? 1;
      const pageSize = query.pageSize ?? 20;
      const where = {
        activityId,
        ...(access.baseSettlementVersionId
          ? { baseSettlementVersionId: access.baseSettlementVersionId }
          : {}),
      };
      const [rows, total] = await Promise.all([
        tx.attendanceCorrectionRequest.findMany({
          where,
          orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: {
            id: true,
            version: true,
            baseSettlementVersionId: true,
            statusCode: true,
            submittedAt: true,
            reviewedAt: true,
          },
        }),
        tx.attendanceCorrectionRequest.count({ where }),
      ]);
      // Authorization is repeated at the output boundary; the reads above may
      // have waited on a concurrent state change even without taking row locks.
      await this.access.authorizeListRead(tx, user, activityId, query.baseSettlementVersionId);
      return {
        items: (rows as CorrectionListRow[]).map(presentActivityTimeCorrectionListItem),
        total,
        page,
        pageSize,
      };
    });
  }

  /** Only current, posted facts, qualified before and after the bounded read. */
  async sources(
    activityId: string,
    query: AppActivityTimeCorrectionSourceQueryDto,
    user: CurrentUserPayload,
  ) {
    const { baseSettlementVersionId, participationIdentityId, page, pageSize } = query;
    return this.prisma.$transaction(async (tx) => {
      const qualify = async () => {
        const actor = await this.access.authorizeRead(
          tx,
          user,
          activityId,
          baseSettlementVersionId,
        );
        try {
          await this.access.authorizeSubmission(tx, actor, activityId, 3);
        } catch (error) {
          if (!(error instanceof BizException)) throw error;
          await this.access.authorizeReview(tx, actor, activityId, baseSettlementVersionId);
        }
        const current = await tx.attendanceSettlementVersion.findFirst({
          where: { id: baseSettlementVersionId, settlementRun: { activityId } },
          select: { version: true, settlementRun: { select: { currentPostedVersion: true } } },
        });
        if (!current || current.version !== current.settlementRun.currentPostedVersion)
          throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);
      };
      await qualify();
      const where = {
        participationIdentityId,
        identity: { activityId },
        statusCode: 'committed',
        resultCode: 'valid',
      };
      const segments = await tx.participantServiceSegmentRevision.findMany({
        where,
        orderBy: [{ checkInAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: { id: true, revision: true, segmentKey: true, checkInAt: true, checkOutAt: true },
      });
      const total = await tx.participantServiceSegmentRevision.count({ where });
      const items = segments.length
        ? await this.sourceDetails(tx, activityId, query, segments)
        : [];
      await qualify();
      return { items, total, page, pageSize };
    });
  }

  private async sourceDetails(
    tx: Prisma.TransactionClient,
    activityId: string,
    query: AppActivityTimeCorrectionSourceQueryDto,
    segments: readonly {
      id: string;
      revision: number;
      segmentKey: string;
      checkInAt: Date;
      checkOutAt: Date | null;
    }[],
  ) {
    const ids = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT DISTINCT ON (s.id) a.id
      FROM "ParticipantServiceSegmentRevision" s
      JOIN "ParticipantTimeAllocationRevision" a ON ${effectiveCorrectionAllocation}
      WHERE s.id = ANY(${segments.map((segment) => segment.id)}::text[])
        AND a."activityId"=${activityId} AND s."participationIdentityId"=${query.participationIdentityId}
      ORDER BY s.id, a.revision DESC
    `;
    if (ids.length !== segments.length)
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);
    const rows = await tx.participantTimeAllocationRevision.findMany({
      where: {
        id: { in: ids.map((row) => row.id) },
        activityId,
        participationIdentityId: query.participationIdentityId,
      },
      include: {
        slices: { orderBy: { ordinal: 'asc' }, take: 501 },
        evidence: { orderBy: { ordinal: 'asc' }, take: 501 },
        policyVersion: true,
      },
    });
    const byId = new Map(rows.map((row) => [row.sourceSegmentId, row]));
    return segments.map((segment) => {
      const row = byId.get(segment.id);
      if (
        !row ||
        !segment.checkOutAt ||
        row.segmentKey !== segment.segmentKey ||
        row.sourceSegmentRevision !== segment.revision ||
        row.slices.length > 500 ||
        row.evidence.length > 500
      )
        throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);
      try {
        return {
          baseSettlementVersionId: query.baseSettlementVersionId,
          segmentKey: segment.segmentKey,
          checkInAt: segment.checkInAt.toISOString(),
          checkOutAt: segment.checkOutAt.toISOString(),
          allocation: presentTimeSettlementAllocation(row),
        };
      } catch (error) {
        if (error instanceof TypeError)
          throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);
        throw error;
      }
    });
  }

  async detail(
    activityId: string,
    requestId: string,
    query: AppActivityTimeCorrectionDetailQueryDto,
    user: CurrentUserPayload,
  ) {
    return await this.prisma.$transaction(async (tx) => {
      const request = await tx.attendanceCorrectionRequest.findFirst({
        where: { id: requestId, activityId },
        select: {
          id: true,
          activity: { select: { statusCode: true } },
          activityId: true,
          settlementRunId: true,
          baseClosureRevision: true,
          reviewedByUserId: true,
          requestHash: true,
          version: true,
          baseSettlementVersionId: true,
          statusCode: true,
          submittedAt: true,
          reviewedAt: true,
          submittedByUserId: true,
          participationIdentityId: true,
          requestTypeCode: true,
          requestedChangeJson: true,
          reason: true,
          attachmentIds: true,
          reviewNote: true,
          resubmittedFromRequestId: true,
          resubmittedSuccessor: { select: { id: true } },
          applications: {
            orderBy: { createdAt: 'asc' },
            take: 1,
            select: {
              timeSourceProof: {
                select: { id: true, sourceSetHash: true, expectedSegmentCount: true },
              },
            },
          },
        },
      });
      if (!request) {
        throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);
      }
      const actor = await this.access.authorizeRead(
        tx,
        user,
        activityId,
        request.baseSettlementVersionId,
      );

      const completed = requiresTwoCorrectionReviews(request.activity.statusCode);
      const trail = completed ? await readCorrectionSteps(tx, request, this.items) : null;
      const initial = await this.detailVisibility(tx, actor, activityId, request, trail);
      // A terminal reviewer may be unable to open the owner's settlement workbench.
      // Read only this application's subject, with the same attendance-read boundary
      // as the review list. Never return the roster or identifiers from the user table.
      const subject =
        initial === 'reviewer' &&
        request.participationIdentityId &&
        (await this.access.canReadTargetLabel(tx, actor, activityId))
          ? await tx.activityParticipationIdentity.findFirst({
              where: {
                id: request.participationIdentityId,
                activityId,
                settlementResultRevisions: {
                  some: { settlementVersionId: request.baseSettlementVersionId },
                },
              },
              select: {
                member: { select: { memberNo: true, realName: true, nickname: true } },
                // Human 更正角色只读取本参与身份已有的场次号，不连接场次表。
                sessionId: true,
              },
            })
          : null;
      const sourceProof = request.applications[0]?.timeSourceProof;
      const page =
        initial && sourceProof ? await this.readSourcePage(tx, sourceProof, query) : null;
      // 通用摘要权可能在调离后保留。读取证明或对象期间失权，不能继续带出正文或动作。
      const latest =
        initial && completed
          ? await this.detailVisibility(tx, actor, activityId, request, trail)
          : initial;
      const visibility = latest === initial ? initial : null;
      const reviewTargetLabel =
        subject &&
        visibility === 'reviewer' &&
        (await this.access.canReadTargetLabel(tx, actor, activityId)) &&
        (completed ||
          (await this.detailVisibility(tx, actor, activityId, request, trail)) === 'reviewer')
          ? `${formatMemberLabel(subject.member)} · 场次尾号 ${subject.sessionId.slice(-8)}`
          : undefined;
      const viewerAction = visibility
        ? await this.availableAction(tx, actor, activityId, request, visibility, trail)
        : null;
      const current = await this.access.authorizeRead(
        tx,
        user,
        activityId,
        request.baseSettlementVersionId,
      );
      const fullDetail =
        visibility !== null &&
        (!completed || (current.id === actor.id && current.memberId === actor.memberId));
      const changeSet = fullDetail ? objectJson(request.requestedChangeJson) : null;
      const attachmentIds = fullDetail ? stringArrayJson(request.attachmentIds) : null;
      const frozenV2Attachments =
        changeSet?.schemaVersion === 2 &&
        !!attachmentIds?.length &&
        request.applications.length > 0;
      return presentActivityTimeCorrectionDetail({
        viewerAction: fullDetail ? viewerAction : null,
        reviewTargetLabel: fullDetail ? reviewTargetLabel : undefined,
        id: request.id,
        version: request.version,
        baseSettlementVersionId: request.baseSettlementVersionId,
        statusCode: request.statusCode,
        submittedAt: request.submittedAt,
        reviewedAt: request.reviewedAt,
        participationIdentityId: fullDetail ? request.participationIdentityId : undefined,
        requestTypeCode: request.requestTypeCode,
        requestedChangeJson: changeSet,
        reason: fullDetail ? request.reason : null,
        attachmentIds,
        // 一审同意的原文仅在步骤内追溯，不能新增对外可见的待审意见。
        reviewNote:
          fullDetail &&
          !(
            completed &&
            (request.statusCode === 'pending' ||
              (!trail?.final && trail?.first?.actionCode === 'approve'))
          )
            ? request.reviewNote
            : null,
        resubmittedFromRequestId: request.resubmittedFromRequestId,
        resubmittedSuccessorRequestId: request.resubmittedSuccessor?.id ?? null,
        sourceProofHash: sourceProof?.sourceSetHash ?? null,
        evidenceStatusCode: sourceProof || frozenV2Attachments ? 'frozen' : 'not_frozen',
        sourcePage: fullDetail ? page : null,
      });
    });
  }

  /**
   * `sourceSnapshotJson` can hold 10,000 sources and 50,000 slices.  Detail
   * pagination must therefore happen in PostgreSQL rather than loading the
   * full immutable proof into the application and slicing it afterward.
   */
  private async readSourcePage(
    tx: Prisma.TransactionClient,
    proof: { id: string; expectedSegmentCount: number },
    query: AppActivityTimeCorrectionDetailQueryDto,
  ): Promise<{ items: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const offset = (page - 1) * pageSize;
    const rows = await tx.$queryRaw<Array<{ source: Prisma.JsonValue }>>`
      SELECT item.value AS source
      FROM "CorrectionTimeSourceProof" AS proof
      CROSS JOIN LATERAL jsonb_array_elements(proof."sourceSnapshotJson")
        WITH ORDINALITY AS item(value, ordinal)
      WHERE proof.id = ${proof.id}
      ORDER BY item.ordinal
      OFFSET ${offset} LIMIT ${pageSize}
    `;
    if (rows.length > pageSize) throw new BizException(BizCode.CORRECTION_CHANGE_SET_INVALID);
    return {
      items: rows.map((row) => objectJson(row.source)),
      total: proof.expectedSegmentCount,
      page,
      pageSize,
    };
  }

  private async availableAction(
    tx: Prisma.TransactionClient,
    actor: CurrentUserPayload,
    activityId: string,
    request: Parameters<typeof readCorrectionSteps>[1] & {
      activity: { statusCode: string };
      resubmittedSuccessor: { id: string } | null;
    },
    visibility: 'requester' | 'reviewer',
    trail: CorrectionTrail,
  ): Promise<'review' | 'resubmit' | 'prepare' | 'resume' | null> {
    const completed = requiresTwoCorrectionReviews(request.activity.statusCode);
    if (request.statusCode === 'returned') {
      if (completed && !returnedTo(request, trail, actor)) return null;
      return visibility === 'requester' && !request.resubmittedSuccessor ? 'resubmit' : null;
    }
    if (completed && request.statusCode === 'pending') {
      const stage = pendingStage(request, trail);
      if (!stage || !trail || visibility !== 'reviewer') return null;
      try {
        await this.access.authorizeReview(
          tx,
          actor,
          activityId,
          request.baseSettlementVersionId,
          stage,
        );
        await assertCorrectionReviewer(tx, request, trail, actor, stage, this.items);
        return 'review';
      } catch (error) {
        if (!(error instanceof BizException)) throw error;
        return null;
      }
    }
    if (completed && !approvedTrail(request, trail)) return null;
    if (request.statusCode === 'pending') {
      return visibility === 'reviewer' &&
        evaluateCorrectionReviewSeparation(request, actor.id) === null
        ? 'review'
        : null;
    }
    if (request.statusCode !== 'approved' && request.statusCode !== 'applying') return null;
    try {
      await this.access.authorizePrepare(tx, actor, activityId, request.baseSettlementVersionId);
    } catch (error) {
      if (!(error instanceof BizException)) throw error;
      return null;
    }
    if (request.statusCode === 'approved') return 'prepare';
    const active = await tx.correctionApplication.findFirst({
      where: { correctionRequestId: request.id, statusCode: { in: ['preparing', 'committed'] } },
      orderBy: { createdAt: 'asc' },
      select: { newPostingBatch: { select: { preparedByUserId: true } } },
    });
    return active?.newPostingBatch.preparedByUserId === actor.id ? 'resume' : null;
  }

  private async detailVisibility(
    tx: Prisma.TransactionClient,
    actor: CurrentUserPayload,
    activityId: string,
    request: {
      submittedByUserId: string | null;
      activity: { statusCode: string };
      baseSettlementVersionId: string;
      requestedChangeJson: Prisma.JsonValue;
    },
    trail: CorrectionTrail,
  ): Promise<'requester' | 'reviewer' | null> {
    if (
      request.submittedByUserId === actor.id &&
      (!trail || trail.submission.actorMemberId === actor.memberId)
    ) {
      try {
        const changeSet = parseCorrectionChangeSet(request.requestedChangeJson);
        if (requiresTwoCorrectionReviews(request.activity.statusCode)) {
          await this.access.authorizeSubmission(
            tx,
            actor,
            activityId,
            changeSet.schemaVersion,
            request.baseSettlementVersionId,
          );
        } else {
          await this.access.authorizeSubmission(tx, actor, activityId, changeSet.schemaVersion);
        }
        return 'requester';
      } catch (error) {
        if (!(error instanceof BizException)) throw error;
      }
    }
    try {
      await this.access.authorizeReview(tx, actor, activityId, request.baseSettlementVersionId);
      return 'reviewer';
    } catch (error) {
      if (!(error instanceof BizException)) throw error;
      return null;
    }
  }
}

function objectJson(value: Prisma.JsonValue): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BizException(BizCode.CORRECTION_CHANGE_SET_INVALID);
  }
  return value;
}

function stringArrayJson(value: Prisma.JsonValue | null): string[] {
  if (value === null) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new BizException(BizCode.CORRECTION_CHANGE_SET_INVALID);
  }
  return [...value];
}
