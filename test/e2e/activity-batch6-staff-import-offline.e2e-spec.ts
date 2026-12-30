import { seedHistoricalEarlyClose } from '../helpers/historical-early-close';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BindingScopeType,
  BindingStatus,
  MemberStatus,
  type Prisma,
  PrincipalType,
  Role,
} from '@prisma/client';
import request from 'supertest';

import { PrismaService } from '../../src/database/prisma.service';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { AttachmentStorageOrchestrator } from '../../src/modules/attachments/attachment-storage-orchestrator';
import { StorageConsistencyWorker } from '../../src/modules/attachments/storage-consistency.worker';
import { StorageObjectLedgerService } from '../../src/modules/storage/storage-object-ledger.service';
import { AttendanceImportAttachmentService } from '../../src/modules/attendances/attendance-import-attachment.service';
import { AttendanceImportPreviewService } from '../../src/modules/attendances/attendance-import-preview.service';
import { expectBizError } from '../helpers/biz-code.assert';
import type { JwtConfig } from '../../src/config/jwt.config';
import { ActivityBatchWorker } from '../../src/modules/activities/activity-batch.worker';
import { signAttendanceMemberCredential } from '../../src/modules/attendances/attendance-member-credential-token';
import { LocalStorageProvider } from '../../src/modules/storage/providers/local.provider';
import { loginAs } from '../fixtures/auth.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

type Scenario = { activityId: string; sessionId: string; positionId: string };

