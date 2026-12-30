import { Prisma } from '@prisma/client';
import { ATTENDANCE_MESSAGES, BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import {
  automaticTimeAllocationSlices,
  historicalAttendanceRoleFromRuleSnapshot,
  historicalTimePolicySelectionTargetsFromRuleSnapshot,
} from './activity-time-allocation-policy';
import {
  activityTimePolicySelectionHash,
  parseActivityTimePolicySelectionDocument,
  resolveActivityTimePolicySelection,
} from './activity-time-policy-selection';
import { timePolicyVersionDocument } from './activity-time-policy-presenter';
import type { ProjectedSegment } from './settlement-segment-projector';

type Anchor = { id: string; positionId: string | null; sessionId: string; memberId: string };
type Subject = { sessionId: string; memberId: string };

function stale(): never {
  throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY);
}

// 保存可能先于分类分配。和分配服务一样，按每段签到时的快照与签到岗位选版。
// 只对全段都能证明为训练的身份识别志愿时长零值。实到仍由原段记录。
export async function readPolicyHours(tx: Prisma.TransactionClient, activityId: string) {
  const snapshots = await tx.activityRuleSnapshot.findMany({
    where: { activityId, timePolicySelectionRevisionId: { not: null } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      createdAt: true,
      resolvedConfig: true,
      timePolicySelectionRevision: { select: { selectionHash: true, selectionJson: true } },
    },
  });
  const ids = new Set<string>();
  const sources = snapshots.map((s) => {
    const selection = s.timePolicySelectionRevision;
    try {
      if (!selection) return null;
      const doc = parseActivityTimePolicySelectionDocument(selection.selectionJson);
      if (activityTimePolicySelectionHash(doc) !== selection.selectionHash) return null;
      const targets = resolveActivityTimePolicySelection(
        doc,
        historicalTimePolicySelectionTargetsFromRuleSnapshot(s.resolvedConfig),
      );
      return new Map(
        targets.map((t) => {
          if (t.pointer) ids.add(t.pointer.versionId);
          return [JSON.stringify([t.scope.sessionId, t.scope.positionId]), t.pointer];
        }),
      );
    } catch (e) {
      if (e instanceof TypeError || e instanceof BizException) return null;
      throw e;
    }
  });
  const versions = await tx.timePolicyVersion.findMany({ where: { id: { in: [...ids] } } });
  const policies = new Map(versions.map((v) => [v.id, v]));
  const cache = new Map<string, ReturnType<typeof timePolicyVersionDocument>>();
  return (identity: Subject, events: readonly Anchor[], segments: readonly ProjectedSegment[]) => {
    const byId = new Map(events.map((e) => [e.id, e]));
    let training = false,
      other = false;
    for (const segment of segments) {
      if (segment.resultCode !== 'valid' || !segment.checkOutAt) continue;
      const event = byId.get(segment.sourceCheckInEventId);
      if (!event || event.sessionId !== identity.sessionId || event.memberId !== identity.memberId)
        stale();
      const i = snapshots.findIndex((s) => s.createdAt <= segment.checkInAt);
      const pointer = sources[i]?.get(JSON.stringify([event.sessionId, event.positionId]));
      if (!pointer) stale();
      const version = policies.get(pointer.versionId);
      if (
        !version ||
        version.policyId !== pointer.policyId ||
        version.definitionHash !== pointer.definitionHash ||
        !['active', 'retired'].includes(version.statusCode) ||
        version.effectiveFrom > segment.checkInAt ||
        (version.effectiveUntil !== null && version.effectiveUntil < segment.checkOutAt)
      )
        stale();
      const doc = cache.get(version.id) ?? timePolicyVersionDocument(version);
      cache.set(version.id, doc);
      // 需要人工划分的制度在草稿生成之后才分配，不能提前推定整段训练。
      if (
        doc.definition.evidence.requireManualRecognition ||
        Object.values(doc.definition.specialIntervals).some((v) => v.mode !== 'exclude')
      ) {
        other = true;
        continue;
      }
      const role = historicalAttendanceRoleFromRuleSnapshot(
        snapshots[i].resolvedConfig,
        event.sessionId,
        event.positionId,
      );
      const [slice] = automaticTimeAllocationSlices(
        doc.definition,
        role,
        segment.checkInAt,
        segment.checkOutAt,
      );
      if (slice.categoryCode === 'training') training = true;
      else other = true;
    }
    return training && !other;
  };
}

export type PolicyHours = Awaited<ReturnType<typeof readPolicyHours>>;

export function verifyPolicyHours(
  hours: Prisma.Decimal,
  actual: Prisma.Decimal,
  training: boolean,
  submission: boolean,
) {
  const expected = training ? new Prisma.Decimal(0) : actual;
  if (!hours.eq(expected) && !(!submission && training && hours.eq(actual)))
    throw new BizException(ATTENDANCE_MESSAGES.refreshHours);
  return expected;
}
