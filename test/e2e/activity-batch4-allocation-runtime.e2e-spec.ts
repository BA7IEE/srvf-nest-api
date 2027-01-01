import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Server } from 'node:http';
import {
  BindingScopeType,
  BindingStatus,
  MemberStatus,
  PrincipalType,
  Role,
  UserStatus,
} from '@prisma/client';
import request from 'supertest';

import { BizCode, REGISTRATION_MESSAGES } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { ActivityRegistrationNotificationProducer } from '../../src/modules/activity-registrations/activity-registration-notification-producer';
import { createCandidateSnapshotHash } from '../../src/modules/activity-registrations/activity-allocation-request-hash';
import { JwtStrategy } from '../../src/modules/auth/strategies/jwt.strategy';
import { freezeSystemTime, restoreSystemTime } from '../helpers/business-session-clock';
import {
  grantBizAdminToUser,
  grantLegacyActivityActionsToUser,
  seedBizAdminPermissionsAndRole,
} from '../fixtures/biz-admin.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

const FAR = {
  startAt: new Date('2099-12-15T08:00:00.000Z'),
  endAt: new Date('2099-12-15T12:00:00.000Z'),
  deadline: new Date('2099-12-14T23:59:59.000Z'),
};

describe('activity batch4 allocation runtime', () => {
  let app: INestApplication;
  let appB: INestApplication;
  let prisma: PrismaService;
  let prismaB: PrismaService;
  let managerAuth: string;
  let applicantAuth: string;
  let managerMemberId: string;
  let applicantMemberId: string;
  let managerUserId: string;
  let activityOwnerRoleId: string;
  let sequence = 0;

  beforeAll(async () => {
    jest.setTimeout(90_000);
    app = await createTestApp();
    await resetDb(app);
    appB = await createTestApp();
    prisma = app.get(PrismaService);
    prismaB = appB.get(PrismaService);
    activityOwnerRoleId = (await seedActivityResponsibilitySystemRoles(app))['activity-owner'];

    const [manager, applicant] = await Promise.all([
      createTestUser(app, { username: 'batch4-allocation-manager', role: Role.USER }),
      createTestUser(app, { username: 'batch4-allocation-applicant', role: Role.USER }),
    ]);
    const [managerMember, applicantMember] = await Promise.all([
      prisma.member.create({
        data: {
          memberNo: 'B4-ALLOCATION-MANAGER',
          ...memberIdentityData('Batch4 Allocation Manager'),
          gradeCode: 'level-1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
      prisma.member.create({
        data: {
          memberNo: 'B4-ALLOCATION-APPLICANT',
          ...memberIdentityData('Batch4 Allocation Applicant'),
          gradeCode: 'level-1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
    ]);
    managerMemberId = managerMember.id;
    applicantMemberId = applicantMember.id;
    managerUserId = manager.id;
    await Promise.all([
      prisma.user.update({ where: { id: manager.id }, data: { memberId: managerMember.id } }),
      prisma.user.update({ where: { id: applicant.id }, data: { memberId: applicantMember.id } }),
    ]);
    managerAuth = (await loginAs(app, manager.username)).authHeader;
    applicantAuth = (await loginAs(app, applicant.username)).authHeader;
  });

  afterAll(async () => {
    await Promise.all([app.close(), appB.close()]);
  });

  const registrationPath = (activityId: string) =>
    `/api/app/v1/activities/${activityId}/registrations`;
  const allocationBatchesPath = (activityId: string) =>
    `/api/app/v1/my/managed-activities/${activityId}/allocation-batches`;

  async function createCandidateScenario(input?: {
    deferCapacity?: boolean;
    allocationModeCode?: 'first_come' | 'qualification_rank' | 'lottery';
    capacity?: number;
  }): Promise<{
    activityId: string;
    sessionId: string;
    positionId: string;
  }> {
    const index = ++sequence;
    const organization = await prisma.organization.create({
      data: { name: `Batch4 Allocation Team ${index}`, nodeTypeCode: 'batch4-allocation-team' },
      select: { id: true },
    });
    const activity = await prisma.activity.create({
      data: {
        title: `Batch4 Allocation Activity ${index}`,
        activityTypeCode: 'training',
        organizationId: organization.id,
        startAt: FAR.startAt,
        endAt: FAR.endAt,
        registrationDeadline: FAR.deadline,
        location: 'Allocation Field',
        statusCode: 'published',
        publishedAt: new Date(),
        isPublicRegistration: true,
        capacity: input?.capacity ?? 1,
        allocationModeCode: input?.allocationModeCode ?? 'qualification_rank',
      },
      select: { id: true },
    });
    const session = await prisma.activitySession.create({
      data: {
        activityId: activity.id,
        code: `allocation-session-${index}`,
        name: `Allocation Session ${index}`,
        startAt: FAR.startAt,
        endAt: FAR.endAt,
        locationText: 'Allocation Field',
        capacity: input?.capacity ?? 1,
        checkInOpenAt: new Date(FAR.startAt.getTime() - 30 * 60_000),
        checkInCloseAt: new Date(FAR.startAt.getTime() + 30 * 60_000),
        checkOutOpenAt: new Date(FAR.endAt.getTime() - 60 * 60_000),
        checkOutCloseAt: new Date(FAR.endAt.getTime() + 30 * 60_000),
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
        code: `allocation-position-${index}`,
        name: `Allocation Position ${index}`,
        attendanceRoleCode: 'volunteer',
        capacity: input?.capacity ?? 1,
      },
      select: { id: true },
    });
    if (!input?.deferCapacity)
      await prisma.activityCapacityBucket.createMany({
        data: [
          {
            activityId: activity.id,
            scopeTypeCode: 'activity_person',
            scopeId: activity.id,
            capacity: input?.capacity ?? 1,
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
        memberId: managerMemberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: managerUserId,
        source: 'publish',
      },
    });
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: managerMemberId,
        roleId: activityOwnerRoleId,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activity.id,
        status: BindingStatus.ACTIVE,
        note: `batch4 allocation fixture ${index}`,
      },
    });
    return { activityId: activity.id, sessionId: session.id, positionId: position.id };
  }

  async function createActiveApplicant(
    label: string,
    gradeCode: string,
  ): Promise<{
    auth: string;
    memberId: string;
  }> {
    const user = await createTestUser(app, {
      username: `b4-${label}-${sequence}`,
      role: Role.USER,
    });
    const member = await prisma.member.create({
      data: {
        memberNo: `B4-${label.toUpperCase()}-${sequence}`,
        ...memberIdentityData(`Batch4 ${label}`),
        gradeCode,
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    return { auth: (await loginAs(app, user.username)).authHeader, memberId: member.id };
  }

  async function waitForActivityRootLockWaiter(): Promise<void> {
    const deadline = performance.now() + 8_000;
    let observed = 0;
    while (performance.now() < deadline) {
      const [row] = await prisma.$queryRaw<Array<{ waitingCount: number }>>`
        SELECT count(*)::int AS "waitingCount"
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND query LIKE '%FROM "Activity"%FOR UPDATE%'
      `;
      observed = row?.waitingCount ?? 0;
      if (observed >= 1) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`expected an Activity root-lock waiter, observed ${observed}`);
  }

  /**
   * 等到有事务卡在 Member 生命周期行锁上 —— `lockMemberLifecycle` 就是这条 SQL。
   * 它是「递补事务已经选出队首、正等在锁后重验那一步」的可观测证据。
   */
  async function waitForMemberLifecycleLockWaiter(): Promise<boolean> {
    // ⚠️ 这个窗口必须**明显短于 Prisma 的 5s 交互事务预算**。窗口开太大时,重验缺失的那一版
    // 会在这里耗光事务预算、以 500 收场 —— 用例照样红,但红的是「事务超时」这个仪器假象,
    // 真症状(已离队的人被录取了)反而被盖住。有重验时等待只需毫秒级,2s 绰绰有余。
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const [row] = await prisma.$queryRaw<Array<{ waitingCount: number }>>`
        SELECT count(*)::int AS "waitingCount"
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND query LIKE '%FROM "Member"%FOR UPDATE%'
      `;
      if ((row?.waitingCount ?? 0) >= 1) return true;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // 刻意**不抛** —— 重验缺失时压根不会有人等这把锁,抛在这里会让用例红在屏障上,
    // 把真正的症状(已离队的人被录取了)藏在后面。让它返回 false,先让行为断言说话。
    return false;
  }

  function identityOf(activityId: string, memberId: string) {
    return prisma.activityParticipationIdentity.findFirstOrThrow({
      where: { activityId, memberId },
      select: {
        currentStatusCode: true,
        currentPositionId: true,
        populationIncluded: true,
        capacityReservationId: true,
      },
    });
  }

  /**
   * first_come 单名额队列:holder 占住唯一名额,head / runnerUp 依次候补。
   * 队列次序由**服务器受理事实** `effectiveAt` 决定,这里显式写死以免依赖 HTTP 时钟抖动。
   */
  async function buildFirstComeQueue(label: string): Promise<{
    activityId: string;
    positionId: string;
    holderRegistrationId: string;
    head: { auth: string; memberId: string };
    runnerUp: { auth: string; memberId: string };
  }> {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'first_come',
      capacity: 1,
    });
    const head = await createActiveApplicant(`${label}-head`, 'level-1');
    const runnerUp = await createActiveApplicant(`${label}-runner`, 'level-1');
    const body = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const submit = async (auth: string, key: string) => {
      const response = await request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', auth)
        .send({ ...body, operationKey: `${label}-${key}-${sequence}` });
      expect(response.status).toBe(201);
      return response.body.data.registrationId as string;
    };
    const holderRegistrationId = await submit(applicantAuth, 'holder');
    await submit(head.auth, 'head');
    await submit(runnerUp.auth, 'runner');

    const revisions = await prisma.activityParticipationRevision.findMany({
      where: {
        statusCode: 'waitlisted',
        identity: {
          activityId: scenario.activityId,
          memberId: { in: [head.memberId, runnerUp.memberId] },
        },
      },
      select: { id: true, identity: { select: { memberId: true } } },
    });
    const revisionByMember = new Map(revisions.map((r) => [r.identity.memberId, r.id]));
    await prisma.activityParticipationRevision.update({
      where: { id: revisionByMember.get(head.memberId)! },
      data: { effectiveAt: new Date('2025-01-01T00:00:00.000Z') },
    });
    await prisma.activityParticipationRevision.update({
      where: { id: revisionByMember.get(runnerUp.memberId)! },
      data: { effectiveAt: new Date('2025-01-02T00:00:00.000Z') },
    });

    // 起点也要钉住:head 现在确实是队首、且确实还是候补,后面的断言才有意义。
    expect(await identityOf(scenario.activityId, head.memberId)).toEqual(
      expect.objectContaining({ currentStatusCode: 'waitlisted', populationIncluded: false }),
    );
    return {
      activityId: scenario.activityId,
      positionId: scenario.positionId,
      holderRegistrationId,
      head,
      runnerUp,
    };
  }

  function holdActivityRootLock(activityId: string) {
    let markAcquired!: () => void;
    const acquired = new Promise<void>((resolve) => {
      markAcquired = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const done = prismaB.$transaction(
      async (tx) => {
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Activity" WHERE "id" = ${activityId} FOR UPDATE
        `;
        markAcquired();
        await gate;
      },
      { maxWait: 60_000, timeout: 60_000 },
    );
    return { acquired, release, done };
  }

  it('proves allocation concurrency uses two independent Prisma pools', async () => {
    expect(prisma).not.toBe(prismaB);
    const [[left], [right]] = await Promise.all([
      prisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
      prismaB.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
    ]);
    expect(left?.pid).not.toBe(right?.pid);
  });

  it('red-first: freezes a real submitted candidate through the managed allocation prepare HTTP route', async () => {
    const scenario = await createCandidateScenario();
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: 'batch4-allocation-submit-0001',
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);

    // The candidate must be created by the canonical HTTP command before the deadline, then the
    // deadline configuration advances. This is fixture setup, not a substitute for a production
    // registration or allocation write path.
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });

    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: 'batch4-allocation-prepare-0001',
        sessionId: scenario.sessionId,
      });

    // Before this Goal the schema exists but the managed three-stage HTTP runtime does not.
    expect(prepared.status).toBe(201);
  });

  it('red-first: rereads D-5 after the Activity lock before preparing an allocation batch', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-allocation-d5-submit-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });

    const lock = holdActivityRootLock(scenario.activityId);
    await lock.acquired;
    let released = false;
    const prepared = request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-allocation-d5-prepare-${sequence}`,
        sessionId: scenario.sessionId,
      })
      .then((response) => response);
    try {
      await waitForActivityRootLockWaiter();
      await prisma.user.update({
        where: { id: managerUserId },
        data: { status: UserStatus.DISABLED },
      });
      lock.release();
      released = true;

      const response = await prepared;
      expect(response.status).toBe(403);
      expect(response.body.code).toBe(BizCode.FORBIDDEN.code);
    } finally {
      if (!released) lock.release();
      await lock.done;
      await prisma.user.update({
        where: { id: managerUserId },
        data: { status: UserStatus.ACTIVE },
      });
      await prepared.catch(() => undefined);
    }
  });

  // 先用未建桶的原报名入口生成真实申请，再在合成场景初始化容量。
  // 本段不提前启用后续 first_come 自报待审规则。
  // 场景使用独立活动。复用同一名真实登录的对照队员，避免反复登录挤占后续用例的限流额度。
  let reviewPeer: Awaited<ReturnType<typeof createActiveApplicant>> | undefined;
  const queueMembers = new Map<string, Awaited<ReturnType<typeof createActiveApplicant>>>();
  async function pendingReviewFixture(multiple: boolean, includeManager = false) {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'first_come',
      deferCapacity: true,
    });
    const { activityId } = scenario;
    const sessions = [scenario];
    for (const label of multiple ? ['afternoon', 'evening'] : []) {
      const session = await prisma.activitySession.create({
        data: {
          activityId,
          code: label,
          name: label,
          startAt: FAR.startAt,
          endAt: FAR.endAt,
          locationText: '合成活动',
          capacity: 1,
          checkInOpenAt: FAR.startAt,
          checkInCloseAt: FAR.endAt,
          checkOutOpenAt: FAR.startAt,
          checkOutCloseAt: FAR.endAt,
          locationRequired: false,
          locationPolicySourceCode: 'activity',
          statusCode: 'scheduled',
        },
      });
      const position = await prisma.activitySessionPosition.create({
        data: {
          activityId,
          sessionId: session.id,
          code: label,
          name: label,
          attendanceRoleCode: 'volunteer',
          capacity: 1,
        },
      });
      sessions.push({ activityId, sessionId: session.id, positionId: position.id });
    }
    const other = (reviewPeer ??= await createActiveApplicant('review-peer', 'level-1'));
    async function submit(auth: string, memberId: string, selected: typeof sessions) {
      const key = 'submit-' + activityId + memberId;
      const response = await request(httpServer(app))
        .post(registrationPath(activityId))
        .set('Authorization', auth)
        .send({
          operationKey: key,
          formVersion: null,
          answers: [],
          preferences: selected.map(({ sessionId, positionId }) => ({
            sessionId,
            positionIds: [positionId],
          })),
        })
        .expect(201);
      const id = response.body.data.registrationId as string;
      const targets = await prisma.activityParticipationIdentity.findMany({
        where: { registrationId: id },
      });
      expect(targets).toHaveLength(selected.length);
      return selected.map(({ sessionId }) => {
        const target = targets.find((item) => item.sessionId === sessionId)!;
        expect(target.currentStatusCode).toBe('pending');
        return {
          id,
          sessionId,
          body: {
            operationKey: 'decide-' + target.id,
            participationIdentityId: target.id,
            expectedIdentityRevision: target.currentRevision,
            reviewNote: '合成审批',
          },
        };
      });
    }
    const own = await submit(applicantAuth, applicantMemberId, sessions);
    const [peer] = await submit(other.auth, other.memberId, [scenario]);
    const manager = includeManager
      ? (await submit(managerAuth, managerMemberId, [scenario]))[0]
      : undefined;
    await prisma.activityCapacityBucket.createMany({
      data: [
        { activityId, scopeTypeCode: 'activity_person', scopeId: activityId, capacity: 1 },
        ...sessions.flatMap(({ sessionId, positionId }) => [
          { activityId, scopeTypeCode: 'session_participation', scopeId: sessionId, capacity: 1 },
          { activityId, scopeTypeCode: 'position_participation', scopeId: positionId, capacity: 1 },
        ]),
      ],
    });
    const root = `/api/app/v1/my/managed-activities/${activityId}/registrations`;
    const review = (target: typeof peer, action = 'approve', instance = app, auth = managerAuth) =>
      request(httpServer(instance))
        .patch(`${root}/${target.id}/sessions/${target.sessionId}/${action}`)
        .set('Authorization', auth)
        .send(target.body);
    return { activityId, root, own, peer, review, sessions, manager };
  }

  it('同一报名逐场审核，先前场次的实占和打卡保留，旧歧义单项无写，撤权后不可重放', async () => {
    const {
      activityId,
      root,
      own: [am, pm, eve],
      peer,
      review,
    } = await pendingReviewFixture(true);
    const list = async (query: string) =>
      (
        await request(httpServer(app))
          .get(root + '?' + query)
          .set('Authorization', managerAuth)
          .expect(200)
      ).body.data;
    expect((await list('reviewPendingOnly=true&pageSize=1')).total).toBe(2);
    const original = await prisma.activityRegistrationRevision.findMany({
      where: { registrationId: am.id },
    });
    await request(httpServer(app))
      .patch(root + '/' + am.id + '/reject')
      .set('Authorization', managerAuth)
      .send({ reviewNote: '禁止整单拒绝' })
      .expect(409);
    const bulk = await request(httpServer(app))
      .patch(root + '/bulk-reject')
      .set('Authorization', managerAuth)
      .send({ ids: [am.id, peer.id], reviewNote: '逐项处理' })
      .expect(200);
    expect(bulk.body.data.succeeded).toEqual([peer.id]);
    expect(bulk.body.data.failed).toEqual([
      expect.objectContaining({
        id: am.id,
        code: BizCode.ACTIVITY_REGISTRATION_V11_FLOW_REQUIRED.code,
      }),
    ]);
    expect(
      await prisma.activityParticipationRevision.count({
        where: { identity: { registrationId: am.id } },
      }),
    ).toBe(3);
    const [first, retry] = await Promise.all([
      review(am).expect(200),
      review(am, 'approve', appB).expect(200),
    ]);
    expect(retry.body.data).toEqual(first.body.data);
    expect(first.body.data.statusCode).toBe('pass');
    const before = await prisma.activityParticipationIdentity.findUniqueOrThrow({
      where: { id: am.body.participationIdentityId },
    });
    const punch = await prisma.attendancePunchEvent.create({
      data: {
        activityId,
        sessionId: am.sessionId,
        participationIdentityId: before.id,
        memberId: applicantMemberId,
        positionId: before.currentPositionId,
        eventTypeCode: 'check_in',
        sourceCode: 'staff_scan',
        occurredAt: FAR.startAt,
        receivedAt: FAR.startAt,
        operatorUserId: managerUserId,
        eventKey: 'check-in-' + activityId,
        requestHash: 'a'.repeat(64),
        evidenceRevision: 0,
      },
    });
    const page = await list('reviewPendingOnly=true&pageSize=1');
    expect(page.total).toBe(1);
    expect(page.items[0].statusCode).toBe('pass');
    expect(
      page.items[0].reviewTargets.map((t: { sessionId: string }) => t.sessionId).sort(),
    ).toEqual([pm.sessionId, eve.sessionId].sort());
    expect((await list('statusCode=pending')).total).toBe(0);
    await review({ ...pm, sessionId: eve.sessionId }).expect(409);
    await review({ ...pm, body: { ...pm.body, expectedIdentityRevision: 99 } }).expect(409);
    const approved = await review(pm).expect(200);
    await review(
      { ...eve, body: { ...eve.body, operationKey: pm.body.operationKey } },
      'reject',
    ).expect(409);
    await review(eve, 'reject').expect(200);
    expect((await review(pm, 'approve', appB).expect(200)).body.data).toEqual(approved.body.data);
    expect((await list('reviewPendingOnly=true')).total).toBe(0);
    expect(
      await prisma.activityParticipationIdentity.findUnique({ where: { id: before.id } }),
    ).toEqual(before);
    expect(await prisma.attendancePunchEvent.findUnique({ where: { id: punch.id } })).toEqual(
      punch,
    );
    expect(
      await prisma.activityRegistrationRevision.findMany({ where: { registrationId: am.id } }),
    ).toEqual(original);
    expect(
      await prisma.capacityReservation.count({
        where: { bucket: { activityId }, status: 'active' },
      }),
    ).toBe(5);
    expect(
      await prisma.auditLog.count({ where: { resourceId: am.id, event: 'registration.review' } }),
    ).toBe(3);
    expect(
      await prisma.notificationOutboxIntent.count({
        where: { aggregateId: am.id, eventKey: { startsWith: 'registration-session-review:' } },
      }),
    ).toBe(3);
    await prisma.activityResponsibilityAssignment.updateMany({
      where: { activityId, memberId: managerMemberId },
      data: { status: 'revoked', endedAt: new Date() },
    });
    await review(pm).expect(403);
    await request(httpServer(app))
      .get(root + '?reviewPendingOnly=true')
      .set('Authorization', managerAuth)
      .expect(403);
  });

  let reviewAdminAuth: string | undefined;
  async function reviewAdmin() {
    if (reviewAdminAuth) return reviewAdminAuth;
    const su = await createTestUser(app, {
      username: 'session-review-admin',
      role: Role.SUPER_ADMIN,
    });
    reviewAdminAuth = (await loginAs(app, su.username)).authHeader;
    return reviewAdminAuth;
  }

  it('后台按报名去重后分页，通知写入失败回滚决定、审计和实占，原键可重试', async () => {
    const {
      activityId,
      own: [one],
      review,
    } = await pendingReviewFixture(true);
    const auth = await reviewAdmin();
    const adminRoot = '/api/admin/v1/activities/' + activityId + '/registrations';
    for (const url of [adminRoot, '/api/admin/v1/registrations']) {
      const pages = await Promise.all(
        [1, 2].map((page) =>
          request(httpServer(app))
            .get(url)
            .query({
              ...(url === adminRoot ? {} : { activityId }),
              reviewPendingOnly: true,
              pageSize: 1,
              page,
            })
            .set('Authorization', auth)
            .expect(200),
        ),
      );
      const items = pages.map((page) => page.body.data.items[0]);
      expect(pages.map((page) => page.body.data.total)).toEqual([2, 2]);
      expect(new Set(items.map((item) => item.id)).size).toBe(2);
      expect(items.find((item) => item.id === one.id).reviewTargets).toHaveLength(3);
    }
    const mock = jest
      .spyOn(app.get(ActivityRegistrationNotificationProducer), 'enqueueSessionReview')
      .mockRejectedValueOnce(new Error('synthetic outbox failure'));
    try {
      await review(one).expect(500);
      expect(mock).toHaveBeenCalledTimes(1);
    } finally {
      mock.mockRestore();
    }
    expect(await prisma.capacityReservation.count({ where: { bucket: { activityId } } })).toBe(0);
    expect(
      await prisma.auditLog.count({ where: { resourceId: one.id, event: 'registration.review' } }),
    ).toBe(0);
    expect(
      await prisma.activityParticipationRevision.count({
        where: { identityId: one.body.participationIdentityId },
      }),
    ).toBe(1);
    await request(httpServer(app))
      .patch(adminRoot + '/' + one.id + '/sessions/' + one.sessionId + '/approve')
      .set('Authorization', auth)
      .send(one.body)
      .expect(200);
    await review(one).expect(409);
  });

  it.each(['legacy', 'session'])(
    '逐场全拒后重开，原申请键与志愿不变，后台可拒，%s 只办理剩余场次',
    async (mode) => {
      const { activityId, own, root, review, sessions } = await pendingReviewFixture(true);
      const [am, pm, eve] = own;
      const original = await prisma.activityRegistrationRevision.findMany({
        where: { registrationId: am.id },
      });
      for (const target of own) await review(target, 'reject').expect(200);
      const su = await createTestUser(app, {
        username: 'review-reopen-admin-' + mode,
        role: Role.SUPER_ADMIN,
      });
      const auth = (await loginAs(app, su.username)).authHeader;
      const admin = '/api/admin/v1/activities/' + activityId + '/registrations';
      const approveOld = () =>
        request(httpServer(app))
          .patch(root + '/' + am.id + '/approve')
          .set('Authorization', managerAuth)
          .send({});
      await request(httpServer(app))
        .post(root + '/' + am.id + '/reopen')
        .set('Authorization', managerAuth)
        .expect(200);
      await approveOld().expect(409);
      await prisma.activitySessionPosition.update({
        where: { id: sessions[0].positionId },
        data: { genderRequirementCode: 'female' },
      });
      await prisma.memberProfile.upsert({
        where: { memberId: applicantMemberId },
        create: { memberId: applicantMemberId, volunteerNo: 'TEST-AM' },
        update: { genderCode: null },
      });
      for (const url of [root, admin]) {
        const page = await request(httpServer(app))
          .get(url + '?reviewPendingOnly=true')
          .set('Authorization', url === root ? managerAuth : auth)
          .expect(200);
        const mine = page.body.data.items.find(
          (r: { registrationId?: string; id?: string }) => (r.registrationId ?? r.id) === am.id,
        );
        expect(mine.reviewTargets).toHaveLength(3);
        for (const t of mine.reviewTargets) {
          expect(t.identityRevision).toBe(3);
          expect(t.canApprove).toBe(t.sessionId !== am.sessionId);
          expect(t.canReject).toBe(true);
        }
      }
      const again = (t: typeof am) => ({
        ...t,
        body: {
          ...t.body,
          expectedIdentityRevision: 3,
          operationKey: 'again-' + t.body.operationKey,
        },
      });
      const adminReject = () =>
        request(httpServer(app))
          .patch(admin + '/' + eve.id + '/sessions/' + eve.sessionId + '/reject')
          .set('Authorization', auth)
          .send(again(eve).body);
      const rejected = await adminReject().expect(200);
      expect((await adminReject().expect(200)).body.data).toEqual(rejected.body.data);
      await review(again(pm), 'reject').expect(200);
      await approveOld().expect(409);
      await prisma.activitySessionPosition.update({
        where: { id: sessions[0].positionId },
        data: { genderRequirementCode: 'any' },
      });
      if (mode === 'legacy') await approveOld().expect(200);
      else await review(again(am)).expect(200);
      expect(
        await prisma.activityParticipationIdentity.findUnique({
          where: { id: am.body.participationIdentityId },
        }),
      ).toMatchObject({
        currentPositionId: sessions[0].positionId,
        currentStatusCode: 'pass',
        currentRevision: 4,
      });
      expect(
        await prisma.activityRegistrationRevision.findMany({ where: { registrationId: am.id } }),
      ).toEqual(original);
      expect(
        await prisma.activityParticipationRevision.count({
          where: { identityId: eve.body.participationIdentityId },
        }),
      ).toBe(4);
    },
  );

  it.each([
    'reject',
    'withdraw',
    'restore',
    'blocked-reject',
    'blocked-withdraw',
    'open',
    'last-approve',
    'last-reject',
    'sealed-after',
    'terminated-after',
    'punched-after',
    'end',
    'cross',
    'sealed',
  ])('人工录取释放后按序待审，后报及新旧审核均不可插队，%s 后轮到下一位', async (exit) => {
    const {
      activityId,
      own: [holder],
      peer,
      root,
      review,
      sessions: [session, later],
    } = await pendingReviewFixture(exit === 'cross');
    const receipt = await review(holder).expect(200);
    const blocked = exit.startsWith('blocked') || exit === 'restore';
    const queue = async (label: string, selected = session) => {
      const role = label.split('-')[0];
      const applicant = queueMembers.get(role) ?? (await createActiveApplicant(label, 'level-1'));
      queueMembers.set(role, applicant);
      // 登录可复用，资格不继承上一例。尤其 restore 排在 blocked 前时，队首仍须失格。
      await prisma.memberProfile.updateMany({
        where: { memberId: applicant.memberId, genderCode: { not: null } },
        data: { genderCode: null },
      });
      if (role === 'late' && blocked)
        await prisma.memberProfile.upsert({
          where: { memberId: applicant.memberId },
          create: { memberId: applicant.memberId, volunteerNo: 'V-later', genderCode: 'female' },
          update: { genderCode: 'female' },
        });
      const response = await request(httpServer(app))
        .post(registrationPath(activityId))
        .set('Authorization', applicant.auth)
        .send({
          operationKey: activityId + label,
          formVersion: null,
          answers: [],
          preferences: [{ sessionId: selected.sessionId, positionIds: [selected.positionId] }],
        })
        .expect(201);
      const id = response.body.data.registrationId as string;
      const read = () =>
        prisma.activityParticipationIdentity.findFirstOrThrow({ where: { registrationId: id } });
      const identity = await read();
      expect(identity.currentStatusCode).toBe('waitlisted');
      return {
        id,
        auth: applicant.auth,
        read,
        sessionId: selected.sessionId,
        body: {
          operationKey: 'review-' + identity.id,
          participationIdentityId: identity.id,
          expectedIdentityRevision: identity.currentRevision,
          reviewNote: '合成测试',
        },
      };
    };
    const first = await queue('first-' + exit),
      second = await queue('next-' + exit, exit === 'cross' ? later : session);
    await review(first).expect(409);
    const cancel = (id: string, auth: string) =>
      request(httpServer(app))
        .patch('/api/app/v1/my/registrations/' + id + '/cancel')
        .set('Authorization', auth)
        .send({ cancelReason: '退出' })
        .expect(200);
    if (blocked) {
      const memberId = (await second.read()).memberId;
      await prisma.memberProfile.upsert({
        where: { memberId },
        create: { memberId, volunteerNo: 'V-' + exit, genderCode: 'female' },
        update: { genderCode: 'female' },
      });
      await prisma.activitySessionPosition.update({
        where: { id: session.positionId },
        data: { genderRequirementCode: 'female' },
      });
    }
    const expectPromotion = async (id: string, count: number) => {
      expect(
        await prisma.auditLog.count({
          where: {
            resourceId: id,
            event: 'registration.review',
            context: { path: ['extra', 'operation'], equals: 'allocation_promotion' },
          },
        }),
      ).toBe(count);
      expect(
        await prisma.notificationOutboxIntent.count({
          where: { aggregateId: id, eventKey: { startsWith: 'waitlist-promote:' } },
        }),
      ).toBe(count);
      expect(
        await prisma.notificationOutboxIntent.count({
          where: { aggregateId: id, eventKey: { startsWith: 'registration-session-review:' } },
        }),
      ).toBe(0);
    };
    const restored = [
      'open',
      'last-approve',
      'last-reject',
      'sealed-after',
      'terminated-after',
      'punched-after',
    ].includes(exit);
    if (restored || ['end', 'cross', 'sealed'].includes(exit)) {
      // 业务时刻略晚于数据库事务时钟，让跨场测试能识别误用 CURRENT_TIMESTAMP 的情况。
      const now = new Date(Date.now() + 30000);
      const startAt = new Date(now.getTime() - 60000);
      const endAt = restored || exit === 'sealed' ? new Date(now.getTime() + 60000) : now;
      await prisma.activity.update({
        where: { id: activityId },
        data: { startAt, registrationDeadline: new Date(startAt.getTime() - 60000) },
      });
      await prisma.activitySession.update({
        where: { id: session.sessionId },
        data: {
          startAt,
          endAt,
          checkInOpenAt: startAt,
          checkInCloseAt: endAt,
          checkOutOpenAt: startAt,
          checkOutCloseAt: endAt,
        },
      });
      const seal = async () => {
        await prisma.evidenceSeal.create({
          data: {
            activityId,
            sealRevision: 1,
            evidenceRevision: 0,
            populationRevision: 1,
            workflowRevision: 0,
            allWindowsClosedAt: now,
            openSegmentCount: 0,
            manualReviewPendingCount: 0,
            populationCountDistinct: 1,
            populationCountBySession: { [session.sessionId]: 1 },
            contentHash: 'synthetic-' + activityId,
            statusCode: 'active',
            sealedByUserId: managerUserId,
            sealedAt: now,
          },
        });
      };
      if (exit === 'sealed') await seal();
      const adminAuth = restored ? await reviewAdmin() : managerAuth;
      freezeSystemTime(now);
      try {
        await request(httpServer(app))
          .patch(root + '/' + holder.id + '/cancel')
          .set('Authorization', managerAuth)
          .send({ cancelReason: '负责人核实缺席' })
          .expect(200);
        expect(await first.read()).toMatchObject({
          currentStatusCode: restored ? 'pending' : 'waitlisted',
          populationIncluded: false,
          capacityReservationId: null,
        });
        expect(await second.read()).toMatchObject({
          currentStatusCode: exit === 'cross' ? 'pending' : 'waitlisted',
          populationIncluded: false,
          capacityReservationId: null,
        });
        await expectPromotion(first.id, restored ? 1 : 0);
        await expectPromotion(second.id, exit === 'cross' ? 1 : 0);
        expect(
          await prisma.capacityReservation.count({
            where: { bucket: { activityId }, status: 'active' },
          }),
        ).toBe(0);
        if (!restored) return;
        const head = await first.read();
        const target = {
          ...first,
          body: { ...first.body, expectedIdentityRevision: head.currentRevision },
        };
        const at = (offset: number) => {
          restoreSystemTime();
          freezeSystemTime(new Date(endAt.getTime() + offset));
        };
        at(-1);
        const admin = '/api/admin/v1/activities/' + activityId + '/registrations';
        const list = async (url: string, auth: string) =>
          (
            await request(httpServer(app))
              .get(url)
              .query({
                ...(url === '/api/admin/v1/registrations' ? { activityId } : {}),
                reviewPendingOnly: true,
                pageSize: 1,
              })
              .set('Authorization', auth)
              .expect(200)
          ).body.data;
        expect((await list(root, managerAuth)).total).toBe(2);
        expect((await list(admin, adminAuth)).total).toBe(2);
        if (exit === 'last-approve' || exit === 'last-reject') {
          await review(target, exit === 'last-approve' ? 'approve' : 'reject').expect(200);
          expect((await first.read()).currentStatusCode).toBe(
            exit === 'last-approve' ? 'pass' : 'rejected',
          );
          expect((await second.read()).currentStatusCode).toBe(
            exit === 'last-approve' ? 'waitlisted' : 'pending',
          );
          return;
        }
        if (exit === 'sealed-after') await seal();
        if (exit === 'terminated-after') {
          await prisma.activitySession.update({
            where: { id: first.sessionId },
            data: { statusCode: 'terminated', terminationCheckOutDeadline: endAt },
          });
        }
        if (exit === 'punched-after') {
          await prisma.attendancePunchEvent.create({
            data: {
              activityId,
              sessionId: first.sessionId,
              participationIdentityId: head.id,
              memberId: head.memberId,
              eventTypeCode: 'check_in',
              sourceCode: 'staff_scan',
              occurredAt: now,
              receivedAt: now,
              operatorUserId: managerUserId,
              eventKey: 'guard-' + activityId,
              requestHash: 'b'.repeat(64),
              evidenceRevision: 0,
            },
          });
        }
        const ids = [holder.id, first.id, second.id, peer.id];
        const snapshot = () =>
          Promise.all([
            prisma.activityRegistration.findMany({ where: { activityId }, orderBy: { id: 'asc' } }),
            prisma.activityParticipationIdentity.findMany({
              where: { activityId },
              orderBy: { id: 'asc' },
            }),
            prisma.activityParticipationRevision.count({ where: { identity: { activityId } } }),
            prisma.activityCapacityBucket.findMany({
              where: { activityId },
              orderBy: { id: 'asc' },
            }),
            prisma.capacityReservation.findMany({
              where: { bucket: { activityId } },
              orderBy: { id: 'asc' },
            }),
            prisma.activityEvidenceState.findUnique({ where: { activityId } }),
            prisma.auditLog.count({
              where: { resourceId: { in: ids }, event: 'registration.review' },
            }),
            prisma.notificationOutboxIntent.count({ where: { aggregateId: { in: ids } } }),
          ]);
        const unchanged = await snapshot();
        const write = (base: string, auth: string, path: string, body: object) =>
          request(httpServer(app))
            .patch(base + '/' + path)
            .set('Authorization', auth)
            .send(body);
        if (exit === 'open') {
          // 请求提前一毫秒进入事务，在活动行锁上跨过截止时刻。
          const lock = holdActivityRootLock(activityId);
          await lock.acquired;
          const pending = write(root, managerAuth, first.id + '/approve', {}).then((res) => res);
          try {
            await waitForActivityRootLockWaiter();
            at(0);
          } finally {
            lock.release();
            await lock.done;
          }
          expect((await pending).status).toBe(409);
        }
        for (const offset of exit === 'open' ? [0, 1] : [-1]) {
          at(offset);
          const total = exit === 'punched-after' ? 1 : 0;
          for (const [base, auth] of [
            [root, managerAuth],
            [admin, adminAuth],
          ]) {
            expect((await list(base, auth)).total).toBe(total);
            if (exit === 'open') {
              await write(base, auth, second.id + '/reject', {
                reviewNote: '截止后不清候补',
              }).expect(409);
            }
            for (const action of ['approve', 'reject']) {
              const note = { reviewNote: '核截止' };
              await write(base, auth, first.id + '/' + action, note).expect(409);
              await write(
                base,
                auth,
                first.id + '/sessions/' + first.sessionId + '/' + action,
                target.body,
              ).expect(409);
              const bulk = await write(base, auth, 'bulk-' + action, {
                ids: [first.id],
                ...note,
              }).expect(200);
              expect(bulk.body.data.succeeded).toEqual([]);
              expect(bulk.body.data.failed).toEqual([
                expect.objectContaining({
                  id: first.id,
                  code: BizCode.ACTIVITY_REGISTRATION_STATUS_INVALID.code,
                }),
              ]);
            }
          }
          expect((await list('/api/admin/v1/registrations', adminAuth)).total).toBe(total);
          expect((await review(holder).expect(200)).body.data).toEqual(receipt.body.data);
          await review({ ...holder, body: { ...holder.body, reviewNote: '变参' } }).expect(409);
          await review({
            ...holder,
            body: { ...holder.body, operationKey: 'new-' + holder.id },
          }).expect(409);
          expect(await snapshot()).toEqual(unchanged);
        }
      } finally {
        restoreSystemTime();
      }
      return;
    }
    await cancel(holder.id, applicantAuth);
    await expectPromotion(first.id, 1);
    await expectPromotion(second.id, 0);
    expect(await first.read()).toMatchObject({
      currentStatusCode: 'pending',
      populationIncluded: false,
      capacityReservationId: null,
    });
    expect((await second.read()).currentStatusCode).toBe('waitlisted');
    await queue('late-' + exit);
    const page = await request(httpServer(app))
      .get(root + '?reviewPendingOnly=true')
      .set('Authorization', managerAuth)
      .expect(200);
    const flags = (id: string) =>
      page.body.data.items.find((r: { registrationId: string }) => r.registrationId === id)
        .reviewTargets[0];
    expect(flags(peer.id)).toMatchObject({ canApprove: false, canReject: true });
    expect(flags(first.id)).toMatchObject({ canApprove: !blocked, canReject: true });
    if (blocked) {
      const before = await first.read();
      const command = {
        ...first,
        body: { ...first.body, expectedIdentityRevision: before.currentRevision },
      };
      const oldFirst = () =>
        request(httpServer(app))
          .patch(root + '/' + first.id + '/approve')
          .set('Authorization', managerAuth)
          .send({});
      for (const res of [await oldFirst().expect(409), await review(command).expect(409)]) {
        expect(res.body.code).toBe(BizCode.ACTIVITY_REGISTRATION_GENDER_MISMATCH.code);
      }
      expect(await first.read()).toEqual(before);
      expect((await second.read()).currentStatusCode).toBe('waitlisted');
      expect(
        await prisma.capacityReservation.count({
          where: { bucket: { activityId }, status: 'active' },
        }),
      ).toBe(0);
      if (exit === 'restore') {
        await prisma.memberProfile.upsert({
          where: { memberId: before.memberId },
          create: { memberId: before.memberId, volunteerNo: 'V-restored', genderCode: 'female' },
          update: { genderCode: 'female' },
        });
        const refreshed = await request(httpServer(app))
          .get(root + '?reviewPendingOnly=true')
          .set('Authorization', managerAuth)
          .expect(200);
        expect(
          refreshed.body.data.items.find(
            (r: { registrationId: string }) => r.registrationId === first.id,
          ).reviewTargets[0].canApprove,
        ).toBe(true);
        await review(command).expect(200);
        expect((await first.read()).currentStatusCode).toBe('pass');
        expect((await second.read()).currentStatusCode).toBe('waitlisted');
        return;
      }
    }
    const old = () =>
      request(httpServer(app))
        .patch(root + '/' + peer.id + '/approve')
        .set('Authorization', managerAuth)
        .send({});
    await Promise.all([old().expect(409), review(peer, 'approve', appB).expect(409)]);
    expect(
      await prisma.capacityReservation.count({
        where: { bucket: { activityId }, status: 'active' },
      }),
    ).toBe(0);
    if (exit.endsWith('reject'))
      await review(
        {
          ...first,
          body: { ...first.body, expectedIdentityRevision: (await first.read()).currentRevision },
        },
        'reject',
      ).expect(200);
    else await cancel(first.id, first.auth);
    await expectPromotion(second.id, 1);
    const next = await second.read();
    expect(next).toMatchObject({
      currentStatusCode: 'pending',
      capacityReservationId: null,
      populationIncluded: false,
    });
    const results = await Promise.all([
      old(),
      review(
        { ...second, body: { ...second.body, expectedIdentityRevision: next.currentRevision } },
        'approve',
        appB,
      ),
    ]);
    expect(results.map((r) => r.status)).toEqual([409, 200]);
    expect(
      await prisma.capacityReservation.count({
        where: { bucket: { activityId }, status: 'active' },
      }),
    ).toBe(3);
  });

  it('同单前场已截止，只展示及办理其他有效场次，前场申请原样保留', async () => {
    const {
      own: [am, pm, eve],
      review,
      root,
      activityId,
    } = await pendingReviewFixture(true);
    const endAt = new Date(Date.now() + 30000);
    const startAt = new Date(endAt.getTime() - 60000);
    await prisma.activity.update({
      where: { id: activityId },
      data: { startAt, registrationDeadline: new Date(startAt.getTime() - 60000) },
    });
    await prisma.activitySession.update({
      where: { id: am.sessionId },
      data: {
        startAt,
        endAt,
        checkInOpenAt: startAt,
        checkInCloseAt: endAt,
        checkOutOpenAt: startAt,
        checkOutCloseAt: endAt,
      },
    });
    const read = () =>
      prisma.activityParticipationIdentity.findUniqueOrThrow({
        where: { id: am.body.participationIdentityId },
      });
    const before = await read();
    freezeSystemTime(endAt);
    try {
      const list = await request(httpServer(app))
        .get(root + '?reviewPendingOnly=true&pageSize=1')
        .set('Authorization', managerAuth)
        .expect(200);
      expect(list.body.data.total).toBe(1);
      expect(
        list.body.data.items[0].reviewTargets
          .map((item: { sessionId: string }) => item.sessionId)
          .sort(),
      ).toEqual([pm.sessionId, eve.sessionId].sort());
      await review(am).expect(409);
      await review(am, 'reject').expect(409);
      await review(pm).expect(200);
      await review(eve, 'reject').expect(200);
      expect(await read()).toEqual(before);
      expect(
        await prisma.activityParticipationRevision.count({ where: { identityId: before.id } }),
      ).toBe(1);
    } finally {
      restoreSystemTime();
    }
  });

  it('只读后台看不到待审计数，临时授权后可审拒，换绑或收权不得重放，本人报名仍可见', async () => {
    const {
      activityId,
      root,
      own: [target],
      manager,
    } = await pendingReviewFixture(false, true);
    const managed = await request(httpServer(app))
      .get(root + '?reviewPendingOnly=true')
      .set('Authorization', managerAuth)
      .expect(200);
    expect(managed.body.data.items).toContainEqual(
      expect.objectContaining({ registrationId: manager?.id }),
    );
    const user = await createTestUser(app, { username: 'session-readonly', role: Role.ADMIN });
    const seed = await seedBizAdminPermissionsAndRole(app);
    await grantBizAdminToUser(app, user.id, seed.bizAdminRoleId, {
      includeLegacyActivityActions: false,
    });
    const auth = (await loginAs(app, user.username)).authHeader;
    const list = () =>
      request(httpServer(app))
        .get('/api/admin/v1/registrations')
        .query({ activityId, pageSize: 1, reviewPendingOnly: true })
        .set('Authorization', auth)
        .expect(200);
    expect((await list()).body.data).toMatchObject({ total: 0, items: [] });
    const reject = () =>
      request(httpServer(app))
        .patch(
          '/api/admin/v1/activities/' +
            activityId +
            '/registrations/' +
            target.id +
            '/sessions/' +
            target.sessionId +
            '/reject',
        )
        .set('Authorization', auth)
        .send(target.body);
    await reject().expect(403);
    await grantLegacyActivityActionsToUser(app, user.id);
    expect((await list()).body.data).toMatchObject({
      total: 3,
      items: [expect.objectContaining({ reviewTargets: expect.any(Array) })],
    });
    await reject().expect(200);
    const next = await prisma.member.create({
      data: {
        memberNo: 'SESSION-REVIEW-REBOUND',
        ...memberIdentityData('Rebound'),
        status: MemberStatus.ACTIVE,
      },
    });
    await prisma.user.update({ where: { id: user.id }, data: { memberId: next.id } });
    const conflict = await reject().expect(409);
    expect(conflict.body.code).toBe(BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT.code);
    await prisma.roleBinding.updateMany({
      where: {
        principalType: PrincipalType.USER,
        principalId: user.id,
        role: { code: 'test-legacy-activity-actions' },
      },
      data: { status: BindingStatus.SUSPENDED },
    });
    await reject().expect(403);
    expect((await list()).body.data).toMatchObject({ total: 0, items: [] });
    expect(
      await prisma.activityParticipationRevision.count({
        where: { identityId: target.body.participationIdentityId },
      }),
    ).toBe(2);
    expect(
      await prisma.auditLog.count({
        where: { resourceId: target.id, event: 'registration.review' },
      }),
    ).toBe(1);
  });

  async function withOnsite(run: (onsite: INestApplication) => Promise<void>) {
    const originalWorkflow = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    const originalInsurance = process.env.INSURANCE_ENFORCEMENT_ENABLED;
    // 同套应用共用 Passport 的 jwt 注册项。临时应用会覆盖它，关闭前交还给原实例。
    const previous = appB.get(JwtStrategy);
    const getRegistry: unknown = Reflect.get(previous, 'getPassportInstance');
    if (typeof getRegistry !== 'function') throw new Error('缺少 Passport 注册表入口');
    const registry: unknown = Reflect.apply(getRegistry, previous, []);
    if (!registry || typeof registry !== 'object') throw new Error('缺少 Passport 注册表');
    const lookup: unknown = Reflect.get(registry, '_strategy');
    const use: unknown = Reflect.get(registry, 'use');
    if (typeof lookup !== 'function' || typeof use !== 'function') {
      throw new Error('无法核对或恢复 JWT 策略');
    }
    const currentJwt = (): unknown => Reflect.apply(lookup, registry, ['jwt']);
    expect(currentJwt() === previous).toBe(true);
    let onsite: INestApplication | undefined;
    const failures: unknown[] = [];
    function cleanup(action: () => void) {
      try {
        action();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
      process.env.INSURANCE_ENFORCEMENT_ENABLED = 'true';
      onsite = await createTestApp();
    } catch (error) {
      failures.push(error);
    }
    cleanup(() => {
      if (originalInsurance === undefined) delete process.env.INSURANCE_ENFORCEMENT_ENABLED;
      else process.env.INSURANCE_ENFORCEMENT_ENABLED = originalInsurance;
    });
    cleanup(() => {
      if (originalWorkflow === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
      else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = originalWorkflow;
    });
    if (onsite && !failures.length) {
      try {
        expect(currentJwt() === onsite.get(JwtStrategy)).toBe(true);
        await run(onsite);
      } catch (error) {
        failures.push(error);
      }
      cleanup(restoreSystemTime);
    }
    cleanup(() => {
      Reflect.apply(use, registry, ['jwt', previous]);
    });
    try {
      await onsite?.close();
    } catch (error) {
      failures.push(error);
    }
    cleanup(() => expect(currentJwt() === previous).toBe(true));
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, '现场用例发生多个错误', { cause: failures[0] });
    }
  }

  it('错时场次通过真实代签到后只复核后场资格，早场打卡、身份和名额保留', async () => {
    const {
      activityId,
      own: [am, pm, eve],
      sessions,
      review,
      root,
    } = await pendingReviewFixture(true);
    await review(am).expect(200);
    const start = FAR.startAt.getTime();
    const at = (minutes: number) => new Date(start + minutes * 60000);
    for (const [index, t] of [am, pm, eve].entries()) {
      const offset = index * 80;
      await prisma.activitySession.update({
        where: { id: t.sessionId },
        data: {
          startAt: at(offset),
          endAt: at(offset + 60),
          checkInOpenAt: at(offset - 10),
          checkInCloseAt: at(offset + 20),
          checkOutOpenAt: at(offset + 40),
          checkOutCloseAt: at(offset + 70),
        },
      });
    }
    await withOnsite(async (onsite) => {
      freezeSystemTime(at(1));
      const live = (await loginAs(onsite, 'batch4-allocation-manager')).authHeader;
      await request(httpServer(onsite))
        .post(
          '/api/app/v1/my/managed-activities/' +
            activityId +
            '/onsite/sessions/' +
            am.sessionId +
            '/proxy-punch',
        )
        .set('Authorization', live)
        .send({
          actionCode: 'check_in',
          eventKey: 'review-live-' + activityId,
          participationIdentityId: am.body.participationIdentityId,
          reason: '负责人现场签到',
        })
        .expect(201);
      const before = await prisma.activityParticipationIdentity.findUniqueOrThrow({
        where: { id: am.body.participationIdentityId },
      });
      const events = await prisma.attendancePunchEvent.findMany({
        where: { participationIdentityId: before.id },
      });
      expect(events).toHaveLength(1);
      restoreSystemTime();
      freezeSystemTime(at(65));
      const later = (await loginAs(onsite, 'batch4-allocation-manager')).authHeader;
      await request(httpServer(onsite))
        .patch(root + '/' + am.id + '/reject')
        .set('Authorization', later)
        .send({ reviewNote: '禁止整单拒绝' })
        .expect(409);
      await prisma.activitySessionPosition.update({
        where: { id: sessions[1].positionId },
        data: { genderRequirementCode: 'female' },
      });
      await prisma.memberProfile.upsert({
        where: { memberId: applicantMemberId },
        create: { memberId: applicantMemberId, volunteerNo: 'TEST-PM' },
        update: { genderCode: null },
      });
      const denied = await review(pm, 'approve', onsite, later).expect(409);
      expect(denied.body.code).toBe(BizCode.ACTIVITY_REGISTRATION_GENDER_MISMATCH.code);
      expect(
        await prisma.activityParticipationRevision.count({
          where: { identityId: pm.body.participationIdentityId },
        }),
      ).toBe(1);
      await prisma.activitySessionPosition.update({
        where: { id: sessions[1].positionId },
        data: { genderRequirementCode: 'any' },
      });
      // 旧申请没有绑定保险证据，后来增加强制保险要求，名单仍可拒绝但不可通过。
      await prisma.activity.update({
        where: { id: activityId },
        data: { requiresInsurance: true },
      });
      const pending = await request(httpServer(onsite))
        .get(root + '?reviewPendingOnly=true')
        .set('Authorization', later)
        .expect(200);
      const mixed = pending.body.data.items.find(
        (r: { registrationId: string }) => r.registrationId === pm.id,
      );
      expect(mixed.reviewTargets).toContainEqual(
        expect.objectContaining({ sessionId: pm.sessionId, canApprove: false, canReject: true }),
      );
      const uninsured = await review(pm, 'approve', onsite, later).expect(409);
      expect(uninsured.body.code).toBe(BizCode.INSURANCE_REQUIRED.code);
      expect(
        await prisma.activityParticipationRevision.count({
          where: { identityId: pm.body.participationIdentityId },
        }),
      ).toBe(1);
      await prisma.activity.update({
        where: { id: activityId },
        data: { requiresInsurance: false },
      });
      await review(pm, 'approve', onsite, later).expect(200);
      await review(eve, 'reject', onsite, later).expect(200);
      expect(
        await prisma.activityParticipationIdentity.findUnique({ where: { id: before.id } }),
      ).toEqual(before);
      expect(
        await prisma.attendancePunchEvent.findMany({
          where: { participationIdentityId: before.id },
        }),
      ).toEqual(events);
      expect(
        await prisma.capacityReservation.count({
          where: { bucket: { activityId }, status: 'active' },
        }),
      ).toBe(5);
    });
  });

  it('现场用例抛错时也交还原 JWT 策略并关闭临时服务', async () => {
    const failure = new Error('synthetic onsite failure');
    const closed = jest.fn();
    await expect(
      withOnsite((onsite) => {
        const server: unknown = onsite.getHttpServer();
        if (!(server instanceof Server)) throw new Error('缺少现场测试服务');
        server.once('close', closed);
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('现场用例与关闭同时失败时保留首错和关闭错误', async () => {
    const primary = new Error('synthetic onsite failure');
    const secondary = new Error('synthetic close failure');
    const result = await withOnsite((onsite) => {
      const close = onsite.close.bind(onsite);
      jest.spyOn(onsite, 'close').mockImplementationOnce(async () => {
        await close();
        throw secondary;
      });
      return Promise.reject(primary);
    }).catch((error: unknown) => {
      if (!(error instanceof AggregateError)) throw error;
      return error;
    });
    if (!result) throw new Error('未保留现场用例的多重错误');
    expect(result.cause).toBe(primary);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toBe(primary);
    expect(result.errors[1]).toBe(secondary);
  });

  it('两池争末席只通过一次，失败申请保留原修订且不发录取通知', async () => {
    const {
      activityId,
      own: [one],
      peer,
      review,
    } = await pendingReviewFixture(false);
    const results = await Promise.all([review(one), review(peer, 'approve', appB)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = results[0].status === 409 ? one : peer;
    expect(results.find((r) => r.status === 409)?.body.code).toBe(
      BizCode.ACTIVITY_CAPACITY_EXCEEDED.code,
    );
    expect(
      await prisma.activityParticipationIdentity.findUnique({
        where: { id: loser.body.participationIdentityId },
      }),
    ).toMatchObject({
      currentStatusCode: 'pending',
      currentRevision: 1,
      populationIncluded: false,
      capacityReservationId: null,
    });
    expect(
      await prisma.capacityReservation.count({
        where: { bucket: { activityId }, status: 'active' },
      }),
    ).toBe(3);
    expect(
      await prisma.notificationOutboxIntent.count({
        where: { aggregateId: loser.id, eventKey: { startsWith: 'registration-session-review:' } },
      }),
    ).toBe(0);
  });

  it('red-first: first_come independently passes the first accepted session applicant and queues the next', async () => {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'first_come',
      capacity: 1,
    });
    const secondUser = await createTestUser(app, {
      username: `batch4-first-come-second-${sequence}`,
      role: Role.USER,
    });
    const secondMember = await prisma.member.create({
      data: {
        memberNo: `B4-FIRST-COME-SECOND-${sequence}`,
        ...memberIdentityData('Batch4 First Come Second'),
        gradeCode: 'level-1',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    await prisma.user.update({
      where: { id: secondUser.id },
      data: { memberId: secondMember.id },
    });
    const secondAuth = (await loginAs(app, secondUser.username)).authHeader;

    const command = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const [first, second] = await Promise.all([
      request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', applicantAuth)
        .send({ ...command, operationKey: `batch4-first-come-first-${sequence}` }),
      request(httpServer(appB))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', secondAuth)
        .send({ ...command, operationKey: `batch4-first-come-second-${sequence}` }),
    ]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const identities = await prisma.activityParticipationIdentity.findMany({
      where: { activityId: scenario.activityId, sessionId: scenario.sessionId },
      select: { currentStatusCode: true, currentPositionId: true, capacityReservationId: true },
      orderBy: { id: 'asc' },
    });
    expect(identities).toHaveLength(2);
    expect(identities.filter((identity) => identity.currentStatusCode === 'pass')).toHaveLength(1);
    expect(
      identities.filter((identity) => identity.currentStatusCode === 'waitlisted'),
    ).toHaveLength(1);
    expect(
      identities.find((identity) => identity.currentStatusCode === 'pass')?.currentPositionId,
    ).toBe(scenario.positionId);
    expect(
      identities.find((identity) => identity.currentStatusCode === 'waitlisted')
        ?.capacityReservationId,
    ).toBeNull();
  });

  it('keeps first_come session capacity independent when one submitted session is already full', async () => {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'first_come',
      capacity: 2,
    });
    const secondSession = await prisma.activitySession.create({
      data: {
        activityId: scenario.activityId,
        code: `allocation-first-come-second-session-${sequence}`,
        name: `Allocation First Come Second Session ${sequence}`,
        startAt: FAR.startAt,
        endAt: FAR.endAt,
        locationText: 'Allocation Field B',
        capacity: 1,
        checkInOpenAt: new Date(FAR.startAt.getTime() - 30 * 60_000),
        checkInCloseAt: new Date(FAR.startAt.getTime() + 30 * 60_000),
        checkOutOpenAt: new Date(FAR.endAt.getTime() - 60 * 60_000),
        checkOutCloseAt: new Date(FAR.endAt.getTime() + 30 * 60_000),
        locationRequired: false,
        locationPolicySourceCode: 'activity',
        statusCode: 'scheduled',
      },
      select: { id: true },
    });
    const secondPosition = await prisma.activitySessionPosition.create({
      data: {
        activityId: scenario.activityId,
        sessionId: secondSession.id,
        code: `allocation-first-come-second-position-${sequence}`,
        name: `Allocation First Come Second Position ${sequence}`,
        attendanceRoleCode: 'volunteer',
        capacity: 1,
      },
      select: { id: true },
    });
    await prisma.activityCapacityBucket.createMany({
      data: [
        {
          activityId: scenario.activityId,
          scopeTypeCode: 'session_participation',
          scopeId: secondSession.id,
          capacity: 1,
        },
        {
          activityId: scenario.activityId,
          scopeTypeCode: 'position_participation',
          scopeId: secondPosition.id,
          capacity: 1,
        },
      ],
    });
    const second = await createActiveApplicant('fc-independent', 'level-1');
    const firstSubmission = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-first-come-independent-first-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(firstSubmission.status).toBe(201);
    const secondSubmission = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', second.auth)
      .send({
        operationKey: `batch4-first-come-independent-second-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [
          { sessionId: scenario.sessionId, positionIds: [scenario.positionId] },
          { sessionId: secondSession.id, positionIds: [secondPosition.id] },
        ],
      });
    expect(secondSubmission.status).toBe(201);
    const secondIdentities = await prisma.activityParticipationIdentity.findMany({
      where: { registrationId: secondSubmission.body.data.registrationId as string },
      select: { sessionId: true, currentStatusCode: true, currentPositionId: true },
    });
    const bySession = new Map(secondIdentities.map((identity) => [identity.sessionId, identity]));
    expect(bySession.get(scenario.sessionId)).toEqual(
      expect.objectContaining({ currentStatusCode: 'waitlisted', currentPositionId: null }),
    );
    expect(bySession.get(secondSession.id)).toEqual(
      expect.objectContaining({ currentStatusCode: 'pass', currentPositionId: secondPosition.id }),
    );
    expect(
      await prisma.activityAllocationBatch.count({ where: { activityId: scenario.activityId } }),
    ).toBe(0);
  });

  // ===== ⭐ AC-022(2026-08 验收补写)=====
  //
  // 合同原句:「100 人每人参加 3 场时,活动总名额占 100,场次参与人次合计 300。」
  //
  // 🔴 **那组数字本身**已有真用例:`activity-batch4-capacity-reservation.e2e-spec.ts` 的
  //    「counts 100 members across three sessions as 100 people and 300 attendance instances」
  //    逐字断言 `activity_person` 桶 `occupied: 100`、三只场次桶 `[100,100,100]`、合计 300。
  //    但那条是 **service 直调** `CapacityReservationService.reserve(...)`;
  //    **HTTP 入口**上最大只跑到 1–2 人,且从来没有任何 HTTP 用例在同一 member 拿下第二个场次
  //    之后**回读 `activity_person` 桶**。⇒ 本条补的正是这一格:合同这句的**比例关系**
  //    (一人多场只占 1 个活动位)在真报名入口上成立。
  //
  // 判据三层:
  //   ① 正向 —— 一个人一次提交三场,三条身份全部 `pass`,场次桶各 1、合计 3,
  //      而 `activity_person` 桶 **occupied = 1**(不是 3);
  //   ② 反向(判据非恒真)—— 第二个人同样报三场后,`activity_person` 变 **2**、场次合计 **6**。
  //      若实现把活动位算成"每场各占一个",①会读到 3;若活动位恒为 1(写死),②会读到 1。
  //      两个方向各自排除一种坏实现。
  //   ③ 预留行层面同一结论:`activity_person` 型 active 预留 = 人数,
  //      `session_participation` 型 = 人次 —— 桶的 occupied 与在册预留数逐桶相等。
  //
  // ⚠️ 口径边界:本条**不**在 HTTP 上跑 100 人。100×3 那组绝对数字由上面那条 service 级用例承担,
  //    本条承担的是"同一结论在生产入口上也成立"。10000 人那档是 B 档(PG 共享锁表天花板),明确不做。
  it('AC-022 一人报三场只占 1 个活动位、场次人次按场计 —— 真 HTTP 报名入口回读容量桶', async () => {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'first_come',
      capacity: 4,
    });
    // `createCandidateScenario` 把场次 / 岗位桶的 capacity 写死成 1;本条要两个人,先放宽到 2。
    await prisma.activityCapacityBucket.updateMany({
      where: {
        activityId: scenario.activityId,
        scopeTypeCode: { in: ['session_participation', 'position_participation'] },
      },
      data: { capacity: 2 },
    });

    const extraSessions: Array<{ sessionId: string; positionId: string }> = [];
    for (const suffix of ['b', 'c']) {
      const session = await prisma.activitySession.create({
        data: {
          activityId: scenario.activityId,
          code: `ac022-session-${suffix}-${sequence}`,
          name: `AC-022 场次 ${suffix}`,
          startAt: FAR.startAt,
          endAt: FAR.endAt,
          locationText: 'AC-022 Field',
          capacity: 2,
          checkInOpenAt: new Date(FAR.startAt.getTime() - 30 * 60_000),
          checkInCloseAt: new Date(FAR.startAt.getTime() + 30 * 60_000),
          checkOutOpenAt: new Date(FAR.endAt.getTime() - 60 * 60_000),
          checkOutCloseAt: new Date(FAR.endAt.getTime() + 30 * 60_000),
          locationRequired: false,
          locationPolicySourceCode: 'activity',
          statusCode: 'scheduled',
        },
        select: { id: true },
      });
      const position = await prisma.activitySessionPosition.create({
        data: {
          activityId: scenario.activityId,
          sessionId: session.id,
          code: `ac022-position-${suffix}-${sequence}`,
          name: `AC-022 岗位 ${suffix}`,
          attendanceRoleCode: 'volunteer',
          capacity: 2,
        },
        select: { id: true },
      });
      await prisma.activityCapacityBucket.createMany({
        data: [
          {
            activityId: scenario.activityId,
            scopeTypeCode: 'session_participation',
            scopeId: session.id,
            capacity: 2,
          },
          {
            activityId: scenario.activityId,
            scopeTypeCode: 'position_participation',
            scopeId: position.id,
            capacity: 2,
          },
        ],
      });
      extraSessions.push({ sessionId: session.id, positionId: position.id });
    }

    const allThree = [
      { sessionId: scenario.sessionId, positionIds: [scenario.positionId] },
      ...extraSessions.map((row) => ({ sessionId: row.sessionId, positionIds: [row.positionId] })),
    ];

    /** 逐类桶的 occupied 读数 + 在册 active 预留数(两条独立路径,互为对拍)。 */
    async function capacityFacts(): Promise<Record<string, unknown>> {
      const buckets = await prisma.activityCapacityBucket.findMany({
        where: { activityId: scenario.activityId },
        select: { scopeTypeCode: true, occupied: true },
      });
      const reservations = await prisma.capacityReservation.findMany({
        where: { bucket: { activityId: scenario.activityId }, status: 'active' },
        select: { reservationType: true },
      });
      const sum = (scope: string): number =>
        buckets
          .filter((bucket) => bucket.scopeTypeCode === scope)
          .reduce((total, bucket) => total + bucket.occupied, 0);
      const count = (type: string): number =>
        reservations.filter((row) => row.reservationType === type).length;
      return {
        活动位占用: sum('activity_person'),
        场次参与人次: sum('session_participation'),
        活动位预留行: count('activity_person'),
        场次预留行: count('session_participation'),
      };
    }

    // ① 第一个人一次提交三场。
    const first = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `ac022-first-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: allThree,
      });
    expect(first.status).toBe(201);
    const firstIdentities = await prisma.activityParticipationIdentity.findMany({
      where: { registrationId: first.body.data.registrationId as string },
      select: { sessionId: true, currentStatusCode: true },
    });
    expect(firstIdentities).toHaveLength(3);
    expect(firstIdentities.map((row) => row.currentStatusCode)).toStrictEqual([
      'pass',
      'pass',
      'pass',
    ]);
    // ⭐ 三场 = 三条身份、三份场次预留,而**活动位只占 1 个**。
    expect(await capacityFacts()).toStrictEqual({
      活动位占用: 1,
      场次参与人次: 3,
      活动位预留行: 1,
      场次预留行: 3,
    });

    // ② 反向:第二个人同样报三场 ⇒ 活动位变 2、人次变 6。
    //    ①排除"每场各占一个活动位"的坏实现,②排除"活动位写死成 1"的坏实现。
    const second = await createActiveApplicant('ac022-second', 'level-1');
    const secondSubmission = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', second.auth)
      .send({
        operationKey: `ac022-second-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: allThree,
      });
    expect(secondSubmission.status).toBe(201);
    expect(await capacityFacts()).toStrictEqual({
      活动位占用: 2,
      场次参与人次: 6,
      活动位预留行: 2,
      场次预留行: 6,
    });
  });

  it('开场后不能自助退报，负责人释放场次名额也不再自动递补', async () => {
    const { activityId, holderRegistrationId, head, runnerUp } =
      await buildFirstComeQueue('started');
    const startAt = new Date(Date.now() - 60_000);
    await prisma.activity.update({ where: { id: activityId }, data: { startAt } });
    await prisma.activitySession.updateMany({ where: { activityId }, data: { startAt } });
    const snapshot = () =>
      prisma.activityParticipationIdentity.findMany({
        where: { activityId },
        select: {
          currentStatusCode: true,
          currentRevision: true,
          capacityReservationId: true,
          populationIncluded: true,
        },
        orderBy: { id: 'asc' },
      });
    const before = await snapshot();
    const res = await request(httpServer(app))
      .patch(`/api/app/v1/my/registrations/${holderRegistrationId}/cancel`)
      .set('Authorization', applicantAuth)
      .send({});
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/活动已开始.*取消报名.*负责人/);
    expect(await snapshot()).toEqual(before);
    await request(httpServer(app))
      .patch(
        `/api/app/v1/my/managed-activities/${activityId}/registrations/${holderRegistrationId}/cancel`,
      )
      .set('Authorization', managerAuth)
      .send({ cancelReason: '负责人核实缺席' })
      .expect(200);
    expect(await identityOf(activityId, applicantMemberId)).toMatchObject({
      currentStatusCode: 'cancelled',
      populationIncluded: false,
    });
    for (const member of [head, runnerUp]) {
      expect(await identityOf(activityId, member.memberId)).toMatchObject({
        currentStatusCode: 'waitlisted',
        populationIncluded: false,
      });
    }
    expect(
      await prisma.activityCapacityBucket.findMany({ where: { activityId, occupied: { gt: 0 } } }),
    ).toEqual([]);
  });

  it('uses first_come server acceptance facts rather than review timestamps for promotion order', async () => {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'first_come',
      capacity: 1,
    });
    const second = await createActiveApplicant('fc-review-2', 'level-1');
    const third = await createActiveApplicant('fc-review-3', 'level-1');
    const submissionBody = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const firstSubmitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({ ...submissionBody, operationKey: `batch4-fc-review-first-${sequence}` });
    const secondSubmitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', second.auth)
      .send({ ...submissionBody, operationKey: `batch4-fc-review-second-${sequence}` });
    const thirdSubmitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', third.auth)
      .send({ ...submissionBody, operationKey: `batch4-fc-review-third-${sequence}` });
    expect(firstSubmitted.status).toBe(201);
    expect(secondSubmitted.status).toBe(201);
    expect(thirdSubmitted.status).toBe(201);
    const waitlistRevisions = await prisma.activityParticipationRevision.findMany({
      where: {
        identity: {
          activityId: scenario.activityId,
          memberId: { in: [second.memberId, third.memberId] },
        },
      },
      select: { id: true, identity: { select: { memberId: true } } },
    });
    const revisionByMember = new Map(
      waitlistRevisions.map((revision) => [revision.identity.memberId, revision.id]),
    );
    // These effectiveAt values are the controlled server-acceptance facts. The reverse review
    // timestamps model an unrelated later manager action which must not reorder the queue.
    await Promise.all([
      prisma.activityParticipationRevision.update({
        where: { id: revisionByMember.get(second.memberId)! },
        data: { effectiveAt: new Date('2025-01-01T00:00:00.000Z') },
      }),
      prisma.activityParticipationRevision.update({
        where: { id: revisionByMember.get(third.memberId)! },
        data: { effectiveAt: new Date('2025-01-02T00:00:00.000Z') },
      }),
      prisma.activityRegistration.update({
        where: { id: secondSubmitted.body.data.registrationId as string },
        data: { reviewedAt: new Date('2099-01-01T00:00:00.000Z') },
      }),
      prisma.activityRegistration.update({
        where: { id: thirdSubmitted.body.data.registrationId as string },
        data: { reviewedAt: new Date('2000-01-01T00:00:00.000Z') },
      }),
    ]);

    const cancelled = await request(httpServer(app))
      .patch(
        `/api/app/v1/my/registrations/${firstSubmitted.body.data.registrationId as string}/cancel`,
      )
      .set('Authorization', applicantAuth)
      .send({ cancelReason: 'free one first-come slot' });
    expect(cancelled.status).toBe(200);
    const after = await prisma.activityParticipationIdentity.findMany({
      where: { activityId: scenario.activityId },
      select: { memberId: true, currentStatusCode: true, currentPositionId: true },
    });
    const afterByMember = new Map(after.map((identity) => [identity.memberId, identity]));
    expect(afterByMember.get(second.memberId)).toEqual(
      expect.objectContaining({
        currentStatusCode: 'pass',
        currentPositionId: scenario.positionId,
      }),
    );
    expect(afterByMember.get(third.memberId)).toEqual(
      expect.objectContaining({ currentStatusCode: 'waitlisted', currentPositionId: null }),
    );
  });

  it('释放名额时重验独立性别要求，队首缺资料仍候补且不影响取消', async () => {
    const queue = await buildFirstComeQueue('fc-gender-recheck');
    await prisma.activity.update({
      where: { id: queue.activityId },
      data: { genderRequirementCode: 'female' },
    });
    await prisma.memberProfile.upsert({
      where: { memberId: queue.head.memberId },
      create: { memberId: queue.head.memberId, volunteerNo: 'TEST-V' },
      update: { genderCode: null },
    });
    await request(httpServer(app))
      .patch('/api/app/v1/my/registrations/' + queue.holderRegistrationId + '/cancel')
      .set('Authorization', applicantAuth)
      .send({ cancelReason: '释放名额' })
      .expect(200);
    expect(await identityOf(queue.activityId, queue.head.memberId)).toMatchObject({
      currentStatusCode: 'waitlisted',
      populationIncluded: false,
      capacityReservationId: null,
    });
    expect(await identityOf(queue.activityId, queue.runnerUp.memberId)).toMatchObject({
      currentStatusCode: 'waitlisted',
    });
  });

  it('候补队首在被锁定选出之后才离队 ⇒ 递补跳过他,取消本身仍成功(锁后重验,不是锁前过滤)', async () => {
    // 第六轮评审 C-BLOCKER-1。这条用例的价值全在**时序**上:直接插一个已经非 ACTIVE 的
    // 候选只能证明「锁前过滤」有效,证明不了「锁后重验」—— 队首必须在递补事务**已经把他
    // 选出来并锁住**之后才转非 ACTIVE。屏障事务先握住队首的 Member 行,递补事务因此会卡在
    // 重验那一步;此刻它已经走过 `lockFirstComeWaitlistHead`,才由屏障提交离队。

    // ① 对照组:队首全程 ACTIVE —— 先钉住「这套夹具真的会递补」。
    //    没有这一半,下面的「没被录取」可能只是夹具坏了,而不是重验起了作用。
    const control = await buildFirstComeQueue('fc-recheck-control');
    const controlCancelled = await request(httpServer(app))
      .patch(`/api/app/v1/my/registrations/${control.holderRegistrationId}/cancel`)
      .set('Authorization', applicantAuth)
      .send({ cancelReason: 'control: free the only first-come slot' });
    expect(controlCancelled.status).toBe(200);
    expect(await identityOf(control.activityId, control.head.memberId)).toEqual(
      expect.objectContaining({
        currentStatusCode: 'pass',
        currentPositionId: control.positionId,
        populationIncluded: true,
      }),
    );

    // ② 被测组:同样的队列,唯一不同是队首在递补事务在途时离队。
    const subject = await buildFirstComeQueue('fc-recheck-subject');

    let markAcquired!: () => void;
    let release!: () => void;
    const acquired = new Promise<void>((resolve) => {
      markAcquired = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = prismaB.$transaction(
      async (tx) => {
        await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "Member" WHERE "id" = ${subject.head.memberId} FOR UPDATE
          `;
        markAcquired();
        await gate;
        // 走到这里时递补事务已经选出队首、正卡在 Member 行锁上 —— 现在才让他离队。
        await tx.$executeRaw`
            UPDATE "Member" SET "status" = 'INACTIVE' WHERE "id" = ${subject.head.memberId}
          `;
      },
      { maxWait: 60_000, timeout: 60_000 },
    );
    await acquired;

    const cancelling = request(httpServer(app))
      .patch(`/api/app/v1/my/registrations/${subject.holderRegistrationId}/cancel`)
      .set('Authorization', applicantAuth)
      .send({ cancelReason: 'subject: free the only first-come slot' })
      .then((response) => response);

    // 卡住的这一刻就是时序证据:递补事务已经过了队首选取,正等在**锁后**的那次重读上。
    const blockedOnRecheck = await waitForMemberLifecycleLockWaiter();
    release();
    await blocker;

    const cancelled = await cancelling;
    // 一个候选不合格不该炸掉整批取消 —— 取消必须照常成功。
    expect(cancelled.status).toBe(200);

    expect(
      await prisma.member.findUniqueOrThrow({
        where: { id: subject.head.memberId },
        select: { status: true },
      }),
    ).toEqual({ status: MemberStatus.INACTIVE });

    // 队首没有被录取:状态、岗位、人口投影三处都不能动。
    expect(await identityOf(subject.activityId, subject.head.memberId)).toEqual(
      expect.objectContaining({
        currentStatusCode: 'waitlisted',
        currentPositionId: null,
        populationIncluded: false,
        capacityReservationId: null,
      }),
    );
    expect(
      await prisma.activityParticipationRevision.count({
        where: {
          statusCode: 'pass',
          identity: { activityId: subject.activityId, memberId: subject.head.memberId },
        },
      }),
    ).toBe(0);

    // 本轮该名额空着等管理员安排 —— 与「跳过这个名额」的既有递补语义一致,
    // 不会顺位把下一个人拉上来(那属于改选人算法)。
    expect(await identityOf(subject.activityId, subject.runnerUp.memberId)).toEqual(
      expect.objectContaining({ currentStatusCode: 'waitlisted', currentPositionId: null }),
    );

    // 最后才断时序证据:上面的行为对了,也得是**锁后重验**换来的,不能是锁前过滤蒙对的。
    expect(blockedOnRecheck).toBe(true);
  }, 90_000);

  it('freezes qualification_rank scores, replays prepare exactly, and commits capacity in score order', async () => {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'qualification_rank',
      capacity: 1,
    });
    const secondUser = await createTestUser(app, {
      username: `batch4-rank-second-${sequence}`,
      role: Role.USER,
    });
    const secondMember = await prisma.member.create({
      data: {
        memberNo: `B4-RANK-SECOND-${sequence}`,
        ...memberIdentityData('Batch4 Rank Second'),
        gradeCode: 'level-2',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    await prisma.user.update({
      where: { id: secondUser.id },
      data: { memberId: secondMember.id },
    });
    const secondAuth = (await loginAs(app, secondUser.username)).authHeader;
    const ruleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: [
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-2'] },
              warnScore: 20,
              sortOrder: 1,
            },
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-2'] },
              warnScore: 7,
              sortOrder: 2,
            },
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-2'] },
              warnScore: 0,
              sortOrder: 3,
            },
          ],
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: ruleSet.id },
      data: { statusCode: 'active' },
    });

    const command = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const first = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({ ...command, operationKey: `batch4-rank-first-${sequence}` });
    const second = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', secondAuth)
      .send({ ...command, operationKey: `batch4-rank-second-${sequence}` });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });

    const prepareBody = {
      operationKey: `batch4-rank-prepare-${sequence}`,
      sessionId: scenario.sessionId,
      positionId: scenario.positionId,
    };
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send(prepareBody);
    expect(prepared.status).toBe(201);
    expect(prepared.body.data.batch.statusCode).toBe('preparing');
    expect(prepared.body.data.batch.randomSeedReveal).toBeNull();
    const preparedReplay = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send(prepareBody);
    expect(preparedReplay.status).toBe(201);
    expect(preparedReplay.body.data.responseHash).toBe(prepared.body.data.responseHash);
    expect(preparedReplay.body.data.batch).toEqual(prepared.body.data.batch);
    const preparedConflict = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({ operationKey: prepareBody.operationKey, sessionId: scenario.sessionId });
    expect(preparedConflict.status).toBe(
      BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT.httpStatus,
    );
    expect(preparedConflict.body.code).toBe(
      BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT.code,
    );

    const batchId = prepared.body.data.batch.batchId as string;
    const [firstRegistration, secondRegistration] = await Promise.all(
      [applicantMemberId, secondMember.id].map((memberId) =>
        prisma.activityRegistration.findFirstOrThrow({
          where: { activityId: scenario.activityId, memberId },
          select: { id: true },
        }),
      ),
    );
    const readOwnResults = (registrationId: string, auth: string) =>
      request(httpServer(app))
        .get(`/api/app/v1/my/registrations/${registrationId}`)
        .set('Authorization', auth)
        .expect(200);
    const beforeAllocation = await readOwnResults(firstRegistration.id, applicantAuth);
    expect(beforeAllocation.body.data.sessionResults).toEqual([]);
    const committed = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-rank-commit-${sequence}` });
    expect(committed.status).toBe(200);
    expect(committed.body.data.batch.statusCode).toBe('committed');
    const [waitlisted, allocated] = await Promise.all([
      readOwnResults(firstRegistration.id, applicantAuth),
      readOwnResults(secondRegistration.id, secondAuth),
    ]);
    expect(waitlisted.body.data.sessionResults).toEqual([
      {
        sessionId: scenario.sessionId,
        sessionName: `Allocation Session ${sequence}`,
        statusCode: 'waitlisted',
        positionName: null,
      },
    ]);
    expect(allocated.body.data.sessionResults).toEqual([
      {
        sessionId: scenario.sessionId,
        sessionName: `Allocation Session ${sequence}`,
        statusCode: 'allocated',
        positionName: `Allocation Position ${sequence}`,
      },
    ]);

    const [firstIdentity, secondIdentity] = await Promise.all([
      prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { activityId: scenario.activityId, memberId: applicantMemberId },
        select: { id: true },
      }),
      prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { activityId: scenario.activityId, memberId: secondMember.id },
        select: { id: true },
      }),
    ]);
    const committedCandidates = committed.body.data.batch.candidates as Array<{
      participationIdentityId: string;
    }>;
    const byIdentity = new Map(
      committedCandidates.map((candidate) => [candidate.participationIdentityId, candidate]),
    );
    expect(byIdentity.get(secondIdentity.id)).toEqual(
      expect.objectContaining({ qualificationScore: '100.0000', resultCode: 'allocated' }),
    );
    expect(byIdentity.get(firstIdentity.id)).toEqual(
      expect.objectContaining({
        qualificationScore: '73.0000',
        resultCode: 'waitlisted',
        waitlistRank: 1,
      }),
    );
    const frozenWarningExplanation = await prisma.activityAllocationCandidate.findFirstOrThrow({
      where: { allocationBatchId: batchId, participationIdentityId: firstIdentity.id },
      select: { explanation: true },
    });
    expect(frozenWarningExplanation.explanation).toEqual(
      expect.objectContaining({
        aggregateResultCode: 'warn',
        penalty: 27,
        qualificationScore: '73.0000',
        ruleSets: expect.arrayContaining([
          expect.objectContaining({
            rules: expect.arrayContaining([
              expect.objectContaining({ warnScore: 0, resultCode: 'warn' }),
            ]),
          }),
        ]),
      }),
    );
  });

  it.each([0, 3])('commits a positionless batch with %i candidates', async (candidateCount) => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'lottery' });
    await prisma.activitySessionPosition.update({
      where: { id: scenario.positionId },
      data: { deletedAt: new Date() },
    });
    for (let index = 0; index < candidateCount; index += 1) {
      const applicant = await createActiveApplicant(`no-position-${index}`, 'level-2');
      const registered = await request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', applicant.auth)
        .send({
          formVersion: null,
          answers: [],
          preferences: [{ sessionId: scenario.sessionId, positionIds: [] }],
          operationKey: `no-position-register-${sequence}-${index}`,
        });
      expect(registered.status).toBe(201);
    }
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const path = allocationBatchesPath(scenario.activityId);
    const prepared = await request(httpServer(app))
      .post(path)
      .set('Authorization', managerAuth)
      .send({ operationKey: `no-position-prepare-${sequence}`, sessionId: scenario.sessionId });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    const commit = () =>
      request(httpServer(app))
        .post(`${path}/${batchId}/commit`)
        .set('Authorization', managerAuth)
        .send({ operationKey: `no-position-commit-${sequence}` });
    const committed = await commit();
    expect(committed.status).toBe(200);
    expect(committed.body.data.batch.statusCode).toBe('committed');
    const candidates = await prisma.activityAllocationCandidate.findMany({
      where: { allocationBatchId: batchId },
      orderBy: { waitlistRank: { sort: 'asc', nulls: 'first' } },
      select: { resultCode: true, waitlistRank: true, waitlistPositionId: true },
    });
    expect(candidates).toEqual(
      candidateCount === 0
        ? []
        : [
            { resultCode: 'allocated', waitlistRank: null, waitlistPositionId: null },
            { resultCode: 'waitlisted', waitlistRank: 1, waitlistPositionId: null },
            { resultCode: 'waitlisted', waitlistRank: 2, waitlistPositionId: null },
          ],
    );
    const replay = await commit();
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(committed.body.data);
  });

  it('freezes fail candidates for audit but excludes them from rank allocation and waitlists', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const passing = await createActiveApplicant('rank-fail-control', 'level-2');
    const submissionBody = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const [failedSubmission, passingSubmission] = await Promise.all([
      request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', applicantAuth)
        .send({ ...submissionBody, operationKey: `batch4-rank-fail-submission-${sequence}` }),
      request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', passing.auth)
        .send({ ...submissionBody, operationKey: `batch4-rank-pass-submission-${sequence}` }),
    ]);
    expect(failedSubmission.status).toBe(201);
    expect(passingSubmission.status).toBe(201);
    const ruleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            valueJson: { codes: ['level-2'] },
            warnScore: null,
            sortOrder: 1,
          },
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: ruleSet.id },
      data: { statusCode: 'active' },
    });
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-rank-fail-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    expect(
      prepared.body.data.batch.candidates.some(
        (candidate: { qualificationResultCode: string }) =>
          candidate.qualificationResultCode === 'fail',
      ),
    ).toBe(true);
    const committed = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-rank-fail-commit-${sequence}` });
    expect(committed.status).toBe(200);
    const identities = await prisma.activityParticipationIdentity.findMany({
      where: { activityId: scenario.activityId },
      select: { id: true, memberId: true, capacityReservationId: true, currentStatusCode: true },
    });
    const identityByMember = new Map(identities.map((identity) => [identity.memberId, identity]));
    const committedCandidates = committed.body.data.batch.candidates as Array<{
      participationIdentityId: string;
    }>;
    const candidateByIdentity = new Map(
      committedCandidates.map((candidate) => [candidate.participationIdentityId, candidate]),
    );
    const failedIdentity = identityByMember.get(applicantMemberId)!;
    const passingIdentity = identityByMember.get(passing.memberId)!;
    expect(candidateByIdentity.get(failedIdentity.id)).toEqual(
      expect.objectContaining({
        qualificationResultCode: 'fail',
        qualificationScore: null,
        resultCode: 'not_selected',
        waitlistRank: null,
        waitlistPositionId: null,
      }),
    );
    expect(failedIdentity).toEqual(
      expect.objectContaining({ currentStatusCode: 'not_selected', capacityReservationId: null }),
    );
    expect(candidateByIdentity.get(passingIdentity.id)).toEqual(
      expect.objectContaining({ qualificationResultCode: 'pass', resultCode: 'allocated' }),
    );
  });

  it('uses acceptedAt then UTF-8 participation identity to break equal rank scores', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const second = await createActiveApplicant('rank-tiebreak', 'level-1');
    const submissionBody = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const [firstSubmission, secondSubmission] = await Promise.all([
      request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', applicantAuth)
        .send({ ...submissionBody, operationKey: `batch4-rank-tiebreak-first-${sequence}` }),
      request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', second.auth)
        .send({ ...submissionBody, operationKey: `batch4-rank-tiebreak-second-${sequence}` }),
    ]);
    expect(firstSubmission.status).toBe(201);
    expect(secondSubmission.status).toBe(201);
    const identities = await prisma.activityParticipationIdentity.findMany({
      where: { activityId: scenario.activityId },
      select: { id: true, registrationId: true },
    });
    expect(identities).toHaveLength(2);
    // Equalize the two immutable acceptance facts only to reach the documented secondary sort.
    // The winner must then be the bytewise-smallest permanent identity, never DB return order.
    await prisma.activityRegistrationRevision.updateMany({
      where: { registrationId: { in: identities.map((identity) => identity.registrationId) } },
      data: { submittedAt: new Date('2025-01-02T03:04:05.000Z') },
    });
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-rank-tiebreak-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    const committed = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-rank-tiebreak-commit-${sequence}` });
    expect(committed.status).toBe(200);
    const expectedWinnerId = identities.map((identity) => identity.id).sort()[0];
    const allocated = committed.body.data.batch.candidates.find(
      (candidate: { resultCode: string | null }) => candidate.resultCode === 'allocated',
    );
    expect(allocated).toEqual(
      expect.objectContaining({
        participationIdentityId: expectedWinnerId,
        qualificationScore: '100.0000',
      }),
    );
  });

  it('red-first: requires a committed target batch to void before replacement prepare', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-reprepare-submit-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });

    const initialPrepareBody = {
      operationKey: `batch4-reprepare-initial-prepare-${sequence}`,
      sessionId: scenario.sessionId,
      positionId: scenario.positionId,
    };
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send(initialPrepareBody);
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    const committed = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-reprepare-commit-${sequence}` });
    expect(committed.status).toBe(200);

    const targetBatchCountBefore = await prisma.activityAllocationBatch.count({
      where: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      },
    });
    const replacementBeforeVoid = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-reprepare-before-void-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(replacementBeforeVoid.status).toBe(
      BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus,
    );
    expect(replacementBeforeVoid.body.code).toBe(
      BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code,
    );
    expect(
      await prisma.activityAllocationBatch.count({
        where: {
          activityId: scenario.activityId,
          sessionId: scenario.sessionId,
          positionId: scenario.positionId,
        },
      }),
    ).toBe(targetBatchCountBefore);

    const voidBody = {
      operationKey: `batch4-reprepare-void-${sequence}`,
      reason: 'prepare a replacement from the restored pending facts',
    };
    const voided = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/void`)
      .set('Authorization', managerAuth)
      .send(voidBody);
    expect(voided.status).toBe(200);
    const voidReplay = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/void`)
      .set('Authorization', managerAuth)
      .send(voidBody);
    expect(voidReplay.status).toBe(200);
    expect(voidReplay.body.data).toEqual(voided.body.data);

    // A receipt is an immutable response fact, not a live batch lookup.  Once void has moved the
    // batch on, replaying either earlier command must still return its original safe view.
    const prepareReplayAfterVoid = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send(initialPrepareBody);
    expect(prepareReplayAfterVoid.status).toBe(201);
    expect(prepareReplayAfterVoid.body.data).toEqual(prepared.body.data);
    const commitReplayAfterVoid = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-reprepare-commit-${sequence}` });
    expect(commitReplayAfterVoid.status).toBe(200);
    expect(commitReplayAfterVoid.body.data).toEqual(committed.body.data);

    const voidConflict = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/void`)
      .set('Authorization', managerAuth)
      .send({ ...voidBody, reason: 'different reason must not replay' });
    expect(voidConflict.status).toBe(
      BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT.httpStatus,
    );
    expect(voidConflict.body.code).toBe(BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT.code);
    const replacementAfterVoid = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-reprepare-after-void-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(replacementAfterVoid.status).toBe(201);
  });

  it('serializes distinct prepare keys and replays prepare and commit through independent pools', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-concurrent-submit-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });

    const samePrepareBody = {
      operationKey: `batch4-concurrent-prepare-${sequence}`,
      sessionId: scenario.sessionId,
      positionId: scenario.positionId,
    };
    const samePrepares = await Promise.all([
      request(httpServer(app))
        .post(allocationBatchesPath(scenario.activityId))
        .set('Authorization', managerAuth)
        .send(samePrepareBody),
      request(httpServer(appB))
        .post(allocationBatchesPath(scenario.activityId))
        .set('Authorization', managerAuth)
        .send(samePrepareBody),
    ]);
    expect(samePrepares.map((response) => response.status)).toEqual([201, 201]);
    expect(samePrepares[0].body.data).toEqual(samePrepares[1].body.data);
    const batchId = samePrepares[0].body.data.batch.batchId as string;

    const sameCommitBody = { operationKey: `batch4-concurrent-commit-${sequence}` };
    const commits = await Promise.all([
      request(httpServer(app))
        .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
        .set('Authorization', managerAuth)
        .send(sameCommitBody),
      request(httpServer(appB))
        .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
        .set('Authorization', managerAuth)
        .send(sameCommitBody),
    ]);
    expect(commits.map((response) => response.status)).toEqual([200, 200]);
    expect(commits[0].body.data).toEqual(commits[1].body.data);
    expect(
      await prisma.activityAllocationCommandReceipt.count({
        where: { allocationBatchId: batchId, commandCode: 'commit' },
      }),
    ).toBe(1);

    const distinctScenario = await createCandidateScenario({
      allocationModeCode: 'qualification_rank',
    });
    const distinctSubmitted = await request(httpServer(app))
      .post(registrationPath(distinctScenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-concurrent-distinct-submit-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [
          { sessionId: distinctScenario.sessionId, positionIds: [distinctScenario.positionId] },
        ],
      });
    expect(distinctSubmitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: distinctScenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const distinctPrepareBodies = ['left', 'right'].map((suffix) => ({
      operationKey: `batch4-concurrent-distinct-${suffix}-${sequence}`,
      sessionId: distinctScenario.sessionId,
      positionId: distinctScenario.positionId,
    }));
    const distinctPrepares = await Promise.all([
      request(httpServer(app))
        .post(allocationBatchesPath(distinctScenario.activityId))
        .set('Authorization', managerAuth)
        .send(distinctPrepareBodies[0]),
      request(httpServer(appB))
        .post(allocationBatchesPath(distinctScenario.activityId))
        .set('Authorization', managerAuth)
        .send(distinctPrepareBodies[1]),
    ]);
    expect(
      distinctPrepares.map((response) => response.status).sort((left, right) => left - right),
    ).toEqual([201, BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus]);
  });

  it('preserves a cancelled registration when its uncommitted allocation batch is voided', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `preserve-void-submit-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    const registrationId = submitted.body.data.registrationId as string;
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const batch = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `preserve-void-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(batch.status).toBe(201);
    expect(batch.body.data.batch.candidates).toHaveLength(1);
    const batchId = batch.body.data.batch.batchId as string;
    const registrationPathForMember = `/api/app/v1/my/registrations/${registrationId}`;
    const cancelled = await request(httpServer(app))
      .patch(`${registrationPathForMember}/cancel`)
      .set('Authorization', applicantAuth)
      .send({ cancelReason: 'withdraw before the frozen batch is applied' });
    expect(cancelled.status).toBe(200);

    const readRegistration = () =>
      prisma.activityRegistration.findUniqueOrThrow({
        where: { id: registrationId },
        select: {
          statusCode: true,
          statusSummaryCode: true,
          cancelledAt: true,
          currentRevision: true,
        },
      });
    const cancellation = await readRegistration();
    expect(cancellation.statusCode).toBe('cancelled');
    expect(cancellation.statusSummaryCode).toBe('cancelled');
    expect(cancellation.cancelledAt).not.toBeNull();

    const voided = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/void`)
      .set('Authorization', managerAuth)
      .send({
        operationKey: `preserve-void-command-${sequence}`,
        reason: 'discard unapplied batch',
      });
    expect(voided.status).toBe(200);
    expect(voided.body.data.batch.statusCode).toBe('voided');
    expect(await readRegistration()).toEqual(cancellation);
    const memberReadback = await request(httpServer(app))
      .get(registrationPathForMember)
      .set('Authorization', applicantAuth);
    expect(memberReadback.status).toBe(200);
    expect(memberReadback.body.data.statusCode).toBe('cancelled');
    expect(
      await prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ).toBe(0);
  });

  it('fails closed with zero commit writes when a frozen candidate cancels and reapplies', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const submissionBody = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({ ...submissionBody, operationKey: `batch4-commit-drift-submit-${sequence}` });
    expect(submitted.status).toBe(201);
    const registrationId = submitted.body.data.registrationId as string;
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-commit-drift-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;

    // The post-freeze state change deliberately travels through the two real App commands. Moving
    // the deadline only makes this stale-batch drift reproducible; it does not create the facts.
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: FAR.deadline },
    });
    const cancelled = await request(httpServer(app))
      .patch(`/api/app/v1/my/registrations/${registrationId}/cancel`)
      .set('Authorization', applicantAuth)
      .send({ cancelReason: 'change submitted registration after batch freeze' });
    expect(cancelled.status).toBe(200);
    const reapplied = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({ ...submissionBody, operationKey: `batch4-commit-drift-reapply-${sequence}` });
    expect(reapplied.status).toBe(201);
    expect(reapplied.body.data.registrationId).toBe(registrationId);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });

    const frozen = await prisma.activityAllocationCandidate.findFirstOrThrow({
      where: { allocationBatchId: batchId },
      select: { registrationRevisionId: true },
    });
    const currentRegistration = await prisma.activityRegistration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { currentRevision: true, revisions: { select: { id: true, revision: true } } },
    });
    expect(
      currentRegistration.revisions.find(
        (revision) => revision.revision === currentRegistration.currentRevision,
      )?.id,
    ).not.toBe(frozen.registrationRevisionId);
    const before = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, committedAt: true },
      }),
      prisma.activityAllocationCandidate.findMany({
        where: { allocationBatchId: batchId },
        select: { resultCode: true, waitlistRank: true, lotteryOrder: true },
      }),
      prisma.activityAllocationApplicationProjection.count({
        where: { allocationBatchId: batchId },
      }),
      prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ]);

    const commit = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-commit-drift-commit-${sequence}` });
    expect(commit.status).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus);
    expect(commit.body.code).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code);
    const after = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, committedAt: true },
      }),
      prisma.activityAllocationCandidate.findMany({
        where: { allocationBatchId: batchId },
        select: { resultCode: true, waitlistRank: true, lotteryOrder: true },
      }),
      prisma.activityAllocationApplicationProjection.count({
        where: { allocationBatchId: batchId },
      }),
      prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ]);
    expect(after).toEqual(before);
  });

  it('revalidates actual session-batch position preferences and allocates only a qualified fallback', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const twoPreferences = await createActiveApplicant('qual-fallback', 'level-2');
    const onlyBlocked = await createActiveApplicant('qual-blocked', 'level-2');
    const secondPosition = await prisma.activitySessionPosition.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        code: `qualification-fallback-${sequence}`,
        name: `Qualified fallback ${sequence}`,
        attendanceRoleCode: 'volunteer',
        capacity: 1,
      },
      select: { id: true },
    });
    await prisma.activityCapacityBucket.create({
      data: {
        activityId: scenario.activityId,
        scopeTypeCode: 'position_participation',
        scopeId: secondPosition.id,
        capacity: 1,
      },
    });
    const rules = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            valueJson: { codes: ['level-2'] },
            sortOrder: 1,
          },
        },
      },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: rules.id },
      data: { statusCode: 'active' },
    });
    await prisma.activitySessionPosition.update({
      where: { id: scenario.positionId },
      data: { qualificationRuleSetId: rules.id },
    });
    for (const [index, applicant] of [twoPreferences, onlyBlocked].entries()) {
      const positionIds =
        index === 0 ? [scenario.positionId, secondPosition.id] : [scenario.positionId];
      await request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', applicant.auth)
        .send({
          operationKey: `position-qualification-submit-${sequence}-${index}`,
          formVersion: null,
          answers: [],
          preferences: [{ sessionId: scenario.sessionId, positionIds }],
        })
        .expect(201);
    }
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const route = allocationBatchesPath(scenario.activityId);
    const prepare = (suffix: string) =>
      request(httpServer(app))
        .post(route)
        .set('Authorization', managerAuth)
        .send({
          operationKey: `position-qualification-prepare-${suffix}`,
          sessionId: scenario.sessionId,
        })
        .expect(201);
    const initial = await prepare('before-fact-change');
    const initialBatch = initial.body.data.batch.batchId as string;
    await prisma.member.updateMany({
      where: { id: { in: [twoPreferences.memberId, onlyBlocked.memberId] } },
      data: { gradeCode: 'level-1' },
    });
    const stale = await request(httpServer(app))
      .post(`${route}/${initialBatch}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: 'position-qualification-stale-commit' });
    expect(stale.status).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus);
    expect(stale.body.code).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code);
    expect(
      await prisma.capacityReservation.count({ where: { activityId: scenario.activityId } }),
    ).toBe(0);

    await request(httpServer(app))
      .post(`${route}/${initialBatch}/void`)
      .set('Authorization', managerAuth)
      .send({ operationKey: 'position-qualification-void', reason: 'refresh applicant facts' })
      .expect(200);
    const refreshed = await prepare('after-fact-change');
    const refreshedBatch = refreshed.body.data.batch.batchId as string;
    await request(httpServer(app))
      .post(`${route}/${refreshedBatch}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: 'position-qualification-current-commit' })
      .expect(200);

    expect(await identityOf(scenario.activityId, twoPreferences.memberId)).toMatchObject({
      currentStatusCode: 'pass',
      currentPositionId: secondPosition.id,
    });
    expect(await identityOf(scenario.activityId, onlyBlocked.memberId)).toMatchObject({
      currentStatusCode: 'not_selected',
      currentPositionId: null,
      capacityReservationId: null,
    });
  });

  it('fails closed with zero commit writes when only a frozen registration revision drifts', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const submissionBody = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({ ...submissionBody, operationKey: `batch4-revision-drift-submit-${sequence}` });
    expect(submitted.status).toBe(201);
    const registrationId = submitted.body.data.registrationId as string;
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-revision-drift-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    const frozen = await prisma.activityAllocationCandidate.findFirstOrThrow({
      where: { allocationBatchId: batchId },
      select: { registrationRevisionId: true, acceptedAt: true },
    });

    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: FAR.deadline },
    });
    const cancelled = await request(httpServer(app))
      .patch(`/api/app/v1/my/registrations/${registrationId}/cancel`)
      .set('Authorization', applicantAuth)
      .send({ cancelReason: 'advance the canonical registration revision after batch freeze' });
    expect(cancelled.status).toBe(200);
    const reapplied = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({ ...submissionBody, operationKey: `batch4-revision-drift-reapply-${sequence}` });
    expect(reapplied.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const currentRegistration = await prisma.activityRegistration.findUniqueOrThrow({
      where: { id: registrationId },
      select: { currentRevision: true, revisions: { select: { id: true, revision: true } } },
    });
    const currentRevision = currentRegistration.revisions.find(
      (revision) => revision.revision === currentRegistration.currentRevision,
    );
    expect(currentRevision?.id).toBeDefined();
    expect(currentRevision?.id).not.toBe(frozen.registrationRevisionId);
    // The real commands above establish the live revision drift.  This fixture narrows it to the
    // revision anchor only, so acceptedAt cannot mask a missing revision comparison at commit.
    await prisma.activityRegistrationRevision.update({
      where: { id: currentRevision!.id },
      data: { submittedAt: frozen.acceptedAt },
    });
    const before = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, committedAt: true },
      }),
      prisma.activityAllocationCandidate.findMany({
        where: { allocationBatchId: batchId },
        select: { resultCode: true, waitlistRank: true, lotteryOrder: true },
      }),
      prisma.activityAllocationApplicationProjection.count({
        where: { allocationBatchId: batchId },
      }),
      prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ]);
    const commit = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-revision-drift-commit-${sequence}` });
    expect(commit.status).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus);
    expect(commit.body.code).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code);
    const after = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, committedAt: true },
      }),
      prisma.activityAllocationCandidate.findMany({
        where: { allocationBatchId: batchId },
        select: { resultCode: true, waitlistRank: true, lotteryOrder: true },
      }),
      prisma.activityAllocationApplicationProjection.count({
        where: { allocationBatchId: batchId },
      }),
      prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ]);
    expect(after).toEqual(before);
  });

  it('fails closed with zero commit writes when a frozen qualification hash drifts', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-qualification-hash-drift-submit-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-qualification-hash-drift-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    const [batch, frozen] = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { algorithmVersionCode: true },
      }),
      prisma.activityAllocationCandidate.findFirstOrThrow({
        where: { allocationBatchId: batchId },
        select: {
          id: true,
          participationIdentityId: true,
          registrationId: true,
          registrationRevisionId: true,
          acceptedAt: true,
          qualificationSnapshotHash: true,
          qualificationScore: true,
          tieBreakKey: true,
        },
      }),
    ]);
    const driftedQualificationHash = 'f'.repeat(64);
    expect(frozen.qualificationSnapshotHash).not.toBe(driftedQualificationHash);
    const driftedCandidateSnapshotHash = createCandidateSnapshotHash({
      activityId: scenario.activityId,
      sessionId: scenario.sessionId,
      positionId: scenario.positionId,
      modeCode: 'qualification_rank',
      algorithmVersionCode: batch.algorithmVersionCode,
      candidates: [
        {
          participationIdentityId: frozen.participationIdentityId,
          registrationId: frozen.registrationId,
          registrationRevisionId: frozen.registrationRevisionId,
          acceptedAt: frozen.acceptedAt,
          qualificationSnapshotHash: driftedQualificationHash,
          qualificationScore: frozen.qualificationScore?.toFixed(4) ?? null,
          tieBreakKey: frozen.tieBreakKey,
        },
      ],
    });
    await prisma.$transaction([
      prisma.activityAllocationCandidate.update({
        where: { id: frozen.id },
        data: { qualificationSnapshotHash: driftedQualificationHash },
      }),
      prisma.activityAllocationBatch.update({
        where: { id: batchId },
        data: { candidateSnapshotHash: driftedCandidateSnapshotHash },
      }),
    ]);
    const before = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, committedAt: true },
      }),
      prisma.activityAllocationCandidate.findMany({
        where: { allocationBatchId: batchId },
        select: { resultCode: true, waitlistRank: true, lotteryOrder: true },
      }),
      prisma.activityAllocationApplicationProjection.count({
        where: { allocationBatchId: batchId },
      }),
      prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ]);
    const commit = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-qualification-hash-drift-commit-${sequence}` });
    expect(commit.status).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus);
    expect(commit.body.code).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code);
    const after = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, committedAt: true },
      }),
      prisma.activityAllocationCandidate.findMany({
        where: { allocationBatchId: batchId },
        select: { resultCode: true, waitlistRank: true, lotteryOrder: true },
      }),
      prisma.activityAllocationApplicationProjection.count({
        where: { allocationBatchId: batchId },
      }),
      prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ]);
    expect(after).toEqual(before);
  });

  it('red-first: numbers session-level qualification waitlists independently for each original position', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    await prisma.activity.update({ where: { id: scenario.activityId }, data: { capacity: 2 } });
    await prisma.activitySession.update({
      where: { id: scenario.sessionId },
      data: { capacity: 2 },
    });
    await prisma.activityCapacityBucket.updateMany({
      where: {
        activityId: scenario.activityId,
        OR: [
          { scopeTypeCode: 'activity_person', scopeId: scenario.activityId },
          { scopeTypeCode: 'session_participation', scopeId: scenario.sessionId },
        ],
      },
      data: { capacity: 2 },
    });
    const secondPosition = await prisma.activitySessionPosition.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        code: `allocation-position-secondary-${sequence}`,
        name: `Allocation Secondary Position ${sequence}`,
        attendanceRoleCode: 'volunteer',
        capacity: 1,
      },
      select: { id: true },
    });
    await prisma.activityCapacityBucket.create({
      data: {
        activityId: scenario.activityId,
        scopeTypeCode: 'position_participation',
        scopeId: secondPosition.id,
        capacity: 1,
      },
    });
    const ruleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: [
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-4'] },
              warnScore: 10,
              sortOrder: 1,
            },
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-3', 'level-4'] },
              warnScore: 10,
              sortOrder: 2,
            },
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-2', 'level-3', 'level-4'] },
              warnScore: 10,
              sortOrder: 3,
            },
          ],
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: ruleSet.id },
      data: { statusCode: 'active' },
    });
    const [firstA, secondA, firstB, secondB] = await Promise.all([
      createActiveApplicant('queue-a-first', 'level-4'),
      createActiveApplicant('queue-a-second', 'level-3'),
      createActiveApplicant('queue-b-first', 'level-2'),
      createActiveApplicant('queue-b-second', 'level-1'),
    ]);
    const submits = [
      { applicant: firstA, positionId: scenario.positionId, key: 'a-first' },
      { applicant: secondA, positionId: scenario.positionId, key: 'a-second' },
      { applicant: firstB, positionId: secondPosition.id, key: 'b-first' },
      { applicant: secondB, positionId: secondPosition.id, key: 'b-second' },
    ];
    for (const submit of submits) {
      const response = await request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', submit.applicant.auth)
        .send({
          operationKey: `batch4-position-queue-${submit.key}-${sequence}`,
          formVersion: null,
          answers: [],
          preferences: [{ sessionId: scenario.sessionId, positionIds: [submit.positionId] }],
        });
      expect(response.status).toBe(201);
    }
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-position-queue-prepare-${sequence}`,
        sessionId: scenario.sessionId,
      });
    expect(prepared.status).toBe(201);
    const committed = await request(httpServer(app))
      .post(
        `${allocationBatchesPath(scenario.activityId)}/${prepared.body.data.batch.batchId}/commit`,
      )
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-position-queue-commit-${sequence}` });
    expect(committed.status).toBe(200);
    const read = await request(httpServer(app))
      .get(`${allocationBatchesPath(scenario.activityId)}/${prepared.body.data.batch.batchId}`)
      .set('Authorization', managerAuth);
    expect(read.status).toBe(200);

    const identities = await prisma.activityParticipationIdentity.findMany({
      where: { activityId: scenario.activityId },
      select: { id: true, memberId: true },
    });
    const identityByMember = new Map(
      identities.map((identity) => [identity.memberId, identity.id]),
    );
    const committedCandidates = committed.body.data.batch.candidates as Array<{
      participationIdentityId: string;
    }>;
    const candidateByIdentity = new Map(
      committedCandidates.map((candidate) => [candidate.participationIdentityId, candidate]),
    );
    expect(candidateByIdentity.get(identityByMember.get(secondA.memberId)!)).toEqual(
      expect.objectContaining({
        qualificationScore: '90.0000',
        resultCode: 'waitlisted',
        waitlistRank: 1,
        waitlistPositionId: scenario.positionId,
      }),
    );
    expect(candidateByIdentity.get(identityByMember.get(secondB.memberId)!)).toEqual(
      expect.objectContaining({
        qualificationScore: '70.0000',
        resultCode: 'waitlisted',
        waitlistRank: 1,
        waitlistPositionId: secondPosition.id,
      }),
    );
    expect(
      read.body.data.candidates.find(
        (candidate: { participationIdentityId: string }) =>
          candidate.participationIdentityId === identityByMember.get(secondB.memberId),
      ),
    ).toEqual(expect.objectContaining({ waitlistPositionId: secondPosition.id, waitlistRank: 1 }));
  });

  it('uses only submitted preference fallthrough during initial session-level allocation', async () => {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'qualification_rank',
      capacity: 2,
    });
    await prisma.activitySession.update({
      where: { id: scenario.sessionId },
      data: { capacity: 2 },
    });
    await prisma.activityCapacityBucket.updateMany({
      where: {
        activityId: scenario.activityId,
        OR: [
          { scopeTypeCode: 'activity_person', scopeId: scenario.activityId },
          { scopeTypeCode: 'session_participation', scopeId: scenario.sessionId },
        ],
      },
      data: { capacity: 2 },
    });
    const fallbackPosition = await prisma.activitySessionPosition.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        code: `allocation-fallback-position-${sequence}`,
        name: `Allocation Fallback Position ${sequence}`,
        attendanceRoleCode: 'volunteer',
        capacity: 1,
      },
      select: { id: true },
    });
    await prisma.activityCapacityBucket.create({
      data: {
        activityId: scenario.activityId,
        scopeTypeCode: 'position_participation',
        scopeId: fallbackPosition.id,
        capacity: 1,
      },
    });
    const first = await createActiveApplicant('fallback-first', 'level-2');
    const ruleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: {
            ruleTypeCode: 'grade',
            enforcementCode: 'warn',
            operator: 'in',
            valueJson: { codes: ['level-2'] },
            warnScore: 10,
            sortOrder: 1,
          },
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: ruleSet.id },
      data: { statusCode: 'active' },
    });
    const firstSubmitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', first.auth)
      .send({
        operationKey: `batch4-fallback-first-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    const secondSubmitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-fallback-second-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [
          {
            sessionId: scenario.sessionId,
            positionIds: [scenario.positionId, fallbackPosition.id],
          },
        ],
      });
    expect(firstSubmitted.status).toBe(201);
    expect(secondSubmitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-fallback-prepare-${sequence}`,
        sessionId: scenario.sessionId,
      });
    expect(prepared.status).toBe(201);
    const committed = await request(httpServer(app))
      .post(
        `${allocationBatchesPath(scenario.activityId)}/${prepared.body.data.batch.batchId}/commit`,
      )
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-fallback-commit-${sequence}` });
    expect(committed.status).toBe(200);
    const identity = await prisma.activityParticipationIdentity.findFirstOrThrow({
      where: { activityId: scenario.activityId, memberId: applicantMemberId },
      select: { currentStatusCode: true, currentPositionId: true },
    });
    expect(identity).toEqual(
      expect.objectContaining({
        currentStatusCode: 'pass',
        currentPositionId: fallbackPosition.id,
      }),
    );
  });

  it('promotes only the same persisted waitlist position after a committed allocation cancellation', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    await prisma.activity.update({ where: { id: scenario.activityId }, data: { capacity: 2 } });
    await prisma.activitySession.update({
      where: { id: scenario.sessionId },
      data: { capacity: 2 },
    });
    await prisma.activityCapacityBucket.updateMany({
      where: {
        activityId: scenario.activityId,
        OR: [
          { scopeTypeCode: 'activity_person', scopeId: scenario.activityId },
          { scopeTypeCode: 'session_participation', scopeId: scenario.sessionId },
        ],
      },
      data: { capacity: 2 },
    });
    const secondPosition = await prisma.activitySessionPosition.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        code: `allocation-promotion-secondary-${sequence}`,
        name: `Allocation Promotion Secondary ${sequence}`,
        attendanceRoleCode: 'volunteer',
        capacity: 1,
      },
      select: { id: true },
    });
    await prisma.activityCapacityBucket.create({
      data: {
        activityId: scenario.activityId,
        scopeTypeCode: 'position_participation',
        scopeId: secondPosition.id,
        capacity: 1,
      },
    });
    const ruleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: [
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-4'] },
              warnScore: 10,
              sortOrder: 1,
            },
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-3', 'level-4'] },
              warnScore: 10,
              sortOrder: 2,
            },
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'warn',
              operator: 'in',
              valueJson: { codes: ['level-2', 'level-3', 'level-4'] },
              warnScore: 10,
              sortOrder: 3,
            },
          ],
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: ruleSet.id },
      data: { statusCode: 'active' },
    });
    const [firstA, secondA, firstB, secondB] = await Promise.all([
      createActiveApplicant('promotion-a-first', 'level-4'),
      createActiveApplicant('promotion-a-second', 'level-3'),
      createActiveApplicant('promotion-b-first', 'level-2'),
      createActiveApplicant('promotion-b-second', 'level-1'),
    ]);
    const submissions = [
      { applicant: firstA, positionId: scenario.positionId, key: 'a-first' },
      { applicant: secondA, positionId: scenario.positionId, key: 'a-second' },
      { applicant: firstB, positionId: secondPosition.id, key: 'b-first' },
      { applicant: secondB, positionId: secondPosition.id, key: 'b-second' },
    ];
    const registrationByMember = new Map<string, string>();
    for (const submission of submissions) {
      const submitted = await request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', submission.applicant.auth)
        .send({
          operationKey: `batch4-promotion-${submission.key}-${sequence}`,
          formVersion: null,
          answers: [],
          preferences: [{ sessionId: scenario.sessionId, positionIds: [submission.positionId] }],
        });
      expect(submitted.status).toBe(201);
      registrationByMember.set(
        submission.applicant.memberId,
        submitted.body.data.registrationId as string,
      );
    }
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-promotion-prepare-${sequence}`,
        sessionId: scenario.sessionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    const committed = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-promotion-commit-${sequence}` });
    expect(committed.status).toBe(200);

    const identities = await prisma.activityParticipationIdentity.findMany({
      where: { activityId: scenario.activityId },
      select: { id: true, memberId: true },
    });
    const identityByMember = new Map(
      identities.map((identity) => [identity.memberId, identity.id]),
    );
    const candidates = await prisma.activityAllocationCandidate.findMany({
      where: { allocationBatchId: batchId },
      select: {
        participationIdentityId: true,
        resultCode: true,
        waitlistRank: true,
        waitlistPositionId: true,
      },
    });
    const candidateByIdentity = new Map(
      candidates.map((candidate) => [candidate.participationIdentityId, candidate]),
    );
    expect(candidateByIdentity.get(identityByMember.get(secondA.memberId)!)).toEqual(
      expect.objectContaining({
        resultCode: 'waitlisted',
        waitlistRank: 1,
        waitlistPositionId: scenario.positionId,
      }),
    );
    expect(candidateByIdentity.get(identityByMember.get(secondB.memberId)!)).toEqual(
      expect.objectContaining({
        resultCode: 'waitlisted',
        waitlistRank: 1,
        waitlistPositionId: secondPosition.id,
      }),
    );

    const cancelled = await request(httpServer(app))
      .patch(`/api/app/v1/my/registrations/${registrationByMember.get(firstA.memberId)!}/cancel`)
      .set('Authorization', firstA.auth)
      .send({ cancelReason: 'free A allocation slot' });
    expect(cancelled.status).toBe(200);

    const after = await prisma.activityParticipationIdentity.findMany({
      where: { activityId: scenario.activityId },
      select: { memberId: true, currentStatusCode: true, currentPositionId: true },
    });
    const afterByMember = new Map(after.map((identity) => [identity.memberId, identity]));
    expect(afterByMember.get(firstA.memberId)).toEqual(
      expect.objectContaining({ currentStatusCode: 'cancelled', currentPositionId: null }),
    );
    expect(afterByMember.get(secondA.memberId)).toEqual(
      expect.objectContaining({
        currentStatusCode: 'pass',
        currentPositionId: scenario.positionId,
      }),
    );
    expect(afterByMember.get(firstB.memberId)).toEqual(
      expect.objectContaining({ currentStatusCode: 'pass', currentPositionId: secondPosition.id }),
    );
    expect(afterByMember.get(secondB.memberId)).toEqual(
      expect.objectContaining({ currentStatusCode: 'waitlisted', currentPositionId: null }),
    );
  });

  it('red-first: void fails closed with zero writes when a committed candidate queue position drifts', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const alternatePosition = await prisma.activitySessionPosition.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        code: `allocation-void-drift-alternate-${sequence}`,
        name: `Allocation Void Drift Alternate ${sequence}`,
        attendanceRoleCode: 'volunteer',
        capacity: 1,
      },
      select: { id: true },
    });
    const second = await createActiveApplicant('void-drift-second', 'level-2');
    const ruleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: {
            ruleTypeCode: 'grade',
            enforcementCode: 'warn',
            operator: 'in',
            valueJson: { codes: ['level-1'] },
            warnScore: 10,
            sortOrder: 1,
          },
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: ruleSet.id },
      data: { statusCode: 'active' },
    });
    const command = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const firstSubmitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({ ...command, operationKey: `batch4-void-drift-first-${sequence}` });
    const secondSubmitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', second.auth)
      .send({ ...command, operationKey: `batch4-void-drift-second-${sequence}` });
    expect(firstSubmitted.status).toBe(201);
    expect(secondSubmitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-void-drift-prepare-${sequence}`,
        sessionId: scenario.sessionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    const committed = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-void-drift-commit-${sequence}` });
    expect(committed.status).toBe(200);

    const waitlistedIdentity = await prisma.activityParticipationIdentity.findFirstOrThrow({
      where: { activityId: scenario.activityId, memberId: second.memberId },
      select: { id: true, currentRevision: true, currentStatusCode: true },
    });
    expect(waitlistedIdentity.currentStatusCode).toBe('waitlisted');
    const waitlistedCandidate = await prisma.activityAllocationCandidate.findFirstOrThrow({
      where: { allocationBatchId: batchId, participationIdentityId: waitlistedIdentity.id },
      select: { id: true, waitlistPositionId: true, waitlistRank: true },
    });
    expect(waitlistedCandidate).toEqual(
      expect.objectContaining({ waitlistPositionId: scenario.positionId, waitlistRank: 1 }),
    );

    // This is an intentional downstream-drift fixture: it stays D87-FK-valid but no longer
    // agrees with the immutable current waitlist revision. The HTTP void must refuse to rewrite.
    await prisma.activityAllocationCandidate.update({
      where: { id: waitlistedCandidate.id },
      data: { waitlistPositionId: alternatePosition.id },
    });
    const before = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, voidReason: true, voidedAt: true },
      }),
      prisma.activityParticipationRevision.count({ where: { identityId: waitlistedIdentity.id } }),
      prisma.capacityReservation.count({
        where: { identityId: waitlistedIdentity.id, status: 'active' },
      }),
    ]);

    const voided = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/void`)
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-void-drift-void-${sequence}`,
        reason: 'must not overwrite drift',
      });
    expect(voided.status).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus);
    expect(voided.body.code).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code);

    const after = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, voidReason: true, voidedAt: true },
      }),
      prisma.activityParticipationRevision.count({ where: { identityId: waitlistedIdentity.id } }),
      prisma.capacityReservation.count({
        where: { identityId: waitlistedIdentity.id, status: 'active' },
      }),
    ]);
    expect(after).toEqual(before);
  });

  it('fails closed with zero void writes when a committed capacity bucket drifts', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'qualification_rank' });
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-void-bucket-drift-submit-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-void-bucket-drift-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    const committed = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-void-bucket-drift-commit-${sequence}` });
    expect(committed.status).toBe(200);
    const projection = await prisma.activityAllocationApplicationProjection.findFirstOrThrow({
      where: { allocationBatchId: batchId },
      select: { positionBucketId: true, participationIdentityId: true },
    });
    expect(projection.positionBucketId).toEqual(expect.any(String));
    // This is an FK-valid downstream drift. Void must stop before releasing reservations or
    // appending a pending revision when the committed bucket no longer reconciles to live rows.
    await prisma.activityCapacityBucket.update({
      where: { id: projection.positionBucketId! },
      data: { occupied: 0 },
    });
    const before = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, voidReason: true, voidedAt: true },
      }),
      prisma.activityParticipationRevision.count({
        where: { identityId: projection.participationIdentityId },
      }),
      prisma.capacityReservation.count({
        where: { identityId: projection.participationIdentityId, status: 'active' },
      }),
    ]);
    const voided = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/void`)
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-void-bucket-drift-void-${sequence}`,
        reason: 'bucket counter no longer matches live reservations',
      });
    expect(voided.status).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus);
    expect(voided.body.code).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code);
    const after = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: { statusCode: true, voidReason: true, voidedAt: true },
      }),
      prisma.activityParticipationRevision.count({
        where: { identityId: projection.participationIdentityId },
      }),
      prisma.capacityReservation.count({
        where: { identityId: projection.participationIdentityId, status: 'active' },
      }),
    ]);
    expect(after).toEqual(before);
  });

  it('accepts a scoped invitation through the canonical command and first_come allocation chain', async () => {
    const scenario = await createCandidateScenario({
      allocationModeCode: 'first_come',
      capacity: 1,
    });
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { isPublicRegistration: false },
    });
    const created = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${scenario.activityId}/invitations`)
      .set('Authorization', managerAuth)
      .send({
        memberId: applicantMemberId,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
        expiresAt: '2099-12-31T23:59:59.000Z',
      });
    expect(created.status).toBe(201);
    const invitationId = created.body.data.invitationId as string;
    const acceptance = {
      operationKey: `batch4-invitation-accept-${sequence}`,
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const accepted = await request(httpServer(app))
      .post(`/api/app/v1/my/activity-invitations/${invitationId}/accept`)
      .set('Authorization', applicantAuth)
      .send(acceptance);
    expect(accepted.status).toBe(201);
    const acceptedReplay = await request(httpServer(app))
      .post(`/api/app/v1/my/activity-invitations/${invitationId}/accept`)
      .set('Authorization', applicantAuth)
      .send(acceptance);
    expect(acceptedReplay.status).toBe(201);
    expect(acceptedReplay.body.data).toEqual(accepted.body.data);

    const [invitation, identity] = await Promise.all([
      prisma.activityInvitation.findUniqueOrThrow({
        where: { id: invitationId },
        select: { statusCode: true, operationKey: true, requestHash: true, respondedAt: true },
      }),
      prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { activityId: scenario.activityId, memberId: applicantMemberId },
        select: { currentStatusCode: true, currentPositionId: true, capacityReservationId: true },
      }),
    ]);
    expect(invitation).toEqual(
      expect.objectContaining({
        statusCode: 'accepted',
        operationKey: acceptance.operationKey,
        requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        respondedAt: expect.any(Date),
      }),
    );
    expect(identity).toEqual(
      expect.objectContaining({
        currentStatusCode: 'pass',
        currentPositionId: scenario.positionId,
        capacityReservationId: expect.any(String),
      }),
    );
  });

  // ===== ⭐ AC-019(2026-08 验收补写)=====
  //
  // 合同原句:「邀请有接受、拒绝、撤回和过期入口;**接受邀请仍检查硬资格、保险、名额和必要表单**。」
  //
  // 四个**入口**都已有真用例(接受在本 spec,拒绝 / 撤回 / 过期在
  // `activity-batch4-invitation-visitor.e2e-spec.ts`);缺的是后半句的**断点位置**:
  // accept 侧此前只断言了「名额」这一格(`capacityReservationId` + first_come pass/pending),
  // 硬资格 / 保险 / 必要表单三格的断言**全在自助报名入口上**;
  // 三条既有 accept 用例一律 `formVersion: null, answers: []`、活动上没有 active Form。
  //
  // ⚠️ accept **刻意不建自己的 caller**:它在 Activity→Invitation 锁序内复用 canonical
  //    `submitInTransaction(source: 'invitation')` 的同一组闸(不留邀请旁路)。
  //    ⇒ 本条要证的正是「复用」这件事在**邀请入口**上真的成立,而不是再实现一遍逻辑。
  //
  // 三格各一条负例 + 表单那格带**正对照**(否则"表单闸"可能只是"一律拒绝"):
  //   ① 硬资格 block ⇒ 21040 ACTIVITY_QUALIFICATION_NOT_MET
  //   ② 保险要求未满足 ⇒ 26030 INSURANCE_REQUIRED
  //   ③ 必要表单:版本对不上 ⇒ 21036;版本对但必填项没答 ⇒ 21037;**答齐 ⇒ 201**(正对照)
  // 每条负例都回读:邀请仍 `pending`、该活动上**零身份行** —— 拒绝是零写,不是"写了再回滚一半"。
  it('AC-019 接受邀请入口自己也过硬资格 / 保险 / 必要表单三闸(名额那格已由既有用例覆盖)', async () => {
    /** 建一场 first_come 邀请制活动并给申请人发一张邀请,返回可直接 accept 的上下文。 */
    async function invitedScenario(
      label: string,
      activityPatch: Record<string, unknown> = {},
    ): Promise<{
      activityId: string;
      sessionId: string;
      positionId: string;
      invitationId: string;
    }> {
      const scenario = await createCandidateScenario({
        allocationModeCode: 'first_come',
        capacity: 1,
      });
      await prisma.activity.update({
        where: { id: scenario.activityId },
        data: { isPublicRegistration: false, ...activityPatch },
      });
      const created = await request(httpServer(app))
        .post(`/api/app/v1/my/managed-activities/${scenario.activityId}/invitations`)
        .set('Authorization', managerAuth)
        .send({
          memberId: applicantMemberId,
          sessionId: scenario.sessionId,
          positionId: scenario.positionId,
          expiresAt: '2099-12-31T23:59:59.000Z',
        });
      expect(created.status).toBe(201);
      return { ...scenario, invitationId: created.body.data.invitationId as string };
    }

    const acceptWith = async (
      context: { invitationId: string; sessionId: string; positionId: string },
      body: { formVersion: number | null; answers: Array<{ fieldCode: string; value: unknown }> },
      keySuffix: string,
    ) =>
      await request(httpServer(app))
        .post(`/api/app/v1/my/activity-invitations/${context.invitationId}/accept`)
        .set('Authorization', applicantAuth)
        .send({
          operationKey: `ac019-${keySuffix}-${sequence}`,
          formVersion: body.formVersion,
          answers: body.answers,
          preferences: [{ sessionId: context.sessionId, positionIds: [context.positionId] }],
        });

    /** 负例的共同后置条件:邀请仍 pending、该活动上零身份行(拒绝是零写)。 */
    async function expectRefusedWithoutWrite(context: {
      activityId: string;
      invitationId: string;
    }): Promise<void> {
      await expect(
        prisma.activityInvitation.findUniqueOrThrow({
          where: { id: context.invitationId },
          select: { statusCode: true, respondedAt: true },
        }),
      ).resolves.toStrictEqual({ statusCode: 'pending', respondedAt: null });
      await expect(
        prisma.activityParticipationIdentity.count({
          where: { activityId: context.activityId, memberId: applicantMemberId },
        }),
      ).resolves.toBe(0);
    }

    // 接受邀请时使用队员当前资料，不能把被邀请当作已满足资格。
    await prisma.memberProfile.upsert({
      where: { memberId: applicantMemberId },
      create: { memberId: applicantMemberId, volunteerNo: 'SYN-INVT' },
      update: { genderCode: null, birthDate: null },
    });
    const gender = await invitedScenario('gender', { genderRequirementCode: 'female' });
    const age = await invitedScenario('age');
    const rule = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: age.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: {
            ruleTypeCode: 'age',
            enforcementCode: 'block',
            operator: 'between',
            valueJson: { minYears: 18 },
            sortOrder: 1,
          },
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: rule.id },
      data: { statusCode: 'active' },
    });
    for (const [context, error, suffix] of [
      [gender, REGISTRATION_MESSAGES.missingGender, 'missing-gender'],
      [age, REGISTRATION_MESSAGES.missingBirthDate, 'missing-birth'],
    ] as const) {
      const response = await acceptWith(context, { formVersion: null, answers: [] }, suffix);
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: error.code, message: error.message });
      await expectRefusedWithoutWrite(context);
    }

    // ① 硬资格:申请人 gradeCode = 'level-1',规则只放行 'level-2' ⇒ block。
    const qualification = await invitedScenario('qualification');
    // ⚠️ `active` 的规则集在 DB 上是**冻结**的(`activity_qualification_rule_parent_frozen`),
    //    规则只能在 draft 期插入 ⇒ 先建 draft 带规则,再翻 active。沿资格 spec 的既有做法。
    const ruleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: qualification.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: [
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'block',
              operator: 'in',
              valueJson: { codes: ['level-2'] },
              sortOrder: 1,
            },
          ],
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: ruleSet.id },
      data: { statusCode: 'active' },
    });
    expect(
      (await acceptWith(qualification, { formVersion: null, answers: [] }, 'qualification')).body
        .code,
    ).toBe(BizCode.ACTIVITY_QUALIFICATION_NOT_MET.code);
    await expectRefusedWithoutWrite(qualification);

    // ② 保险:活动要求保险而申请人没有任何可用保险来源。
    const insurance = await invitedScenario('insurance', { requiresInsurance: true });
    expect(
      (await acceptWith(insurance, { formVersion: null, answers: [] }, 'insurance')).body.code,
    ).toBe(BizCode.INSURANCE_REQUIRED.code);
    await expectRefusedWithoutWrite(insurance);

    // ③ 必要表单:活动上有一份 active 表单,含一道必填短文本。
    const form = await invitedScenario('form');
    await prisma.registrationFormVersion.create({
      data: {
        activityId: form.activityId,
        version: 1,
        statusCode: 'active',
        workflowRevision: 1,
        schemaHash: 'c'.repeat(64),
        activatedAt: new Date(),
        fields: {
          create: [
            {
              fieldCode: 'ac019-required',
              typeCode: 'short_text',
              label: 'AC-019 必填项',
              required: true,
              minLength: 2,
              maxLength: 10,
              visibilityCode: 'self_only',
              exportable: false,
              sortOrder: 1,
            },
          ],
        },
      },
    });
    // ③-a 版本对不上(邀请入口以前一律传 null,正是这一格从没被测过的原因)。
    expect(
      (await acceptWith(form, { formVersion: null, answers: [] }, 'form-version')).body.code,
    ).toBe(BizCode.REGISTRATION_FORM_VERSION_INVALID.code);
    await expectRefusedWithoutWrite(form);
    // ③-b 版本对了,但必填项没答。
    expect((await acceptWith(form, { formVersion: 1, answers: [] }, 'form-answer')).body.code).toBe(
      BizCode.REGISTRATION_FORM_ANSWER_INVALID.code,
    );
    await expectRefusedWithoutWrite(form);
    // ③-c ⭐ 正对照:答齐就通过 —— 证明这道闸不是"一律拒绝",三条负例才有意义。
    const accepted = await acceptWith(
      form,
      { formVersion: 1, answers: [{ fieldCode: 'ac019-required', value: '已答' }] },
      'form-ok',
    );
    expect(accepted.status).toBe(201);
    await expect(
      prisma.activityInvitation.findUniqueOrThrow({
        where: { id: form.invitationId },
        select: { statusCode: true },
      }),
    ).resolves.toStrictEqual({ statusCode: 'accepted' });
    await expect(
      prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { activityId: form.activityId, memberId: applicantMemberId },
        select: { currentStatusCode: true },
      }),
    ).resolves.toStrictEqual({ currentStatusCode: 'pass' });
  });

  it.each(['qualification_rank', 'lottery'] as const)(
    'keeps invitation acceptance pending until a %s allocation batch is prepared',
    async (allocationModeCode) => {
      const scenario = await createCandidateScenario({ allocationModeCode });
      await prisma.activity.update({
        where: { id: scenario.activityId },
        data: { isPublicRegistration: false },
      });
      const created = await request(httpServer(app))
        .post(`/api/app/v1/my/managed-activities/${scenario.activityId}/invitations`)
        .set('Authorization', managerAuth)
        .send({
          memberId: applicantMemberId,
          sessionId: scenario.sessionId,
          positionId: scenario.positionId,
          expiresAt: '2099-12-31T23:59:59.000Z',
        });
      expect(created.status).toBe(201);
      const invitationId = created.body.data.invitationId as string;
      const accepted = await request(httpServer(app))
        .post(`/api/app/v1/my/activity-invitations/${invitationId}/accept`)
        .set('Authorization', applicantAuth)
        .send({
          operationKey: `batch4-invitation-${allocationModeCode}-accept-${sequence}`,
          formVersion: null,
          answers: [],
          preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
        });
      expect(accepted.status).toBe(201);
      const identity = await prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { activityId: scenario.activityId, memberId: applicantMemberId },
        select: { currentStatusCode: true, currentPositionId: true, capacityReservationId: true },
      });
      expect(identity).toEqual({
        currentStatusCode: 'pending',
        currentPositionId: null,
        capacityReservationId: null,
      });
      expect(
        await prisma.activityAllocationBatch.count({ where: { activityId: scenario.activityId } }),
      ).toBe(0);
      await prisma.activity.update({
        where: { id: scenario.activityId },
        data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
      });
      const prepared = await request(httpServer(app))
        .post(allocationBatchesPath(scenario.activityId))
        .set('Authorization', managerAuth)
        .send({
          operationKey: `batch4-invitation-${allocationModeCode}-prepare-${sequence}`,
          sessionId: scenario.sessionId,
          positionId: scenario.positionId,
        });
      expect(prepared.status).toBe(201);
      expect(prepared.body.data.batch.modeCode).toBe(allocationModeCode);
    },
  );

  it('keeps lottery seed concealed at prepare, verifies its commitment at commit, and replays commit exactly', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'lottery', capacity: 1 });
    const secondUser = await createTestUser(app, {
      username: `batch4-lottery-second-${sequence}`,
      role: Role.USER,
    });
    const secondMember = await prisma.member.create({
      data: {
        memberNo: `B4-LOTTERY-SECOND-${sequence}`,
        ...memberIdentityData('Batch4 Lottery Second'),
        gradeCode: 'level-1',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    await prisma.user.update({
      where: { id: secondUser.id },
      data: { memberId: secondMember.id },
    });
    const secondAuth = (await loginAs(app, secondUser.username)).authHeader;
    const command = {
      formVersion: null,
      answers: [],
      preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
    };
    const [first, second] = await Promise.all([
      request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', applicantAuth)
        .send({ ...command, operationKey: `batch4-lottery-first-${sequence}` }),
      request(httpServer(app))
        .post(registrationPath(scenario.activityId))
        .set('Authorization', secondAuth)
        .send({ ...command, operationKey: `batch4-lottery-second-${sequence}` }),
    ]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });

    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-lottery-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(prepared.status).toBe(201);
    expect(prepared.body.data.batch.randomSeedReveal).toBeNull();
    expect(
      prepared.body.data.batch.candidates.every(
        (candidate: { lotteryOrder: number | null }) => candidate.lotteryOrder === null,
      ),
    ).toBe(true);
    const batchId = prepared.body.data.batch.batchId as string;
    const beforeCommit = await prisma.activityAllocationBatch.findUniqueOrThrow({
      where: { id: batchId },
      select: { randomCommitment: true, randomSeedReveal: true },
    });
    expect(beforeCommit.randomCommitment).toMatch(/^[a-f0-9]{64}$/);
    expect(beforeCommit.randomSeedReveal).toBeNull();

    const commitBody = { operationKey: `batch4-lottery-commit-${sequence}` };
    const committed = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send(commitBody);
    expect(committed.status).toBe(200);
    const reveal = committed.body.data.batch.randomSeedReveal as string;
    expect(reveal).toMatch(/^[a-f0-9]{64}$/);
    expect(createHash('sha256').update(reveal, 'utf8').digest('hex')).toBe(
      beforeCommit.randomCommitment,
    );
    expect(
      committed.body.data.batch.candidates
        .map((candidate: { lotteryOrder: number | null }) => candidate.lotteryOrder)
        .sort((left: number, right: number) => left - right),
    ).toEqual([1, 2]);
    expect(
      committed.body.data.batch.candidates.filter(
        (candidate: { resultCode: string | null }) => candidate.resultCode === 'allocated',
      ),
    ).toHaveLength(1);
    const commitReplay = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send(commitBody);
    expect(commitReplay.status).toBe(200);
    expect(commitReplay.body.data).toEqual(committed.body.data);
  });

  it('fails closed with zero commit writes when a lottery commitment drifts after prepare', async () => {
    const scenario = await createCandidateScenario({ allocationModeCode: 'lottery', capacity: 1 });
    const submitted = await request(httpServer(app))
      .post(registrationPath(scenario.activityId))
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch4-lottery-commitment-drift-submit-${sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    const prepared = await request(httpServer(app))
      .post(allocationBatchesPath(scenario.activityId))
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch4-lottery-commitment-drift-prepare-${sequence}`,
        sessionId: scenario.sessionId,
        positionId: scenario.positionId,
      });
    expect(prepared.status).toBe(201);
    const batchId = prepared.body.data.batch.batchId as string;
    await prisma.activityAllocationBatch.update({
      where: { id: batchId },
      data: {
        randomCommitment: createHash('sha256')
          .update(`wrong lottery commitment ${sequence}`, 'utf8')
          .digest('hex'),
      },
    });
    const before = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: {
          statusCode: true,
          randomCommitment: true,
          randomSeedReveal: true,
          committedAt: true,
        },
      }),
      prisma.activityAllocationCandidate.findMany({
        where: { allocationBatchId: batchId },
        select: { resultCode: true, lotteryOrder: true, waitlistRank: true },
      }),
      prisma.activityAllocationApplicationProjection.count({
        where: { allocationBatchId: batchId },
      }),
      prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ]);

    const commit = await request(httpServer(app))
      .post(`${allocationBatchesPath(scenario.activityId)}/${batchId}/commit`)
      .set('Authorization', managerAuth)
      .send({ operationKey: `batch4-lottery-commitment-drift-commit-${sequence}` });
    expect(commit.status).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.httpStatus);
    expect(commit.body.code).toBe(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code);
    const after = await Promise.all([
      prisma.activityAllocationBatch.findUniqueOrThrow({
        where: { id: batchId },
        select: {
          statusCode: true,
          randomCommitment: true,
          randomSeedReveal: true,
          committedAt: true,
        },
      }),
      prisma.activityAllocationCandidate.findMany({
        where: { allocationBatchId: batchId },
        select: { resultCode: true, lotteryOrder: true, waitlistRank: true },
      }),
      prisma.activityAllocationApplicationProjection.count({
        where: { allocationBatchId: batchId },
      }),
      prisma.capacityReservation.count({
        where: { activityId: scenario.activityId, status: 'active' },
      }),
    ]);
    expect(after).toEqual(before);
  });
});
