import type { Prisma } from '@prisma/client';

export async function seedParticipationIdentity(
  db: Prisma.TransactionClient,
  registrationId: string,
  startsAt: Date,
) {
  const registration = await db.activityRegistration.findUniqueOrThrow({
    where: { id: registrationId },
  });
  const { activityId, memberId } = registration;
  const endsAt = new Date(startsAt.getTime() + 3_600_000);
  const session = await db.activitySession.create({
    data: {
      activityId,
      code: registrationId,
      name: `Participation evidence fixture ${registrationId}`,
      startAt: startsAt,
      endAt: endsAt,
      locationText: 'Test venue',
      checkInOpenAt: new Date(startsAt.getTime() - 600_000),
      checkInCloseAt: new Date(startsAt.getTime() + 600_000),
      checkOutOpenAt: new Date(endsAt.getTime() - 600_000),
      checkOutCloseAt: new Date(endsAt.getTime() + 600_000),
      locationRequired: false,
      locationPolicySourceCode: 'session',
      statusCode: 'scheduled',
    },
  });
  return db.activityParticipationIdentity.create({
    data: {
      activityId,
      sessionId: session.id,
      registrationId,
      memberId,
      currentStatusCode: 'pass',
      populationIncluded: true,
    },
  });
}

/** A persisted fact for focused registration guard tests, not a business-flow acceptance fixture. */
export async function seedCheckInEvidence(
  db: Prisma.TransactionClient,
  identity: Awaited<ReturnType<typeof seedParticipationIdentity>>,
  operatorUserId: string,
  occurredAt: Date,
) {
  const { id, activityId, sessionId, memberId } = identity;
  return db.attendancePunchEvent.create({
    data: {
      activityId,
      sessionId,
      memberId,
      participationIdentityId: id,
      eventTypeCode: 'check_in',
      sourceCode: 'staff_scan',
      occurredAt,
      receivedAt: occurredAt,
      operatorUserId,
      eventKey: 'registration-guard:' + id,
      requestHash: 'registration-guard:' + id,
      evidenceRevision: 0,
    },
  });
}

/** Model an already recorded segment for reconciliation/read-model tests. */
export async function seedClosedSegment(
  db: Prisma.TransactionClient,
  identity: Awaited<ReturnType<typeof seedParticipationIdentity>>,
  operatorUserId: string,
  checkInAt: Date,
  serviceHours: number,
  statusCode: 'draft' | 'committed',
) {
  const checkIn = await seedCheckInEvidence(db, identity, operatorUserId, checkInAt);
  const checkOutAt = new Date(checkInAt.getTime() + serviceHours * 3_600_000);
  const checkOut = await db.attendancePunchEvent.create({
    data: {
      activityId: identity.activityId,
      sessionId: identity.sessionId,
      memberId: identity.memberId,
      participationIdentityId: identity.id,
      eventTypeCode: 'check_out',
      sourceCode: 'staff_scan',
      occurredAt: checkOutAt,
      receivedAt: checkOutAt,
      operatorUserId,
      eventKey: checkIn.eventKey + ':close',
      requestHash: checkIn.requestHash + ':close',
      evidenceRevision: 1,
    },
  });
  return db.participantServiceSegmentRevision.create({
    data: {
      participationIdentityId: identity.id,
      segmentKey: checkIn.eventKey,
      revision: 1,
      sourceCheckInEventId: checkIn.id,
      sourceCloseEventId: checkOut.id,
      statusCode,
      resultCode: 'valid',
      checkInAt,
      checkOutAt,
      serviceHours,
    },
  });
}
