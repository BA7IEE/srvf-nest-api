import { AuthzService } from '../../src/modules/authz/authz.service';
import { ActivityPublishProposalV2Service } from '../../src/modules/activities/activity-publish-proposal-v2.service';
import { AuditLogsService } from '../../src/modules/audit-logs/audit-logs.service';
import type { Prisma } from '@prisma/client';
import { ActivityPublishReviewAuditRecorder } from '../../src/modules/activities/activity-publish-review-audit-recorder';
import { RBAC_SEED_CATALOG } from '../../prisma/seed';
import { NotificationOutboxWorker } from '../../src/modules/notifications/notification-outbox.worker';
import { activityMapPoint, sessionMapPoint } from '../helpers/activity-map-location.fixture';
import type { INestApplication } from '@nestjs/common';
import { BindingScopeType, PrismaClient, PrincipalType, Role, UserStatus } from '@prisma/client';
import request from 'supertest';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { ActivityPublishReviewService } from '../../src/modules/activities/activity-publish-review.service';
import { loginAs } from '../fixtures/auth.fixture';
import { grantBizAdminToUser, seedBizAdminPermissionsAndRole } from '../fixtures/biz-admin.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { registerMyPublishReviewCases } from '../helpers/my-activity-publish-reviews.cases';

const AUDIT_META = { requestId: 'activity-review-e2e', ip: null, ua: null };
const APP_MANAGED_ACTIVITIES = '/api/app/v1/my/managed-activities';

