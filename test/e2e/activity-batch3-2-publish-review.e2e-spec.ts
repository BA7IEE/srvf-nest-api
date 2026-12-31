import { activityMapPoint, sessionMapPoint } from '../helpers/activity-map-location.fixture';
import { Prisma } from '@prisma/client';
import type { INestApplication } from '@nestjs/common';
import { BindingScopeType, PrincipalType, Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { PUBLISHED_ACTIVITY_DISPLAY_FIELDS } from '../../src/modules/activities/activities.service';
import { computeActivityTemplateDefinitionHash } from '../../src/modules/activities/activity-template-definition';
import { readRecipientFreezeStamp } from '../../src/modules/activities/activity-recipient-freeze';
import { ActivityNotificationProducer } from '../../src/modules/activities/activity-notification-producer';
import { NotificationOutboxWorker } from '../../src/modules/notifications/notification-outbox.worker';
import { loginAs } from '../fixtures/auth.fixture';
import { grantBizAdminToUser, seedBizAdminPermissionsAndRole } from '../fixtures/biz-admin.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

describe('batch3 slice2 activity publish proposal workflow', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let creatorAuth: string;
  let reviewerAuth: string;
  let organizationId: string;
  let activityTypeCode: string;
  let attendanceRoleCode: string;
  let sequence = 0;
  const previousGate = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    const creator = await createTestUser(app, {
      username: 'batch3-slice2-creator',
      role: Role.SUPER_ADMIN,
    });
    const reviewer = await createTestUser(app, {
      username: 'batch3-slice2-reviewer',
      role: Role.USER,
    });
    const creatorMember = await prisma.member.create({
      data: {
        memberNo: 'batch3-slice2-creator-member',
        ...memberIdentityData('发布提案发起人'),
        gradeCode: 'level-3',
      },
      select: { id: true },
    });
    const reviewerMember = await prisma.member.create({
      data: {
        memberNo: 'batch3-slice2-reviewer-member',
        ...memberIdentityData('发布提案审核人'),
        gradeCode: 'level-3',
      },
      select: { id: true },
    });
    await prisma.user.update({
      where: { id: creator.id },
      data: { memberId: creatorMember.id },
    });
    await prisma.user.update({
      where: { id: reviewer.id },
      data: { memberId: reviewerMember.id },
    });

    const bizAdmin = await seedBizAdminPermissionsAndRole(app);
    await seedActivityResponsibilitySystemRoles(app);
    await grantBizAdminToUser(app, creator.id, bizAdmin.bizAdminRoleId);

    const root = await prisma.organization.create({
      data: { name: '第 3 批发布链根组织', nodeTypeCode: 'batch3-slice2-root' },
      select: { id: true },
    });
    const organization = await prisma.organization.create({
      data: {
        name: '第 3 批发布链执行组织',
        nodeTypeCode: 'batch3-slice2-team',
        parentId: root.id,
      },
      select: { id: true },
    });
    organizationId = organization.id;
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: root.id, descendantId: root.id, depth: 0 },
        { ancestorId: root.id, descendantId: organization.id, depth: 1 },
        { ancestorId: organization.id, descendantId: organization.id, depth: 0 },
      ],
    });
    await prisma.memberOrganizationMembership.create({
      data: { memberId: creatorMember.id, organizationId },
    });

    const activityType = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    activityTypeCode = 'batch3-slice2-type';
    await prisma.dictItem.create({
      data: { typeId: activityType.id, code: activityTypeCode, label: '发布链测试活动' },
    });
    const attendanceRole = await prisma.dictType.create({
      data: { code: 'attendance_role', label: '考勤角色' },
      select: { id: true },
    });
    attendanceRoleCode = 'batch3-slice2-attendee';
    await prisma.dictItem.create({
      data: { typeId: attendanceRole.id, code: attendanceRoleCode, label: '活动参与者' },
    });

    await prisma.permission.createMany({
      data: [
        {
          code: 'activity-review.read.request',
          module: 'activity-review',
          action: 'read',
          resourceType: 'request',
        },
        {
          code: 'activity-review.return.request',
          module: 'activity-review',
          action: 'return',
          resourceType: 'request',
        },
      ],
      skipDuplicates: true,
    });
    const reviewerRole = await prisma.rbacRole.create({
      data: { code: 'batch3-slice2-reviewer', displayName: '第 3 批发布链审核人' },
      select: { id: true },
    });
    const reviewerPermissions = await prisma.permission.findMany({
      where: {
        code: {
          in: [
            'activity-review.read.request',
            'activity-review.return.request',
            'activity.publish.record',
          ],
        },
      },
      select: { id: true },
    });
    await prisma.rolePermission.createMany({
      data: reviewerPermissions.map((permission) => ({
        roleId: reviewerRole.id,
        permissionId: permission.id,
      })),
    });
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: reviewer.id,
        roleId: reviewerRole.id,
        scopeType: BindingScopeType.ORGANIZATION,
        scopeOrgId: organizationId,
      },
    });

    creatorAuth = (await loginAs(app, creator.username)).authHeader;
    reviewerAuth = (await loginAs(app, reviewer.username)).authHeader;
  });

  afterAll(async () => {
    await app.close();
    if (previousGate === undefined) {
      delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
    } else {
      process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = previousGate;
    }
  });

  async function createDraftWithLiveSession(times?: {
    endAt: string;
    registrationDeadline: string;
  }): Promise<{ activityId: string; sessionId: string }> {
    sequence += 1;
    const activity = await request(httpServer(app))
      .post('/api/admin/v1/activities')
      .set('Authorization', creatorAuth)
      .send({
        title: `第 3 批发布提案活动 ${sequence}`,
        activityTypeCode,
        organizationId,
        startAt: '2099-08-01T01:00:00.000Z',
        endAt: '2099-08-01T05:00:00.000Z',
        registrationDeadline: '2099-07-31T12:00:00.000Z',
        ...times,
        location: '深圳',
        ...activityMapPoint,
        allocationModeCode: 'first_come',
      });
    expect(activity.status).toBe(201);
    const activityId = activity.body.data.id as string;
    await prisma.activity.update({
      where: { id: activityId },
      data: {
        metricRequirementCode: 'not_required',
        selectedMetricSetVersionId: null,
        selectedMetricSetDefinitionHash: null,
        metricSelectionRevision: 1,
      },
    });
    const sessionId = await createLiveSession(activityId, 'main');
    return { activityId, sessionId };
  }

  async function createLiveSession(activityId: string, suffix: string): Promise<string> {
    const session = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/sessions`)
      .set('Authorization', creatorAuth)
      .send({
        code: `s-${sequence}-${suffix}`,
        name: `场次 ${suffix}`,
        startAt: '2099-08-01T01:00:00.000Z',
        endAt: '2099-08-01T05:00:00.000Z',
        locationText: '深圳会场',
        ...sessionMapPoint,
        checkInOpenAt: '2099-08-01T00:30:00.000Z',
        checkInCloseAt: '2099-08-01T02:00:00.000Z',
        checkOutOpenAt: '2099-08-01T03:00:00.000Z',
        checkOutCloseAt: '2099-08-01T05:00:00.000Z',
        locationRequired: false,
      });
    expect(session.status).toBe(201);
    return session.body.data.sessionId as string;
  }

  async function createSessionPosition(
    activityId: string,
    sessionId: string,
    suffix: string,
  ): Promise<string> {
    const position = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/positions`)
      .set('Authorization', creatorAuth)
      .send({
        code: `p-${sequence}-${suffix}`,
        name: `岗位 ${suffix}`,
        attendanceRoleCode,
        capacity: 3,
        startAt: '2099-08-01T01:30:00.000Z',
        endAt: '2099-08-01T04:30:00.000Z',
      });
    expect(position.status).toBe(201);
    return position.body.data.positionId as string;
  }

  it('keeps an independent session place in sync on draft save and approved change only', async () => {
    const { activityId, sessionId: a } = await createDraftWithLiveSession();
    const b = await createLiveSession(activityId, 'second');
    const managed = `/api/app/v1/my/managed-activities/${activityId}`;
    const pointA = { longitude: 113.1, latitude: 22.1 };
    const pointB = { longitude: 114.2, latitude: 23.2 };
    const newPoint = { longitude: 115.3, latitude: 24.3 };
    for (const [sessionId, point] of [
      [a, pointA],
      [b, pointB],
    ] as const) {
      await prisma.activityPlace.create({
        data: {
          activityId,
          sessionId,
          roleCode: 'primary',
          name: '集合点',
          addressText: '深圳会场',
          visibilityCode: 'public',
          checkInEligible: false,
        },
      });
      await request(httpServer(app))
        .patch(`${managed}/sessions/${sessionId}`)
        .set('Authorization', creatorAuth)
        .send({ locationText: '深圳会场', ...point })
        .expect(200);
    }
    await prisma.activityPlace.create({
      data: {
        activityId,
        roleCode: 'primary',
        name: '活动主点',
        addressText: '深圳',
        visibilityCode: 'public',
        checkInEligible: false,
      },
    });
    const readPlaces = () =>
      prisma.activityPlace.findMany({ where: { activityId }, orderBy: { id: 'asc' } });
    const original = (await readPlaces()).filter((place) => place.sessionId !== b);
    async function expectPoint(address: string, point: typeof pointB) {
      const places = await readPlaces();
      expect(places.filter((place) => place.sessionId !== b)).toEqual(original);
      const place = places.find((row) => row.sessionId === b)!;
      expect([place.addressText, Number(place.longitude), Number(place.latitude)]).toEqual([
        address,
        point.longitude,
        point.latitude,
      ]);
      const result = await request(httpServer(app))
        .get(`${managed}/sessions?page=1&pageSize=20`)
        .set('Authorization', creatorAuth)
        .expect(200);
      expect(result.body.data.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sessionId: a, ...pointA }),
          expect.objectContaining({ sessionId: b, locationText: address, ...point }),
        ]),
      );
      const activity = await prisma.activity.findUniqueOrThrow({ where: { id: activityId } });
      expect([activity.location, activity.locationLongitude, activity.locationLatitude]).toEqual([
        '深圳',
        new Prisma.Decimal('114.0612'),
        new Prisma.Decimal('22.5461'),
      ]);
    }
    await request(httpServer(app))
      .patch(`${managed}/sessions/${b}`)
      .set('Authorization', creatorAuth)
      .send({ locationText: 'B 草稿地址' })
      .expect(400);
    await expectPoint('深圳会场', pointB);
    await request(httpServer(app))
      .patch(`${managed}/sessions/${b}`)
      .set('Authorization', creatorAuth)
      .send({ locationText: 'B 草稿地址', ...pointB })
      .expect(200);
    await expectPoint('B 草稿地址', pointB);
    const initial = await request(httpServer(app))
      .post(`${managed}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'independent-session-initial', confirmation: true })
      .expect(200);
    const approve = (id: string, key: string) =>
      request(httpServer(app))
        .post(`/api/admin/v1/activity-publish-reviews/${id}/approve`)
        .set('Authorization', reviewerAuth)
        .send({ operationKey: key })
        .expect(200);
    await approve(initial.body.data.id as string, 'independent-session-approve-initial');
    const direct = await request(httpServer(app))
      .patch(`${managed}/sessions/${b}`)
      .set('Authorization', creatorAuth)
      .send(newPoint);
    expectBizError(direct, BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
    const propose = (
      key: string,
      patch: { locationText: string; longitude?: number; latitude?: number },
    ) =>
      request(httpServer(app))
        .post(`${managed}/change-reviews`)
        .set('Authorization', creatorAuth)
        .send({
          operationKey: key,
          confirmation: true,
          activityPatch: {},
          sessions: { create: [], update: [{ sessionId: b, ...patch }], cancel: [] },
          positions: { create: [], update: [], cancel: [] },
        })
        .expect(200);
    const moved = await propose('independent-session-move', {
      locationText: 'B 新地图地点',
      ...newPoint,
    });
    expect(moved.body.data.status).toBe('pending');
    await expectPoint('B 草稿地址', pointB);
    await approve(moved.body.data.id as string, 'independent-session-approve-move');
    await expectPoint('B 新地图地点', newPoint);
    const text = await propose('independent-session-text', {
      locationText: 'B 新文字',
      ...newPoint,
    });
    await approve(text.body.data.id as string, 'independent-session-approve-text');
    await expectPoint('B 新文字', newPoint);
  });

  it('hides a draft activity from a non-owner attempting a change proposal', async () => {
    const { activityId } = await createDraftWithLiveSession();
    const hidden = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', reviewerAuth)
      .send({
        operationKey: 'batch3-2-hidden-change-0001',
        confirmation: true,
        activityPatch: { title: '非负责人不应看见 draft 状态' },
        sessions: { create: [], update: [], cancel: [] },
        positions: { create: [], update: [], cancel: [] },
      });
    expectBizError(hidden, BizCode.ACTIVITY_NOT_FOUND);
  });

  it('rejects a proposal whose live session-position capacities exceed the finite parent capacity', async () => {
    const { activityId, sessionId } = await createDraftWithLiveSession();
    await prisma.activity.update({ where: { id: activityId }, data: { capacity: 1 } });
    await createSessionPosition(activityId, sessionId, 'over-parent-capacity');

    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'batch3-2-parent-capacity-0001', confirmation: true });
    expectBizError(submitted, BizCode.ACTIVITY_SESSION_POSITION_CAPACITY_INVALID);
  });

  it('binds the initial review to the confirmed form version and preserves same-key replay', async () => {
    const { activityId } = await createDraftWithLiveSession();
    const path = `/api/app/v1/my/managed-activities/${activityId}`;
    const setForm = (label: string | null) =>
      request(httpServer(app))
        .put(path + '/registration-form')
        .set('Authorization', creatorAuth)
        .send({
          form:
            label === null
              ? null
              : {
                  fields: [
                    {
                      fieldCode: 'proof',
                      typeCode: 'file',
                      label,
                      required: true,
                      visibilityCode: 'self_only',
                      exportable: false,
                      sortOrder: 0,
                    },
                  ],
                },
        });
    const submit = (
      expectedRegistrationFormVersion: number | null | string,
      operationKey: string,
    ) =>
      request(httpServer(app))
        .post(path + '/publish-reviews')
        .set('Authorization', creatorAuth)
        .send({ expectedRegistrationFormVersion, operationKey, confirmation: true });
    const auditCount = () =>
      prisma.auditLog.count({
        where: { event: 'activity.publish', resourceId: activityId },
      });
    const detail = (include: boolean) =>
      request(httpServer(app))
        .get(path)
        .query(include ? { includeInitialDraftConfirmation: 'true' } : {})
        .set('Authorization', creatorAuth)
        .expect(200);
    await setForm('旧附件').expect(200);
    expect((await detail(false)).body.data).not.toHaveProperty('initialDraftConfirmation');
    const old = (await detail(true)).body.data.initialDraftConfirmation as { hash: string };
    expect(Object.keys(old).sort()).toEqual([
      'hash',
      'positions',
      'qualificationRules',
      'registrationForm',
      'sessions',
      'templateResolution',
    ]);
    expect(old).toMatchObject({ registrationForm: { fields: [{ label: '旧附件' }] } });
    expect(old.hash).toMatch(/^[a-f0-9]{64}$/u);
    const preview = await request(httpServer(app))
      .get(path + '/registration-form')
      .set('Authorization', creatorAuth)
      .expect(200);
    const current = await setForm('新附件').expect(200);
    const staleVersion = preview.body.data.version as number;
    const currentVersion = current.body.data.version as number;
    const key = 'batch3-2-form-confirmed';
    const auditBefore = await auditCount();
    expect(currentVersion).toBeGreaterThan(staleVersion);
    const checked = (expectedInitialDraftHash: string | null) =>
      request(httpServer(app))
        .post(path + '/publish-reviews')
        .set('Authorization', creatorAuth)
        .send({ expectedInitialDraftHash, operationKey: 'checked-form-only', confirmation: true });
    expectBizError(await checked(null), BizCode.BAD_REQUEST, { strictMessage: false });
    expectBizError(
      await checked(old.hash),
      BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
    );
    expectBizError(await submit(staleVersion, key), BizCode.REGISTRATION_FORM_VERSION_INVALID);
    expectBizError(await submit(null, key), BizCode.REGISTRATION_FORM_VERSION_INVALID);
    expectBizError(await submit('2', key), BizCode.BAD_REQUEST, { strictMessage: false });
    expect(await prisma.activityPublishReview.count({ where: { activityId } })).toBe(0);
    expect(await auditCount()).toBe(auditBefore);

    const [submitted, replay] = await Promise.all([
      submit(currentVersion, key).expect(200),
      submit(currentVersion, key).expect(200),
    ]);
    const id = submitted.body.data.id as string;
    expect(submitted.body.data).toMatchObject({
      operationKey: key,
      expectedRegistrationFormVersion: currentVersion,
      status: 'pending',
      snapshot: {
        registrationForm: {
          definition: { fields: [{ fieldCode: 'proof', label: '新附件', required: true }] },
        },
      },
    });
    expect(replay.body.data.id).toBe(id);
    expect(
      await prisma.activityPublishReview.count({ where: { activityId, status: 'pending' } }),
    ).toBe(1);
    expect(await auditCount()).toBe(auditBefore + 1);
    expectBizError(
      await submit(staleVersion, key),
      BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    );

    await request(httpServer(app))
      .post(path + '/reviews/withdraw')
      .set('Authorization', creatorAuth)
      .send({})
      .expect(200);
    const updated = (await detail(true)).body.data.initialDraftConfirmation as { hash: string };
    expect(updated).toMatchObject({
      registrationForm: { version: currentVersion, fields: [{ label: '新附件' }] },
    });
    await setForm(null).expect(200);
    expectBizError(
      await checked(updated.hash),
      BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
    );
    expect((await submit(currentVersion, key).expect(200)).body.data).toMatchObject({
      id,
      status: 'withdrawn',
      expectedRegistrationFormVersion: currentVersion,
    });
    const empty = await submit(null, 'batch3-2-form-none').expect(200);
    expect(empty.body.data).toMatchObject({
      status: 'pending',
      expectedRegistrationFormVersion: null,
      snapshot: { registrationForm: null },
    });
  });

  it('09–17 两场活动可中午截止，初审通过后保留下午场和原截止', async () => {
    const registrationDeadline = '2099-08-01T04:00:00.000Z';
    const endAt = '2099-08-01T09:00:00.000Z';
    const { activityId, sessionId } = await createDraftWithLiveSession({
      endAt,
      registrationDeadline,
    });
    const managed = '/api/app/v1/my/managed-activities/' + activityId;
    const later = await request(httpServer(app))
      .post(managed + '/sessions')
      .set('Authorization', creatorAuth)
      .send({
        code: 's-afternoon',
        name: '下午场',
        locationText: '深圳会场',
        ...sessionMapPoint,
        startAt: '2099-08-01T06:00:00.000Z',
        endAt,
        checkInOpenAt: '2099-08-01T05:30:00.000Z',
        checkInCloseAt: '2099-08-01T07:00:00.000Z',
        checkOutOpenAt: '2099-08-01T08:00:00.000Z',
        checkOutCloseAt: endAt,
        locationRequired: false,
      })
      .expect(201);
    const submitted = await request(httpServer(app))
      .post(managed + '/publish-reviews')
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'midday-initial', confirmation: true })
      .expect(200);
    expect(submitted.body.data).toMatchObject({ status: 'pending', directPublish: false });
    await request(httpServer(app))
      .post('/api/admin/v1/activity-publish-reviews/' + submitted.body.data.id + '/approve')
      .set('Authorization', reviewerAuth)
      .send({ operationKey: 'midday-approve' })
      .expect(200);
    const row = await prisma.activity.findUniqueOrThrow({
      where: { id: activityId },
      include: { sessions: { orderBy: { startAt: 'asc' } } },
    });
    expect(row).toMatchObject({
      statusCode: 'published',
      registrationDeadline: new Date(registrationDeadline),
      endAt: new Date(endAt),
      sessions: [
        { id: sessionId, startAt: new Date('2099-08-01T01:00:00.000Z') },
        {
          id: later.body.data.sessionId,
          startAt: new Date('2099-08-01T06:00:00.000Z'),
          endAt: new Date(endAt),
        },
      ],
    });
  });

  it('blocks initial review after the registration deadline and allows a deadline equal to the start', async () => {
    const { activityId } = await createDraftWithLiveSession();
    const submit = () =>
      request(httpServer(app))
        .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
        .set('Authorization', creatorAuth)
        .send({ operationKey: 'batch3-2-initial-deadline', confirmation: true });
    const activity = await prisma.activity.update({
      where: { id: activityId },
      data: { registrationDeadline: new Date('2020-01-01T00:00:00.000Z') },
    });
    expectBizError(await submit(), BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED);

    await prisma.activity.update({
      where: { id: activityId },
      data: { registrationDeadline: activity.startAt },
    });
    const submitted = await submit().expect(200);
    expect(submitted.body.data).toMatchObject({ status: 'pending', directPublish: false });
  });

  it('submits a canonical initial proposal idempotently and requires review before publish', async () => {
    const { activityId, sessionId } = await createDraftWithLiveSession();
    const positionId = await createSessionPosition(activityId, sessionId, 'resolution');
    const payload = { operationKey: 'batch3-2-initial-0001', confirmation: true };

    const hiddenFromOtherMember = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', reviewerAuth)
      .send({ operationKey: 'batch3-2-hidden-0001', confirmation: true });
    expectBizError(hiddenFromOtherMember, BizCode.ACTIVITY_NOT_FOUND);

    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send(payload);
    expect(submitted.status).toBe(200);
    expect(submitted.body.data).toMatchObject({
      activityId,
      requestType: 'initial',
      status: 'pending',
      directPublish: false,
      snapshot: expect.objectContaining({ schemaVersion: 7, snapshotHash: expect.any(String) }),
    });

    const replay = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(submitted.body.data.id);

    const withdrawn = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/reviews/withdraw`)
      .set('Authorization', creatorAuth)
      .send({});
    expect(withdrawn.body.data).toMatchObject({ id: submitted.body.data.id, status: 'withdrawn' });
    await prisma.activity.update({
      where: { id: activityId },
      data: { updatedAt: new Date('2099-01-01T00:00:00.000Z') },
    });
    const rebuilt = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'batch3-2-initial-0001-rebuilt', confirmation: true });
    expect(rebuilt.status).toBe(200);
    // A DB-managed timestamp is intentionally not canonical input: serializing it would make this red.
    expect(rebuilt.body.data.snapshot.snapshotHash).toBe(submitted.body.data.snapshot.snapshotHash);
    const resolution = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activityId}/template-resolution`)
      .set('Authorization', creatorAuth);
    expect(resolution.status).toBe(200);
    expect(resolution.body.data).toMatchObject({
      templateVersionId: null,
      activity: expect.objectContaining({
        registrationModeCode: expect.objectContaining({ source: 'system-default' }),
      }),
      sessions: [
        expect.objectContaining({
          sessionId,
          resolution: expect.objectContaining({
            locationRequired: expect.objectContaining({ source: 'activity' }),
          }),
          positions: [
            expect.objectContaining({
              positionId,
              resolution: expect.objectContaining({
                locationRequired: expect.objectContaining({ source: 'activity' }),
              }),
            }),
          ],
        }),
      ],
    });

    const direct = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}/publish`)
      .set('Authorization', creatorAuth)
      .send({ requiresInsuranceConfirmed: true });
    expectBizError(direct, BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);

    const approved = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${rebuilt.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({
        requiresInsuranceConfirmed: true,
        operationKey: 'batch3-2-approve-0001',
      });
    expect(approved.status).toBe(200);
    const approveReplay = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${rebuilt.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({
        requiresInsuranceConfirmed: true,
        operationKey: 'batch3-2-approve-0001',
      });
    expect(approveReplay.body.data.id).toBe(rebuilt.body.data.id);
    const approveConflict = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${rebuilt.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({
        requiresInsuranceConfirmed: true,
        operationKey: 'batch3-2-approve-0001',
        reviewNote: '同 key 的另一审核内容',
      });
    expect(approveConflict.status).toBe(409);
    await expect(
      prisma.activityRuleSnapshot.findMany({
        where: { activityId },
        select: { workflowRevision: true, templateVersionId: true, createdByReviewId: true },
      }),
    ).resolves.toEqual([
      {
        workflowRevision: 1,
        templateVersionId: null,
        createdByReviewId: rebuilt.body.data.id,
      },
    ]);
  });

  it('rejects a change prepared on the previous published revision and preserves same-key replay', async () => {
    const { activityId, sessionId } = await createDraftWithLiveSession();
    const managed = `/api/app/v1/my/managed-activities/${activityId}`;
    const current = () => request(httpServer(app)).get(managed).set('Authorization', creatorAuth);
    const submit = (operationKey: string, expectedWorkflowRevision: number, locationText: string) =>
      request(httpServer(app))
        .post(`${managed}/change-reviews`)
        .set('Authorization', creatorAuth)
        .send({
          operationKey,
          expectedWorkflowRevision,
          confirmation: true,
          activityPatch: {},
          sessions: {
            create: [],
            update: [{ sessionId, locationText, longitude: 114.13, latitude: 22.58 }],
            cancel: [],
          },
          positions: { create: [], update: [], cancel: [] },
        });
    const approve = (reviewId: string, operationKey: string) =>
      request(httpServer(app))
        .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/approve`)
        .set('Authorization', reviewerAuth)
        .send({ operationKey });

    const initial = await request(httpServer(app))
      .post(`${managed}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'st1-057-initial', confirmation: true })
      .expect(200);
    await approve(initial.body.data.id as string, 'st1-057-initial-approve').expect(200);
    const opened = (await current().expect(200)).body.data.activity.workflowRevision as number;
    const first = await submit('st1-057-first-change', opened, '新南门').expect(200);
    await approve(first.body.data.id as string, 'st1-057-first-approve').expect(200);
    const latest = (await current().expect(200)).body.data.activity.workflowRevision as number;
    expect(latest).toBe(opened + 1);

    const replay = await submit('st1-057-first-change', opened, '新南门').expect(200);
    expect(replay.body.data).toMatchObject({ id: first.body.data.id, status: 'approved' });
    expectBizError(
      await submit('st1-057-second-change', opened, '旧标签西门'),
      BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
    );
    expect(
      await prisma.activityPublishReview.count({ where: { activityId, requestType: 'change' } }),
    ).toBe(1);
    await expect(
      prisma.activitySession.findUniqueOrThrow({
        where: { id: sessionId },
        select: { locationText: true },
      }),
    ).resolves.toEqual({ locationText: '新南门' });

    const fresh = await submit('st1-057-second-change', latest, '刷新后会场').expect(200);
    expect(fresh.body.data).toMatchObject({ status: 'pending', baseRevision: latest });
  });

  it('rejects stale change proposals and leaves critical published fields behind review', async () => {
    // P2-14 刀 A:coverImageUrl / galleryImageUrls 从本闭集移出。
    // ⚠️ 这**不是**「已发布活动不能再改封面」——它们已不是 UpdateActivityDto 的字段,
    // 改封面走 PUT :id/cover(该端点刻意不加状态闸,逐字保留原先的可直改行为)。
    expect(PUBLISHED_ACTIVITY_DISPLAY_FIELDS).toEqual(['description', 'registrationNotes']);
    for (const criticalField of [
      'title',
      'startAt',
      'endAt',
      'capacity',
      'statusCode',
      'organizationId',
      'templateVersionId',
      'content',
    ]) {
      expect(PUBLISHED_ACTIVITY_DISPLAY_FIELDS as readonly string[]).not.toContain(criticalField);
    }
    const { activityId, sessionId } = await createDraftWithLiveSession();
    const initial = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'batch3-2-initial-0002', confirmation: true });
    expect(initial.status).toBe(200);
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${initial.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ operationKey: 'batch3-2-approve-0002' })
      .expect(200);

    const display = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', creatorAuth)
      .send({ description: '已发布活动的展示说明' });
    expect(display.status).toBe(200);
    const title = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', creatorAuth)
      .send({ title: '已发布活动的展示标题' });
    expectBizError(title, BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
    const content = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', creatorAuth)
      .send({ content: { format: 'markdown', body: '已发布的正文' } });
    expectBizError(content, BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
    const critical = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', creatorAuth)
      .send({ capacity: 99 });
    expectBizError(critical, BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);

    const crossOrganization = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send({
        operationKey: 'batch3-2-change-cross-organization-0001',
        confirmation: true,
        activityPatch: { organizationId: 'another-organization-id' },
        sessions: { create: [], update: [], cancel: [] },
        positions: { create: [], update: [], cancel: [] },
      });
    expectBizError(crossOrganization, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);

    const proposal = {
      operationKey: 'batch3-2-change-0001',
      confirmation: true,
      activityPatch: { title: '提案内标题' },
      sessions: {
        create: [],
        update: [{ sessionId, locationText: '提案内会场', longitude: 114.13, latitude: 22.58 }],
        cancel: [],
      },
      positions: { create: [], update: [], cancel: [] },
    };
    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send(proposal);
    expect(submitted.status).toBe(200);
    const replay = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send(proposal);
    expect(replay.body.data.id).toBe(submitted.body.data.id);
    const conflict = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send({ ...proposal, activityPatch: { title: '相同 key 的另一份提案' } });
    expect(conflict.status).toBe(409);

    await prisma.activity.update({
      where: { id: activityId },
      data: { description: '审批前的越带修改' },
    });
    const stale = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, operationKey: 'batch3-2-approve-stale' });
    expectBizError(stale, BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
  });

  it('直接扩场只唤起本场队首，写入通知后失败则整笔回滚', async () => {
    const { activityId, sessionId } = await createDraftWithLiveSession();
    const other = await createLiveSession(activityId, 'unaffected');
    const root = '/api/app/v1/my/managed-activities/' + activityId;
    const direct = '/api/app/v1/my/managed-activities/effective/' + activityId;
    const post = (path: string, auth: string, body: object) =>
      request(httpServer(app)).post(path).set('Authorization', auth).send(body);
    const { title } = await prisma.activity.update({
      where: { id: activityId },
      data: { capacity: 4 },
    });
    await prisma.activitySession.updateMany({
      where: { activityId },
      data: { capacity: 1 },
    });
    const initial = await post(root + '/publish-reviews', creatorAuth, {
      operationKey: 'initial-' + activityId,
      confirmation: true,
    }).expect(200);
    await post(
      '/api/admin/v1/activity-publish-reviews/' + initial.body.data.id + '/approve',
      reviewerAuth,
      {
        operationKey: 'initial-approve-' + activityId,
      },
    ).expect(200);

    async function join(target: string, suffix: string, status: string) {
      const key = 'direct-exp-' + suffix;
      const user = await createTestUser(app, { username: key, role: Role.USER });
      const member = await prisma.member.create({
        data: { memberNo: key, ...memberIdentityData(key), gradeCode: 'level-3' },
      });
      await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
      const auth = (await loginAs(app, user.username)).authHeader;
      const invite = await post(root + '/invitations', creatorAuth, {
        sessionId: target,
        memberId: member.id,
        expiresAt: '2099-07-30T12:00:00.000Z',
      }).expect(201);
      await post(
        '/api/app/v1/my/activity-invitations/' + invite.body.data.invitationId + '/accept',
        auth,
        {
          operationKey: 'accept-' + key,
          formVersion: null,
          answers: [],
          preferences: [{ sessionId: target, positionIds: [] }],
        },
      ).expect(201);
      const row = await prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { activityId, sessionId: target, memberId: member.id },
      });
      expect(row.currentStatusCode).toBe(status);
      return row;
    }
    await join(other, 'other-holder', 'pass');
    const untouched = await join(other, 'other-first', 'waitlisted');
    await join(sessionId, 'holder', 'pass');
    const first = await join(sessionId, 'first', 'waitlisted');
    const ids = [first.registrationId, untouched.registrationId];
    const inspect = async () => ({
      root: await prisma.activity.findUniqueOrThrow({ where: { id: activityId } }),
      sessions: await prisma.activitySession.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      buckets: await prisma.activityCapacityBucket.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      occupied: await prisma.capacityReservation.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      identities: await prisma.activityParticipationIdentity.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      revisions: await prisma.activityParticipationRevision.count({
        where: { identityId: { in: [first.id, untouched.id] } },
      }),
      headers: await prisma.activityRegistration.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      reviews: await prisma.activityPublishReview.count({ where: { activityId } }),
      audits: await prisma.auditLog.count({
        where: { event: 'registration.review', resourceId: { in: ids } },
      }),
      notices: await prisma.notificationOutboxIntent.findMany({
        where: { aggregateId: { in: ids }, eventKey: { startsWith: 'waitlist-promote:' } },
        select: { eventKey: true, destinationRef: true, payload: true },
      }),
    });
    const before = await inspect();
    expect(before.notices).toEqual([]);
    const change = { intent: 'change_now', change: { sessionId, capacity: 2 } };
    const preview = await post(direct + '/preview', creatorAuth, change).expect(200);
    const confirm = () =>
      post(direct + '/confirm', creatorAuth, {
        ...change,
        confirmation: true,
        operationKey: 'direct-expand-' + activityId,
        expectedSnapshotHash: preview.body.data.snapshotHash,
      });
    expect(await inspect()).toEqual(before);
    const producer = app.get(ActivityNotificationProducer);
    const enqueue = producer.enqueueWaitlistPromotions.bind(producer);
    let wrote = false;
    const failure = jest
      .spyOn(producer, 'enqueueWaitlistPromotions')
      .mockImplementationOnce(async (tx, input) => {
        await enqueue(tx, input);
        wrote =
          (await tx.notificationOutboxIntent.count({
            where: {
              aggregateId: first.registrationId,
              eventKey: { startsWith: 'waitlist-promote:' },
            },
          })) === 1;
        throw new Error('rollback after enqueue');
      });
    try {
      await confirm().expect(500);
      expect(wrote).toBe(true);
    } finally {
      failure.mockRestore();
    }
    expect(await inspect()).toEqual(before);
    const receipt = await confirm().expect(200);
    const after = await inspect();
    expect(after.occupied).toEqual(before.occupied);
    expect(after.buckets.find((b) => b.scopeId === sessionId)).toMatchObject({
      capacity: 2,
      occupied: 1,
    });
    expect(after.buckets.filter((b) => b.scopeId !== sessionId)).toEqual(
      before.buckets.filter((b) => b.scopeId !== sessionId),
    );
    expect(after.identities.filter((i) => i.id !== first.id)).toEqual(
      before.identities.filter((i) => i.id !== first.id),
    );
    expect(after.identities.find((i) => i.id === first.id)).toMatchObject({
      currentStatusCode: 'pending',
      currentRevision: first.currentRevision + 1,
      populationIncluded: false,
      capacityReservationId: null,
    });
    expect(after.revisions).toBe(before.revisions + 1);
    expect(after.audits).toBe(before.audits + 1);
    expect(after.reviews).toBe(before.reviews + 1);
    expect(after.notices).toHaveLength(1);
    expect(after.notices[0].destinationRef).toBe(first.memberId);
    expect(after.notices[0].payload).toMatchObject({
      title: '候补已递补',
      body: '您报名的「' + title + '」已从候补递补，现已进入待审核。',
    });
    const version = 'direct:' + receipt.body.data.receiptId;
    expect(readRecipientFreezeStamp(after.notices[0].payload)).toMatchObject({
      cohortKey: 'waitlist-promote:' + version,
      basisKind: 'registration-roster',
      basisRef: [version],
      cohortSize: 1,
    });
    expect((await confirm().expect(200)).body.data).toEqual(receipt.body.data);
    expect(await inspect()).toEqual(after);
  });

  // Only the formal change proposal accepts positions.update. All four applicants accept real invites.
  it.each(['reject', 'withdraw'])('纯岗位扩容只恢复第一人，%s 后恢复第二人', async (exit) => {
    const { activityId, sessionId } = await createDraftWithLiveSession();
    const root = '/api/app/v1/my/managed-activities/' + activityId;
    const post = (path: string, auth: string, body: object) =>
      request(httpServer(app)).post(path).set('Authorization', auth).send(body);
    // Fixture only before publication. Neither the accepted applications nor the projected buckets are seeded.
    await prisma.activity.update({ where: { id: activityId }, data: { capacity: 4 } });
    await prisma.activitySession.update({ where: { id: sessionId }, data: { capacity: 3 } });
    const positionId = await createSessionPosition(activityId, sessionId, 'expand');
    await prisma.activitySessionPosition.update({
      where: { id: positionId },
      data: { capacity: 1 },
    });
    const initial = await post(root + '/publish-reviews', creatorAuth, {
      operationKey: 'publish-' + activityId,
      confirmation: true,
    }).expect(200);
    const approve = (id: string) =>
      post('/api/admin/v1/activity-publish-reviews/' + id + '/approve', reviewerAuth, {
        operationKey: 'approve-' + id,
      }).expect(200);
    await approve(initial.body.data.id as string);
    async function accept(i: number) {
      const key = 'exp-' + exit + '-' + i;
      const user = await createTestUser(app, { username: key, role: Role.USER });
      const member = await prisma.member.create({
        data: { memberNo: key, ...memberIdentityData(key), gradeCode: 'level-3' },
      });
      await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
      const auth = (await loginAs(app, key)).authHeader;
      const invite = await post(root + '/invitations', creatorAuth, {
        sessionId,
        positionId,
        memberId: member.id,
        expiresAt: '2099-07-30T12:00:00.000Z',
      }).expect(201);
      await post(
        '/api/app/v1/my/activity-invitations/' + invite.body.data.invitationId + '/accept',
        auth,
        {
          operationKey: 'accept-' + key,
          formVersion: null,
          answers: [],
          preferences: [{ sessionId, positionIds: [positionId] }],
        },
      ).expect(201);
      const read = () =>
        prisma.activityParticipationIdentity.findFirstOrThrow({
          where: { activityId, sessionId, memberId: member.id },
        });
      const identity = await read();
      expect(identity.currentStatusCode).toBe(i === 0 ? 'pass' : 'waitlisted');
      return { auth, read, id: identity.registrationId, identity };
    }
    const holder = await accept(0),
      first = await accept(1),
      second = await accept(2);
    const list = async () =>
      (
        await request(httpServer(app))
          .get(root + '/registrations?reviewPendingOnly=true&pageSize=1')
          .set('Authorization', creatorAuth)
          .expect(200)
      ).body.data;
    const occupied = () =>
      prisma.capacityReservation.findMany({
        where: { bucket: { activityId }, status: 'active' },
        orderBy: { id: 'asc' },
      });
    const before = await occupied();
    expect(before).toHaveLength(3);
    const proposal = await post(root + '/change-reviews', creatorAuth, {
      operationKey: 'expand-' + activityId,
      confirmation: true,
      activityPatch: {},
      sessions: { create: [], update: [], cancel: [] },
      positions: { create: [], update: [{ sessionId, positionId, capacity: 2 }], cancel: [] },
    }).expect(200);
    expect((await list()).total).toBe(0);
    expect(await first.read()).toEqual(first.identity);
    const id = proposal.body.data.id as string;
    const receipt = await approve(id);
    expect(
      await prisma.activityCapacityBucket.findFirstOrThrow({
        where: { activityId, scopeId: positionId },
      }),
    ).toMatchObject({ capacity: 2, occupied: 1 });
    const assertHead = async (person: typeof first) => {
      const page = await list();
      expect(page.total).toBe(1);
      expect(page.items[0]).toMatchObject({
        registrationId: person.id,
        reviewTargets: [
          {
            participationIdentityId: person.identity.id,
            sessionId,
            canApprove: true,
            canReject: true,
          },
        ],
      });
      expect(await person.read()).toMatchObject({
        currentStatusCode: 'pending',
        currentRevision: person.identity.currentRevision + 1,
        populationIncluded: false,
        capacityReservationId: null,
      });
      expect(await occupied()).toEqual(before);
      expect(await holder.read()).toEqual(holder.identity);
      expect(
        await prisma.notificationOutboxIntent.count({
          where: { aggregateId: person.id, eventKey: { startsWith: 'waitlist-promote:' } },
        }),
      ).toBe(1);
      const notice = await prisma.notificationOutboxIntent.findFirstOrThrow({
        where: { aggregateId: person.id, eventKey: { startsWith: 'waitlist-promote:' } },
        select: { destinationRef: true, payload: true },
      });
      expect(notice.destinationRef).toBe(person.identity.memberId);
      expect(notice.payload).toMatchObject({
        title: '候补已递补',
        body: '您报名的「第 3 批发布提案活动 ' + sequence + '」已从候补递补，现已进入待审核。',
      });
      if (person.id === first.id) {
        expect(readRecipientFreezeStamp(notice.payload)).toMatchObject({
          cohortKey: 'waitlist-promote:review:' + id,
          basisKind: 'registration-roster',
          basisRef: ['review:' + id],
          cohortSize: 1,
        });
      }
      expect(
        await prisma.auditLog.count({
          where: {
            resourceId: person.id,
            event: 'registration.review',
            context: { path: ['extra', 'operation'], equals: 'allocation_promotion' },
          },
        }),
      ).toBe(1);
    };
    await assertHead(first);
    expect((await approve(id)).body.data).toEqual(receipt.body.data);
    await assertHead(first);
    expect(await second.read()).toEqual(second.identity);
    const late = await accept(3);
    await assertHead(first);
    if (exit === 'reject')
      await request(httpServer(app))
        .patch(root + '/registrations/' + first.id + '/sessions/' + sessionId + '/reject')
        .set('Authorization', creatorAuth)
        .send({
          participationIdentityId: first.identity.id,
          expectedIdentityRevision: (await first.read()).currentRevision,
          operationKey: 'reject-' + first.id,
          reviewNote: '拒绝',
        })
        .expect(200);
    else
      await request(httpServer(app))
        .patch('/api/app/v1/my/registrations/' + first.id + '/cancel')
        .set('Authorization', first.auth)
        .send({ cancelReason: '退出' })
        .expect(200);
    await assertHead(second);
    expect(await late.read()).toEqual(late.identity);
    await request(httpServer(app))
      .patch(root + '/registrations/' + second.id + '/sessions/' + sessionId + '/approve')
      .set('Authorization', creatorAuth)
      .send({
        participationIdentityId: second.identity.id,
        expectedIdentityRevision: (await second.read()).currentRevision,
        operationKey: 'approve-' + second.id,
      })
      .expect(200);
    expect((await second.read()).currentStatusCode).toBe('pass');
    expect(await occupied()).toHaveLength(6);
    expect(await late.read()).toEqual(late.identity);
  });

  it('AUD-0043 freezes the active signup roster when an approved change reschedules an activity', async () => {
    const { activityId, sessionId } = await createDraftWithLiveSession();
    const initial = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'aud0043-publish', confirmation: true })
      .expect(200);
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${initial.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ operationKey: 'aud0043-publish-approval' })
      .expect(200);

    // The current signup headers and their separate settlement projections model the four
    // established roster states before the organizer changes the schedule.
    const members = [];
    for (const status of ['pending', 'pass', 'waitlisted', 'cancelled']) {
      const member = await prisma.member.create({
        data: {
          memberNo: `aud0043-${status}`,
          ...memberIdentityData(`AUD-0043 ${status}`),
          gradeCode: 'level-3',
        },
      });
      const user = await createTestUser(app, { username: `aud0043-${status}`, role: Role.USER });
      await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
      const auth = (await loginAs(app, user.username)).authHeader;
      const registration = await prisma.activityRegistration.create({
        data: {
          activityId,
          memberId: member.id,
          statusCode: status,
          statusSummaryCode: status === 'cancelled' ? 'cancelled' : 'active',
          sourceCode: 'self',
          cancelledAt: status === 'cancelled' ? new Date() : null,
        },
      });
      await prisma.activityParticipationIdentity.create({
        data: {
          activityId,
          sessionId,
          registrationId: registration.id,
          memberId: member.id,
          currentStatusCode: status,
          populationIncluded: status === 'pass',
        },
      });
      members.push({ id: member.id, registrationId: registration.id, status, auth });
    }

    const newEndAt = '2099-08-01T06:00:00.000Z';
    const proposal = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send({
        operationKey: 'aud0043-reschedule',
        confirmation: true,
        activityPatch: { endAt: newEndAt },
        sessions: { create: [], update: [{ sessionId, endAt: newEndAt }], cancel: [] },
        positions: { create: [], update: [], cancel: [] },
      })
      .expect(200);
    const reviewId = proposal.body.data.id as string;
    const approvalPath = `/api/admin/v1/activity-publish-reviews/${reviewId}/approve`;
    const approval = { operationKey: 'aud0043-reschedule-approval' };
    await request(httpServer(app))
      .post(approvalPath)
      .set('Authorization', reviewerAuth)
      .send(approval)
      .expect(200);
    const changed = await prisma.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: { endAt: true },
    });
    expect(changed.endAt.toISOString()).toBe(newEndAt);

    const readIntents = () =>
      prisma.notificationOutboxIntent.findMany({
        where: {
          aggregateId: activityId,
          eventKey: { startsWith: `activity-change:${activityId}:review:${reviewId}:` },
        },
        orderBy: { eventKey: 'asc' },
        select: { eventKey: true, destinationRef: true, payload: true },
      });
    const intents = await readIntents();

    // An approval replay/effect worker must continue using the original frozen snapshot.
    await prisma.activityRegistration.update({
      where: { id: members[0].registrationId },
      data: { statusCode: 'cancelled', statusSummaryCode: 'cancelled', cancelledAt: new Date() },
    });
    await request(httpServer(app))
      .post(approvalPath)
      .set('Authorization', reviewerAuth)
      .send(approval)
      .expect(200);
    expect(await readIntents()).toEqual(intents);

    const worker = app.get(NotificationOutboxWorker);
    for (const intent of intents) {
      expect(intent.payload).toMatchObject({ channels: ['in-app'] });
      expect(readRecipientFreezeStamp(intent.payload)).toMatchObject({
        basisKind: 'registration-roster',
        cohortKey: `activity-change:${activityId}:review:${reviewId}`,
      });
      await worker.drainEventKeyOrThrow(intent.eventKey);
    }

    const receipts = [];
    for (const member of members) {
      const inbox = await request(httpServer(app))
        .get('/api/app/v1/notifications')
        .set('Authorization', member.auth)
        .expect(200);
      const noticeCount = (inbox.body.data.items as Array<{ title: string }>).filter(
        (item) => item.title === '活动安排已变更',
      ).length;
      receipts.push({
        status: member.status,
        queued: intents.filter((intent) => intent.destinationRef === member.id).length,
        visibleInInbox: noticeCount,
      });
    }
    expect(receipts).toEqual([
      { status: 'pending', queued: 1, visibleInInbox: 1 },
      { status: 'pass', queued: 1, visibleInInbox: 1 },
      { status: 'waitlisted', queued: 1, visibleInInbox: 1 },
      { status: 'cancelled', queued: 0, visibleInInbox: 0 },
    ]);
  });

  it('revalidates activity Markdown images that expired after submission', async () => {
    const { activityId } = await createDraftWithLiveSession();
    const initial = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'batch3-2-markdown-initial', confirmation: true })
      .expect(200);
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${initial.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ operationKey: 'batch3-2-markdown-approve-initial' })
      .expect(200);
    const creator = await prisma.user.findUniqueOrThrow({
      where: { username: 'batch3-slice2-creator' },
      select: { id: true },
    });
    const attachment = await prisma.attachment.create({
      data: {
        key: 'attachments/activity-review-fixture/scene.png',
        originalName: 'scene.png',
        mime: 'image/png',
        size: 7,
        uploadedBy: creator.id,
        ownerType: 'activity',
        ownerId: activityId,
      },
    });
    await prisma.storageObject.create({
      data: {
        key: attachment.key,
        state: 'available',
        source: 'attachment_signed_upload',
        providerType: 'LOCAL',
        localNamespace: 'activity-review-fixture',
        expectedSize: 7n,
        actualSize: 7n,
        expectedMime: attachment.mime,
        resourceType: 'attachment',
        resourceId: attachment.id,
        verifiedAt: new Date(),
        presentAt: new Date(),
        lastProviderCheckedAt: new Date(),
      },
    });
    const content = { format: 'markdown', body: `![集合点](attachment:${attachment.id})` };
    const proposed = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send({
        operationKey: 'batch3-2-markdown-change',
        confirmation: true,
        activityPatch: { content },
        sessions: { create: [], update: [], cancel: [] },
        positions: { create: [], update: [], cancel: [] },
      })
      .expect(200);
    const reviewId = proposed.body.data.id as string;
    const approve = () =>
      request(httpServer(app))
        .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/approve`)
        .set('Authorization', reviewerAuth)
        .send({ operationKey: 'batch3-2-markdown-approve-change' });
    const previous = await prisma.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: { content: true },
    });
    await prisma.attachment.update({
      where: { id: attachment.id },
      data: { expireAt: new Date('2000-01-01T00:00:00Z') },
    });
    expectBizError(await approve(), BizCode.ATTACHMENT_NOT_FOUND);
    expect(
      await prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { content: true },
      }),
    ).toEqual(previous);
    await prisma.attachment.update({ where: { id: attachment.id }, data: { expireAt: null } });
    await approve().expect(200);
    expect(
      await prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { content: true },
      }),
    ).toEqual({ content });
  });

  it('applies one complete session/position collection proposal and exposes its full review detail', async () => {
    const { activityId, sessionId } = await createDraftWithLiveSession();
    const updatedPositionId = await createSessionPosition(activityId, sessionId, 'update');
    const cancelledPositionId = await createSessionPosition(activityId, sessionId, 'cancel');
    const cancelledSessionId = await createLiveSession(activityId, 'cancel');

    const initial = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'batch3-2-initial-0003', confirmation: true })
      .expect(200);
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${initial.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, operationKey: 'batch3-2-approve-0003' })
      .expect(200);

    const ambiguousSessionRef = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send({
        operationKey: 'batch3-2-change-ambiguous-session-ref-0003',
        confirmation: true,
        activityPatch: { title: '不得把 clientRef 撞到既有 sessionId' },
        sessions: {
          create: [
            {
              clientRef: sessionId,
              code: 'ambiguous-session-0003',
              name: '不应接受的歧义新场次',
              startAt: '2099-08-01T01:00:00.000Z',
              endAt: '2099-08-01T05:00:00.000Z',
              locationText: '歧义会场',
              ...sessionMapPoint,
              checkInOpenAt: '2099-08-01T00:30:00.000Z',
              checkInCloseAt: '2099-08-01T02:00:00.000Z',
              checkOutOpenAt: '2099-08-01T03:00:00.000Z',
              checkOutCloseAt: '2099-08-01T05:00:00.000Z',
              locationRequired: false,
            },
          ],
          update: [],
          cancel: [],
        },
        positions: {
          create: [
            {
              sessionId,
              code: 'ambiguous-position-0003',
              name: '不应挂到旧场次',
              attendanceRoleCode,
              capacity: 1,
              startAt: '2099-08-01T01:30:00.000Z',
              endAt: '2099-08-01T04:30:00.000Z',
            },
          ],
          update: [],
          cancel: [],
        },
      });
    expectBizError(ambiguousSessionRef, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);

    const createdSessionRef = 'batch3-new-session-0003';
    const change = {
      operationKey: 'batch3-2-change-0003',
      confirmation: true,
      activityPatch: { title: '完整集合提案后的活动标题' },
      sessions: {
        create: [
          {
            clientRef: createdSessionRef,
            code: 'new-session-0003',
            name: '提案新增场次',
            startAt: '2099-08-01T01:00:00.000Z',
            endAt: '2099-08-01T05:00:00.000Z',
            locationText: '提案新增会场',
            ...sessionMapPoint,
            checkInOpenAt: '2099-08-01T00:30:00.000Z',
            checkInCloseAt: '2099-08-01T02:00:00.000Z',
            checkOutOpenAt: '2099-08-01T03:00:00.000Z',
            checkOutCloseAt: '2099-08-01T05:00:00.000Z',
            locationRequired: false,
          },
        ],
        update: [{ sessionId, name: '提案更新主场次' }],
        cancel: [{ sessionId: cancelledSessionId }],
      },
      positions: {
        create: [
          {
            sessionId: createdSessionRef,
            code: 'new-position-0003',
            name: '提案新增岗位',
            attendanceRoleCode,
            capacity: 2,
            startAt: '2099-08-01T01:30:00.000Z',
            endAt: '2099-08-01T04:30:00.000Z',
          },
        ],
        update: [{ sessionId, positionId: updatedPositionId, name: '提案更新岗位' }],
        cancel: [{ sessionId, positionId: cancelledPositionId }],
      },
    };
    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send(change)
      .expect(200);

    const detail = await request(httpServer(app))
      .get(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}`)
      .set('Authorization', reviewerAuth)
      .expect(200);
    expect(detail.body.data).toMatchObject({
      id: submitted.body.data.id,
      snapshot: expect.objectContaining({ schemaVersion: 7 }),
      changeDiff: expect.objectContaining({
        kind: 'proposal-v7',
        activityFields: expect.arrayContaining(['title']),
        sessions: expect.objectContaining({
          create: expect.arrayContaining([expect.objectContaining({ code: 'new-session-0003' })]),
        }),
      }),
      affectedMemberCount: 0,
    });

    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, operationKey: 'batch3-2-approve-0003-change' })
      .expect(200);

    const [
      activity,
      updatedSession,
      cancelledSession,
      createdSession,
      updatedPosition,
      cancelledPosition,
    ] = await Promise.all([
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { title: true, workflowRevision: true },
      }),
      prisma.activitySession.findUniqueOrThrow({
        where: { id: sessionId },
        select: { name: true },
      }),
      prisma.activitySession.findUniqueOrThrow({
        where: { id: cancelledSessionId },
        select: { statusCode: true },
      }),
      prisma.activitySession.findFirstOrThrow({
        where: { activityId, code: 'new-session-0003', deletedAt: null },
        select: { id: true, statusCode: true },
      }),
      prisma.activitySessionPosition.findUniqueOrThrow({
        where: { id: updatedPositionId },
        select: { name: true },
      }),
      prisma.activitySessionPosition.findUniqueOrThrow({
        where: { id: cancelledPositionId },
        select: { deletedAt: true },
      }),
    ]);
    expect(activity).toEqual({ title: '完整集合提案后的活动标题', workflowRevision: 2 });
    expect(updatedSession).toEqual({ name: '提案更新主场次' });
    expect(cancelledSession).toEqual({ statusCode: 'cancelled' });
    expect(createdSession.statusCode).toBe('scheduled');
    expect(updatedPosition).toEqual({ name: '提案更新岗位' });
    expect(cancelledPosition.deletedAt).toEqual(expect.any(Date));
    await expect(
      prisma.activitySessionPosition.findFirst({
        where: { sessionId: createdSession.id, code: 'new-position-0003', deletedAt: null },
        select: { name: true },
      }),
    ).resolves.toEqual({ name: '提案新增岗位' });
    await expect(
      prisma.activityRuleSnapshot.findMany({
        where: { activityId },
        orderBy: { workflowRevision: 'asc' },
        select: { workflowRevision: true, createdByReviewId: true },
      }),
    ).resolves.toEqual([
      { workflowRevision: 1, createdByReviewId: initial.body.data.id },
      { workflowRevision: 2, createdByReviewId: submitted.body.data.id },
    ]);
  });

  it('makes return idempotent and rejects a SUPER_ADMIN reviewing their own proposal', async () => {
    const { activityId } = await createDraftWithLiveSession();
    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'batch3-2-initial-0004', confirmation: true })
      .expect(200);

    const selfApprove = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/approve`)
      .set('Authorization', creatorAuth)
      .send({ requiresInsuranceConfirmed: true, operationKey: 'batch3-2-self-approve-0004' });
    expectBizError(selfApprove, BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN);

    const returnPayload = {
      reviewNote: '请补充发布说明',
      operationKey: 'batch3-2-return-0004',
    };
    const returned = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/return`)
      .set('Authorization', reviewerAuth)
      .send(returnPayload)
      .expect(200);
    expect(returned.body.data).toMatchObject({ id: submitted.body.data.id, status: 'returned' });
    const replay = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/return`)
      .set('Authorization', reviewerAuth)
      .send(returnPayload)
      .expect(200);
    expect(replay.body.data.id).toBe(submitted.body.data.id);
    const conflict = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/return`)
      .set('Authorization', reviewerAuth)
      .send({ ...returnPayload, reviewNote: '同 key 的另一条打回说明' });
    expectBizError(conflict, BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT);
  });

  it('reports template as a distinct resolution source', async () => {
    const legacyTemplate = await prisma.activityTemplate.create({
      data: {
        code: 'batch3-slice2-template-source',
        name: '第 3 批模板来源',
        activityTypeCode,
        statusCode: 'active',
        version: 1,
        defaultRegistrationModeCode: 'template_registration',
      },
    });
    const { activityId } = await createDraftWithLiveSession();

    const resolution = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activityId}/template-resolution`)
      .set('Authorization', creatorAuth)
      .expect(200);
    expect(resolution.body.data).toMatchObject({
      templateVersionId: legacyTemplate.id,
      activity: {
        registrationModeCode: {
          value: 'template_registration',
          source: 'template',
        },
      },
    });
  });

  it('keeps an explicitly selected retired future Version across the read and proposal projections', async () => {
    sequence += 1;
    const fixture = `batch3-slice2-a5-${sequence}`;
    const selectedDefinition = { kind: 'a5-selected-template', revision: sequence };
    const { selectedTemplate, newerLegacyTemplate } = await prisma.$transaction(async (tx) => {
      const family = await tx.activityTemplateFamily.create({
        data: {
          code: `${fixture}-family`,
          name: 'A5 显式选择模板族',
          categoryCode: 'volunteer',
          scopeTypeCode: 'organization',
          statusCode: 'active',
        },
      });
      const draft = await tx.activityTemplate.create({
        data: {
          code: `${fixture}-selected`,
          name: 'A5 已选 future Version',
          activityTypeCode,
          statusCode: 'draft',
          version: 1,
          familyId: family.id,
          schemaVersion: 1,
          definitionJson: selectedDefinition,
          definitionHash: computeActivityTemplateDefinitionHash({
            schemaVersion: 1,
            definition: selectedDefinition,
          }),
          effectiveFrom: new Date('2099-07-01T00:00:00.000Z'),
          defaultRegistrationModeCode: 'a5_selected_registration',
          defaultArchiveWaitingDays: 19,
        },
      });
      await tx.activityTemplate.update({
        where: { id: draft.id },
        data: { statusCode: 'active' },
      });
      const selectedTemplate = await tx.activityTemplate.update({
        where: { id: draft.id },
        data: { statusCode: 'retired' },
      });
      const newerLegacyTemplate = await tx.activityTemplate.create({
        data: {
          code: `${fixture}-newer-legacy`,
          name: 'A5 更新的 legacy active 模板',
          activityTypeCode,
          statusCode: 'active',
          version: 100_000 + sequence,
          defaultRegistrationModeCode: 'a5_newer_legacy_registration',
          defaultArchiveWaitingDays: 31,
        },
      });
      return { selectedTemplate, newerLegacyTemplate };
    });
    const { activityId } = await createDraftWithLiveSession();
    await prisma.activity.update({
      where: { id: activityId },
      data: { selectedTemplateVersionId: selectedTemplate.id },
    });

    const resolution = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activityId}/template-resolution`)
      .set('Authorization', creatorAuth)
      .expect(200);
    expect(resolution.body.data).toMatchObject({
      templateVersionId: selectedTemplate.id,
      activity: {
        registrationModeCode: { value: 'a5_selected_registration', source: 'template' },
      },
    });
    expect(resolution.body.data.templateVersionId).not.toBe(newerLegacyTemplate.id);

    const initial = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', creatorAuth)
      .send({ operationKey: 'batch3-2-a5-initial-0001', confirmation: true })
      .expect(200);
    expect(initial.body.data.snapshot).toMatchObject({
      templateVersionId: selectedTemplate.id,
      resolvedConfig: {
        templateVersionId: selectedTemplate.id,
        activity: {
          registrationModeCode: { value: 'a5_selected_registration', source: 'template' },
        },
      },
    });

    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${initial.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, operationKey: 'batch3-2-a5-approve-0001' })
      .expect(200);
    const ruleSnapshot = await prisma.activityRuleSnapshot.findFirstOrThrow({
      where: { activityId, createdByReviewId: initial.body.data.id },
      select: { templateVersionId: true, resolvedConfig: true },
    });
    expect(ruleSnapshot.templateVersionId).toBe(selectedTemplate.id);
    expect(ruleSnapshot.resolvedConfig).toMatchObject({
      templateVersionId: selectedTemplate.id,
      activity: {
        registrationModeCode: { value: 'a5_selected_registration', source: 'template' },
      },
    });

    const change = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/change-reviews`)
      .set('Authorization', creatorAuth)
      .send({
        operationKey: 'batch3-2-a5-change-0001',
        confirmation: true,
        activityPatch: { registrationNotes: 'A5 显式模板只读投影回归' },
        sessions: { create: [], update: [], cancel: [] },
        positions: { create: [], update: [], cancel: [] },
      })
      .expect(200);
    expect(change.body.data.snapshot).toMatchObject({
      templateVersionId: selectedTemplate.id,
      resolvedConfig: {
        templateVersionId: selectedTemplate.id,
        activity: {
          registrationModeCode: { value: 'a5_selected_registration', source: 'template' },
        },
      },
    });
  });
});
