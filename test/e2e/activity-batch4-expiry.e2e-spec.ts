import { createHash } from 'node:crypto';

import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { BindingScopeType, BindingStatus, MemberStatus, PrincipalType, Role } from '@prisma/client';
import request from 'supertest';

import { PrismaService } from '../../src/database/prisma.service';
import { waitFor } from '../helpers/wait-for';
import { AppMyActivityBatchJobsService } from '../../src/modules/activities/app-my-activity-batch-jobs.service';
import { RegistrationReconciliationService } from '../../src/modules/activity-registrations/registration-reconciliation.service';
import { ActivityLifecycleService } from '../../src/modules/activities/activity-lifecycle.service';
import { ActivityInvitationAuditRecorder } from '../../src/modules/activity-registrations/activity-invitation-audit-recorder';
import { ActivityBatchWorker } from '../../src/modules/activities/activity-batch.worker';
import { ActivityBatchWorkerModule } from '../../src/modules/activities/activity-batch-worker.module';
import { StorageConsistencyWorkerModule } from '../../src/modules/attachments/storage-consistency-worker.module';
import { NotificationOutboxWorkerModule } from '../../src/modules/notifications/notification-outbox-worker.module';
import { loginAs } from '../fixtures/auth.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

const FUTURE_START = new Date('2099-12-15T08:00:00.000Z');
const FUTURE_END = new Date('2099-12-15T12:00:00.000Z');
const PAST_START = new Date('2020-01-01T08:00:00.000Z');
const PAST_END = new Date('2020-01-01T12:00:00.000Z');

interface AppActor {
  id: string;
  memberId: string;
  authHeader: string;
}

interface Scenario {
  activityId: string;
  sessionId: string;
  positionId: string;
}

