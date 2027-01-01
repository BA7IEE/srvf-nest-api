import { ActivityNotificationProducer } from '../../src/modules/activities/activity-notification-producer';
import { activityMapPoint, sessionMapPoint } from '../helpers/activity-map-location.fixture';
import type { INestApplication } from '@nestjs/common';
import { BindingScopeType, PrincipalType, Role, UserStatus } from '@prisma/client';
import request from 'supertest';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { PrismaService } from '../../src/database/prisma.service';
import { ActivityPublishReviewService } from '../../src/modules/activities/activity-publish-review.service';
import { loginAs } from '../fixtures/auth.fixture';
import { grantBizAdminToUser, seedBizAdminPermissionsAndRole } from '../fixtures/biz-admin.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

const AUDIT_META = { requestId: 'activity-review-e2e', ip: null, ua: null };
const APP_MANAGED_ACTIVITIES = '/api/app/v1/my/managed-activities';

describe('发布 33 · 首发招募范围与审批通知', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reviewService: ActivityPublishReviewService;
  let creatorAuth: string;
  let reviewerAuth: string;
  let creatorPayload: CurrentUserPayload;
  let rootId: string;
  let organizationId: string;
  let activityTypeCode: string;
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
      username: 'pub33-reviewer',
      role: Role.USER,
    });
    const creator = await createTestUser(app, {
      username: 'activity-review-creator',
      role: Role.ADMIN,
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
    rootId = root.id;
    const organization = await prisma.organization.create({
      data: {
        name: '活动审核执行组织',
        nodeTypeCode: 'activity-review-team',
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
    activityTypeCode = 'activity-review-training';
    await prisma.dictItem.create({
      data: {
        typeId: activityType.id,
        code: activityTypeCode,
        label: '发布审核训练',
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

  function publicationIntents(activityId: string) {
    return prisma.notificationOutboxIntent.findMany({
      where: { aggregateType: 'activity', aggregateId: activityId },
      select: { eventKey: true, eventType: true, destinationRef: true, payload: true },
    });
  }

  async function selectMetrics(activityId: string) {
    await request(httpServer(app))
      .put(`${APP_MANAGED_ACTIVITIES}/${activityId}/metric-selection`)
      .set('Authorization', creatorAuth)
      .send({
        operationKey: `direct-publish-metric-selection-${sequence}`,
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      })
      .expect(200);
  }

  async function decide(reviewId: string, approve: boolean) {
    const action = approve ? 'approve' : 'return';
    const operationKey = 'pub33-' + action + '-' + sequence;
    const command = approve
      ? { operationKey, requiresInsuranceConfirmed: true }
      : { operationKey, reviewNote: '补充安排' };
    const submit = () =>
      request(httpServer(app))
        .post('/api/admin/v1/activity-publish-reviews/' + reviewId + '/' + action)
        .set('Authorization', reviewerAuth)
        .send(command)
        .expect(200);
    await submit();
    await submit();
    const results = await prisma.notificationOutboxIntent.findMany({
      where: { aggregateType: 'activity_publish_review', aggregateId: reviewId },
      select: { destinationRef: true, payload: true },
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      destinationRef: creatorPayload.memberId,
      payload: { title: approve ? '活动发布审核已通过' : '活动发布审核已退回' },
    });
  }

  it('审批结果写入失败时，发布和审核一并回滚', async () => {
    const id = await createActivity({ isPublicRegistration: true });
    const review = await reviewService.submitInitial(id, creatorPayload, AUDIT_META);
    const failure = jest
      .spyOn(app.get(ActivityNotificationProducer), 'enqueueReviewOutcome')
      .mockRejectedValueOnce(new Error('synthetic outbox failure'));
    try {
      await request(httpServer(app))
        .post('/api/admin/v1/activity-publish-reviews/' + review.id + '/approve')
        .set('Authorization', reviewerAuth)
        .send({ requiresInsuranceConfirmed: true })
        .expect(500);
      expect(failure).toHaveBeenCalledTimes(1);
    } finally {
      failure.mockRestore();
    }
    await expect(prisma.activity.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
      statusCode: 'draft',
      workflowRevision: 0,
    });
    await expect(
      prisma.activityPublishReview.findUniqueOrThrow({ where: { id: review.id } }),
    ).resolves.toMatchObject({ status: 'pending' });
    await expect(publicationIntents(id)).resolves.toEqual([]);
  });

  it('原版审核及重放只通知发起人', async () => {
    const id = await createActivity({ isPublicRegistration: true });
    const review = await reviewService.submitInitial(id, creatorPayload, AUDIT_META);
    await decide(review.id, true);
    await expect(publicationIntents(id)).resolves.toEqual([]);
  });

  it('退回及重放不招募', async () => {
    const id = await createActivity({ isPublicRegistration: true });
    const review = await reviewService.submitInitial(id, creatorPayload, AUDIT_META);
    await decide(review.id, false);
    await expect(publicationIntents(id)).resolves.toEqual([]);
  });

  it('部门可见的新版提案通过后不自动招募部门队员', async () => {
    const id = await createActivity({ visibilityCode: 'department', isPublicRegistration: true });
    await selectMetrics(id);
    const review = await reviewService.submitInitialProposal(
      id,
      { operationKey: 'pub33-initial-proposal', confirmation: true },
      creatorPayload,
      AUDIT_META,
    );
    await decide(review.id, true);
    await expect(publicationIntents(id)).resolves.toEqual([]);
  });

  it('直发与同键重放不招募', async () => {
    const activityId = await createActivity({ isPublicRegistration: true });
    await selectMetrics(activityId);
    const url = '/api/admin/v1/activity-publish-reviews/effective/' + activityId;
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
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: creatorPayload.id,
        roleId: role.id,
        scopeType: BindingScopeType.ORGANIZATION,
        scopeOrgId: organizationId,
      },
    });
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

    const first = await confirm().expect(200);
    const replay = await confirm().expect(200);
    expect(replay.body.data).toEqual(first.body.data);
    await expect(publicationIntents(activityId)).resolves.toEqual([]);
  });

  it('主动选择全队仅通知部门内队员，审批重放不重复', async () => {
    const id = await createActivity({ visibilityCode: 'department', isPublicRegistration: true });
    await selectMetrics(id);
    await request(httpServer(app))
      .patch('/api/admin/v1/activities/' + id + '/publish-with-audience-tags')
      .set('Authorization', creatorAuth)
      .send({ requiresInsuranceConfirmed: true, audienceTagCodes: [] })
      .expect(200);
    const review = await prisma.activityPublishReview.findFirstOrThrow({
      where: { activityId: id, status: 'pending' },
    });
    await decide(review.id, true);
    const notices = await publicationIntents(id);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      destinationRef: creatorPayload.memberId,
      payload: { notificationTypeCode: 'activity-published' },
    });
  });

  it('选发和审批结果入箱后异常一并回滚，同键重试和重放不重复', async () => {
    const id = await createActivity({ visibilityCode: 'department', isPublicRegistration: true });
    await selectMetrics(id);
    await request(httpServer(app))
      .patch('/api/admin/v1/activities/' + id + '/publish-with-audience-tags')
      .set('Authorization', creatorAuth)
      .send({ requiresInsuranceConfirmed: true, audienceTagCodes: [] })
      .expect(200);
    const review = await prisma.activityPublishReview.findFirstOrThrow({
      where: { activityId: id, status: 'pending' },
    });
    const reviewer = await prisma.user.findUniqueOrThrow({
      where: { username: 'pub33-reviewer' },
      select: { id: true, username: true, role: true, status: true, memberId: true },
    });
    const command = { operationKey: 'pub33-approve-' + sequence, requiresInsuranceConfirmed: true };
    const where = {
      OR: [
        { aggregateType: 'activity', aggregateId: id },
        { aggregateType: 'activity_publish_review', aggregateId: review.id },
      ],
    };
    const producer = app.get(ActivityNotificationProducer);
    const enqueue = producer.enqueuePublishedWithAudienceTags.bind(producer);
    const failure = new Error('synthetic failure after both publication intents');
    let reached = false;
    const injection = jest
      .spyOn(producer, 'enqueuePublishedWithAudienceTags')
      .mockImplementationOnce(async (tx, input) => {
        await enqueue(tx, input);
        const rows = await tx.notificationOutboxIntent.findMany({ where });
        expect(rows).toHaveLength(2);
        expect(rows.find((row) => row.aggregateId === id)).toMatchObject({
          destinationRef: creatorPayload.memberId,
          payload: { notificationTypeCode: 'activity-published' },
        });
        expect(rows.find((row) => row.aggregateId === review.id)).toMatchObject({
          destinationRef: creatorPayload.memberId,
          payload: { title: '活动发布审核已通过' },
        });
        reached = true;
        throw failure;
      });
    try {
      const approval = reviewService.approve(review.id, command, reviewer, AUDIT_META);
      await expect(approval).rejects.toBe(failure);
      expect(reached).toBe(true);
      expect(injection).toHaveBeenCalledTimes(1);
    } finally {
      injection.mockRestore();
    }
    await expect(prisma.activity.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
      statusCode: 'draft',
      workflowRevision: review.baseRevision,
    });
    await expect(
      prisma.activityPublishReview.findUniqueOrThrow({ where: { id: review.id } }),
    ).resolves.toMatchObject({ status: 'pending', reviewOperationKey: null });
    await expect(prisma.notificationOutboxIntent.count({ where })).resolves.toBe(0);

    // decide 使用同一操作键连续审批两次，并回读唯一的审批结果和收件人。
    await decide(review.id, true);
    const notices = await publicationIntents(id);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      destinationRef: creatorPayload.memberId,
      payload: { notificationTypeCode: 'activity-published' },
    });
    const activity = { where: { activityId: id } };
    await expect(prisma.activityInvitation.count(activity)).resolves.toBe(0);
    await expect(prisma.activityRegistration.count(activity)).resolves.toBe(0);
    await expect(prisma.activityParticipationIdentity.count(activity)).resolves.toBe(0);
  });

  it('选部门只通知两边均在册的队员，审批重放不产生邀请、报名或录取', async () => {
    const selected = await prisma.organization.create({
      data: { name: '合成收件部门', nodeTypeCode: 'activity-review-team', parentId: rootId },
    });
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: rootId, descendantId: selected.id, depth: 1 },
        { ancestorId: selected.id, descendantId: selected.id, depth: 0 },
      ],
    });
    // 发起人仅属承办部门。另两人都在收件部门，只有一人也在承办部门。
    async function selectedMember(username: string) {
      const user = await createTestUser(app, { username, role: Role.USER });
      const member = await prisma.member.create({
        data: {
          memberNo: username,
          ...memberIdentityData(username),
          gradeCode: 'level-3',
          memberOrganizationMemberships: { create: { organizationId: selected.id } },
        },
      });
      await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
      return member.id;
    }
    await selectedMember('pub33-selected-only');
    const both = await selectedMember('pub33-both');
    await prisma.memberOrganizationMembership.create({
      data: { memberId: both, organizationId, membershipType: 'SECONDARY' },
    });
    const id = await createActivity({ visibilityCode: 'department', isPublicRegistration: true });
    await selectMetrics(id);
    await request(httpServer(app))
      .patch('/api/admin/v1/activities/' + id + '/publish-with-audience-tags')
      .set('Authorization', creatorAuth)
      .send({
        requiresInsuranceConfirmed: true,
        audienceTagCodes: [],
        audienceOrganizationIds: [selected.id],
      })
      .expect(200);
    const where = { activityId: id };
    const review = await prisma.activityPublishReview.findFirstOrThrow({
      where: { ...where, status: 'pending' },
    });
    expect(review.audienceOrganizationIds).toEqual([selected.id]);
    await expect(publicationIntents(id)).resolves.toEqual([]);
    await decide(review.id, true);
    const notices = await publicationIntents(id);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      eventType: 'notification.targeted',
      destinationRef: both,
      payload: {
        recipientMemberId: both,
        notificationTypeCode: 'activity-published',
        recipientFreeze: {
          basisKind: 'hosting-department',
          basisRef: ['host:' + organizationId, 'org:' + selected.id],
          cohortSize: 1,
        },
      },
    });
    await expect(prisma.activityInvitation.count({ where })).resolves.toBe(0);
    await expect(prisma.activityRegistration.count({ where })).resolves.toBe(0);
    await expect(prisma.activityParticipationIdentity.count({ where })).resolves.toBe(0);
  });
});
