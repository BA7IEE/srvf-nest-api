import { withdrawalProjection } from './settlement-withdrawal-projection';
import { canWithdrawOrdinary, type WithdrawalCommand } from './settlement-withdrawal';
import { readSettlementConfirmation } from './settlement-draft-confirmation';
import { closedSpanHours } from './settlement-manual-hours-policy';
import {
  attendanceFinalityBarrier,
  countUnrecordedWalkIns,
  offersOnsiteParticipation,
} from '../../common/activity-workflow/attendance-cutoff';
import { createHash } from 'node:crypto';

import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ActivityContributionSettlementQueryService } from './activity-contribution-settlement-query.service';
import { ActivityTimeSettlementQueryService } from './activity-time-settlement-query.service';
import {
  presentContributionProof,
  type ContributionProofSummary,
} from './activity-contribution-settlement-presenter';
import { Prisma, Role } from '@prisma/client';
import { toMemberLabelFields } from '../../common/identity/member-label.util';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { HumanCorrectionRuntimeConfig } from '../../config/app.config';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AuthzService } from '../authz/authz.service';
import { RbacService } from '../permissions/rbac.service';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { assertAttendanceReviewerInTx } from './attendance-review-eligibility';
import { ParticipationTimeTruthQueryService } from './participation-time-truth-query.service';
import { ActivityClosureService } from './activity-closure.service';
import { SettlementDraftDispatchService } from './settlement-draft-dispatch.service';
import {
  SettlementDraftService,
  type SettlementDraftItemUpdateInput,
  type SettlementBatchUpdateInput,
  type SettlementDraftItemUpdateResult,
} from './settlement-draft.service';
import type { SettlementReviewExpectation } from './settlement-review-comparison';
import type { SettlementReviewStage } from './settlement-review-separation';
import {
  SettlementReviewService,
  type SettlementReviewActionCode,
} from './settlement-review.service';
import { ActivityResponsibilityPolicy } from './activity-responsibility-policy';
import { SettlementSubmitService } from './settlement-submit.service';
import { canonicalize } from './settlement-content-hash';
import { readSettlementFirstReviewerUserId } from './settlement-review-query.service';

// 第 2 批第 ⑧b 刀唯一的 HTTP 接线层：Controller 只做 JWT / DTO / audit meta，本 service
// 统一做端点 action 码的 Authz 判定和 canonical requestHash，再调用已交付的服务链。
//
// 第 2 批第 ⑩ 刀补上入口层 ActionConstraint：审核端点以精确 SettlementVersion resource
// 判权，先做提交人/一审人快速否决；SettlementReviewService 仍在事务锁后复判同一不变量。
export const ACTIVITY_SETTLEMENT_ACTION = {
  generate: 'activity.settlement-generate.record',
  updateDraft: 'activity.settlement-update-draft.record',
  submit: 'activity.settlement-submit.record',
  firstReview: 'activity.settlement-first-review.record',
  finalReview: 'activity.settlement-final-review.record',
  close: 'activity.settlement-close.record',
  // ⑨b 审核/账本读面复用既有考勤读码；不新开权限码，也不把 read 偷挂到写码上。
  attendanceRead: 'attendance.read.sheet',
} as const;

export interface SettlementHttpSubmitCommand {
  expectedDraftHash?: string;
  operationKey: string;
  expectedDraftVersion: number;
  evidenceSealId: string;
  confirmation: boolean;
}

export interface SettlementHttpCloseCommand {
  operationKey: string;
  expectedSettlementVersionId: string;
  expectedPostingBatchId: string;
}

export interface SettlementHttpReviewCommand {
  contributionChanges?: import('./settlement-review-revision').ContributionChange[];
  operationKey: string;
  expectation: SettlementReviewExpectation;
  note?: string;
}

export interface SettlementHttpGenerateResult {
  outcome: 'draft' | 'job';
  activityId: string;
  settlementRunId: string | null;
  settlementVersionId: string | null;
  settlementVersion: number | null;
  personCount: number | null;
  sessionParticipationCount: number | null;
  jobId: string | null;
  statusCode: string | null;
  total: number | null;
  replayed: boolean;
}

export interface SettlementHttpSubmitResult {
  activityId: string;
  settlementRunId: string;
  settlementVersionId: string;
  settlementVersion: number;
  priorVersionId: string | null;
  draftVersionId: string | null;
  evidenceSealId: string;
  evidenceRevision: number;
  populationRevision: number;
  workflowRevision: number;
  sealRevision: number;
  personCount: number;
  sessionParticipationCount: number;
  serviceSegmentCount: number;
  resultRowCount: number;
  contentHash: string;
  replayed: boolean;
}

export interface SettlementHttpCloseGap {
  gapCode: string;
  bizCode: number;
  message: string;
  count: number;
}

export interface SettlementHttpCloseCheck {
  gapCode: string;
  bizCode: number;
  passed: boolean;
  count: number;
}

export interface SettlementHttpCloseResult {
  outcome: 'closed' | 'blocked';
  activityId: string;
  settlementRunId: string | null;
  closureRevisionId: string | null;
  revision: number | null;
  settlementVersionId: string | null;
  postingBatchId: string | null;
  closedAt: Date | null;
  archiveWaitingUntil: Date | null;
  checks: SettlementHttpCloseCheck[];
  gaps: SettlementHttpCloseGap[];
  replayed: boolean | null;
}

export interface SettlementHttpItemsQuery {
  page: number;
  pageSize: number;
  session?: string;
  result?: string;
  q?: string;
}

export interface SettlementHttpGap {
  gapCode: string;
  count: number;
}

export interface SettlementHttpVersionPointer {
  id: string;
  version: number;
  statusCode: string;
  evidenceSealId: string;
  submittedAt: Date | null;
}

export interface SettlementHttpWorkbenchResult {
  withdrawableVersionId?: string;
  withdrawnVersionId?: string;
  activityStatusCode: string;
  canUnlockAttendance: boolean;
  attendancePreparation?: { canReadRoster: boolean; canAddOnsiteParticipation: boolean };
  canEditDraftItems?: boolean;
  contributionProof?: ContributionProofSummary;
  draftGenerationJob?: { jobId: string; statusCode: string; settlementVersionId: string | null };
  activityId: string;
  run: {
    id: string;
    statusCode: string;
    currentDraftVersion: number | null;
    currentSubmittedVersion: number | null;
    currentPostedVersion: number | null;
    currentClosureRevision: number | null;
  } | null;
  seal: {
    id: string;
    sealRevision: number;
    statusCode: string;
    evidenceRevision: number;
    populationRevision: number;
    workflowRevision: number;
    manualReviewPendingCount: number;
  } | null;
  draft: SettlementHttpVersionPointer | null;
  submitted: SettlementHttpVersionPointer | null;
  posted: (SettlementHttpVersionPointer & { postingBatchId: string | null }) | null;
  closure: {
    id: string;
    revision: number;
    statusCode: string;
    settlementVersionId: string;
    postingBatchId: string;
    closedAt: Date;
  } | null;
  gaps: SettlementHttpGap[];
}

export interface SettlementHttpItem {
  identityId: string;
  decisionCode: 'pending' | 'determined';
  session: { id: string; code: string; name: string; startAt: Date; endAt: Date };
  member: {
    id: string;
    memberNo: string;
    realName: string;
    nickname: string | null;
    label: string;
  };
  resultCode: string | null;
  recognizedServiceHours: number | null;
  recognizedContributionPoints: number | null;
  calculatedServiceHours: number | null;
  evidenceHoursLimit?: number | null;
  calculatedContributionPoints: number | null;
  adjustmentReason: string | null;
  lateFlag: boolean | null;
  earlyLeaveFlag: boolean | null;
}

