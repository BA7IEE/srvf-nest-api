import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/database/prisma.service';
import { createAttendancePunchRequestHash } from '../../src/modules/attendances/attendance-punch-request-hash';
import { AttendancePunchSegmentRevisionService } from '../../src/modules/attendances/attendance-punch-segment-revision.service';

// Only for previously committed synthetic events. The public command can only replay them.
export async function seedHistoricalEarlyClose(
  app: INestApplication,
  operatorUserId: string,
  operatorMemberId: string,
  input: { participationIdentityId: string; eventKey: string; reason: string },
) {
  const { participationIdentityId, eventKey, reason } = input;
  const occurredAt = new Date();
  await app.get(PrismaService).$transaction(async (tx) => {
    const events = await tx.attendancePunchEvent.findMany({
      where: { participationIdentityId },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    const arrival = events.at(-1);
    if (arrival?.eventTypeCode !== 'check_in') throw new Error('Fixture requires an open arrival');
    const { activityId, sessionId, memberId, positionId } = arrival;
    const session = await tx.activitySession.findUniqueOrThrow({ where: { id: sessionId } });
    const { evidenceRevision } = await tx.activityEvidenceState.update({
      where: { activityId },
      data: {
        evidenceRevision: { increment: 1 },
        lastEvidenceAt: occurredAt,
        version: { increment: 1 },
      },
    });
    const fact = {
      activityId,
      sessionId,
      memberId,
      positionId,
      participationIdentityId,
      operatorUserId,
      occurredAt,
      reason,
      eventTypeCode: 'early_departure_close' as const,
      sourceCode: 'correction' as const,
    };
    const requestHash = createAttendancePunchRequestHash({
      ...fact,
      deviceId: null,
      longitude: null,
      latitude: null,
      accuracy: null,
      qrCredentialVersion: null,
      supersedesEventId: null,
    });
    const close = await tx.attendancePunchEvent.create({
      data: {
        ...fact,
        operatorMemberId,
        eventKey,
        receivedAt: occurredAt,
        requestHash,
        evidenceRevision,
      },
    });
    await app.get(AttendancePunchSegmentRevisionService).rebuild({
      tx,
      identityId: participationIdentityId,
      events: [...events, close],
      session,
      operationEventType: 'early_departure_close',
    });
  });
}
