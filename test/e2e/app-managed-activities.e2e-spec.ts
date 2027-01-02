import { activityMapPoint, sessionMapPoint } from '../helpers/activity-map-location.fixture';
import type { INestApplication } from '@nestjs/common';
import {
  BindingScopeType,
  MemberStatus,
  OrganizationStatus,
  PrincipalType,
  Role,
} from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { grantBizAdminToUser, seedBizAdminPermissionsAndRole } from '../fixtures/biz-admin.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { duringCreationWait } from '../helpers/activity-creation-wait';
import { ActivityWorkflowQueryService } from '../../src/modules/activities/activity-workflow-query.service';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

describe('App managed activities core', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let rootOrganizationId: string;
  let organizationId: string;
  let targetBranchOrganizationId: string;
  let targetOrganizationId: string;
  let inactiveOrganizationId: string;
  let activityTypeCode: string;
  let attendanceRoleCode: string;
  let reviewerAuth: string;
  let bizAdminRoleId: string;
  let crossOrgRoleId: string;
  let publisherRoleId: string;
  let sequence = 0;
  const previousGate = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    await seedActivityResponsibilitySystemRoles(app);
    bizAdminRoleId = (await seedBizAdminPermissionsAndRole(app)).bizAdminRoleId;
    const reviewer = await createTestUser(app, {
      username: 'managed-activities-reviewer',
      role: Role.SUPER_ADMIN,
    });
    reviewerAuth = (await loginAs(app, reviewer.username)).authHeader;

    const root = await prisma.organization.create({
      data: { name: 'Managed Activities Root', nodeTypeCode: 'managed-activities-root' },
      select: { id: true },
    });
    rootOrganizationId = root.id;
    const organization = await prisma.organization.create({
      data: {
        name: 'Managed Activities Team',
        nodeTypeCode: 'managed-activities-team',
        parentId: root.id,
      },
      select: { id: true },
    });
    organizationId = organization.id;
    const targetBranch = await prisma.organization.create({
      data: {
        name: 'Managed Activities Target Branch',
        nodeTypeCode: 'managed-activities-branch',
        parentId: root.id,
      },
      select: { id: true },
    });
    targetBranchOrganizationId = targetBranch.id;
    const targetOrganization = await prisma.organization.create({
      data: {
        name: 'Managed Activities Target Team',
        nodeTypeCode: 'managed-activities-team',
        parentId: targetBranch.id,
      },
      select: { id: true },
    });
    targetOrganizationId = targetOrganization.id;
    const inactiveOrganization = await prisma.organization.create({
      data: {
        name: 'Managed Activities Inactive Team',
        nodeTypeCode: 'managed-activities-team',
        parentId: root.id,
        status: OrganizationStatus.INACTIVE,
      },
      select: { id: true },
    });
    inactiveOrganizationId = inactiveOrganization.id;
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: root.id, descendantId: root.id, depth: 0 },
        { ancestorId: root.id, descendantId: organization.id, depth: 1 },
        { ancestorId: root.id, descendantId: targetBranch.id, depth: 1 },
        { ancestorId: root.id, descendantId: targetOrganization.id, depth: 2 },
        { ancestorId: root.id, descendantId: inactiveOrganization.id, depth: 1 },
        { ancestorId: organization.id, descendantId: organization.id, depth: 0 },
        { ancestorId: targetBranch.id, descendantId: targetBranch.id, depth: 0 },
        { ancestorId: targetBranch.id, descendantId: targetOrganization.id, depth: 1 },
        {
          ancestorId: targetOrganization.id,
          descendantId: targetOrganization.id,
          depth: 0,
        },
        {
          ancestorId: inactiveOrganization.id,
          descendantId: inactiveOrganization.id,
          depth: 0,
        },
      ],
    });
    const crossOrgPermission = await prisma.permission.upsert({
      where: { code: 'activity.create.cross-org' },
      update: {},
      create: {
        code: 'activity.create.cross-org',
        module: 'activity',
        action: 'create-cross-org',
        resourceType: 'organization',
      },
      select: { id: true },
    });
    const crossOrgRole = await prisma.rbacRole.create({
      data: {
        code: 'managed-activities-cross-org-initiator',
        displayName: 'Managed activities cross-org initiator',
      },
      select: { id: true },
    });
    crossOrgRoleId = crossOrgRole.id;
    await prisma.rolePermission.create({
      data: { roleId: crossOrgRole.id, permissionId: crossOrgPermission.id },
    });
    const publishPermission = await prisma.permission.findUniqueOrThrow({
      where: { code: 'activity.publish.record' },
      select: { id: true },
    });
    const publishRole = await prisma.rbacRole.create({
      data: {
        code: 'managed-activities-publisher',
        displayName: 'Managed activities publisher',
      },
      select: { id: true },
    });
    publisherRoleId = publishRole.id;
    await prisma.rolePermission.create({
      data: { roleId: publishRole.id, permissionId: publishPermission.id },
    });
    const activityType = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    activityTypeCode = 'managed-training';
    await prisma.dictItem.create({
      data: { typeId: activityType.id, code: activityTypeCode, label: '管理活动训练' },
    });
    const attendanceRole = await prisma.dictType.create({
      data: { code: 'attendance_role', label: '考勤角色' },
      select: { id: true },
    });
    attendanceRoleCode = 'managed-member';
    await prisma.dictItem.create({
      data: { typeId: attendanceRole.id, code: attendanceRoleCode, label: '活动成员' },
    });
  });

  afterAll(async () => {
    await app.close();
    if (previousGate === undefined) {
      delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
    } else {
      process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = previousGate;
    }
  });

  // A second linked account can keep the former member eligible without sending
  // requests itself. Only the actors that use HTTP need a login.
  async function createLinkedMember(
    label: string,
    gradeCode = 'level-3',
    grantPublish = false,
    role: Role = Role.USER,
  ) {
    sequence += 1;
    const member = await prisma.member.create({
      data: {
        memberNo: `managed-${label}-${sequence}`,
        ...memberIdentityData(`Managed ${label} ${sequence}`),
        gradeCode,
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    const user = await createTestUser(app, {
      username: `managed-${label.slice(0, 18)}-${sequence}`,
      role,
    });
    await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    await prisma.memberOrganizationMembership.create({
      data: { memberId: member.id, organizationId },
    });
    if (grantPublish) {
      await grantBizAdminToUser(app, user.id, bizAdminRoleId);
    }
    return { memberId: member.id, userId: user.id, username: user.username };
  }

  async function createMember(
    label: string,
    gradeCode = 'level-3',
    grantPublish = false,
    role: Role = Role.USER,
  ): Promise<{ memberId: string; userId: string; auth: string }> {
    const { memberId, userId, username } = await createLinkedMember(
      label,
      gradeCode,
      grantPublish,
      role,
    );
    return { memberId, userId, auth: (await loginAs(app, username)).authHeader };
  }

  function createPayload(title: string) {
    return {
      title,
      activityTypeCode,
      organizationId,
      startAt: '2099-10-01T01:00:00.000Z',
      endAt: '2099-10-01T05:00:00.000Z',
      registrationDeadline: '2099-09-30T12:00:00.000Z',
      location: '深圳',
      ...activityMapPoint,
      capacity: 20,
      allocationModeCode: 'first_come',
    };
  }

  async function selectNotRequired(activityId: string): Promise<void> {
    await prisma.activity.update({
      where: { id: activityId },
      data: {
        metricRequirementCode: 'not_required',
        selectedMetricSetVersionId: null,
        selectedMetricSetDefinitionHash: null,
        metricSelectionRevision: 1,
      },
    });
  }

  async function createManagedDraft(actor: { auth: string }, title: string): Promise<string> {
    const response = await request(httpServer(app))
      .post('/api/app/v1/my/managed-activities')
      .set('Authorization', actor.auth)
      .send(createPayload(title));
    expect(response.status).toBe(201);
    const activityId = response.body.data.activity.id as string;
    await selectNotRequired(activityId);
    return activityId;
  }

  async function addLiveSession(actor: { auth: string }, activityId: string): Promise<void> {
    const response = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/sessions`)
      .set('Authorization', actor.auth)
      .send({
        code: `managed-session-${sequence}`,
        name: '发布审核主场次',
        startAt: '2099-10-01T01:00:00.000Z',
        endAt: '2099-10-01T05:00:00.000Z',
        locationText: '深圳会场',
        ...sessionMapPoint,
        checkInOpenAt: '2099-10-01T00:30:00.000Z',
        checkInCloseAt: '2099-10-01T02:00:00.000Z',
        checkOutOpenAt: '2099-10-01T03:00:00.000Z',
        checkOutCloseAt: '2099-10-01T05:00:00.000Z',
        locationRequired: false,
      });
    expect(response.status).toBe(201);
  }

  async function publishThroughReview(actor: { auth: string }, activityId: string): Promise<void> {
    await addLiveSession(actor, activityId);
    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/publish-reviews`)
      .set('Authorization', actor.auth)
      .send({ operationKey: `managed-initial-submit-${sequence}`, confirmation: true });
    expect(submitted.status).toBe(200);
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({
        requiresInsuranceConfirmed: true,
        operationKey: `managed-initial-approve-${sequence}`,
      })
      .expect(200);
  }

  async function grantCrossOrgInitiation(
    memberId: string,
    scopeType: BindingScopeType,
    scopeOrgId?: string,
  ): Promise<void> {
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: memberId,
        roleId: crossOrgRoleId,
        scopeType,
        scopeOrgId,
      },
    });
  }

  async function grantPublishRecord(userId: string, scopeOrgId: string): Promise<void> {
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: userId,
        roleId: publisherRoleId,
        scopeType: BindingScopeType.ORGANIZATION,
        scopeOrgId,
      },
    });
  }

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

  it('keeps the age filter after clearing grades and refuses a legacy review that cannot activate it', async () => {
    const actor = await createMember('age-only');
    const id = await createManagedDraft(actor, '保留年龄条件');
    const root = `/api/app/v1/my/managed-activities/${id}`;
    const ruleSets = [
      {
        scope: { sessionId: null, positionId: null },
        rules: [
          {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            codes: ['volunteer'],
            sortOrder: 0,
          },
          {
            ruleTypeCode: 'age',
            enforcementCode: 'block',
            operator: 'between',
            minYears: 18,
            maxYears: null,
            sortOrder: 1,
          },
        ],
      },
    ];
    await request(httpServer(app))
      .put(`${root}/qualification-rules`)
      .set('Authorization', actor.auth)
      .send({ ruleSets })
      .expect(200);
    await request(httpServer(app))
      .patch(root)
      .set('Authorization', actor.auth)
      .send({ gradeCodes: [] })
      .expect(200);
    const retained = await request(httpServer(app))
      .get(`${root}/qualification-rules`)
      .set('Authorization', actor.auth)
      .expect(200);
    expect(retained.body.data.ruleSets[0].rules).toMatchObject([
      { ruleTypeCode: 'age', minYears: 18 },
    ]);
    await addLiveSession(actor, id);
    const legacy = await request(httpServer(app))
      .post(`${root}/submit-publish-review`)
      .set('Authorization', actor.auth);
    expectBizError(legacy, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    expect(await prisma.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
    await request(httpServer(app))
      .post(`${root}/publish-reviews`)
      .set('Authorization', actor.auth)
      .send({ operationKey: `managed-age-${sequence}`, confirmation: true })
      .expect(200);
  });

  it.each([[], ['volunteer', 'reserve']].map((gradeCodes) => ({ gradeCodes })))(
    'keeps metric selection authority for a regular initiator with grades $gradeCodes',
    async ({ gradeCodes }) => {
      const actor = await createMember('regular-owner');
      const created = await request(httpServer(app))
        .post('/api/app/v1/my/managed-activities')
        .set('Authorization', actor.auth)
        .send({ ...createPayload('普通发起人登录手机创建'), gradeCodes })
        .expect(201);
      const id = created.body.data.activity.id as string;
      const root = `/api/app/v1/my/managed-activities/${id}`;
      await addLiveSession(actor, id);
      const submit = () =>
        request(httpServer(app))
          .post(`${root}/publish-reviews`)
          .set('Authorization', actor.auth)
          .send({ operationKey: `managed-owner-${sequence}`, confirmation: true });
      expectBizError(await submit(), BizCode.ACTIVITY_METRIC_SELECTION_INVALID);
      const selection = {
        operationKey: `managed-select-${sequence}`,
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      };
      await request(httpServer(app))
        .put(`${root}/metric-selection`)
        .set('Authorization', actor.auth)
        .send(selection)
        .expect(403);
      await request(httpServer(app))
        .put(`/api/admin/v1/activities/${id}/metric-selection`)
        .set('Authorization', reviewerAuth)
        .send(selection)
        .expect(404);
      const editRole = await prisma.rbacRole.create({
        data: {
          code: 'managed-edit-' + sequence,
          displayName: '本场编辑',
          rolePermissions: {
            create: { permission: { connect: { code: 'activity.update.record' } } },
          },
        },
      });
      await prisma.roleBinding.create({
        data: {
          principalType: PrincipalType.USER,
          principalId: actor.userId,
          roleId: editRole.id,
          scopeType: BindingScopeType.ACTIVITY,
          scopeActivityId: id,
        },
      });
      await request(httpServer(app))
        .put(`${root}/metric-selection`)
        .set('Authorization', actor.auth)
        .send(selection)
        .expect(200);
      const submitted = await submit().expect(200);
      await request(httpServer(app))
        .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/approve`)
        .set('Authorization', reviewerAuth)
        .send({ requiresInsuranceConfirmed: true, operationKey: `managed-approve-${sequence}` })
        .expect(200);
      const rules = await prisma.activityQualificationRuleSet.findMany({
        where: { activityId: id, statusCode: 'active' },
        include: { rules: true },
      });
      expect(rules.flatMap((r) => r.rules.map((rule) => rule.ruleTypeCode))).toEqual(
        gradeCodes.length ? ['grade'] : [],
      );
    },
  );

  it('AUD-0071 durable ordinary draft replays one creation and its receipt only for the same actor', async () => {
    const owner = await createMember('durable-draft-owner');
    const other = await createMember('durable-draft-other');
    const title = 'Managed draft durable receipt';
    const operationKey = 'durable-managed-draft-01';
    const ordinary = createPayload(title);
    const route = '/api/app/v1/my/managed-activities';
    const create = (body: object, auth = owner.auth) =>
      request(httpServer(app)).post(route).set('Authorization', auth).send(body);
    const receipt = (auth: string) =>
      request(httpServer(app))
        .get(`${route}/draft-creation-receipt`)
        .query({ operationKey })
        .set('Authorization', auth);

    expectBizError(await receipt(owner.auth), BizCode.ACTIVITY_NOT_FOUND);
    const payload = { ...ordinary, operationKey };
    const [first, replay] = await Promise.all([create(payload), create(payload)]);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    const activityId = first.body.data.activity.id as string;
    expect(replay.body.data.activity.id).toBe(activityId);
    await expect(prisma.activity.count({ where: { title } })).resolves.toBe(1);
    const owned = await receipt(owner.auth).expect(200);
    expect(owned.body.data).toEqual({ activityId });
    expectBizError(await receipt(other.auth), BizCode.ACTIVITY_NOT_FOUND);
    expectBizError(await create({ ...payload, title: title + ' changed' }), BizCode.BAD_REQUEST);
    await expect(
      prisma.activityCreationCommandReceipt.findMany({
        where: { actorUserId: owner.userId, operationKey },
        select: { commandCode: true, activityId: true },
      }),
    ).resolves.toEqual([{ commandCode: 'create_managed_draft', activityId }]);
    await expect(prisma.activity.count({ where: { title: { startsWith: title } } })).resolves.toBe(
      1,
    );
    const later = await create({ ...ordinary, operationKey: operationKey + '-another' }).expect(
      201,
    );
    expect(later.body.data.activity.id).not.toBe(activityId);
    const legacy = await create(ordinary).expect(201);
    expect(legacy.body.data.activity.id).not.toBe(activityId);
    await expect(prisma.activity.count({ where: { title } })).resolves.toBe(3);
  });

  it.each(['first POST', 'repeat POST', 'GET by key', 'GET behind User'] as const)(
    'rejects %s when the waiting account is rebound and another account keeps its former member eligible',
    async (step) => {
      const owner = await createMember('receipt-owner');
      const other = await createLinkedMember('receipt-backup');
      const operationKey = 'waiting-ordinary-' + sequence;
      const route = '/api/app/v1/my/managed-activities';
      const title = 'Managed receipt ' + sequence;
      const payload = { ...createPayload(title), operationKey };
      const post = () =>
        request(httpServer(app)).post(route).set('Authorization', owner.auth).send(payload);
      const get = () =>
        request(httpServer(app))
          .get(route + '/draft-creation-receipt')
          .query({ operationKey })
          .set('Authorization', owner.auth);
      const activityId =
        step === 'first POST'
          ? undefined
          : ((await post().expect(201)).body.data.activity.id as string);
      const receipts = () =>
        prisma.activityCreationCommandReceipt.findMany({
          where: { operationKey, actorUserId: owner.userId },
        });
      const before = await receipts();
      const blocker =
        step === 'GET by key'
          ? { activityId: activityId! }
          : step === 'GET behind User'
            ? { userId: owner.userId, lockedActivityId: activityId! }
            : { userId: owner.userId, operationKey };
      const response = await duringCreationWait(
        prisma,
        blocker,
        step.startsWith('GET') ? get : post,
        async (tx) => {
          await tx.user.update({ where: { id: other.userId }, data: { memberId: null } });
          await tx.user.update({ where: { id: owner.userId }, data: { memberId: other.memberId } });
          await tx.user.update({ where: { id: other.userId }, data: { memberId: owner.memberId } });
          await expect(
            tx.user.findFirst({
              where: {
                id: other.userId,
                memberId: owner.memberId,
                status: 'ACTIVE',
                deletedAt: null,
                member: { status: 'ACTIVE', deletedAt: null },
              },
              select: { id: true },
            }),
          ).resolves.toEqual({ id: other.userId });
        },
      );
      expectBizError(response, BizCode.FORBIDDEN);
      expect(JSON.stringify(response.body)).not.toContain(title);
      expect(await receipts()).toEqual(before);
      expect(await prisma.activity.count({ where: { title } })).toBe(activityId ? 1 : 0);
      if (activityId) {
        expect(JSON.stringify(response.body)).not.toContain(activityId);
        expectBizError(await get(), BizCode.ACTIVITY_NOT_FOUND);
        expectBizError(await post(), BizCode.ACTIVITY_NOT_FOUND);
      }
      await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: other.userId }, data: { memberId: null } });
        await tx.user.update({ where: { id: owner.userId }, data: { memberId: owner.memberId } });
        await tx.user.update({ where: { id: other.userId }, data: { memberId: other.memberId } });
      });
      const recovered = (await post().expect(201)).body.data.activity.id as string;
      if (activityId) expect(recovered).toBe(activityId);
      expect((await get().expect(200)).body.data).toEqual({ activityId: recovered });
      expect(await receipts()).toHaveLength(1);
      expect(await prisma.activity.count({ where: { title } })).toBe(1);
    },
  );

  it.each(['rebind', 'login revoked'] as const)(
    'returns no body if the committed ordinary draft and its detail read straddle a %s',
    async (step) => {
      const owner = await createMember('detail-owner');
      const other = await createLinkedMember('detail-owner-next');
      const operationKey = 'detail-ordinary-' + sequence;
      const route = '/api/app/v1/my/managed-activities';
      const title = 'Private draft ' + sequence;
      const payload = { ...createPayload(title), operationKey };
      const post = () =>
        request(httpServer(app)).post(route).set('Authorization', owner.auth).send(payload);
      const query = app.get(ActivityWorkflowQueryService);
      const detail = query.detail.bind(query);
      const intercept = jest.spyOn(query, 'detail').mockImplementationOnce(async (...args) => {
        const [activityId] = args;
        const receipt = await prisma.activityCreationCommandReceipt.findUniqueOrThrow({
          where: { activityId },
        });
        expect(receipt.operationKey).toBe(operationKey);
        if (step === 'rebind') {
          await prisma.$transaction(async (tx) => {
            await tx.user.update({ where: { id: other.userId }, data: { memberId: null } });
            await tx.user.update({
              where: { id: owner.userId },
              data: { memberId: other.memberId },
            });
            await tx.user.update({
              where: { id: other.userId },
              data: { memberId: owner.memberId },
            });
          });
        } else {
          const loginValidFrom = new Date();
          await prisma.userLoginSecurity.upsert({
            where: { userId: owner.userId },
            update: { loginValidFrom },
            create: { userId: owner.userId, loginValidFrom },
          });
        }
        return detail(...args);
      });
      try {
        const response = await post();
        expect(intercept).toHaveBeenCalledTimes(1);
        expectBizError(response, step === 'rebind' ? BizCode.FORBIDDEN : BizCode.UNAUTHORIZED);
        expect(JSON.stringify(response.body)).not.toContain(title);
        const row = await prisma.activity.findFirstOrThrow({ where: { title } });
        expect(row.initiatorMemberId).toBe(owner.memberId);
        expect(JSON.stringify(response.body)).not.toContain(row.id);
        expect(await prisma.activity.count({ where: { title } })).toBe(1);
        expect(
          await prisma.activityCreationCommandReceipt.count({ where: { activityId: row.id } }),
        ).toBe(1);
      } finally {
        intercept.mockRestore();
      }
    },
  );

  it('keeps the ordinary receipt but withholds the transferred draft and never overwrites a later edit', async () => {
    const owner = await createMember('transfer-owner');
    const next = await createLinkedMember('transfer-next');
    const route = '/api/app/v1/my/managed-activities';
    const operationKey = 'transfer-ordinary-' + sequence;
    const payload = { ...createPayload('Ordinary before transfer'), operationKey };
    const post = () =>
      request(httpServer(app)).post(route).set('Authorization', owner.auth).send(payload);
    const get = () =>
      request(httpServer(app))
        .get(route + '/draft-creation-receipt')
        .query({ operationKey })
        .set('Authorization', owner.auth);
    const activityId = (await post().expect(201)).body.data.activity.id as string;
    const where = { id: activityId };
    const title = 'Ordinary after transfer';
    const receipt = () =>
      prisma.activityCreationCommandReceipt.findUniqueOrThrow({ where: { activityId } });
    const before = await receipt();
    const response = await duringCreationWait(prisma, { activityId }, get, async (tx) => {
      await tx.activity.update({ where, data: { initiatorMemberId: next.memberId, title } });
    });
    expectBizError(response, BizCode.ACTIVITY_NOT_FOUND);
    expectBizError(await post(), BizCode.ACTIVITY_NOT_FOUND);
    await prisma.activity.update({ where, data: { initiatorMemberId: owner.memberId } });
    expect((await post().expect(201)).body.data.activity).toMatchObject({ id: activityId, title });
    await prisma.activity.update({ where, data: { deletedAt: new Date() } });
    expectBizError(await get(), BizCode.ACTIVITY_NOT_FOUND);
    expectBizError(await post(), BizCode.ACTIVITY_NOT_FOUND);
    expect(await receipt()).toEqual(before);
  });

  it('ST1-011 rejects stale draft saves, preserves independent fields, and retains the pending review gate', async () => {
    const manager = await createMember('draft-version-owner');
    const activityId = await createManagedDraft(manager, 'Concurrent draft fields');
    await addLiveSession(manager, activityId);
    const route = `/api/app/v1/my/managed-activities/${activityId}`;
    const get = () => request(httpServer(app)).get(route).set('Authorization', manager.auth);
    const patch = (body: object) =>
      request(httpServer(app)).patch(route).set('Authorization', manager.auth).send(body);

    const initial = (await get().expect(200)).body.data.activity;
    const saved = (
      await patch({
        description: 'Updated in window A',
        expectedUpdatedAt: initial.updatedAt,
      }).expect(200)
    ).body.data.activity;
    expect(saved.updatedAt).not.toEqual(initial.updatedAt);
    expectBizError(
      await patch({ title: 'Stale title', expectedUpdatedAt: initial.updatedAt }),
      BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    );
    const fresh = (
      await patch({ title: 'Fresh title', expectedUpdatedAt: saved.updatedAt }).expect(200)
    ).body.data.activity;
    expect(fresh).toMatchObject({ title: 'Fresh title', description: 'Updated in window A' });

    const submitted = await request(httpServer(app))
      .post(`${route}/publish-reviews`)
      .set('Authorization', manager.auth)
      .send({ operationKey: `st1-011-draft-review-${sequence}`, confirmation: true })
      .expect(200);
    expect(submitted.body.data.status).toBe('pending');
    expectBizError(
      await patch({ description: 'Stale after submission', expectedUpdatedAt: fresh.updatedAt }),
      BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    );
    expect((await get().expect(200)).body.data.activity).toMatchObject({
      title: 'Fresh title',
      description: 'Updated in window A',
    });

    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, operationKey: `st1-011-draft-approve-${sequence}` })
      .expect(200);
    expectBizError(
      await patch({ description: 'Stale after publication', expectedUpdatedAt: fresh.updatedAt }),
      BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    );
    const legacyPublish = (await patch({ description: 'Published description' }).expect(200)).body
      .data.activity;
    expect(legacyPublish).toMatchObject({
      title: 'Fresh title',
      description: 'Published description',
    });
  });

  it('keeps /my/activities separate and supports draft CRUD, positions and initial review withdrawal', async () => {
    const manager = await createMember('draft-manager');
    const options = await request(httpServer(app))
      .get('/api/app/v1/my/managed-activities/organization-options')
      .set('Authorization', manager.auth);
    expect(options.status).toBe(200);
    expect(options.body.data).toEqual([
      expect.objectContaining({
        organizationId,
        pathLabel: 'Managed Activities Root / Managed Activities Team',
        source: 'membership',
      }),
    ]);
    const capabilities = await request(httpServer(app))
      .get('/api/app/v1/me/capabilities')
      .set('Authorization', manager.auth);
    expect(capabilities.body.data.activities.canInitiateActivity).toBe(true);
    expect(capabilities.body.data.managed.canViewManagedActivities).toBe(true);

    const created = await request(httpServer(app))
      .post('/api/app/v1/my/managed-activities')
      .set('Authorization', manager.auth)
      .send(createPayload('Managed draft'));
    expect(created.status).toBe(201);
    const activityId = created.body.data.activity.id as string;
    expect(created.body.data.activity.statusCode).toBe('draft');

    const updated = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', manager.auth)
      .send({ title: 'Managed draft updated', organizationId });
    expect(updated.status).toBe(200);
    expect(updated.body.data.activity.title).toBe('Managed draft updated');

    const position = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/positions`)
      .set('Authorization', manager.auth)
      .send({ name: '后勤', attendanceRoleCode, capacity: 10 });
    expect(position.status).toBe(201);
    expect(position.body.data.activityId).toBe(activityId);

    const managedList = await request(httpServer(app))
      .get('/api/app/v1/my/managed-activities')
      .set('Authorization', manager.auth);
    expect(managedList.status).toBe(200);
    expect(managedList.body.data.items).toEqual([
      expect.objectContaining({ activityId, relationship: 'initiator' }),
    ]);
    const participationList = await request(httpServer(app))
      .get('/api/app/v1/my/activities')
      .set('Authorization', manager.auth);
    expect(participationList.status).toBe(200);
    expect(participationList.body.data.items).toEqual([]);

    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/submit-publish-review`)
      .set('Authorization', manager.auth);
    expect(submitted.status).toBe(200);
    expect(submitted.body.data.status).toBe('pending');
    const withdrawn = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/withdraw-publish-review`)
      .set('Authorization', manager.auth);
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data.status).toBe('withdrawn');
  });

  it('scopes structure reads to registration managers and the count to managed detail', async () => {
    const initiator = await createMember('structure-origin');
    const owner = await createMember('structure-owner');
    const registration = await createMember('structure-reg');
    const attendance = await createMember('structure-check');
    const outsider = await createMember('structure-other');
    const activityId = await createManagedDraft(initiator, 'Structure lookup');
    const foreignId = await createManagedDraft(initiator, 'Foreign structure lookup');
    await addLiveSession(initiator, activityId);
    await addLiveSession(initiator, foreignId);
    const first = await prisma.activitySession.findFirstOrThrow({ where: { activityId } });
    const foreign = await prisma.activitySession.findFirstOrThrow({
      where: { activityId: foreignId },
    });
    const session = { ...first, id: undefined, createdAt: undefined, updatedAt: undefined };
    await prisma.activitySession.createMany({
      data: Array.from({ length: 101 }, (_, index) => ({
        ...session,
        code: `lookup-${index + 2}`,
        name: `场次 ${index + 2}`,
        sortOrder: index + 1,
        deletedAt: index === 100 ? new Date() : null,
      })),
    });
    await prisma.activitySessionPosition.createMany({
      data: Array.from({ length: 101 }, (_, index) => ({
        activityId,
        sessionId: first.id,
        code: `lookup-${index + 1}`,
        name: `岗位 ${index + 1}`,
        attendanceRoleCode,
        sortOrder: index,
      })),
    });
    await prisma.activityResponsibilityAssignment.createMany({
      data: [owner, registration, attendance].map((actor) => ({
        activityId,
        memberId: actor.memberId,
        assignedByUserId: initiator.userId,
        source: actor === owner ? 'transfer' : 'delegation',
        responsibilityType: actor === owner ? 'owner' : 'collaborator',
        canManageRegistrations: actor !== attendance,
        canManageAttendance: actor !== registration,
      })),
    });
    const base = `/api/app/v1/my/managed-activities/${activityId}`;
    const sessions = `${base}/sessions`;
    const positions = `${sessions}/${first.id}/positions`;
    const get = (path: string, auth: string) =>
      request(httpServer(app)).get(path).set('Authorization', auth);

    for (const actor of [owner, registration, attendance]) {
      for (const path of [base, sessions, positions]) await get(path, actor.auth).expect(404);
    }
    await prisma.activity.update({
      where: { id: activityId },
      data: { statusCode: 'published', publishedAt: new Date() },
    });
    for (const actor of [initiator, owner, registration]) {
      for (const [path, code] of [
        [sessions, 'lookup-101'],
        [positions, 'lookup-101'],
      ]) {
        const page = await get(path, actor.auth).query({ page: 2, pageSize: 100 }).expect(200);
        expect(page.body.data).toMatchObject({ total: 101, items: [{ code }] });
        expect(page.body.data.items).toHaveLength(1);
      }
    }
    const options = base + '/registration-member-options';
    await get(options, registration.auth).expect(403);
    const role = await prisma.rbacRole.findUniqueOrThrow({
      where: { code: 'activity-registration-collaborator' },
    });
    const assignment = await prisma.activityResponsibilityAssignment.findFirstOrThrow({
      where: { activityId, memberId: registration.memberId },
    });
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: registration.memberId,
        roleId: role.id,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activityId,
        status: 'ACTIVE',
        note: 'system:activity-responsibility:' + assignment.id,
        createdByUserId: initiator.userId,
      },
    });
    const invitee = await createMember('eligible-invitee');
    const candidates = await get(options, registration.auth).query({ pageSize: 100 }).expect(200);
    expect(candidates.body.data.items).toContainEqual({
      id: invitee.memberId,
      label: expect.any(String),
    });
    await get(base + '/collaborator-options', registration.auth).expect(404);
    await get(options, attendance.auth).expect(403);
    const overview = await get(base, attendance.auth).expect(200);
    expect(overview.body.data.counts.sessions).toBe(101);
    for (const path of [sessions, positions]) {
      await get(path, attendance.auth).expect(404);
      await get(path, outsider.auth).expect(404);
    }
    await get(base, outsider.auth).expect(404);
    await get(`${sessions}/${foreign.id}/positions`, registration.auth).expect(404);
    await request(httpServer(app))
      .delete(`${sessions}/${first.id}`)
      .set('Authorization', registration.auth)
      .expect(404);

    await prisma.activityResponsibilityAssignment.updateMany({
      where: { activityId },
      data: { status: 'revoked', endedAt: new Date(), endedByUserId: initiator.userId },
    });
    for (const actor of [owner, registration, attendance]) {
      for (const path of [base, sessions, positions]) {
        await get(path, actor.auth).expect(404);
      }
    }
    await get(options, registration.auth).expect(403);
    await get(sessions, initiator.auth).expect(200);
  });

  it('AC-005 clears registrationDeadline to database NULL without a 1970 projection', async () => {
    const manager = await createMember('deadline-clear');
    const activityId = await createManagedDraft(manager, 'Registration deadline can be cleared');

    const cleared = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', manager.auth)
      .send({ registrationDeadline: null });

    expect(cleared.status).toBe(200);
    const detail = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', manager.auth);
    expect(detail.status).toBe(200);
    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { registrationDeadline: true },
      }),
    ).resolves.toEqual({ registrationDeadline: null });
  });

  it('keeps the stored punch times when a manager edits the dates of an existing draft session', async () => {
    const owner = await createMember('preserve-punch-times');
    const activityId = await createManagedDraft(owner, 'Edit existing session dates');
    await addLiveSession(owner, activityId);
    const { id, checkInOpenAt, checkInCloseAt, checkOutOpenAt, checkOutCloseAt } =
      await prisma.activitySession.findFirstOrThrow({ where: { activityId } });
    const startAt = '2099-10-01T01:30:00.000Z';
    const endAt = '2099-10-01T04:30:00.000Z';

    await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}/sessions/${id}`)
      .set('Authorization', owner.auth)
      .send({ startAt, endAt })
      .expect(200);

    const saved = await prisma.activitySession.findUniqueOrThrow({ where: { id } });
    expect(saved).toMatchObject({
      startAt: new Date(startAt),
      endAt: new Date(endAt),
      checkInOpenAt,
      checkInCloseAt,
      checkOutOpenAt,
      checkOutCloseAt,
    });
  });

  it.each([true, false])(
    'rejects first POST to an active non-member team without consuming the draft key (keyed=%s)',
    async (keyed) => {
      const owner = await createMember('outside-team');
      const target = await prisma.organization.findUniqueOrThrow({
        where: { id: targetOrganizationId },
        select: { name: true, status: true, parentId: true, deletedAt: true },
      });
      expect(target).toMatchObject({
        status: OrganizationStatus.ACTIVE,
        parentId: targetBranchOrganizationId,
        deletedAt: null,
      });
      const memberships = () =>
        prisma.memberOrganizationMembership.findMany({
          where: { memberId: owner.memberId },
          select: { organizationId: true, status: true, endedAt: true, deletedAt: true },
        });
      const home = [{ organizationId, status: 'ACTIVE', endedAt: null, deletedAt: null }];
      expect(await memberships()).toEqual(home);
      const title = 'Ordinary team draft ' + sequence;
      const operationKey = 'ordinary-team-' + sequence;
      const payload = { ...createPayload(title), ...(keyed ? { operationKey } : {}) };
      const post = (body: object) =>
        request(httpServer(app))
          .post('/api/app/v1/my/managed-activities')
          .set('Authorization', owner.auth)
          .send(body);
      const counts = () =>
        Promise.all([
          workflowWriteCounts(),
          prisma.activityCreationCommandReceipt.count(),
          prisma.activitySession.count(),
          prisma.activitySessionPosition.count(),
          prisma.activityPlace.count(),
        ]);
      const before = await counts();
      const denied = await post({ ...payload, organizationId: targetOrganizationId }).expect(403);
      expect(denied.body).toEqual({ code: 20020, message: '无权为该组织发起活动', data: null });
      for (const value of [targetOrganizationId, target.name, owner.memberId, title, operationKey])
        expect(JSON.stringify(denied.body)).not.toContain(value);
      expect(await counts()).toEqual(before);
      expect(await memberships()).toEqual(home);

      const created = await post(payload).expect(201);
      const id = created.body.data.activity.id as string;
      const rows = await prisma.activity.findMany({
        where: { title },
        select: { id: true, organizationId: true, initiatorMemberId: true, statusCode: true },
      });
      expect(rows).toEqual([
        { id, organizationId, initiatorMemberId: owner.memberId, statusCode: 'draft' },
      ]);
      if (keyed) {
        const receipt = await prisma.activityCreationCommandReceipt.findUniqueOrThrow({
          where: { activityId: id },
        });
        expect(receipt).toMatchObject({ operationKey, actorUserId: owner.userId });
        const saved = await counts();
        expect((await post(payload).expect(201)).body.data.activity.id).toBe(id);
        expect(await counts()).toEqual(saved);
      }
    },
  );

  it('rejects an A-member moving a draft to B without cross-org grant', async () => {
    const owner = await createMember('cross-org-denied');
    const activityId = await createManagedDraft(owner, 'Cross-org denied draft');

    const response = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', owner.auth)
      .send({ organizationId: targetOrganizationId });

    expectBizError(response, BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { organizationId: true },
      }),
    ).resolves.toEqual({ organizationId });
  });

  it.each([
    ['a nonexistent organization', 'missing', BizCode.ORGANIZATION_NOT_FOUND],
    ['the root organization', 'root', BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN],
  ] as const)(
    'rejects creating a draft for %s without workflow side effects',
    async (_label, targetKind, expectedBizCode) => {
      const owner = await createMember(`create-${targetKind}`);
      const before = await workflowWriteCounts();
      const targetOrganization =
        targetKind === 'root' ? rootOrganizationId : 'managed-activities-missing-organization';

      const response = await request(httpServer(app))
        .post('/api/app/v1/my/managed-activities')
        .set('Authorization', owner.auth)
        .send({
          ...createPayload(`Create ${targetKind} organization draft`),
          organizationId: targetOrganization,
        });

      expectBizError(response, expectedBizCode);
      await expect(workflowWriteCounts()).resolves.toEqual(before);
    },
  );

  it.each([
    ['EXACT organization', BindingScopeType.ORGANIZATION],
    ['ORGANIZATION_TREE', BindingScopeType.ORGANIZATION_TREE],
  ] as const)(
    'does not let a %s cross-org grant replace target membership when moving a draft',
    async (_label, scopeType) => {
      const scopeOrgId =
        scopeType === BindingScopeType.ORGANIZATION
          ? targetOrganizationId
          : targetBranchOrganizationId;
      const owner = await createMember('cross-org-grant');
      await grantCrossOrgInitiation(owner.memberId, scopeType, scopeOrgId);
      const activityId = await createManagedDraft(owner, 'Cross-org grant draft');

      const response = await request(httpServer(app))
        .patch(`/api/app/v1/my/managed-activities/${activityId}`)
        .set('Authorization', owner.auth)
        .send({ organizationId: targetOrganizationId });

      expectBizError(response, BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
      await expect(
        prisma.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: { organizationId: true },
        }),
      ).resolves.toEqual({ organizationId });
    },
  );

  it('requires target-department B publication permission to move a draft there', async () => {
    const owner = await createMember('move-b-publish');
    const activityId = await createManagedDraft(owner, 'Move draft to B');
    await prisma.memberOrganizationMembership.create({
      data: { memberId: owner.memberId, organizationId: targetOrganizationId },
    });
    const move = () =>
      request(httpServer(app))
        .patch(`/api/app/v1/my/managed-activities/${activityId}`)
        .set('Authorization', owner.auth)
        .send({ organizationId: targetOrganizationId });
    const where = { id: activityId };
    try {
      await prisma.organization.update({
        where: { id: targetOrganizationId },
        data: { activityInitiationMode: 'B' },
      });
      const before = await workflowWriteCounts();
      expectBizError(await move(), BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
      expect(await workflowWriteCounts()).toEqual(before);
      await expect(
        prisma.activity.findUniqueOrThrow({ where, select: { organizationId: true } }),
      ).resolves.toEqual({ organizationId });

      await grantPublishRecord(owner.userId, organizationId);
      expectBizError(await move(), BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
      await expect(
        prisma.activity.findUniqueOrThrow({ where, select: { organizationId: true } }),
      ).resolves.toEqual({ organizationId });

      await grantPublishRecord(owner.userId, targetOrganizationId);
      const moved = await move();
      expect(moved.status).toBe(200);
      expect(moved.body.data.activity.organizationId).toBe(targetOrganizationId);
      await expect(
        prisma.activity.findUniqueOrThrow({
          where,
          select: { organizationId: true, initiatorMemberId: true },
        }),
      ).resolves.toEqual({
        organizationId: targetOrganizationId,
        initiatorMemberId: owner.memberId,
      });
    } finally {
      await prisma.organization.update({
        where: { id: targetOrganizationId },
        data: { activityInitiationMode: null },
      });
    }
  });

  it('rejects an INACTIVE target even with a GLOBAL cross-org grant', async () => {
    const owner = await createMember('cross-org-global-inactive');
    await grantCrossOrgInitiation(owner.memberId, BindingScopeType.GLOBAL);
    const activityId = await createManagedDraft(owner, 'Cross-org global inactive draft');

    const response = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', owner.auth)
      .send({ organizationId: inactiveOrganizationId });

    expectBizError(response, BizCode.ORGANIZATION_INACTIVE);
    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { organizationId: true },
      }),
    ).resolves.toEqual({ organizationId });
  });

  it('rejects an INACTIVE target even for SUPER_ADMIN', async () => {
    const superAdmin = await createMember(
      'cross-org-super-admin',
      'level-3',
      false,
      Role.SUPER_ADMIN,
    );
    const activityId = await createManagedDraft(superAdmin, 'Cross-org super-admin draft');

    const response = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', superAdmin.auth)
      .send({ organizationId: inactiveOrganizationId });

    expectBizError(response, BizCode.ORGANIZATION_INACTIVE);
  });

  it.each([
    ['a nonexistent organization', 'missing', BizCode.ORGANIZATION_NOT_FOUND],
    ['the root organization', 'root', BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN],
  ] as const)(
    'rejects %s as a draft update target without workflow side effects',
    async (_label, targetKind, expectedBizCode) => {
      const owner = await createMember(`cross-org-${targetKind}`);
      await grantCrossOrgInitiation(owner.memberId, BindingScopeType.GLOBAL);
      const activityId = await createManagedDraft(owner, `Cross-org ${targetKind} draft`);
      const before = await workflowWriteCounts();
      const targetOrganization =
        targetKind === 'root' ? rootOrganizationId : 'managed-activities-missing-organization';

      const response = await request(httpServer(app))
        .patch(`/api/app/v1/my/managed-activities/${activityId}`)
        .set('Authorization', owner.auth)
        .send({ organizationId: targetOrganization });

      expectBizError(response, expectedBizCode);
      await expect(workflowWriteCounts()).resolves.toEqual(before);
      await expect(
        prisma.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: { organizationId: true },
        }),
      ).resolves.toEqual({ organizationId });
    },
  );

  it('fails closed when a legacy draft has no persisted initiatorMemberId', async () => {
    const superAdmin = await createMember(
      'cross-org-null-initiator',
      'level-3',
      false,
      Role.SUPER_ADMIN,
    );
    const activity = await prisma.activity.create({
      data: {
        title: 'Legacy draft without initiator',
        activityTypeCode,
        organizationId,
        initiatorMemberId: null,
        startAt: new Date('2099-10-01T01:00:00.000Z'),
        endAt: new Date('2099-10-01T05:00:00.000Z'),
        location: '深圳',
        statusCode: 'draft',
      },
      select: { id: true },
    });

    const response = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${activity.id}`)
      .set('Authorization', superAdmin.auth)
      .send({ organizationId: targetOrganizationId });

    expectBizError(response, BizCode.ACTIVITY_NOT_FOUND);
    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activity.id },
        select: { organizationId: true, initiatorMemberId: true },
      }),
    ).resolves.toEqual({ organizationId, initiatorMemberId: null });
  });

  it('transfers the draft only after return and keeps the former application private', async () => {
    const owner = await createMember('sender', 'level-4', true);
    const next = await createMember('receiver', 'level-4');
    const other = await createMember('other', 'level-4', true, Role.SUPER_ADMIN);
    const base = '/api/app/v1/my/managed-activities';
    const created = await request(httpServer(app))
      .post(base)
      .set('Authorization', owner.auth)
      .send(createPayload('Transferred draft'))
      .expect(201);
    const activityId = created.body.data.activity.id as string;
    const path = base + '/' + activityId;
    const transfer = (auth: string) =>
      request(httpServer(app))
        .post(path + '/transfer-initiator')
        .set('Authorization', auth)
        .send({ newInitiatorMemberId: next.memberId, reason: '移交未发布草稿' });
    const read = (auth: string) => request(httpServer(app)).get(path).set('Authorization', auth);
    await selectNotRequired(activityId);
    await addLiveSession(owner, activityId);
    await request(httpServer(app))
      .post(path + '/direct-publish')
      .set('Authorization', owner.auth)
      .expect(200);
    const review = await prisma.activityPublishReview.findFirstOrThrow({
      where: { activityId, status: 'pending' },
    });
    expectBizError(await transfer(owner.auth), BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    const reviewNote = '仅原申请人可见';
    await request(httpServer(app))
      .post('/api/admin/v1/activity-publish-reviews/' + review.id + '/return')
      .set('Authorization', reviewerAuth)
      .send({ reviewNote, operationKey: `managed-transfer-return-${sequence}` })
      .expect(200);
    expect((await read(owner.auth).expect(200)).body.data.publishReview).toMatchObject({
      latestRequestId: review.id,
      status: 'returned',
      reviewNote,
    });
    expectBizError(await transfer(other.auth), BizCode.ACTIVITY_NOT_FOUND);
    await transfer(owner.auth).expect(200);
    const persisted = () =>
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          title: true,
          updatedAt: true,
          workflowRevision: true,
          initiatorMemberId: true,
          statusCode: true,
        },
      });
    const before = await persisted();
    expect(before).toMatchObject({
      initiatorMemberId: next.memberId,
      statusCode: 'draft',
      title: 'Transferred draft',
    });
    const edit = await request(httpServer(app))
      .patch(path)
      .set('Authorization', owner.auth)
      .send({ title: '原发起人越权修改' });
    expectBizError(edit, BizCode.ACTIVITY_NOT_FOUND);
    expect(await persisted()).toEqual(before);
    expectBizError(await read(owner.auth), BizCode.ACTIVITY_NOT_FOUND);
    expect((await read(next.auth).expect(200)).body.data.publishReview).toMatchObject({
      latestRequestId: null,
      requestType: null,
      status: null,
      reviewNote: null,
    });
    expect(
      await prisma.activityPublishReview.findUniqueOrThrow({ where: { id: review.id } }),
    ).toMatchObject({ submittedByUserId: owner.userId, status: 'returned', reviewNote });
  });

  it('converts direct-publish compatibility calls into review, then projects owner after approval', async () => {
    const owner = await createMember('owner', 'level-4', true);
    const collaborator = await createMember('collaborator');
    const newOwner = await createMember('new-owner');
    const created = await request(httpServer(app))
      .post('/api/app/v1/my/managed-activities')
      .set('Authorization', owner.auth)
      .send(createPayload('Managed direct publish'));
    const activityId = created.body.data.activity.id as string;
    await selectNotRequired(activityId);
    await addLiveSession(owner, activityId);
    const compatibilitySubmission = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/direct-publish`)
      .set('Authorization', owner.auth);
    expect(compatibilitySubmission.status).toBe(200);
    expect(compatibilitySubmission.body.data.activity.statusCode).toBe('draft');
    const pendingReview = await prisma.activityPublishReview.findFirstOrThrow({
      where: { activityId, requestType: 'initial', status: 'pending' },
      select: { id: true, directPublish: true },
    });
    expect(pendingReview).toEqual({ id: expect.any(String), directPublish: false });
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${pendingReview.id}/approve`)
      .set('Authorization', reviewerAuth)
      .send({
        requiresInsuranceConfirmed: true,
        operationKey: `managed-compat-approve-${sequence}`,
      })
      .expect(200);
    const published = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', owner.auth)
      .expect(200);
    expect(published.body.data.activity.statusCode).toBe('published');
    expect(published.body.data.owner.id).toBe(owner.memberId);

    const added = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/collaborators`)
      .set('Authorization', owner.auth)
      .send({
        memberId: collaborator.memberId,
        canManageRegistrations: true,
        canManageAttendance: false,
        reason: '负责报名',
      });
    expect(added.status).toBe(201);
    const collaboratorList = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activityId}/responsibilities`)
      .set('Authorization', collaborator.auth);
    expect(collaboratorList.status).toBe(200);
    expect(collaboratorList.body.data.collaborators).toEqual([
      expect.objectContaining({ memberId: collaborator.memberId }),
    ]);

    const transferred = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/transfer-owner`)
      .set('Authorization', owner.auth)
      .send({
        newOwnerMemberId: newOwner.memberId,
        reason: '交接',
        retainPreviousOwnerAsCollaborator: true,
      });
    expect(transferred.status).toBe(200);
    expect(transferred.body.data.owner.memberId).toBe(newOwner.memberId);
    expect(transferred.body.data.initiator.id).toBe(owner.memberId);

    const formerOwnerWrite = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/collaborators`)
      .set('Authorization', owner.auth)
      .send({
        memberId: collaborator.memberId,
        canManageRegistrations: true,
        canManageAttendance: true,
        reason: '原负责人不能凭全局覆盖权限写 App 负责人接口',
      });
    expectBizError(formerOwnerWrite, BizCode.RBAC_FORBIDDEN);
  });

  it('submits a complete published change proposal and applies Activity plus positions on approval', async () => {
    const owner = await createMember('change-owner', 'level-5', true);
    const created = await request(httpServer(app))
      .post('/api/app/v1/my/managed-activities')
      .set('Authorization', owner.auth)
      .send(createPayload('Before change'));
    const activityId = created.body.data.activity.id as string;
    await selectNotRequired(activityId);
    const position = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/positions`)
      .set('Authorization', owner.auth)
      .send({ name: '原岗位', attendanceRoleCode, capacity: 5, sortOrder: 1 });
    const activityPositionId = position.body.data.activityPositionId as string;
    await publishThroughReview(owner, activityId);

    const directPatch = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', owner.auth)
      .send({ title: 'Must not apply directly' });
    expectBizError(directPatch, BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);
    const criticalPatch = await request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}`)
      .set('Authorization', owner.auth)
      .send({ capacity: 99 });
    expectBizError(criticalPatch, BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED);

    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/submit-change-review`)
      .set('Authorization', owner.auth)
      .send({
        activity: {
          title: 'After approved change',
          location: '广州',
          locationLongitude: 113.26,
          locationLatitude: 23.12,
          organizationId,
        },
        positions: [
          {
            activityPositionId,
            name: '原岗位升级',
            attendanceRoleCode,
            capacity: 8,
            sortOrder: 1,
          },
          {
            clientRef: 'new-position-1',
            name: '新增岗位',
            attendanceRoleCode,
            capacity: 4,
            sortOrder: 2,
          },
        ],
      });
    expect(submitted.status).toBe(200);
    expect(submitted.body.data.requestType).toBe('change');
    const reviewId = submitted.body.data.id as string;

    const approved = await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/approve`)
      .set('Authorization', reviewerAuth)
      .send({ requiresInsuranceConfirmed: true, reviewNote: '同意变更' });
    expect(approved.status).toBe(200);
    expect(approved.body.data.status).toBe('approved');
    const stored = await prisma.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: {
        title: true,
        location: true,
        organizationId: true,
        workflowRevision: true,
        activityPositions: {
          where: { deletedAt: null },
          orderBy: { sortOrder: 'asc' },
          select: { name: true, capacity: true },
        },
      },
    });
    expect(stored).toEqual({
      title: 'After approved change',
      location: '广州',
      organizationId,
      workflowRevision: 2,
      activityPositions: [
        { name: '原岗位升级', capacity: 8 },
        { name: '新增岗位', capacity: 4 },
      ],
    });
  });

  it.each([
    ['missing activity', {}],
    ['non-object activity', { activity: 'x' }],
  ])('smoke-500: rejects change review with %s', async (_description, body) => {
    const owner = await createMember('change-validation', 'level-5', true);
    const response = await request(httpServer(app))
      .post('/api/app/v1/my/managed-activities/c000000000000000000000000/submit-change-review')
      .set('Authorization', owner.auth)
      .send(body);
    expectBizError(response, BizCode.BAD_REQUEST, { strictMessage: false });
  });

  it('smoke-500: preserves activity not found for a valid change review body', async () => {
    const owner = await createMember('change-not-found', 'level-5', true);
    const response = await request(httpServer(app))
      .post('/api/app/v1/my/managed-activities/c000000000000000000000000/submit-change-review')
      .set('Authorization', owner.auth)
      .send({ activity: {} });
    expectBizError(response, BizCode.ACTIVITY_NOT_FOUND);
  });

  it('smoke-500: reports unavailable correction job authority without a trusted binding', async () => {
    const reviewer = await createMember('correction-job-reviewer');
    const permission = await prisma.permission.upsert({
      where: { code: 'activity.settlement-final-review.record' },
      update: {},
      create: {
        code: 'activity.settlement-final-review.record',
        module: 'activity',
        action: 'record',
        resourceType: 'settlement-final-review',
      },
    });
    const role = await prisma.rbacRole.create({
      data: { code: 'smoke-correction-final-reviewer', displayName: 'Smoke correction reviewer' },
    });
    await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: reviewer.userId,
        roleId: role.id,
        scopeType: BindingScopeType.GLOBAL,
      },
    });
    const response = await request(httpServer(app))
      .get(
        '/api/app/v1/my/managed-activities/c000000000000000000000000/time-corrections/c000000000000000000000001/commit-jobs/c000000000000000000000002',
      )
      .set('Authorization', reviewer.auth);
    expectBizError(response, BizCode.SERVICE_UNAVAILABLE);
  });

  it('rejects a published change proposal that changes organizationId', async () => {
    const owner = await createMember('change-org-rejected', 'level-5', true);
    const activityId = await createManagedDraft(owner, 'Published organization change');
    await publishThroughReview(owner, activityId);

    const beforeReviewCount = await prisma.activityPublishReview.count({
      where: { activityId, status: 'pending' },
    });
    const submitted = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activityId}/submit-change-review`)
      .set('Authorization', owner.auth)
      .send({
        activity: {
          title: 'Must remain in original organization',
          organizationId: targetOrganizationId,
        },
      });

    expectBizError(submitted, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    await expect(
      prisma.activityPublishReview.count({ where: { activityId, status: 'pending' } }),
    ).resolves.toBe(beforeReviewCount);
    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { organizationId: true, workflowRevision: true, title: true },
      }),
    ).resolves.toEqual({
      organizationId,
      workflowRevision: 1,
      title: 'Published organization change',
    });
  });

  // ===== AC-009 的两格补写(2026-08)=======================================
  //
  // 合同原句(业务方案 AC-009,逐字):
  //   「已发布活动的场次、岗位、名额、表单、资格、可见性、签到或计分规则直接写接口
  //     必须拒绝或进入变更提案。」
  //
  // 八格里 场次 / 岗位 / 名额 / 表单 / 资格 五格已各有 published 直写被拒的真用例;
  // **可见性**与**签到规则**这两格此前从来没有任何用例把它们发出去过 ——
  // 代码上它们本就在 `PUBLISHED_ACTIVITY_DISPLAY_FIELD_SET`(= description /
  // registrationNotes 两个字段)之外、会被拒,但"会拒"与"证明它拒了"是两件事:
  // 谁把 `visibilityCode` 加进那个白名单,今天全仓一条用例都不会红。
  //
  // ⚠️ 第八格「计分规则」**不在**本用例内:全仓没有按活动写计分规则的接口
  //    (贡献规则按 activityType × role × version 全局查),「无接口算不算满足合同」
  //    须维护者裁定 —— 故 AC-009 在验收登记表里仍是 todo,本用例只把两格从"未证"变成"已证"。
  //
  // 判据形状(正向 + 反向 + 边界,缺一不可):
  //   · 反向 —— 三个字段**各自单独**发出去(不与别的字段同包),
  //     否则上层边界(比如 title 也被拒)会遮蔽掉被测的这一维;
  //   · 正向 —— 白名单内的 description 单独发 ⇒ 200,证明不是"这个端点对已发布活动一律拒";
  //   · 边界 —— 白名单字段 + 一个被测字段混发 ⇒ 仍然拒(白名单是 `every`,不是"沾边就放行");
  //   · 每次被拒之后回读库行,证明是**拒绝**而不是"报了错但已经改了"。
  it('AC-009 已发布活动直写可见性 / 签到规则必须拒绝(两格补写,库行零变化)', async () => {
    const owner = await createMember('published-visibility-checkin', 'level-5', true);
    const activityId = await createManagedDraft(owner, 'Published visibility and check-in rules');
    await publishThroughReview(owner, activityId);

    const patch = (body: Record<string, unknown>) =>
      request(httpServer(app))
        .patch(`/api/app/v1/my/managed-activities/${activityId}`)
        .set('Authorization', owner.auth)
        .send(body);

    // 基线 = App 管理草稿创建路径的兜底值(`app-managed-activities.service.ts` create:
    // `visibilityCode ?? 'internal'` / `defaultLocationRequired ?? false`;签到半径无兜底 ⇒ NULL)。
    // ⚠️ 下面每一次直写发的值都**必须与基线不同**,否则"库行零变化"会因为"本来就相等"而恒真。
    const baseline = {
      visibilityCode: 'internal',
      defaultCheckInRadiusMeters: null,
      defaultLocationRequired: false,
      workflowRevision: 1,
    };
    const readRules = async () =>
      await prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          visibilityCode: true,
          defaultCheckInRadiusMeters: true,
          defaultLocationRequired: true,
          workflowRevision: true,
        },
      });
    // 前提:先把基线钉死 —— 下面每一条"库行零变化"才有判别力。
    await expect(readRules()).resolves.toEqual(baseline);

    // —— 反向 ①:可见性单独直写。
    expectBizError(
      await patch({ visibilityCode: 'invitation' }),
      BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    );
    await expect(readRules()).resolves.toEqual(baseline);

    // —— 反向 ②③:签到规则两列各自单独直写。
    expectBizError(
      await patch({ defaultLocationRequired: true }),
      BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    );
    await expect(readRules()).resolves.toEqual(baseline);
    expectBizError(
      await patch({ defaultCheckInRadiusMeters: 300 }),
      BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    );
    await expect(readRules()).resolves.toEqual(baseline);

    // —— 边界:白名单字段与被测字段混发 ⇒ 仍然整包拒,展示字段也不许顺带落地。
    expectBizError(
      await patch({ description: '展示说明混一个可见性', visibilityCode: 'invitation' }),
      BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    );
    await expect(readRules()).resolves.toEqual(baseline);
    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { description: true },
      }),
    ).resolves.toEqual({ description: null });

    // —— 正向对照:白名单字段单独发 ⇒ 200(证明上面四条不是"已发布就一律拒")。
    const display = await patch({ description: '已发布活动的展示说明' });
    expect(display.status).toBe(200);
    await expect(readRules()).resolves.toEqual(baseline);
  });

  it('rejects non-formal members before exposing initiation options', async () => {
    const nonFormal = await createMember('non-formal', 'observer');
    const response = await request(httpServer(app))
      .get('/api/app/v1/my/managed-activities/organization-options')
      .set('Authorization', nonFormal.auth);
    expectBizError(response, BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
  });

  it('keeps cancelled managed activity list and detail terminal without database writes', async () => {
    const owner = await createMember('cancelled-closure-owner');
    const declaredAt = new Date('2020-07-23T06:00:00.000Z');
    const activity = await prisma.activity.create({
      data: {
        title: 'Managed cancelled closure activity',
        activityTypeCode,
        organizationId,
        startAt: new Date('2020-07-23T01:00:00.000Z'),
        endAt: new Date('2020-07-23T05:00:00.000Z'),
        location: '深圳',
        statusCode: 'cancelled',
        initiatorMemberId: owner.memberId,
        attendanceDeclaredCompleteAt: declaredAt,
        attendanceDeclaredCompleteByUserId: owner.userId,
      },
      select: { id: true },
    });
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId: activity.id,
        memberId: owner.memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        assignedByUserId: owner.userId,
        source: 'publish',
      },
    });

    const before = {
      activity: await prisma.activity.findUniqueOrThrow({
        where: { id: activity.id },
        select: {
          statusCode: true,
          attendanceDeclaredCompleteAt: true,
          updatedAt: true,
        },
      }),
      segments: await prisma.participantServiceSegmentRevision.findMany({
        where: { identity: { activityId: activity.id } },
        select: { id: true, statusCode: true, updatedAt: true },
        orderBy: { id: 'asc' },
      }),
      auditCount: await prisma.auditLog.count({ where: { resourceId: activity.id } }),
    };

    const detail = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activity.id}`)
      .set('Authorization', owner.auth)
      .expect(200);
    expect(detail.body.data.activity.statusCode).toBe('cancelled');
    expect(detail.body.data.closure).not.toHaveProperty('attendanceDeclaredCompleteAt');
    expect(detail.body.data.closure).toEqual({
      status: 'cancelled',
      nextAction: null,
    });

    const list = await request(httpServer(app))
      .get('/api/app/v1/my/managed-activities')
      .set('Authorization', owner.auth)
      .expect(200);
    const item = list.body.data.items.find(
      (candidate: { activityId: string }) => candidate.activityId === activity.id,
    );
    expect(item).toEqual(
      expect.objectContaining({
        statusCode: 'cancelled',
        nextAction: null,
      }),
    );
    expect(item).not.toHaveProperty('closure');

    await expect(
      prisma.activity.findUniqueOrThrow({
        where: { id: activity.id },
        select: {
          statusCode: true,
          attendanceDeclaredCompleteAt: true,
          updatedAt: true,
        },
      }),
    ).resolves.toEqual(before.activity);
    await expect(
      prisma.participantServiceSegmentRevision.findMany({
        where: { identity: { activityId: activity.id } },
        select: { id: true, statusCode: true, updatedAt: true },
        orderBy: { id: 'asc' },
      }),
    ).resolves.toEqual(before.segments);
    await expect(prisma.auditLog.count({ where: { resourceId: activity.id } })).resolves.toBe(
      before.auditCount,
    );
  });
});