describe('activity batch4 expiry', () => {
  let app: INestApplication;
  let notificationContext: INestApplicationContext;
  let storageContext: INestApplicationContext;
  let prisma: PrismaService;
  let notificationPrisma: PrismaService;
  let storagePrisma: PrismaService;
  let notificationWorker: ActivityBatchWorker;
  let storageWorker: ActivityBatchWorker;
  let manager: AppActor;
  let pendingActor: AppActor;
  let invitedActor: AppActor;
  let activityOwnerRoleId: string;
  let sequence = 0;

  beforeAll(async () => {
    jest.setTimeout(90_000);
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    activityOwnerRoleId = (await seedActivityResponsibilitySystemRoles(app))['activity-owner'];
    manager = await createActor('expiry-manager', Role.USER);
    pendingActor = await createActor('expiry-pending-applicant', Role.USER);
    invitedActor = await createActor('expiry-invitee', Role.USER);

    // 这两个 context 就是生产中已经存在的两个 worker 入口；本刀不能另建 cron 或进程。
    notificationContext = await NestFactory.createApplicationContext(
      NotificationOutboxWorkerModule,
      { logger: false },
    );
    storageContext = await NestFactory.createApplicationContext(StorageConsistencyWorkerModule, {
      logger: false,
    });
    notificationWorker = notificationContext
      .select(ActivityBatchWorkerModule)
      .get(ActivityBatchWorker, { strict: true });
    storageWorker = storageContext
      .select(ActivityBatchWorkerModule)
      .get(ActivityBatchWorker, { strict: true });
    notificationPrisma = notificationContext.get(PrismaService);
    storagePrisma = storageContext.get(PrismaService);
  });

  afterAll(async () => {
    await Promise.all([storageContext.close(), notificationContext.close(), app.close()]);
  });

  async function createActor(label: string, role: Role): Promise<AppActor> {
    const suffix = `${label}-${++sequence}`;
    // Login DTO caps usernames at 32 characters; memberNo/realName retain the descriptive label.
    const user = await createTestUser(app, { username: `b4e-${sequence}`, role });
    const member = await prisma.member.create({
      data: {
        memberNo: `B4-${suffix.toUpperCase()}`,
        ...memberIdentityData(`Batch4 ${label}`),
        gradeCode: 'level-1',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    return {
      id: user.id,
      memberId: member.id,
      authHeader: (await loginAs(app, user.username)).authHeader,
    };
  }

  async function createScenario(
    allocationModeCode: 'first_come' | 'qualification_rank',
  ): Promise<Scenario> {
    const index = ++sequence;
    const organization = await prisma.organization.create({
      data: { name: `Batch4 Expiry Team ${index}`, nodeTypeCode: 'batch4-expiry-team' },
      select: { id: true },
    });
    const activity = await prisma.activity.create({
      data: {
        title: `Batch4 Expiry Activity ${index}`,
        activityTypeCode: 'training',
        organizationId: organization.id,
        startAt: FUTURE_START,
        endAt: FUTURE_END,
        registrationDeadline: new Date('2099-12-14T23:59:59.000Z'),
        location: 'Expiry Field',
        statusCode: 'published',
        publishedAt: new Date(),
        isPublicRegistration: true,
        capacity: 1,
        allocationModeCode,
      },
      select: { id: true },
    });
    const session = await prisma.activitySession.create({
      data: {
        activityId: activity.id,
        code: `expiry-session-${index}`,
        name: `Expiry Session ${index}`,
        startAt: FUTURE_START,
        endAt: FUTURE_END,
        locationText: 'Expiry Field',
        capacity: 1,
        checkInOpenAt: new Date(FUTURE_START.getTime() - 30 * 60_000),
        checkInCloseAt: new Date(FUTURE_START.getTime() + 30 * 60_000),
        checkOutOpenAt: new Date(FUTURE_END.getTime() - 60 * 60_000),
        checkOutCloseAt: new Date(FUTURE_END.getTime() + 30 * 60_000),
        locationRequired: false,
        locationPolicySourceCode: 'activity',
        statusCode: 'scheduled',
      },
      select: { id: true },
    });
    const position = await prisma.activitySessionPosition.create({
      data: {
        activityId: activity.id,
        sessionId: session.id,
        code: `expiry-position-${index}`,
        name: `Expiry Position ${index}`,
        attendanceRoleCode: 'volunteer',
        capacity: 1,
      },
      select: { id: true },
    });
    await prisma.activityCapacityBucket.createMany({
      data: [
        {
          activityId: activity.id,
          scopeTypeCode: 'activity_person',
          scopeId: activity.id,
          capacity: 1,
        },
        {
          activityId: activity.id,
          scopeTypeCode: 'session_participation',
          scopeId: session.id,
          capacity: 1,
        },
        {
          activityId: activity.id,
          scopeTypeCode: 'position_participation',
          scopeId: position.id,
          capacity: 1,
        },
      ],
    });
    await prisma.activityEvidenceState.create({ data: { activityId: activity.id } });
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId: activity.id,
        memberId: manager.memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: manager.id,
        source: 'publish',
      },
    });
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: manager.memberId,
        roleId: activityOwnerRoleId,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activity.id,
        status: BindingStatus.ACTIVE,
        note: `batch4 expiry fixture ${index}`,
      },
    });
    return { activityId: activity.id, sessionId: session.id, positionId: position.id };
  }

  async function submit(scenario: Scenario, actor: AppActor, operationKey: string) {
    return await request(httpServer(app))
      .post(`/api/app/v1/activities/${scenario.activityId}/registrations`)
      .set('Authorization', actor.authHeader)
      .send({
        operationKey,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
  }

  async function exerciseOldJob(scenario: Scenario, change: 'cancel' | 'delay') {
    const { activityId, sessionId } = scenario;
    function times(startAt: Date, endAt: Date) {
      return {
        startAt,
        endAt,
        checkInOpenAt: new Date(startAt.getTime() - 1800000),
        checkInCloseAt: new Date(startAt.getTime() + 1800000),
        checkOutOpenAt: new Date(endAt.getTime() - 3600000),
        checkOutCloseAt: new Date(endAt.getTime() + 1800000),
      };
    }
    await prisma.activity.update({
      where: { id: activityId },
      data: { startAt: PAST_START, registrationDeadline: null },
    });
    const first = await prisma.activitySession.create({
      data: {
        activityId,
        code: 'early',
        name: 'Earlier session',
        ...times(PAST_START, PAST_END),
        locationText: 'Expiry Field',
        capacity: 1,
        locationRequired: false,
        locationPolicySourceCode: 'activity',
        statusCode: 'scheduled',
      },
    });
    const snapshot = async () => ({
      headers: await prisma.activityRegistration.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      identities: await prisma.activityParticipationIdentity.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      revisions: await prisma.activityParticipationRevision.findMany({
        where: { identity: { activityId } },
        orderBy: { id: 'asc' },
      }),
      invitations: await prisma.activityInvitation.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      reservations: await prisma.capacityReservation.findMany({
        where: { identity: { activityId } },
        orderBy: { id: 'asc' },
      }),
      buckets: await prisma.activityCapacityBucket.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      audits: await prisma.auditLog.count(),
    });
    const before = await snapshot();
    expect(before.identities.map((i) => i.sessionId)).toEqual(
      change === 'cancel' ? [sessionId] : [sessionId, sessionId],
    );
    expect(before.identities.map((i) => i.currentStatusCode).sort()).toEqual(
      change === 'cancel' ? ['pending'] : ['pass', 'waitlisted'],
    );
    expect(before.reservations).toHaveLength(change === 'cancel' ? 0 : 3);
    if (change === 'cancel')
      expect(before.invitations).toMatchObject([{ sessionId, statusCode: 'pending' }]);
    await expect(notificationWorker.drainOnce()).resolves.toMatchObject({
      jobsEnqueued: 0,
      jobClaimed: false,
    });
    expect(await snapshot()).toEqual(before);
    const payload = { kind: 'activity_start_expiry', activityId };
    const { id } = await prisma.activityBatchJob.create({
      data: {
        activityId,
        jobTypeCode: 'reconciliation',
        statusCode: 'pending',
        operationKey: 'reconciliation:activity-start-expiry:' + activityId,
        requestHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
        payloadVersion: 1,
        payload,
        availableAt: PAST_START,
        attempts: 4,
      },
    });
    await prisma.activitySession.update({
      where: { id: first.id },
      data:
        change === 'cancel'
          ? { statusCode: 'cancelled' }
          : times(
              new Date(FUTURE_START.getTime() - 14400000),
              new Date(FUTURE_START.getTime() - 3600000),
            ),
    });
    await expect(storageWorker.drainOnce()).resolves.toMatchObject({
      jobId: id,
      jobClaimed: true,
      jobsEnqueued: 0,
      itemsSkipped: 1,
      itemsFailed: 0,
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({ where: { id } }),
    ).resolves.toMatchObject({
      statusCode: 'pending',
      availableAt: new Date(FUTURE_END.getTime() + 1),
      attempts: 4,
      leaseGeneration: 1,
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    await expect(notificationWorker.drainOnce()).resolves.toMatchObject({
      jobsEnqueued: 0,
      jobClaimed: false,
    });
    expect(await snapshot()).toEqual(before);
    // Shorten the schedule only. The future wake-up must not block the real second claim.
    await moveActivityEndToPast(scenario);
  }

  async function expectFinishedOnce(activityId: string) {
    await expect(notificationWorker.drainOnce()).resolves.toMatchObject({
      jobsEnqueued: 0,
      jobClaimed: false,
    });
    await expect(
      prisma.activityBatchJob.findMany({ where: { activityId, jobTypeCode: 'reconciliation' } }),
    ).resolves.toMatchObject([{ statusCode: 'succeeded', leaseGeneration: 2, attempts: 5 }]);
  }

  async function moveActivityEndToPast(scenario: Scenario): Promise<void> {
    // 真实报名／邀请均已走 HTTP；此处只把测试时钟推进到活动已经结束的客观事实。
    await prisma.$transaction(async (tx) => {
      await tx.activity.update({
        where: { id: scenario.activityId },
        data: { startAt: PAST_START, endAt: PAST_END },
      });
      await tx.activitySession.updateMany({
        where: { activityId: scenario.activityId, statusCode: { not: 'cancelled' } },
        data: {
          startAt: PAST_START,
          endAt: PAST_END,
          checkInOpenAt: new Date(PAST_START.getTime() - 30 * 60_000),
          checkInCloseAt: new Date(PAST_START.getTime() + 30 * 60_000),
          checkOutOpenAt: new Date(PAST_END.getTime() - 60 * 60_000),
          checkOutCloseAt: new Date(PAST_END.getTime() + 30 * 60_000),
        },
      });
    });
  }

  it('proves expiry workers use independent PostgreSQL pools', async () => {
    expect(notificationPrisma).not.toBe(storagePrisma);
    const [[left], [right]] = await Promise.all([
      notificationPrisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
      storagePrisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
    ]);
    expect(left?.pid).not.toBe(right?.pid);
  });

  it('preserves pending identity and invitation at first start and expires both after end', async () => {
    const scenario = await createScenario('qualification_rank');
    const applicant = pendingActor;
    const invitee = invitedActor;
    const submitted = await submit(scenario, applicant, `expiry-pending-submit-${sequence}`);
    expect(submitted.status).toBe(201);
    const registrationId = submitted.body.data.registrationId as string;

    const createdInvitation = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${scenario.activityId}/invitations`)
      .set('Authorization', manager.authHeader)
      .send({
        memberId: invitee.memberId,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
        expiresAt: '2099-12-31T23:59:59.000Z',
      });
    expect(createdInvitation.status).toBe(201);
    const invitationId = createdInvitation.body.data.invitationId as string;

    await exerciseOldJob(scenario, 'cancel');
    const rounds = await notificationWorker.drainUntilIdle(4);
    await expectFinishedOnce(scenario.activityId);
    expect(rounds.some((round) => round.jobClaimed)).toBe(true);

    const [identity, revision, header, invitation] = await Promise.all([
      prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { registrationId, sessionId: scenario.sessionId },
        select: {
          currentRevision: true,
          currentStatusCode: true,
          currentPositionId: true,
          capacityReservationId: true,
          populationIncluded: true,
        },
      }),
      prisma.activityParticipationRevision.findFirstOrThrow({
        where: { identity: { registrationId }, revision: 2 },
        select: {
          statusCode: true,
          positionId: true,
          sourceCode: true,
          createdByUserId: true,
        },
      }),
      prisma.activityRegistration.findUniqueOrThrow({
        where: { id: registrationId },
        select: { statusCode: true, statusSummaryCode: true },
      }),
      prisma.activityInvitation.findUniqueOrThrow({
        where: { id: invitationId },
        select: { statusCode: true, respondedAt: true },
      }),
    ]);
    expect(identity).toEqual({
      currentRevision: 2,
      currentStatusCode: 'review_expired',
      currentPositionId: null,
      capacityReservationId: null,
      populationIncluded: false,
    });
    expect(revision).toEqual({
      statusCode: 'review_expired',
      positionId: null,
      sourceCode: 'system',
      createdByUserId: null,
    });
    expect(header).toEqual({ statusCode: 'reject', statusSummaryCode: 'expired' });
    expect(invitation).toEqual({ statusCode: 'expired', respondedAt: null });
  });

  it.each(['none', 'deferred', 'succeeded', 'cancelled'] as const)(
    'finishes pending work after owner termination with %s prior reconciliation',
    async (prior) => {
      const scenario = await createScenario('qualification_rank');
      const { activityId, sessionId, positionId } = scenario;
      const payload = { kind: 'activity_start_expiry', activityId };
      const jobs = () =>
        prisma.activityBatchJob.findMany({
          where: { activityId, jobTypeCode: 'reconciliation' },
          orderBy: { createdAt: 'asc' },
        });
      // Represent the persisted result of the previous release's first-start job.
      if (prior !== 'none') {
        await prisma.activityBatchJob.create({
          data: {
            activityId,
            jobTypeCode: 'reconciliation',
            statusCode: prior === 'deferred' ? 'pending' : prior,
            operationKey: 'reconciliation:activity-start-expiry:' + activityId,
            requestHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
            payloadVersion: 1,
            payload,
            availableAt: PAST_START,
            completedAt: prior === 'deferred' ? null : PAST_END,
          },
        });
      }
      await prisma.activity.update({
        where: { id: activityId },
        data: { registrationDeadline: null, startAt: PAST_START },
      });
      await prisma.activitySession.update({
        where: { id: sessionId },
        data: {
          startAt: PAST_START,
          checkInOpenAt: new Date(PAST_START.getTime() - 1800000),
          checkInCloseAt: new Date(PAST_START.getTime() + 1800000),
        },
      });
      if (prior === 'deferred')
        await expect(storageWorker.drainOnce()).resolves.toMatchObject({
          jobClaimed: true,
          itemsSkipped: 1,
          itemsFailed: 0,
        });
      const original = await jobs();
      const operations = app.get(AppMyActivityBatchJobsService);
      if (prior === 'deferred') {
        await expect(operations.cancel(manager.memberId, original[0].id)).rejects.toMatchObject({
          biz: { code: 20030 },
        });
        expect(await jobs()).toEqual(original);
      }
      const submission = await submit(scenario, pendingActor, 'term-apply-' + activityId);
      expect(submission.status).toBe(201);
      const invitation = await request(httpServer(app))
        .post('/api/app/v1/my/managed-activities/' + activityId + '/invitations')
        .set('Authorization', manager.authHeader)
        .send({
          memberId: invitedActor.memberId,
          sessionId,
          positionId,
          expiresAt: FUTURE_END.toISOString(),
        })
        .expect(201);
      const id = invitation.body.data.invitationId as string;
      // Simulate passage of the invitation's own deadline without changing its stored status.
      if (prior === 'none')
        await prisma.activityInvitation.update({ where: { id }, data: { expiresAt: PAST_END } });
      const actor = await prisma.user.findUniqueOrThrow({
        where: { id: manager.id },
        select: { id: true, role: true, status: true, username: true, memberId: true },
      });
      const terminate = () =>
        app
          .get(ActivityLifecycleService)
          .terminate(activityId, { reason: 'Weather', operationKey: 'term-' + activityId }, actor, {
            requestId: 'term-' + activityId,
            ip: null,
            ua: null,
          });
      const result = await terminate();
      expect(result.statusCode).toBe('terminated');
      expect(await terminate()).toEqual(result);
      const queued = await jobs();
      const historical = prior === 'succeeded' || prior === 'cancelled';
      expect(queued).toHaveLength(historical ? 2 : 1);
      if (historical) expect(queued).toContainEqual(original[0]);
      expect(queued.filter((j) => j.statusCode === 'pending')).toHaveLength(1);
      const pending = queued.find((j) => j.statusCode === 'pending');
      if (!pending) throw new Error('missing termination job');
      const list = await operations.list(manager.memberId, { activityId, page: 1, pageSize: 10 });
      const detail = await operations.detail(manager.memberId, pending.id);
      expect(detail.cancelAllowed).toBe(false);
      expect(detail.leaseStateText).toContain('不可取消');
      expect(list.items.find((j) => j.jobId === pending.id)?.leaseStateText).toBe(
        detail.leaseStateText,
      );
      await expect(operations.cancel(pendingActor.memberId, pending.id)).rejects.toMatchObject({
        biz: { code: 40400 },
      });
      await expect(operations.cancel(manager.memberId, pending.id)).rejects.toMatchObject({
        biz: { code: 20030 },
      });
      expect(await jobs()).toEqual(queued);
      const status = async () => ({
        invitations: await prisma.activityInvitation.count({
          where: { activityId, statusCode: 'pending' },
        }),
        headers: await prisma.activityRegistration.count({
          where: { activityId, statusCode: 'pending' },
        }),
        identities: await prisma.activityParticipationIdentity.count({
          where: { activityId, currentStatusCode: 'pending' },
        }),
        revisions: await prisma.activityParticipationRevision.count({
          where: { identity: { activityId } },
        }),
        audits: await prisma.auditLog.count(),
      });
      const before = await status();
      expect(before).toMatchObject({ invitations: 1, headers: 1, identities: 1, revisions: 1 });
      if (prior === 'deferred') {
        const fault = jest
          .spyOn(notificationContext.get(ActivityInvitationAuditRecorder), 'logInvitationChange')
          .mockRejectedValueOnce(new Error('expiry audit fault'));
        try {
          await expect(notificationWorker.drainOnce()).resolves.toMatchObject({
            jobClaimed: true,
            itemsFailed: 1,
          });
        } finally {
          fault.mockRestore();
        }
        expect(await status()).toEqual(before);
        const [retry] = await jobs();
        expect(retry).toMatchObject({ attempts: 1, statusCode: 'pending', lastErrorCode: 'Error' });
        await expect(
          storageWorker.drainOnce({ now: new Date(retry.availableAt.getTime() - 1) }),
        ).resolves.toMatchObject({ jobClaimed: false });
        await expect(storageWorker.drainOnce({ now: retry.availableAt })).resolves.toMatchObject({
          itemsProcessed: 2,
          itemsFailed: 0,
        });
      } else {
        const rounds = await Promise.all([
          notificationWorker.drainOnce(),
          storageWorker.drainOnce(),
        ]);
        expect(rounds.filter((r) => r.jobClaimed)).toHaveLength(1);
        expect(rounds.map((r) => r.itemsProcessed).sort()).toEqual([0, 2]);
      }
      const after = await status();
      expect(after).toEqual({
        invitations: 0,
        headers: 0,
        identities: 0,
        revisions: 2,
        audits: before.audits + 2,
      });
      await expect(
        prisma.activityInvitation.findUniqueOrThrow({ where: { id } }),
      ).resolves.toMatchObject({ statusCode: 'expired', respondedAt: null });
      await expect(
        prisma.activity.findUniqueOrThrow({ where: { id: activityId } }),
      ).resolves.toMatchObject({
        statusCode: 'terminated',
        endAt: FUTURE_END,
        terminatedAt: result.occurredAt,
      });
      expect(await terminate()).toEqual(result);
      await expect(notificationWorker.drainOnce()).resolves.toMatchObject({
        jobsEnqueued: 0,
        jobClaimed: false,
      });
      expect(await status()).toEqual(after);
      const finished = await jobs();
      expect(finished).toHaveLength(queued.length);
      expect(finished.filter((j) => j.statusCode === 'succeeded')).toHaveLength(
        prior === 'succeeded' ? 2 : 1,
      );
      if (historical) expect(finished).toContainEqual(original[0]);
    },
  );

  it('rechecks responsibility and an expiring lease after actual lock waits without cancelling system work', async () => {
    const { activityId } = await createScenario('qualification_rank');
    const payload = { kind: 'activity_start_expiry', activityId };
    const fence = { leaseOwner: 'held-worker', leaseGeneration: 1 };
    const job = await prisma.activityBatchJob.create({
      data: {
        activityId,
        jobTypeCode: 'reconciliation',
        statusCode: 'processing',
        ...fence,
        leaseExpiresAt: FUTURE_END,
        attempts: 1,
        startedAt: PAST_START,
        operationKey: 'reconciliation:activity-start-expiry:' + activityId,
        requestHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
        payloadVersion: 1,
        payload,
        availableAt: PAST_END,
      },
    });
    const api = app.get(AppMyActivityBatchJobsService);
    const service = notificationContext.get(RegistrationReconciliationService);
    await expect(api.detail(manager.memberId, job.id)).resolves.toMatchObject({
      statusCode: 'processing',
      cancelAllowed: false,
    });
    await expect(api.cancel(manager.memberId, job.id)).rejects.toMatchObject({
      biz: { code: 20030 },
    });
    let processing!: Promise<void>, cancelling!: Promise<void>;
    await storagePrisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Activity" WHERE id=${activityId} FOR UPDATE`;
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        processing = expect(
          service.expireAtActivityStart({ activityId, jobId: job.id, fence }),
        ).rejects.toThrow('lease lost');
        cancelling = expect(api.cancel(manager.memberId, job.id)).rejects.toMatchObject({
          biz: { code: 40400 },
        });
        await waitFor(
          async () =>
            (
              await tx.$queryRaw<{ n: number }[]>`
                -- A second waiter may queue on the first waiter's tuple lock.
                WITH RECURSIVE blocked(pid) AS (
                  SELECT ${pid}::int
                  UNION
                  SELECT l.pid FROM pg_locks l JOIN blocked b ON b.pid=ANY(pg_blocking_pids(l.pid))
                  WHERE NOT l.granted
                )
                SELECT (count(*)-1)::int AS n FROM blocked`
            )[0].n >= 2,
          { timeoutMs: 3000, message: 'expected both activity lock waiters' },
        );
        await tx.activityResponsibilityAssignment.updateMany({
          where: { activityId, memberId: manager.memberId, status: 'active' },
          data: { status: 'revoked', endedAt: new Date(), endedByUserId: manager.id },
        });
        // Both transactions began before this point. On release, the old fence is expired.
        await tx.$executeRaw`UPDATE "ActivityBatchJob" SET "leaseExpiresAt"=date_trunc('milliseconds',clock_timestamp()) WHERE id=${job.id}`;
      },
      { timeout: 10000 },
    );
    await Promise.all([processing, cancelling]);
    await expect(api.detail(manager.memberId, job.id)).rejects.toMatchObject({
      biz: { code: 40400 },
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).resolves.toMatchObject({ statusCode: 'processing', attempts: 1, ...fence });
    await expect(storageWorker.drainOnce()).resolves.toMatchObject({
      jobId: job.id,
      itemsSkipped: 1,
      itemsFailed: 0,
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).resolves.toMatchObject({
      statusCode: 'pending',
      leaseGeneration: 2,
      attempts: 1,
      availableAt: new Date(FUTURE_END.getTime() + 1),
    });
  });

  it('preserves first_come waitlist at first start and expires only waitlist after end, keeping pass', async () => {
    const scenario = await createScenario('first_come');
    const accepted = await createActor('expiry-first-come-accepted', Role.USER);
    const waitlisted = await createActor('expiry-first-come-waitlisted', Role.USER);
    const acceptedSubmission = await submit(
      scenario,
      accepted,
      `expiry-first-come-accepted-${sequence}`,
    );
    const waitlistedSubmission = await submit(
      scenario,
      waitlisted,
      `expiry-first-come-waitlisted-${sequence}`,
    );
    expect(acceptedSubmission.status).toBe(201);
    expect(waitlistedSubmission.status).toBe(201);
    const acceptedRegistrationId = acceptedSubmission.body.data.registrationId as string;
    const waitlistedRegistrationId = waitlistedSubmission.body.data.registrationId as string;
    await expect(
      prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { registrationId: acceptedRegistrationId },
        select: { currentStatusCode: true, capacityReservationId: true, populationIncluded: true },
      }),
    ).resolves.toEqual({
      currentStatusCode: 'pass',
      capacityReservationId: expect.any(String),
      populationIncluded: true,
    });
    await expect(
      prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { registrationId: waitlistedRegistrationId },
        select: { currentStatusCode: true, capacityReservationId: true, populationIncluded: true },
      }),
    ).resolves.toEqual({
      currentStatusCode: 'waitlisted',
      capacityReservationId: null,
      populationIncluded: false,
    });

    await exerciseOldJob(scenario, 'delay');
    const rounds = await storageWorker.drainUntilIdle(4);
    await expectFinishedOnce(scenario.activityId);
    expect(rounds.some((round) => round.jobClaimed)).toBe(true);

    const [acceptedIdentity, waitlistedIdentity, waitlistedRevision, activeReservations, header] =
      await Promise.all([
        prisma.activityParticipationIdentity.findFirstOrThrow({
          where: { registrationId: acceptedRegistrationId },
          select: {
            currentStatusCode: true,
            capacityReservationId: true,
            populationIncluded: true,
          },
        }),
        prisma.activityParticipationIdentity.findFirstOrThrow({
          where: { registrationId: waitlistedRegistrationId },
          select: {
            currentRevision: true,
            currentStatusCode: true,
            currentPositionId: true,
            capacityReservationId: true,
            populationIncluded: true,
          },
        }),
        prisma.activityParticipationRevision.findFirstOrThrow({
          where: { identity: { registrationId: waitlistedRegistrationId }, revision: 3 },
          select: { statusCode: true, sourceCode: true },
        }),
        prisma.capacityReservation.count({
          where: { identity: { registrationId: acceptedRegistrationId }, status: 'active' },
        }),
        prisma.activityRegistration.findUniqueOrThrow({
          where: { id: waitlistedRegistrationId },
          select: { statusCode: true, statusSummaryCode: true },
        }),
      ]);
    expect(acceptedIdentity).toEqual({
      currentStatusCode: 'pass',
      capacityReservationId: expect.any(String),
      populationIncluded: true,
    });
    expect(waitlistedIdentity).toEqual({
      currentRevision: 3,
      currentStatusCode: 'waitlist_expired',
      currentPositionId: null,
      capacityReservationId: null,
      populationIncluded: false,
    });
    expect(waitlistedRevision).toEqual({ statusCode: 'waitlist_expired', sourceCode: 'system' });
    expect(activeReservations).toBe(3);
    expect(header).toEqual({ statusCode: 'reject', statusSummaryCode: 'expired' });
  });

  it('does not expire before the earliest live session even when the activity fallback start has passed', async () => {
    const scenario = await createScenario('qualification_rank');
    const applicant = await createActor('expiry-session-clock-applicant', Role.USER);
    const submitted = await submit(scenario, applicant, `expiry-session-clock-submit-${sequence}`);
    expect(submitted.status).toBe(201);
    const registrationId = submitted.body.data.registrationId as string;

    // A live session is the authoritative start.  Moving only the activity fallback clock must
    // not create a reconciliation job or close the still-open canonical application.
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { startAt: PAST_START, endAt: PAST_END },
    });
    await expect(notificationWorker.drainUntilIdle(2)).resolves.toEqual([
      expect.objectContaining({ jobsEnqueued: 0, jobClaimed: false }),
    ]);
    await expect(
      prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { registrationId, sessionId: scenario.sessionId },
        select: { currentRevision: true, currentStatusCode: true },
      }),
    ).resolves.toEqual({ currentRevision: 1, currentStatusCode: 'pending' });
    await expect(
      prisma.activityBatchJob.count({
        where: { activityId: scenario.activityId, jobTypeCode: 'reconciliation' },
      }),
    ).resolves.toBe(0);
  });

  it('red-first: two worker pools serialize the same due reconciliation job and do not append twice', async () => {
    const scenario = await createScenario('qualification_rank');
    const applicant = await createActor('expiry-concurrent-applicant', Role.USER);
    const submitted = await submit(scenario, applicant, `expiry-concurrent-submit-${sequence}`);
    expect(submitted.status).toBe(201);
    const registrationId = submitted.body.data.registrationId as string;
    await moveActivityEndToPast(scenario);

    // A fresh reconciliation job is deliberately created after the current round's claim, so it
    // cannot preempt a just-created settlement job.  The next concurrent round is the real lease
    // race that this case proves.
    await expect(notificationWorker.drainOnce()).resolves.toMatchObject({
      jobsEnqueued: 1,
      jobClaimed: false,
    });
    const rounds = await Promise.all([notificationWorker.drainOnce(), storageWorker.drainOnce()]);
    expect(rounds.filter((round) => round.jobClaimed).length).toBe(1);
    await storageWorker.drainUntilIdle(3);

    await expect(
      prisma.activityParticipationRevision.count({ where: { identity: { registrationId } } }),
    ).resolves.toBe(2);
    await expect(
      prisma.activityBatchJob.findMany({
        where: { activityId: scenario.activityId, jobTypeCode: 'reconciliation' },
        select: { statusCode: true },
      }),
    ).resolves.toEqual([{ statusCode: 'succeeded' }]);
  });

  it('fails closed on a canonical pointer drift: business facts and audits remain unchanged', async () => {
    const scenario = await createScenario('qualification_rank');
    const applicant = await createActor('expiry-drift-applicant', Role.USER);
    const invitee = await createActor('expiry-drift-invitee', Role.USER);
    const submitted = await submit(scenario, applicant, `expiry-drift-submit-${sequence}`);
    expect(submitted.status).toBe(201);
    const registrationId = submitted.body.data.registrationId as string;
    const createdInvitation = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${scenario.activityId}/invitations`)
      .set('Authorization', manager.authHeader)
      .send({
        memberId: invitee.memberId,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
        expiresAt: '2099-12-31T23:59:59.000Z',
      });
    expect(createdInvitation.status).toBe(201);
    const invitationId = createdInvitation.body.data.invitationId as string;
    const identity = await prisma.activityParticipationIdentity.findFirstOrThrow({
      where: { registrationId, sessionId: scenario.sessionId },
      select: { id: true },
    });

    // This is an intentional database-level drift fixture, not a shortcut for the production
    // command: it verifies that the worker fails closed before its first canonical/audit write.
    await prisma.activityParticipationIdentity.update({
      where: { id: identity.id },
      data: { currentPositionId: scenario.positionId },
    });
    const before = await Promise.all([
      prisma.activityParticipationIdentity.findUniqueOrThrow({
        where: { id: identity.id },
        select: {
          currentRevision: true,
          currentStatusCode: true,
          currentPositionId: true,
          capacityReservationId: true,
          populationIncluded: true,
        },
      }),
      prisma.activityRegistration.findUniqueOrThrow({
        where: { id: registrationId },
        select: { statusCode: true, statusSummaryCode: true },
      }),
      prisma.activityInvitation.findUniqueOrThrow({
        where: { id: invitationId },
        select: { statusCode: true },
      }),
      prisma.activityParticipationRevision.count({ where: { identityId: identity.id } }),
      prisma.auditLog.count({ where: { resourceId: registrationId } }),
    ]);
    await moveActivityEndToPast(scenario);
    const rounds = await notificationWorker.drainUntilIdle(4);
    expect(rounds.some((round) => round.itemsFailed === 1)).toBe(true);

    await expect(
      Promise.all([
        prisma.activityParticipationIdentity.findUniqueOrThrow({
          where: { id: identity.id },
          select: {
            currentRevision: true,
            currentStatusCode: true,
            currentPositionId: true,
            capacityReservationId: true,
            populationIncluded: true,
          },
        }),
        prisma.activityRegistration.findUniqueOrThrow({
          where: { id: registrationId },
          select: { statusCode: true, statusSummaryCode: true },
        }),
        prisma.activityInvitation.findUniqueOrThrow({
          where: { id: invitationId },
          select: { statusCode: true },
        }),
        prisma.activityParticipationRevision.count({ where: { identityId: identity.id } }),
        prisma.auditLog.count({ where: { resourceId: registrationId } }),
      ]),
    ).resolves.toEqual(before);
    await expect(
      prisma.activityBatchJob.findFirstOrThrow({
        where: { activityId: scenario.activityId, jobTypeCode: 'reconciliation' },
        select: { statusCode: true, attempts: true, lastErrorCode: true },
      }),
    ).resolves.toEqual({
      statusCode: 'pending',
      attempts: 1,
      lastErrorCode: 'BizException:20147',
    });
  });
});
