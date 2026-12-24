import type { INestApplication } from '@nestjs/common';
import { Prisma, Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { ActivityRegistrationAuditRecorder } from '../../src/modules/activity-registrations/activity-registration-audit-recorder';
import { ActivityRegistrationsService } from '../../src/modules/activity-registrations/activity-registrations.service';
import { ConfigService } from '@nestjs/config';
import type { JwtConfig } from '../../src/config/jwt.config';
import { AttendancePunchAccessService } from '../../src/modules/attendances/attendance-punch-access.service';
import { AttendancePunchCommandService } from '../../src/modules/attendances/attendance-punch-command.service';
import { AttendanceQrCredentialService } from '../../src/modules/attendances/attendance-qr-credential.service';
import { signAttendanceQrToken } from '../../src/modules/attendances/attendance-qr-token';
import { seedParticipationIdentity } from '../fixtures/registration-participation.fixture';
import type { AuditMeta } from '../../src/modules/audit-logs/audit-logs.types';
import { createTestUser } from '../fixtures/users.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

const AUDIT_META: AuditMeta = {
  requestId: 'cancel-participation-e2e-000001',
  ip: '127.0.0.1',
  ua: 'jest/activity-registration-cancel-participation',
};

interface BackendIdentity {
  pid: number;
  databaseName: string;
}

interface BlockedBackend extends BackendIdentity {
  blockingPids: number[];
  waitEventType: string | null;
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), 5_000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function readBackendIdentity(
  client: Pick<PrismaService, '$queryRaw'> | Prisma.TransactionClient,
): Promise<BackendIdentity> {
  const rows = await client.$queryRaw<BackendIdentity[]>(Prisma.sql`
    SELECT pg_backend_pid() AS pid, current_database() AS "databaseName"
  `);
  const identity = rows[0];
  if (identity === undefined) throw new Error('PostgreSQL backend identity missing');
  return identity;
}

async function waitForPausedTransaction(prisma: PrismaService, blockerPid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ state: string; waitEventType: string | null }>>(
      Prisma.sql`
        SELECT state, wait_event_type AS "waitEventType"
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid = CAST(${blockerPid} AS integer)
      `,
    );
    if (rows[0]?.state === 'idle in transaction' && rows[0].waitEventType === 'Client') return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`backend ${blockerPid} did not pause inside its transaction`);
}

async function waitForBlockedBackend(
  prisma: PrismaService,
  blocker: BackendIdentity,
  mutation: Promise<unknown>,
  queryPattern: string,
): Promise<BlockedBackend> {
  let settled = false;
  void mutation.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (settled) throw new Error('mutation settled before the expected PostgreSQL lock wait');
    const rows = await prisma.$queryRaw<BlockedBackend[]>(Prisma.sql`
      SELECT
        pid,
        datname AS "databaseName",
        pg_blocking_pids(pid) AS "blockingPids",
        wait_event_type AS "waitEventType"
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> CAST(${blocker.pid} AS integer)
        AND wait_event_type = 'Lock'
        AND CAST(${blocker.pid} AS integer) = ANY(pg_blocking_pids(pid))
        AND query LIKE ${queryPattern}
      LIMIT 1
    `);
    const waiter = rows[0];
    if (waiter !== undefined) {
      expect(waiter.pid).not.toBe(blocker.pid);
      expect(waiter.databaseName).toBe(blocker.databaseName);
      expect(waiter.blockingPids).toContain(blocker.pid);
      expect(waiter.waitEventType).toBe('Lock');
      return waiter;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`no PostgreSQL lock waiter observed for ${queryPattern}`);
}

