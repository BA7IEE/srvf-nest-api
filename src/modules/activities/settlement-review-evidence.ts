import type { Prisma } from '@prisma/client';
import {
  manualAttendanceKind,
  POST_END_CHECKOUT_PREFIX,
} from '../../common/activity-workflow/attendance-cutoff';
import { resolveEffectiveFacts } from './settlement-segment-projector';

interface FrozenEvent {
  sourceCode: string;
  reason: string | null;
  receivedAt: Date;
  occurredAt?: Date;
  eventTypeCode: string;
}

export function serviceHourSource(event: FrozenEvent, endAt: Date): string {
  switch (event.sourceCode) {
    case 'self_qr':
    case 'staff_scan':
      return '扫码';
    case 'proxy':
    case 'bulk':
      return event.eventTypeCode === 'check_out' &&
        // Online proxy operations use server time for both timestamps.
        // A typed reason alone cannot turn one into a retrospective event.
        (event.receivedAt > endAt ||
          (event.reason?.startsWith(POST_END_CHECKOUT_PREFIX) &&
            event.occurredAt &&
            event.occurredAt < event.receivedAt))
        ? '负责人结束后补签退'
        : '负责人代签';
    case 'import':
      return '导入';
    case 'offline':
      return '离线打卡';
    case 'correction':
      return '考勤更正';
    default:
      return '其他打卡';
  }
}

export interface ReviewEvidence {
  serviceHourSources: string[];
  attendanceReasons?: string[];
  isOnsite: boolean;
  reviewNote: string | null;
}

/** Only called after authorizing a single admin review version. Query this page
 * as a set. Segment rows can be superseded later, so match the original source
 * ids against facts effective at THIS seal, not the latest segment status. */
export async function reviewEvidence(
  db: Pick<Prisma.TransactionClient, 'activityParticipationIdentity'>,
  ids: string[],
  version: { evidenceRevision: number; submittedAt: Date | null; createdAt: Date },
) {
  const evidence = new Map<string, ReviewEvidence>();
  if (!ids.length) return evidence;
  const people = await db.activityParticipationIdentity.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      activity: { select: { endAt: true } },
      revisions: {
        where: {
          effectiveAt: { lte: version.submittedAt ?? version.createdAt },
          statusCode: 'pass',
        },
        orderBy: { revision: 'desc' },
        take: 1,
        select: { sourceCode: true, reviewNote: true },
      },
      serviceSegmentRevisions: { select: { sourceCheckInEventId: true, sourceCloseEventId: true } },
      punchEvents: {
        where: { evidenceRevision: { lte: version.evidenceRevision } },
        select: {
          id: true,
          sourceCode: true,
          receivedAt: true,
          eventKey: true,
          occurredAt: true,
          reason: true,
          eventTypeCode: true,
          supersedesEventId: true,
        },
      },
    },
  });
  for (const person of people) {
    const participation = person.revisions[0];
    const isOnsite = participation?.sourceCode === 'onsite';
    const sourceIds = new Set(
      person.serviceSegmentRevisions.flatMap((s) => [s.sourceCheckInEventId, s.sourceCloseEventId]),
    );
    const byId = new Map(person.punchEvents.map((e) => [e.id, e]));
    const labels = new Set<string>();
    const reasons = new Set<string>();
    const manualCloses = new Set(
      person.serviceSegmentRevisions
        .filter((s) => {
          const start = byId.get(s.sourceCheckInEventId);
          if (!start || !s.sourceCloseEventId) return false;
          const kind = manualAttendanceKind(start);
          const close = byId.get(s.sourceCloseEventId);
          // Suppress only the other half of the same attestation. A later
          // independently recorded checkout has its own source and reason.
          return !!kind && !!close && start.eventKey === `${close.eventKey}:${kind}:in`;
        })
        .map((s) => s.sourceCloseEventId),
    );
    for (const fact of resolveEffectiveFacts(person.punchEvents)) {
      const event = byId.get(fact.eventId);
      if (!event || !sourceIds.has(event.id)) continue;
      if (manualCloses.has(event.id)) continue;
      const manual = manualAttendanceKind(event);
      if (manual) {
        labels.add(manual === 'paper' ? '负责人手工录入（纸质表）' : '不足 30 分钟转手工认定');
        if (event.reason) reasons.add(event.reason);
      } else {
        const label = serviceHourSource(event, person.activity.endAt);
        labels.add(label);
        if (label === '负责人结束后补签退' && event.reason) reasons.add(event.reason);
      }
    }
    evidence.set(person.id, {
      serviceHourSources: [...labels],
      ...(reasons.size ? { attendanceReasons: [...reasons] } : {}),
      isOnsite,
      reviewNote: isOnsite ? participation.reviewNote : null,
    });
  }
  return evidence;
}
