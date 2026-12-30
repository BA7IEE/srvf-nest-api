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
import { signAttendanceQrToken } from '../../src/modules/attendances/attendance-qr-token';
import { expectBizError } from '../helpers/biz-code.assert';
import { loginAs } from '../fixtures/auth.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

const FUTURE_START = new Date('2099-12-15T08:00:00.000Z');
const FUTURE_END = new Date('2099-12-15T12:00:00.000Z');

describe('activity batch5 punch runtime', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let managerAuth: string;
  let managerUsername: string;
  let managerMemberId: string;
  let managerUserId: string;
  let applicantAuth: string;
  let applicantUsername: string;
  let applicantMemberId: string;
  let activityOwnerRoleId: string;
  let sequence = 0;
  const landing = 'https://app.srvf.team/h5/srvfapp/#/attendance/scan';
  const previousLanding = process.env.ATTENDANCE_QR_LANDING_URL;

  beforeAll(async () => {
    // 第 7 批第 ③ 刀 —— 活动 v1.1 单一 cutover gate(合同 §16.2)。本 spec 驱动的是
    // **结算真相链**(打卡 / 封场 / 结算 / 账本 / 关账 / 更正),那条链按定义只在闸开时存在;
    // 闸关(默认 = 今天的行为)时这些写入口一律回 20153。故此处显式置真,
    // **断言一字未改** —— 改的只是这个 spec 声明自己跑在哪一侧闸。
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    process.env.ATTENDANCE_QR_LANDING_URL = landing;
    jest.setTimeout(90_000);
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    activityOwnerRoleId = (await seedActivityResponsibilitySystemRoles(app))['activity-owner'];

    const [manager, applicant] = await Promise.all([
      createTestUser(app, { username: 'batch5-punch-manager', role: Role.USER }),
      createTestUser(app, { username: 'batch5-punch-applicant', role: Role.USER }),
    ]);
    const [member, applicantMember] = await Promise.all([
      prisma.member.create({
        data: {
          memberNo: 'B5-PUNCH-MANAGER',
          ...memberIdentityData('Batch5 Punch Manager'),
          gradeCode: 'L1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
      prisma.member.create({
        data: {
          memberNo: 'B5-PUNCH-APPLICANT',
          ...memberIdentityData('Batch5 Punch Applicant'),
          gradeCode: 'level-1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
    ]);
    managerMemberId = member.id;
    managerUserId = manager.id;
    applicantMemberId = applicantMember.id;
    managerUsername = manager.username;
    applicantUsername = applicant.username;
    await Promise.all([
      prisma.user.update({ where: { id: manager.id }, data: { memberId: member.id } }),
      prisma.user.update({ where: { id: applicant.id }, data: { memberId: applicantMember.id } }),
    ]);
    managerAuth = (await loginAs(app, manager.username)).authHeader;
    applicantAuth = (await loginAs(app, applicant.username)).authHeader;
  });

  afterAll(async () => {
    delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    if (previousLanding === undefined) delete process.env.ATTENDANCE_QR_LANDING_URL;
    else process.env.ATTENDANCE_QR_LANDING_URL = previousLanding;
    await app.close();
  });

  afterEach(() => {
    restoreSystemTime();
  });

  async function createScenario(input?: {
    locationRequired?: boolean;
    longitude?: number | null;
    latitude?: number | null;
    radiusMeters?: number | null;
  }): Promise<{ activityId: string; sessionId: string; positionId: string }> {
    const index = ++sequence;
    const organization = await prisma.organization.create({
      data: { name: `Batch5 Punch Team ${index}`, nodeTypeCode: 'batch5-punch-team' },
      select: { id: true },
    });
    const activity = await prisma.activity.create({
      data: {
        title: `Batch5 Punch Activity ${index}`,
        activityTypeCode: 'training',
        organizationId: organization.id,
        startAt: FUTURE_START,
        endAt: FUTURE_END,
        location: 'Batch5 Punch Field',
        statusCode: 'published',
        publishedAt: new Date(),
        capacity: 1,
        isPublicRegistration: true,
        allocationModeCode: 'first_come',
        registrationDeadline: new Date('2099-12-14T23:59:59.000Z'),
      },
      select: { id: true },
    });
    const session = await prisma.activitySession.create({
      data: {
        activityId: activity.id,
        code: `batch5-punch-session-${index}`,
        name: `Batch5 Punch Session ${index}`,
        startAt: FUTURE_START,
        endAt: FUTURE_END,
        locationText: 'Batch5 Punch Field',
        capacity: 1,
        checkInOpenAt: new Date(FUTURE_START.getTime() - 30 * 60_000),
        checkInCloseAt: new Date(FUTURE_START.getTime() + 30 * 60_000),
        // Keep deliberately permissive legacy columns to exercise the activity time guard.
        checkOutOpenAt: FUTURE_START,
        checkOutCloseAt: new Date(FUTURE_END.getTime() + 30 * 60_000),
        longitude: input?.longitude ?? null,
        latitude: input?.latitude ?? null,
        locationRequired: input?.locationRequired ?? false,
        radiusMeters: input?.radiusMeters ?? null,
        accuracyWarningMeters: 100,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
      select: { id: true },
    });
    const position = await prisma.activitySessionPosition.create({
      data: {
        activityId: activity.id,
        sessionId: session.id,
        code: `batch5-punch-position-${index}`,
        name: `Batch5 Punch Position ${index}`,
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
        note: `batch5 punch fixture ${index}`,
      },
    });
    return { activityId: activity.id, sessionId: session.id, positionId: position.id };
  }

  const qrIssuePath = (
    scenario: { activityId: string; sessionId: string },
    action: 'check-in' | 'check-out',
  ) =>
    `/api/app/v1/my/managed-activities/${scenario.activityId}/sessions/${scenario.sessionId}` +
    `/qr-credentials/${action}/issue`;

  const selfPunchPath = (
    scenario: { activityId: string; sessionId: string },
    action: 'check-in' | 'check-out',
  ) =>
    `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/punches/${action}`;

  const onsitePath = (scenario: { activityId: string }) =>
    `/api/app/v1/my/managed-activities/${scenario.activityId}/onsite`;

  async function submitApplicant(scenario: {
    activityId: string;
    sessionId: string;
    positionId: string;
  }) {
    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/activities/${scenario.activityId}/registrations`)
      .set('Authorization', applicantAuth)
      .send({
        operationKey: `batch5-punch-register-${++sequence}`,
        formVersion: null,
        answers: [],
        preferences: [{ sessionId: scenario.sessionId, positionIds: [scenario.positionId] }],
      });
    expect(submitted.status).toBe(201);
    return submitted;
  }

  async function issueCredential(
    scenario: { activityId: string; sessionId: string },
    action: 'check-in' | 'check-out',
    operationKey: string,
    auth = managerAuth,
  ) {
    const issued = await request(httpServer(app))
      .post(qrIssuePath(scenario, action))
      .set('Authorization', auth)
      .send({ operationKey });
    expect(issued.status).toBe(201);
    return issued;
  }

  async function tokenForCredential(credentialId: string): Promise<string> {
    const credential = await prisma.attendanceQrCredential.findUniqueOrThrow({
      where: { id: credentialId },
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
    const config = app.get(ConfigService).get<JwtConfig>('jwt');
    if (
      !config ||
      (credential.actionCode !== 'check_in' && credential.actionCode !== 'check_out')
    ) {
      throw new Error('B5 test credential cannot be signed');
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

  async function participationIdentityIdFor(scenario: { activityId: string; sessionId: string }) {
    const identity = await prisma.activityParticipationIdentity.findFirstOrThrow({
      where: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        memberId: applicantMemberId,
      },
      select: { id: true },
    });
    return identity.id;
  }

  it('red-first: issues a managed check-in QR credential through the production HTTP route', async () => {
    const scenario = await createScenario();

    const issued = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/sessions/${scenario.sessionId}` +
          '/qr-credentials/check-in/issue',
      )
      .set('Authorization', managerAuth)
      .send({ operationKey: 'batch5-punch-issue-check-in-0001' });

    expect(issued.status).toBe(201);
    expect(issued.body.data).toEqual(
      expect.objectContaining({
        actionCode: 'check_in',
        credentialVersion: 1,
        statusCode: 'active',
      }),
    );
    expect(JSON.stringify(issued.body.data)).not.toContain('token');
  });

  it('rejects QR action, activity, session and time-window mismatches with zero punch writes', async () => {
    const scenario = await createScenario();
    const otherScenario = await createScenario();
    await submitApplicant(scenario);
    const issued = await issueCredential(
      scenario,
      'check-in',
      `batch5-mismatch-issue-${++sequence}`,
    );
    const token = await tokenForCredential(issued.body.data.credentialId as string);

    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    const freshApplicantAuth = (await loginAs(app, applicantUsername)).authHeader;
    const wrongAction = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-out'))
      .set('Authorization', freshApplicantAuth)
      .send({ qrToken: token, eventKey: `batch5-mismatch-action-${++sequence}` });
    expectBizError(wrongAction, BizCode.ATTENDANCE_QR_ACTION_MISMATCH);

    const wrongSession = await request(httpServer(app))
      .post(
        `/api/app/v1/activities/${scenario.activityId}/sessions/${otherScenario.sessionId}/punches/check-in`,
      )
      .set('Authorization', freshApplicantAuth)
      .send({ qrToken: token, eventKey: `batch5-mismatch-session-${++sequence}` });
    expectBizError(wrongSession, BizCode.ATTENDANCE_QR_NOT_FOUND);

    const wrongActivity = await request(httpServer(app))
      .post(selfPunchPath(otherScenario, 'check-in'))
      .set('Authorization', freshApplicantAuth)
      .send({ qrToken: token, eventKey: `batch5-mismatch-activity-${++sequence}` });
    expectBizError(wrongActivity, BizCode.ATTENDANCE_QR_NOT_FOUND);

    expect(issued.body.data).toMatchObject({
      validFrom: FUTURE_START.toISOString(),
      validUntil: FUTURE_END.toISOString(),
    });
    freezeSystemTime(new Date('2099-12-15T07:45:00.000Z'));
    const outsideWindow = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: token, eventKey: `batch5-mismatch-window-${++sequence}` });
    expectBizError(outsideWindow, BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW);

    const [eventCount, evidence, otherEventCount] = await Promise.all([
      prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
      prisma.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: { evidenceRevision: true },
      }),
      prisma.attendancePunchEvent.count({ where: { activityId: otherScenario.activityId } }),
    ]);
    expect(eventCount).toBe(0);
    expect(evidence.evidenceRevision).toBe(0);
    expect(otherEventCount).toBe(0);
  });

  it('跨天活动按场次签发二维码和显示时间，旧码也不能在其他场次打卡', async () => {
    const scenario = await createScenario();
    const { activityId, sessionId } = scenario;
    const startAt = new Date('2099-12-15T15:30:00Z'); // 北京 23:30 到次日 00:30
    const endAt = new Date('2099-12-15T16:30:00Z');
    const nextDay = new Date('2099-12-16T02:00:00Z');
    await prisma.activity.update({ where: { id: activityId }, data: { endAt: nextDay } });
    await prisma.activitySession.update({ where: { id: sessionId }, data: { endAt: nextDay } });
    await submitApplicant(scenario);
    // 模拟历史上已签出的整场宽窗口码。调整场次后即使旧码仍有效，也要按本场重新判定。
    const issued = await issueCredential(scenario, 'check-in', 'batch5-wide-check-in');
    const oldToken = await tokenForCredential(issued.body.data.credentialId as string);
    await prisma.activitySession.update({ where: { id: sessionId }, data: { startAt, endAt } });
    await prisma.activitySession.create({
      data: {
        activityId,
        code: 'earlier',
        name: '第一场',
        locationText: '场地',
        startAt: FUTURE_START,
        endAt: FUTURE_END,
        checkInOpenAt: FUTURE_START,
        checkInCloseAt: FUTURE_END,
        checkOutOpenAt: FUTURE_START,
        checkOutCloseAt: FUTURE_END,
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
    });
    const exit = await issueCredential(scenario, 'check-out', 'batch5-session-out');
    const exitToken = await tokenForCredential(exit.body.data.credentialId as string);
    const list = await request(httpServer(app))
      .get(`${onsitePath(scenario)}/sessions`)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(list.body.data.items).toContainEqual(
      expect.objectContaining({
        sessionId,
        checkInOpenAt: startAt.toISOString(),
        checkInCloseAt: endAt.toISOString(),
        checkOutOpenAt: startAt.toISOString(),
        checkOutCloseAt: endAt.toISOString(),
      }),
    );
    const punch = (action: 'check-in' | 'check-out', qrToken: string, auth: string) =>
      request(httpServer(app))
        .post(selfPunchPath(scenario, action))
        .set('Authorization', auth)
        .send({ qrToken, eventKey: `batch5-session-${++sequence}` });
    freezeSystemTime(FUTURE_START);
    const early = (await loginAs(app, applicantUsername)).authHeader;
    expectBizError(
      await punch('check-in', oldToken, early),
      BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW,
    );
    expect(await prisma.attendancePunchEvent.count({ where: { activityId } })).toBe(0);
    const state = await request(httpServer(app))
      .get(`/api/app/v1/activities/${activityId}/sessions/${sessionId}/my-punch-state`)
      .set('Authorization', early)
      .expect(200);
    expect(state.body.data.actionAvailability).toMatchObject({
      status: 'not_started',
      opensAt: startAt.toISOString(),
      closesAt: endAt.toISOString(),
    });
    expect(exit.body.data).toMatchObject({
      validFrom: startAt.toISOString(),
      validUntil: endAt.toISOString(),
    });
    freezeSystemTime(startAt);
    const atStart = (await loginAs(app, applicantUsername)).authHeader;
    await punch('check-in', oldToken, atStart).expect(201);
    freezeSystemTime(endAt);
    const atEnd = (await loginAs(app, applicantUsername)).authHeader;
    freezeSystemTime(new Date(endAt.getTime() + 1));
    expectBizError(
      await punch('check-out', exitToken, atEnd),
      BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW,
    );
    freezeSystemTime(endAt);
    await punch('check-out', exitToken, atEnd).expect(201);
    const id = await participationIdentityIdFor(scenario);
    const closed = await prisma.participantServiceSegmentRevision.findFirstOrThrow({
      where: { participationIdentityId: id, statusCode: { not: 'superseded' } },
      select: { checkInAt: true, checkOutAt: true },
    });
    expect(closed).toEqual({ checkInAt: startAt, checkOutAt: endAt });
  });

  it('rejects checkout after the activity end even inside the old checkout period', async () => {
    const scenario = await createScenario();
    await submitApplicant(scenario);
    const [entry, exit] = await Promise.all([
      issueCredential(scenario, 'check-in', `batch5-activity-period-in-${++sequence}`),
      issueCredential(scenario, 'check-out', `batch5-activity-period-out-${++sequence}`),
    ]);
    const [entryToken, exitToken] = await Promise.all([
      tokenForCredential(entry.body.data.credentialId as string),
      tokenForCredential(exit.body.data.credentialId as string),
    ]);
    freezeSystemTime(FUTURE_START);
    await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: entryToken, eventKey: `batch5-period-entry-${++sequence}` })
      .expect(201);
    freezeSystemTime(new Date(FUTURE_END.getTime() + 60_000));
    expectBizError(
      await request(httpServer(app))
        .post(selfPunchPath(scenario, 'check-out'))
        .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
        .send({ qrToken: exitToken, eventKey: `batch5-period-exit-${++sequence}` }),
      BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW,
    );
    expect(
      await prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(1);
  });

  it('uses real registration, QR signing, the 29:59/30:00 boundary, and segment projection end to end', async () => {
    const scenario = await createScenario();
    await submitApplicant(scenario);
    const statePath = `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`;
    const before = await request(httpServer(app))
      .get(statePath)
      .set('Authorization', applicantAuth);
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({
      isPresent: false,
      attendanceStatus: 'not_checked_in',
      lastCheckInAt: null,
      lastCheckOutAt: null,
    });
    const [checkInIssued, checkOutIssued] = await Promise.all([
      issueCredential(scenario, 'check-in', `batch5-runtime-in-issue-${++sequence}`),
      issueCredential(scenario, 'check-out', `batch5-runtime-out-issue-${++sequence}`),
    ]);
    const [checkInToken, checkOutToken] = await Promise.all([
      tokenForCredential(checkInIssued.body.data.credentialId as string),
      tokenForCredential(checkOutIssued.body.data.credentialId as string),
    ]);

    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    const checkIn = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: checkInToken, eventKey: `batch5-runtime-check-in-${++sequence}` });
    expect(checkIn.status).toBe(201);
    expect(checkIn.body.data).toMatchObject({
      eventTypeCode: 'check_in',
      segmentStatusCode: 'open',
      nextAllowedAction: 'check_out',
      geoVerified: false,
    });
    expect(JSON.stringify(checkIn.body.data)).not.toContain('longitude');
    expect(JSON.stringify(checkIn.body.data)).not.toContain('latitude');

    const state = await request(httpServer(app))
      .get(
        `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`,
      )
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader);
    expect(state.status).toBe(200);
    expect(state.body.data).toMatchObject({
      isPresent: true,
      attendanceStatus: 'present',
      nextAllowedAction: 'check_out',
      lastCheckInAt: '2099-12-15T08:00:00.000Z',
      lastCheckOutAt: null,
    });

    freezeSystemTime(new Date('2099-12-15T08:29:59.000Z'));
    const tooSoon = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-out'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: checkOutToken, eventKey: `batch5-runtime-too-soon-${++sequence}` });
    expectBizError(tooSoon, BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED);
    await expect(
      prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(1);

    freezeSystemTime(new Date('2099-12-15T08:30:00.000Z'));
    const checkOut = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-out'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: checkOutToken, eventKey: `batch5-runtime-check-out-${++sequence}` });
    expect(checkOut.status).toBe(201);
    expect(checkOut.body.data).toMatchObject({
      eventTypeCode: 'check_out',
      segmentStatusCode: 'closed_valid',
      nextAllowedAction: 'check_in',
    });
    const [stateAfter, segments, evidence] = await Promise.all([
      request(httpServer(app))
        .get(
          `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`,
        )
        .set('Authorization', (await loginAs(app, applicantUsername)).authHeader),
      prisma.participantServiceSegmentRevision.findMany({
        where: { identity: { activityId: scenario.activityId, memberId: applicantMemberId } },
        select: { statusCode: true, resultCode: true, checkOutAt: true, serviceHours: true },
        orderBy: { revision: 'asc' },
      }),
      prisma.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: { evidenceRevision: true },
      }),
    ]);
    expect(stateAfter.body.data).toMatchObject({
      isPresent: false,
      attendanceStatus: 'checked_out',
      nextAllowedAction: 'check_in',
      lastCheckInAt: '2099-12-15T08:00:00.000Z',
      lastCheckOutAt: '2099-12-15T08:30:00.000Z',
    });
    expect(segments).toEqual([
      expect.objectContaining({ statusCode: 'superseded', resultCode: 'valid', checkOutAt: null }),
      expect.objectContaining({
        statusCode: 'draft',
        resultCode: 'valid',
        serviceHours: expect.anything(),
      }),
    ]);
    expect(String(segments[1].serviceHours)).toBe('0.5');
    expect(evidence.evidenceRevision).toBe(2);
  });

  it('projects the next action location rule from the current position or the open segment position', async () => {
    const scenario = await createScenario({ longitude: 114.1, latitude: 22.5 });
    await prisma.activitySessionPosition.update({
      where: { id: scenario.positionId },
      data: { locationRequired: true, radiusMeters: 100 },
    });
    await submitApplicant(scenario);
    const issued = await issueCredential(scenario, 'check-in', `location-issue-${++sequence}`);
    const token = await tokenForCredential(issued.body.data.credentialId as string);
    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    const auth = (await loginAs(app, applicantUsername)).authHeader;
    const statePath = `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`;
    const before = await request(httpServer(app)).get(statePath).set('Authorization', auth);
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({
      nextAllowedAction: 'check_in',
      locationRequired: true,
    });
    expect(JSON.stringify(before.body.data)).not.toMatch(
      /longitude|latitude|positionId|radiusMeters/,
    );
    const other = await request(httpServer(app))
      .get(statePath)
      .set('Authorization', (await loginAs(app, managerUsername)).authHeader);
    expectBizError(other, BizCode.ATTENDANCE_REGISTRATION_INVALID);

    const punch = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', auth)
      .send({
        qrToken: token,
        eventKey: `location-in-${++sequence}`,
        longitude: 114.1,
        latitude: 22.5,
      });
    expect(punch.status).toBe(201);
    const replacement = await prisma.activitySessionPosition.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessionId,
        code: `location-new-${++sequence}`,
        name: 'replacement',
        attendanceRoleCode: 'volunteer',
        locationRequired: false,
      },
    });
    const identityId = await participationIdentityIdFor(scenario);
    await prisma.activityParticipationIdentity.update({
      where: { id: identityId },
      data: { currentPositionId: replacement.id },
    });
    const afterChange = await request(httpServer(app)).get(statePath).set('Authorization', auth);
    expect(afterChange.status).toBe(200);
    expect(afterChange.body.data).toMatchObject({
      nextAllowedAction: 'check_out',
      locationRequired: true,
    });
    expect(JSON.stringify(afterChange.body.data)).not.toMatch(
      /longitude|latitude|positionId|radiusMeters/,
    );
  });

  it('renders protected SVG and applies the frozen required-location policy without leaking coordinates', async () => {
    const scenario = await createScenario({
      locationRequired: true,
      longitude: 116.397128,
      latitude: 39.916527,
      radiusMeters: 100,
    });
    await submitApplicant(scenario);
    const issued = await issueCredential(
      scenario,
      'check-in',
      `batch5-location-issue-${++sequence}`,
    );
    const credentialId = issued.body.data.credentialId as string;
    const token = await tokenForCredential(credentialId);

    const rendered = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${scenario.activityId}/qr-credentials/${credentialId}/render`,
      )
      .set('Authorization', managerAuth);
    expect(rendered.status).toBe(201);
    expect(rendered.headers['cache-control']).toBe('no-store');
    expect(rendered.headers['content-type']).toMatch(/^image\/svg\+xml/u);
    const renderedSvg = Buffer.isBuffer(rendered.body)
      ? rendered.body.toString('utf8')
      : (rendered.text ?? '');
    expect(renderedSvg).toContain('<svg');
    expect(renderedSvg).not.toContain(token);

    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    const freshApplicantAuth = (await loginAs(app, applicantUsername)).authHeader;
    const absent = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', freshApplicantAuth)
      .send({ qrToken: token, eventKey: `batch5-location-absent-${++sequence}` });
    expectBizError(absent, BizCode.ATTENDANCE_PUNCH_LOCATION_REQUIRED);

    const outOfRange = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', freshApplicantAuth)
      .send({
        qrToken: token,
        eventKey: `batch5-location-out-of-range-${++sequence}`,
        longitude: 116.407128,
        latitude: 39.916527,
        accuracy: 1,
      });
    expectBizError(outOfRange, BizCode.ATTENDANCE_PUNCH_LOCATION_OUT_OF_RANGE);
    await expect(
      prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).resolves.toBe(0);

    const accepted = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', freshApplicantAuth)
      .send({
        qrToken: token,
        eventKey: `batch5-location-exact-center-${++sequence}`,
        longitude: 116.397128,
        latitude: 39.916527,
        accuracy: 101,
      });
    expect(accepted.status).toBe(201);
    expect(accepted.body.data).toMatchObject({ geoVerified: true, lowAccuracy: true });
    expect(JSON.stringify(accepted.body.data)).not.toContain('longitude');
    expect(JSON.stringify(accepted.body.data)).not.toContain('latitude');
    await expect(
      prisma.attendancePunchEvent.findFirstOrThrow({
        where: { eventKey: `batch5-location-exact-center-${sequence}` },
        select: { geoVerified: true, lowAccuracy: true, longitude: true, latitude: true },
      }),
    ).resolves.toMatchObject({
      geoVerified: true,
      lowAccuracy: true,
      longitude: expect.anything(),
      latitude: expect.anything(),
    });
  });

  it('rejects new special closes, replays a historical 10-minute close, then creates a second non-overlapping service segment', async () => {
    const scenario = await createScenario();
    await submitApplicant(scenario);
    const [checkInIssued, checkOutIssued] = await Promise.all([
      issueCredential(scenario, 'check-in', `batch5-reentry-in-issue-${++sequence}`),
      issueCredential(scenario, 'check-out', `batch5-reentry-out-issue-${++sequence}`),
    ]);
    const [checkInToken, checkOutToken] = await Promise.all([
      tokenForCredential(checkInIssued.body.data.credentialId as string),
      tokenForCredential(checkOutIssued.body.data.credentialId as string),
    ]);
    const identityId = await participationIdentityIdFor(scenario);

    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    const firstCheckIn = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: checkInToken, eventKey: `batch5-reentry-first-check-in-${++sequence}` });
    expect(firstCheckIn.status).toBe(201);

    freezeSystemTime(new Date('2099-12-15T08:10:00.000Z'));
    const body = {
      participationIdentityId: identityId,
      reason: '十分钟现场特殊离场',
      eventKey: `batch5-reentry-early-close-${++sequence}`,
    };
    const auth = (await loginAs(app, managerUsername)).authHeader;
    const close = () =>
      request(httpServer(app))
        .post(`${onsitePath(scenario)}/sessions/${scenario.sessionId}/early-departure-close`)
        .set('Authorization', auth)
        .send(body);
    const readEvidence = () =>
      prisma.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
      });
    const before = await readEvidence();
    expectBizError(await close(), BizCode.BAD_REQUEST);
    expect(await readEvidence()).toEqual(before);
    expect(
      await prisma.attendancePunchEvent.count({ where: { participationIdentityId: identityId } }),
    ).toBe(1);
    await seedHistoricalEarlyClose(app, managerUserId, managerMemberId, body);
    const earlyClose = await close();
    expect(earlyClose.status).toBe(201);
    expect(earlyClose.body.data).toMatchObject({
      eventTypeCode: 'early_departure_close',
      segmentStatusCode: 'closed_zero',
    });

    const earlyState = await request(httpServer(app))
      .get(
        `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`,
      )
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .expect(200);
    expect(earlyState.body.data).toMatchObject({
      attendanceStatus: 'early_departed',
      lastCheckInAt: '2099-12-15T08:00:00.000Z',
      lastCheckOutAt: null,
      lastEndedAt: '2099-12-15T08:10:00.000Z',
    });

    freezeSystemTime(new Date('2099-12-15T08:11:00.000Z'));
    const secondCheckIn = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: checkInToken, eventKey: `batch5-reentry-second-check-in-${++sequence}` });
    expect(secondCheckIn.status).toBe(201);
    expect(secondCheckIn.body.data).toMatchObject({
      eventTypeCode: 'check_in',
      segmentStatusCode: 'open',
    });

    freezeSystemTime(new Date('2099-12-15T08:41:00.000Z'));
    const finalCheckOut = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-out'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: checkOutToken, eventKey: `batch5-reentry-final-check-out-${++sequence}` });
    expect(finalCheckOut.status).toBe(201);
    const multiState = await request(httpServer(app))
      .get(
        `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`,
      )
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .expect(200);
    expect(multiState.body.data).toMatchObject({
      attendanceStatus: 'checked_out',
      lastCheckInAt: '2099-12-15T08:11:00.000Z',
      lastCheckOutAt: '2099-12-15T08:41:00.000Z',
    });

    const segments = await prisma.participantServiceSegmentRevision.findMany({
      where: { participationIdentityId: identityId, statusCode: { not: 'superseded' } },
      select: {
        segmentKey: true,
        resultCode: true,
        serviceHours: true,
        checkInAt: true,
        checkOutAt: true,
      },
      orderBy: { segmentKey: 'asc' },
    });
    expect(segments).toEqual([
      expect.objectContaining({ segmentKey: '0001', resultCode: 'early_departure_zero' }),
      expect.objectContaining({ segmentKey: '0002', resultCode: 'valid' }),
    ]);
    expect(String(segments[0]?.serviceHours)).toBe('0');
    expect(segments[0]?.checkOutAt?.getTime()).toBeGreaterThan(
      segments[0]?.checkInAt.getTime() ?? 0,
    );
    expect(segments[1]?.checkInAt.getTime()).toBeGreaterThanOrEqual(
      segments[0]?.checkOutAt?.getTime() ?? 0,
    );
  });

  it('AC-015 keeps normal checkout for 30 minutes after termination, then rejects new special closes without creating a checkout', async () => {
    const withinWindow = await createScenario();
    await submitApplicant(withinWindow);
    const [withinCheckIn, withinCheckOut] = await Promise.all([
      issueCredential(withinWindow, 'check-in', `batch5-terminate-in-${++sequence}`),
      issueCredential(withinWindow, 'check-out', `batch5-terminate-out-${++sequence}`),
    ]);
    const [withinCheckInToken, withinCheckOutToken] = await Promise.all([
      tokenForCredential(withinCheckIn.body.data.credentialId as string),
      tokenForCredential(withinCheckOut.body.data.credentialId as string),
    ]);
    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    await request(httpServer(app))
      .post(selfPunchPath(withinWindow, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({
        qrToken: withinCheckInToken,
        eventKey: `batch5-terminate-window-check-in-${++sequence}`,
      })
      .expect(201);
    const terminatedAt = new Date('2099-12-15T08:05:00.000Z');
    await prisma.activity.update({
      where: { id: withinWindow.activityId },
      data: {
        statusCode: 'terminated',
        terminatedAt,
        terminatedByUserId: managerUserId,
        terminationReason: '现场提前终止',
      },
    });
    await prisma.activitySession.update({
      where: { id: withinWindow.sessionId },
      data: {
        terminationCheckOutDeadline: new Date('2099-12-15T08:35:00.000Z'),
        checkOutOpenAt: new Date('2099-12-15T08:15:00.000Z'),
      },
    });
    const contextPath = `/api/app/v1/my/activities/${withinWindow.activityId}/terminated-checkout`;
    await request(httpServer(app)).get(contextPath).expect(401);
    freezeSystemTime(new Date('2099-12-15T08:10:00.000Z'));
    const waitingAuth = (await loginAs(app, applicantUsername)).authHeader;
    await request(httpServer(app)).get(contextPath).set('Authorization', waitingAuth).expect(200);
    expectBizError(
      await request(httpServer(app))
        .post(selfPunchPath(withinWindow, 'check-out'))
        .set('Authorization', waitingAuth)
        .send({
          qrToken: withinCheckOutToken,
          eventKey: `batch5-terminate-before-open-${++sequence}`,
        }),
      BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED,
    );
    freezeSystemTime(new Date('2099-12-15T08:20:00.000Z'));
    const laterWaitingAuth = (await loginAs(app, applicantUsername)).authHeader;
    const waitingState = await request(httpServer(app))
      .get(
        `/api/app/v1/activities/${withinWindow.activityId}/sessions/${withinWindow.sessionId}/my-punch-state`,
      )
      .set('Authorization', laterWaitingAuth)
      .expect(200);
    expect(waitingState.body.data).toMatchObject({
      attendanceStatus: 'present',
      checkOutAllowedAt: '2099-12-15T08:30:00.000Z',
    });
    expectBizError(
      await request(httpServer(app))
        .post(selfPunchPath(withinWindow, 'check-out'))
        .set('Authorization', laterWaitingAuth)
        .send({
          qrToken: withinCheckOutToken,
          eventKey: `batch5-terminate-too-early-${++sequence}`,
        }),
      BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED,
    );
    freezeSystemTime(new Date('2099-12-15T08:30:00.000Z'));
    const applicantAtWindow = (await loginAs(app, applicantUsername)).authHeader;
    const context = await request(httpServer(app))
      .get(contextPath)
      .set('Authorization', applicantAtWindow)
      .expect(200);
    expect(context.headers['cache-control']).toContain('no-store');
    expect(context.body.data).toMatchObject({ sessions: [{ id: withinWindow.sessionId }] });
    expect(Object.keys(context.body.data as Record<string, unknown>).sort()).toEqual([
      'sessions',
      'title',
    ]);
    expect(JSON.stringify(context.body.data)).not.toMatch(
      /memberId|identityId|longitude|latitude|qrToken/,
    );
    expectBizError(
      await request(httpServer(app))
        .get(contextPath)
        .set('Authorization', (await loginAs(app, managerUsername)).authHeader),
      BizCode.ACTIVITY_NOT_FOUND,
    );
    expectBizError(
      await request(httpServer(app))
        .get(`/api/app/v1/activities/${withinWindow.activityId}`)
        .set('Authorization', applicantAtWindow),
      BizCode.ACTIVITY_NOT_FOUND,
    );
    // 同时验证短码解析与终止后签退，避免两项各自通过但组合不可用。
    const jwtConfig = app.get(ConfigService).getOrThrow<JwtConfig>('jwt');
    const linkKey = createHmac('sha256', jwtConfig.secret)
      .update('srvf:attendance-link:v1')
      .digest('hex');
    const body = `v2.${withinCheckOut.body.data.credentialId as string}.${Math.floor(new Date('2099-12-15T08:35:00.000Z').getTime() / 1000).toString(36)}`;
    const tag = createHmac('sha256', linkKey)
      .update(body)
      .digest()
      .subarray(0, 16)
      .toString('base64url');
    const shortLink = `${landing}#${body}.${tag}`;
    const resolved = await request(httpServer(app))
      .post('/api/app/v1/my/attendance/qr-reference/resolve')
      .set('Authorization', applicantAtWindow)
      .send({ qrToken: shortLink })
      .expect(200);
    expect(resolved.body.data).toMatchObject({
      activityId: withinWindow.activityId,
      sessionId: withinWindow.sessionId,
      actionCode: 'check_out',
    });
    const checkedOut = await request(httpServer(app))
      .post(selfPunchPath(withinWindow, 'check-out'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({
        qrToken: shortLink,
        eventKey: `batch5-terminate-window-check-out-${++sequence}`,
      });
    expect(checkedOut.status).toBe(201);
    expect(checkedOut.body.data).toMatchObject({
      eventTypeCode: 'check_out',
      segmentStatusCode: 'closed_valid',
    });
    expectBizError(
      await request(httpServer(app)).get(contextPath).set('Authorization', applicantAtWindow),
      BizCode.ACTIVITY_NOT_FOUND,
    );

    // 第一段把墙钟推进到 2099；先恢复真实时间再登录/报名第二个夹具，避免把测试 JWT
    // 自己判成过期。第二段业务时间仍在下方重新冻结，不改变任何验收断言。
    restoreSystemTime();
    const expiredWindow = await createScenario();
    await submitApplicant(expiredWindow);
    const [expiredCheckIn, expiredCheckOut] = await Promise.all([
      issueCredential(expiredWindow, 'check-in', `batch5-terminate-expired-in-${++sequence}`),
      issueCredential(expiredWindow, 'check-out', `batch5-terminate-expired-out-${++sequence}`),
    ]);
    const [expiredCheckInToken, expiredCheckOutToken] = await Promise.all([
      tokenForCredential(expiredCheckIn.body.data.credentialId as string),
      tokenForCredential(expiredCheckOut.body.data.credentialId as string),
    ]);
    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    await request(httpServer(app))
      .post(selfPunchPath(expiredWindow, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({
        qrToken: expiredCheckInToken,
        eventKey: `batch5-terminate-expired-check-in-${++sequence}`,
      })
      .expect(201);
    const expiredIdentityId = await participationIdentityIdFor(expiredWindow);
    await prisma.activity.update({
      where: { id: expiredWindow.activityId },
      data: {
        statusCode: 'terminated',
        terminatedAt,
        terminatedByUserId: managerUserId,
        terminationReason: '现场提前终止',
      },
    });
    await prisma.activitySession.update({
      where: { id: expiredWindow.sessionId },
      data: {
        terminationCheckOutDeadline: new Date('2099-12-15T08:20:00.000Z'),
        checkOutOpenAt: new Date('2099-12-15T10:00:00.000Z'),
      },
    });
    freezeSystemTime(new Date('2099-12-15T08:21:00.000Z'));
    expectBizError(
      await request(httpServer(app))
        .get(`/api/app/v1/my/activities/${expiredWindow.activityId}/terminated-checkout`)
        .set('Authorization', (await loginAs(app, applicantUsername)).authHeader),
      BizCode.ACTIVITY_NOT_FOUND,
    );
    expectBizError(
      await request(httpServer(app))
        .post(selfPunchPath(expiredWindow, 'check-out'))
        .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
        .send({
          qrToken: expiredCheckOutToken,
          eventKey: `batch5-terminate-expired-self-out-${++sequence}`,
        }),
      BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW,
    );
    const staffClose = await request(httpServer(app))
      .post(
        `${onsitePath(expiredWindow)}/sessions/${expiredWindow.sessionId}/early-departure-close`,
      )
      .set('Authorization', (await loginAs(app, managerUsername)).authHeader)
      .send({
        participationIdentityId: expiredIdentityId,
        reason: '终止窗口结束后逐人清场',
        eventKey: `batch5-terminate-expired-staff-close-${++sequence}`,
      });
    expectBizError(staffClose, BizCode.BAD_REQUEST);
    expect(
      await prisma.attendancePunchEvent.findMany({
        where: { participationIdentityId: expiredIdentityId },
        select: { eventTypeCode: true },
      }),
    ).toEqual([{ eventTypeCode: 'check_in' }]);
  });

  it('does not invent a checkout or service duration after the frozen checkout window has closed', async () => {
    const scenario = await createScenario();
    await submitApplicant(scenario);
    const issued = await issueCredential(
      scenario,
      'check-in',
      `batch5-open-segment-issue-${++sequence}`,
    );
    const token = await tokenForCredential(issued.body.data.credentialId as string);
    const identityId = await participationIdentityIdFor(scenario);

    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    const checkIn = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: token, eventKey: `batch5-open-segment-check-in-${++sequence}` });
    expect(checkIn.status).toBe(201);

    freezeSystemTime(new Date('2099-12-15T12:30:01.000Z'));
    const state = await request(httpServer(app))
      .get(
        `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`,
      )
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader);
    expect(state.status).toBe(200);
    expect(state.body.data).toMatchObject({ isPresent: true, nextAllowedAction: 'check_out' });
    const segment = await prisma.participantServiceSegmentRevision.findFirstOrThrow({
      where: { participationIdentityId: identityId, statusCode: { not: 'superseded' } },
      select: { checkOutAt: true, serviceHours: true },
    });
    expect(segment).toEqual({ checkOutAt: null, serviceHours: null });
  });

  it('keeps the wrong check-in immutable after void and lets the corrected check-in become the active segment', async () => {
    const scenario = await createScenario();
    await submitApplicant(scenario);
    const issued = await issueCredential(
      scenario,
      'check-in',
      `batch5-void-in-issue-${++sequence}`,
    );
    const token = await tokenForCredential(issued.body.data.credentialId as string);
    const identityId = await participationIdentityIdFor(scenario);

    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    const wrongCheckIn = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: token, eventKey: `batch5-void-wrong-check-in-${++sequence}` });
    expect(wrongCheckIn.status).toBe(201);

    freezeSystemTime(new Date('2099-12-15T08:01:00.000Z'));
    const voided = await request(httpServer(app))
      .post(`${onsitePath(scenario)}/punch-events/${wrongCheckIn.body.data.eventId as string}/void`)
      .set('Authorization', (await loginAs(app, managerUsername)).authHeader)
      .send({ operationKey: `batch5-void-correction-${++sequence}`, reason: '误扫签到作废' });
    expect(voided.status).toBe(201);
    expect(voided.body.data).toMatchObject({ eventTypeCode: 'void' });

    const afterVoid = await request(httpServer(app))
      .get(
        `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`,
      )
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader);
    expect(afterVoid.status).toBe(200);
    expect(afterVoid.body.data).toMatchObject({
      isPresent: false,
      attendanceStatus: 'not_checked_in',
      nextAllowedAction: 'check_in',
      lastCheckInAt: null,
      lastCheckOutAt: null,
    });

    freezeSystemTime(new Date('2099-12-15T08:02:00.000Z'));
    const correctedCheckIn = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: token, eventKey: `batch5-void-corrected-check-in-${++sequence}` });
    expect(correctedCheckIn.status).toBe(201);

    const afterCorrected = await request(httpServer(app))
      .get(
        `/api/app/v1/activities/${scenario.activityId}/sessions/${scenario.sessionId}/my-punch-state`,
      )
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader);
    expect(afterCorrected.status).toBe(200);
    expect(afterCorrected.body.data).toMatchObject({
      isPresent: true,
      attendanceStatus: 'present',
      nextAllowedAction: 'check_out',
    });

    const [events, currentSegment] = await Promise.all([
      prisma.attendancePunchEvent.findMany({
        where: { activityId: scenario.activityId },
        select: { id: true, eventTypeCode: true, supersedesEventId: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.participantServiceSegmentRevision.findFirstOrThrow({
        where: { participationIdentityId: identityId, statusCode: { not: 'superseded' } },
        select: { sourceCheckInEventId: true, checkOutAt: true },
      }),
    ]);
    expect(events.map((event) => event.eventTypeCode)).toEqual(['check_in', 'void', 'check_in']);
    expect(events[1]?.supersedesEventId).toBe(wrongCheckIn.body.data.eventId);
    expect(currentSegment).toEqual({
      sourceCheckInEventId: correctedCheckIn.body.data.eventId,
      checkOutAt: null,
    });
  });

  it('replays historical early-close and records void and replace as append-only corrections while allowing checkout after identity drift', async () => {
    const scenario = await createScenario();
    await submitApplicant(scenario);
    const [checkInIssued, checkOutIssued] = await Promise.all([
      issueCredential(scenario, 'check-in', `batch5-correction-in-issue-${++sequence}`),
      issueCredential(scenario, 'check-out', `batch5-correction-out-issue-${++sequence}`),
    ]);
    const [checkInToken, checkOutToken] = await Promise.all([
      tokenForCredential(checkInIssued.body.data.credentialId as string),
      tokenForCredential(checkOutIssued.body.data.credentialId as string),
    ]);
    const identityId = await participationIdentityIdFor(scenario);

    freezeSystemTime(new Date('2099-12-15T08:00:00.000Z'));
    const checkIn = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-in'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: checkInToken, eventKey: `batch5-correction-check-in-${++sequence}` });
    expect(checkIn.status).toBe(201);

    // Downstream state can change after a valid check-in. The production checkout route must
    // still close the already-open segment; this fixture does not create the punch event itself.
    await prisma.activityParticipationIdentity.update({
      where: { id: identityId },
      data: { currentStatusCode: 'cancelled', populationIncluded: false },
    });

    freezeSystemTime(new Date('2099-12-15T08:10:00.000Z'));
    const closeAuth = (await loginAs(app, managerUsername)).authHeader;
    const earlyClosePayload = {
      participationIdentityId: identityId,
      reason: '需立即离场',
      eventKey: `batch5-correction-early-close-${++sequence}`,
    };
    await seedHistoricalEarlyClose(app, managerUserId, managerMemberId, earlyClosePayload);
    const earlyClose = await request(httpServer(app))
      .post(`${onsitePath(scenario)}/sessions/${scenario.sessionId}/early-departure-close`)
      .set('Authorization', closeAuth)
      .send(earlyClosePayload);
    expect(earlyClose.status).toBe(201);
    expect(earlyClose.body.data).toMatchObject({
      eventTypeCode: 'early_departure_close',
      segmentStatusCode: 'closed_zero',
    });

    const earlyCloseReplay = await request(httpServer(app))
      .post(`${onsitePath(scenario)}/sessions/${scenario.sessionId}/early-departure-close`)
      .set('Authorization', closeAuth)
      .send(earlyClosePayload);
    expect(earlyCloseReplay.status).toBe(201);
    expect(earlyCloseReplay.body).toEqual(earlyClose.body);

    const earlyCloseConflict = await request(httpServer(app))
      .post(`${onsitePath(scenario)}/sessions/${scenario.sessionId}/early-departure-close`)
      .set('Authorization', closeAuth)
      .send({ ...earlyClosePayload, reason: '改成另一条原因' });
    expectBizError(earlyCloseConflict, BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);

    freezeSystemTime(new Date('2099-12-15T08:06:00.000Z'));
    const voidAuth = (await loginAs(app, managerUsername)).authHeader;
    const correctionPath = `${onsitePath(scenario)}/punch-events/${earlyClose.body.data.eventId as string}/void`;
    const correctionPayload = {
      operationKey: `batch5-correction-void-${++sequence}`,
      reason: '原早退记录作废',
    };
    const voided = await request(httpServer(app))
      .post(correctionPath)
      .set('Authorization', voidAuth)
      .send(correctionPayload);
    expect(voided.status).toBe(201);
    expect(voided.body.data).toMatchObject({ eventTypeCode: 'void', segmentStatusCode: 'open' });

    const voidAgain = await request(httpServer(app))
      .post(`${onsitePath(scenario)}/punch-events/${earlyClose.body.data.eventId as string}/void`)
      .set('Authorization', voidAuth)
      .send({ operationKey: `batch5-correction-void-again-${++sequence}`, reason: '不得重复作废' });
    expectBizError(voidAgain, BizCode.ATTENDANCE_PUNCH_EVENT_ALREADY_VOIDED);

    freezeSystemTime(new Date('2099-12-15T08:30:00.000Z'));
    const checkOut = await request(httpServer(app))
      .post(selfPunchPath(scenario, 'check-out'))
      .set('Authorization', (await loginAs(app, applicantUsername)).authHeader)
      .send({ qrToken: checkOutToken, eventKey: `batch5-correction-check-out-${++sequence}` });
    expect(checkOut.status).toBe(201);
    expect(checkOut.body.data).toMatchObject({
      eventTypeCode: 'check_out',
      segmentStatusCode: 'closed_valid',
    });

    freezeSystemTime(new Date('2099-12-15T08:35:00.000Z'));
    const replaceAuth = (await loginAs(app, managerUsername)).authHeader;
    const replacementPath = `${onsitePath(scenario)}/punch-events/${checkOut.body.data.eventId as string}/replace`;
    const replacementPayload = {
      operationKey: `batch5-correction-replace-${++sequence}`,
      reason: '以现场更正替代签退',
    };
    const replaced = await request(httpServer(app))
      .post(replacementPath)
      .set('Authorization', replaceAuth)
      .send(replacementPayload);
    expect(replaced.status).toBe(201);
    expect(replaced.body.data).toMatchObject({
      eventTypeCode: 'replace',
      segmentStatusCode: 'closed_valid',
    });

    // Replaying a past correction observes its own receipt, even though a later checkout
    // and replacement have already closed the same identity.
    for (const [path, payload, first] of [
      [correctionPath, correctionPayload, voided],
      [replacementPath, replacementPayload, replaced],
    ] as const) {
      const replay = await request(httpServer(app))
        .post(path)
        .set('Authorization', replaceAuth)
        .send(payload);
      expect(replay.status).toBe(201);
      expect(replay.body.data).toEqual(first.body.data);
    }
    const conflictingReplay = await request(httpServer(app))
      .post(correctionPath)
      .set('Authorization', replaceAuth)
      .send({ ...correctionPayload, reason: '与原更正原因不符' });
    expectBizError(conflictingReplay, BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);

    const [events, currentSegment, evidence] = await Promise.all([
      prisma.attendancePunchEvent.findMany({
        where: { activityId: scenario.activityId },
        select: { eventTypeCode: true, sourceCode: true, supersedesEventId: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.participantServiceSegmentRevision.findFirstOrThrow({
        where: { participationIdentityId: identityId, statusCode: { not: 'superseded' } },
        select: { sourceCloseEventId: true, resultCode: true, serviceHours: true },
      }),
      prisma.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: { evidenceRevision: true },
      }),
    ]);
    expect(events.map((event) => event.eventTypeCode)).toEqual([
      'check_in',
      'early_departure_close',
      'void',
      'check_out',
      'replace',
    ]);
    expect(events.map((event) => event.sourceCode)).toEqual([
      'self_qr',
      'correction',
      'correction',
      'self_qr',
      'correction',
    ]);
    expect(currentSegment).toMatchObject({
      sourceCloseEventId: replaced.body.data.eventId,
      resultCode: 'valid',
      serviceHours: expect.anything(),
    });
    expect(evidence.evidenceRevision).toBe(5);
  });
});
