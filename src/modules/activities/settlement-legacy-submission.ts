import type { ParticipantSettlementResultRevision, Prisma } from '@prisma/client';
import { splitSpanByBeijingDay } from '../../common/datetime/date-only.util';
import { ATTENDANCE_MESSAGES, BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { ContributionCalculator } from '../attendances/contribution-calculator';
import { readV6LedgerBasis } from './contribution-v6-ledger';
import { validateManualHoursEvidence } from './settlement-hours-evidence-query';
import { readReturnedAwards } from './settlement-reviewed-points';

type Item = Pick<
  ParticipantSettlementResultRevision,
  | 'participationIdentityId'
  | 'resultCode'
  | 'recognizedServiceHours'
  | 'recognizedContributionPoints'
  | 'calculatedServiceHours'
  | 'calculatedContributionPoints'
  | 'exceptionFlagsJson'
>;

function refresh(): never {
  throw new BizException(ATTENDANCE_MESSAGES.refreshSettlement);
}

// 只核对即将摘要、复制的原行。不在送审时替负责人改稿，重放也不重估旧版本。
export async function validateLegacySubmission(
  tx: Prisma.TransactionClient,
  activityId: string,
  runId: string,
  context: { activityTypeCode: string; currentSubmittedVersion: number | null },
  rows: Item[],
) {
  const verified = await validateManualHoursEvidence(tx, activityId, rows, {
    requireServiceDay: false,
    legacySubmission: true,
  });
  const awards = await readReturnedAwards(tx, activityId, runId, context.currentSubmittedVersion);
  const pending = [];
  for (const row of rows) {
    const id = row.participationIdentityId;
    const facts = verified.get(id)!;
    const points = row.recognizedContributionPoints;
    const spans = facts.segments.flatMap((s) =>
      s.resultCode === 'valid' && s.checkOutAt
        ? [{ startAt: s.checkInAt, endAt: s.checkOutAt }]
        : [],
    );
    if (!spans.length) {
      if (
        !points.isZero() ||
        (row.resultCode === 'present' && !row.calculatedServiceHours.isZero())
      )
        refresh();
      continue;
    }
    const award = awards.get(id);
    if (award) {
      if (!points.eq(award.points)) refresh();
      continue;
    }
    const flags = row.exceptionFlagsJson;
    let days;
    try {
      days = readV6LedgerBasis(flags)?.days;
    } catch (error) {
      if (error instanceof TypeError) refresh();
      throw error;
    }
    if (days) {
      const basis =
        flags && typeof flags === 'object' && !Array.isArray(flags) ? flags.contributionV6 : null;
      if (
        !basis ||
        typeof basis !== 'object' ||
        Array.isArray(basis) ||
        basis.role !== facts.roleCode
      )
        refresh();
      // 同人多场的建议分可能集中在一场，但每行都要能核回本场的分日事实。
      const durations = new Map<number, number>();
      for (const span of spans) {
        for (const part of splitSpanByBeijingDay(span.startAt, span.endAt)) {
          const key = part.ledgerDate.getTime();
          durations.set(key, (durations.get(key) ?? 0) + part.milliseconds);
        }
      }
      if (
        durations.size !== days.length ||
        days.some((d) => durations.get(d.date) !== d.milliseconds)
      )
        refresh();
      const total = days.reduce((n, d) => n + d.hundredths, 0);
      if (!points.times(100).eq(total)) refresh();
      if (!facts.manual && !row.calculatedContributionPoints.eq(points)) refresh();
      continue;
    }
    if (
      facts.manual &&
      row.calculatedServiceHours.isZero() &&
      row.calculatedContributionPoints.isZero()
    ) {
      // 纸表、短时确认前没有机算结果，沿用认定时的原始秒数和实际岗位。
      pending.push({
        roleCode: facts.roleCode,
        participation: { identityId: id, memberId: facts.memberId, spans },
        serviceHours:
          spans.reduce((n, s) => n + s.endAt.getTime() - s.startAt.getTime(), 0) / 3600000,
        points,
      });
      continue;
    }
    const explicitZero =
      flags &&
      typeof flags === 'object' &&
      !Array.isArray(flags) &&
      flags.contributionRuleResult === 'explicit_zero';
    if (
      !row.calculatedServiceHours.eq(facts.effectiveHours) ||
      !points.eq(row.calculatedContributionPoints) ||
      (points.isZero() && !explicitZero)
    )
      refresh();
  }
  if (pending.length) {
    const matches = await new ContributionCalculator().applyContributionRulePrefill(
      pending,
      context.activityTypeCode,
      tx,
    );
    for (const match of matches) {
      if (!match.hasEffectiveRule) throw new BizException(BizCode.SETTLEMENT_SUBMIT_MISSING_RULE);
      if (!match.points.eq(match.contributionPoints)) refresh();
    }
  }
}