describe('activity batch6 staff/import/offline runtime', () => {
  const previousResponsibilityWorkflow = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
  let app: INestApplication;
  let peerApp: INestApplication;
  let prisma: PrismaService;
  let peerPrisma: PrismaService;
  let managerAuth: string;
  let managerPeerAuth: string;
  let applicantAuth: string;
  let otherApplicantAuth: string;
  let operatorAuth: string;
  let adminAuth: string;
  let managerMemberId: string;
  let managerUserId: string;
  let applicantMemberId: string;
  let applicantUserId: string;
  let otherApplicantMemberId: string;
  let operatorMemberId: string;
  let activityOwnerRoleId: string;
  let sequence = 0;

  beforeAll(async () => {
    // 第 7 批第 ③ 刀 —— 活动 v1.1 单一 cutover gate(合同 §16.2)。本 spec 驱动的是
    // **结算真相链**(打卡 / 封场 / 结算 / 账本 / 关账 / 更正),那条链按定义只在闸开时存在;
    // 闸关(默认 = 今天的行为)时这些写入口一律回 20153。故此处显式置真,
    // **断言一字未改** —— 改的只是这个 spec 声明自己跑在哪一侧闸。
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    peerApp = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    peerPrisma = peerApp.get(PrismaService);
    activityOwnerRoleId = (await seedActivityResponsibilitySystemRoles(app))['activity-owner'];

    const [manager, applicant, otherApplicant, operator, admin] = await Promise.all([
      createTestUser(app, { username: 'batch6-onsite-manager', role: Role.USER }),
      createTestUser(app, { username: 'batch6-onsite-applicant', role: Role.USER }),
      createTestUser(app, { username: 'batch6-onsite-other-applicant', role: Role.USER }),
      createTestUser(app, { username: 'batch6-onsite-operator', role: Role.USER }),
      createTestUser(app, { username: 'batch6-onsite-admin', role: Role.SUPER_ADMIN }),
    ]);
    const [managerMember, applicantMember, otherApplicantMember, operatorMember, adminMember] =
      await Promise.all([
        prisma.member.create({
          data: {
            memberNo: 'B6-ONSITE-MANAGER',
            ...memberIdentityData('Batch6 Onsite Manager'),
            gradeCode: 'L1',
            status: MemberStatus.ACTIVE,
          },
          select: { id: true },
        }),
        prisma.member.create({
          data: {
            memberNo: 'B6-ONSITE-APPLICANT',
            ...memberIdentityData('Batch6 Onsite Applicant'),
            gradeCode: 'level-1',
            status: MemberStatus.ACTIVE,
          },
          select: { id: true },
        }),
        prisma.member.create({
          data: {
            memberNo: 'B6-ONSITE-OTHER-APPLICANT',
            ...memberIdentityData('Batch6 Onsite Other Applicant'),
            gradeCode: 'level-1',
            status: MemberStatus.ACTIVE,
          },
          select: { id: true },
        }),
        prisma.member.create({
          data: {
            memberNo: 'B6-ONSITE-OPERATOR',
            ...memberIdentityData('Batch6 Onsite Operator'),
            gradeCode: 'level-1',
            status: MemberStatus.ACTIVE,
          },
          select: { id: true },
        }),
        prisma.member.create({
          data: {
            memberNo: 'B6-ONSITE-ADMIN',
            ...memberIdentityData('Batch6 Onsite Admin'),
            gradeCode: 'L1',
            status: MemberStatus.ACTIVE,
          },
          select: { id: true },
        }),
      ]);
    managerMemberId = managerMember.id;
    managerUserId = manager.id;
    applicantMemberId = applicantMember.id;
    applicantUserId = applicant.id;
    otherApplicantMemberId = otherApplicantMember.id;
    operatorMemberId = operatorMember.id;
    await Promise.all([
      prisma.user.update({ where: { id: manager.id }, data: { memberId: managerMember.id } }),
      prisma.user.update({ where: { id: applicant.id }, data: { memberId: applicantMember.id } }),
      prisma.user.update({
        where: { id: otherApplicant.id },
        data: { memberId: otherApplicantMember.id },
      }),
      prisma.user.update({ where: { id: operator.id }, data: { memberId: operatorMember.id } }),
      prisma.user.update({ where: { id: admin.id }, data: { memberId: adminMember.id } }),
    ]);
    [managerAuth, managerPeerAuth, applicantAuth, otherApplicantAuth, operatorAuth, adminAuth] =
      await Promise.all([
        loginAs(app, manager.username).then(({ authHeader }) => authHeader),
        loginAs(peerApp, manager.username).then(({ authHeader }) => authHeader),
        loginAs(app, applicant.username).then(({ authHeader }) => authHeader),
        loginAs(app, otherApplicant.username).then(({ authHeader }) => authHeader),
        loginAs(app, operator.username).then(({ authHeader }) => authHeader),
        loginAs(app, admin.username).then(({ authHeader }) => authHeader),
      ]);
  }, 90_000);

  afterAll(async () => {
    delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    await Promise.all([app.close(), peerApp.close()]);
    if (previousResponsibilityWorkflow === undefined) {
      delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
    } else {
      process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = previousResponsibilityWorkflow;
    }
  });

  async function createScenario(input: { capacity?: number } = {}): Promise<Scenario> {
    const index = ++sequence;
    const capacity = input.capacity ?? 1;
    const now = new Date();
    const startAt = new Date(now.getTime() - 10 * 60_000);
    const endAt = new Date(now.getTime() + 2 * 60 * 60_000);
    const organization = await prisma.organization.create({
      data: {
        name: `Batch6 Onsite Team ${index}`,
        nodeTypeCode: 'batch6-onsite-team',
      },
      select: { id: true },
    });
    const activity = await prisma.activity.create({
      data: {
        title: `Batch6 Onsite Activity ${index}`,
        activityTypeCode: 'training',
        organizationId: organization.id,
        startAt,
        endAt,
        location: 'Batch6 Onsite Field',
        statusCode: 'published',
        publishedAt: now,
        capacity,
        isPublicRegistration: true,
        allocationModeCode: 'first_come',
        registrationDeadline: new Date(now.getTime() + 60 * 60_000),
      },
      select: { id: true },
    });
    const publishReview = await prisma.activityPublishReview.create({
      data: {
        activityId: activity.id,
        requestType: 'initial',
        requestVersion: 1,
        baseRevision: 0,
        status: 'approved',
        snapshot: {},
        directPublish: true,
        submittedByUserId: managerUserId,
        reviewedByUserId: managerUserId,
        reviewedAt: now,
      },
      select: { id: true },
    });
    await prisma.activityRuleSnapshot.create({
      data: {
        activityId: activity.id,
        workflowRevision: 0,
        resolvedConfig: {},
        snapshotHash: 'a'.repeat(64),
        createdByReviewId: publishReview.id,
      },
    });
    const session = await prisma.activitySession.create({
      data: {
        activityId: activity.id,
        code: `batch6-onsite-session-${index}`,
        name: `Batch6 Onsite Session ${index}`,
        startAt,
        endAt,
        locationText: 'Batch6 Onsite Field',
        capacity,
        checkInOpenAt: new Date(now.getTime() - 30 * 60_000),
        checkInCloseAt: new Date(now.getTime() + 30 * 60_000),
        checkOutOpenAt: new Date(now.getTime() - 30 * 60_000),
        checkOutCloseAt: new Date(now.getTime() + 3 * 60 * 60_000),
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
      select: { id: true },
    });
    const position = await prisma.activitySessionPosition.create({
      data: {
        activityId: activity.id,
        sessionId: session.id,
        code: `batch6-onsite-position-${index}`,
        name: `Batch6 Onsite Position ${index}`,
        attendanceRoleCode: 'volunteer',
        capacity,
      },
      select: { id: true },
    });
    await prisma.activityCapacityBucket.createMany({
      data: [
        {
          activityId: activity.id,
          scopeTypeCode: 'activity_person',
          scopeId: activity.id,
          capacity,
        },
        {
          activityId: activity.id,
          scopeTypeCode: 'session_participation',
          scopeId: session.id,
          capacity,
        },
        {
          activityId: activity.id,
          scopeTypeCode: 'position_participation',
          scopeId: position.id,
          capacity,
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
        note: `batch6 onsite fixture ${index}`,
      },
    });
    return { activityId: activity.id, sessionId: session.id, positionId: position.id };
  }

  async function submitMember(
    scenario: Scenario,
    input: { auth: string; memberId: string },
  ): Promise<string> {
    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/activities/${scenario.activityId}/registrations`)
      .set('Authorization', input.auth)
      .send({
        operationKey: `batch6-onsite-register-${++sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    return prisma.activityParticipationIdentity
      .findFirstOrThrow({
        where: {
          activityId: scenario.activityId,
          sessionId: scenario.sessionId,
          memberId: input.memberId,
        },
        select: { id: true },
      })
      .then((identity) => identity.id);
  }

  async function submitApplicant(scenario: Scenario): Promise<string> {
    return submitMember(scenario, { auth: applicantAuth, memberId: applicantMemberId });
  }

  it('proves B6 uses two Nest applications with independent PostgreSQL pools', async () => {
    expect(app.getHttpServer()).not.toBe(peerApp.getHttpServer());
    expect(prisma).not.toBe(peerPrisma);
    const [[left], [right]] = await Promise.all([
      prisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
      peerPrisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
    ]);
    expect(left?.pid).toBeDefined();
    expect(right?.pid).toBeDefined();
    expect(left?.pid).not.toBe(right?.pid);
  });

  it('red-first: an App member can render only a protected short-lived credential SVG', async () => {
    const rendered = await request(httpServer(app))
      .post('/api/app/v1/my/attendance-member-credential/render')
      .set('Authorization', applicantAuth);

    expect(rendered.status).toBe(201);
    expect(rendered.headers['cache-control']).toBe('no-store');
    expect(rendered.headers['content-type']).toMatch(/^image\/svg\+xml/u);
    const svg = Buffer.isBuffer(rendered.body)
      ? rendered.body.toString('utf8')
      : (rendered.text ?? '');
    expect(svg).toContain('<svg');
    expect(svg).not.toContain('memberId');
    expect(svg).not.toContain('token');
  });

  it('red-first: staff scan manual confirmation writes the unified append-only punch chain', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);

    const scanned = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/staff-scan',
      )
      .set('Authorization', managerAuth)
      .send({
        actionCode: 'check_in',
        eventKey: `batch6-staff-scan-${++sequence}`,
        manualConfirmation: {
          participationIdentityId,
          reason: '可信成员码不可用时的现场人工确认',
        },
      });

    expect(scanned.status).toBe(201);
    expect(scanned.body.data).toMatchObject({
      eventTypeCode: 'check_in',
      segmentStatusCode: 'open',
    });
    await expect(
      prisma.attendancePunchEvent.findFirstOrThrow({
        where: { eventKey: `batch6-staff-scan-${sequence}` },
        select: {
          participationIdentityId: true,
          sourceCode: true,
          eventTypeCode: true,
          operatorUserId: true,
        },
      }),
    ).resolves.toEqual({
      participationIdentityId,
      sourceCode: 'staff_scan',
      eventTypeCode: 'check_in',
      operatorUserId: managerUserId,
    });
  });

  it('red-first: staff scan accepts only a signed short-lived member credential, never a raw member ID', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const jwt = app.get(ConfigService).get<JwtConfig>('jwt');
    if (!jwt) throw new Error('jwt config is required for the real scan credential');
    const now = new Date();
    const memberCredential = signAttendanceMemberCredential(
      {
        userId: applicantUserId,
        memberId: applicantMemberId,
        issuedAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
        nonce: 'batch6-staff-scan-credential-nonce',
      },
      jwt.secret,
    );

    const scanned = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/staff-scan',
      )
      .set('Authorization', managerAuth)
      .send({
        actionCode: 'check_in',
        eventKey: `batch6-staff-credential-${++sequence}`,
        memberCredential,
      });

    expect(scanned.status).toBe(201);
    await expect(
      prisma.attendancePunchEvent.findFirstOrThrow({
        where: { eventKey: `batch6-staff-credential-${sequence}` },
        select: { participationIdentityId: true, sourceCode: true },
      }),
    ).resolves.toEqual({ participationIdentityId, sourceCode: 'staff_scan' });
  });

  it('red-first: a responsibility holder can proxy-punch one selected identity with an explicit reason', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);

    const punched = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/proxy-punch',
      )
      .set('Authorization', managerAuth)
      .send({
        actionCode: 'check_in',
        eventKey: `batch6-proxy-punch-${++sequence}`,
        participationIdentityId,
        reason: '现场纸质名单与本人确认后由负责人代签',
      });

    expect(punched.status).toBe(201);
    await expect(
      prisma.attendancePunchEvent.findFirstOrThrow({
        where: { eventKey: `batch6-proxy-punch-${sequence}` },
        select: { participationIdentityId: true, sourceCode: true, reason: true },
      }),
    ).resolves.toEqual({
      participationIdentityId,
      sourceCode: 'proxy',
      reason: '现场纸质名单与本人确认后由负责人代签',
    });
  });

  it('accepts an unlocated single proxy with a reason but still checks staff scans and supplied coordinates', async () => {
    const scenario = await createScenario();
    await prisma.activitySession.update({
      where: { id: scenario.sessionId },
      data: { locationRequired: true, radiusMeters: 100, longitude: 114.1, latitude: 22.5 },
    });
    const participationIdentityId = await submitApplicant(scenario);
    const base = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}`;
    const eventKey = `indoor-proxy-${++sequence}`;
    const reason = '室内定位失败，已现场核实本人和名单';
    const proxy = (extra = {}, auth = managerAuth) =>
      request(httpServer(app))
        .post(`${base}/proxy-punch`)
        .set('Authorization', auth)
        .send({ actionCode: 'check_in', eventKey, participationIdentityId, reason, ...extra });

    expectBizError(await proxy({}, applicantAuth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await proxy({ reason: '  ' }), BizCode.BAD_REQUEST);
    expectBizError(
      await proxy({ location: { longitude: 114.1 } }),
      BizCode.ATTENDANCE_PUNCH_LOCATION_REQUIRED,
    );
    expectBizError(
      await proxy({ location: { longitude: 115, latitude: 22.5 } }),
      BizCode.ATTENDANCE_PUNCH_LOCATION_OUT_OF_RANGE,
    );
    const scan = await request(httpServer(app))
      .post(`${base}/staff-scan`)
      .set('Authorization', managerAuth)
      .send({
        actionCode: 'check_in',
        eventKey: `indoor-scan-${++sequence}`,
        manualConfirmation: { participationIdentityId, reason },
      });
    expectBizError(scan, BizCode.ATTENDANCE_PUNCH_LOCATION_REQUIRED);

    const receipt = (await proxy().expect(201)).body.data;
    expect(receipt).toMatchObject({ geoVerified: false, distanceMeters: null });
    expect((await proxy().expect(201)).body.data.eventId).toBe(receipt.eventId);
    const events = await prisma.attendancePunchEvent.findMany({
      where: { participationIdentityId },
      select: {
        sourceCode: true,
        operatorUserId: true,
        reason: true,
        geoVerified: true,
        longitude: true,
        latitude: true,
        distance: true,
      },
    });
    expect(events).toEqual([
      {
        sourceCode: 'proxy',
        operatorUserId: managerUserId,
        reason,
        geoVerified: false,
        longitude: null,
        latitude: null,
        distance: null,
      },
    ]);
  });

  it('limits onsite sessions to current attendance responsibility without granting draft access', async () => {
    const scenario = await createScenario();
    const { activityId, sessionId } = scenario;
    const base = '/api/app/v1/my/managed-activities/' + activityId;
    const current = (auth: string) =>
      request(httpServer(app))
        .get(base + '/onsite/sessions')
        .set('Authorization', auth);
    const registrationSessions = (auth: string) =>
      request(httpServer(app))
        .get(base + '/sessions')
        .set('Authorization', auth);
    await registrationSessions(managerAuth).expect(200);
    await submitMember(scenario, { auth: operatorAuth, memberId: operatorMemberId });
    await request(httpServer(app))
      .post(`/api/admin/v1/activities/${activityId}/responsibilities/collaborators`)
      .set('Authorization', adminAuth)
      .send({
        memberId: operatorMemberId,
        canManageRegistrations: false,
        canManageAttendance: true,
        reason: '仅协助考勤',
      })
      .expect(201);
    await registrationSessions(operatorAuth).expect(404);
    const result = await current(operatorAuth).expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body.data).toMatchObject({
      total: 1,
      items: [{ sessionId, activityStatusCode: 'published', terminationCheckOutDeadline: null }],
    });
    expect(Object.keys(result.body.data.items[0] as Record<string, unknown>).sort()).toEqual([
      'activityStatusCode',
      'checkInCloseAt',
      'checkInOpenAt',
      'checkOutCloseAt',
      'checkOutOpenAt',
      'code',
      'earlyLeaveThresholdMinutes',
      'endAt',
      'lateGraceMinutes',
      'locationRequired',
      'name',
      'radiusMeters',
      'sessionId',
      'startAt',
      'terminationCheckOutDeadline',
    ]);
    await request(httpServer(app))
      .get(base + '/onsite/sessions?page=2&pageSize=1')
      .set('Authorization', managerAuth)
      .expect(200)
      .expect((r) => expect(r.body.data.items).toEqual([]));
    await request(httpServer(app))
      .get(base + '/onsite/sessions')
      .expect(401);
    expectBizError(await current(applicantAuth), BizCode.RBAC_FORBIDDEN);
    await prisma.activityResponsibilityAssignment.updateMany({
      where: { activityId, memberId: managerMemberId },
      data: { status: 'ended', endedAt: new Date(), endedByUserId: managerUserId },
    });
    expectBizError(await current(managerAuth), BizCode.RBAC_FORBIDDEN);
  });

  it('only exposes the current operator’s committed early-departure receipt', async () => {
    const scenario = await createScenario({ capacity: 2 });
    const identity = await submitApplicant(scenario);
    const base = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}`;
    const eventKey = `lookup-early-${++sequence}`;
    const lookup = (key: string, auth = managerAuth) =>
      request(httpServer(app))
        .post(`${base}/early-departure-close-receipt`)
        .set('Authorization', auth)
        .send({ eventKey: key });
    expect((await lookup(eventKey).expect(200)).body.data).toEqual({ status: 'unknown' });
    const proxyKey = `lookup-early-proxy-${++sequence}`;
    await request(httpServer(app))
      .post(`${base}/proxy-punch`)
      .set('Authorization', managerAuth)
      .send({
        eventKey: proxyKey,
        participationIdentityId: identity,
        actionCode: 'check_in',
        reason: '本人现场确认',
      })
      .expect(201);
    expect((await lookup(proxyKey).expect(200)).body.data).toEqual({ status: 'unknown' });
    const oldRequest = (auth: string) =>
      request(httpServer(app))
        .post(`${base}/early-departure-close`)
        .set('Authorization', auth)
        .send({ eventKey, participationIdentityId: identity, reason: '本人提前离场' });
    expectBizError(await oldRequest(applicantAuth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await oldRequest(managerAuth), BizCode.BAD_REQUEST);
    expect((await lookup(eventKey).expect(200)).body.data).toEqual({ status: 'unknown' });
    await seedHistoricalEarlyClose(app, managerUserId, managerMemberId, {
      eventKey,
      participationIdentityId: identity,
      reason: '本人提前离场',
    });
    const created = await request(httpServer(app))
      .post(`${base}/early-departure-close`)
      .set('Authorization', managerAuth)
      .send({
        eventKey,
        participationIdentityId: identity,
        reason: '本人提前离场',
      })
      .expect(201);
    const result = (await lookup(eventKey).expect(200)).body.data as Record<string, unknown>;
    expect(result).toEqual({
      status: 'committed',
      eventId: created.body.data.eventId,
      occurredAt: created.body.data.occurredAt,
      participationIdentityId: identity,
      actionCode: 'early_departure_close',
    });
    expectBizError(await lookup(eventKey, applicantAuth), BizCode.RBAC_FORBIDDEN);

    await submitMember(scenario, { auth: operatorAuth, memberId: operatorMemberId });
    const collaborator = await request(httpServer(app))
      .post(`/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators`)
      .set('Authorization', adminAuth)
      .send({
        memberId: operatorMemberId,
        canManageRegistrations: false,
        canManageAttendance: true,
        reason: '回执隔离验证',
      })
      .expect(201);
    expect((await lookup(eventKey, operatorAuth).expect(200)).body.data).toEqual({
      status: 'unknown',
    });
    expectBizError(await oldRequest(operatorAuth), BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
    const proxyEventKey = `collaborator-own-${++sequence}`;
    const ownPunch = () =>
      request(httpServer(app)).post(`${base}/proxy-punch`).set('Authorization', operatorAuth).send({
        eventKey: proxyEventKey,
        participationIdentityId: identity,
        actionCode: 'check_in',
        reason: '现场再次到场核实',
      });
    const own = (await ownPunch().expect(201)).body.data;
    expect((await ownPunch().expect(201)).body.data.eventId).toBe(own.eventId);
    expect(
      (
        await request(httpServer(app))
          .post(`${base}/proxy-punch-receipt`)
          .set('Authorization', operatorAuth)
          .send({ eventKey: proxyEventKey })
          .expect(200)
      ).body.data,
    ).toMatchObject({ eventId: own.eventId, status: 'committed' });
    expect(
      await prisma.attendancePunchEvent.count({ where: { participationIdentityId: identity } }),
    ).toBe(3);
    await request(httpServer(app))
      .delete(
        `/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators/${collaborator.body.data.id as string}`,
      )
      .set('Authorization', adminAuth)
      .expect(200);
    expectBizError(await lookup(eventKey, operatorAuth), BizCode.RBAC_FORBIDDEN);

    expectBizError(await oldRequest(operatorAuth), BizCode.RBAC_FORBIDDEN);
    const other = await createScenario();
    const otherBase = `/api/app/v1/my/managed-activities/${other.activityId}/onsite/sessions/${other.sessionId}`;
    expect(
      (
        await request(httpServer(app))
          .post(`${otherBase}/early-departure-close-receipt`)
          .set('Authorization', managerAuth)
          .send({ eventKey })
          .expect(200)
      ).body.data,
    ).toEqual({ status: 'unknown' });
    expectBizError(
      await request(httpServer(app))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${other.sessionId}/early-departure-close-receipt`,
        )
        .set('Authorization', managerAuth)
        .send({ eventKey }),
      BizCode.BAD_REQUEST,
    );

    const pendingKey = `lookup-early-inflight-${++sequence}`;
    let inserted!: () => void;
    let release!: () => void;
    const insertedSignal = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    const releaseSignal = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transaction = prisma
      .$transaction(
        async (tx) => {
          const original = await tx.attendancePunchEvent.findUniqueOrThrow({ where: { eventKey } });
          await tx.attendancePunchEvent.create({
            data: { ...original, id: `early-receipt-inflight-${sequence}`, eventKey: pendingKey },
          });
          inserted();
          await releaseSignal;
          throw new Error('rollback fixture');
        },
        { timeout: 15_000 },
      )
      .catch((error: unknown) => error);
    try {
      await Promise.race([
        insertedSignal,
        transaction.then(() => {
          throw new Error('fixture insertion failed');
        }),
      ]);
      expect((await lookup(pendingKey).expect(200)).body.data).toEqual({ status: 'unknown' });
    } finally {
      release();
    }
    expect(await transaction).toBeInstanceOf(Error);
    expect((await lookup(pendingKey).expect(200)).body.data).toEqual({ status: 'unknown' });
    expect(await prisma.attendancePunchEvent.count({ where: { eventKey } })).toBe(1);
  });

  it('lists scoped original events and resolves only the operator’s committed correction receipt', async () => {
    const scenario = await createScenario({ capacity: 3 });
    const identity = await submitApplicant(scenario);
    const otherIdentity = await submitMember(scenario, {
      auth: otherApplicantAuth,
      memberId: otherApplicantMemberId,
    });
    const base = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite`;
    const session = `${base}/sessions/${scenario.sessionId}`;
    const punch = async (participationIdentityId: string) =>
      request(httpServer(app))
        .post(`${session}/proxy-punch`)
        .set('Authorization', managerAuth)
        .send({
          actionCode: 'check_in',
          eventKey: `review-punch-${++sequence}`,
          participationIdentityId,
          reason: '现场核对',
        })
        .expect(201);
    const first = await punch(identity);
    const second = await punch(otherIdentity);
    const list = (auth = managerAuth, suffix = '') =>
      request(httpServer(app)).get(`${session}/punch-events${suffix}`).set('Authorization', auth);
    const listed = await list(managerAuth, '?page=1&pageSize=1').expect(200);
    expect(listed.headers['cache-control']).toBe('no-store');
    expect(listed.body.data).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(listed.body.data.items).toHaveLength(1);
    expect(Object.keys(listed.body.data.items[0] as Record<string, unknown>).sort()).toEqual(
      [
        'canCorrect',
        'eventId',
        'eventType',
        'memberLabel',
        'occurredAt',
        'participationIdentityId',
        'state',
      ].sort(),
    );
    const next = await list(managerAuth, '?page=2&pageSize=1').expect(200);
    expect(new Set([listed.body.data.items[0].eventId, next.body.data.items[0].eventId])).toEqual(
      new Set([first.body.data.eventId, second.body.data.eventId]),
    );
    expectBizError(await list(applicantAuth), BizCode.RBAC_FORBIDDEN);
    const operationKey = `review-void-${++sequence}`;
    const query = { operationKey, targetEventId: first.body.data.eventId, actionCode: 'void' };
    const lookup = (body: object, auth = managerAuth) =>
      request(httpServer(app))
        .post(`${session}/correction-receipt`)
        .set('Authorization', auth)
        .send(body);
    expect((await lookup(query).expect(200)).body.data).toEqual({ status: 'unknown' });
    const correction = await request(httpServer(app))
      .post(`${base}/punch-events/${first.body.data.eventId}/void`)
      .set('Authorization', managerAuth)
      .send({ operationKey, reason: '更正现场记录' })
      .expect(201);
    expect((await lookup(query).expect(200)).body.data).toMatchObject({
      status: 'committed',
      eventId: correction.body.data.eventId,
      targetEventId: first.body.data.eventId,
      participationIdentityId: identity,
      actionCode: 'void',
    });
    expect((await lookup({ ...query, actionCode: 'replace' }).expect(200)).body.data).toEqual({
      status: 'unknown',
    });
    expect(
      (await lookup({ ...query, targetEventId: second.body.data.eventId }).expect(200)).body.data,
    ).toEqual({ status: 'unknown' });
    expectBizError(await lookup(query, applicantAuth), BizCode.RBAC_FORBIDDEN);
    const pendingKey = `review-inflight-${++sequence}`;
    let inserted!: () => void;
    let release!: () => void;
    const insertedSignal = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    const releaseSignal = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transaction = prisma
      .$transaction(
        async (tx) => {
          const original = await tx.attendancePunchEvent.findUniqueOrThrow({
            where: { eventKey: operationKey },
          });
          await tx.attendancePunchEvent.create({
            data: {
              ...original,
              id: `review-inflight-${sequence}`,
              eventKey: pendingKey,
              supersedesEventId: second.body.data.eventId,
              participationIdentityId: otherIdentity,
              memberId: otherApplicantMemberId,
            },
          });
          inserted();
          await releaseSignal;
          throw new Error('rollback isolated fixture');
        },
        { timeout: 15_000 },
      )
      .catch((error: unknown) => error);
    try {
      await Promise.race([
        insertedSignal,
        transaction.then((error) => {
          throw error;
        }),
      ]);
      expect(
        (
          await lookup({
            ...query,
            targetEventId: second.body.data.eventId,
            operationKey: pendingKey,
          }).expect(200)
        ).body.data,
      ).toEqual({
        status: 'unknown',
      });
    } finally {
      release();
    }
    expect(await transaction).toBeInstanceOf(Error);
    expect(
      (
        await lookup({
          ...query,
          targetEventId: second.body.data.eventId,
          operationKey: pendingKey,
        }).expect(200)
      ).body.data,
    ).toEqual({
      status: 'unknown',
    });
    const after = await list().expect(200);
    expect(after.body.data.items).toContainEqual(
      expect.objectContaining({
        eventId: first.body.data.eventId,
        state: 'voided',
        canCorrect: false,
      }),
    );
    expect(after.body.data.items).toContainEqual(
      expect.objectContaining({
        eventId: second.body.data.eventId,
        state: 'active',
        canCorrect: true,
      }),
    );
    expect(after.body.data.total).toBe(2);
    const replaceKey = `review-replace-${++sequence}`;
    const replacement = await request(httpServer(app))
      .post(`${base}/punch-events/${second.body.data.eventId}/replace`)
      .set('Authorization', managerAuth)
      .send({ operationKey: replaceKey, reason: '更正签到时间' })
      .expect(201);
    expect(
      (
        await lookup({
          operationKey: replaceKey,
          targetEventId: second.body.data.eventId,
          actionCode: 'replace',
        }).expect(200)
      ).body.data,
    ).toMatchObject({
      status: 'committed',
      eventId: replacement.body.data.eventId,
      actionCode: 'replace',
    });
    expect((await list().expect(200)).body.data.items).toContainEqual(
      expect.objectContaining({
        eventId: second.body.data.eventId,
        state: 'replaced',
        canCorrect: false,
      }),
    );
    await submitMember(scenario, { auth: operatorAuth, memberId: operatorMemberId });
    const collaborator = await request(httpServer(app))
      .post(`/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators`)
      .set('Authorization', adminAuth)
      .send({
        memberId: operatorMemberId,
        canManageRegistrations: false,
        canManageAttendance: true,
        reason: '回执范围验证',
      })
      .expect(201);
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: operatorMemberId,
        roleId: activityOwnerRoleId,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: scenario.activityId,
        status: BindingStatus.ACTIVE,
      },
    });
    expect((await lookup(query, operatorAuth).expect(200)).body.data).toEqual({
      status: 'unknown',
    });
    await request(httpServer(app))
      .delete(
        `/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators/${collaborator.body.data.id as string}`,
      )
      .set('Authorization', adminAuth)
      .expect(200);
    expectBizError(await lookup(query, operatorAuth), BizCode.RBAC_FORBIDDEN);
    const other = await createScenario();
    const wrong = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${other.sessionId}/punch-events`;
    expectBizError(
      await request(httpServer(app)).get(wrong).set('Authorization', managerAuth),
      BizCode.BAD_REQUEST,
    );
  });

  it('only returns committed scoped proxy and bulk receipts to their still-authorized operator', async () => {
    const scenario = await createScenario({ capacity: 2 });
    const identity = await submitApplicant(scenario);
    const base = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}`;
    const eventKey = `lookup-proxy-${++sequence}`;
    const operationKey = `lookup-bulk-${++sequence}`;
    const query = { eventKey };
    const bulkQuery = { operationKey };
    const lookup = (body: object, auth = managerAuth) =>
      request(httpServer(app))
        .post(`${base}/proxy-punch-receipt`)
        .set('Authorization', auth)
        .send(body);
    const bulkLookup = (body: object, auth = managerAuth) =>
      request(httpServer(app))
        .post(`${base}/bulk-punch-receipt`)
        .set('Authorization', auth)
        .send(body);
    expect((await lookup(query).expect(200)).body.data).toEqual({ status: 'unknown' });
    expect((await bulkLookup(bulkQuery).expect(200)).body.data).toEqual({ status: 'unknown' });

    const punch = await request(httpServer(app))
      .post(`${base}/proxy-punch`)
      .set('Authorization', managerAuth)
      .send({
        ...query,
        participationIdentityId: identity,
        actionCode: 'check_in',
        reason: '现场本人确认',
      })
      .expect(201);
    const committed = (await lookup(query).expect(200)).body.data as Record<string, unknown>;
    expect(committed).toMatchObject({
      status: 'committed',
      eventId: punch.body.data.eventId,
      participationIdentityId: identity,
      actionCode: 'check_in',
    });
    expect(Object.keys(committed).sort()).toEqual([
      'actionCode',
      'eventId',
      'occurredAt',
      'participationIdentityId',
      'status',
    ]);
    const pendingKey = `lookup-in-flight-${++sequence}`;
    let inserted!: () => void;
    let release!: () => void;
    const insertedSignal = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    const releaseSignal = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transaction = prisma
      .$transaction(
        async (tx) => {
          const original = await tx.attendancePunchEvent.findUniqueOrThrow({ where: { eventKey } });
          await tx.attendancePunchEvent.create({
            data: { ...original, id: `receipt-uncommitted-${sequence}`, eventKey: pendingKey },
          });
          inserted();
          await releaseSignal;
          throw new Error('rollback uncommitted receipt fixture');
        },
        { timeout: 15_000 },
      )
      .catch((error: unknown) => error);
    try {
      await Promise.race([
        insertedSignal,
        transaction.then(() => {
          throw new Error('in-flight fixture failed before insertion');
        }),
      ]);
      expect((await lookup({ ...query, eventKey: pendingKey }).expect(200)).body.data).toEqual({
        status: 'unknown',
      });
    } finally {
      release();
    }
    expect(await transaction).toBeInstanceOf(Error);
    expect((await lookup({ ...query, eventKey: pendingKey }).expect(200)).body.data).toEqual({
      status: 'unknown',
    });
    expect((await lookup({ eventKey: 'unknown-key' }).expect(200)).body.data).toEqual({
      status: 'unknown',
    });

    const created = await request(httpServer(app))
      .post(`${base}/bulk-punch-jobs`)
      .set('Authorization', managerAuth)
      .send({
        ...bulkQuery,
        actionCode: 'check_in',
        reason: '现场本人确认',
        participationIdentityIds: [identity],
      })
      .expect(201);
    expect((await bulkLookup(bulkQuery).expect(200)).body.data).toEqual({
      status: 'committed',
      jobId: created.body.data.jobId,
      jobStatus: 'pending',
      actionCode: 'check_in',
    });
    expect((await bulkLookup({ operationKey: 'unknown-key' }).expect(200)).body.data).toEqual({
      status: 'unknown',
    });
    const other = await createScenario();
    const otherBase = `/api/app/v1/my/managed-activities/${other.activityId}/onsite/sessions/${other.sessionId}`;
    expect(
      (
        await request(httpServer(app))
          .post(`${otherBase}/proxy-punch-receipt`)
          .set('Authorization', managerAuth)
          .send(query)
          .expect(200)
      ).body.data,
    ).toEqual({ status: 'unknown' });
    expect(
      (
        await request(httpServer(app))
          .post(`${otherBase}/bulk-punch-receipt`)
          .set('Authorization', managerAuth)
          .send(bulkQuery)
          .expect(200)
      ).body.data,
    ).toEqual({ status: 'unknown' });
    const wrongSession = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${other.sessionId}`;
    expectBizError(
      await request(httpServer(app))
        .post(`${wrongSession}/proxy-punch-receipt`)
        .set('Authorization', managerAuth)
        .send(query),
      BizCode.BAD_REQUEST,
    );
    expectBizError(await lookup(query, applicantAuth), BizCode.RBAC_FORBIDDEN);
    const missingBase = `/api/app/v1/my/managed-activities/nonexistent-activity-123456/onsite/sessions/${scenario.sessionId}`;
    for (const [suffix, body] of [
      ['proxy-punch-receipt', query],
      ['bulk-punch-receipt', bulkQuery],
    ] as const) {
      const existingUnauthorized = await request(httpServer(app))
        .post(`${base}/${suffix}`)
        .set('Authorization', applicantAuth)
        .send(body);
      const missingUnauthorized = await request(httpServer(app))
        .post(`${missingBase}/${suffix}`)
        .set('Authorization', applicantAuth)
        .send(body);
      expect(existingUnauthorized.status).toBe(missingUnauthorized.status);
      expect(existingUnauthorized.body.code).toBe(missingUnauthorized.body.code);
      expectBizError(missingUnauthorized, BizCode.RBAC_FORBIDDEN);
    }

    const operatorIdentity = await submitMember(scenario, {
      auth: operatorAuth,
      memberId: operatorMemberId,
    });
    const collaborator = await request(httpServer(app))
      .post(`/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators`)
      .set('Authorization', adminAuth)
      .send({
        memberId: operatorMemberId,
        canManageRegistrations: false,
        canManageAttendance: true,
        reason: '验证回执权限',
      });
    expect(collaborator.status).toBe(201);
    expect((await lookup(query, operatorAuth).expect(200)).body.data).toEqual({
      status: 'unknown',
    });
    expect((await bulkLookup(bulkQuery, operatorAuth).expect(200)).body.data).toEqual({
      status: 'unknown',
    });
    const operatorQuery = { eventKey: `lookup-operator-${++sequence}` };
    await request(httpServer(app))
      .post(`${base}/proxy-punch`)
      .set('Authorization', operatorAuth)
      .send({
        ...operatorQuery,
        participationIdentityId: operatorIdentity,
        actionCode: 'check_in',
        reason: '现场本人确认',
      })
      .expect(201);
    expect((await lookup(operatorQuery, operatorAuth).expect(200)).body.data.status).toBe(
      'committed',
    );
    const operatorBulk = { operationKey: `lookup-operator-bulk-${++sequence}` };
    const operatorCreated = await request(httpServer(app))
      .post(`${base}/bulk-punch-jobs`)
      .set('Authorization', operatorAuth)
      .send({
        ...operatorBulk,
        actionCode: 'check_in',
        reason: '现场本人确认',
        participationIdentityIds: [operatorIdentity],
      })
      .expect(201);
    expect((await bulkLookup(operatorBulk, operatorAuth).expect(200)).body.data.status).toBe(
      'committed',
    );
    await request(httpServer(app))
      .delete(
        `/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators/${collaborator.body.data.id as string}`,
      )
      .set('Authorization', adminAuth)
      .expect(200);
    expectBizError(await lookup(operatorQuery, operatorAuth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await bulkLookup(operatorBulk, operatorAuth), BizCode.RBAC_FORBIDDEN);
    // Finish exactly the jobs created by this scenario so later worker tests do not claim them.
    const worker = app.get(ActivityBatchWorker);
    await expect(worker.drainOnce()).resolves.toMatchObject({
      jobClaimed: true,
      jobId: created.body.data.jobId,
      itemsFailed: 1,
    });
    await expect(worker.drainOnce()).resolves.toMatchObject({
      jobClaimed: true,
      jobId: operatorCreated.body.data.jobId,
      itemsSkipped: 1,
    });
  });

  it('lists only the requested session roster and agrees with official punch evidence', async () => {
    const scenario = await createScenario({ capacity: 3 });
    const other = await createScenario();
    const identity = await submitApplicant(scenario);
    const second = await submitMember(scenario, {
      memberId: otherApplicantMemberId,
      auth: otherApplicantAuth,
    });
    const foreign = await submitApplicant(other);
    const activityUrl = `/api/app/v1/my/managed-activities/${scenario.activityId}`;
    const roster = (sessionId = scenario.sessionId, auth = managerAuth) =>
      request(httpServer(app))
        .get(`${activityUrl}/sessions/${sessionId}/attendance-roster`)
        .set('Authorization', auth);

    expectBizError(await roster(scenario.sessionId, applicantAuth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await roster(scenario.sessionId, adminAuth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await roster(other.sessionId), BizCode.BAD_REQUEST);
    const binding = { principalId: managerMemberId, scopeActivityId: scenario.activityId };
    await prisma.roleBinding.updateMany({
      where: binding,
      data: { status: BindingStatus.SUSPENDED },
    });
    try {
      expectBizError(await roster(), BizCode.RBAC_FORBIDDEN);
    } finally {
      await prisma.roleBinding.updateMany({
        where: binding,
        data: { status: BindingStatus.ACTIVE },
      });
    }
    const [firstPage, secondPage, emptyPage] = await Promise.all(
      [1, 2, 3].map((page) => roster().query({ page, pageSize: 1 }).expect(200)),
    );
    expect(firstPage.body.data).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(secondPage.body.data).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(emptyPage.body.data.items).toEqual([]);
    const rows = [firstPage.body.data.items[0], secondPage.body.data.items[0]] as Array<{
      participationIdentityId: string;
    }>;
    expect(rows.map((row) => row.participationIdentityId).sort()).toEqual(
      [identity, second].sort(),
    );
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([
        'allowedAction',
        'locationRequired',
        'manualAttendance',
        'memberLabel',
        'openCheckInAt',
        'openCheckInEventId',
        'participationIdentityId',
        'positionName',
        'state',
      ]);
      expect(row).toMatchObject({
        allowedAction: 'check_in',
        state: 'not_checked_in',
        openCheckInAt: null,
        manualAttendance: null,
        openCheckInEventId: null,
      });
    }

    const punch = (participationIdentityId: string, auth = managerAuth) =>
      request(httpServer(app))
        .post(`${activityUrl}/onsite/sessions/${scenario.sessionId}/proxy-punch`)
        .set('Authorization', auth)
        .send({
          actionCode: 'check_in',
          participationIdentityId,
          eventKey: `roster-check-in-${participationIdentityId}`,
          reason: '合成验收：现场身份已核实',
        });
    expectBizError(await punch(identity, applicantAuth), BizCode.RBAC_FORBIDDEN);
    expect(
      await prisma.attendancePunchEvent.count({
        where: { eventKey: `roster-check-in-${identity}` },
      }),
    ).toBe(0);
    // The managed command deliberately returns BAD_REQUEST when an identity
    // does not belong to the requested activity and session (anti-enumeration).
    expectBizError(await punch(foreign), BizCode.BAD_REQUEST);
    expect(
      await prisma.attendancePunchEvent.count({
        where: { eventKey: `roster-check-in-${foreign}` },
      }),
    ).toBe(0);
    await punch(identity).expect(201);
    await punch(identity).expect(201);

    // A later assignment change must not relabel an already-open service
    // segment: sign-out still uses the position captured at check-in.
    const originalPosition = await prisma.activitySessionPosition.findUniqueOrThrow({
      where: { id: scenario.positionId },
      select: { name: true },
    });
    const changedPosition = await prisma.activitySessionPosition.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        code: `roster-changed-position-${++sequence}`,
        name: '现场更换的岗位',
        attendanceRoleCode: 'volunteer',
        locationRequired: true,
      },
      select: { id: true },
    });
    await prisma.activityParticipationIdentity.update({
      where: { id: identity },
      data: { currentPositionId: changedPosition.id },
    });

    const readRoster = async () => (await roster().expect(200)).body.data.items;
    expect(await readRoster()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          participationIdentityId: identity,
          state: 'present',
          allowedAction: null,
          openCheckInAt: expect.any(String),
          positionName: originalPosition.name,
          locationRequired: false,
        }),
      ]),
    );
    const evidence = () =>
      request(httpServer(app))
        .get(`${activityUrl}/check-ins`)
        .set('Authorization', managerAuth)
        .expect(200);
    expect((await evidence()).body.data.items).toMatchObject([{ checkOutAt: null }]);

    await seedHistoricalEarlyClose(app, managerUserId, managerMemberId, {
      eventKey: `roster-close-${identity}`,
      participationIdentityId: identity,
      reason: '合成验收提前离场',
    });
    await request(httpServer(app))
      .post(`${activityUrl}/onsite/sessions/${scenario.sessionId}/early-departure-close`)
      .set('Authorization', managerAuth)
      .send({
        participationIdentityId: identity,
        eventKey: `roster-close-${identity}`,
        reason: '合成验收提前离场',
      })
      .expect(201);
    expect(await readRoster()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          participationIdentityId: identity,
          state: 'checked_out',
          openCheckInAt: null,
        }),
      ]),
    );
    expect((await evidence()).body.data.items).toMatchObject([{ checkOutAt: expect.any(String) }]);
  });

  it('red-first: bulk punch freezes a canonical selected-identity set into a replayable worker job', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const operationKey = `batch6-bulk-${++sequence}`;
    const body = {
      operationKey,
      actionCode: 'check_in',
      reason: '集中现场签到',
      participationIdentityIds: [participationIdentityId, participationIdentityId],
    };

    const url = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}`;
    for (const [route, payload] of [
      ['bulk-punch-jobs', body],
      ['proxy-punch', { participationIdentityId, eventKey: operationKey, reason: body.reason }],
    ] as const) {
      const rejected = await request(httpServer(app))
        .post(`${url}/${route}`)
        .set('Authorization', managerAuth)
        .send({ ...payload, actionCode: 'early_departure_close' });
      expectBizError(rejected, BizCode.BAD_REQUEST, { strictMessage: false });
      expect(rejected.body.message).toBe('填写的内容选项无效，请重新选择');
    }
    expect(await prisma.attendancePunchEvent.count({ where: { participationIdentityId } })).toBe(0);
    const created = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/bulk-punch-jobs',
      )
      .set('Authorization', managerAuth)
      .send(body);

    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      statusCode: 'pending',
      total: 1,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      replayed: false,
    });
    const jobId = created.body.data.jobId as string;
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: jobId },
        select: {
          jobTypeCode: true,
          activityId: true,
          sessionId: true,
          total: true,
          payload: true,
          items: { select: { itemKey: true, resourceId: true, statusCode: true } },
        },
      }),
    ).resolves.toMatchObject({
      jobTypeCode: 'bulk_proxy',
      activityId: scenario.activityId,
      sessionId: scenario.sessionId,
      total: 1,
      payload: { action: 'onsite_bulk_punch', actionCode: 'check_in' },
      items: [
        {
          itemKey: `identity:${participationIdentityId}`,
          resourceId: participationIdentityId,
          statusCode: 'pending',
        },
      ],
    });

    const replayed = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/bulk-punch-jobs',
      )
      .set('Authorization', managerAuth)
      .send(body);
    expect(replayed.status).toBe(201);
    expect(replayed.body.data).toMatchObject({ jobId, replayed: true });

    const changed = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/bulk-punch-jobs',
      )
      .set('Authorization', managerAuth)
      .send({ ...body, actionCode: 'check_out' });
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe(22088);

    const worker = app.get(ActivityBatchWorker);
    await expect(worker.drainOnce()).resolves.toMatchObject({
      jobClaimed: true,
      jobId,
      itemsProcessed: 1,
      itemsSkipped: 0,
      itemsFailed: 0,
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: jobId },
        select: {
          statusCode: true,
          succeeded: true,
          failed: true,
          skipped: true,
          items: {
            select: {
              id: true,
              statusCode: true,
              resultReference: true,
              punchEvents: { select: { sourceCode: true, eventKey: true } },
            },
          },
        },
      }),
    ).resolves.toMatchObject({
      statusCode: 'succeeded',
      succeeded: 1,
      failed: 0,
      skipped: 0,
      items: [
        {
          statusCode: 'succeeded',
          resultReference: expect.any(String),
          punchEvents: [
            {
              sourceCode: 'bulk',
              eventKey: expect.stringMatching(/^attendance-bulk:/u),
            },
          ],
        },
      ],
    });
  });

  it('serializes one bulk worker lease across two PostgreSQL pools and appends exactly one event', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const created = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/bulk-punch-jobs',
      )
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch6-bulk-dual-worker-${++sequence}`,
        actionCode: 'check_in',
        reason: '双进程租约竞争',
        participationIdentityIds: [participationIdentityId],
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.jobId as string;

    const [left, right] = await Promise.all([
      app.get(ActivityBatchWorker).drainOnce(),
      peerApp.get(ActivityBatchWorker).drainOnce(),
    ]);
    expect([left, right].filter((result) => result.jobId === jobId)).toHaveLength(1);
    await expect(
      peerPrisma.attendancePunchEvent.count({
        where: { activityId: scenario.activityId, sourceCode: 'bulk' },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: jobId },
        select: { statusCode: true, succeeded: true, failed: true, skipped: true },
      }),
    ).resolves.toEqual({ statusCode: 'succeeded', succeeded: 1, failed: 0, skipped: 0 });
  });

  it('keeps a bulk job partial when one item hits an existing open segment and commits the other item', async () => {
    const scenario = await createScenario({ capacity: 2 });
    const participationIdentityId = await submitApplicant(scenario);
    const otherParticipationIdentityId = await submitMember(scenario, {
      auth: otherApplicantAuth,
      memberId: otherApplicantMemberId,
    });
    const alreadyOpen = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/proxy-punch',
      )
      .set('Authorization', managerAuth)
      .send({
        actionCode: 'check_in',
        eventKey: `batch6-partial-preopened-${++sequence}`,
        participationIdentityId,
        reason: '构造已开放服务段的真实现场代签',
      });
    expect(alreadyOpen.status).toBe(201);

    const created = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/bulk-punch-jobs',
      )
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch6-bulk-partial-${++sequence}`,
        actionCode: 'check_in',
        reason: '同一现场批次允许逐项部分成功',
        participationIdentityIds: [participationIdentityId, otherParticipationIdentityId],
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.jobId as string;

    await expect(peerApp.get(ActivityBatchWorker).drainOnce()).resolves.toMatchObject({
      jobClaimed: true,
      jobId,
      itemsProcessed: 1,
      itemsSkipped: 0,
      itemsFailed: 1,
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: jobId },
        select: {
          statusCode: true,
          succeeded: true,
          failed: true,
          skipped: true,
          items: { select: { statusCode: true, punchEvents: { select: { sourceCode: true } } } },
        },
      }),
    ).resolves.toMatchObject({
      statusCode: 'partial_failed',
      succeeded: 1,
      failed: 1,
      skipped: 0,
      items: expect.arrayContaining([
        { statusCode: 'succeeded', punchEvents: [{ sourceCode: 'bulk' }] },
        { statusCode: 'failed', punchEvents: [] },
      ]),
    });
  });

  it('rechecks a revoked collaborator through the worker and skips every pending bulk item without PunchEvent', async () => {
    const scenario = await createScenario({ capacity: 3 });
    const participationIdentityId = await submitApplicant(scenario);
    const otherParticipationIdentityId = await submitMember(scenario, {
      auth: otherApplicantAuth,
      memberId: otherApplicantMemberId,
    });
    await submitMember(scenario, { auth: operatorAuth, memberId: operatorMemberId });
    const collaborator = await request(httpServer(app))
      .post(`/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators`)
      .set('Authorization', adminAuth)
      .send({
        memberId: operatorMemberId,
        canManageRegistrations: false,
        canManageAttendance: true,
        reason: '验证批任务运行前撤销现场职责',
      });
    expect(collaborator.body.code).toBe(0);
    expect(collaborator.status).toBe(201);

    const created = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/bulk-punch-jobs',
      )
      .set('Authorization', operatorAuth)
      .send({
        operationKey: `batch6-bulk-revoked-${++sequence}`,
        actionCode: 'check_in',
        reason: '应在 worker 中重新确认当前职责',
        participationIdentityIds: [participationIdentityId, otherParticipationIdentityId],
      });
    expect(created.status).toBe(201);
    const jobId = created.body.data.jobId as string;

    const revoked = await request(httpServer(peerApp))
      .delete(
        `/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators/` +
          `${collaborator.body.data.id as string}`,
      )
      .set('Authorization', adminAuth);
    expect(revoked.status).toBe(200);

    await expect(peerApp.get(ActivityBatchWorker).drainOnce()).resolves.toMatchObject({
      jobClaimed: true,
      jobId,
      itemsProcessed: 0,
      itemsSkipped: 2,
      itemsFailed: 0,
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: jobId },
        select: {
          statusCode: true,
          succeeded: true,
          failed: true,
          skipped: true,
          items: {
            select: {
              statusCode: true,
              lastErrorCode: true,
              punchEvents: { select: { id: true } },
            },
          },
        },
      }),
    ).resolves.toMatchObject({
      statusCode: 'failed',
      succeeded: 0,
      failed: 0,
      skipped: 2,
      items: [
        { statusCode: 'skipped', lastErrorCode: 'BizException:30100', punchEvents: [] },
        { statusCode: 'skipped', lastErrorCode: 'BizException:30100', punchEvents: [] },
      ],
    });
    await expect(
      peerPrisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(0);
  });

  it('red-first: bulk operationKey accepts only the approved 1-96 stable-key alphabet', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const base = {
      actionCode: 'check_in',
      reason: '集中现场签到',
      participationIdentityIds: [participationIdentityId],
    };

    for (const operationKey of [`batch6.invalid.${++sequence}`, 'x'.repeat(97)]) {
      const response = await request(httpServer(app))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
            '/bulk-punch-jobs',
        )
        .set('Authorization', managerAuth)
        .send({ ...base, operationKey });

      expect(response.status).toBe(400);
    }
  });

  it('multipart accepts exactly 10 MiB before normal CSV import validation', async () => {
    const scenario = await createScenario();
    const identity = await submitApplicant(scenario);
    const csv = Buffer.from(
      [
        'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
        `${identity},check_in,${new Date().toISOString()},,,`,
      ].join('\n'),
    );
    const body = Buffer.concat([csv, Buffer.alloc(10 * 1024 * 1024 - csv.length, 0x20)]);
    const service = jest.spyOn(app.get(AttendanceImportPreviewService), 'createPreview');
    try {
      const response = await request(httpServer(app))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}/import-previews`,
        )
        .set('Authorization', managerAuth)
        .field('operationKey', `batch6-size-exact-${++sequence}`)
        .field('reason', 'CSV exact byte boundary')
        .attach('file', body, { filename: 'exact.csv', contentType: 'text/csv' });
      expect(response.status).toBe(201);
      expect(service).toHaveBeenCalledTimes(1);
      expect(service.mock.calls[0][0].file.size).toBe(body.length);
      expect(response.body.data).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    } finally {
      service.mockRestore();
    }
  });

  it('multipart rejects the first excess byte before the CSV import service', async () => {
    const scenario = await createScenario();
    const service = jest.spyOn(app.get(AttendanceImportPreviewService), 'createPreview');
    try {
      const response = await request(httpServer(app))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}/import-previews`,
        )
        .set('Authorization', managerAuth)
        .field('operationKey', `batch6-size-excess-${++sequence}`)
        .field('reason', 'CSV first excess byte')
        .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1), {
          filename: 'excess.csv',
          contentType: 'text/csv',
        });
      expectBizError(response, BizCode.ATTACHMENT_SIZE_EXCEEDED);
      expect(service).not.toHaveBeenCalled();
      expect(
        await prisma.activityBatchJob.count({ where: { activityId: scenario.activityId } }),
      ).toBe(0);
    } finally {
      service.mockRestore();
    }
  });

  it('red-first: a responsibility holder can create a pinned CSV import preview', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const operationKey = `batch6-import-preview-${++sequence}`;
    const csv = [
      'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
      `${participationIdentityId},check_in,${new Date().toISOString()},,,`,
    ].join('\n');

    const response = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/import-previews',
      )
      .set('Authorization', managerAuth)
      .field('operationKey', operationKey)
      .field('reason', '现场纸质签到表导入预览')
      .attach('file', Buffer.from(csv, 'utf8'), {
        filename: 'batch6-onsite.csv',
        contentType: 'text/csv',
      });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      statusCode: 'succeeded',
      total: 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
      replayed: false,
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: response.body.data.jobId as string },
        select: {
          jobTypeCode: true,
          activityId: true,
          sessionId: true,
          statusCode: true,
          total: true,
          payload: true,
          items: { select: { itemKey: true, statusCode: true } },
        },
      }),
    ).resolves.toMatchObject({
      jobTypeCode: 'import_preview',
      activityId: scenario.activityId,
      sessionId: scenario.sessionId,
      statusCode: 'succeeded',
      total: 1,
      payload: { action: 'onsite_import_preview', parserVersion: 'attendance-import-csv/v1' },
      items: [{ itemKey: 'line:2', statusCode: 'succeeded' }],
    });

    const replayed = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/import-previews',
      )
      .set('Authorization', managerAuth)
      .field('operationKey', operationKey)
      .field('reason', '现场纸质签到表导入预览')
      .attach('file', Buffer.from(csv, 'utf8'), {
        filename: 'batch6-onsite.csv',
        contentType: 'text/csv',
      });
    expect(replayed.status).toBe(201);
    expect(replayed.body.data).toMatchObject({
      jobId: response.body.data.jobId,
      replayed: true,
    });

    const read = await request(httpServer(app))
      .get(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/` +
          `${response.body.data.jobId}?page=1&pageSize=20`,
      )
      .set('Authorization', managerAuth);
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({
      jobId: response.body.data.jobId,
      fileDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
      parserVersion: 'attendance-import-csv/v1',
      previewHash: expect.stringMatching(/^[0-9a-f]{64}$/u),
      items: {
        total: 1,
        page: 1,
        pageSize: 20,
        items: [{ line: 2, statusCode: 'succeeded' }],
      },
    });
    expect(JSON.stringify(read.body.data)).not.toContain('batch6-onsite.csv');

    const changed = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/import-previews',
      )
      .set('Authorization', managerAuth)
      .field('operationKey', operationKey)
      .field('reason', '现场纸质签到表导入预览')
      .attach('file', Buffer.from(`${csv}\n`, 'utf8'), {
        filename: 'batch6-onsite.csv',
        contentType: 'text/csv',
      });
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe(22088);
  });

  it('finds only the caller’s exact recorded import preview and leaves pending tasks untouched', async () => {
    const scenario = await createScenario({ capacity: 2 });
    const identity = await submitApplicant(scenario);
    await submitMember(scenario, { auth: operatorAuth, memberId: operatorMemberId });
    const root = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions`;
    const operationKey = `preview-lookup-${++sequence}`;
    const pendingKey = `preview-lookup-pending-${sequence}`;
    const lookup = (key = operationKey, auth = managerAuth, sessionId = scenario.sessionId) =>
      request(httpServer(app))
        .post(`${root}/${sessionId}/import-preview-receipt`)
        .set('Authorization', auth)
        .send({ operationKey: key });
    expect((await lookup().expect(200)).body.data).toEqual({ status: 'unknown' });
    expectBizError(await lookup(operationKey, applicantAuth), BizCode.RBAC_FORBIDDEN);
    const invalidKey = await lookup('invalid key');
    expectBizError(invalidKey, BizCode.BAD_REQUEST, { strictMessage: false });
    expect(invalidKey.body.message).toBe('本次操作信息有误，请刷新页面后重试');

    const csv = [
      'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
      `${identity},check_in,${new Date().toISOString()},,,`,
    ].join('\n');
    const create = (key: string) =>
      request(httpServer(app))
        .post(`${root}/${scenario.sessionId}/import-previews`)
        .set('Authorization', managerAuth)
        .field('operationKey', key)
        .field('reason', '同一场次回执对照')
        .attach('file', Buffer.from(csv, 'utf8'), {
          filename: 'receipt.csv',
          contentType: 'text/csv',
        })
        .expect(201);
    const created = await create(operationKey);
    const sameFile = await create(`preview-lookup-other-${sequence}`);
    const previewId = created.body.data.jobId as string;
    expect(sameFile.body.data.jobId).not.toBe(previewId);
    expect((await lookup().expect(200)).body.data).toEqual({
      status: 'recorded',
      previewId,
      jobStatus: 'succeeded',
    });

    const sourceSession = await prisma.activitySession.findUniqueOrThrow({
      where: { id: scenario.sessionId },
    });
    const secondSession = await prisma.activitySession.create({
      data: {
        activityId: scenario.activityId,
        code: 'preview-lookup-other-session',
        name: '预览回执场次对照',
        startAt: sourceSession.startAt,
        endAt: sourceSession.endAt,
        locationText: sourceSession.locationText,
        checkInOpenAt: sourceSession.checkInOpenAt,
        checkInCloseAt: sourceSession.checkInCloseAt,
        checkOutOpenAt: sourceSession.checkOutOpenAt,
        checkOutCloseAt: sourceSession.checkOutCloseAt,
        locationRequired: sourceSession.locationRequired,
        locationPolicySourceCode: sourceSession.locationPolicySourceCode,
        statusCode: sourceSession.statusCode,
      },
    });
    expect(
      (await lookup(operationKey, managerAuth, secondSession.id).expect(200)).body.data,
    ).toEqual({
      status: 'unknown',
    });
    const other = await createScenario();
    expectBizError(
      await lookup(operationKey, managerAuth, other.sessionId),
      BizCode.ATTENDANCE_REGISTRATION_INVALID,
    );

    await request(httpServer(app))
      .post(`/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators`)
      .set('Authorization', adminAuth)
      .send({
        memberId: operatorMemberId,
        canManageRegistrations: false,
        canManageAttendance: true,
        reason: '验证异人回执隔离',
      })
      .expect(201);
    expect((await lookup(operationKey, operatorAuth).expect(200)).body.data).toEqual({
      status: 'unknown',
    });

    const source = await prisma.activityBatchJob.findUniqueOrThrow({ where: { id: previewId } });
    const pending = await prisma.activityBatchJob.create({
      data: {
        activityId: source.activityId,
        sessionId: source.sessionId,
        createdByUserId: source.createdByUserId,
        jobTypeCode: source.jobTypeCode,
        payload: source.payload as Prisma.InputJsonObject,
        payloadVersion: source.payloadVersion,
        requestHash: source.requestHash,
        statusCode: 'pending',
        total: 0,
        operationKey: `b6:import-preview:${scenario.activityId}:${pendingKey}`,
      },
    });
    expect((await lookup(pendingKey).expect(200)).body.data).toEqual({
      status: 'recorded',
      previewId: pending.id,
      jobStatus: 'pending',
    });
    expect(await prisma.activityBatchJob.findUnique({ where: { id: pending.id } })).toEqual(
      pending,
    );
    expect(await prisma.attachment.count({ where: { ownerId: pending.id } })).toBe(0);
    expect(await prisma.activityBatchJobItem.count({ where: { jobId: pending.id } })).toBe(0);
    expect(
      await prisma.activityBatchJob.count({ where: { activityId: scenario.activityId } }),
    ).toBe(3);
    expect(
      await prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(0);
  });

  it.each(['caller replay', 'worker'] as const)(
    'AUD-0259 %s ends the same interrupted preview without a second batch',
    async (recovery) => {
      const scenario = await createScenario({ capacity: 2 });
      const identity = await submitApplicant(scenario);
      await submitMember(scenario, { auth: operatorAuth, memberId: operatorMemberId });
      const root = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite`;
      const operationKey = `aud0259-preview-interrupt-${++sequence}`;
      const csv = [
        'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
        `${identity},check_in,${new Date().toISOString()},,,`,
      ].join('\n');
      const submit = (target: INestApplication, auth = managerAuth, body = csv) =>
        request(httpServer(target))
          .post(`${root}/sessions/${scenario.sessionId}/import-previews`)
          .set('Authorization', auth)
          .field('operationKey', operationKey)
          .field('reason', '合成预览中断测试')
          .attach('file', Buffer.from(body), { filename: 'aud0259.csv', contentType: 'text/csv' });
      const lookup = (auth = managerPeerAuth) =>
        request(httpServer(peerApp))
          .post(`${root}/sessions/${scenario.sessionId}/import-preview-receipt`)
          .set('Authorization', auth)
          .send({ operationKey });

      await request(httpServer(app))
        .post(`/api/admin/v1/activities/${scenario.activityId}/responsibilities/collaborators`)
        .set('Authorization', adminAuth)
        .send({
          memberId: operatorMemberId,
          canManageRegistrations: false,
          canManageAttendance: true,
          reason: '合成预览异人对照',
        })
        .expect(201);

      let signalReserved!: () => void;
      let releaseUpload!: () => void;
      const reserved = new Promise<void>((resolve) => {
        signalReserved = resolve;
      });
      const uploadBlocked = new Promise<void>((resolve) => {
        releaseUpload = resolve;
      });
      const uploader = app.get(AttendanceImportAttachmentService);
      const realUpload = uploader.validateOutsideTransaction.bind(uploader);
      const paused = jest
        .spyOn(uploader, 'validateOutsideTransaction')
        .mockImplementationOnce(async (input) => {
          signalReserved();
          await uploadBlocked;
          return realUpload(input);
        });
      const original = submit(app).then((response) => response);
      try {
        await reserved;
        const job = await prisma.activityBatchJob.findUniqueOrThrow({
          where: { operationKey: `b6:import-preview:${scenario.activityId}:${operationKey}` },
        });
        expect(job.statusCode).toBe('pending');
        expect((await lookup().expect(200)).body.data).toEqual({
          status: 'recorded',
          previewId: job.id,
          jobStatus: 'pending',
        });
        expect((await submit(peerApp, managerPeerAuth).expect(201)).body.data).toMatchObject({
          jobId: job.id,
          statusCode: 'pending',
          replayed: true,
        });
        expect((await lookup(operatorAuth).expect(200)).body.data).toEqual({ status: 'unknown' });
        expectBizError(
          await submit(peerApp, operatorAuth),
          BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT,
        );
        expectBizError(
          await submit(peerApp, managerPeerAuth, `${csv}\n`),
          BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT,
        );

        const expiredAt = new Date(Date.now() - 10 * 60_000);
        await peerPrisma.activityBatchJob.update({
          where: { id: job.id },
          data: { createdAt: expiredAt, leaseExpiresAt: expiredAt },
        });
        const result = (await lookup().expect(200)).body.data as { jobStatus: string };
        const byId = await request(httpServer(peerApp))
          .get(`${root}/import-previews/${job.id}?page=1&pageSize=20`)
          .set('Authorization', managerPeerAuth)
          .expect(200);
        const storedAfterRead = await prisma.activityBatchJob.findUniqueOrThrow({
          where: { id: job.id },
        });
        if (recovery === 'worker') {
          // No API retry has happened, so the ordinary worker must persist the failed receipt.
          await peerApp.get(ActivityBatchWorker).drainOnce();
          const closed = await prisma.activityBatchJob.findUniqueOrThrow({ where: { id: job.id } });
          expect(closed.statusCode).toBe('failed');
        }
        const retry = (await submit(peerApp, managerPeerAuth).expect(201)).body.data as {
          jobId: string;
          statusCode: string;
        };
        releaseUpload();
        const originalResponse = await original;
        const final = await prisma.activityBatchJob.findUniqueOrThrow({
          where: { id: job.id },
          select: { statusCode: true, lastErrorCode: true },
        });
        const counts = {
          previewJobs: await prisma.activityBatchJob.count({
            where: { activityId: scenario.activityId, jobTypeCode: 'import_preview' },
          }),
          importJobs: await prisma.activityBatchJob.count({
            where: { activityId: scenario.activityId, jobTypeCode: 'import_execute' },
          }),
          attachments: await prisma.attachment.count({
            where: { ownerType: 'attendance-import-preview', ownerId: job.id },
          }),
          rows: await prisma.activityBatchJobItem.count({ where: { jobId: job.id } }),
          punches: await prisma.attendancePunchEvent.count({
            where: { activityId: scenario.activityId },
          }),
        };
        expect({
          lookup: result.jobStatus,
          byId: byId.body.data.statusCode,
          rawAfterRead: storedAfterRead.statusCode,
          retry: retry.statusCode,
          returnedOriginalJob: retry.jobId === job.id,
          oldRequestCompleted: originalResponse.body.data?.statusCode === 'succeeded',
          final: final.statusCode,
          counts,
        }).toEqual({
          lookup: 'failed',
          byId: 'failed',
          rawAfterRead: 'pending',
          retry: 'failed',
          returnedOriginalJob: true,
          oldRequestCompleted: false,
          final: 'failed',
          counts: { previewJobs: 1, importJobs: 0, attachments: 0, rows: 0, punches: 0 },
        });
        expect(final.lastErrorCode).toBe('ATTENDANCE_IMPORT_PREVIEW_EXPIRED');
      } finally {
        releaseUpload();
        await original;
        paused.mockRestore();
      }
    },
  );

  it('AUD-0259 a verified late upload cannot bind after an expired read, and follows orphan cleanup', async () => {
    const scenario = await createScenario();
    const identity = await submitApplicant(scenario);
    const root = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite`;
    const operationKey = `aud0259-after-put-${++sequence}`;
    const csv = [
      'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
      `${identity},check_in,${new Date().toISOString()},,,`,
    ].join('\n');
    const storedObjects = await prisma.storageObject.findMany({ select: { id: true } });
    let signalUploaded!: () => void;
    let releaseUpload!: () => void;
    const uploaded = new Promise<void>((resolve) => {
      signalUploaded = resolve;
    });
    const uploadBlocked = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const uploader = app.get(AttendanceImportAttachmentService);
    const realUpload = uploader.putAndVerifyOutsideTransaction.bind(uploader);
    const paused = jest
      .spyOn(uploader, 'putAndVerifyOutsideTransaction')
      .mockImplementationOnce(async (prepared) => {
        const verified = await realUpload(prepared);
        signalUploaded();
        await uploadBlocked;
        return verified;
      });
    const original = request(httpServer(app))
      .post(`${root}/sessions/${scenario.sessionId}/import-previews`)
      .set('Authorization', managerAuth)
      .field('operationKey', operationKey)
      .field('reason', '合成验证已上传但未确认')
      .attach('file', Buffer.from(csv), { filename: 'aud0259-late.csv', contentType: 'text/csv' })
      .then((response) => response);
    try {
      await uploaded;
      const job = await prisma.activityBatchJob.findUniqueOrThrow({
        where: { operationKey: `b6:import-preview:${scenario.activityId}:${operationKey}` },
      });
      expect(job.leaseExpiresAt?.getTime()).toBeGreaterThan(Date.now());
      const [object] = await prisma.storageObject.findMany({
        where: {
          id: { notIn: storedObjects.map((row) => row.id) },
          expectedMime: 'text/csv',
          resourceId: null,
        },
      });
      expect(object).toBeDefined();
      const provider = app.get(LocalStorageProvider);
      expect(await provider.headObject(object.key)).toMatchObject({ exists: true });
      await peerPrisma.activityBatchJob.update({
        where: { id: job.id },
        data: { leaseExpiresAt: new Date(Date.now() - 60_000) },
      });
      const receipt = await request(httpServer(peerApp))
        .post(`${root}/sessions/${scenario.sessionId}/import-preview-receipt`)
        .set('Authorization', managerPeerAuth)
        .send({ operationKey })
        .expect(200);
      expect(receipt.body.data).toEqual({
        status: 'recorded',
        previewId: job.id,
        jobStatus: 'failed',
      });
      expect(await prisma.activityBatchJob.findUnique({ where: { id: job.id } })).toMatchObject({
        statusCode: 'pending',
      });

      // No replay or worker has written failure before the original tries to bind.
      releaseUpload();
      const response = await original;
      expect(response.status).toBe(201);
      expect(response.body.data).toMatchObject({ jobId: job.id, statusCode: 'failed' });
      expect(await prisma.activityBatchJob.findUnique({ where: { id: job.id } })).toMatchObject({
        statusCode: 'failed',
        lastErrorCode: 'ATTENDANCE_IMPORT_PREVIEW_EXPIRED',
      });
      expect(
        await prisma.attachment.count({
          where: { ownerType: 'attendance-import-preview', ownerId: job.id },
        }),
      ).toBe(0);
      expect(await prisma.activityBatchJobItem.count({ where: { jobId: job.id } })).toBe(0);
      expect(await provider.headObject(object.key)).toMatchObject({ exists: true });

      // Advance only the isolated storage object's existing grace deadline.
      const cleanupDue = new Date(Date.now() - 60_000);
      await prisma.storageObject.update({
        where: { id: object.id },
        data: { unboundExpiresAt: cleanupDue },
      });
      await prisma.storageObjectOperation.updateMany({
        where: { storageObjectId: object.id, kind: 'attachment_upload_verify' },
        data: { availableAt: cleanupDue },
      });
      const cleanupWorker = new StorageConsistencyWorker(
        app.get(StorageObjectLedgerService),
        app.get(AttachmentStorageOrchestrator),
      );
      await cleanupWorker.drainOnce({ objectKey: object.key, runReconcile: false });
      expect(await provider.headObject(object.key)).toMatchObject({ exists: false });
      expect(await prisma.storageObject.findUnique({ where: { id: object.id } })).toMatchObject({
        state: 'absent',
        resourceId: null,
      });
    } finally {
      releaseUpload();
      await original;
      paused.mockRestore();
    }
  });

  it('serializes an exact same-key import preview across two HTTP applications and PostgreSQL pools', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const operationKey = `batch6-import-dual-pool-${++sequence}`;
    const csv = [
      'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
      `${participationIdentityId},check_in,${new Date().toISOString()},,,`,
    ].join('\n');
    const submitPreview = (target: INestApplication, auth: string) =>
      request(httpServer(target))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
            '/import-previews',
        )
        .set('Authorization', auth)
        .field('operationKey', operationKey)
        .field('reason', '双 PostgreSQL 连接的同键导入预览')
        .attach('file', Buffer.from(csv, 'utf8'), {
          filename: 'batch6-dual-pool.csv',
          contentType: 'text/csv',
        });

    const [left, right] = await Promise.all([
      submitPreview(app, managerAuth),
      submitPreview(peerApp, managerPeerAuth),
    ]);
    expect([left.status, right.status].sort((a, b) => a - b)).toEqual([201, 201]);
    expect(left.body.data.jobId).toBe(right.body.data.jobId);
    expect([left.body.data.replayed, right.body.data.replayed].sort()).toEqual([false, true]);
    await expect(
      prisma.activityBatchJob.count({
        where: {
          activityId: scenario.activityId,
          jobTypeCode: 'import_preview',
          operationKey: `b6:import-preview:${scenario.activityId}:${operationKey}`,
        },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.attachment.count({
        where: { ownerType: 'attendance-import-preview', ownerId: left.body.data.jobId as string },
      }),
    ).resolves.toBe(1);
  });

  it('red-first: execute binds the approved preview digest and queues no direct PunchEvent', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const importedAt = new Date().toISOString();
    const preview = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/import-previews',
      )
      .set('Authorization', managerAuth)
      .field('operationKey', `batch6-import-execute-preview-${++sequence}`)
      .field('reason', '冻结后执行纸质签到表')
      .attach(
        'file',
        Buffer.from(
          [
            'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
            `${participationIdentityId},check_in,${importedAt},,,`,
          ].join('\n'),
          'utf8',
        ),
        { filename: 'batch6-execute.csv', contentType: 'text/csv' },
      );
    expect(preview.status).toBe(201);

    const previewId = preview.body.data.jobId as string;
    const summary = await request(httpServer(app))
      .get(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/${previewId}` +
          '?page=1&pageSize=20',
      )
      .set('Authorization', managerAuth);
    expect(summary.status).toBe(200);

    const before = await prisma.attendancePunchEvent.count({
      where: { activityId: scenario.activityId },
    });
    const execute = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/${previewId}/execute`,
      )
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch6-import-execute-${++sequence}`,
        fileDigest: summary.body.data.fileDigest,
        parserVersion: summary.body.data.parserVersion,
        previewHash: summary.body.data.previewHash,
      });

    expect(execute.status).toBe(201);
    expect(execute.body.data).toMatchObject({
      statusCode: 'pending',
      total: 1,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      replayed: false,
    });
    const executeJobId = execute.body.data.jobId as string;
    const replayed = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/${previewId}/execute`,
      )
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch6-import-execute-${sequence}`,
        fileDigest: summary.body.data.fileDigest,
        parserVersion: summary.body.data.parserVersion,
        previewHash: summary.body.data.previewHash,
      });
    expect(replayed.status).toBe(201);
    expect(replayed.body.data).toMatchObject({ jobId: executeJobId, replayed: true });
    const conflict = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/${previewId}/execute`,
      )
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch6-import-execute-${sequence}`,
        fileDigest: summary.body.data.fileDigest,
        parserVersion: summary.body.data.parserVersion,
        previewHash: '0'.repeat(64),
      });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe(22088);
    await expect(
      prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(before);

    const worker = app.get(ActivityBatchWorker);
    await expect(worker.drainOnce()).resolves.toMatchObject({
      jobClaimed: true,
      jobId: executeJobId,
      itemsProcessed: 1,
      itemsSkipped: 0,
      itemsFailed: 0,
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: executeJobId },
        select: {
          statusCode: true,
          succeeded: true,
          failed: true,
          skipped: true,
          items: {
            select: {
              statusCode: true,
              resultReference: true,
              punchEvents: {
                select: {
                  sourceCode: true,
                  occurredAt: true,
                  importJobItemId: true,
                  eventKey: true,
                },
              },
            },
          },
        },
      }),
    ).resolves.toMatchObject({
      statusCode: 'succeeded',
      succeeded: 1,
      failed: 0,
      skipped: 0,
      items: [
        {
          statusCode: 'succeeded',
          resultReference: expect.any(String),
          punchEvents: [
            {
              sourceCode: 'import',
              occurredAt: new Date(importedAt),
              importJobItemId: expect.any(String),
              eventKey: expect.stringMatching(/^attendance-import:/u),
            },
          ],
        },
      ],
    });
  });

  it('preserves numeric CSV line order across pagination and execution', async () => {
    const scenario = await createScenario({ capacity: 9 });
    const identities: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const username = `import-order-${sequence}-${index}`;
      const user = await createTestUser(app, { username, role: Role.USER });
      const member = await prisma.member.create({
        data: {
          memberNo: `CSV-${sequence}-${index}`,
          ...memberIdentityData('合成导入顺序队员'),
          gradeCode: 'level-1',
          status: MemberStatus.ACTIVE,
        },
      });
      await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
      const { authHeader } = await loginAs(app, username);
      identities.push(await submitMember(scenario, { auth: authHeader, memberId: member.id }));
    }
    const at = new Date().toISOString();
    const csv = [
      'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
      ...identities.map((id) => `${id},check_in,${at},,,`),
    ].join('\n');
    const root = `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite`;
    const preview = await request(httpServer(app))
      .post(`${root}/sessions/${scenario.sessionId}/import-previews`)
      .set('Authorization', managerAuth)
      .field('operationKey', `import-order-preview-${sequence}`)
      .field('reason', '合成九行顺序复验')
      .attach('file', Buffer.from(csv), { filename: 'numeric-lines.csv', contentType: 'text/csv' })
      .expect(201);
    const { jobId } = (preview.body as { data: { jobId: string } }).data;
    const read = await request(httpServer(app))
      .get(`${root}/import-previews/${jobId}?page=2&pageSize=5`)
      .set('Authorization', managerAuth)
      .expect(200);
    const { data } = read.body as {
      data: {
        items: { items: Array<{ line: number }> };
        fileDigest: string;
        parserVersion: string;
        previewHash: string;
      };
    };
    expect(data.items.items.map(({ line }) => line)).toEqual([7, 8, 9, 10]);
    const execution = await request(httpServer(app))
      .post(`${root}/import-previews/${jobId}/execute`)
      .set('Authorization', managerAuth)
      .send({
        operationKey: `import-order-execute-${sequence}`,
        fileDigest: data.fileDigest,
        parserVersion: data.parserVersion,
        previewHash: data.previewHash,
      })
      .expect(201);
    const executionId = (execution.body as { data: { jobId: string } }).data.jobId;
    await expect(app.get(ActivityBatchWorker).drainOnce()).resolves.toMatchObject({
      jobId: executionId,
      itemsProcessed: 9,
      itemsFailed: 0,
    });
    expect(
      await prisma.attendancePunchEvent.count({
        where: { activityId: scenario.activityId, sourceCode: 'import' },
      }),
    ).toBe(9);

    for (const [job, keyPrefix] of [
      [jobId, 'line:'],
      [executionId, `preview:${jobId}:line:`],
    ]) {
      const items = `/api/app/v1/my/activity-batch-jobs/${job}/items`;
      const readPage = async (page: number) => {
        const response = await request(httpServer(app))
          .get(`${items}?page=${page}&pageSize=8&status=succeeded`)
          .set('Authorization', managerAuth)
          .expect(200);
        const { data } = response.body as { data: { total: number; items: { itemKey: string }[] } };
        expect(data.total).toBe(9);
        return data.items.map(({ itemKey }) => itemKey);
      };
      await expect(readPage(1)).resolves.toEqual(
        [2, 3, 4, 5, 6, 7, 8, 9].map((line) => `${keyPrefix}${line}`),
      );
      await expect(readPage(2)).resolves.toEqual([`${keyPrefix}10`]);
    }
  });

  it('mutation: replacing the pinned CSV fails both execute boundaries with 22100 and zero PunchEvent', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const originalCsv = [
      'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
      `${participationIdentityId},check_in,${new Date().toISOString()},,,`,
    ].join('\n');
    const changedIdentityId = `${participationIdentityId.slice(0, -1)}${
      participationIdentityId.endsWith('a') ? 'b' : 'a'
    }`;
    const replacedCsv = originalCsv.replace(participationIdentityId, changedIdentityId);
    expect(replacedCsv).not.toBe(originalCsv);
    expect(Buffer.byteLength(replacedCsv, 'utf8')).toBe(Buffer.byteLength(originalCsv, 'utf8'));

    async function createPinnedPreview(operationKey: string): Promise<{
      previewId: string;
      fileDigest: string;
      parserVersion: string;
      previewHash: string;
    }> {
      const preview = await request(httpServer(app))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
            '/import-previews',
        )
        .set('Authorization', managerAuth)
        .field('operationKey', operationKey)
        .field('reason', '验证预览后的文件替换')
        .attach('file', Buffer.from(originalCsv, 'utf8'), {
          filename: 'batch6-adv014.csv',
          contentType: 'text/csv',
        });
      expect(preview.status).toBe(201);
      const previewId = preview.body.data.jobId as string;
      const summary = await request(httpServer(app))
        .get(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/${previewId}` +
            '?page=1&pageSize=20',
        )
        .set('Authorization', managerAuth);
      expect(summary.status).toBe(200);
      return { previewId, ...summary.body.data };
    }

    async function replacePinnedObject(previewId: string): Promise<void> {
      const attachment = await prisma.attachment.findFirstOrThrow({
        where: { ownerType: 'attendance-import-preview', ownerId: previewId },
        select: { key: true },
      });
      // 这是 ADV-014 的唯一对手面：真实已绑定对象在 provider 层被同长度内容替换；
      // 不改 Attachment/Job/事件表，随后仍只经 HTTP + worker 验证零业务写。
      await app.get(LocalStorageProvider).putObject({
        key: attachment.key,
        body: Buffer.from(replacedCsv, 'utf8'),
        contentType: 'text/csv',
      });
    }

    const beforeExecute = await createPinnedPreview(`batch6-adv014-before-${++sequence}`);
    await replacePinnedObject(beforeExecute.previewId);
    const beforeCount = await prisma.attendancePunchEvent.count({
      where: { activityId: scenario.activityId },
    });
    const rejected = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/` +
          `${beforeExecute.previewId}/execute`,
      )
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch6-adv014-execute-${++sequence}`,
        fileDigest: beforeExecute.fileDigest,
        parserVersion: beforeExecute.parserVersion,
        previewHash: beforeExecute.previewHash,
      });
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe(22100);
    await expect(
      prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(beforeCount);
    await expect(
      prisma.activityBatchJob.count({
        where: { activityId: scenario.activityId, jobTypeCode: 'import_execute' },
      }),
    ).resolves.toBe(0);

    const beforeWorker = await createPinnedPreview(`batch6-adv014-worker-${++sequence}`);
    const queued = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/` +
          `${beforeWorker.previewId}/execute`,
      )
      .set('Authorization', managerAuth)
      .send({
        operationKey: `batch6-adv014-worker-execute-${++sequence}`,
        fileDigest: beforeWorker.fileDigest,
        parserVersion: beforeWorker.parserVersion,
        previewHash: beforeWorker.previewHash,
      });
    expect(queued.status).toBe(201);
    const executeJobId = queued.body.data.jobId as string;
    await replacePinnedObject(beforeWorker.previewId);
    const worker = app.get(ActivityBatchWorker);
    await expect(worker.drainOnce()).resolves.toMatchObject({
      jobClaimed: true,
      jobId: executeJobId,
      itemsProcessed: 0,
      itemsSkipped: 0,
      itemsFailed: 1,
    });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: executeJobId },
        select: {
          statusCode: true,
          succeeded: true,
          failed: true,
          items: { select: { statusCode: true, lastErrorCode: true } },
        },
      }),
    ).resolves.toMatchObject({
      statusCode: 'failed',
      succeeded: 0,
      failed: 1,
      items: [{ statusCode: 'failed', lastErrorCode: 'BizException:22100' }],
    });
    await expect(
      prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(beforeCount);
  });

  // ===================================================================================
  // AC-044:「导入执行必须匹配**预览任务号、文件摘要和解析版本**;预览后替换文件时执行拒绝」
  //
  // 立项证据(本刀实测):替换文件那半边已由上面的 ADV-014 用例守住,但**三项匹配**里
  // 只有 fileDigest 被真的试错过 —— 既有用例每一处都原样回传 `summary.body.data.parserVersion`,
  // 全仓没有任何一条用例送过**不匹配的解析版本或不匹配的预览任务号**。
  // 三项各自绑一条,红集互不覆盖。
  // ===================================================================================

  /** 建一个已冻结的预览,返回执行时必须逐项匹配的三元组。 */
  async function createPinnedPreviewFor(
    scenario: Scenario,
    csv: string,
    label: string,
  ): Promise<{
    previewId: string;
    fileDigest: string;
    parserVersion: string;
    previewHash: string;
  }> {
    const preview = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/import-previews',
      )
      .set('Authorization', managerAuth)
      .field('operationKey', `batch7-ac044-${label}-${++sequence}`)
      .field('reason', 'AC-044 三项匹配判据')
      .attach('file', Buffer.from(csv, 'utf8'), {
        filename: `batch7-ac044-${label}.csv`,
        contentType: 'text/csv',
      });
    expect(preview.status).toBe(201);
    const previewId = preview.body.data.jobId as string;
    const summary = await request(httpServer(app))
      .get(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/${previewId}` +
          '?page=1&pageSize=20',
      )
      .set('Authorization', managerAuth);
    expect(summary.status).toBe(200);
    return {
      previewId,
      fileDigest: summary.body.data.fileDigest as string,
      parserVersion: summary.body.data.parserVersion as string,
      previewHash: summary.body.data.previewHash as string,
    };
  }

  function executePreview(
    scenario: Scenario,
    previewId: string,
    body: Record<string, string>,
  ): request.Test {
    return request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/import-previews/` +
          `${previewId}/execute`,
      )
      .set('Authorization', managerAuth)
      .send(body);
  }

  /** 「零业务写」的统一判据:既没有 PunchEvent,也没有排出 import_execute 任务。 */
  async function expectNoImportSideEffects(scenario: Scenario, punchBefore: number): Promise<void> {
    await expect(
      prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(punchBefore);
    await expect(
      prisma.activityBatchJob.count({
        where: { activityId: scenario.activityId, jobTypeCode: 'import_execute' },
      }),
    ).resolves.toBe(0);
  }

  it('AC-044 ①预览任务号:拿 A 预览的摘要去执行 B 预览 → 22100 且零业务写', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const header = 'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy';
    // 两个预览**内容不同** ⇒ 摘要必然不同;否则「拿错任务号」在数据上无从分辨。
    const previewA = await createPinnedPreviewFor(
      scenario,
      [header, `${participationIdentityId},check_in,${new Date().toISOString()},,,`].join('\n'),
      'task-a',
    );
    const previewB = await createPinnedPreviewFor(
      scenario,
      [
        header,
        `${participationIdentityId},check_in,${new Date(Date.now() - 60_000).toISOString()},,,`,
      ].join('\n'),
      'task-b',
    );
    // 先钉两边非空且确实不同 —— 否则下面的 22100 可能只是因为两个预览恰好一样。
    expect(previewA.previewId).not.toBe(previewB.previewId);
    expect(previewA.fileDigest).not.toBe(previewB.fileDigest);

    const punchBefore = await prisma.attendancePunchEvent.count({
      where: { activityId: scenario.activityId },
    });
    const crossed = await executePreview(scenario, previewB.previewId, {
      operationKey: `batch7-ac044-cross-${++sequence}`,
      fileDigest: previewA.fileDigest,
      parserVersion: previewA.parserVersion,
      previewHash: previewA.previewHash,
    });
    expect(crossed.status).toBe(409);
    expect(crossed.body.code).toBe(22100);
    await expectNoImportSideEffects(scenario, punchBefore);

    // 另一边非空:同一个 B 预览配**自己的**三元组照常放行 ——
    // 证明拒绝的是「任务号与摘要不对应」,不是「这个预览坏了」。
    const matched = await executePreview(scenario, previewB.previewId, {
      operationKey: `batch7-ac044-cross-ok-${++sequence}`,
      fileDigest: previewB.fileDigest,
      parserVersion: previewB.parserVersion,
      previewHash: previewB.previewHash,
    });
    expect(matched.status).toBe(201);
  });

  it('AC-044 ②文件摘要:摘要对不上 → 22100 且零业务写', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const preview = await createPinnedPreviewFor(
      scenario,
      [
        'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
        `${participationIdentityId},check_in,${new Date().toISOString()},,,`,
      ].join('\n'),
      'digest',
    );
    const punchBefore = await prisma.attendancePunchEvent.count({
      where: { activityId: scenario.activityId },
    });
    // 合法 sha256 形状但不是这份文件的摘要 —— 绕开入参形状校验,直取匹配那一层。
    const foreignDigest = 'a'.repeat(64);
    expect(foreignDigest).not.toBe(preview.fileDigest);
    const rejected = await executePreview(scenario, preview.previewId, {
      operationKey: `batch7-ac044-digest-${++sequence}`,
      fileDigest: foreignDigest,
      parserVersion: preview.parserVersion,
      previewHash: preview.previewHash,
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe(22100);
    await expectNoImportSideEffects(scenario, punchBefore);
  });

  it('AC-044 ③解析版本:客户端谎报与预览由旧解析器冻结,两条边界都 400 fail-closed 且零业务写', async () => {
    const scenario = await createScenario();
    const participationIdentityId = await submitApplicant(scenario);
    const preview = await createPinnedPreviewFor(
      scenario,
      [
        'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
        `${participationIdentityId},check_in,${new Date().toISOString()},,,`,
      ].join('\n'),
      'parser',
    );
    const punchBefore = await prisma.attendancePunchEvent.count({
      where: { activityId: scenario.activityId },
    });
    const staleParserVersion = 'attendance-import-csv/v0';
    expect(preview.parserVersion).not.toBe(staleParserVersion);

    // 第一层:客户端送一个非当前解析版本 —— 入参闸直接 400,连匹配那层都到不了。
    const liedVersion = await executePreview(scenario, preview.previewId, {
      operationKey: `batch7-ac044-parser-lie-${++sequence}`,
      fileDigest: preview.fileDigest,
      parserVersion: staleParserVersion,
      previewHash: preview.previewHash,
    });
    expect(liedVersion.status).toBe(400);
    await expectNoImportSideEffects(scenario, punchBefore);

    // 第二层:**预览本身**是旧解析器冻结的(模拟解析器升级后旧预览还留在库里),
    // 客户端如实送当前版本 ⇒ 仍然一条都写不进去。这一层是第一层永远够不到的那一格:
    // 第一层只看客户端说了什么,看不见**已冻结预览**里存的是什么版本。
    //
    // ⚠️ 实测口径(本刀实跑,勿按「应该是 22100」想当然改断言):
    //    这里落 **400** 而不是 22100 —— `isPreviewPayload` 把
    //    `parserVersion === ATTENDANCE_IMPORT_CSV_PARSER_VERSION` 写进了 payload 形状守卫,
    //    旧版本预览直接不再被认作合法预览,先于
    //    `payload.parserVersion !== input.parserVersion → 22100` 那一支被拦下。
    //    也就是说该 22100 分支**当前按构造不可达**(两侧都已各自恒等于同一个常量)。
    //    合同 AC-044 只要求「执行必须匹配解析版本」,未指定错误码;两层都 fail-closed
    //    即满足。若将来把版本闸放宽成「多版本共存」,那条 22100 才会活过来,
    //    届时本用例会因为 400≠409 当场红 —— 这正是要的:放宽必须被看见。
    const previewJob = await prisma.activityBatchJob.findUniqueOrThrow({
      where: { id: preview.previewId },
      select: { payload: true },
    });
    await prisma.activityBatchJob.update({
      where: { id: preview.previewId },
      data: {
        payload: {
          ...(previewJob.payload as Record<string, unknown>),
          parserVersion: staleParserVersion,
        },
      },
    });
    const staleFrozen = await executePreview(scenario, preview.previewId, {
      operationKey: `batch7-ac044-parser-stale-${++sequence}`,
      fileDigest: preview.fileDigest,
      parserVersion: preview.parserVersion,
      previewHash: preview.previewHash,
    });
    expect(staleFrozen.status).toBe(400);
    await expectNoImportSideEffects(scenario, punchBefore);
  });
});
