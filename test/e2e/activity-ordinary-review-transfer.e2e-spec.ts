import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import request, { type Response } from 'supertest';

import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import type { AttendanceConfig } from '../../src/config/app.config';
import { PrismaService } from '../../src/database/prisma.service';
import type { AdminSettlementReviewDetailDto } from '../../src/modules/activities/dto/admin/admin-settlement-read.dto';
import type { AdminSettlementReviewResponseDto } from '../../src/modules/activities/dto/admin/admin-settlement-review.dto';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

type Stage = 'first' | 'final';
type Decision = 'approve' | 'return';
const sources = ['USER', 'MEMBER', 'POSITION_ASSIGNMENT'] as const;
type Source = (typeof sources)[number];

const routes: { stage: Stage; decision: Decision }[] = [
  { stage: 'first', decision: 'approve' },
  { stage: 'first', decision: 'return' },
  { stage: 'final', decision: 'approve' },
  { stage: 'final', decision: 'return' },
];
const admin = '/api/admin/v1/attendance-settlements/';
const note = '请负责人核对本次跨夜签到记录';
const permission = (stage: Stage) => `activity.settlement-${stage}-review.record`;

describe('普通考勤旧单：行政外联部调离、原页拒办和同单替岗', () => {
  let app: INestApplication;
  let db: PrismaService;
  let attendance: AttendanceConfig;
  let apd: string;
  let other: string;
  let owner: Person;
  let operator: Person;
  let first: Person;
  let final: Person;
  let reviewerRoles: Record<Stage, string>;
  type Person = Awaited<ReturnType<typeof person>>;
  type Page = Awaited<ReturnType<typeof openPage>>;

  // 调离前保存原页请求，沿用同一登录会话。两组直接绑定全程保留。
  describe.each(sources)('%s', (source) => {
    it.each(routes)('$stage-$decision 调离拒办后替岗', async ({ stage, decision }) => {
      const label = source === 'POSITION_ASSIGNMENT' ? 'post' : source.toLowerCase();
      const actor = await person(`${label}-${stage}-${decision}`);
      const binding = await bind(actor, reviewerRoles[stage], source);
      const order = await pendingOrder(stage);
      const page = await openPage(order.id, actor, stage);
      const body = command(page, stage, decision, 'old');
      const before = await pendingState(order.activityId, page, stage);
      const authz = app.get(AuthzService);
      const access = await authz.explain(actor, permission(stage), {
        type: 'attendance_settlement_version',
        id: page.id,
      });
      expect(access).toMatchObject({
        allow: true,
        matchedGrant: { source: 'role_binding', bindingId: binding.id, scopeType: 'GLOBAL' },
      });

      await transfer(actor);
      // 任职绑定对照：独立办理撤职，不能假定转部门顺带撤职。
      if (source === 'POSITION_ASSIGNMENT') {
        const revoked = await request(httpServer(app))
          .post(`/api/admin/v1/position-assignments/${binding.principalId}/revoke`)
          .set('Authorization', operator.auth)
          .expect(200);
        expect(revoked.body.data).toMatchObject({
          id: binding.principalId,
          status: 'REVOKED',
          revokedByUserId: operator.id,
        });
      }
      const retained = await db.roleBinding.findUniqueOrThrow({ where: { id: binding.id } });
      expect(retained).toEqual(binding);
      // 单独核授权来源。USER / MEMBER 仍持码，随任职的授权应已失效。
      const scope = await authz.getVisibleOrganizationScope(actor, permission(stage));
      expect(scope.hasPermission).toBe(source !== 'POSITION_ASSIGNMENT');
      const moved = await state(order.activityId);
      expect(moved).toEqual(before);
      const denied = await post(page, actor, stage, decision, body);
      await expectRefusal(denied, moved);
      await takeOver(order.activityId, page, stage, decision);
    });
  });

  it.each(routes)('$stage-$decision 在岗但无审核角色', async ({ stage, decision }) => {
    const order = await pendingOrder(stage);
    const page = await openPage(order.id, operator, stage);
    const before = await pendingState(order.activityId, page, stage);
    const body = command(page, stage, decision, 'read');
    const denied = await post(page, operator, stage, decision, body);
    await expectRefusal(denied, before);
    await takeOver(order.activityId, page, stage, decision);
  });

  it.each(routes)(
    '$stage-$decision 调离后仍有有效任职绑定也须拒办',
    async ({ stage, decision }) => {
      const actor = await person(`live-post-${stage}-${decision}`);
      const binding = await bind(actor, reviewerRoles[stage], 'POSITION_ASSIGNMENT');
      const order = await pendingOrder(stage);
      const page = await openPage(order.id, actor, stage);
      const body = command(page, stage, decision, 'old');
      const before = await pendingState(order.activityId, page, stage);
      await transfer(actor);
      const access = await app.get(AuthzService).explain(actor, permission(stage), {
        type: 'attendance_settlement_version',
        id: page.id,
      });
      expect(access).toMatchObject({
        allow: true,
        matchedGrant: { source: 'role_binding', bindingId: binding.id },
      });
      expect(await state(order.activityId)).toEqual(before);
      await expectRefusal(await post(page, actor, stage, decision, body), before);
      await takeOver(order.activityId, page, stage, decision);
    },
  );

  it.each(routes)('$stage-$decision 在岗任职授权可办', async ({ stage, decision }) => {
    const actor = await person(`active-post-${stage}-${decision}`);
    await bind(actor, reviewerRoles[stage], 'POSITION_ASSIGNMENT');
    const order = await pendingOrder(stage);
    const page = await openPage(order.id, actor, stage);
    await decide(order.activityId, page, stage, decision, actor);
  });

  it.each(['SECONDARY', 'TEMPORARY', 'SUPPORT', 'SUSPENDED', 'future'] as const)(
    '保留队员直授，指定部门没有当前有效主归属时拒办 %s',
    async (kind) => {
      const actor = await person('term-' + kind.toLowerCase());
      await bind(actor, reviewerRoles.first, 'MEMBER');
      const order = await pendingOrder('first');
      const page = await openPage(order.id, actor, 'first');
      const before = await pendingState(order.activityId, page, 'first');
      const body = command(page, 'first', 'approve', 'old');
      await db.memberOrganizationMembership.update({
        where: { id: actor.membershipId },
        data:
          kind === 'future'
            ? { startedAt: new Date(Date.now() + 86_400_000) }
            : kind === 'SUSPENDED'
              ? { status: 'SUSPENDED' }
              : { membershipType: kind },
      });
      await expectRefusal(await post(page, actor, 'first', 'approve', body), before);
      await takeOver(order.activityId, page, 'first', 'approve');
    },
  );

  it('原号回放也核当前主归属，调离后一审不得回读成功回执', async () => {
    const actor = await person('replay');
    await bind(actor, reviewerRoles.first, 'USER');
    const order = await pendingOrder('first');
    const page = await openPage(order.id, actor, 'first');
    const body = command(page, 'first', 'approve', 'take');
    const id = await decide(order.activityId, page, 'first', 'approve', actor);
    const replay = () => post(page, actor, 'first', 'approve', body);
    expect((await replay().expect(200)).body.data).toMatchObject({
      settlementVersionId: id,
      replayed: true,
    });
    const before = await state(order.activityId);
    await transfer(actor);
    await expectRefusal(await replay(), before);
  });

  it.each(['missing', 'unknown', 'other', 'inactive', 'deleted'])(
    '审核部门不可用时保留独立读权限，拒办不动原单，恢复后同版可办 %s',
    async (state) => {
      const saved = attendance.reviewOrganizationId;
      const order = await pendingOrder('first');
      const page = await openPage(order.id, first, 'first');
      const before = await pendingState(order.activityId, page, 'first');
      const body = command(page, 'first', 'approve', 'old');
      try {
        if (state === 'missing') attendance.reviewOrganizationId = null;
        if (state === 'unknown') attendance.reviewOrganizationId = 'missing-organization';
        if (state === 'other') attendance.reviewOrganizationId = other;
        if (state === 'inactive' || state === 'deleted') {
          await db.organization.update({
            where: { id: apd },
            data: state === 'inactive' ? { status: 'INACTIVE' } : { deletedAt: new Date() },
          });
        }
        expect(await openPage(order.id, first, 'first')).toEqual(page);
        await expectRefusal(await post(page, first, 'first', 'approve', body), before);
      } finally {
        attendance.reviewOrganizationId = saved;
        if (state === 'inactive' || state === 'deleted') {
          await db.organization.update({
            where: { id: apd },
            data: { status: 'ACTIVE', deletedAt: null },
          });
        }
      }
      await takeOver(order.activityId, page, 'first', 'approve');
    },
  );

  it('在岗超管没有对应审核授权也不能办理', async () => {
    const admin = await person('super-read', apd, Role.SUPER_ADMIN);
    const order = await pendingOrder('first');
    const page = await openPage(order.id, admin, 'first');
    const before = await pendingState(order.activityId, page, 'first');
    const body = command(page, 'first', 'approve', 'old');
    await expectRefusal(await post(page, admin, 'first', 'approve', body), before);
    await takeOver(order.activityId, page, 'first', 'approve');
  });

  beforeAll(async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      ACTIVITY_V11_WORKFLOW_ENABLED: 'true',
    });
    app = await createTestApp();
    await resetDb(app);
    db = app.get(PrismaService);
    apd = (
      await db.organization.create({
        data: { code: 'APD', name: '行政外联部', nodeTypeCode: 'functional-dept' },
      })
    ).id;
    other = (
      await db.organization.create({
        data: { code: 'OTHER', name: '合成承办部', nodeTypeCode: 'functional-dept' },
      })
    ).id;
    // 新增的独立合成前置只指定本套的真实组织主键，不从名称或缩写推断资格。
    attendance = app.get(ConfigService).getOrThrow<AttendanceConfig>('app.attendance');
    attendance.reviewOrganizationId = apd;
    owner = await person('owner', other);
    operator = await person('operator');
    first = await person('first');
    final = await person('final');
    expect(new Set([owner.id, first.id, final.id]).size).toBe(3);
    expect(new Set([owner.memberId, first.memberId, final.memberId]).size).toBe(3);

    await bind(
      owner,
      await role('test-transfer-owner', [
        'activity.settlement-generate.record',
        'activity.settlement-submit.record',
      ]),
      'USER',
    );
    await bind(
      operator,
      await role('test-transfer-operator', [
        'attendance.read.sheet',
        'membership.transfer.record',
        'position-assignment.revoke.record',
      ]),
      'USER',
    );
    const reviewRole = (stage: Stage) =>
      role(`attendance-${stage}-reviewer`, ['attendance.read.sheet', permission(stage)]);
    reviewerRoles = { first: await reviewRole('first'), final: await reviewRole('final') };
    await bind(first, reviewerRoles.first, 'USER');
    await bind(final, reviewerRoles.final, 'MEMBER');
    await db.contributionRule.create({
      data: { activityTypeCode: 'review-transfer', attendanceRoleCode: 'member', pointsBelow: 2 },
    });
  });

  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  // 超管仅作无授权拒办对照。所有关系仅存在于专测库。
  async function person(label: string, organizationId = apd, role: Role = Role.USER) {
    const username = 'review-' + label;
    const user = await createTestUser(app, { username, role });
    const member = await db.member.create({
      data: {
        ...memberIdentityData(label),
        memberNo: username,
        gradeCode: 'level-2',
        status: 'ACTIVE',
      },
    });
    await db.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    const membership = await db.memberOrganizationMembership.create({
      data: { memberId: member.id, organizationId, membershipType: 'PRIMARY' },
    });
    return {
      id: user.id,
      username,
      role: user.role,
      status: user.status,
      memberId: member.id,
      membershipId: membership.id,
      auth: (await loginAs(app, username)).authHeader,
    };
  }

  async function role(code: string, codes: string[]) {
    const row = await db.rbacRole.create({ data: { code, displayName: code } });
    for (const item of codes) {
      const [module, action, resourceType] = item.split('.');
      const perm = await db.permission.upsert({
        where: { code: item },
        create: { code: item, module, action, resourceType },
        update: {},
      });
      await db.rolePermission.create({ data: { roleId: row.id, permissionId: perm.id } });
    }
    return row.id;
  }

  async function bind(actor: Person, roleId: string, principalType: Source) {
    let principalId = principalType === 'USER' ? actor.id : actor.memberId;
    if (principalType === 'POSITION_ASSIGNMENT') {
      const position = await db.organizationPosition.create({
        data: { code: 'review-' + actor.id, name: '审核干事', categoryCode: 'STAFF' },
      });
      const assignment = await db.organizationPositionAssignment.create({
        data: {
          organizationId: apd,
          positionId: position.id,
          memberId: actor.memberId,
          startedAt: new Date('2020-01-01T00:00:00Z'),
        },
      });
      principalId = assignment.id;
    }
    return db.roleBinding.create({
      data: { principalType, principalId, roleId, scopeType: 'GLOBAL' },
    });
  }

  async function transfer(actor: Person) {
    const memberId = actor.memberId;
    const res = await request(httpServer(app))
      .post('/api/admin/v1/memberships/transfer')
      .set('Authorization', operator.auth)
      .send({
        memberId,
        fromOrganizationId: apd,
        toOrganizationId: other,
        membershipType: 'PRIMARY',
        reason: '审核员调离行政外联部',
      })
      .expect(200);
    expect(res.body.data).toMatchObject({ memberId, organizationId: other, status: 'ACTIVE' });
    const memberships = await db.memberOrganizationMembership.findMany({
      where: { memberId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    expect(memberships).toMatchObject([
      { id: actor.membershipId, organizationId: apd, status: 'ENDED', endedAt: expect.any(Date) },
      { id: res.body.data.id, organizationId: other, status: 'ACTIVE', endedAt: null },
    ]);
    const member = await db.member.findUniqueOrThrow({
      where: { id: memberId },
      select: { status: true, deletedAt: true },
    });
    expect(member).toEqual({ status: 'ACTIVE', deletedAt: null });
    const audit = await db.auditLog.findFirstOrThrow({
      where: {
        actorUserId: operator.id,
        resourceId: res.body.data.id,
        event: 'membership.transfer',
      },
      select: { context: true },
    });
    expect(audit.context).toMatchObject({ extra: { endedMembershipId: actor.membershipId } });
  }

  // 北京时间 21:00 到次日 02:00。仅给打卡事实，时长由原生成流程计算。
  async function pendingOrder(stage: Stage) {
    const startAt = new Date('2020-03-01T13:00:00Z');
    const endAt = new Date('2020-03-01T18:00:00Z');
    const deadline = new Date('2020-03-01T22:00:00Z');
    const { id: activityId } = await db.activity.create({
      data: {
        title: '合成跨夜勤务',
        activityTypeCode: 'review-transfer',
        organizationId: other,
        startAt,
        endAt,
        location: '深圳',
        statusCode: 'published',
      },
    });
    const { id: sessionId } = await db.activitySession.create({
      data: {
        activityId,
        code: 'night',
        name: '跨夜场',
        startAt,
        endAt,
        locationText: '深圳',
        checkInOpenAt: new Date('2020-03-01T12:00:00Z'),
        checkInCloseAt: new Date('2020-03-01T14:00:00Z'),
        checkOutOpenAt: new Date('2020-03-01T17:00:00Z'),
        checkOutCloseAt: deadline,
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
        sortOrder: 0,
      },
    });
    const { id: memberId } = await db.member.create({
      data: {
        ...memberIdentityData('跨夜队员'),
        memberNo: activityId,
        gradeCode: 'level-2',
        status: 'ACTIVE',
      },
    });
    const { id: registrationId } = await db.activityRegistration.create({
      data: { activityId, memberId, statusCode: 'approved' },
    });
    const { id: participationIdentityId } = await db.activityParticipationIdentity.create({
      data: {
        activityId,
        sessionId,
        registrationId,
        memberId,
        currentStatusCode: 'pass',
        populationIncluded: true,
      },
    });
    await db.activityResponsibilityAssignment.create({
      data: {
        activityId,
        memberId: owner.memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: owner.id,
        source: 'publish',
      },
    });
    await db.attendancePunchEvent.createMany({
      data: [
        { eventTypeCode: 'check_in', occurredAt: startAt },
        { eventTypeCode: 'check_out', occurredAt: endAt },
      ].map(({ eventTypeCode, occurredAt }) => ({
        activityId,
        sessionId,
        participationIdentityId,
        memberId,
        eventTypeCode,
        occurredAt,
        receivedAt: occurredAt,
        operatorUserId: owner.id,
        sourceCode: 'staff_scan',
        eventKey: activityId + eventTypeCode,
        requestHash: activityId + eventTypeCode,
        evidenceRevision: 0,
      })),
    });
    const { id: evidenceSealId } = await db.evidenceSeal.create({
      data: {
        activityId,
        sealRevision: 1,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        allWindowsClosedAt: deadline,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
        populationCountDistinct: 1,
        populationCountBySession: { [sessionId]: 1 },
        contentHash: activityId + '-seal',
        statusCode: 'active',
        sealedByUserId: owner.id,
        sealedAt: new Date('2020-03-01T23:00:00Z'),
      },
    });

    const url = '/api/app/v1/my/managed-activities/' + activityId + '/settlement/';
    const draft = await request(httpServer(app))
      .post(url + 'generate')
      .set('Authorization', owner.auth)
      .send({ operationKey: 'generate-' + activityId })
      .expect(200);
    const submitted = await request(httpServer(app))
      .post(url + 'submit')
      .set('Authorization', owner.auth)
      .send({
        expectedDraftVersion: draft.body.data.settlementVersion as number,
        evidenceSealId,
        operationKey: 'submit-' + activityId,
        confirmation: true,
      })
      .expect(200);
    const id = submitted.body.data.settlementVersionId as string;
    if (stage === 'first') return { activityId, id };
    const page = await openPage(id, first, 'first');
    return { activityId, id: await decide(activityId, page, 'first', 'approve') };
  }

  async function openPage(id: string, actor: Person, stage: Stage) {
    const membership = await db.memberOrganizationMembership.findUniqueOrThrow({
      where: { id: actor.membershipId },
    });
    expect(membership).toMatchObject({
      memberId: actor.memberId,
      organizationId: apd,
      status: 'ACTIVE',
      endedAt: null,
      deletedAt: null,
    });
    const res = await request(httpServer(app))
      .get(admin + id + '/review-detail')
      .set('Authorization', actor.auth)
      .expect(200);
    const { version, results } = res.body.data as AdminSettlementReviewDetailDto;
    expect(version).toMatchObject({ id, statusCode: 'submitted' });
    expect(results?.items).toMatchObject([
      {
        calculatedServiceHours: '5.00',
        recognizedServiceHours: '5.00',
        calculatedContributionPoints: '2.00',
        submittedContributionPoints: '2.00',
        recognizedContributionPoints: stage === 'first' ? '2.00' : '3.00',
        firstReviewContributionPoints: stage === 'first' ? null : '3.00',
        firstReviewAdjustmentReason: stage === 'first' ? null : '一审核三',
      },
    ]);
    return {
      id,
      version: version.version,
      participationIdentityId: results!.items[0].participationIdentityId,
      expectation: {
        contentHash: version.contentHash,
        evidenceSealId: version.evidenceSealId,
        evidenceRevision: version.evidenceRevision,
        populationRevision: version.populationRevision,
        workflowRevision: version.workflowRevision,
      },
    };
  }

  function command(page: Page, stage: Stage, decision: Decision, key: string) {
    const base = { ...page.expectation, operationKey: [page.id, stage, decision, key].join('-') };
    if (decision === 'return') return { ...base, note };
    return {
      ...base,
      contributionChanges: [
        {
          participationIdentityId: page.participationIdentityId,
          recognizedContributionPoints: stage === 'first' ? 3 : 0,
          reason: stage === 'first' ? '一审核三' : '终审核零',
        },
      ],
    };
  }

  function post(page: Page, actor: Person, stage: Stage, decision: Decision, body: object) {
    return request(httpServer(app))
      .post(admin + page.id + '/' + stage + '-' + decision)
      .set('Authorization', actor.auth)
      .send(body);
  }

  // 整单排序后逐行比较，保留旧版本和已有的一审决定，不能只看条数或当前指针。
  async function state(activityId: string) {
    const run = await db.attendanceSettlementRun.findUniqueOrThrow({
      where: { activityId },
      include: {
        versions: {
          orderBy: { version: 'asc' },
          include: {
            reviewActions: { orderBy: { id: 'asc' } },
            resultRevisions: { orderBy: { id: 'asc' } },
          },
        },
        postingBatches: { orderBy: { id: 'asc' } },
        settlementTimeRevisions: { orderBy: { id: 'asc' } },
        settlementContributionRevisions: { orderBy: { id: 'asc' } },
      },
    });
    const entries = await db.participationLedgerEntry.findMany({
      where: { activityId },
      orderBy: { id: 'asc' },
    });
    const eventKeys = run.versions.flatMap(({ id }) => [
      `settlement-submit:${id}`,
      `settlement-review:${id}:first`,
      `settlement-review:${id}:final`,
    ]);
    const notices = await db.notificationOutboxIntent.findMany({
      where: { OR: [{ aggregateId: activityId }, { eventKey: { in: eventKeys } }] },
      orderBy: { id: 'asc' },
    });
    const approvals = await db.auditLog.findMany({
      where: {
        resourceId: activityId,
        event: 'activity.publish',
        success: true,
        OR: [
          { context: { path: ['extra', 'operation'], equals: 'settlement-first-review' } },
          { context: { path: ['extra', 'operation'], equals: 'settlement-final-review' } },
        ],
      },
      orderBy: { id: 'asc' },
      select: { id: true, actorUserId: true, actorRoleSnap: true, context: true },
    });
    return { run, entries, notices, approvals };
  }

  async function pendingState(activityId: string, page: Page, stage: Stage) {
    const before = await state(activityId);
    const { run, entries, notices } = before;
    expect(run.statusCode).toBe(`pending_${stage}_review`);
    expect(run.currentSubmittedVersion).toBe(page.version);
    expect(run.versions.find((v) => v.id === page.id)).toMatchObject({
      ...page.expectation,
      version: page.version,
      createdByUserId: owner.id,
      statusCode: 'submitted',
    });
    expect(run.postingBatches).toEqual([]);
    expect(entries).toEqual([]);
    expect(notices).toHaveLength(stage === 'first' ? 1 : 2);
    const original = run.versions.find((v) => v.operationKey === 'submit-' + activityId);
    expect(notices.find((n) => n.eventKey === 'settlement-submit:' + original?.id)).toMatchObject({
      aggregateId: activityId,
      destinationRef: owner.memberId,
    });
    return before;
  }

  async function expectRefusal(res: Response, before: Awaited<ReturnType<typeof state>>) {
    const after = await state(before.run.activityId);
    expect({ status: res.status, code: res.body.code, after }).toEqual({
      status: 403,
      code: BizCode.RBAC_FORBIDDEN.code,
      after: before,
    });
    expectBizError(res, BizCode.RBAC_FORBIDDEN);
  }

  async function takeOver(activityId: string, page: Page, stage: Stage, decision: Decision) {
    const fresh = await openPage(page.id, stage === 'first' ? first : final, stage);
    expect(fresh).toEqual(page);
    const id = await decide(activityId, fresh, stage, decision);
    if (stage === 'first' && decision === 'approve') {
      const next = await openPage(id, final, 'final');
      await decide(activityId, next, 'final', 'approve');
    }
  }

  async function decide(
    activityId: string,
    page: Page,
    stage: Stage,
    decision: Decision,
    actor: Person = stage === 'first' ? first : final,
  ) {
    const body = command(page, stage, decision, 'take');
    const res = await post(page, actor, stage, decision, body).expect(200);
    const data = res.body.data as AdminSettlementReviewResponseDto;
    const id = data.settlementVersionId;
    const returned = decision === 'return';
    const posting = stage === 'final' && !returned;
    const runStatus = returned ? 'drafting' : posting ? 'posting' : 'pending_final_review';
    const versionStatus = returned ? 'returned' : posting ? 'approved' : 'submitted';
    expect(data).toMatchObject({
      activityId,
      stageCode: stage,
      actionCode: decision,
      replayed: false,
      runStatusBefore: `pending_${stage}_review`,
      runStatusAfter: runStatus,
      versionStatusAfter: versionStatus,
    });

    const { run, entries, notices, approvals } = await state(activityId);
    expect(approvals).toContainEqual(
      expect.objectContaining({
        actorUserId: actor.id,
        actorRoleSnap: actor.role,
        context: expect.objectContaining({
          extra: expect.objectContaining({
            operation: `settlement-${stage}-review`,
            actionCode: decision,
            reviewActionId: data.reviewActionId,
            settlementVersionId: id,
            replayed: false,
          }),
        }),
      }),
    );
    expect(run.statusCode).toBe(runStatus);
    expect(run.currentSubmittedVersion).toBe(data.settlementVersion);
    const version = run.versions.find((v) => v.id === id)!;
    expect(version).toMatchObject({
      createdByUserId: owner.id,
      statusCode: versionStatus,
      version: returned ? page.version : page.version + 1,
      ...(returned
        ? { id: page.id, returnFromStage: stage, returnReason: note }
        : { priorVersionId: page.id }),
    });
    const votes = run.versions.flatMap((v) => v.reviewActions);
    expect(votes).toHaveLength(stage === 'first' ? 1 : 2);
    expect(votes.find((v) => v.id === data.reviewActionId)).toMatchObject({
      settlementVersionId: id,
      actorUserId: actor.id,
      stageCode: stage,
      actionCode: decision,
      operationKey: body.operationKey,
    });
    if (stage === 'final') {
      expect(votes.find((v) => v.stageCode === 'first')).toMatchObject({
        settlementVersionId: page.id,
        actorUserId: first.id,
        actionCode: 'approve',
      });
    }
    expect(version.resultRevisions).toHaveLength(1);
    const [result] = version.resultRevisions;
    expect(result.participationIdentityId).toBe(page.participationIdentityId);
    expect(result.calculatedServiceHours.toFixed(2)).toBe('5.00');
    expect(result.recognizedServiceHours.toFixed(2)).toBe('5.00');
    expect(result.calculatedContributionPoints.toFixed(2)).toBe('2.00');
    const prior = stage === 'first' ? '2.00' : '3.00';
    expect(result.recognizedContributionPoints.toFixed(2)).toBe(
      returned ? prior : posting ? '0.00' : '3.00',
    );
    if (!returned) expect(result.adjustmentReason).toBe(posting ? '终审核零' : '一审核三');
    expect(entries).toEqual([]);
    if (posting) {
      expect(run.postingBatches).toMatchObject([
        {
          id: data.ledgerPostingBatchId,
          settlementVersionId: id,
          statusCode: 'preparing',
          committedAt: null,
        },
      ]);
    } else {
      expect(run.postingBatches).toEqual([]);
    }
    expect(notices).toHaveLength(stage === 'first' ? 2 : 3);
    expect(notices.find((n) => n.eventKey === `settlement-review:${id}:${stage}`)).toMatchObject({
      aggregateId: activityId,
      destinationRef: owner.memberId,
    });
    return id;
  }
});
