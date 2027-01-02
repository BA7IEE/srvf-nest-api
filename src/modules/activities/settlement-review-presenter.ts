import type { ReviewEvidence } from './settlement-review-evidence';
import { toMemberLabelFields } from '../../common/identity/member-label.util';
import type { SettlementReviewResultRow } from './settlement-review-query.service';
import type { AdminSettlementFrozenResultDto } from './dto/admin/admin-settlement-read.dto';

type Award = Pick<SettlementReviewResultRow, 'recognizedContributionPoints' | 'adjustmentReason'>;

export function presentSettlementReviewResult(
  row: SettlementReviewResultRow,
  evidence?: ReviewEvidence,
  original?: Award,
  firstReviewed?: Award,
): Omit<
  AdminSettlementFrozenResultDto,
  | 'timeResultState'
  | 'timeBuckets'
  | 'contributionResultState'
  | 'nativeCalculatedContributionPoints'
  | 'nativeRecognizedContributionPoints'
> {
  const basis = original ?? row;
  const first = firstReviewed ?? row;
  const changed = !basis.recognizedContributionPoints.eq(first.recognizedContributionPoints);
  return {
    submittedContributionPoints: basis.recognizedContributionPoints.toFixed(2),
    firstReviewContributionPoints: changed ? first.recognizedContributionPoints.toFixed(2) : null,
    firstReviewAdjustmentReason: changed ? first.adjustmentReason : null,
    id: row.id,
    participationIdentityId: row.participationIdentityId,
    revision: row.revision,
    resultCode: row.resultCode,
    lateFlag: row.lateFlag,
    earlyLeaveFlag: row.earlyLeaveFlag,
    recognizedServiceHours: row.recognizedServiceHours.toFixed(2),
    calculatedServiceHours: row.calculatedServiceHours.toFixed(2),
    recognizedContributionPoints: row.recognizedContributionPoints.toFixed(2),
    calculatedContributionPoints: row.calculatedContributionPoints.toFixed(2),
    hasAdjustment: basis.adjustmentReason !== null,
    adjustmentReason: basis.adjustmentReason,
    serviceHourSources: evidence?.serviceHourSources.length
      ? evidence.serviceHourSources
      : basis.adjustmentReason !== null
        ? ['负责人手工录入']
        : [],
    attendanceReasons: evidence?.attendanceReasons ?? [],
    isOnsite: evidence?.isOnsite ?? false,
    reviewNote: evidence?.reviewNote ?? null,
    member: { id: row.identity.member.id, ...toMemberLabelFields(row.identity.member) },
    session: row.identity.session,
  };
}