export interface SettlementHttpItemsResult {
  items: SettlementHttpItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SettlementHttpVersionDetailResult {
  draftConfirmation?: Awaited<ReturnType<typeof readSettlementConfirmation>>;
  contributionProof?: ContributionProofSummary;
  version: SettlementHttpVersionPointer & {
    contentHash: string;
    evidenceRevision: number;
    populationRevision: number;
    workflowRevision: number;
    personCount: number;
    sessionParticipationCount: number;
    serviceSegmentCount: number;
    priorVersionId: string | null;
    returnFromStage: string | null;
    returnReason: string | null;
  };
  diff: {
    priorVersionId: string | null;
    addedItemCount: number;
    removedItemCount: number;
    changedItemCount: number;
  };
  sealRevisions: Array<{
    id: string;
    sealRevision: number;
    statusCode: string;
    evidenceRevision: number;
    populationRevision: number;
    workflowRevision: number;
    manualReviewPendingCount: number;
    sealedAt: Date;
  }>;
}

export interface SettlementHttpReviewDetailResult extends SettlementHttpVersionDetailResult {
  isCurrentUserFirstReviewer: boolean;
  gaps: SettlementHttpGap[];
}

export interface SettlementHttpReviewListItem {
  settlementVersionId: string;
  activityId: string;
  activityTitle: string;
  version: number;
  statusCode: string;
  reviewStage: string | null;
  submittedAt: Date | null;
  postingBatchStatusCode: string | null;
  submittedBy: { id: string; username: string; nickname: string | null } | null;
  activity?: { id: string; title: string; startAt: Date; organizationId: string };
}

export interface SettlementReviewListQuery {
  page: number;
  pageSize: number;
  q?: string;
  activityQ?: string;
  activityId?: string;
  statusCode?: string;
  reviewStage?: string;
  organizationId?: string;
  includeDescendants?: boolean;
  dateFrom?: string;
  dateTo?: string;
  expand?: string;
}

export interface SettlementHttpPostingBatchResult {
  id: string;
  settlementVersionId: string;
  statusCode: string;
  preparedCount: number;
  totalCount: number;
  failureCount: number;
  effective: boolean;
  effectiveLabel: string;
  preparedAt: Date | null;
  committedAt: Date | null;
}

type SettlementVersionForDiff = {
  participationIdentityId: string;
  resultCode: string;
  lateFlag: boolean;
  earlyLeaveFlag: boolean;
  exceptionFlagsJson: Prisma.JsonValue | null;
  recognizedServiceHours: Prisma.Decimal;
  recognizedContributionPoints: Prisma.Decimal;
  calculatedServiceHours: Prisma.Decimal;
  calculatedContributionPoints: Prisma.Decimal;
  adjustmentReason: string | null;
};

function hasNonEmptyBlockers(exceptionFlagsJson: Prisma.JsonValue | null): boolean {
  if (exceptionFlagsJson === null || Array.isArray(exceptionFlagsJson)) return false;
  if (typeof exceptionFlagsJson !== 'object') return false;
  const blockers = exceptionFlagsJson.blockers;
  return Array.isArray(blockers) && blockers.length > 0;
}

/**
 * HTTP body 的键序不是业务语义；同一个 operationKey 的重试必须得到同一 requestHash。
 * 本批所有输入仅含 string / integer / boolean / null / object，正好落在既有
 * `canonicalize` 的受限值域内。数组若未来进入此处，仍按数组顺序保留其业务语义。
 */
export function buildActivitySettlementRequestHash(
  action: string,
  payload: Record<string, unknown>,
): string {
  return createHash('sha256')
    .update(canonicalize({ action, ...payload }), 'utf8')
    .digest('hex');
}

@Injectable()
export class ActivitySettlementHttpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly rbac: RbacService,
    private readonly drafts: SettlementDraftDispatchService,
    private readonly draftItems: SettlementDraftService,
    private readonly submitter: SettlementSubmitService,
    private readonly reviews: SettlementReviewService,
    private readonly closure: ActivityClosureService,
    private readonly participationTime: ParticipationTimeTruthQueryService,
    private readonly identities: AppIdentityResolver,
    private readonly responsibility: ActivityResponsibilityPolicy,
    @Optional() private readonly contributions?: ActivityContributionSettlementQueryService,
    @Optional() private readonly timeQueries?: ActivityTimeSettlementQueryService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async generate(
    activityId: string,
    operationKey: string,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<SettlementHttpGenerateResult> {
    await this.assertCanActivity(currentUser, ACTIVITY_SETTLEMENT_ACTION.generate, activityId);
    const result = await this.drafts.generate(
      {
        activityId,
        operationKey,
        requestHash: this.requestHash('settlement-generate', { activityId, operationKey }),
      },
      currentUser,
      auditMeta,
    );
    if (result.outcome === 'job') {
      return {
        outcome: 'job',
        activityId,
        settlementRunId: null,
        settlementVersionId: null,
        settlementVersion: null,
        personCount: null,
        sessionParticipationCount: null,
        jobId: result.jobId,
        statusCode: result.statusCode,
        total: result.total,
        replayed: result.replayed,
      };
    }
    const draft = await this.prisma.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: result.settlementVersionId },
      select: { version: true },
    });
    return {
      outcome: 'draft',
      activityId,
      settlementRunId: result.settlementRunId,
      settlementVersionId: result.settlementVersionId,
      settlementVersion: draft.version,
      personCount: result.personCount,
      sessionParticipationCount: result.sessionParticipationCount,
      jobId: null,
      statusCode: null,
      total: null,
      replayed: result.replayed,
    };
  }

  async workbench(
    activityId: string,
    currentUser: CurrentUserPayload,
  ): Promise<SettlementHttpWorkbenchResult> {
    // 读面沿 generate 的既有责任人可见范围：owner 与 attendance collaborator 都能看
    // 工作台；单独的 update-draft 码只守 PATCH，不把读面意外缩成新权限的副作用。
    await this.assertCanActivity(currentUser, ACTIVITY_SETTLEMENT_ACTION.generate, activityId);
    const activity = await this.prisma.activity.findFirst({
      where: { id: activityId, deletedAt: null },
      select: {
        statusCode: true,
        endAt: true,
        responsibilityAssignments: {
          where: { memberId: currentUser.memberId ?? '', status: 'active' },
          take: 1,
          select: {
            responsibilityType: true,
            canManageAttendance: true,
            canManageRegistrations: true,
          },
        },
        workflowRevision: true,
        evidenceState: { select: { evidenceRevision: true, populationRevision: true } },
        settlementRun: {
          select: {
            id: true,
            statusCode: true,
            currentDraftVersion: true,
            currentSubmittedVersion: true,
            currentPostedVersion: true,
            currentClosureRevision: true,
          },
        },
      },
    });
    if (activity === null) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);

    const [seal, closure] = await Promise.all([
      this.prisma.evidenceSeal.findFirst({
        where: { activityId, statusCode: 'active' },
        orderBy: { sealRevision: 'desc' },
        select: {
          id: true,
          sealRevision: true,
          statusCode: true,
          evidenceRevision: true,
          populationRevision: true,
          workflowRevision: true,
          manualReviewPendingCount: true,
        },
      }),
      this.prisma.activitySettlementClosureRevision.findFirst({
        where: { activityId, statusCode: 'active' },
        orderBy: { revision: 'desc' },
        select: {
          id: true,
          revision: true,
          statusCode: true,
          settlementVersionId: true,
          postingBatchId: true,
          closedAt: true,
        },
      }),
    ]);
    const versions =
      activity.settlementRun === null
        ? []
        : await this.prisma.attendanceSettlementVersion.findMany({
            where: { settlementRunId: activity.settlementRun.id },
            select: {
              id: true,
              version: true,
              statusCode: true,
              evidenceSealId: true,
              evidenceRevision: true,
              populationRevision: true,
              workflowRevision: true,
              submittedAt: true,
              contributionRegimeCode: true,
              contentHash: true,
              returnFromStage: true,
            },
          });
    const versionAt = (version: number | null | undefined) =>
      version === null || version === undefined
        ? null
        : (versions.find((item) => item.version === version) ?? null);
    const draft = versionAt(activity.settlementRun?.currentDraftVersion);
    const submitted = versionAt(activity.settlementRun?.currentSubmittedVersion);
    const posted = versionAt(activity.settlementRun?.currentPostedVersion);
    const status = activity.settlementRun?.statusCode ?? 'not_started';
    const postingBatch =
      posted !== null && (status === 'posted' || status === 'closed')
        ? await this.prisma.ledgerPostingBatch.findFirst({
            where: { settlementVersionId: posted.id, statusCode: 'committed' },
            orderBy: { batchRevision: 'desc' },
            select: { id: true },
          })
        : null;
    const gaps: SettlementHttpGap[] = [];
    const sealIsStale =
      seal !== null &&
      (seal.evidenceRevision !== (activity.evidenceState?.evidenceRevision ?? 0) ||
        seal.populationRevision !== (activity.evidenceState?.populationRevision ?? 0) ||
        seal.workflowRevision !== activity.workflowRevision);

    const mayReopen =
      !closure &&
      !posted &&
      (status === 'not_started' || status === 'drafting') &&
      (!submitted || (submitted.statusCode === 'returned' && !!submitted.returnFromStage)) &&
      (activity.statusCode === 'terminated' ||
        (activity.statusCode === 'published' && activity.endAt < new Date()));
    if (activity.settlementRun === null) {
      gaps.push({ gapCode: 'settlement_run_missing', count: 1 });
    }
    if (seal === null) {
      gaps.push({ gapCode: 'evidence_seal_missing', count: 1 });
    } else if (sealIsStale) {
      gaps.push({ gapCode: 'evidence_seal_stale', count: 1 });
    } else if (seal.manualReviewPendingCount > 0) {
      gaps.push({ gapCode: 'manual_review_pending', count: seal.manualReviewPendingCount });
    }
    if (draft === null) {
      gaps.push({ gapCode: 'draft_missing', count: 1 });
      if (!seal && mayReopen) {
        // Match the seal command. An imported arrival without a departure
        // requires checkout, not a second attendance record.
        const count = await this.prisma.participantServiceSegmentRevision.count({
          where: {
            identity: { activityId },
            statusCode: { not: 'superseded' },
            resultCode: { notIn: ['voided', 'replaced'] },
            checkOutAt: null,
          },
        });
        if (count) gaps.push({ gapCode: 'open_segment', count });
      }
    } else {
      if (
        seal !== null &&
        (sealIsStale ||
          draft.evidenceSealId !== seal.id ||
          draft.evidenceRevision !== seal.evidenceRevision ||
          draft.populationRevision !== seal.populationRevision ||
          draft.workflowRevision !== seal.workflowRevision)
      ) {
        gaps.push({ gapCode: 'draft_version_stale', count: 1 });
      }
      const [pendingResultCount, openSegmentCount, resultRows] = await Promise.all([
        this.prisma.activityParticipationIdentity.count({
          where: {
            activityId,
            populationIncluded: true,
            settlementResultRevisions: { none: { settlementVersionId: draft.id } },
          },
        }),
        this.prisma.participantServiceSegmentRevision.count({
          where: {
            identity: { activityId, populationIncluded: true },
            statusCode: { not: 'superseded' },
            checkOutAt: null,
          },
        }),
        this.prisma.participantSettlementResultRevision.findMany({
          where: { settlementVersionId: draft.id },
          select: { exceptionFlagsJson: true },
        }),
      ]);
      if (pendingResultCount > 0) {
        gaps.push({ gapCode: 'pending_result', count: pendingResultCount });
      }
      if (openSegmentCount > 0) {
        gaps.push({ gapCode: 'open_segment', count: openSegmentCount });
      }
      const missingRuleCount = resultRows.filter((row) =>
        hasNonEmptyBlockers(row.exceptionFlagsJson),
      ).length;
      if (missingRuleCount > 0) {
        gaps.push({ gapCode: 'missing_contribution_rule', count: missingRuleCount });
      }
    }

    const reviewed = ['pending_first_review', 'pending_final_review', 'posting'].includes(status)
      ? submitted
      : ['posted', 'closed', 'correction_open'].includes(status)
        ? posted
        : null;
    const contributionProof =
      reviewed?.contributionRegimeCode === 'policy_v1'
        ? this.contributions
          ? await this.contributions.readSummaryInTx(this.prisma, reviewed.id)
          : presentContributionProof(null, [])
        : draft?.contributionRegimeCode === 'policy_v1'
          ? this.contributions && this.timeQueries
            ? await this.timeQueries.readDraftContributionSummaryInTx(
                this.prisma,
                activityId,
                draft.id,
                draft.contentHash,
              )
            : presentContributionProof(null, [])
          : undefined;
    if (submitted?.statusCode === 'returned' && submitted.returnFromStage === null) {
      gaps.push({ gapCode: 'posting_preparation_failed', count: 1 });
    }
    if (
      posted !== null &&
      this.config?.get<HumanCorrectionRuntimeConfig>('app.humanCorrectionBackground')?.mode ===
        'off'
    ) {
      gaps.push({ gapCode: 'human_correction_background_disabled', count: 1 });
    }
    if (contributionProof?.pending) gaps.push({ gapCode: 'contribution_pending', count: 1 });
    const can = (action: string) =>
      this.authz.can(currentUser, action, { type: 'activity', id: activityId });
    const mine = activity.responsibilityAssignments[0];
    const run = activity.settlementRun;
    const ownerCanSubmit = !!(
      run &&
      submitted &&
      currentUser.memberId &&
      status === 'pending_first_review' &&
      submitted.statusCode === 'submitted' &&
      mine?.responsibilityType === 'owner' &&
      mine.canManageAttendance &&
      submitted.contributionRegimeCode === 'legacy' &&
      !sealIsStale &&
      seal &&
      submitted.evidenceSealId === seal.id &&
      !closure &&
      !posted &&
      (await can(ACTIVITY_SETTLEMENT_ACTION.submit))
    );
    const ordinary =
      ownerCanSubmit &&
      run &&
      submitted &&
      currentUser.memberId &&
      (await canWithdrawOrdinary(
        this.prisma,
        activityId,
        run.id,
        submitted.id,
        currentUser.memberId,
      ));
    const receipt =
      run && status === 'drafting' && submitted?.statusCode === 'voided'
        ? await this.prisma.attendanceSettlementWithdrawalReceipt.findFirst({
            where: {
              activityId,
              settlementRunId: run.id,
              settlementVersionId: submitted.id,
              settlementRun: { statusCode: 'drafting', currentSubmittedVersion: submitted.version },
            },
            select: { settlementVersionId: true },
          })
        : null;
    const withdrawal = withdrawalProjection({
      status,
      submitted,
      ownerCanSubmit,
      source: ordinary ? 'ordinary' : 'unknown',
      receiptVersionId: receipt?.settlementVersionId ?? null,
    });
    const readyToPrepare = mine && this.draftItems.canEditDraftItems() && !seal && mayReopen;
    if (!seal && mayReopen) {
      const count = await countUnrecordedWalkIns(this.prisma, activityId);
      if (count) gaps.push({ gapCode: 'onsite_times_missing', count });
    }
    const attendancePreparation = readyToPrepare
      ? {
          canReadRoster:
            mine.canManageAttendance && (await can(ACTIVITY_SETTLEMENT_ACTION.attendanceRead)),
          canAddOnsiteParticipation:
            mine.canManageRegistrations &&
            (await can('activity-registration.read.record')) &&
            (await can('activity-registration.create.record')) &&
            (await offersOnsiteParticipation(this.prisma, activityId, readyToPrepare)),
        }
      : undefined;
    const canEditDraftItems =
      status === 'drafting' &&
      !!draft &&
      !!seal &&
      !gaps.some(({ gapCode }) => gapCode === 'draft_version_stale') &&
      !sealIsStale &&
      this.draftItems.canEditDraftItems(draft.contributionRegimeCode) &&
      (await can(ACTIVITY_SETTLEMENT_ACTION.updateDraft));
    const draftGenerationJob =
      seal && !sealIsStale && (status === 'not_started' || status === 'drafting')
        ? await this.drafts.currentGenerationJob(activityId, seal.id)
        : null;
    return {
      activityId,
      activityStatusCode: activity.statusCode,
      canUnlockAttendance:
        !!seal &&
        mayReopen &&
        mine?.responsibilityType === 'owner' &&
        this.draftItems.canEditDraftItems() &&
        !(await attendanceFinalityBarrier(this.prisma, activityId)),
      ...withdrawal,
      attendancePreparation,
      canEditDraftItems,
      ...(draftGenerationJob ? { draftGenerationJob } : {}),
      run: activity.settlementRun,
      seal,
      draft: draft === null ? null : this.toVersionPointer(draft),
      submitted: submitted === null ? null : this.toVersionPointer(submitted),
      posted:
        posted === null
          ? null
          : { ...this.toVersionPointer(posted), postingBatchId: postingBatch?.id ?? null },
      closure,
      gaps,
      ...(contributionProof ? { contributionProof } : {}),
    };
  }

  async items(
    activityId: string,
    query: SettlementHttpItemsQuery,
    currentUser: CurrentUserPayload,
  ): Promise<SettlementHttpItemsResult> {
    await this.assertCanActivity(currentUser, ACTIVITY_SETTLEMENT_ACTION.generate, activityId);
    return this.prisma.$transaction((tx) => this.readItemsInTx(tx, activityId, query), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }

  private async readItemsInTx(
    tx: Prisma.TransactionClient,
    activityId: string,
    query: SettlementHttpItemsQuery,
  ): Promise<SettlementHttpItemsResult> {
    const activity = await tx.activity.findFirst({
      where: { id: activityId, deletedAt: null },
      select: {
        settlementRun: {
          select: {
            id: true,
            statusCode: true,
            currentDraftVersion: true,
            currentSubmittedVersion: true,
            currentPostedVersion: true,
          },
        },
      },
    });
    if (activity === null) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const run = activity.settlementRun;
    const posted = !!run && ['posted', 'closed', 'correction_open'].includes(run.statusCode);
    const submitted =
      !!run && ['pending_first_review', 'pending_final_review', 'posting'].includes(run.statusCode);
    const version = posted
      ? run?.currentPostedVersion
      : submitted
        ? run?.currentSubmittedVersion
        : run?.currentDraftVersion;
    if (!run || version == null) {
      return { items: [], total: 0, page: query.page, pageSize: query.pageSize };
    }
    const selected = await tx.attendanceSettlementVersion.findFirst({
      where: {
        settlementRunId: run.id,
        version,
        statusCode:
          posted || run.statusCode === 'posting' ? 'approved' : submitted ? 'submitted' : 'draft',
      },
      select: { id: true, contributionRegimeCode: true, contentHash: true },
    });
    if (selected === null) {
      return { items: [], total: 0, page: query.page, pageSize: query.pageSize };
    }

    const where: Prisma.ActivityParticipationIdentityWhereInput = {
      activityId,
      populationIncluded: true,
    };
    if (query.session !== undefined) where.sessionId = query.session;
    if (query.result !== undefined) {
      where.settlementResultRevisions = {
        some: { settlementVersionId: selected.id, resultCode: query.result },
      };
    }
    if (query.q !== undefined && query.q.length > 0) {
      where.member = {
        OR: [
          { memberNo: { contains: query.q, mode: 'insensitive' } },
          { realName: { contains: query.q, mode: 'insensitive' } },
        ],
      };
    }

    const [rows, total] = await Promise.all([
      tx.activityParticipationIdentity.findMany({
        where,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        orderBy: [
          { session: { sortOrder: 'asc' } },
          { member: { memberNo: 'asc' } },
          { id: 'asc' },
        ],
        select: {
          id: true,
          session: { select: { id: true, code: true, name: true, startAt: true, endAt: true } },
          member: { select: { id: true, memberNo: true, realName: true, nickname: true } },
          serviceSegmentRevisions: {
            where: {
              statusCode: { in: ['draft', 'committed'] },
              resultCode: 'valid',
              checkOutAt: { not: null },
            },
            select: { checkInAt: true, checkOutAt: true },
          },
          settlementResultRevisions: {
            where: { settlementVersionId: selected.id },
            select: {
              resultCode: true,
              recognizedServiceHours: true,
              recognizedContributionPoints: true,
              calculatedServiceHours: true,
              calculatedContributionPoints: true,
              adjustmentReason: true,
              lateFlag: true,
              earlyLeaveFlag: true,
            },
          },
        },
      }),
      tx.activityParticipationIdentity.count({ where }),
    ]);

    // Only a current prepared policy can suggest a draft score. Before it is
    // ready expose null for missing suggestions and preserve an explicit 0.
    const nativeDraft = !posted && !submitted && selected.contributionRegimeCode === 'policy_v1';
    const proof =
      nativeDraft && this.timeQueries
        ? await this.timeQueries.readDraftContributionSummaryInTx(
            tx,
            activityId,
            selected.id,
            selected.contentHash,
          )
        : null;
    const ready = proof && !proof.pending ? proof.revisionId : null;
    const suggestions = new Map(
      ready
        ? (
            await tx.participantContributionEvaluation.groupBy({
              by: ['participationIdentityId'],
              where: {
                contributionRevisionId: ready,
                settlementVersionId: selected.id,
                participationIdentityId: { in: rows.map((row) => row.id) },
              },
              _sum: { calculatedPoints: true },
            })
          ).map((entry) => [
            entry.participationIdentityId,
            entry._sum.calculatedPoints?.toNumber() ?? 0,
          ])
        : [],
    );
    const seconds = posted
      ? await this.participationTime.readOfficialSecondsByIdentityInTx(tx, activityId, rows)
      : null;
    return {
      items: rows.map((row) => {
        const result = row.settlementResultRevisions[0] ?? null;
        const validSegments = row.serviceSegmentRevisions ?? [];
        const evidenceHoursLimit = validSegments.length
          ? validSegments
              .reduce(
                (sum, s) => sum.plus(closedSpanHours(s.checkInAt, s.checkOutAt!)),
                new Prisma.Decimal(0),
              )
              .toNumber()
          : null;

        const pendingPoints = nativeDraft && result?.resultCode === 'present';
        const calculated = pendingPoints
          ? ready
            ? (suggestions.get(row.id) ?? 0)
            : null
          : (result?.calculatedContributionPoints.toNumber() ?? null);
        return {
          ...(!posted && !submitted && row.serviceSegmentRevisions ? { evidenceHoursLimit } : {}),
          identityId: row.id,
          decisionCode: result === null ? 'pending' : 'determined',
          session: row.session,
          // issue #1048 T1:`label` 由后端拼装,Prisma 行里没有。
          member: { id: row.member.id, ...toMemberLabelFields(row.member) },
          resultCode: result?.resultCode ?? null,
          // 已入账以有效秒数换算，不逐行先舍入。草稿仍显示人工认定值，历史快照与贡献不变。
          recognizedServiceHours:
            result === null
              ? null
              : seconds
                ? (seconds.get(row.id) ?? 0) / 3600
                : result.recognizedServiceHours.toNumber(),
          recognizedContributionPoints:
            pendingPoints && result.adjustmentReason === null
              ? calculated
              : (result?.recognizedContributionPoints.toNumber() ?? null),
          calculatedServiceHours: result?.calculatedServiceHours.toNumber() ?? null,
          calculatedContributionPoints: calculated,
          adjustmentReason: result?.adjustmentReason ?? null,
          lateFlag: result?.lateFlag ?? null,
          earlyLeaveFlag: result?.earlyLeaveFlag ?? null,
        };
      }),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async updateDraftItems(input: SettlementBatchUpdateInput, currentUser: CurrentUserPayload) {
    const action = ACTIVITY_SETTLEMENT_ACTION.updateDraft;
    await this.assertCanActivity(currentUser, action, input.activityId);
    const rows = await this.draftItems.updateItems(input, (tx) =>
      this.recheckAppWriter(tx, currentUser, action, input.activityId),
    );
    return {
      items: rows.map(({ participationIdentityId, ...row }) => ({
        ...row,
        identityId: participationIdentityId,
      })),
    };
  }

  async updateDraftItem(
    input: SettlementDraftItemUpdateInput,
    currentUser: CurrentUserPayload,
  ): Promise<SettlementDraftItemUpdateResult & { identityId: string }> {
    await this.assertCanActivity(
      currentUser,
      ACTIVITY_SETTLEMENT_ACTION.updateDraft,
      input.activityId,
    );
    const result = await this.draftItems.updateItem(input, (tx) =>
      this.recheckAppWriter(
        tx,
        currentUser,
        ACTIVITY_SETTLEMENT_ACTION.updateDraft,
        input.activityId,
      ),
    );
    return { ...result, identityId: result.participationIdentityId };
  }

  async versionDetail(
    activityId: string,
    versionId: string,
    currentUser: CurrentUserPayload,
    includeDraftConfirmation = false,
  ): Promise<SettlementHttpVersionDetailResult> {
    await this.assertCanActivity(currentUser, ACTIVITY_SETTLEMENT_ACTION.generate, activityId);
    if (includeDraftConfirmation === true) {
      return this.prisma.$transaction(
        async (tx) => {
          const actor = await this.recheckAppWriter(
            tx,
            currentUser,
            ACTIVITY_SETTLEMENT_ACTION.generate,
            activityId,
          );
          await this.responsibility.assertOwner(tx, activityId, actor);
          const detail = await this.loadVersionDetail(activityId, versionId, tx);
          const confirmation = await readSettlementConfirmation(tx, activityId, versionId);
          return confirmation ? { ...detail, draftConfirmation: confirmation } : detail;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    }
    return await this.loadVersionDetail(activityId, versionId);
  }

  /** 不带鉴权的 immutable projection；所有公开调用者必须先完成自己的 resource 判权。 */
  private async loadVersionDetail(
    activityId: string,
    versionId: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<SettlementHttpVersionDetailResult> {
    const version = await client.attendanceSettlementVersion.findFirst({
      where: {
        id: versionId,
        settlementRun: { activityId, activity: { deletedAt: null } },
      },
      select: {
        id: true,
        version: true,
        statusCode: true,
        evidenceSealId: true,
        evidenceRevision: true,
        populationRevision: true,
        workflowRevision: true,
        contentHash: true,
        contributionRegimeCode: true,
        personCount: true,
        sessionParticipationCount: true,
        serviceSegmentCount: true,
        submittedAt: true,
        priorVersionId: true,
        returnFromStage: true,
        returnReason: true,
        resultRevisions: {
          select: {
            participationIdentityId: true,
            resultCode: true,
            lateFlag: true,
            earlyLeaveFlag: true,
            exceptionFlagsJson: true,
            recognizedServiceHours: true,
            recognizedContributionPoints: true,
            calculatedServiceHours: true,
            calculatedContributionPoints: true,
            adjustmentReason: true,
          },
        },
      },
    });
    if (version === null) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const [priorRows, sealRevisions] = await Promise.all([
      version.priorVersionId === null
        ? Promise.resolve([] as SettlementVersionForDiff[])
        : client.participantSettlementResultRevision.findMany({
            where: { settlementVersionId: version.priorVersionId },
            select: {
              participationIdentityId: true,
              resultCode: true,
              lateFlag: true,
              earlyLeaveFlag: true,
              exceptionFlagsJson: true,
              recognizedServiceHours: true,
              recognizedContributionPoints: true,
              calculatedServiceHours: true,
              calculatedContributionPoints: true,
              adjustmentReason: true,
            },
          }),
      client.evidenceSeal.findMany({
        where: { activityId },
        orderBy: { sealRevision: 'asc' },
        select: {
          id: true,
          sealRevision: true,
          statusCode: true,
          evidenceRevision: true,
          populationRevision: true,
          workflowRevision: true,
          manualReviewPendingCount: true,
          sealedAt: true,
        },
      }),
    ]);

    return {
      ...(version.contributionRegimeCode === 'policy_v1'
        ? {
            contributionProof:
              version.statusCode === 'draft'
                ? this.contributions && this.timeQueries
                  ? await this.timeQueries.readDraftContributionSummaryInTx(
                      client,
                      activityId,
                      version.id,
                      version.contentHash,
                    )
                  : presentContributionProof(null, [])
                : this.contributions
                  ? await this.contributions.readSummaryInTx(client, version.id, undefined)
                  : presentContributionProof(null, []),
          }
        : {}),
      version: {
        ...this.toVersionPointer(version),
        contentHash: version.contentHash,
        evidenceRevision: version.evidenceRevision,
        populationRevision: version.populationRevision,
        workflowRevision: version.workflowRevision,
        personCount: version.personCount,
        sessionParticipationCount: version.sessionParticipationCount,
        serviceSegmentCount: version.serviceSegmentCount,
        priorVersionId: version.priorVersionId,
        returnFromStage: version.returnFromStage,
        returnReason: version.returnReason,
      },
      diff: this.diffVersionResults(version.priorVersionId, priorRows, version.resultRevisions),
      sealRevisions,
    };
  }

  /** 跨活动审核工作台：授权范围沿既有 attendance.read.sheet 的组织 scope 下推。 */
  async reviewWorkbench(
    query: SettlementReviewListQuery,
    currentUser: CurrentUserPayload,
  ): Promise<PageResultDto<SettlementHttpReviewListItem>> {
    const scope = await this.authz.getVisibleOrganizationScope(
      currentUser,
      ACTIVITY_SETTLEMENT_ACTION.attendanceRead,
    );
    if (!scope.hasPermission) throw new BizException(BizCode.RBAC_FORBIDDEN);

    const dateFrom = query.dateFrom === undefined ? undefined : new Date(query.dateFrom);
    const dateTo = query.dateTo === undefined ? undefined : new Date(query.dateTo);
    if (
      (dateFrom && !Number.isFinite(dateFrom.getTime())) ||
      (dateTo && !Number.isFinite(dateTo.getTime())) ||
      (dateFrom && dateTo && dateFrom > dateTo)
    )
      throw new BizException(BizCode.BAD_REQUEST);

    let visibleOrganizationIds = scope.global ? undefined : scope.organizationIds;
    if (query.organizationId !== undefined) {
      const requested = query.includeDescendants
        ? [
            query.organizationId,
            ...(
              await this.prisma.organizationClosure.findMany({
                where: { ancestorId: query.organizationId },
                select: { descendantId: true },
              })
            ).map((row) => row.descendantId),
          ]
        : [query.organizationId];
      visibleOrganizationIds = scope.global
        ? [...new Set(requested)]
        : scope.organizationIds.filter((id) => requested.includes(id));
    }
    const where: Prisma.AttendanceSettlementVersionWhereInput = {
      // draft 是负责人可变工作区，审核根只列 immutable submit/review/posting 历史。
      statusCode: { not: 'draft' },
      AND: [
        ...(query.statusCode === undefined ? [] : [{ statusCode: query.statusCode }]),
        ...(query.reviewStage === undefined
          ? []
          : [
              {
                statusCode: 'submitted',
                reviewActions:
                  query.reviewStage === 'final'
                    ? { some: { stageCode: 'first', actionCode: 'approve' } }
                    : { none: { stageCode: 'first', actionCode: 'approve' } },
              },
            ]),
      ],
      ...(dateFrom || dateTo ? { submittedAt: { gte: dateFrom, lte: dateTo } } : {}),
      ...(query.q
        ? {
            OR: [
              {
                settlementRun: { activity: { title: { contains: query.q, mode: 'insensitive' } } },
              },
              { createdBy: { username: { contains: query.q, mode: 'insensitive' } } },
              { createdBy: { nickname: { contains: query.q, mode: 'insensitive' } } },
            ],
          }
        : {}),
      settlementRun: {
        activity: {
          deletedAt: null,
          ...(query.activityId === undefined ? {} : { id: query.activityId }),
          ...(query.activityQ ? { title: { contains: query.activityQ, mode: 'insensitive' } } : {}),
          ...(visibleOrganizationIds === undefined
            ? {}
            : { organizationId: { in: visibleOrganizationIds } }),
        },
      },
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceSettlementVersion.findMany({
        where,
        select: {
          id: true,
          version: true,
          statusCode: true,
          submittedAt: true,
          createdBy: { select: { id: true, username: true, nickname: true } },
          reviewActions: {
            where: { stageCode: 'first', actionCode: 'approve' },
            select: { id: true },
            take: 1,
          },
          settlementRun: {
            select: {
              activity: { select: { id: true, title: true, startAt: true, organizationId: true } },
            },
          },
          postingBatches: {
            select: { statusCode: true },
            orderBy: { batchRevision: 'desc' },
            take: 1,
          },
        },
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.attendanceSettlementVersion.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        settlementVersionId: row.id,
        activityId: row.settlementRun.activity.id,
        activityTitle: row.settlementRun.activity.title,
        version: row.version,
        statusCode: row.statusCode,
        reviewStage:
          row.statusCode === 'submitted'
            ? row.reviewActions.length > 0
              ? 'final'
              : 'first'
            : null,
        submittedAt: row.submittedAt,
        postingBatchStatusCode: row.postingBatches[0]?.statusCode ?? null,
        submittedBy: row.createdBy,
        ...(query.expand === 'activity' ? { activity: row.settlementRun.activity } : {}),
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** 审核详情使用考勤读码，不复用负责人工作台的 generate 写码。 */
  async reviewDetail(
    settlementVersionId: string,
    currentUser: CurrentUserPayload,
  ): Promise<SettlementHttpReviewDetailResult> {
    const activityId = await this.resolveReviewActivityId(settlementVersionId);
    await this.assertCanActivity(
      currentUser,
      ACTIVITY_SETTLEMENT_ACTION.attendanceRead,
      activityId,
    );
    const [detail, gaps, firstReviewerUserId] = await Promise.all([
      this.loadVersionDetail(activityId, settlementVersionId),
      this.readReviewGaps(activityId),
      readSettlementFirstReviewerUserId(this.prisma, settlementVersionId),
    ]);
    return { ...detail, gaps, isCurrentUserFirstReviewer: firstReviewerUserId === currentUser.id };
  }

  /** 批次进度是事实投影；只有 committed 才能标为已正式生效。 */
  async postingBatch(
    settlementVersionId: string,
    currentUser: CurrentUserPayload,
  ): Promise<SettlementHttpPostingBatchResult> {
    const activityId = await this.resolveReviewActivityId(settlementVersionId);
    await this.assertCanActivity(
      currentUser,
      ACTIVITY_SETTLEMENT_ACTION.attendanceRead,
      activityId,
    );
    const batch = await this.prisma.ledgerPostingBatch.findFirst({
      where: { settlementVersionId },
      orderBy: { batchRevision: 'desc' },
      select: {
        id: true,
        settlementVersionId: true,
        statusCode: true,
        preparedCount: true,
        totalCount: true,
        failureCount: true,
        preparedAt: true,
        committedAt: true,
      },
    });
    if (batch === null) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const effective = batch.statusCode === 'committed';
    return {
      ...batch,
      effective,
      effectiveLabel: effective ? '已正式生效' : '尚未正式生效',
    };
  }

  async withdraw(
    activityId: string,
    settlementVersionId: string,
    command: WithdrawalCommand,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    const action = ACTIVITY_SETTLEMENT_ACTION.submit;
    await this.assertCanActivity(currentUser, action, activityId);
    await this.responsibility.assertOwner(this.prisma, activityId, currentUser);
    const requestHash = this.requestHash('settlement-withdraw', {
      ...command,
      activityId,
      settlementVersionId,
      actorUserId: currentUser.id,
      memberId: currentUser.memberId,
    });
    return this.submitter.withdraw(
      { ...command, activityId, settlementVersionId, requestHash },
      auditMeta,
      async (tx) => {
        const actor = await this.recheckAppWriter(tx, currentUser, action, activityId);
        if (
          !actor.memberId ||
          !(await tx.activityResponsibilityAssignment.findFirst({
            where: {
              activityId,
              memberId: actor.memberId,
              status: 'active',
              responsibilityType: 'owner',
              canManageAttendance: true,
            },
            select: { id: true },
          }))
        )
          throw new BizException(BizCode.RBAC_FORBIDDEN);
        return actor;
      },
    );
  }

  async resubmit(
    activityId: string,
    returnedVersionId: string,
    command: SettlementHttpSubmitCommand,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<SettlementHttpSubmitResult> {
    await this.assertCanActivity(currentUser, ACTIVITY_SETTLEMENT_ACTION.submit, activityId);
    await this.responsibility.assertOwner(this.prisma, activityId, currentUser);
    const returned = await this.prisma.attendanceSettlementVersion.findFirst({
      where: {
        id: returnedVersionId,
        settlementRun: { activityId, activity: { deletedAt: null } },
      },
      select: { statusCode: true },
    });
    if (returned === null) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    if (returned.statusCode !== 'returned') {
      throw new BizException(BizCode.SETTLEMENT_RESUBMIT_VERSION_NOT_RETURNED);
    }
    return this.submitAfterAccessCheck(
      activityId,
      command,
      currentUser,
      auditMeta,
      returnedVersionId,
    );
  }

  async submit(
    activityId: string,
    command: SettlementHttpSubmitCommand,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<SettlementHttpSubmitResult> {
    await this.assertCanActivity(currentUser, ACTIVITY_SETTLEMENT_ACTION.submit, activityId);
    await this.responsibility.assertOwner(this.prisma, activityId, currentUser);
    return this.submitAfterAccessCheck(activityId, command, currentUser, auditMeta, null);
  }

  private async submitAfterAccessCheck(
    activityId: string,
    command: SettlementHttpSubmitCommand,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    expectedReturnedVersionId: string | null,
  ): Promise<SettlementHttpSubmitResult> {
    const result = await this.submitter.submit(
      {
        activityId,
        operationKey: command.operationKey,
        requestHash: this.requestHash('settlement-submit', { activityId, ...command }),
        expectedReturnedVersionId,
        expectedDraftVersion: command.expectedDraftVersion,
        expectedEvidenceSealId: command.evidenceSealId,
        ...(command.expectedDraftHash === undefined
          ? {}
          : { expectedDraftHash: command.expectedDraftHash }),
      },
      currentUser,
      auditMeta,
      async (tx) => {
        // 交接后原负责人可能仍是考勤协办。两把锁后、读取旧回执前再核本场负责人。
        const actor = await this.recheckAppWriter(
          tx,
          currentUser,
          ACTIVITY_SETTLEMENT_ACTION.submit,
          activityId,
        );
        await this.responsibility.assertOwner(tx, activityId, actor);
        return actor;
      },
    );
    const version = await this.prisma.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: result.settlementVersionId },
      select: { evidenceRevision: true, populationRevision: true, workflowRevision: true },
    });
    return {
      ...result,
      evidenceRevision: version.evidenceRevision,
      populationRevision: version.populationRevision,
      workflowRevision: version.workflowRevision,
    };
  }

  async review(
    settlementVersionId: string,
    stageCode: SettlementReviewStage,
    actionCode: SettlementReviewActionCode,
    command: SettlementHttpReviewCommand,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ) {
    const activityId = await this.resolveReviewActivityId(settlementVersionId);
    await this.assertCanSettlementReview(
      currentUser,
      stageCode === 'first'
        ? ACTIVITY_SETTLEMENT_ACTION.firstReview
        : ACTIVITY_SETTLEMENT_ACTION.finalReview,
      settlementVersionId,
    );
    const input = {
      activityId,
      actionCode,
      operationKey: command.operationKey,
      requestHash: this.requestHash(`settlement-${stageCode}-${actionCode}`, {
        activityId,
        settlementVersionId,
        operationKey: command.operationKey,
        expectation: command.expectation,
        ...(command.contributionChanges
          ? {
              contributionChanges: command.contributionChanges.map((change) => ({
                ...change,
                recognizedContributionPoints: change.recognizedContributionPoints.toFixed(2),
              })),
              actorUserId: currentUser.id,
            }
          : {}),
        note: command.note ?? null,
      }),
      note: command.note,
      contributionChanges: command.contributionChanges,
      ...(actionCode === 'return' ? { returnReason: command.note } : {}),
      expectation: command.expectation,
      expectedSettlementVersionId: settlementVersionId,
    };
    const reauthorizeInTx = async (tx: Prisma.TransactionClient, ordinary: boolean) => {
      const actor = await loadActiveUserIdentityInTx(tx, currentUser.id);
      if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
      if (ordinary) {
        if (actor.memberId !== currentUser.memberId) throw new BizException(BizCode.RBAC_FORBIDDEN);
        await assertAttendanceReviewerInTx(
          tx,
          actor,
          this.config?.get<string | null>('app.attendance.reviewOrganizationId'),
        );
      }
      // 普通两审只认本人实际授权。按同一账号、队员和版本判权，去掉超管自动放行，
      // 保留组织、单场及单版本的原始范围判定。审核记录与审计仍使用真实身份。
      await this.assertCanSettlementReview(
        ordinary && actor.role === Role.SUPER_ADMIN ? { ...actor, role: Role.USER } : actor,
        stageCode === 'first'
          ? ACTIVITY_SETTLEMENT_ACTION.firstReview
          : ACTIVITY_SETTLEMENT_ACTION.finalReview,
        settlementVersionId,
        tx,
      );
      return actor;
    };
    return stageCode === 'first'
      ? await this.reviews.firstReview(input, currentUser, auditMeta, reauthorizeInTx)
      : await this.reviews.finalReview(input, currentUser, auditMeta, reauthorizeInTx);
  }

  async close(
    activityId: string,
    command: SettlementHttpCloseCommand,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<SettlementHttpCloseResult> {
    await this.assertCanActivity(currentUser, ACTIVITY_SETTLEMENT_ACTION.close, activityId);
    const outcome = await this.closure.close(
      activityId,
      {
        operationKey: command.operationKey,
        requestHash: this.requestHash('settlement-close', { activityId, ...command }),
        expectedSettlementVersionId: command.expectedSettlementVersionId,
        expectedPostingBatchId: command.expectedPostingBatchId,
      },
      currentUser,
      auditMeta,
    );
    if (outcome.outcome === 'blocked') {
      return {
        outcome: 'blocked',
        activityId,
        settlementRunId: null,
        closureRevisionId: null,
        revision: null,
        settlementVersionId: null,
        postingBatchId: null,
        closedAt: null,
        archiveWaitingUntil: null,
        checks: outcome.checks.map((check) => ({
          gapCode: check.gapCode,
          bizCode: check.bizCode,
          passed: check.passed,
          count: check.count,
        })),
        gaps: outcome.gaps.map((gap) => ({
          gapCode: gap.gapCode,
          bizCode: gap.bizCode,
          message: gap.message,
          count: gap.count,
        })),
        replayed: null,
      };
    }
    const { closure } = outcome;
    return {
      outcome: 'closed',
      activityId,
      settlementRunId: closure.settlementRunId,
      closureRevisionId: closure.closureRevisionId,
      revision: closure.revision,
      settlementVersionId: closure.settlementVersionId,
      postingBatchId: closure.postingBatchId,
      closedAt: closure.closedAt,
      archiveWaitingUntil: closure.archiveWaitingUntil,
      checks: closure.checks.map((check) => ({
        gapCode: check.gapCode,
        bizCode: check.bizCode,
        passed: check.passed,
        count: check.count,
      })),
      gaps: [],
      replayed: closure.replayed,
    };
  }

  private toVersionPointer(version: {
    id: string;
    version: number;
    statusCode: string;
    evidenceSealId: string;
    submittedAt: Date | null;
  }): SettlementHttpVersionPointer {
    return {
      id: version.id,
      version: version.version,
      statusCode: version.statusCode,
      evidenceSealId: version.evidenceSealId,
      submittedAt: version.submittedAt,
    };
  }

  private diffVersionResults(
    priorVersionId: string | null,
    priorRows: SettlementVersionForDiff[],
    currentRows: SettlementVersionForDiff[],
  ): SettlementHttpVersionDetailResult['diff'] {
    const priorByIdentity = new Map(
      priorRows.map((row) => [row.participationIdentityId, this.resultSignature(row)]),
    );
    const currentByIdentity = new Map(
      currentRows.map((row) => [row.participationIdentityId, this.resultSignature(row)]),
    );
    let addedItemCount = 0;
    let changedItemCount = 0;
    for (const [identityId, signature] of currentByIdentity) {
      const prior = priorByIdentity.get(identityId);
      if (prior === undefined) {
        addedItemCount += 1;
      } else if (prior !== signature) {
        changedItemCount += 1;
      }
    }
    let removedItemCount = 0;
    for (const identityId of priorByIdentity.keys()) {
      if (!currentByIdentity.has(identityId)) removedItemCount += 1;
    }
    return { priorVersionId, addedItemCount, removedItemCount, changedItemCount };
  }

  private resultSignature(row: SettlementVersionForDiff): string {
    return JSON.stringify({
      resultCode: row.resultCode,
      lateFlag: row.lateFlag,
      earlyLeaveFlag: row.earlyLeaveFlag,
      exceptionFlagsJson: row.exceptionFlagsJson,
      recognizedServiceHours: row.recognizedServiceHours.toFixed(2),
      recognizedContributionPoints: row.recognizedContributionPoints.toFixed(2),
      calculatedServiceHours: row.calculatedServiceHours.toFixed(2),
      calculatedContributionPoints: row.calculatedContributionPoints.toFixed(2),
      adjustmentReason: row.adjustmentReason,
    });
  }

  /**
   * 审核详情里的缺口与负责人工作台同一套事实口径，但不复用 workbench()：后者的
   * generate 写码是负责人权限，审核读面必须只要求 attendance.read.sheet。
   */
  private async readReviewGaps(activityId: string): Promise<SettlementHttpGap[]> {
    const activity = await this.prisma.activity.findFirst({
      where: { id: activityId, deletedAt: null },
      select: {
        workflowRevision: true,
        evidenceState: { select: { evidenceRevision: true, populationRevision: true } },
        settlementRun: { select: { id: true, currentDraftVersion: true } },
      },
    });
    if (activity === null) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);

    const [seal, draft] = await Promise.all([
      this.prisma.evidenceSeal.findFirst({
        where: { activityId, statusCode: 'active' },
        orderBy: { sealRevision: 'desc' },
        select: {
          id: true,
          evidenceRevision: true,
          populationRevision: true,
          workflowRevision: true,
          manualReviewPendingCount: true,
        },
      }),
      activity.settlementRun?.currentDraftVersion === null ||
      activity.settlementRun?.currentDraftVersion === undefined
        ? Promise.resolve(null)
        : this.prisma.attendanceSettlementVersion.findFirst({
            where: {
              settlementRunId: activity.settlementRun.id,
              version: activity.settlementRun.currentDraftVersion,
            },
            select: {
              id: true,
              evidenceSealId: true,
              evidenceRevision: true,
              populationRevision: true,
              workflowRevision: true,
            },
          }),
    ]);
    const gaps: SettlementHttpGap[] = [];
    if (activity.settlementRun === null) gaps.push({ gapCode: 'settlement_run_missing', count: 1 });
    if (seal === null) {
      gaps.push({ gapCode: 'evidence_seal_missing', count: 1 });
    } else if (seal.manualReviewPendingCount > 0) {
      gaps.push({ gapCode: 'manual_review_pending', count: seal.manualReviewPendingCount });
    }
    if (draft === null) {
      gaps.push({ gapCode: 'draft_missing', count: 1 });
      return gaps;
    }

    const liveEvidenceRevision = activity.evidenceState?.evidenceRevision ?? 0;
    const livePopulationRevision = activity.evidenceState?.populationRevision ?? 0;
    if (
      seal !== null &&
      (draft.evidenceSealId !== seal.id ||
        draft.evidenceRevision !== seal.evidenceRevision ||
        draft.populationRevision !== seal.populationRevision ||
        draft.workflowRevision !== seal.workflowRevision ||
        seal.evidenceRevision !== liveEvidenceRevision ||
        seal.populationRevision !== livePopulationRevision ||
        seal.workflowRevision !== activity.workflowRevision)
    ) {
      gaps.push({ gapCode: 'draft_version_stale', count: 1 });
    }
    const [pendingResultCount, openSegmentCount, resultRows] = await Promise.all([
      this.prisma.activityParticipationIdentity.count({
        where: {
          activityId,
          populationIncluded: true,
          settlementResultRevisions: { none: { settlementVersionId: draft.id } },
        },
      }),
      this.prisma.participantServiceSegmentRevision.count({
        where: {
          identity: { activityId, populationIncluded: true },
          statusCode: { not: 'superseded' },
          checkOutAt: null,
        },
      }),
      this.prisma.participantSettlementResultRevision.findMany({
        where: { settlementVersionId: draft.id },
        select: { exceptionFlagsJson: true },
      }),
    ]);
    if (pendingResultCount > 0) gaps.push({ gapCode: 'pending_result', count: pendingResultCount });
    if (openSegmentCount > 0) gaps.push({ gapCode: 'open_segment', count: openSegmentCount });
    const missingRuleCount = resultRows.filter((row) =>
      hasNonEmptyBlockers(row.exceptionFlagsJson),
    ).length;
    if (missingRuleCount > 0) {
      gaps.push({ gapCode: 'missing_contribution_rule', count: missingRuleCount });
    }
    return gaps;
  }

  private async resolveReviewActivityId(settlementVersionId: string): Promise<string> {
    const version = await this.prisma.attendanceSettlementVersion.findFirst({
      where: {
        id: settlementVersionId,
        settlementRun: { activity: { deletedAt: null } },
      },
      select: { settlementRun: { select: { activityId: true } } },
    });
    // 先解析版本才能取得 service 所需 Activity id；不给未授权调用者暴露版本是否存在。
    if (version === null) throw new BizException(BizCode.RBAC_FORBIDDEN);
    return version.settlementRun.activityId;
  }

  // 等待活动、结算轮次锁时可能发生移交或账号变更。按原操作重新判权，保留合法协办。
  private async recheckAppWriter(
    tx: Prisma.TransactionClient,
    currentUser: CurrentUserPayload,
    action: string,
    activityId: string,
  ): Promise<CurrentUserPayload> {
    const actor = await loadActiveUserIdentityInTx(tx, currentUser.id);
    if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
    if (
      actor.memberId !== currentUser.memberId ||
      !(await this.identities.resolve(actor, tx)).canUseApp
    )
      throw new BizException(BizCode.FORBIDDEN);
    if (!(await this.authz.can(actor, action, { type: 'activity', id: activityId }, tx)))
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    return actor;
  }

  private async assertCanActivity(
    currentUser: CurrentUserPayload,
    action: string,
    activityId: string,
  ): Promise<void> {
    const decision = await this.authz.explain(currentUser, action, {
      type: 'activity',
      id: activityId,
    });
    if (decision.allow) return;
    // 资源解析失败时，沿既有 activity 写面回退 GLOBAL rbac.can：持码者可继续由业务
    // service 给真实资源错误，无码者始终拿 30100，避免用端点枚举活动。
    if (decision.reason === 'resource_not_found' && (await this.rbac.can(currentUser, action))) {
      return;
    }
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }

  // ActionConstraint 的 reason 是 authz 内部枚举，不能越过 HTTP 边界。结算侧已存在三条
  // 分阶段 BizCode，且锁后层使用同一组三码；入口与锁后命中同一事实时必须返回同一码。
  private async assertCanSettlementReview(
    currentUser: CurrentUserPayload,
    action: string,
    settlementVersionId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const decision = await this.authz.explain(
      currentUser,
      action,
      {
        type: 'attendance_settlement_version',
        id: settlementVersionId,
      },
      tx,
    );
    if (decision.allow) return;

    if (decision.reason === 'self_approval_forbidden') {
      throw new BizException(
        action === ACTIVITY_SETTLEMENT_ACTION.firstReview
          ? BizCode.SETTLEMENT_SELF_FIRST_REVIEW_FORBIDDEN
          : BizCode.SETTLEMENT_SELF_FINAL_REVIEW_FORBIDDEN,
      );
    }
    if (
      decision.reason === 'same_reviewer_forbidden' &&
      action === ACTIVITY_SETTLEMENT_ACTION.finalReview
    ) {
      throw new BizException(BizCode.SETTLEMENT_SAME_REVIEWER_FORBIDDEN);
    }

    // 与既有 activity 写面同口径：解析失败时只有已持该 action 的主体才交由 service
    // 给出真实业务错误；无码者始终 30100，避免版本存在性成为枚举面。
    if (
      decision.reason === 'resource_not_found' &&
      (await this.rbac.can(currentUser, action, undefined, tx))
    ) {
      return;
    }
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }

  private requestHash(action: string, payload: Record<string, unknown>): string {
    return buildActivitySettlementRequestHash(action, payload);
  }
}