describe('activity registration cancel participation evidence', () => {
  let appA: INestApplication;
  let appB: INestApplication;
  let prismaA: PrismaService;
  let prismaB: PrismaService;
  let registrationsA: ActivityRegistrationsService;
  let registrationsB: ActivityRegistrationsService;
  let checkInsA: AttendancePunchCommandService;
  let checkInsB: AttendancePunchCommandService;
  let admin: CurrentUserPayload;
  let user: CurrentUserPayload;
  let organizationId: string;
  let sequence = 0;
  const previousGate = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;

  beforeAll(async () => {
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    appA = await createTestApp();
    await resetDb(appA);
    appB = await createTestApp();
    prismaA = appA.get(PrismaService);
    prismaB = appB.get(PrismaService);
    registrationsA = appA.get(ActivityRegistrationsService);
    registrationsB = appB.get(ActivityRegistrationsService);
    checkInsA = appA.get(AttendancePunchCommandService);
    checkInsB = appB.get(AttendancePunchCommandService);

    const [backendA, backendB] = await Promise.all([
      readBackendIdentity(prismaA),
      readBackendIdentity(prismaB),
    ]);
    expect(backendA.databaseName).toBe(backendB.databaseName);
    expect(backendA.pid).not.toBe(backendB.pid);

    const adminUser = await createTestUser(appA, {
      username: 'cancel-evidence-admin',
      role: Role.SUPER_ADMIN,
    });
    admin = {
      id: adminUser.id,
      username: adminUser.username,
      role: Role.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      memberId: null,
    };

    organizationId = (
      await prismaA.organization.create({
        data: { name: 'Cancel Evidence Org', nodeTypeCode: 'team' },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    await Promise.all([appA.close(), appB.close()]);
    if (previousGate === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = previousGate;
  });

  async function createMemberUser(label: string): Promise<CurrentUserPayload> {
    sequence += 1;
    const member = await prismaA.member.create({
      data: {
        memberNo: `cancel-evidence-${label}-${sequence}`,
        ...memberIdentityData(`Cancel Evidence ${label} ${sequence}`),
      },
      select: { id: true },
    });
    const linkedUser = await createTestUser(appA, {
      username: `cancel-evidence-${label}-${sequence}`,
      role: Role.USER,
    });
    await prismaA.user.update({ where: { id: linkedUser.id }, data: { memberId: member.id } });
    return {
      id: linkedUser.id,
      username: linkedUser.username,
      role: Role.USER,
      status: UserStatus.ACTIVE,
      memberId: member.id,
    };
  }

  async function seedPassRegistration(
    label: string,
    startsInMinutes = -60,
  ): Promise<{
    activityId: string;
    registrationId: string;
    sessionId: string;
    qrToken: string;
  }> {
    user = await createMemberUser(label);
    const now = Date.now();
    const startAt = new Date(now + startsInMinutes * 60_000);
    const sessionStart = new Date(Math.max(now, startAt.getTime()));
    const activity = await prismaA.activity.create({
      data: {
        title: `Cancel Evidence ${label} ${++sequence}`,
        activityTypeCode: 'cancel-evidence',
        organizationId,
        startAt,
        endAt: new Date(sessionStart.getTime() + 60 * 60_000),
        location: 'Cancel Evidence E2E',
        locationLongitude: '114.0000000',
        locationLatitude: '22.0000000',
        statusCode: 'published',
        publishedAt: new Date(now - 60_000),
      },
      select: { id: true },
    });
    const registration = await prismaA.activityRegistration.create({
      data: {
        activityId: activity.id,
        memberId: user.memberId!,
        statusCode: 'pass',
        reviewedBy: admin.id,
        reviewedAt: new Date(),
      },
      select: { id: true },
    });
    const identity = await prismaA.$transaction(async (tx) => {
      const identity = await seedParticipationIdentity(tx, registration.id, sessionStart);
      await tx.activityEvidenceState.create({ data: { activityId: activity.id } });
      await tx.activityParticipationRevision.create({
        data: {
          identityId: identity.id,
          revision: 1,
          statusCode: 'pass',
          effectiveAt: new Date(now),
          sourceCode: 'admin',
          createdByUserId: admin.id,
        },
      });

      // The cancellation race starts from a pass with a reconciled capacity ledger.
      const activityBucket = await tx.activityCapacityBucket.create({
        data: {
          activityId: activity.id,
          scopeTypeCode: 'activity_person',
          scopeId: activity.id,
          capacity: 1,
          occupied: 1,
          version: 1,
        },
      });
      const sessionBucket = await tx.activityCapacityBucket.create({
        data: {
          activityId: activity.id,
          scopeTypeCode: 'session_participation',
          scopeId: identity.sessionId,
          capacity: 1,
          occupied: 1,
          version: 1,
        },
      });
      await tx.capacityReservation.create({
        data: {
          identityId: identity.id,
          bucketId: activityBucket.id,
          reservationType: 'activity_person',
          memberId: identity.memberId,
          activityId: activity.id,
          status: 'active',
        },
      });
      const sessionReservation = await tx.capacityReservation.create({
        data: {
          identityId: identity.id,
          bucketId: sessionBucket.id,
          reservationType: 'session_participation',
          status: 'active',
        },
      });
      return tx.activityParticipationIdentity.update({
        where: { id: identity.id },
        data: { currentRevision: 1, capacityReservationId: sessionReservation.id },
      });
    });
    const owner = await createMemberUser('qr-owner');
    await prismaA.activityResponsibilityAssignment.create({
      data: {
        activityId: activity.id,
        memberId: owner.memberId!,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        source: 'legacy-claim',
        assignedByUserId: admin.id,
      },
    });
    const issued = await appA.get(AttendanceQrCredentialService).issue({
      activityId: activity.id,
      sessionId: identity.sessionId,
      actionCode: 'check_in',
      currentUser: owner,
      operationKey: 'cancel-race:' + identity.id,
      auditMeta: AUDIT_META,
    });
    const credential = await prismaA.attendanceQrCredential.findUniqueOrThrow({
      where: { id: issued.credentialId },
    });
    const jwt = appA.get(ConfigService).getOrThrow<JwtConfig>('jwt');
    return {
      activityId: activity.id,
      registrationId: registration.id,
      sessionId: identity.sessionId,
      qrToken: signAttendanceQrToken(
        {
          ...credential,
          credentialId: credential.id,
          actionCode: 'check_in',
        },
        jwt.secret,
      ),
    };
  }

  it('check-in-first:cancel 真实等待后以 21033 失败，零取消审计 / 零递补', async () => {
    const fixture = await seedPassRegistration('check-in-first');
    const waitlistedUser = await createMemberUser('waitlisted');
    const waitlisted = await prismaA.activityRegistration.create({
      data: {
        activityId: fixture.activityId,
        memberId: waitlistedUser.memberId!,
        statusCode: 'waitlisted',
      },
      select: { id: true },
    });
    const hooks = appA.get(AttendancePunchAccessService);
    const originalLock = hooks.lockActivity.bind(hooks);
    const reached = deferred<BackendIdentity>();
    const release = deferred();
    const lockSpy = jest
      .spyOn(hooks, 'lockActivity')
      .mockImplementation(async (tx, activityId, statuses) => {
        const context = await originalLock(tx, activityId, statuses);
        if (activityId === fixture.activityId) {
          reached.resolve(await readBackendIdentity(tx));
          await release.promise;
        }
        return context;
      });

    let checkInPromise: ReturnType<AttendancePunchCommandService['selfPunch']> | undefined;
    let cancelPromise: ReturnType<ActivityRegistrationsService['cancelAdmin']> | undefined;
    try {
      checkInPromise = checkInsA.selfPunch({
        activityId: fixture.activityId,
        sessionId: fixture.sessionId,
        actionCode: 'check_in',
        dto: { qrToken: fixture.qrToken, eventKey: 'cancel-race-punch:' + fixture.registrationId },
        currentUser: user,
        auditMeta: AUDIT_META,
      });
      const blocker = await withTimeout(reached.promise, 'check-in transaction barrier');
      await waitForPausedTransaction(prismaB, blocker.pid);

      cancelPromise = registrationsB.cancelAdmin(
        fixture.activityId,
        fixture.registrationId,
        {},
        admin,
        AUDIT_META,
      );
      await waitForBlockedBackend(prismaA, blocker, cancelPromise, '%FROM "Activity"%FOR UPDATE%');
      release.resolve();

      await withTimeout(checkInPromise, 'check-in completion');
      await expect(withTimeout(cancelPromise, 'cancel rejection')).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_REGISTRATION_HAS_ATTENDANCE,
      });

      expect(
        await prismaA.attendancePunchEvent.count({
          where: { participationIdentity: { registrationId: fixture.registrationId } },
        }),
      ).toBe(1);
      expect(
        await prismaA.activityRegistration.findUniqueOrThrow({
          where: { id: fixture.registrationId },
          select: { statusCode: true, cancelledAt: true, cancelledByUserId: true },
        }),
      ).toEqual({ statusCode: 'pass', cancelledAt: null, cancelledByUserId: null });
      expect(
        await prismaA.activityRegistration.findUniqueOrThrow({
          where: { id: waitlisted.id },
          select: { statusCode: true },
        }),
      ).toEqual({ statusCode: 'waitlisted' });
      expect(
        await prismaA.auditLog.count({
          where: {
            event: 'registration.review',
            resourceId: { in: [fixture.registrationId, waitlisted.id] },
          },
        }),
      ).toBe(0);
    } finally {
      release.resolve();
      try {
        await withTimeout(
          Promise.allSettled([checkInPromise, cancelPromise].filter((item) => item !== undefined)),
          'check-in-first cleanup drain',
        );
      } finally {
        lockSpy.mockRestore();
      }
    }
  });

  it.each([
    { phase: '开场前', startsInMinutes: 60, expected: 'pending' },
    { phase: '开场后', startsInMinutes: -60, expected: 'waitlisted' },
  ])('$phase 无打卡时管理员可取消，候补状态为 $expected', async ({ startsInMinutes, expected }) => {
    const fixture = await seedPassRegistration('no-check-in', startsInMinutes);
    const waitlistedUser = await createMemberUser('no-check-in-waitlisted');
    const waitlisted = await prismaA.activityRegistration.create({
      data: {
        activityId: fixture.activityId,
        memberId: waitlistedUser.memberId!,
        statusCode: 'waitlisted',
      },
      select: { id: true },
    });
    await expect(
      withTimeout(
        registrationsA.cancelAdmin(
          fixture.activityId,
          fixture.registrationId,
          {},
          admin,
          AUDIT_META,
        ),
        'cancel without participation evidence',
      ),
    ).resolves.toMatchObject({ statusCode: 'cancelled' });

    expect(
      await prismaA.attendancePunchEvent.count({
        where: { participationIdentity: { registrationId: fixture.registrationId } },
      }),
    ).toBe(0);
    expect(
      await prismaA.activityRegistration.findUniqueOrThrow({
        where: { id: fixture.registrationId },
        select: { statusCode: true, cancelledAt: true },
      }),
    ).toEqual({ statusCode: 'cancelled', cancelledAt: expect.any(Date) });
    expect(
      await prismaA.activityRegistration.findUniqueOrThrow({
        where: { id: waitlisted.id },
        select: { statusCode: true },
      }),
    ).toEqual({ statusCode: expected });
  });

  it('cancel-first:check-in 真实等待后以 22076 失败，零 AttendancePunchEvent', async () => {
    const fixture = await seedPassRegistration('cancel-first');
    const recorder = appA.get(ActivityRegistrationAuditRecorder);
    const originalLogCancel = recorder.logCancel.bind(recorder);
    const reached = deferred<BackendIdentity>();
    const release = deferred();
    const auditSpy = jest.spyOn(recorder, 'logCancel').mockImplementation(async (args) => {
      await originalLogCancel(args);
      if (args.registrationId === fixture.registrationId) {
        reached.resolve(await readBackendIdentity(args.tx));
        await release.promise;
      }
    });

    let cancelPromise: ReturnType<ActivityRegistrationsService['cancelAdmin']> | undefined;
    let checkInPromise: ReturnType<AttendancePunchCommandService['selfPunch']> | undefined;
    try {
      cancelPromise = registrationsA.cancelAdmin(
        fixture.activityId,
        fixture.registrationId,
        {},
        admin,
        AUDIT_META,
      );
      const blocker = await withTimeout(reached.promise, 'cancel transaction barrier');
      await waitForPausedTransaction(prismaB, blocker.pid);

      checkInPromise = checkInsB.selfPunch({
        activityId: fixture.activityId,
        sessionId: fixture.sessionId,
        actionCode: 'check_in',
        dto: { qrToken: fixture.qrToken, eventKey: 'cancel-race-punch:' + fixture.registrationId },
        currentUser: user,
        auditMeta: AUDIT_META,
      });
      await waitForBlockedBackend(prismaA, blocker, checkInPromise, '%FROM "Activity"%FOR UPDATE%');
      release.resolve();

      await expect(withTimeout(cancelPromise, 'cancel completion')).resolves.toMatchObject({
        statusCode: 'cancelled',
      });
      await expect(withTimeout(checkInPromise, 'check-in rejection')).rejects.toMatchObject({
        biz: BizCode.ATTENDANCE_REGISTRATION_INVALID,
      });
      expect(BizCode.ATTENDANCE_REGISTRATION_INVALID.code).toBe(22076);
      expect(
        await prismaA.attendancePunchEvent.count({
          where: { participationIdentity: { registrationId: fixture.registrationId } },
        }),
      ).toBe(0);
    } finally {
      release.resolve();
      try {
        await withTimeout(
          Promise.allSettled([cancelPromise, checkInPromise].filter((item) => item !== undefined)),
          'cancel-first cleanup drain',
        );
      } finally {
        auditSpy.mockRestore();
      }
    }
  });
});
