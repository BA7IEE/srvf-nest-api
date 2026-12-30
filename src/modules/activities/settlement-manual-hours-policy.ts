import { Prisma } from '@prisma/client';
import { roundServiceHours } from '../../common/datetime/service-hours';
import { ATTENDANCE_MESSAGES, BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { SegmentProjection } from './settlement-segment-projector';

// Show and enforce the very same ceiling. Stored machine hours may have
// a deduction or a different rounding precision.
export function closedSpanHours(checkInAt: Date, checkOutAt: Date): Prisma.Decimal {
  return roundServiceHours(
    new Prisma.Decimal(checkOutAt.getTime() - checkInAt.getTime()).div(3_600_000),
  );
}

/**
 * Applies to manually entered hours on the settlement draft. Missing machine evidence is a separate
 * maintainer decision, not an inferred zero-hour limit or a new manual grant.
 */
export function assertManualHoursWithinEvidence(
  recognizedHours: Prisma.Decimal,
  projection: SegmentProjection,
  attestedCheckIns: ReadonlySet<string> = new Set(),
  legacyDraftResult?: string,
): Prisma.Decimal {
  const open = projection.segments.some((segment) => segment.checkOutAt === null);
  const unresolved =
    projection.chainAnomalies.length > 0 ||
    projection.segments.some((segment) =>
      segment.exceptionFlags.some(
        (flag) =>
          flag !== 'short_service_span' || !attestedCheckIns.has(segment.sourceCheckInEventId),
      ),
    );
  if (open) throw new BizException(BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT);
  // An unresolved duplicate still needs manual review. It can neither be
  // hidden by a zero nor increase the time supported by the closed intervals.
  if (unresolved && recognizedHours.isZero()) {
    throw new BizException(BizCode.SETTLEMENT_SUBMIT_PENDING_RESULT);
  }

  // Reuse projected effective facts (void/replace resolved, overlaps reported).
  // Round each segment as the existing draft does, then sum exactly. The limit
  // is evidence duration, not the machine result (which may contain deductions).
  const limit = projection.segments.reduce((sum, segment) => {
    if (segment.resultCode !== 'valid') return sum;
    return sum.plus(closedSpanHours(segment.checkInAt, segment.checkOutAt!));
  }, new Prisma.Decimal(0));
  if (legacyDraftResult !== undefined) {
    if (
      legacyDraftResult !== 'present' &&
      projection.segments.some((s) => s.resultCode === 'valid')
    )
      throw new BizException(ATTENDANCE_MESSAGES.correctPunch);
    if (!recognizedHours.eq(limit)) throw new BizException(ATTENDANCE_MESSAGES.refreshHours);
  } else if (projection.segments.length > 0 && recognizedHours.gt(limit)) {
    throw new BizException(BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN);
  }
  return limit;
}
