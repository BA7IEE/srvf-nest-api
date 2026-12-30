import { seedHistoricalEarlyClose } from '../helpers/historical-early-close';
import { freezeSystemTime, restoreSystemTime } from '../helpers/business-session-clock';
import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BindingScopeType, BindingStatus, MemberStatus, PrincipalType, Role } from '@prisma/client';
import request from 'supertest';

import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import type { JwtConfig } from '../../src/config/jwt.config';
import { PrismaService } from '../../src/database/prisma.service';
import { AttendancePunchAuditRecorder } from '../../src/modules/attendances/attendance-punch-audit-recorder';
import {
  signAttendanceQrToken,
  verifyAttendanceQrToken,
} from '../../src/modules/attendances/attendance-qr-token';
import { expectBizError } from '../helpers/biz-code.assert';
import { loginAs } from '../fixtures/auth.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

type Scenario = { activityId: string; sessionId: string; positionId: string };

describe('activity batch5 punch multi-instance concurrency', () => {
  let appA: INestApplication;
  let appB: INestApplication;
  let prismaA: PrismaService;
  let prismaB: PrismaService;
  let managerUsername: string;
  let managerMemberId: string;
  let managerUserId: string;
  let adminUsername: string;
  let applicantUsername: string;
  let applicantMemberId: string;
  let applicantAuthA: string;
  let applicantAuthB: string;
  let otherApplicantUsername: string;
  let otherApplicantAuthA: string;
  let adminAuthB: string;
  let managerAuthA: string;
  let managerAuthB: string;
  let activityOwnerRoleId: string;
  let sequence = 0;
  const landing = 'https://attendance.example.test/h5/attendance/scan';
  const previousLanding = process.env.ATTENDANCE_QR_LANDING_URL;

  beforeAll(async () => {
    // 第 7 批第 ③ 刀 —— 活动 v1.1 单一 cutover gate(合同 §16.2)。本 spec 驱动的是
    // **结算真相链**(打卡 / 封场 / 结算 / 账本 / 关账 / 更正),那条链按定义只在闸开时存在;
    // 闸关(默认 = 今天的行为)时这些写入口一律回 20153。故此处显式置真,
    // **断言一字未改** —— 改的只是这个 spec 声明自己跑在哪一侧闸。
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    process.env.ATTENDANCE_QR_LANDING_URL = landing;
    jest.setTimeout(90_000);
    appA = await createTestApp();
    appB = await createTestApp();
    await resetDb(appA);
    prismaA = appA.get(PrismaService);
    prismaB = appB.get(PrismaService);
    activityOwnerRoleId = (await seedActivityResponsibilitySystemRoles(appA))['activity-owner'];

    // 本套件的精简角色夹具只带现场权限。送审使用本场负责人及原送审码。
    const submitPermission = await prismaA.permission.upsert({
      where: { code: 'activity.settlement-submit.record' },
      update: {},
      create: {
        code: 'activity.settlement-submit.record',
        module: 'activity',
        action: 'settlement-submit',
        resourceType: 'record',
      },
    });
    await prismaA.rolePermission.createMany({
      data: [{ permissionId: submitPermission.id, roleId: activityOwnerRoleId }],
      skipDuplicates: true,
    });
    const [manager, applicant, otherApplicant, admin] = await Promise.all([
      createTestUser(appA, { username: 'b5-punch-conc-manager', role: Role.USER }),
      createTestUser(appA, { username: 'b5-punch-conc-applicant', role: Role.USER }),
      createTestUser(appA, { username: 'b5-punch-conc-other', role: Role.USER }),
      createTestUser(appA, { username: 'b5-punch-conc-admin', role: Role.SUPER_ADMIN }),
    ]);
    const [managerMember, applicantMember, otherApplicantMember, adminMember] = await Promise.all([
      prismaA.member.create({
        data: {
          memberNo: 'B5-PUNCH-CONC-MANAGER',
          ...memberIdentityData('Batch5 Punch Concurrency Manager'),
          gradeCode: 'L1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
      prismaA.member.create({
        data: {
          memberNo: 'B5-PUNCH-CONC-APPLICANT',
          ...memberIdentityData('Batch5 Punch Concurrency Applicant'),
          gradeCode: 'level-1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
      prismaA.member.create({
        data: {
          memberNo: 'B5-PUNCH-CONC-OTHER',
          ...memberIdentityData('Batch5 Punch Concurrency Other Applicant'),
          gradeCode: 'level-1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
      prismaA.member.create({
        data: {
          memberNo: 'B5-PUNCH-CONC-ADMIN',
          ...memberIdentityData('Batch5 Punch Concurrency Admin'),
          gradeCode: 'L1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
    ]);
    managerUsername = manager.username;
    managerMemberId = managerMember.id;
    managerUserId = manager.id;
    adminUsername = admin.username;
    applicantUsername = applicant.username;
    applicantMemberId = applicantMember.id;
    otherApplicantUsername = otherApplicant.username;
    await Promise.all([
      prismaA.user.update({ where: { id: manager.id }, data: { memberId: managerMember.id } }),
      prismaA.user.update({ where: { id: applicant.id }, data: { memberId: applicantMember.id } }),
      prismaA.user.update({
        where: { id: otherApplicant.id },
        data: { memberId: otherApplicantMember.id },
      }),
      prismaA.user.update({ where: { id: admin.id }, data: { memberId: adminMember.id } }),
    ]);
    [managerAuthA, applicantAuthA, managerAuthB, applicantAuthB, otherApplicantAuthA, adminAuthB] =
      await Promise.all([
        loginAs(appA, managerUsername).then(({ authHeader }) => authHeader),
        loginAs(appA, applicantUsername).then(({ authHeader }) => authHeader),
        loginAs(appB, managerUsername).then(({ authHeader }) => authHeader),
        loginAs(appB, applicantUsername).then(({ authHeader }) => authHeader),
        loginAs(appA, otherApplicantUsername).then(({ authHeader }) => authHeader),
        loginAs(appB, adminUsername).then(({ authHeader }) => authHeader),
      ]);
  });
  afterAll(async () => {
    delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    if (previousLanding === undefined) delete process.env.ATTENDANCE_QR_LANDING_URL;
    else process.env.ATTENDANCE_QR_LANDING_URL = previousLanding;
    await Promise.all([appA?.close(), appB?.close()]);
  });

  function punchPath(scenario: Scenario): string {
    return `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/punches/check-in`;
  }

  function issuePath(scenario: Scenario): string {
    return (
      `/api/app/v1/my/managed-activities/${scenario.activityId}/sessions/${scenario.sessionId}` +
      '/qr-credentials/check-in/issue'
    );
  }

  async function createScenario(input?: { startOffsetMinutes?: number }): Promise<Scenario> {
    const index = ++sequence;
    const now = new Date();
    const startAt = new Date(now.getTime() + (input?.startOffsetMinutes ?? -10) * 60_000);
    const endAt = new Date(startAt.getTime() + 2 * 60 * 60_000);
    const organization = await prismaA.organization.create({
      data: {
        name: `Batch5 Punch Concurrency Team ${index}`,
        nodeTypeCode: 'batch5-punch-conc-team',
      },
      select: { id: true },
    });
    const activity = await prismaA.activity.create({
      data: {
        title: `Batch5 Punch Concurrency Activity ${index}`,
        activityTypeCode: 'training',
        organizationId: organization.id,
        startAt,
        endAt,
        location: 'Batch5 Punch Concurrency Field',
        statusCode: 'published',
        publishedAt: now,
        capacity: 1,
        isPublicRegistration: true,
        allocationModeCode: 'first_come',
        registrationDeadline: new Date(now.getTime() + 60 * 60_000),
      },
      select: { id: true },
    });
    const session = await prismaA.activitySession.create({
      data: {
        activityId: activity.id,
        code: `batch5-punch-concurrency-session-${index}`,
        name: `Batch5 Punch Concurrency Session ${index}`,
        startAt,
        endAt,
        locationText: 'Batch5 Punch Concurrency Field',
        capacity: 1,
        checkInOpenAt: new Date(now.getTime() - 5 * 60_000),
        checkInCloseAt: new Date(now.getTime() + 30 * 60_000),
        checkOutOpenAt: new Date(now.getTime() - 5 * 60_000),
        checkOutCloseAt: new Date(now.getTime() + 30 * 60_000),
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
      select: { id: true },
    });
    const position = await prismaA.activitySessionPosition.create({
      data: {
        activityId: activity.id,
        sessionId: session.id,
        code: `batch5-punch-concurrency-position-${index}`,
        name: `Batch5 Punch Concurrency Position ${index}`,
        attendanceRoleCode: 'volunteer',
        capacity: 1,
      },
      select: { id: true },
    });
    await prismaA.activityCapacityBucket.createMany({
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
    await prismaA.activityEvidenceState.create({ data: { activityId: activity.id } });
    await prismaA.activityResponsibilityAssignment.create({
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
    await prismaA.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: managerMemberId,
        roleId: activityOwnerRoleId,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activity.id,
        status: BindingStatus.ACTIVE,
        note: `batch5 punch concurrency fixture ${index}`,
      },
    });
    return { activityId: activity.id, sessionId: session.id, positionId: position.id };
  }

  async function register(scenario: Scenario, auth = applicantAuthA): Promise<void> {
    const registered = await request(httpServer(appA))
      .post(`/api/app/v1/activities/${scenario.activityId}/registrations`)
      .set('Authorization', auth)
      .send({
        operationKey: `batch5-concurrency-register-${++sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(registered.status).toBe(201);
  }

  async function issueToken(
    scenario: Scenario,
    action: 'check-in' | 'check-out',
    auth = managerAuthA,
  ): Promise<string> {
    const issued = await request(httpServer(appA))
      .post(
        action === 'check-in'
          ? issuePath(scenario)
          : issuePath(scenario).replace('/check-in/issue', '/check-out/issue'),
      )
      .set('Authorization', auth)
      .send({ operationKey: `batch5-concurrency-issue-${++sequence}` });
    expect(issued.status).toBe(201);
    const credential = await prismaA.attendanceQrCredential.findUniqueOrThrow({
      where: { id: issued.body.data.credentialId as string },
      select: {
        id: true,
        activityId: true,
        sessionId: true,
        actionCode: true,
        credentialVersion: true,
        validFrom: true,
        validUntil: true,
      },
    });
    const config = appA.get(ConfigService).get<JwtConfig>('jwt');
    if (
      !config ||
      (credential.actionCode !== 'check_in' && credential.actionCode !== 'check_out')
    ) {
      throw new Error('B5 concurrency credential invalid');
    }
    return signAttendanceQrToken(
      {
        credentialId: credential.id,
        activityId: credential.activityId,
        sessionId: credential.sessionId,
        actionCode: credential.actionCode,
        credentialVersion: credential.credentialVersion,
        validFrom: credential.validFrom,
        validUntil: credential.validUntil,
      },
      config.secret,
    );
  }

  async function registerAndIssue(scenario: Scenario): Promise<string> {
    await register(scenario);
    return issueToken(scenario, 'check-in');
  }

  async function waitForLockWaiter(blockerPid?: number): Promise<void> {
    const deadline = performance.now() + 10_000;
    while (performance.now() < deadline) {
      const [row] = await prismaB.$queryRaw<Array<{ waitingCount: number }>>`
        SELECT count(*)::int AS "waitingCount"
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND (${blockerPid ?? null}::int IS NULL OR ${blockerPid ?? null}::int = ANY(pg_blocking_pids(pid)))
      `;
      if ((row?.waitingCount ?? 0) > 0) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('expected a PostgreSQL lock waiter before releasing the punch transaction');
  }

  function linkFor(token: string, expiresAt: number): string {
    const config = appA.get(ConfigService).getOrThrow<JwtConfig>('jwt');
    const scope = verifyAttendanceQrToken(token, config.secret);
    const key = createHmac('sha256', config.secret).update('srvf:attendance-link:v1').digest('hex');
    return `${landing}#v1.${signAttendanceQrToken(
      {
        ...scope,
        validFrom: new Date(0),
        validUntil: new Date(expiresAt),
      },
      key,
    )}`;
  }

  function shortLinkFor(token: string, expiresAt: number): string {
    const config = appA.get(ConfigService).getOrThrow<JwtConfig>('jwt');
    const scope = verifyAttendanceQrToken(token, config.secret);
    const key = createHmac('sha256', config.secret).update('srvf:attendance-link:v1').digest('hex');
    const body = `v2.${scope.credentialId}.${Math.floor(expiresAt / 1000).toString(36)}`;
    const tag = createHmac('sha256', key)
      .update(body)
      .digest()
      .subarray(0, 16)
      .toString('base64url');
    return `${landing}#${body}.${tag}`;
  }

  it('reports authoritative window state for the current member over HTTP', async () => {
    const scenario = await createScenario();
    const token = await registerAndIssue(scenario);
    const path = punchPath(scenario).replace(/punches\/check-in$/, 'my-punch-state');
    const read = async () =>
      (await request(httpServer(appA)).get(path).set('Authorization', applicantAuthA).expect(200))
        .body.data;
    const initial = await read();
    expect(initial.nextAllowedAction).toBe('check_in');
    expect(initial.actionAvailability).toMatchObject({
      action: 'check_in',
      status: 'open',
      reason: null,
    });
    expect(new Date(String(initial.serverTime)).getTime()).toBeLessThanOrEqual(Date.now());
    const unauthorized = await request(httpServer(appA))
      .get(path)
      .set('Authorization', otherApplicantAuthA);
    expect(unauthorized.status).not.toBe(200);
    expect(unauthorized.body.data?.actionAvailability).toBeUndefined();
    await prismaA.activitySession.update({
      where: { id: scenario.sessionId },
      data: { checkInCloseAt: new Date(Date.now() - 1000) },
    });
    expect((await read()).actionAvailability.status).toBe('open');
    await prismaA.activity.update({
      where: { id: scenario.activityId },
      data: { endAt: new Date(Date.now() - 1000) },
    });
    expect((await read()).actionAvailability).toMatchObject({
      status: 'closed',
      reason: 'window_closed',
    });
    await prismaA.activity.update({
      where: { id: scenario.activityId },
      data: { endAt: new Date(Date.now() + 60 * 60_000) },
    });
    expect((await read()).actionAvailability.status).toBe('open');
    await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: token, eventKey: 'authoritative-window-checkin' })
      .expect(201);
    const present = await read();
    expect(present.nextAllowedAction).toBe('check_out');
    expect(present.actionAvailability).toMatchObject({
      action: 'check_out',
      status: 'not_started',
      reason: 'minimum_duration',
    });
    await prismaA.activity.update({
      where: { id: scenario.activityId },
      data: { statusCode: 'terminated' },
    });
    const terminated = await read();
    expect(terminated.actionAvailability).toMatchObject({
      action: 'check_out',
      status: 'not_started',
      reason: 'minimum_duration',
    });
    await prismaA.activitySession.update({
      where: { id: scenario.sessionId },
      data: { terminationCheckOutDeadline: new Date(Date.now() + 10 * 60_000) },
    });
    expect((await read()).actionAvailability).toMatchObject({
      status: 'unavailable',
      reason: 'no_valid_window',
    });
  });

  it('records whether a checked-out member can re-enter using the original or a newly issued short QR', async () => {
    const scenario = await createScenario();
    await prismaA.activitySession.update({
      where: { id: scenario.sessionId },
      data: {
        checkInCloseAt: new Date(Date.now() + 120 * 60_000),
        checkOutCloseAt: new Date(Date.now() + 120 * 60_000),
      },
    });
    const firstToken = await registerAndIssue(scenario);
    const firstLink = shortLinkFor(firstToken, Date.now() + 90 * 60_000);
    const first = await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: firstLink, eventKey: 'isolated-return-first' })
      .expect(201);
    const retry = await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: firstLink, eventKey: 'isolated-return-retry' })
      .expect(201);
    expect(retry.body.data.eventId).toBe(first.body.data.eventId);
    const checkoutToken = await issueToken(scenario, 'check-out');
    try {
      freezeSystemTime(new Date(Date.now() + 31 * 60_000));
      const memberAuth = (await loginAs(appA, applicantUsername)).authHeader;
      const ownerAuth = (await loginAs(appA, managerUsername)).authHeader;
      await request(httpServer(appA))
        .post(punchPath(scenario).replace(/check-in$/, 'check-out'))
        .set('Authorization', memberAuth)
        .send({
          qrToken: shortLinkFor(checkoutToken, Date.now() + 60_000),
          eventKey: 'isolated-return-checkout',
        })
        .expect(201);
      const before = await prismaA.attendancePunchEvent.count({
        where: { activityId: scenario.activityId },
      });
      const identity = await prismaA.activityParticipationIdentity.findUniqueOrThrow({
        where: {
          activityId_sessionId_memberId: {
            activityId: scenario.activityId,
            sessionId: scenario.sessionId,
            memberId: applicantMemberId,
          },
        },
      });
      const beforeSegments = await prismaA.participantServiceSegmentRevision.count({
        where: { participationIdentityId: identity.id },
      });
      const beforeEvidence = await prismaA.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: { evidenceRevision: true, version: true },
      });
      const beforeAudits = await prismaA.auditLog.count({
        where: { resourceType: 'activity', resourceId: scenario.activityId },
      });
      const again = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', memberAuth)
        .send({ qrToken: firstLink, eventKey: 'isolated-return-old-code' })
        .expect(409);
      expect(again.body.code).toBe(22101);
      expect(
        await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
      ).toBe(before);
      expect(
        await prismaA.participantServiceSegmentRevision.count({
          where: { participationIdentityId: identity.id },
        }),
      ).toBe(beforeSegments);
      expect(
        await prismaA.activityEvidenceState.findUniqueOrThrow({
          where: { activityId: scenario.activityId },
          select: { evidenceRevision: true, version: true },
        }),
      ).toEqual(beforeEvidence);
      expect(
        await prismaA.auditLog.count({
          where: { resourceType: 'activity', resourceId: scenario.activityId },
        }),
      ).toBe(beforeAudits);
      const statePath = punchPath(scenario).replace(/punches\/check-in$/, 'my-punch-state');
      const state = await request(httpServer(appA))
        .get(statePath)
        .set('Authorization', memberAuth)
        .expect(200);
      expect(state.body.data.attendanceStatus).toBe('checked_out');
      const newToken = await issueToken(scenario, 'check-in', ownerAuth);
      const returned = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', memberAuth)
        .send({
          qrToken: shortLinkFor(newToken, Date.now() + 60_000),
          eventKey: 'isolated-return-new-code',
        })
        .expect(201);
      expect(returned.body.data.eventId).not.toBe(first.body.data.eventId);
      expect(
        await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
      ).toBe(before + 1);
      const current = await request(httpServer(appA))
        .get(statePath)
        .set('Authorization', memberAuth)
        .expect(200);
      expect(current.body.data.attendanceStatus).toBe('present');
    } finally {
      restoreSystemTime();
    }
  });

  it('keeps exact-key retry idempotent for a raw token while a new scan key permits re-entry', async () => {
    const scenario = await createScenario();
    await prismaA.activitySession.update({
      where: { id: scenario.sessionId },
      data: {
        checkInCloseAt: new Date(Date.now() + 120 * 60_000),
        checkOutCloseAt: new Date(Date.now() + 120 * 60_000),
      },
    });
    const token = await registerAndIssue(scenario);
    const first = await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: token, eventKey: 'raw-return-first' })
      .expect(201);
    const checkoutToken = await issueToken(scenario, 'check-out');
    try {
      freezeSystemTime(new Date(Date.now() + 31 * 60_000));
      const memberAuth = (await loginAs(appA, applicantUsername)).authHeader;
      await request(httpServer(appA))
        .post(punchPath(scenario).replace(/check-in$/, 'check-out'))
        .set('Authorization', memberAuth)
        .send({ qrToken: checkoutToken, eventKey: 'raw-return-checkout' })
        .expect(201);
      const before = await prismaA.attendancePunchEvent.count({
        where: { activityId: scenario.activityId },
      });
      const retry = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', memberAuth)
        .send({ qrToken: token, eventKey: 'raw-return-first' })
        .expect(201);
      expect(retry.body.data.eventId).toBe(first.body.data.eventId);
      expect(
        await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
      ).toBe(before);
      const freshScan = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', memberAuth)
        .send({ qrToken: token, eventKey: 'raw-return-new' })
        .expect(201);
      expect(freshScan.body.data.eventId).not.toBe(first.body.data.eventId);
      expect(
        await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
      ).toBe(before + 1);
      const state = await request(httpServer(appA))
        .get(punchPath(scenario).replace(/punches\/check-in$/, 'my-punch-state'))
        .set('Authorization', memberAuth)
        .expect(200);
      expect(state.body.data.attendanceStatus).toBe('present');
    } finally {
      restoreSystemTime();
    }
  });

  it.each(['void', 'replace'] as const)(
    'does not replay a %s raw-token check-in with the original event key',
    async (correction) => {
      const scenario = await createScenario();
      const token = await registerAndIssue(scenario);
      const key = `raw-corrected-original-${++sequence}`;
      const first = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthA)
        .send({ qrToken: token, eventKey: key })
        .expect(201);
      await request(httpServer(appA))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/punch-events/${first.body.data.eventId as string}/${correction}`,
        )
        .set('Authorization', managerAuthA)
        .send({ operationKey: `raw-correction-${++sequence}`, reason: '更正现场签到' })
        .expect(201);
      const before = await prismaA.attendancePunchEvent.count({
        where: { activityId: scenario.activityId },
      });
      const replay = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthA)
        .send({ qrToken: token, eventKey: key });
      expectBizError(replay, BizCode.ATTENDANCE_PUNCH_EVENT_ALREADY_VOIDED);
      expect(
        await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
      ).toBe(before);
    },
  );

  it('resolves a short QR only for an eligible member, without recording a punch or leaking failures', async () => {
    const scenario = await createScenario();
    const token = await registerAndIssue(scenario);
    const good = shortLinkFor(token, Date.now() + 60_000);
    const resolve = (qrToken: string, auth?: string) => {
      const req = request(httpServer(appA)).post('/api/app/v1/my/attendance/qr-reference/resolve');
      if (auth) req.set('Authorization', auth);
      return req.send({ qrToken });
    };
    expect((await resolve(good)).status).toBe(401);
    const result = await resolve(good, applicantAuthA);
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({
      activityId: scenario.activityId,
      sessionId: scenario.sessionId,
      actionCode: 'check_in',
    });
    const errors = await Promise.all([
      resolve(good, otherApplicantAuthA),
      resolve(good + 'x', applicantAuthA),
      resolve(shortLinkFor(token, Date.now() - 1000), applicantAuthA),
    ]);
    for (const error of errors) expectBizError(error, BizCode.ATTENDANCE_QR_NOT_FOUND);
    expect(
      await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(0);
    // A valid short checkout reference must not create attendance without an open segment.
    const earlyCheckoutToken = await issueToken(scenario, 'check-out');
    const earlyCheckoutLink = shortLinkFor(earlyCheckoutToken, Date.now() + 60_000);
    expect((await resolve(earlyCheckoutLink, applicantAuthA)).body.data.actionCode).toBe(
      'check_out',
    );
    expectBizError(
      await request(httpServer(appA))
        .post(punchPath(scenario).replace(/check-in$/, 'check-out'))
        .set('Authorization', applicantAuthA)
        .send({ qrToken: earlyCheckoutLink, eventKey: 'short-qr-no-open-segment' }),
      BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT,
    );
    expect(
      await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(0);
    const punch = await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: good, eventKey: 'short-qr-self-punch' });
    expect(punch.status).toBe(201);
    const duplicate = await request(httpServer(appB))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthB)
      .send({ qrToken: good, eventKey: 'short-qr-self-punch-again' })
      .expect(201);
    expect(duplicate.body.data.eventId).toBe(punch.body.data.eventId);
    expect(
      await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(1);
    await prismaA.activitySession.update({
      where: { id: scenario.sessionId },
      data: { checkOutCloseAt: new Date(Date.now() + 60 * 60_000) },
    });
    const checkoutToken = await issueToken(scenario, 'check-out');
    try {
      freezeSystemTime(new Date(Date.now() + 31 * 60_000));
      const refreshedAuth = (await loginAs(appA, applicantUsername)).authHeader;
      const checkoutLink = shortLinkFor(checkoutToken, Date.now() + 60_000);
      const checkoutResolved = await resolve(checkoutLink, refreshedAuth);
      expect(checkoutResolved.body.data).toEqual({
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        actionCode: 'check_out',
      });
      await request(httpServer(appA))
        .post(punchPath(scenario).replace(/check-in$/, 'check-out'))
        .set('Authorization', refreshedAuth)
        .send({ qrToken: checkoutLink, eventKey: 'short-qr-self-checkout' })
        .expect(201);
    } finally {
      restoreSystemTime();
    }
    const credential = await prismaA.attendanceQrCredential.findFirstOrThrow({
      where: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        actionCode: 'check_in',
      },
      select: { id: true },
    });
    await request(httpServer(appA))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/qr-credentials/${credential.id}/revoke`,
      )
      .set('Authorization', managerAuthA)
      .send({ operationKey: `short-revoke-${++sequence}`, reason: '短码撤销验证' })
      .expect(200);
    expectBizError(await resolve(good, applicantAuthA), BizCode.ATTENDANCE_QR_NOT_FOUND);
  });

  it.each(['void', 'replace'] as const)(
    'does not replay a %s short-QR punch',
    async (correction) => {
      const scenario = await createScenario();
      const token = await registerAndIssue(scenario);
      const shortLink = shortLinkFor(token, Date.now() + 60_000);
      const first = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthA)
        .send({ qrToken: shortLink, eventKey: `short-original-${++sequence}` })
        .expect(201);
      await request(httpServer(appA))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/punch-events/${first.body.data.eventId as string}/${correction}`,
        )
        .set('Authorization', managerAuthA)
        .send({ operationKey: `short-void-${++sequence}`, reason: '更正现场签到' })
        .expect(201);
      const replay = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthA)
        .send({ qrToken: shortLink, eventKey: `short-repeat-${++sequence}` });
      expectBizError(replay, BizCode.ATTENDANCE_PUNCH_EVENT_ALREADY_VOIDED);
      if (correction === 'void') {
        const newToken = await issueToken(scenario, 'check-in');
        const retried = await request(httpServer(appA))
          .post(punchPath(scenario))
          .set('Authorization', applicantAuthA)
          .send({
            qrToken: shortLinkFor(newToken, Date.now() + 60_000),
            eventKey: `short-new-${++sequence}`,
          })
          .expect(201);
        expect(retried.body.data.eventId).not.toBe(first.body.data.eventId);
      }
      expect(
        await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
      ).toBe(correction === 'void' ? 3 : 2);
    },
  );

  it('rejects anonymous, wrong participant, cross-session, wrong action, stale, and tampered links', async () => {
    const scenario = await createScenario();
    const other = await createScenario();
    const token = await registerAndIssue(scenario);
    const checkOutToken = await issueToken(scenario, 'check-out');
    const good = linkFor(token, Date.now() + 60_000);
    const post = (path: string, qrToken: string, auth?: string) => {
      const req = request(httpServer(appA)).post(path);
      if (auth) req.set('Authorization', auth);
      return req.send({ qrToken, eventKey: 'link-negative-test' });
    };
    const ownPath = punchPath(scenario);
    expect((await post(ownPath, good)).status).toBe(401);
    const cases = [
      [ownPath, good, otherApplicantAuthA, BizCode.ATTENDANCE_REGISTRATION_INVALID],
      [
        punchPath({ ...scenario, sessionId: other.sessionId }),
        good,
        applicantAuthA,
        BizCode.ATTENDANCE_QR_NOT_FOUND,
      ],
      [
        ownPath.replace(/check-in$/, 'check-out'),
        good,
        applicantAuthA,
        BizCode.ATTENDANCE_QR_ACTION_MISMATCH,
      ],
      [
        ownPath.replace(/check-in$/, 'check-out'),
        linkFor(checkOutToken, Date.now() + 60_000),
        applicantAuthA,
        BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT,
      ],
      [ownPath, linkFor(token, Date.now() - 1), applicantAuthA, BizCode.ATTENDANCE_QR_NOT_FOUND],
      [ownPath, good + 'x', applicantAuthA, BizCode.ATTENDANCE_QR_NOT_FOUND],
      [ownPath, good.replace('#v1.', '#v2.'), applicantAuthA, BizCode.ATTENDANCE_QR_NOT_FOUND],
    ] as const;
    for (const [path, value, auth, code] of cases) {
      expectBizError(await post(path, value, auth), code);
    }
    await prismaA.activitySession.update({
      where: { id: scenario.sessionId },
      data: { locationRequired: true, radiusMeters: 100, longitude: 114.05, latitude: 22.55 },
    });
    expectBizError(
      await post(ownPath, good, applicantAuthA),
      BizCode.ATTENDANCE_PUNCH_LOCATION_REQUIRED,
    );
    expect(
      await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(0);
  });

  it('allows only one write across two instances even with new links and request keys', async () => {
    const scenario = await createScenario();
    const token = await registerAndIssue(scenario);
    const expiry = Date.now() + 60_000;
    const [left, right] = await Promise.all([
      request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthA)
        .send({ qrToken: linkFor(token, expiry), eventKey: 'link-client-a' }),
      request(httpServer(appB))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthB)
        .send({ qrToken: linkFor(token, expiry + 1), eventKey: 'link-client-b' }),
    ]);
    expect(left.status).toBe(201);
    expect(right.status).toBe(201);
    expect(right.body.data).toEqual(left.body.data);
    expect(
      await prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(1);
  });

  it('proves two Nest apps hold independent PostgreSQL connections', async () => {
    expect(appA.getHttpServer()).not.toBe(appB.getHttpServer());
    expect(prismaA).not.toBe(prismaB);
    const [[a], [b]] = await Promise.all([
      prismaA.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
      prismaB.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
    ]);
    expect(a?.pid).toBeDefined();
    expect(b?.pid).toBeDefined();
    expect(a?.pid).not.toBe(b?.pid);
  });

  it('serializes exact same-key replay and rejects a changed request under the global event key', async () => {
    const scenario = await createScenario();
    const token = await registerAndIssue(scenario);
    const payload = { qrToken: token, eventKey: `batch5-concurrency-replay-${++sequence}` };
    const [left, right] = await Promise.all([
      request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthA)
        .send(payload),
      request(httpServer(appB))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthB)
        .send(payload),
    ]);
    expect(left.status).toBe(201);
    expect(right.status).toBe(201);
    expect(right.body).toEqual(left.body);
    const remainingNinetyEightReplays = await Promise.all(
      Array.from({ length: 98 }, (_, index) =>
        request(httpServer(index % 2 === 0 ? appA : appB))
          .post(punchPath(scenario))
          .set('Authorization', index % 2 === 0 ? applicantAuthA : applicantAuthB)
          .send(payload),
      ),
    );
    expect(remainingNinetyEightReplays).toHaveLength(98);
    for (const replay of remainingNinetyEightReplays) {
      expect(replay.status).toBe(201);
      expect(replay.body).toEqual(left.body);
    }
    await expect(
      prismaA.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(1);
    await expect(
      prismaA.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: { evidenceRevision: true },
      }),
    ).resolves.toEqual({ evidenceRevision: 1 });

    const changed = await request(httpServer(appB))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthB)
      .send({ ...payload, longitude: 116.397128, latitude: 39.916527, accuracy: 10 });
    expectBizError(changed, BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
    await expect(
      prismaB.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(1);
  });

  it('serializes distinct keys to one open segment and makes QR revoke race resolve to zero or one append', async () => {
    const distinctScenario = await createScenario();
    const distinctToken = await registerAndIssue(distinctScenario);
    const [left, right] = await Promise.all([
      request(httpServer(appA))
        .post(punchPath(distinctScenario))
        .set('Authorization', applicantAuthA)
        .send({
          qrToken: distinctToken,
          eventKey: `batch5-concurrency-distinct-left-${++sequence}`,
        }),
      request(httpServer(appB))
        .post(punchPath(distinctScenario))
        .set('Authorization', applicantAuthB)
        .send({
          qrToken: distinctToken,
          eventKey: `batch5-concurrency-distinct-right-${++sequence}`,
        }),
    ]);
    expect([left.status, right.status].sort()).toEqual([
      201,
      BizCode.ATTENDANCE_PUNCH_OPEN_SEGMENT_EXISTS.httpStatus,
    ]);
    const rejected = left.status === 201 ? right : left;
    expectBizError(rejected, BizCode.ATTENDANCE_PUNCH_OPEN_SEGMENT_EXISTS);
    await expect(
      prismaA.attendancePunchEvent.count({ where: { activityId: distinctScenario.activityId } }),
    ).resolves.toBe(1);

    const raceScenario = await createScenario();
    const raceToken = await registerAndIssue(raceScenario);
    const credential = await prismaA.attendanceQrCredential.findFirstOrThrow({
      where: {
        activityId: raceScenario.activityId,
        sessionId: raceScenario.sessionId,
        actionCode: 'check_in',
      },
      select: { id: true },
    });
    const [punch, revoked] = await Promise.all([
      request(httpServer(appA))
        .post(punchPath(raceScenario))
        .set('Authorization', applicantAuthA)
        .send({
          qrToken: raceToken,
          eventKey: `batch5-concurrency-revoke-race-punch-${++sequence}`,
        }),
      request(httpServer(appB))
        .post(
          `/api/app/v1/my/managed-activities/${raceScenario.activityId}` +
            `/qr-credentials/${credential.id}/revoke`,
        )
        .set('Authorization', managerAuthB)
        .send({
          operationKey: `batch5-concurrency-revoke-race-${++sequence}`,
          reason: '并发作废验证',
        }),
    ]);
    expect(revoked.status).toBe(200);
    const revokedLink = await request(httpServer(appA))
      .post(punchPath(raceScenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: linkFor(raceToken, Date.now() + 60_000), eventKey: 'after-revoke-link' });
    expectBizError(revokedLink, BizCode.ATTENDANCE_QR_REVOKED);
    if (punch.status === 201) {
      expect(punch.body.data).toMatchObject({
        eventTypeCode: 'check_in',
        segmentStatusCode: 'open',
      });
    } else {
      expectBizError(punch, BizCode.ATTENDANCE_QR_REVOKED);
    }
    const [eventCount, revokedCredential] = await Promise.all([
      prismaB.attendancePunchEvent.count({ where: { activityId: raceScenario.activityId } }),
      prismaB.attendanceQrCredential.findUniqueOrThrow({
        where: { id: credential.id },
        select: { statusCode: true },
      }),
    ]);
    expect(eventCount).toBe(punch.status === 201 ? 1 : 0);
    expect(revokedCredential.statusCode).toBe('revoked');
  });

  it('rechecks attendance responsibility after waiting for the activity lock on historical replay', async () => {
    const scenario = await createScenario();
    const qrToken = await registerAndIssue(scenario);
    await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken, eventKey: `old-arrival-${++sequence}` })
      .expect(201);
    const identity = await prismaA.activityParticipationIdentity.findFirstOrThrow({
      where: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        memberId: applicantMemberId,
      },
    });
    const payload = {
      participationIdentityId: identity.id,
      eventKey: `old-close-${++sequence}`,
      reason: '旧操作回执核验',
    };
    await seedHistoricalEarlyClose(appA, managerUserId, managerMemberId, payload);
    const replay = () =>
      request(httpServer(appB))
        .post(
          `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}/early-departure-close`,
        )
        .set('Authorization', managerAuthB)
        .send(payload);
    const old = (await replay().expect(201)).body.data;
    expect((await replay().expect(201)).body.data).toEqual(old);
    const before = await prismaA.activityEvidenceState.findUniqueOrThrow({
      where: { activityId: scenario.activityId },
    });
    let pending!: Promise<Awaited<ReturnType<typeof replay>>>;
    await prismaA.$transaction(
      async (tx) => {
        const [lock] = await tx.$queryRaw<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid FROM "Activity" WHERE "id"=${scenario.activityId} FOR UPDATE`;
        pending = replay().then((response) => response);
        await waitForLockWaiter(lock.pid);
        const ended = await tx.activityResponsibilityAssignment.updateMany({
          where: { activityId: scenario.activityId, memberId: managerMemberId, status: 'active' },
          data: { status: 'ended', endedAt: new Date(), endedByUserId: managerUserId },
        });
        expect(ended.count).toBe(1);
      },
      { timeout: 15000 },
    );
    expectBizError(await pending, BizCode.RBAC_FORBIDDEN);
    expect(
      await prismaA.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
      }),
    ).toEqual(before);
    expect(
      await prismaA.attendancePunchEvent.count({ where: { participationIdentityId: identity.id } }),
    ).toBe(2);
  });

  it('rejects same event key when a valid request changes person, activity, action or source', async () => {
    const scenario = await createScenario();
    const checkInToken = await registerAndIssue(scenario);
    const checkOutToken = await issueToken(scenario, 'check-out');
    const eventKey = `batch5-concurrency-hash-shape-${++sequence}`;
    const created = await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: checkInToken, eventKey });
    expect(created.status).toBe(201);

    await register(scenario, otherApplicantAuthA);
    const changedPerson = await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', otherApplicantAuthA)
      .send({ qrToken: checkInToken, eventKey });
    expectBizError(changedPerson, BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);

    const changedAction = await request(httpServer(appB))
      .post(
        `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/punches/check-out`,
      )
      .set('Authorization', applicantAuthB)
      .send({ qrToken: checkOutToken, eventKey });
    expectBizError(changedAction, BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);

    const identity = await prismaA.activityParticipationIdentity.findFirstOrThrow({
      where: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        memberId: applicantMemberId,
      },
      select: { id: true },
    });
    const changedSource = await request(httpServer(appB))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite/sessions/${scenario.sessionId}` +
          '/early-departure-close',
      )
      .set('Authorization', managerAuthB)
      .send({ participationIdentityId: identity.id, eventKey, reason: '来源冲突验证' });
    expectBizError(changedSource, BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);

    const otherScenario = await createScenario();
    const otherToken = await registerAndIssue(otherScenario);
    const changedActivity = await request(httpServer(appA))
      .post(punchPath(otherScenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: otherToken, eventKey });
    expectBizError(changedActivity, BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);

    await expect(prismaB.attendancePunchEvent.count({ where: { eventKey } })).resolves.toBe(1);
  });

  it('red-first: activity cancellation waits behind the first punch and must not cancel once the punch commits', async () => {
    // 签到按应用时钟到达场次开始，取消按数据库时钟仍在开场前。
    // 只有锁后读到已提交的签到才能拦住取消，不能靠超时碰巧拒绝。
    const scenario = await createScenario({ startOffsetMinutes: 1 });
    const token = await registerAndIssue(scenario);
    const session = await prismaA.activitySession.findUniqueOrThrow({
      where: { id: scenario.sessionId },
      select: { startAt: true },
    });
    const audit = appA.get(AttendancePunchAuditRecorder);
    const originalLogPunch = audit.logPunch.bind(audit);
    let releasePunch!: () => void;
    let punchReached!: () => void;
    const releasePunchPromise = new Promise<void>((resolve) => {
      releasePunch = resolve;
    });
    const punchReachedPromise = new Promise<void>((resolve) => {
      punchReached = resolve;
    });
    const logSpy = jest.spyOn(audit, 'logPunch').mockImplementation(async (args) => {
      punchReached();
      await releasePunchPromise;
      return originalLogPunch(args);
    });

    try {
      freezeSystemTime(session.startAt);
      const punch = request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', applicantAuthA)
        .send({ qrToken: token, eventKey: `batch5-cancel-race-punch-${++sequence}` })
        .then((response) => response);
      await Promise.race([
        punchReachedPromise,
        punch.then((response) => {
          throw new Error(
            `check-in ended before the audit barrier: ${response.status} business ${response.body.code}`,
          );
        }),
      ]);
      restoreSystemTime();
      const cancel = request(httpServer(appB))
        .post(`/api/app/v1/my/managed-activities/${scenario.activityId}/cancel`)
        .set('Authorization', managerAuthB)
        .send({
          reason: '与第一条现场签到并发取消',
          strongConfirmed: true,
          operationKey: `batch5-cancel-race-cancel-${++sequence}`,
        })
        .then((response) => response);
      await waitForLockWaiter();
      releasePunch();
      const [punchResponse, cancelResponse] = await Promise.all([punch, cancel]);
      expect(punchResponse.status).toBe(201);
      expectBizError(cancelResponse, BizCode.ACTIVITY_STATUS_INVALID);
      await expect(
        prismaA.activity.findUniqueOrThrow({
          where: { id: scenario.activityId },
          select: { statusCode: true },
        }),
      ).resolves.toEqual({ statusCode: 'published' });
    } finally {
      restoreSystemTime();
      logSpy.mockRestore();
      releasePunch();
    }
  });

  it('rejects the Admin cancellation path when a real effective punch exists', async () => {
    const scenario = await createScenario();
    const token = await registerAndIssue(scenario);
    const punched = await request(httpServer(appA))
      .post(punchPath(scenario))
      .set('Authorization', applicantAuthA)
      .send({ qrToken: token, eventKey: `batch5-admin-cancel-after-punch-${++sequence}` });
    expect(punched.status).toBe(201);

    const cancelled = await request(httpServer(appB))
      .patch(`/api/admin/v1/activities/${scenario.activityId}/cancel`)
      .set('Authorization', adminAuthB)
      .send({ cancelReason: '现场事实不可覆盖' });
    expectBizError(cancelled, BizCode.ACTIVITY_STATUS_INVALID);
    await expect(
      prismaA.activity.findUniqueOrThrow({
        where: { id: scenario.activityId },
        select: { statusCode: true },
      }),
    ).resolves.toEqual({ statusCode: 'published' });
  });

  it('serializes settlement submission behind the final legal QR checkout', async () => {
    freezeSystemTime(new Date('2099-12-16T08:00:00.000Z'));
    try {
      const [freshApplicantAuth, freshManagerAuth, freshSubmitterAuth] = await Promise.all([
        loginAs(appA, applicantUsername).then(({ authHeader }) => authHeader),
        loginAs(appA, managerUsername).then(({ authHeader }) => authHeader),
        loginAs(appB, managerUsername).then(({ authHeader }) => authHeader),
      ]);
      const scenario = await createScenario();
      const endAt = new Date('2099-12-16T08:30:00.000Z');
      await prismaA.$transaction([
        prismaA.activity.update({ where: { id: scenario.activityId }, data: { endAt } }),
        prismaA.activitySession.update({ where: { id: scenario.sessionId }, data: { endAt } }),
      ]);
      await register(scenario, freshApplicantAuth);
      const [checkInToken, checkOutToken] = await Promise.all([
        issueToken(scenario, 'check-in', freshManagerAuth),
        issueToken(scenario, 'check-out', freshManagerAuth),
      ]);
      const checkIn = await request(httpServer(appA))
        .post(punchPath(scenario))
        .set('Authorization', freshApplicantAuth)
        .send({ qrToken: checkInToken, eventKey: `batch5-submit-race-in-${++sequence}` });
      expect(checkIn.status).toBe(201);

      // 这份草稿代表签退提交前读到的旧封场快照；真正的对抗面是下面两条 HTTP
      // 命令争夺同一 Activity 锁后，签退能否让提交重新发现 evidence revision 已前进。
      const [activity, evidenceState, identity] = await Promise.all([
        prismaA.activity.findUniqueOrThrow({
          where: { id: scenario.activityId },
          select: { workflowRevision: true },
        }),
        prismaA.activityEvidenceState.findUniqueOrThrow({
          where: { activityId: scenario.activityId },
          select: { evidenceRevision: true, populationRevision: true },
        }),
        prismaA.activityParticipationIdentity.findFirstOrThrow({
          where: {
            activityId: scenario.activityId,
            sessionId: scenario.sessionId,
            memberId: applicantMemberId,
          },
          select: { id: true },
        }),
      ]);
      const seal = await prismaA.evidenceSeal.create({
        data: {
          activityId: scenario.activityId,
          sealRevision: 1,
          evidenceRevision: evidenceState.evidenceRevision,
          populationRevision: evidenceState.populationRevision,
          workflowRevision: activity.workflowRevision,
          allWindowsClosedAt: new Date('2099-12-16T08:00:00.000Z'),
          openSegmentCount: 0,
          manualReviewPendingCount: 0,
          populationCountDistinct: 1,
          populationCountBySession: { [scenario.sessionId]: 1 },
          contentHash: `batch5-submit-race-seal-${sequence}`,
          statusCode: 'active',
          sealedByUserId: managerUserId,
          sealedAt: new Date('2099-12-16T08:00:00.000Z'),
        },
        select: { id: true },
      });
      const run = await prismaA.attendanceSettlementRun.create({
        data: {
          activityId: scenario.activityId,
          statusCode: 'drafting',
          currentDraftVersion: 1,
        },
        select: { id: true },
      });
      const draft = await prismaA.attendanceSettlementVersion.create({
        data: {
          settlementRunId: run.id,
          version: 1,
          evidenceSealId: seal.id,
          evidenceRevision: evidenceState.evidenceRevision,
          populationRevision: evidenceState.populationRevision,
          workflowRevision: activity.workflowRevision,
          contentHash: `batch5-submit-race-draft-${sequence}`,
          personCount: 1,
          sessionParticipationCount: 1,
          serviceSegmentCount: 1,
          createdByUserId: managerUserId,
          statusCode: 'draft',
        },
        select: { id: true },
      });
      await prismaA.participantSettlementResultRevision.create({
        data: {
          settlementVersionId: draft.id,
          participationIdentityId: identity.id,
          revision: 0,
          resultCode: 'present',
          lateFlag: false,
          earlyLeaveFlag: false,
          recognizedServiceHours: 0.5,
          recognizedContributionPoints: 0,
          calculatedServiceHours: 0.5,
          calculatedContributionPoints: 0,
          statusCode: 'draft',
        },
      });

      freezeSystemTime(endAt);
      const audit = appA.get(AttendancePunchAuditRecorder);
      const originalLogPunch = audit.logPunch.bind(audit);
      let releaseCheckout!: () => void;
      let checkoutReached!: () => void;
      const releaseCheckoutPromise = new Promise<void>((resolve) => {
        releaseCheckout = resolve;
      });
      const checkoutReachedPromise = new Promise<void>((resolve) => {
        checkoutReached = resolve;
      });
      const logSpy = jest.spyOn(audit, 'logPunch').mockImplementation(async (args) => {
        checkoutReached();
        await releaseCheckoutPromise;
        return originalLogPunch(args);
      });

      try {
        const checkout = request(httpServer(appA))
          .post(
            `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/punches/check-out`,
          )
          .set('Authorization', freshApplicantAuth)
          .send({ qrToken: checkOutToken, eventKey: `batch5-submit-race-out-${++sequence}` })
          .then((response) => response);
        await Promise.race([
          checkoutReachedPromise,
          checkout.then((response) => {
            throw new Error(
              `check-out ended before the audit barrier: ${response.status} business ${response.body.code}`,
            );
          }),
        ]);
        const submit = request(httpServer(appB))
          .post(`/api/app/v1/my/managed-activities/${scenario.activityId}/settlement/submit`)
          .set('Authorization', freshSubmitterAuth)
          .send({
            operationKey: `batch5-submit-race-submit-${++sequence}`,
            expectedDraftVersion: 1,
            evidenceSealId: seal.id,
            confirmation: true,
          })
          .then((response) => response);
        await waitForLockWaiter();
        releaseCheckout();
        const [checkoutResponse, submitResponse] = await Promise.all([checkout, submit]);
        expect(checkoutResponse.status).toBe(201);
        expectBizError(submitResponse, BizCode.SETTLEMENT_SUBMIT_EVIDENCE_SEAL_STALE);
        await expect(
          Promise.all([
            prismaA.attendancePunchEvent.findMany({
              where: { activityId: scenario.activityId },
              select: { eventTypeCode: true },
              orderBy: { createdAt: 'asc' },
            }),
            prismaA.attendanceSettlementRun.findUniqueOrThrow({
              where: { id: run.id },
              select: { statusCode: true, currentSubmittedVersion: true },
            }),
            prismaA.attendanceSettlementVersion.count({
              where: { settlementRunId: run.id, statusCode: 'submitted' },
            }),
          ]),
        ).resolves.toEqual([
          [{ eventTypeCode: 'check_in' }, { eventTypeCode: 'check_out' }],
          { statusCode: 'drafting', currentSubmittedVersion: null },
          0,
        ]);
      } finally {
        logSpy.mockRestore();
        releaseCheckout();
      }
    } finally {
      restoreSystemTime();
    }
  });
});