describe('activity responsibility workflow gate=true publish review', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reviewService: ActivityPublishReviewService;
  let creatorAuth: string;
  let delegatedCreatorAuth: string;
  let reviewerAuth: string;
  let creatorPayload: CurrentUserPayload;
  let reviewerUserId: string;
  let reviewerMemberId: string;
  let organizationId: string;
  let outsideOrganizationId: string;
  let activityTypeCode: string;
  let attendanceRoleCode: string;
  let sequence = 0;
  const previousGate = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
  const previousAudienceGate = process.env.ACTIVITY_AUDIENCE_TAGS_HTTP_ENABLED;

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    process.env.ACTIVITY_AUDIENCE_TAGS_HTTP_ENABLED = 'true';
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    reviewService = app.get(ActivityPublishReviewService);

    const reviewer = await createTestUser(app, {
      username: 'activity-review-super-admin',
      role: Role.USER,
    });
    reviewerUserId = reviewer.id;
    const creator = await createTestUser(app, {
      username: 'activity-review-creator',
      role: Role.ADMIN,
    });
    const delegatedCreator = await createTestUser(app, {
      username: 'activity-review-delegated-sa',
      role: Role.SUPER_ADMIN,
    });
    const creatorMember = await prisma.member.create({
      data: {
        memberNo: 'activity-review-creator-member',
        ...memberIdentityData('活动审核发起人'),
        gradeCode: 'level-3',
      },
      select: { id: true },
    });
    const reviewerMember = await prisma.member.create({
      data: {
        memberNo: 'activity-review-reviewer-member',
        ...memberIdentityData('活动发布审核员'),
        gradeCode: 'level-3',
      },
      select: { id: true },
    });
    reviewerMemberId = reviewerMember.id;
    await prisma.user.update({
      where: { id: reviewer.id },
      data: { memberId: reviewerMember.id },
    });
    await prisma.user.update({
      where: { id: creator.id },
      data: { memberId: creatorMember.id },
    });

    const bizAdmin = await seedBizAdminPermissionsAndRole(app);
    await seedActivityResponsibilitySystemRoles(app);
    await grantBizAdminToUser(app, creator.id, bizAdmin.bizAdminRoleId);

    const root = await prisma.organization.create({
      data: { name: '活动审核根组织', nodeTypeCode: 'activity-review-root' },
      select: { id: true },
    });
    const organization = await prisma.organization.create({
      data: {
        name: '活动审核执行组织',
        nodeTypeCode: 'activity-review-team',
        parentId: root.id,
      },
      select: { id: true },
    });
    organizationId = organization.id;
    const outsideOrganization = await prisma.organization.create({
      data: {
        name: '活动审核范围外组织',
        nodeTypeCode: 'activity-review-team',
        parentId: root.id,
      },
      select: { id: true },
    });
    outsideOrganizationId = outsideOrganization.id;
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: root.id, descendantId: root.id, depth: 0 },
        { ancestorId: root.id, descendantId: organization.id, depth: 1 },
        { ancestorId: root.id, descendantId: outsideOrganization.id, depth: 1 },
        { ancestorId: organization.id, descendantId: organization.id, depth: 0 },
        {
          ancestorId: outsideOrganization.id,
          descendantId: outsideOrganization.id,
          depth: 0,
        },
      ],
    });
    await prisma.memberOrganizationMembership.create({
      data: { memberId: creatorMember.id, organizationId },
    });

    const activityType = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    activityTypeCode = 'activity-review-training';
    await prisma.dictItem.create({
      data: {
        typeId: activityType.id,
        code: activityTypeCode,
        label: '发布审核训练',
      },
    });
    const attendanceRole = await prisma.dictType.create({
      data: { code: 'attendance_role', label: '考勤角色' },
      select: { id: true },
    });
    attendanceRoleCode = 'activity-review-member';
    await prisma.dictItem.create({
      data: {
        typeId: attendanceRole.id,
        code: attendanceRoleCode,
        label: '活动成员',
      },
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
      data: {
        code: 'activity-review-e2e-reviewer',
        displayName: '活动发布审核员测试角色',
      },
      select: { id: true },
    });
    const reviewerPermissions = await prisma.permission.findMany({
      where: {
        code: {
          in: [
            'activity-review.read.request',
            'activity.publish.record',
            'activity-review.return.request',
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
    delegatedCreatorAuth = (await loginAs(app, delegatedCreator.username)).authHeader;
    reviewerAuth = (await loginAs(app, reviewer.username)).authHeader;
    creatorPayload = {
      id: creator.id,
      username: creator.username,
      role: creator.role,
      status: UserStatus.ACTIVE,
      memberId: creatorMember.id,
    };
  });

  afterAll(async () => {
    await app?.close();
    if (previousGate === undefined) {
      delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
    } else {
      process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = previousGate;
    }
    if (previousAudienceGate === undefined) {
      delete process.env.ACTIVITY_AUDIENCE_TAGS_HTTP_ENABLED;
    } else {
      process.env.ACTIVITY_AUDIENCE_TAGS_HTTP_ENABLED = previousAudienceGate;
    }
  });

  function createPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    sequence += 1;
    return {
      title: `发布审核活动 ${sequence}`,
      activityTypeCode,
      organizationId,
      startAt: '2099-08-01T01:00:00.000Z',
      endAt: '2099-08-01T05:00:00.000Z',
      registrationDeadline: '2099-07-31T12:00:00.000Z',
      location: '深圳',
      ...activityMapPoint,
      allocationModeCode: 'first_come',
      ...overrides,
    };
  }

  async function createActivity(overrides: Record<string, unknown> = {}): Promise<string> {
    const response = await request(httpServer(app))
      .post('/api/admin/v1/activities')
      .set('Authorization', creatorAuth)
      .send(createPayload(overrides));
    expect(response.status).toBe(201);
    expect(response.body.data.initiatorMemberId).toBe(creatorPayload.memberId);
    expect(response.body.data.workflowRevision).toBe(0);
    const activityId = response.body.data.id as string;
    await prisma.activitySession.create({
      data: {
        activityId,
        code: `publish-review-session-${sequence}`,
        name: '发布审核场次',
        startAt: new Date('2099-08-01T01:00:00.000Z'),
        endAt: new Date('2099-08-01T05:00:00.000Z'),
        locationText: '深圳会场',
        ...sessionMapPoint,
        checkInOpenAt: new Date('2099-08-01T00:30:00.000Z'),
        checkInCloseAt: new Date('2099-08-01T02:00:00.000Z'),
        checkOutOpenAt: new Date('2099-08-01T03:00:00.000Z'),
        checkOutCloseAt: new Date('2099-08-01T05:00:00.000Z'),
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
    });
    return activityId;
  }

  async function publishThroughReview(activityId: string): Promise<string> {
    const review = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${review.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true })
      .expect(200);
    return review.id;
  }

  it('names the actual submitter and does not resolve a different frozen organization', async () => {
    const activityId = await createActivity();
    const review = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
    const submitter = await createTestUser(app, {
      username: 'review-display-private-login',
      role: Role.USER,
    });
    await prisma.activityPublishReview.update({
      where: { id: review.id },
      data: {
        submittedByUserId: submitter.id,
        snapshot: {
          activity: { organizationId: outsideOrganizationId, title: '冻结申请' },
        },
      },
    });

    const url = '/api/admin/v1/activity-publish-reviews/' + review.id;
    const unnamed = await request(httpServer(app)).get(url).set('Authorization', reviewerAuth);
    expect(unnamed.status).toBe(200);
    expect(unnamed.body.data).toMatchObject({
      submittedByUserId: submitter.id,
      submittedByDisplayName: null,
      activityTitle: '冻结申请',
      organizationId,
      organizationDisplayName: null,
    });
    expect(JSON.stringify(unnamed.body.data)).not.toContain('review-display-private-login');
    expect(JSON.stringify(unnamed.body.data)).not.toContain('活动审核范围外组织');

    await prisma.user.update({ where: { id: submitter.id }, data: { nickname: '实际代提交人' } });
    const named = await request(httpServer(app)).get(url).set('Authorization', reviewerAuth);
    expect(named.status).toBe(200);
    expect(named.body.data).toMatchObject({
      submittedByUserId: submitter.id,
      submittedByDisplayName: '实际代提交人',
      organizationDisplayName: null,
    });
    await prisma.activityPublishReview.update({
      where: { id: review.id },
      data: { status: 'withdrawn' },
    });
  });

  async function workflowWriteCounts() {
    const [activities, publishReviews, responsibilities, roleBindings, audits] = await Promise.all([
      prisma.activity.count(),
      prisma.activityPublishReview.count(),
      prisma.activityResponsibilityAssignment.count(),
      prisma.roleBinding.count(),
      prisma.auditLog.count(),
    ]);
    return { activities, publishReviews, responsibilities, roleBindings, audits };
  }

  it('formal member creates draft; pending review freezes activity/positions; reviewer returns then approves v2', async () => {
    const activityId = await createActivity();
    const position = await request(httpServer(app))
      .post(`/api/admin/v1/activities/${activityId}/positions`)
      .set('Authorization', creatorAuth)
      .send({
        name: '后勤',
        attendanceRoleCode,
        capacity: 10,
        sortOrder: 1,
      });
    expect(position.status).toBe(201);

    const first = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
    expect(first).toMatchObject({
      activityId,
      requestType: 'initial',
      requestVersion: 1,
      baseRevision: 0,
      status: 'pending',
      directPublish: false,
    });
    expect(first.snapshot).toEqual(
      expect.objectContaining({
        schemaVersion: 1,
        activity: expect.not.objectContaining({ activityPositions: expect.anything() }),
        positions: [
          expect.objectContaining({
            activityPositionId: position.body.data.activityPositionId,
            clientRef: null,
            name: '后勤',
          }),
        ],
      }),
    );

    const frozenActivity = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}`)
      .set('Authorization', creatorAuth)
      .send({ title: '不应直接修改' });
    expectBizError(frozenActivity, BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    const frozenPosition = await request(httpServer(app))
      .patch(
        `/api/admin/v1/activities/${activityId}/positions/${position.body.data.activityPositionId}`,
      )
      .set('Authorization', creatorAuth)
      .send({ name: '不应直接修改岗位' });
    expectBizError(frozenPosition, BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    const frozenDelete = await request(httpServer(app))
      .delete(`/api/admin/v1/activities/${activityId}`)
      .set('Authorization', creatorAuth);
    expectBizError(frozenDelete, BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);

    const outsideActivity = await prisma.activity.create({
      data: {
        title: '范围外待审核活动',
        activityTypeCode,
        organizationId: outsideOrganizationId,
        initiatorMemberId: creatorPayload.memberId,
        startAt: new Date('2099-08-02T01:00:00.000Z'),
        endAt: new Date('2099-08-02T05:00:00.000Z'),
        location: '深圳',
        ...activityMapPoint,
        statusCode: 'draft',
      },
      select: { id: true },
    });
    const outsideReview = await reviewService.submitInitial(
      outsideActivity.id,
      creatorPayload,
      AUDIT_META,
    );
    const list = await request(httpServer(app))
      .get('/api/admin/v1/activity-publish-reviews?status=pending')
      .set('Authorization', reviewerAuth);
    expect(list.status).toBe(200);
    expect(list.body.data.items).toEqual([
      expect.objectContaining({
        id: first.id,
        activityId,
        status: 'pending',
        submittedByDisplayName: '活动审核发起人',
        organizationDisplayName: '活动审核执行组织',
      }),
    ]);
    const outsideDetail = await request(httpServer(app))
      .get(`/api/admin/v1/activity-publish-reviews/${outsideReview.id}`)
      .set('Authorization', reviewerAuth);
    expectBizError(outsideDetail, BizCode.RBAC_FORBIDDEN);
    const detail = await request(httpServer(app))
      .get(`/api/admin/v1/activity-publish-reviews/${first.id}`)
      .set('Authorization', reviewerAuth);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      id: first.id,
      submittedByDisplayName: '活动审核发起人',
      organizationDisplayName: '活动审核执行组织',
    });
    expect(detail.body.data).not.toHaveProperty('submittedBy');
    expect(detail.body.data).not.toHaveProperty('username');

    const returned = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${first.id}/return`)
      .set('Authorization', reviewerAuth)
      .send({ reviewNote: '补充安全说明' });
    expect(returned.status).toBe(200);
    expect(returned.body.data).toMatchObject({
      status: 'returned',
      reviewNote: '补充安全说明',
    });
    await expect(
      prisma.notificationOutboxIntent.findMany({
        where: { aggregateType: 'activity_publish_review', aggregateId: first.id },
        select: { eventType: true, status: true, destinationRef: true },
      }),
    ).resolves.toEqual([
      {
        eventType: 'notification.targeted',
        status: 'pending',
        destinationRef: creatorPayload.memberId,
      },
    ]);

    const edit = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}`)
      .set('Authorization', creatorAuth)
      .send({ title: '补充说明后的活动', organizationId });
    expect(edit.status).toBe(200);
    const second = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
    expect(second).toMatchObject({ requestVersion: 2, status: 'pending', baseRevision: 0 });

    const approved = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${second.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, reviewNote: '同意发布' });
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({
      id: second.id,
      status: 'approved',
      reviewNote: '同意发布',
    });
    await expect(
      prisma.notificationOutboxIntent.findMany({
        where: { aggregateType: 'activity_publish_review', aggregateId: second.id },
        select: { eventType: true, status: true, destinationRef: true },
      }),
    ).resolves.toEqual([
      {
        eventType: 'notification.targeted',
        status: 'pending',
        destinationRef: creatorPayload.memberId,
      },
    ]);
    await expect(publicationIntents(activityId)).resolves.toEqual([]);
    const activity = await prisma.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: { statusCode: true, workflowRevision: true, publishedBy: true },
    });
    expect(activity).toEqual({
      statusCode: 'published',
      workflowRevision: 1,
      publishedBy: expect.any(String),
    });
    await expect(
      prisma.activityResponsibilityAssignment.findFirstOrThrow({
        where: { activityId, responsibilityType: 'owner', status: 'active' },
        select: { memberId: true, assignedByUserId: true, source: true },
      }),
    ).resolves.toEqual({
      memberId: creatorPayload.memberId,
      assignedByUserId: expect.any(String),
      source: 'publish',
    });

    const publishedEdit = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}`)
      .set('Authorization', creatorAuth)
      .send({ title: '已发布不可直改' });
    expectBizError(publishedEdit, BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
    const publishedPositionEdit = await request(httpServer(app))
      .patch(
        `/api/admin/v1/activities/${activityId}/positions/${position.body.data.activityPositionId}`,
      )
      .set('Authorization', creatorAuth)
      .send({ name: '已发布岗位不可直改' });
    expectBizError(publishedPositionEdit, BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
  });

  function publicationIntents(activityId: string) {
    return prisma.notificationOutboxIntent.findMany({
      where: { aggregateType: 'activity', aggregateId: activityId },
      select: { id: true, eventKey: true, eventType: true, destinationRef: true, payload: true },
      orderBy: { eventKey: 'asc' },
    });
  }

  async function submitToVisibleTeam(activityId: string) {
    await request(httpServer(app))
      .put(APP_MANAGED_ACTIVITIES + '/' + activityId + '/metric-selection')
      .set('Authorization', creatorAuth)
      .send({
        operationKey: 'team-metrics-' + activityId,
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      })
      .expect(200);
    await request(httpServer(app))
      .patch('/api/admin/v1/activities/' + activityId + '/publish-with-audience-tags')
      .set('Authorization', creatorAuth)
      .send({ requiresInsuranceConfirmed: true, audienceTagCodes: [] })
      .expect(200);
    return prisma.activityPublishReview.findFirstOrThrow({
      where: { activityId, requestType: 'initial', status: 'pending' },
    });
  }

  it('keeps the publication notice free of place details after a scope and address change', async () => {
    const activityId = await createActivity({
      title: '合成集合地点说明会',
      location: '合成集合点甲',
      isPublicRegistration: true,
    });
    await expect(publicationIntents(activityId)).resolves.toEqual([]);
    const review = await submitToVisibleTeam(activityId);
    await request(httpServer(app))
      .post('/api/admin/v1/activity-publish-reviews/' + review.id + '/approve')
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, operationKey: 'pub33-team-approve' })
      .expect(200);
    const original = await publicationIntents(activityId);
    const members = await prisma.member.findMany({
      where: { status: 'ACTIVE', deletedAt: null },
      select: { id: true },
    });
    const expected = members.map((m) => m.id).sort();
    expect(expected).toEqual(expect.arrayContaining([creatorPayload.memberId, reviewerMemberId]));
    expect(original.map((n) => n.destinationRef).sort()).toEqual(expected);
    for (const notice of original) {
      expect(notice).toMatchObject({
        eventType: 'notification.targeted',
        payload: {
          notificationTypeCode: 'activity-published',
          title: '新活动已发布',
          body: '「合成集合地点说明会」已发布，开始时间 2099-08-01 09:00（北京时间），地点请在活动详情中查看。',
          recipientFreeze: { basisKind: 'all-active-members', cohortSize: expected.length },
        },
      });
    }
    const worker = app.get(NotificationOutboxWorker);
    for (const notice of original) await worker.drainEventKey(notice.eventKey);
    for (const [auth, memberId] of [
      [creatorAuth, creatorPayload.memberId],
      [reviewerAuth, reviewerMemberId],
    ] as const) {
      const own = original.find((notice) => notice.destinationRef === memberId)!;
      const feed = await request(httpServer(app))
        .get('/api/app/v1/notifications')
        .set('Authorization', auth)
        .expect(200);
      const ids = feed.body.data.items.map((item: { id: string }) => item.id) as string[];
      expect(ids.filter((id) => original.some((notice) => notice.id === id))).toEqual([own.id]);
    }
    expect(JSON.stringify(original)).not.toContain('合成集合点甲');

    await prisma.activity.update({
      where: { id: activityId },
      data: { visibilityCode: 'department', location: '合成集合点乙' },
    });
    await expect(publicationIntents(activityId)).resolves.toEqual(original);
  });

  it('explicit publish by the initiator rolls back with audit and retries once', async () => {
    const activityId = await createActivity({
      location: '合成直发集合点',
      registrationDeadline: '2099-08-01T04:00:00.000Z',
      isPublicRegistration: true,
    });
    await request(httpServer(app))
      .put(`${APP_MANAGED_ACTIVITIES}/${activityId}/metric-selection`)
      .set('Authorization', creatorAuth)
      .send({
        operationKey: `direct-publish-metric-selection-${sequence}`,
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      })
      .expect(200);

    const url = '/api/admin/v1/activity-publish-reviews/effective/' + activityId;
    for (const path of ['drafts', activityId + '/target']) {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activity-publish-reviews/effective/' + path)
        .set('Authorization', reviewerAuth)
        .expect(200);
      expect(res.body.data.items).not.toContainEqual(expect.objectContaining({ activityId }));
    }
    expectBizError(
      await request(httpServer(app))
        .post(url + '/preview')
        .set('Authorization', reviewerAuth)
        .send({ intent: 'publish_now' }),
      BizCode.RBAC_FORBIDDEN,
    );
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { code: 'activity.publish.record' },
    });
    const role = await prisma.rbacRole.create({
      data: {
        code: 'direct-initiator-test',
        displayName: '合成发起人直发',
        rolePermissions: { create: { permissionId: permission.id } },
      },
    });
    const binding = await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: creatorPayload.id,
        roleId: role.id,
        scopeType: BindingScopeType.ORGANIZATION,
        scopeOrgId: organizationId,
      },
    });
    try {
      const preview = await request(httpServer(app))
        .post(url + '/preview')
        .set('Authorization', creatorAuth)
        .send({ intent: 'publish_now' })
        .expect(200);
      const command = {
        intent: 'publish_now',
        confirmation: true,
        expectedSnapshotHash: preview.body.data.snapshotHash,
        operationKey: 'effective-publish-' + sequence,
      };
      const confirm = () =>
        request(httpServer(app))
          .post(url + '/confirm')
          .set('Authorization', creatorAuth)
          .send(command);
      expectBizError(
        await request(httpServer(app))
          .post(url + '/confirm')
          .set('Authorization', reviewerAuth)
          .send(command),
        BizCode.RBAC_FORBIDDEN,
      );
      // A privileged preview cannot authorize a conflicting draft edited before confirmation.
      const where = { id: activityId };
      const original = await prisma.activity.findUniqueOrThrow({
        where,
        select: { visibilityCode: true, registrationModeCode: true, isPublicRegistration: true },
      });
      const auditCount = await prisma.auditLog.count({ where: { resourceId: activityId } });
      for (const conflict of [
        {
          visibilityCode: 'department',
          registrationModeCode: 'open_apply',
          isPublicRegistration: false,
        },
        {
          visibilityCode: 'invitation',
          registrationModeCode: 'open_apply',
          isPublicRegistration: true,
        },
      ]) {
        await prisma.activity.update({ where, data: conflict });
        expectBizError(
          await request(httpServer(app))
            .post(url + '/preview')
            .set('Authorization', creatorAuth)
            .send({ intent: 'publish_now' }),
          BizCode.ACTIVITY_STATUS_INVALID,
        );
        expectBizError(await confirm(), BizCode.ACTIVITY_STATUS_INVALID);
        expect(await prisma.activity.findUniqueOrThrow({ where })).toMatchObject({
          ...conflict,
          statusCode: 'draft',
        });
        expect(await prisma.activityPublishReview.count({ where: { activityId } })).toBe(0);
        expect(await prisma.auditLog.count({ where: { resourceId: activityId } })).toBe(auditCount);
        await expect(publicationIntents(activityId)).resolves.toEqual([]);
      }
      await prisma.activity.update({ where, data: original });
      const refreshed = await request(httpServer(app))
        .post(url + '/preview')
        .set('Authorization', creatorAuth)
        .send({ intent: 'publish_now' })
        .expect(200);
      command.expectedSnapshotHash = refreshed.body.data.snapshotHash;
      // Finish the actual authorization after snapshot building on the far side of the deadline.
      const authz = app.get(AuthzService);
      const builder = app.get(ActivityPublishProposalV2Service);
      const build = builder.buildInitial.bind(builder);
      const can = authz.can.bind(authz);
      let built = false;
      let crossed = false;
      const buildSpy = jest.spyOn(builder, 'buildInitial').mockImplementation(async (...args) => {
        const result = await build(...args);
        built = true;
        return result;
      });
      const canSpy = jest.spyOn(authz, 'can').mockImplementation(async (...args) => {
        const result = await can(...args);
        if (built && args[1] === 'activity.publish.record' && result) {
          crossed = true;
          jest.setSystemTime(new Date('2099-08-01T04:00:00.001Z'));
        }
        return result;
      });
      jest.useFakeTimers({
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      try {
        jest.setSystemTime(new Date('2099-08-01T03:59:59.999Z'));
        await expect(
          reviewService.effective(
            activityId,
            { ...command, intent: 'publish_now', confirmation: true },
            creatorPayload,
            AUDIT_META,
          ),
        ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED });
        expect(crossed).toBe(true);
      } finally {
        jest.useRealTimers();
        buildSpy.mockRestore();
        canSpy.mockRestore();
      }
      expect((await prisma.activity.findUniqueOrThrow({ where })).statusCode).toBe('draft');
      expect(await prisma.activityPublishReview.count({ where: { activityId } })).toBe(0);
      expect(await prisma.auditLog.count({ where: { resourceId: activityId } })).toBe(auditCount);
      await expect(publicationIntents(activityId)).resolves.toEqual([]);
      const audit = jest
        .spyOn(app.get(ActivityPublishReviewAuditRecorder), 'log')
        .mockRejectedValueOnce(new Error('injected audit failure'));
      try {
        await confirm().expect(500);
        expect(audit).toHaveBeenCalled();
      } finally {
        audit.mockRestore();
      }
      await expect(
        prisma.activity.findUniqueOrThrow({ where: { id: activityId } }),
      ).resolves.toMatchObject({ statusCode: 'draft', workflowRevision: 0 });
      expect(await prisma.activityPublishReview.count({ where: { activityId } })).toBe(0);
      expect(await prisma.activityRuleSnapshot.count({ where: { activityId } })).toBe(0);
      expect(
        await prisma.activityResponsibilityAssignment.count({
          where: { activityId, responsibilityType: 'owner' },
        }),
      ).toBe(0);
      await expect(publicationIntents(activityId)).resolves.toEqual([]);
      const [first, retry] = await Promise.all([confirm().expect(200), confirm().expect(200)]);
      expect(first.body.data.receiptId).toEqual(expect.any(String));
      await expect(publicationIntents(activityId)).resolves.toEqual([]);
      expect(retry.body.data).toEqual(first.body.data);
      await expect(
        prisma.activity.findUniqueOrThrow({ where: { id: activityId } }),
      ).resolves.toMatchObject({
        statusCode: 'published',
        workflowRevision: 1,
        registrationDeadline: new Date('2099-08-01T04:00:00.000Z'),
        publishedBy: creatorPayload.id,
        initiatorMemberId: creatorPayload.memberId,
      });
      expect(await prisma.activityPublishReview.count({ where: { activityId } })).toBe(1);
      expect(await prisma.activityRuleSnapshot.count({ where: { activityId } })).toBe(1);
      await expect(
        prisma.activityResponsibilityAssignment.findMany({
          where: { activityId, responsibilityType: 'owner', status: 'active' },
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          memberId: creatorPayload.memberId,
          assignedByUserId: creatorPayload.id,
          source: 'publish',
        }),
      ]);
    } finally {
      await prisma.roleBinding.update({ where: { id: binding.id }, data: { status: 'SUSPENDED' } });
    }
  });

  it('does not reassign an unbound legacy draft with a recorded creator', async () => {
    const id = await createActivity();
    await prisma.activity.update({ where: { id }, data: { initiatorMemberId: null } });
    const result = await request(httpServer(app))
      .post(`/api/admin/v1/activities/${id}/responsibilities/assign-initiator`)
      .set('Authorization', delegatedCreatorAuth)
      .send({ memberId: reviewerMemberId, reason: '不可接管有创建凭据的草稿' });
    expectBizError(result, BizCode.ACTIVITY_NOT_FOUND);
    await expect(prisma.activity.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
      initiatorMemberId: null,
    });
  });

  it('keeps the submitted version after withdrawal without indexing new draft edits', async () => {
    const title = `送审原文-${sequence}`;
    const id = await createActivity({ title });
    const review = await reviewService.submitInitial(id, creatorPayload, AUDIT_META);
    const withdraw = (auth: string) =>
      request(httpServer(app))
        .post(`${APP_MANAGED_ACTIVITIES}/${id}/reviews/withdraw`)
        .set('Authorization', auth);
    expectBizError(await withdraw(reviewerAuth), BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND);
    const receipt = await withdraw(creatorAuth).expect(200);
    expect(receipt.body.data).toMatchObject({ id: review.id, status: 'withdrawn' });
    const changed = `撤回后私有修改-${sequence}`;
    await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${id}`)
      .set('Authorization', creatorAuth)
      .send({ title: changed, organizationId })
      .expect(200);
    await prisma.activity.update({
      where: { id },
      data: { initiatorMemberId: reviewerMemberId, description: changed, content: changed },
    });
    const path = '/api/admin/v1/activity-publish-reviews';
    const history = await request(httpServer(app))
      .get(`${path}/${review.id}`)
      .set('Authorization', reviewerAuth)
      .expect(200);
    expect(history.body.data).toMatchObject({
      activityTitle: title,
      initiatorMemberId: null,
      organizationId,
      snapshot: { activity: { title, coverImageUrl: null, galleryImageUrls: null } },
    });
    expect(JSON.stringify(history.body.data)).not.toContain(changed);
    for (const activityQ of [title, changed]) {
      const list = await request(httpServer(app))
        .get(path)
        .set('Authorization', reviewerAuth)
        .query({ activityQ })
        .expect(200);
      expect(list.body.data.total).toBe(activityQ === title ? 1 : 0);
      expect(JSON.stringify(list.body.data)).not.toContain(changed);
      if (activityQ === title)
        expect(list.body.data.items[0]).toMatchObject({
          activityTitle: title,
          initiatorMemberId: null,
          organizationId,
        });
    }
  });

  it('excludes private drafts from another administrator’s totals, options, detail and edits', async () => {
    const title = `私人草稿隔离-${sequence}`;
    const id = await createActivity({ title });
    const path = '/api/admin/v1/activities';
    for (const auth of [creatorAuth, delegatedCreatorAuth, reviewerAuth]) {
      const mine = auth === creatorAuth;
      for (const suffix of ['', '/options']) {
        const result = await request(httpServer(app))
          .get(path + suffix)
          .set('Authorization', auth)
          .query({ q: title })
          .expect(200);
        if (!suffix) expect(result.body.data.total).toBe(mine ? 1 : 0);
        expect(result.body.data.items).toHaveLength(mine ? 1 : 0);
        if (mine) expect(result.body.data.items[0].id).toBe(id);
      }
      const detail = await request(httpServer(app)).get(`${path}/${id}`).set('Authorization', auth);
      if (mine) expect(detail.body.data.title).toBe(title);
      else expectBizError(detail, BizCode.ACTIVITY_NOT_FOUND);
    }
    const patch = await request(httpServer(app))
      .patch(`${path}/${id}`)
      .set('Authorization', delegatedCreatorAuth)
      .send({ title: '越权修改' });
    expectBizError(patch, BizCode.ACTIVITY_NOT_FOUND);
    await expect(prisma.activity.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
      title,
      statusCode: 'draft',
    });
  });

  it('legacy publish only creates a pending review for the initiator; it never direct-publishes', async () => {
    const activityId = await createActivity();
    await request(httpServer(app))
      .put(`${APP_MANAGED_ACTIVITIES}/${activityId}/metric-selection`)
      .set('Authorization', creatorAuth)
      .send({
        operationKey: `legacy-publish-metric-selection-${sequence}`,
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      })
      .expect(200);
    const response = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}/publish`)
      .set('Authorization', creatorAuth)
      .send({ requiresInsuranceConfirmed: true });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      id: activityId,
      statusCode: 'draft',
      workflowRevision: 0,
    });
    const review = await prisma.activityPublishReview.findFirstOrThrow({
      where: { activityId },
    });
    expect(review).toMatchObject({
      requestType: 'initial',
      requestVersion: 1,
      status: 'pending',
      directPublish: false,
      submittedByUserId: creatorPayload.id,
      reviewedByUserId: null,
    });
    await expect(
      prisma.activityResponsibilityAssignment.count({
        where: { activityId, responsibilityType: 'owner', status: 'active' },
      }),
    ).resolves.toBe(0);

    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${review.id}/return`)
      .set('Authorization', reviewerAuth)
      .send({ reviewNote: '请补充材料', operationKey: 'legacy-publish-return-0001' })
      .expect(200);
    await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}/publish`)
      .set('Authorization', creatorAuth)
      .send({ requiresInsuranceConfirmed: true })
      .expect(200);
    await expect(
      prisma.activityPublishReview.findMany({
        where: { activityId },
        orderBy: { requestVersion: 'asc' },
        select: { requestVersion: true, status: true, directPublish: true },
      }),
    ).resolves.toEqual([
      { requestVersion: 1, status: 'returned', directPublish: false },
      { requestVersion: 2, status: 'pending', directPublish: false },
    ]);
  });

  it('部门发布经异人审批，仅承办部门的在册成员收信，跨部门审核权不变', async () => {
    const recipient = async (label: string, dept: string, gradeCode: string | null) => {
      const user = await createTestUser(app, { username: `dept-notice-${label}` });
      const member = await prisma.member.create({
        data: { memberNo: `dept-notice-${label}`, ...memberIdentityData(label), gradeCode },
      });
      await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
      const membership = await prisma.memberOrganizationMembership.create({
        data: { memberId: member.id, organizationId: dept },
      });
      return {
        memberId: member.id,
        membershipId: membership.id,
        auth: (await loginAs(app, user.username)).authHeader,
      };
    };
    const formal = await recipient('regular', organizationId, 'level-7');
    const reserve = await recipient('reserve', organizationId, 'reserve');
    const volunteer = await recipient('volunteer', organizationId, 'volunteer');
    const unrated = await recipient('unrated', organizationId, null);
    const outsider = await recipient('other', outsideOrganizationId, 'level-2');
    const departed = await recipient('departed', organizationId, 'level-2');
    const unbound = await prisma.member.create({
      data: { memberNo: 'dept-notice-unbound', ...memberIdentityData('未关联') },
    });
    await prisma.memberOrganizationMembership.create({
      data: { memberId: unbound.id, organizationId },
    });
    const id = await createActivity({ visibilityCode: 'department', isPublicRegistration: true });
    const review = await submitToVisibleTeam(id);
    await prisma.memberOrganizationMembership.update({
      where: { id: departed.membershipId },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${review.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, operationKey: 'pub33-department-approve' })
      .expect(200);
    const notices = await prisma.notificationOutboxIntent.findMany({
      where: { aggregateType: 'activity', aggregateId: id },
      select: { id: true, eventKey: true, eventType: true, destinationRef: true, payload: true },
    });
    const recipients = [formal, reserve, volunteer, unrated];
    const expected = [...recipients.map((r) => r.memberId), creatorPayload.memberId!].sort();
    expect(notices.map((r) => r.destinationRef).sort()).toEqual(expected);
    const worker = app.get(NotificationOutboxWorker);
    for (const notice of notices) {
      expect(notice.eventType).toBe('notification.targeted');
      expect(notice.payload).toMatchObject({
        notificationTypeCode: 'activity-published',
        recipientFreeze: {
          basisKind: 'hosting-department',
          basisRef: [`host:${organizationId}`],
          cohortSize: expected.length,
        },
      });
      expect(notice.payload).toMatchObject({
        body: expect.stringContaining('地点请在活动详情中查看'),
      });
      await worker.drainEventKey(notice.eventKey);
    }
    const get = (url: string, auth: string) =>
      request(httpServer(app)).get(url).set('Authorization', auth);
    const messages = '/api/app/v1/notifications';
    const activity = `/api/app/v1/activities/${id}`;
    const noticeIds = notices.map((n) => n.id);
    for (const member of recipients) {
      const own = notices.find((row) => row.destinationRef === member.memberId)!;
      const feed = await get(messages, member.auth).expect(200);
      expect(
        feed.body.data.items.filter((it: { id: string }) => noticeIds.includes(it.id)),
      ).toEqual([expect.objectContaining({ id: own.id })]);
      const detail = await get(`${messages}/${own.id}`, member.auth).expect(200);
      expect(detail.body.data.activityId).toBe(id);
      expect((await get(activity, member.auth).expect(200)).body.data.publicRegistrationOpen).toBe(
        true,
      );
    }
    for (const auth of [outsider.auth, departed.auth, reviewerAuth]) {
      const feed = await get(messages, auth).expect(200);
      expect(
        feed.body.data.items.filter((it: { id: string }) => noticeIds.includes(it.id)),
      ).toEqual([]);
      await get(`${messages}/${notices[0].id}`, auth).expect(404);
    }
    await get(activity, outsider.auth).expect(404);
    await get(activity, departed.auth).expect(404);
    await get(activity, reviewerAuth).expect(200);
    await get(activity, creatorAuth).expect(200);
    await prisma.roleBinding.updateMany({
      where: { principalId: reviewerUserId, scopeOrgId: organizationId },
      data: { status: 'SUSPENDED' },
    });
    try {
      await get(activity, reviewerAuth).expect(404);
    } finally {
      await prisma.roleBinding.updateMany({
        where: { principalId: reviewerUserId, scopeOrgId: organizationId },
        data: { status: 'ACTIVE' },
      });
    }
  });

  describe('compatibility publish receipts', () => {
    const tagCode = 'compat-receipt-audience';
    let userId: string;
    let userMemberId: string;
    let userAuth: string;
    let readback: PrismaClient;

    beforeAll(async () => {
      readback = new PrismaClient();
      const user = await createTestUser(app, {
        username: 'compat-receipt-user',
        role: Role.USER,
      });
      userId = user.id;
      const member = await prisma.member.create({
        data: {
          memberNo: 'compat-receipt-member',
          ...memberIdentityData('兼容发布发起人'),
          gradeCode: 'level-3',
          memberOrganizationMemberships: { create: { organizationId } },
        },
      });
      userMemberId = member.id;
      await prisma.user.update({ where: { id: userId }, data: { memberId: userMemberId } });
      const permission = await prisma.permission.findUniqueOrThrow({
        where: { code: 'activity.publish.record' },
      });
      const role = await prisma.rbacRole.create({
        data: {
          code: 'compat-receipt-publisher',
          displayName: '兼容发布权限',
          rolePermissions: { create: { permissionId: permission.id } },
        },
      });
      await prisma.roleBinding.create({
        data: {
          principalType: PrincipalType.USER,
          principalId: userId,
          roleId: role.id,
          scopeType: BindingScopeType.GLOBAL,
        },
      });
      await prisma.dictType.create({
        data: {
          code: 'member_audience_tag',
          label: '会员受众标签',
          items: { create: { code: tagCode, label: '兼容发布定向标签' } },
        },
      });
      userAuth = (await loginAs(app, user.username)).authHeader;
    });

    afterAll(async () => {
      await readback?.$disconnect();
    });

    it.each([
      [Role.USER, 'publish'],
      [Role.USER, 'publish-with-audience-tags'],
      [Role.ADMIN, 'publish'],
      [Role.ADMIN, 'publish-with-audience-tags'],
    ])('%s initiator receives the draft DTO from %s without publishing', async (role, action) => {
      const activityId = await createActivity();
      const isUser = role === Role.USER;
      const initiatorMemberId = isUser ? userMemberId : creatorPayload.memberId;
      await prisma.activity.update({
        where: { id: activityId },
        data: {
          initiatorMemberId,
          metricRequirementCode: 'not_required',
          metricSelectionRevision: 1,
          isPublicRegistration: true,
        },
      });
      const detailPath = `/api/admin/v1/activities/${activityId}`;
      const targeted = action === 'publish-with-audience-tags';
      const submit = (auth: string) =>
        request(httpServer(app))
          .patch(`${detailPath}/${action}`)
          .set('Authorization', auth)
          .send({
            requiresInsuranceConfirmed: true,
            ...(targeted
              ? { audienceTagCodes: [tagCode], audienceOrganizationIds: [organizationId] }
              : {}),
          });
      const initiatorAuth = isUser ? userAuth : creatorAuth;
      const reviewWhere = { activityId };
      expectBizError(await submit(isUser ? creatorAuth : userAuth), BizCode.ACTIVITY_NOT_FOUND);
      await expect(readback.activityPublishReview.count({ where: reviewWhere })).resolves.toBe(0);

      const response = await submit(initiatorAuth).expect(200);
      expect(response.body.code).toBe(0);
      expect(response.body.data).toMatchObject({
        id: activityId,
        statusCode: 'draft',
        initiatorMemberId,
      });
      expect(response.body.data).not.toHaveProperty('gradeCodes');
      const adminDetail = await request(httpServer(app))
        .get(detailPath)
        .set('Authorization', creatorAuth);
      if (isUser) {
        expectBizError(adminDetail, BizCode.ACTIVITY_NOT_FOUND);
        const saved = await readback.activity.findUniqueOrThrow({ where: { id: activityId } });
        expect(response.body.data).toMatchObject({
          title: saved.title,
          organizationId: saved.organizationId,
        });
      } else {
        expect(adminDetail.status).toBe(200);
        const { activityTypeDisplayName, gradeCodes, ...draft } = adminDetail.body.data;
        expect(gradeCodes).toEqual([]);
        expect(activityTypeDisplayName).toBe('发布审核训练');
        expect(response.body.data).toEqual(draft);
      }
      const userDetail = await request(httpServer(app))
        .get(detailPath)
        .set('Authorization', userAuth);
      expectBizError(userDetail, BizCode.ACTIVITY_NOT_FOUND);

      const reviews = await readback.activityPublishReview.findMany({ where: reviewWhere });
      expect(reviews).toEqual([
        expect.objectContaining({
          activityId,
          submittedByUserId: isUser ? userId : creatorPayload.id,
          requestType: 'initial',
          status: 'pending',
          directPublish: false,
          audienceTagCodes: targeted ? [tagCode] : null,
          audienceOrganizationIds: targeted ? [organizationId] : null,
        }),
      ]);
      expectBizError(await submit(initiatorAuth), BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
      await expect(
        readback.activityPublishReview.findMany({ where: reviewWhere }),
      ).resolves.toEqual(reviews);
      await expect(
        readback.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: {
            statusCode: true,
            publishedAt: true,
            publishedBy: true,
            workflowRevision: true,
          },
        }),
      ).resolves.toEqual({
        statusCode: 'draft',
        publishedAt: null,
        publishedBy: null,
        workflowRevision: 0,
      });
      await expect(
        readback.notificationOutboxIntent.count({
          where: {
            OR: [
              { aggregateType: 'activity', aggregateId: activityId },
              { aggregateType: 'activity_publish_review', aggregateId: reviews[0].id },
            ],
          },
        }),
      ).resolves.toBe(0);
    });
  });

  it('change approve/return resolves current ACTIVE owner and never publishedBy reviewer', async () => {
    const activityId = await createActivity();
    await publishThroughReview(activityId);
    await prisma.activity.update({
      where: { id: activityId },
      data: { publishedBy: reviewerUserId },
    });

    const approvedReview = await reviewService.submitChange(
      activityId,
      { location: '莲花山', locationLongitude: 114.1, locationLatitude: 22.51 },
      undefined,
      creatorPayload,
      AUDIT_META,
    );
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${approvedReview.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true })
      .expect(200);
    await expect(
      prisma.notificationOutboxIntent.findMany({
        where: {
          aggregateType: 'activity_publish_review',
          aggregateId: approvedReview.id,
        },
        select: { destinationRef: true },
      }),
    ).resolves.toEqual([{ destinationRef: creatorPayload.memberId }]);
    await expect(
      prisma.notificationOutboxIntent.count({
        where: {
          aggregateType: 'activity_publish_review',
          aggregateId: approvedReview.id,
          destinationRef: reviewerMemberId,
        },
      }),
    ).resolves.toBe(0);

    const returnedReview = await reviewService.submitChange(
      activityId,
      { location: '大鹏', locationLongitude: 114.1, locationLatitude: 22.51 },
      undefined,
      creatorPayload,
      AUDIT_META,
    );
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${returnedReview.id}/return`)
      .set('Authorization', reviewerAuth)
      .send({ reviewNote: '调整集合点' })
      .expect(200);
    await expect(
      prisma.notificationOutboxIntent.findMany({
        where: {
          aggregateType: 'activity_publish_review',
          aggregateId: returnedReview.id,
        },
        select: { destinationRef: true },
      }),
    ).resolves.toEqual([{ destinationRef: creatorPayload.memberId }]);
    await expect(
      prisma.notificationOutboxIntent.count({
        where: {
          aggregateType: 'activity_publish_review',
          aggregateId: returnedReview.id,
          destinationRef: reviewerMemberId,
        },
      }),
    ).resolves.toBe(0);
  });

  it('legacy publish rejects a pending initial review instead of approving it', async () => {
    const activityId = await createActivity();
    const review = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
    const response = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}/publish`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true });
    expectBizError(response, BizCode.ACTIVITY_NOT_FOUND);
    const ownRetry = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}/publish`)
      .set('Authorization', creatorAuth)
      .send({ requiresInsuranceConfirmed: true });
    expectBizError(ownRetry, BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    await expect(
      prisma.activityPublishReview.findUniqueOrThrow({
        where: { id: review.id },
        select: { status: true, reviewNote: true },
      }),
    ).resolves.toEqual({ status: 'pending', reviewNote: null });
  });

  it('V1 approval rejects visibility drift outside the frozen columns without changing the pending review', async () => {
    const activityId = await createActivity({ isPublicRegistration: true });
    const review = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
    const where = { id: review.id };
    const original = await prisma.activityPublishReview.findUniqueOrThrow({ where });
    await prisma.activity.update({
      where: { id: activityId },
      data: { visibilityCode: 'invitation' },
    });
    const effects = () =>
      Promise.all([
        prisma.activityPublishReview.findUniqueOrThrow({ where }),
        prisma.activity.findUniqueOrThrow({ where: { id: activityId } }),
        prisma.auditLog.count({ where: { resourceId: { in: [activityId, review.id] } } }),
        prisma.activityRuleSnapshot.count({ where: { activityId } }),
        prisma.capacityReservation.count({ where: { identity: { activityId } } }),
        publicationIntents(activityId),
      ]);
    const before = await effects();
    expect(before[0]).toEqual(original);
    expectBizError(
      await request(httpServer(app))
        .post(`/api/admin/v1/activity-publish-reviews/${review.id}/approve`)
        .set('Authorization', reviewerAuth)
        .send({ requiresInsuranceConfirmed: true }),
      BizCode.ACTIVITY_STATUS_INVALID,
    );
    expect(await effects()).toEqual(before);
  });

  it('revalidates the server snapshot under lock before approval', async () => {
    const activityId = await createActivity();
    const review = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
    await prisma.activity.update({
      where: { id: activityId },
      data: { title: '模拟绕过服务层的快照漂移' },
    });
    const response = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${review.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true });
    expectBizError(response, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { statusCode: true, workflowRevision: true },
      }),
    ).resolves.toEqual({ statusCode: 'draft', workflowRevision: 0 });
  });

  it('rejects approval when a pending change snapshot is tampered to another organization', async () => {
    const activityId = await createActivity();
    await publishThroughReview(activityId);
    const review = await reviewService.submitChange(
      activityId,
      { title: 'Legitimate same-organization proposal', organizationId },
      undefined,
      creatorPayload,
      AUDIT_META,
    );
    const storedReview = await prisma.activityPublishReview.findUniqueOrThrow({
      where: { id: review.id },
      select: { snapshot: true },
    });
    const tamperedSnapshot = JSON.parse(JSON.stringify(storedReview.snapshot)) as {
      activity: { organizationId: string };
    };
    tamperedSnapshot.activity.organizationId = outsideOrganizationId;
    await prisma.activityPublishReview.update({
      where: { id: review.id },
      data: { snapshot: tamperedSnapshot },
    });

    const response = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${review.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true });

    expectBizError(response, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    await expect(
      prisma.activityPublishReview.findUniqueOrThrow({
        where: { id: review.id },
        select: { status: true },
      }),
    ).resolves.toEqual({ status: 'pending' });
    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { organizationId: true, workflowRevision: true, title: true },
      }),
    ).resolves.toEqual({
      organizationId,
      workflowRevision: 1,
      title: expect.stringContaining('发布审核活动'),
    });
  });

  it('does not create an initial review for an already ended activity', async () => {
    const response = await request(httpServer(app))
      .post('/api/admin/v1/activities')
      .set('Authorization', creatorAuth)
      .send(
        createPayload({
          startAt: '2020-01-01T01:00:00.000Z',
          endAt: '2020-01-01T05:00:00.000Z',
          registrationDeadline: '2019-12-31T12:00:00.000Z',
        }),
      );
    expect(response.status).toBe(201);
    const activityId = response.body.data.id as string;
    await expect(
      reviewService.submitInitial(activityId, creatorPayload, AUDIT_META),
    ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_STATUS_INVALID });
    await expect(prisma.activityPublishReview.count({ where: { activityId } })).resolves.toBe(0);
  });

  it('activity cancellation transitions its pending review in the same transaction', async () => {
    const activityId = await createActivity();
    const review = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
    const response = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activityId}/cancel`)
      .set('Authorization', creatorAuth)
      .send({ cancelReason: '计划调整' });
    expect(response.status).toBe(200);
    await expect(
      prisma.activityPublishReview.findUniqueOrThrow({
        where: { id: review.id },
        select: { status: true },
      }),
    ).resolves.toEqual({ status: 'cancelled' });
  });

  it.each([
    { label: 'missing', status: null, deletedAt: null },
    { label: 'DISABLED', status: UserStatus.DISABLED, deletedAt: null },
    { label: 'soft-deleted', status: UserStatus.ACTIVE, deletedAt: new Date() },
  ])(
    'rejects delegated creation when the formal initiator User is $label with zero workflow writes',
    async ({ label, status, deletedAt }) => {
      sequence += 1;
      const member = await prisma.member.create({
        data: {
          memberNo: `delegated-${label}-${sequence}`,
          ...memberIdentityData(`Delegated ${label} ${sequence}`),
          gradeCode: 'level-3',
        },
        select: { id: true },
      });
      await prisma.memberOrganizationMembership.create({
        data: { memberId: member.id, organizationId },
      });
      if (status !== null) {
        const linkedUser = await createTestUser(app, {
          username: `delegated-${label}-${sequence}`,
          status,
          deletedAt,
        });
        await prisma.user.update({
          where: { id: linkedUser.id },
          data: { memberId: member.id },
        });
      }
      const before = await workflowWriteCounts();

      const response = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', delegatedCreatorAuth)
        .send(createPayload({ initiatorMemberId: member.id }));

      expectBizError(response, BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
      await expect(workflowWriteCounts()).resolves.toEqual(before);
    },
  );

  it('rejects a non-formal initiator and a formal initiator outside own organizations', async () => {
    const nonFormal = await createTestUser(app, {
      username: `activity-review-nonformal-${sequence}`,
      role: Role.ADMIN,
    });
    const bizAdmin = await seedBizAdminPermissionsAndRole(app);
    await grantBizAdminToUser(app, nonFormal.id, bizAdmin.bizAdminRoleId);
    const nonFormalAuth = (await loginAs(app, nonFormal.username)).authHeader;
    const noMember = await request(httpServer(app))
      .post('/api/admin/v1/activities')
      .set('Authorization', nonFormalAuth)
      .send(createPayload());
    expectBizError(noMember, BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);

    const otherRoot = await prisma.organization.create({
      data: { name: `其他根组织 ${sequence}`, nodeTypeCode: 'activity-review-root' },
      select: { id: true },
    });
    const other = await prisma.organization.create({
      data: {
        name: `其他执行组织 ${sequence}`,
        nodeTypeCode: 'activity-review-team',
        parentId: otherRoot.id,
      },
      select: { id: true },
    });
    const crossOrg = await request(httpServer(app))
      .post('/api/admin/v1/activities')
      .set('Authorization', creatorAuth)
      .send(createPayload({ organizationId: other.id }));
    expectBizError(crossOrg, BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
  });
  describe('publish decision identity', () => {
    const decide = (id: string, action: 'approve' | 'return', auth: string) =>
      request(httpServer(app))
        .post('/api/admin/v1/activity-publish-reviews/' + id + '/' + action)
        .set('Authorization', auth)
        .send({ operationKey: 'decision-' + action + '-' + id, reviewNote: '合成审核说明' });

    async function facts(activityId: string, reviewId: string) {
      return Promise.all([
        prisma.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: {
            title: true,
            statusCode: true,
            workflowRevision: true,
            publishedBy: true,
            publishedAt: true,
            initiatorMemberId: true,
          },
        }),
        prisma.activityPublishReview.findUniqueOrThrow({
          where: { id: reviewId },
          select: {
            status: true,
            reviewedByUserId: true,
            reviewedAt: true,
            reviewNote: true,
            reviewOperationKey: true,
            reviewRequestHash: true,
          },
        }),
        prisma.activityResponsibilityAssignment.findMany({
          where: { activityId },
          orderBy: { id: 'asc' },
          select: { id: true, memberId: true, status: true },
        }),
        prisma.auditLog.findMany({
          where: { resourceType: 'activity', resourceId: activityId },
          orderBy: { id: 'asc' },
          select: { id: true },
        }),
        prisma.notificationOutboxIntent.findMany({
          where: { aggregateId: { in: [activityId, reviewId] } },
          orderBy: { id: 'asc' },
          select: { id: true, destinationRef: true },
        }),
      ]);
    }

    async function submit(
      activityId: string,
      kind: 'initial' | 'change',
      sender: CurrentUserPayload,
    ) {
      if (kind === 'initial') return reviewService.submitInitial(activityId, sender, AUDIT_META);
      return reviewService.submitChange(
        activityId,
        { title: '负责人提交的变更' },
        undefined,
        sender,
        AUDIT_META,
      );
    }

    it.each(['initial', 'change'] as const)(
      'rejects both decisions after a committed grant loss while waiting on %s',
      async (kind) => {
        const activityId = await createActivity();
        if (kind === 'change') await publishThroughReview(activityId);
        const review = await submit(activityId, kind, creatorPayload);
        const before = await facts(activityId, review.id);
        const binding = await prisma.roleBinding.findFirstOrThrow({
          where: {
            principalId: reviewerUserId,
            scopeOrgId: organizationId,
            status: 'ACTIVE',
            role: { code: 'activity-review-e2e-reviewer' },
          },
        });
        for (const action of ['approve', 'return'] as const) {
          let pending: Promise<request.Response> | undefined;
          try {
            await prisma.$transaction(async (tx) => {
              const [{ pid }] = await tx.$queryRaw<
                Array<{ pid: number }>
              >`SELECT pg_backend_pid() AS pid`;
              await tx.$queryRaw`SELECT id FROM "Activity" WHERE id=${activityId} FOR UPDATE`;
              pending = decide(review.id, action, reviewerAuth).then((r) => r);
              const deadline = Date.now() + 3000;
              while (Date.now() < deadline) {
                const waiting = await prisma.$queryRaw<Array<{ pid: number }>>`
                SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                AND wait_event_type='Lock' AND ${pid}::int = ANY(pg_blocking_pids(pid))
                AND query LIKE '%FROM "Activity"%FOR UPDATE%'`;
                if (waiting.length) {
                  await tx.roleBinding.update({
                    where: { id: binding.id },
                    data: { status: 'SUSPENDED' },
                  });
                  return;
                }
                await new Promise((resolve) => setTimeout(resolve, 20));
              }
              throw new Error('review did not reach the locked activity');
            });
            expectBizError(await pending!, BizCode.RBAC_FORBIDDEN);
            expect(await facts(activityId, review.id)).toEqual(before);
          } finally {
            await pending;
            await prisma.roleBinding.update({
              where: { id: binding.id },
              data: { status: 'ACTIVE' },
            });
          }
        }
        await decide(review.id, 'approve', reviewerAuth).expect(200);
        const after = await facts(activityId, review.id);
        expect(after[1]).toMatchObject({ status: 'approved', reviewedByUserId: reviewerUserId });
        await decide(review.id, 'approve', reviewerAuth).expect(200);
        expect(await facts(activityId, review.id)).toEqual(after);
        try {
          await prisma.roleBinding.update({
            where: { id: binding.id },
            data: { status: 'SUSPENDED' },
          });
          expectBizError(await decide(review.id, 'approve', reviewerAuth), BizCode.RBAC_FORBIDDEN);
          expect(await facts(activityId, review.id)).toEqual(after);
        } finally {
          await prisma.roleBinding.update({
            where: { id: binding.id },
            data: { status: 'ACTIVE' },
          });
        }
      },
      30000,
    );

    it.each([
      ['initial', 'reopen'],
      ['initial', 'rebind'],
      ['change', 'reopen'],
      ['change', 'rebind'],
    ] as const)(
      'blocks the same member after %s submission and %s, even as super admin',
      async (kind, mode) => {
        const activityId = await createActivity();
        const member = await prisma.member.create({
          data: {
            memberNo: 'sender-' + sequence,
            ...memberIdentityData('合成提交人'),
            gradeCode: 'level-4',
          },
        });
        await prisma.memberOrganizationMembership.create({
          data: { memberId: member.id, organizationId },
        });
        const account = await createTestUser(app, { username: 'origin-' + sequence });
        const sender = await prisma.user.update({
          where: { id: account.id },
          data: { memberId: member.id },
        });
        if (kind === 'change') {
          await publishThroughReview(activityId);
          await request(httpServer(app))
            .post(APP_MANAGED_ACTIVITIES + '/' + activityId + '/transfer-owner')
            .set('Authorization', creatorAuth)
            .send({
              newOwnerMemberId: member.id,
              reason: '交接变更办理',
              retainPreviousOwnerAsCollaborator: false,
            })
            .expect(200);
        } else {
          await prisma.activity.update({
            where: { id: activityId },
            data: { initiatorMemberId: member.id },
          });
        }
        const review = await submit(activityId, kind, sender);
        if (mode === 'reopen') {
          await prisma.user.update({
            where: { id: sender.id },
            data: { deletedAt: new Date(), status: UserStatus.DISABLED },
          });
        } else {
          const different = await prisma.member.create({
            data: {
              memberNo: 'rebound-' + sequence,
              ...memberIdentityData('合成换绑'),
              gradeCode: 'level-4',
            },
          });
          await prisma.user.update({ where: { id: sender.id }, data: { memberId: different.id } });
        }
        const replacement = await createTestUser(app, {
          username: 'replacement-' + sequence,
          role: Role.SUPER_ADMIN,
        });
        await prisma.user.update({ where: { id: replacement.id }, data: { memberId: member.id } });
        const auth = (await loginAs(app, replacement.username)).authHeader;
        const before = await facts(activityId, review.id);
        for (const action of ['approve', 'return'] as const) {
          const rejected = await decide(review.id, action, auth);
          expectBizError(rejected, BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN);
          expect(await facts(activityId, review.id)).toEqual(before);
        }
        await decide(review.id, 'return', reviewerAuth).expect(200);
        expect(
          await prisma.activityPublishReview.findUniqueOrThrow({ where: { id: review.id } }),
        ).toMatchObject({
          status: 'returned',
          reviewedByUserId: reviewerUserId,
          submittedByUserId: sender.id,
        });
      },
    );

    it('allows a separately authorised historical initiator to review the new owner’s change', async () => {
      const activityId = await createActivity();
      const original = await prisma.user.findUniqueOrThrow({ where: { id: reviewerUserId } });
      await prisma.activity.update({
        where: { id: activityId },
        data: { initiatorMemberId: reviewerMemberId },
      });
      const initial = await submit(activityId, 'initial', original);
      const before = await facts(activityId, initial.id);
      for (const action of ['approve', 'return'] as const) {
        expectBizError(
          await decide(initial.id, action, reviewerAuth),
          BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
        );
        expect(await facts(activityId, initial.id)).toEqual(before);
      }
      await decide(initial.id, 'approve', delegatedCreatorAuth).expect(200);
      const ownChange = await submit(activityId, 'change', original);
      const pending = await facts(activityId, ownChange.id);
      for (const action of ['approve', 'return'] as const) {
        expectBizError(
          await decide(ownChange.id, action, reviewerAuth),
          BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
        );
        expect(await facts(activityId, ownChange.id)).toEqual(pending);
      }
      await reviewService.withdraw(ownChange.id, original, AUDIT_META);
      await request(httpServer(app))
        .post(APP_MANAGED_ACTIVITIES + '/' + activityId + '/transfer-owner')
        .set('Authorization', reviewerAuth)
        .send({
          newOwnerMemberId: creatorPayload.memberId,
          reason: '原发起人交接',
          retainPreviousOwnerAsCollaborator: false,
        })
        .expect(200);
      const change = await submit(activityId, 'change', creatorPayload);
      await decide(change.id, 'approve', reviewerAuth).expect(200);
      const [activity, decision, assignments] = await facts(activityId, change.id);
      expect(activity).toMatchObject({
        initiatorMemberId: reviewerMemberId,
        title: '负责人提交的变更',
      });
      expect(decision).toMatchObject({ status: 'approved', reviewedByUserId: reviewerUserId });
      expect(assignments.filter((a) => a.status === 'active')).toEqual([
        expect.objectContaining({ memberId: creatorPayload.memberId }),
      ]);
    });

    it.each(['initial', 'change'] as const)(
      'rolls back %s together with its evidence, then retries once',
      async (kind) => {
        const activityId = await createActivity();
        if (kind === 'change') await publishThroughReview(activityId);
        const existing = () =>
          Promise.all([
            prisma.activityPublishReview.findMany({
              where: { activityId },
              select: { id: true, requestVersion: true },
            }),
            prisma.auditLog.findMany({
              where: { resourceType: 'activity', resourceId: activityId },
              select: { id: true },
              orderBy: { id: 'asc' },
            }),
          ]);
        const before = await existing();
        const recorder = app.get(ActivityPublishReviewAuditRecorder);
        const log = recorder.log.bind(recorder);
        const fail = jest.spyOn(recorder, 'log').mockImplementationOnce(async (input) => {
          await log(input);
          throw new Error('rollback after recording submission');
        });
        try {
          await expect(submit(activityId, kind, creatorPayload)).rejects.toThrow(
            'rollback after recording submission',
          );
        } finally {
          fail.mockRestore();
        }
        expect(await existing()).toEqual(before);
        const retry = await submit(activityId, kind, creatorPayload);
        expect(retry.requestVersion).toBe(before[0].length + 1);
        const after = await existing();
        expect(after[0]).toHaveLength(before[0].length + 1);
        expect(after[1]).toHaveLength(before[1].length + 1);
        await decide(retry.id, 'return', reviewerAuth).expect(200);
      },
    );

    // Reproduce an older writer on synthetic data only. Never edit an existing review or audit.
    it.each(['initial', 'change'] as const)(
      'matches only the exact %s submission and preserves withdrawal and resubmission',
      async (kind) => {
        const activityId = await createActivity();
        if (kind === 'change') await publishThroughReview(activityId);
        const first = await submit(activityId, kind, creatorPayload);
        await reviewService.withdraw(first.id, creatorPayload, AUDIT_META);
        const previous = await prisma.activityPublishReview.findUniqueOrThrow({
          where: { id: first.id },
        });
        let version = previous.requestVersion;
        for (const variant of ['missing', 'wrong version', 'legacy'] as const) {
          version += 1;
          const old = await prisma.$transaction(async (tx) => {
            const row = await tx.activityPublishReview.create({
              data: {
                activityId,
                requestType: kind,
                requestVersion: version,
                baseRevision: previous.baseRevision,
                status: 'pending',
                snapshot: previous.snapshot as Prisma.InputJsonValue,
                submittedByUserId: creatorPayload.id,
              },
            });
            if (variant !== 'missing') {
              await app.get(AuditLogsService).log({
                tx,
                meta: AUDIT_META,
                actorUserId: creatorPayload.id,
                actorRoleSnap: creatorPayload.role,
                event: 'activity.publish',
                resourceType: 'activity',
                resourceId: activityId,
                extra: {
                  operation: 'publish-review-submit',
                  reviewId: row.id,
                  requestType: kind,
                  requestVersion: variant === 'legacy' ? version : version - 1,
                  directPublish: false,
                },
              });
            }
            return row;
          });
          if (variant === 'legacy') {
            await decide(old.id, 'return', reviewerAuth).expect(200);
            expect((await facts(activityId, old.id))[1]).toMatchObject({
              status: 'returned',
              reviewedByUserId: reviewerUserId,
            });
            continue;
          }
          const before = await facts(activityId, old.id);
          for (const action of ['approve', 'return'] as const) {
            const rejected = await decide(old.id, action, reviewerAuth);
            expectBizError(rejected, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
            expect(JSON.stringify(rejected.body)).not.toContain('submissionIdentityDigest');
            expect(await facts(activityId, old.id)).toEqual(before);
          }
          const withdraw = (auth: string) =>
            request(httpServer(app))
              .post(APP_MANAGED_ACTIVITIES + '/' + activityId + '/reviews/withdraw')
              .set('Authorization', auth);
          expectBizError(await withdraw(reviewerAuth), BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND);
          const receipt = await withdraw(creatorAuth).expect(200);
          expect(receipt.body.data).toMatchObject({ id: old.id, status: 'withdrawn' });
        }
        const next = await submit(activityId, kind, creatorPayload);
        expect(next.requestVersion).toBe(version + 1);
        await decide(next.id, 'approve', reviewerAuth).expect(200);
        const after = await facts(activityId, next.id);
        expectBizError(
          await decide(next.id, 'approve', delegatedCreatorAuth),
          BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
        );
        expect(await facts(activityId, next.id)).toEqual(after);
      },
    );

    it.each(['initial', 'change'] as const)(
      'commits exactly one of explicit withdrawal or approval of the same %s request',
      async (kind) => {
        const activityId = await createActivity();
        if (kind === 'change') await publishThroughReview(activityId);
        const review = await submit(activityId, kind, creatorPayload);
        const before = await facts(activityId, review.id);
        const [withdraw, approval] = await Promise.allSettled([
          reviewService.withdraw(review.id, creatorPayload, AUDIT_META),
          decide(review.id, 'approve', reviewerAuth),
        ]);
        if (approval.status === 'rejected') throw approval.reason;
        const result = await facts(activityId, review.id);
        if (withdraw.status === 'fulfilled') {
          expect(withdraw.value.status).toBe('withdrawn');
          expectBizError(approval.value, BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID);
          expect(result[1]).toMatchObject({
            status: 'withdrawn',
            reviewedByUserId: null,
            reviewOperationKey: null,
          });
          expect(result[0]).toEqual(before[0]);
          expect(result[2]).toEqual(before[2]);
          expect(result[4]).toEqual(before[4]);
        } else {
          expect(withdraw.reason).toMatchObject({
            biz: BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
          });
          expect(approval.value.status).toBe(200);
          expect(result[1]).toMatchObject({ status: 'approved', reviewedByUserId: reviewerUserId });
          expect(result[0].workflowRevision).toBe(before[0].workflowRevision + 1);
        }
        const decisions = await prisma.auditLog.findMany({
          where: {
            resourceType: 'activity',
            resourceId: activityId,
            event: 'activity.publish',
            success: true,
            AND: [
              { context: { path: ['extra', 'reviewId'], equals: review.id } },
              {
                OR: ['publish-review-approve', 'publish-review-withdraw'].map((operation) => ({
                  context: { path: ['extra', 'operation'], equals: operation },
                })),
              },
            ],
          },
          select: { actorUserId: true },
        });
        expect(decisions).toEqual([
          { actorUserId: withdraw.status === 'fulfilled' ? creatorPayload.id : reviewerUserId },
        ]);
      },
    );

    it('keeps separate evidence for resubmission and never returns it through review or audit APIs', async () => {
      const activityId = await createActivity();
      const first = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
      await reviewService.withdraw(first.id, creatorPayload, AUDIT_META);
      const second = await reviewService.submitInitial(activityId, creatorPayload, AUDIT_META);
      const audits = await prisma.auditLog.findMany({
        where: {
          resourceType: 'activity',
          resourceId: activityId,
          actorUserId: creatorPayload.id,
          success: true,
          context: { path: ['extra', 'operation'], equals: 'publish-review-submit' },
        },
        select: { id: true, context: true },
      });
      expect(audits).toHaveLength(2);
      const digests = audits.map((a) => {
        const { extra } = a.context as {
          extra: { reviewId: string; submissionIdentityDigest: string };
        };
        expect([first.id, second.id]).toContain(extra.reviewId);
        expect(extra.submissionIdentityDigest).toMatch(/^[a-f0-9]{64}$/);
        return extra.submissionIdentityDigest;
      });
      expect(new Set(digests).size).toBe(2);
      const list = await request(httpServer(app))
        .get('/api/system/v1/audit-logs')
        .query({ resourceId: activityId })
        .set('Authorization', delegatedCreatorAuth)
        .expect(200);
      for (const entry of audits)
        expect(list.body.data.items).toContainEqual(expect.objectContaining({ id: entry.id }));
      const detail = await request(httpServer(app))
        .get('/api/system/v1/audit-logs/' + audits[0].id)
        .set('Authorization', delegatedCreatorAuth)
        .expect(200);
      const history = await request(httpServer(app))
        .get('/api/admin/v1/activity-publish-reviews/' + first.id)
        .set('Authorization', reviewerAuth)
        .expect(200);
      const response = await decide(second.id, 'return', reviewerAuth).expect(200);
      const replay = await decide(second.id, 'return', reviewerAuth).expect(200);
      expect(response.body.data).toEqual(replay.body.data);
      const exposed = JSON.stringify([
        first,
        second,
        list.body,
        detail.body,
        history.body,
        response.body,
        replay.body,
      ]);
      expect(exposed).not.toContain('submissionIdentityDigest');
      for (const digest of digests) expect(exposed).not.toContain(digest);
    });
  });

  it('uses seeded TREE policies for four positions, denies a sibling and prevents the submitter from reviewing', async () => {
    const parent = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const rootId = parent.parentId!;
    const child = await prisma.organization.create({
      data: { name: '下级小组', nodeTypeCode: 'activity-review-team', parentId: organizationId },
    });
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: rootId, descendantId: child.id, depth: 2 },
        { ancestorId: organizationId, descendantId: child.id, depth: 1 },
        { ancestorId: child.id, descendantId: child.id, depth: 0 },
      ],
    });
    for (const id of [outsideOrganizationId, child.id])
      await prisma.memberOrganizationMembership.create({
        data: {
          organizationId: id,
          memberId: creatorPayload.memberId!,
          membershipType: 'SECONDARY',
        },
      });
    const role = await prisma.rbacRole.create({
      data: { code: 'activity-publish-reviewer', displayName: '职务发布审核' },
    });
    const permissions = await prisma.permission.findMany({
      where: {
        code: {
          in: [
            'activity.publish.record',
            'activity-review.read.request',
            'activity-review.return.request',
          ],
        },
      },
    });
    await prisma.rolePermission.createMany({
      data: permissions.map((perm) => ({ permissionId: perm.id, roleId: role.id })),
    });
    const approve = (id: string, auth: string) =>
      request(httpServer(app))
        .post(`/api/admin/v1/activity-publish-reviews/${id}/approve`)
        .set('Authorization', auth)
        .send({ requiresInsuranceConfirmed: true });
    const pending = async (id: string) =>
      reviewService.submitInitial(
        await createActivity({ organizationId: id }),
        creatorPayload,
        AUDIT_META,
      );
    const sibling = await pending(outsideOrganizationId);
    for (const code of ['dept-leader', 'dept-deputy', 'team-leader', 'vice-captain']) {
      const team = ['team-leader', 'vice-captain'].includes(code);
      const policy = RBAC_SEED_CATALOG.positionRolePolicies.all.find(
        (p) => p.positionCode === code && p.roleCode === role.code,
      )!;
      expect(policy.scopeMode).toBe('TREE');
      const position = await prisma.organizationPosition.create({
        data: { code, name: code, categoryCode: code.endsWith('leader') ? 'LEADER' : 'DEPUTY' },
      });
      await prisma.organizationPositionRolePolicy.create({
        data: { positionId: position.id, roleId: role.id, scopeMode: policy.scopeMode },
      });
      const user = await createTestUser(app, { username: 'publish-' + code, role: Role.USER });
      const member = await prisma.member.create({
        data: {
          memberNo: 'publish-' + code,
          ...memberIdentityData('职务审核员'),
          gradeCode: 'level-3',
        },
      });
      await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
      await prisma.organizationPositionAssignment.create({
        data: {
          positionId: position.id,
          organizationId: team ? rootId : organizationId,
          memberId: member.id,
          startedAt: new Date('2020-01-01'),
        },
      });
      const auth = (await loginAs(app, user.username)).authHeader;
      if (!team) expectBizError(await approve(sibling.id, auth), BizCode.RBAC_FORBIDDEN);
      else await approve((await pending(outsideOrganizationId)).id, auth).expect(200);
      for (const id of [organizationId, child.id])
        await approve((await pending(id)).id, auth).expect(200);
      if (code === 'vice-captain') {
        await prisma.organizationPositionAssignment.create({
          data: {
            positionId: position.id,
            organizationId: rootId,
            memberId: creatorPayload.memberId!,
            startedAt: new Date('2020-01-01'),
          },
        });
        expectBizError(
          await approve(sibling.id, creatorAuth),
          BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
        );
      }
    }
  }, 60000);

  registerMyPublishReviewCases(() => ({
    app,
    prisma,
    reviewService,
    creatorPayload,
    creatorAuth,
    reviewerAuth,
    delegatedCreatorAuth,
    reviewerMemberId,
    reviewerUserId,
    activityTypeCode,
    organizationId,
    createActivity,
    publishThroughReview,
  }));
});
