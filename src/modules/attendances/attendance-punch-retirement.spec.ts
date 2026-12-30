import { createAttendancePunchRequestHash } from './attendance-punch-request-hash';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { AttendanceSegmentProjectorService } from '../activities/attendance-segment-projector.service';
import { AttendancePunchCommandService } from './attendance-punch-command.service';

describe('historical special departure', () => {
  it.each(['published', 'terminated'])(
    'does not close, void or score an open segment on %s',
    async (statusCode) => {
      const startAt = new Date(Date.now() - 3600000);
      const endAt = new Date(Date.now() + 3600000);
      const session = {
        startAt,
        endAt,
        activity: { startAt, endAt },
        lateGraceMinutes: 0,
        earlyLeaveThresholdMinutes: 0,
        terminationCheckOutDeadline: statusCode === 'terminated' ? startAt : null,
      };
      const create = jest.fn(({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        id: 'close',
      }));
      const update = jest.fn();
      const tx = {
        attendancePunchEvent: {
          findUnique: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'arrival',
              eventTypeCode: 'check_in',
              occurredAt: startAt,
              supersedesEventId: null,
              positionId: null,
            },
          ]),
          create,
        },
        $queryRaw: jest.fn().mockResolvedValue([{ id: 'evidence', evidenceRevision: 1 }]),
        activityEvidenceState: { update },
      };
      const access = {
        lockActivity: jest.fn().mockResolvedValue({ statusCode }),
        assertManagedAttendance: jest.fn(),
        lockSession: jest.fn().mockResolvedValue(session),
        lockIdentityById: jest.fn().mockResolvedValue({ id: 'identity', memberId: 'member' }),
      };
      const rebuild = jest.fn();
      const logPunch = jest.fn();
      const service = new AttendancePunchCommandService(
        { $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as never,
        {} as never,
        {} as never,
        {} as never,
        new AttendanceSegmentProjectorService(),
        { rebuild } as never,
        { presentReceipt: (value: unknown) => value } as never,
        { logPunch } as never,
        access as never,
        { assertV11WriteAllowed: jest.fn() } as never,
      );
      const input = {
        activityId: 'activity',
        sessionId: 'session',
        participationIdentityId: 'identity',
        eventKey: 'new-close',
        reason: '现场核实',
        currentUser: { id: 'owner', memberId: 'owner-member' } as never,
        auditMeta: {} as never,
      };
      await expect(service.earlyDepartureClose(input)).rejects.toMatchObject({
        biz: BizCode.BAD_REQUEST,
      });
      expect(access.assertManagedAttendance).toHaveBeenCalledWith(
        tx,
        input.activityId,
        input.currentUser,
      );
      expect(tx.attendancePunchEvent.findUnique).toHaveBeenCalledTimes(1);
      for (const write of [update, create, rebuild, logPunch]) expect(write).not.toHaveBeenCalled();
    },
  );
});

