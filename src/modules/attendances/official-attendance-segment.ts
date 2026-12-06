import type { Prisma } from '@prisma/client';

// The activity evidence list and the session roster must agree on official segments.
export const OFFICIAL_ATTENDANCE_SEGMENT_WHERE = {
  statusCode: { in: ['draft', 'committed'] },
  resultCode: { in: ['valid', 'early_departure_zero'] },
} satisfies Prisma.ParticipantServiceSegmentRevisionWhereInput;

export const MIN_ATTENDANCE_DURATION_MS = 30 * 60_000;