describe('the original close belongs to its actual user and membership', () => {
  const owner = { id: 'owner', memberId: 'member-A' };
  const request = {
    activityId: 'activity',
    sessionId: 'session',
    participationIdentityId: 'identity',
    eventKey: 'committed',
    reason: '历史操作',
    currentUser: owner as never,
    auditMeta: {} as never,
  };
  const occurredAt = new Date('2098-12-31T22:00:00+08:00');
  const fact = {
    id: 'old',
    activityId: request.activityId,
    sessionId: request.sessionId,
    participationIdentityId: request.participationIdentityId,
    eventKey: request.eventKey,
    reason: request.reason,
    memberId: 'participant',
    operatorUserId: owner.id,
    operatorMemberId: owner.memberId,
    positionId: null,
    occurredAt,
    eventTypeCode: 'early_departure_close' as const,
    sourceCode: 'correction' as const,
    deviceId: null,
    longitude: null,
    latitude: null,
    accuracy: null,
    distance: null,
    qrCredentialVersion: null,
    supersedesEventId: null,
  };
  const old = { ...fact, requestHash: createAttendancePunchRequestHash(fact) };
  function setup() {
    const tx = {
      activityEvidenceState: { update: jest.fn() },
      activity: { findFirst: jest.fn().mockResolvedValue({}) },
      activitySession: { findFirst: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([{ userId: owner.id }]),
      attendancePunchEvent: {
        findUnique: jest.fn().mockResolvedValue(old),
        findFirst: jest.fn(({ where }: { where: Partial<typeof old> }) =>
          Object.entries(where).every(([k, v]) => old[k as keyof typeof old] === v) ? old : null,
        ),
        create: jest.fn(),
      },
    };
    const access = {
      lockActivity: jest.fn().mockResolvedValue({ statusCode: 'published' }),
      assertManagedAttendance: jest.fn().mockResolvedValue(undefined),
      lockSession: jest.fn().mockResolvedValue({}),
      lockIdentityByMember: jest
        .fn()
        .mockResolvedValue({ id: fact.participationIdentityId, memberId: fact.memberId }),
      lockIdentityById: jest
        .fn()
        .mockResolvedValue({ id: fact.participationIdentityId, memberId: fact.memberId }),
    };
    const service = new AttendancePunchCommandService(
      { $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as never,
      { verifyShortLink: () => ({ credentialId: 'link' }) } as never,
      {} as never,
      {} as never,
      new AttendanceSegmentProjectorService(),
      {} as never,
      { presentReceipt: (value: unknown) => value } as never,
      {} as never,
      access as never,
      { assertV11WriteAllowed: jest.fn() } as never,
    );
    return { service, tx, access };
  }
  it.each([
    ['proxy', 'early_departure_close'],
    ['bulk', 'void'],
    ['staff_scan', 'replace'],
    ['import', 'unknown'],
    ['offline', 'early_departure_close'],
    ['self', 'early_departure_close'],
  ])(
    'rejects an internal %s write of %s after checking for replay',
    async (sourceCode, actionCode) => {
      const { service, tx, access } = setup();
      tx.attendancePunchEvent.findUnique.mockResolvedValue(null);
      const input = {
        ...request,
        eventKey: 'new-event',
        sourceCode,
        actionCode,
        memberCredential: null,
        occurredAt: sourceCode === 'import' ? occurredAt : null,
        deviceTime: occurredAt,
        memberId: fact.memberId,
        longitude: null,
        latitude: null,
        accuracy: null,
        dto: { qrToken: 'link' },
      } as never;
      const write =
        sourceCode === 'self'
          ? service.selfPunch(input)
          : sourceCode === 'offline'
            ? service.offlinePunchWithinTransaction(tx as never, input)
            : service.managedPunch(input);
      await expect(write).rejects.toMatchObject({ biz: BizCode.BAD_REQUEST });
      if (sourceCode !== 'offline' && sourceCode !== 'self') {
        expect(access.assertManagedAttendance).toHaveBeenCalledWith(tx, request.activityId, owner);
      }
      expect(tx.attendancePunchEvent.findUnique).toHaveBeenCalledTimes(1);
      expect(tx.attendancePunchEvent.create).not.toHaveBeenCalled();
      expect(tx.activityEvidenceState.update).not.toHaveBeenCalled();
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    },
  );
  it('recovers the same receipt by either entry but rejects changed parameters', async () => {
    const { service, tx } = setup();
    await expect(service.lookupEarlyDepartureReceipt(request)).resolves.toMatchObject({
      status: 'committed',
      eventId: old.id,
    });
    await expect(service.earlyDepartureClose(request)).resolves.toMatchObject({ eventId: old.id });
    await expect(
      service.earlyDepartureClose({ ...request, reason: '不同原因' }),
    ).rejects.toMatchObject({ biz: BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT });
    expect(tx.attendancePunchEvent.create).not.toHaveBeenCalled();
  });
  it.each([
    { id: 'collaborator', memberId: 'member-B' },
    { id: owner.id, memberId: 'member-C' },
  ])('does not return another operator receipt to $memberId', async (actor) => {
    const { service, tx } = setup();
    const other = { ...request, currentUser: actor as never };
    await expect(service.lookupEarlyDepartureReceipt(other)).resolves.toEqual({
      status: 'unknown',
    });
    await expect(service.earlyDepartureClose(other)).rejects.toMatchObject({
      biz: BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT,
    });
    expect(tx.attendancePunchEvent.create).not.toHaveBeenCalled();
  });
  it('does not read a key if the binding was lost while waiting', async () => {
    const { service, tx, access } = setup();
    access.lockActivity.mockImplementationOnce(() => {
      tx.$queryRaw.mockResolvedValue([]);
      return { statusCode: 'published' };
    });
    await expect(service.earlyDepartureClose(request)).rejects.toMatchObject({
      biz: BizCode.RBAC_FORBIDDEN,
    });
    await expect(service.lookupEarlyDepartureReceipt(request)).rejects.toMatchObject({
      biz: BizCode.RBAC_FORBIDDEN,
    });
    expect(tx.attendancePunchEvent.findUnique).not.toHaveBeenCalled();
    expect(tx.attendancePunchEvent.findFirst).not.toHaveBeenCalled();
  });
});
