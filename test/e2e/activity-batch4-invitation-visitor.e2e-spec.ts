import type { INestApplication } from '@nestjs/common';
import { BindingScopeType, BindingStatus, MemberStatus, PrincipalType, Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { duringCreationWait } from '../helpers/activity-creation-wait';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

describe('Activity batch4 invitation and visitor runtime', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let organizationId: string;
  let activityTypeCode: string;
  let activityOwnerRoleId: string;
  let registrationHelperRoleId: string;
  let sequence = 0;

  const FUTURE_START = new Date('2099-10-01T02:00:00.000Z');
  const FUTURE_END = new Date('2099-10-01T05:00:00.000Z');

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    const roles = await seedActivityResponsibilitySystemRoles(app);
    activityOwnerRoleId = roles['activity-owner'];
    registrationHelperRoleId = roles['activity-registration-collaborator'];

    const root = await prisma.organization.create({
      data: { name: 'Invitation Visitor Root', nodeTypeCode: 'invitation-visitor-root' },
      select: { id: true },
    });
    const organization = await prisma.organization.create({
      data: {
        name: 'Invitation Visitor Team',
        nodeTypeCode: 'invitation-visitor-team',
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
    const activityType = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    activityTypeCode = 'invitation-visitor-training';
    await prisma.dictItem.create({
      data: { typeId: activityType.id, code: activityTypeCode, label: '邀请访客训练' },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  async function createMember(
    label: string,
  ): Promise<{ memberId: string; userId: string; auth: string }> {
    sequence += 1;
    const member = await prisma.member.create({
      data: {
        memberNo: `invitation-visitor-${label}-${sequence}`,
        ...memberIdentityData(`Invitation Visitor ${label} ${sequence}`),
        gradeCode: 'level-3',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    const user = await createTestUser(app, {
      username: `inv-v-${label.slice(0, 12)}-${sequence}`,
      role: Role.USER,
    });
    await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    await prisma.memberOrganizationMembership.create({
      data: { memberId: member.id, organizationId },
    });
    return {
      memberId: member.id,
      userId: user.id,
      auth: (await loginAs(app, user.username)).authHeader,
    };
  }

  async function createPublishedActivity(visibilityCode: 'internal' | 'invitation' = 'internal') {
    sequence += 1;
    return await prisma.activity.create({
      data: {
        title: `Invitation visitor ${sequence}`,
        activityTypeCode,
        organizationId,
        startAt: FUTURE_START,
        endAt: FUTURE_END,
        location: '深圳',
        statusCode: 'published',
        publishedAt: new Date('2020-01-01T00:00:00.000Z'),
        registrationModeCode: 'invitation_only',
        visibilityCode,
      },
      select: { id: true },
    });
  }

  async function createSession(activityId: string) {
    sequence += 1;
    return await prisma.activitySession.create({
      data: {
        activityId,
        code: `invitation-session-${sequence}`,
        name: `邀请场次 ${sequence}`,
        startAt: FUTURE_START,
        endAt: FUTURE_END,
        locationText: '深圳集合点',
        checkInOpenAt: new Date(FUTURE_START.getTime() - 30 * 60_000),
        checkInCloseAt: new Date(FUTURE_START.getTime() + 30 * 60_000),
        checkOutOpenAt: new Date(FUTURE_END.getTime() - 60 * 60_000),
        checkOutCloseAt: new Date(FUTURE_END.getTime() + 30 * 60_000),
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
      select: { id: true },
    });
  }

  async function grantManagedRegistrationAccess(
    activityId: string,
    actor: Awaited<ReturnType<typeof createMember>>,
    responsibilityType: 'owner' | 'collaborator' = 'owner',
  ): Promise<void> {
    const assignment = await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId,
        memberId: actor.memberId,
        responsibilityType,
        canManageRegistrations: true,
        canManageAttendance: responsibilityType === 'owner',
        status: 'active',
        assignedByUserId: actor.userId,
        source: 'publish',
      },
      select: { id: true },
    });
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: actor.memberId,
        roleId: responsibilityType === 'owner' ? activityOwnerRoleId : registrationHelperRoleId,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activityId,
        status: BindingStatus.ACTIVE,
        note: `system:activity-responsibility:${assignment.id}`,
      },
    });
  }

  async function grantGlobalRegistrationAccess(
    actor: Awaited<ReturnType<typeof createMember>>,
  ): Promise<void> {
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: actor.memberId,
        roleId: activityOwnerRoleId,
        scopeType: BindingScopeType.GLOBAL,
        status: BindingStatus.ACTIVE,
        note: 'P1-28 global permission must not bypass activity responsibility',
      },
    });
  }

  async function grantNonRegistrationResponsibility(
    activityId: string,
    actor: Awaited<ReturnType<typeof createMember>>,
  ): Promise<void> {
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId,
        memberId: actor.memberId,
        responsibilityType: 'collaborator',
        canManageRegistrations: false,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: actor.userId,
        source: 'publish',
      },
    });
  }

  async function createSessionPosition(activityId: string, sessionId: string) {
    sequence += 1;
    return await prisma.activitySessionPosition.create({
      data: {
        activityId,
        sessionId,
        code: `invitation-position-${sequence}`,
        name: `邀请岗位 ${sequence}`,
        attendanceRoleCode: 'invitation-visitor-role',
        capacity: 10,
        locationRequired: false,
        sortOrder: sequence,
      },
      select: { id: true },
    });
  }

  async function externalParticipantSnapshot() {
    return {
      registrations: await prisma.activityRegistration.count(),
      identities: await prisma.activityParticipationIdentity.count(),
      revisions: await prisma.activityParticipationRevision.count(),
      reservations: await prisma.capacityReservation.count(),
      serviceSegments: await prisma.participantServiceSegmentRevision.count(),
      serviceSegmentRevisions: await prisma.participantServiceSegmentRevision.count(),
      settlementRuns: await prisma.attendanceSettlementRun.count(),
      settlementVersions: await prisma.attendanceSettlementVersion.count(),
      settlementResults: await prisma.participantSettlementResultRevision.count(),
      ledgerEntries: await prisma.participationLedgerEntry.count(),
      contributionDays: await prisma.memberContributionDayState.count(),
      batchJobs: await prisma.activityBatchJob.count(),
    };
  }

  describe('暂停和报名时间只约束新增', () => {
    type Participant = Awaited<ReturnType<typeof createMember>>;
    let owner: Participant;
    let helper: Participant;
    let applicant: Participant;
    let legacy: Participant;
    let invitee: Participant;
    let target: Participant;

    beforeAll(async () => {
      owner = await createMember('window-owner');
      helper = await createMember('window-helper');
      applicant = await createMember('window-self');
      legacy = await createMember('window-old');
      invitee = await createMember('window-invite');
      target = await createMember('window-next');
    });

    function send(activityId: string, recipient: Participant, sender = owner) {
      return request(httpServer(app))
        .post(`/api/app/v1/my/managed-activities/${activityId}/invitations`)
        .set('Authorization', sender.auth)
        .send({ memberId: recipient.memberId, expiresAt: '2099-10-02T00:00:00.000Z' });
    }

    async function arrange() {
      const { id: activityId } = await createPublishedActivity();
      await grantManagedRegistrationAccess(activityId, owner);
      await grantManagedRegistrationAccess(activityId, helper, 'collaborator');
      await prisma.activity.update({
        where: { id: activityId },
        data: { registrationModeCode: 'open_apply', isPublicRegistration: true },
      });
      const invite = await send(activityId, invitee);
      expect(invite.status).toBe(201);
      const { invitationId } = invite.body.data as { invitationId: string };
      const command = {
        operationKey: `window-self-${activityId}`,
        formVersion: null,
        answers: [],
        preferences: [],
      };
      return {
        activityId,
        invitationId,
        apply: (formVersion: number | null = null) =>
          request(httpServer(app))
            .post(`/api/app/v1/activities/${activityId}/registrations`)
            .set('Authorization', applicant.auth)
            .send({ ...command, formVersion }),
        oldApply: () =>
          request(httpServer(app))
            .post('/api/app/v1/my/registrations')
            .set('Authorization', legacy.auth)
            .send({ activityId }),
        accept: (formVersion: number | null = null) =>
          request(httpServer(app))
            .post(`/api/app/v1/my/activity-invitations/${invitationId}/accept`)
            .set('Authorization', invitee.auth)
            .send({ ...command, operationKey: `window-accept-${invitationId}`, formVersion }),
        invite: () => send(activityId, target, helper),
      };
    }

    function facts(activityId: string) {
      return prisma.$transaction([
        prisma.activityInvitation.findMany({ where: { activityId }, orderBy: { id: 'asc' } }),
        prisma.activityRegistration.findMany({ where: { activityId }, orderBy: { id: 'asc' } }),
        prisma.activityRegistrationRevision.count({ where: { registration: { activityId } } }),
        prisma.activityParticipationIdentity.count({ where: { activityId } }),
        prisma.auditLog.count({
          where: { event: { in: ['invitation.change', 'registration.create'] } },
        }),
        prisma.notificationOutboxIntent.count(),
      ]);
    }

    it.each(['registrationDeadline', 'endAt'] as const)(
      '实际 HTTP 与存储按 %s 保留毫秒边界',
      async (field) => {
        for (const offset of [-1, 0, 1]) {
          const { activityId, apply, oldApply, accept, invite } = await arrange();
          const limit = new Date(Date.now() + 5000);
          const updated = await prisma.activity.update({
            where: { id: activityId },
            data: {
              startAt: new Date(+limit - 60000),
              [field]: limit,
            },
            select: { registrationDeadline: true, endAt: true },
          });
          expect(updated[field]).toEqual(limit);
          const before = await facts(activityId);
          // 只固定本次应用的 Date，数据库、网络、定时器和 HTTP 中间件照常运行。
          jest.useFakeTimers({
            now: +limit + offset,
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
            for (const submit of [apply, oldApply, accept, invite]) {
              const response = await submit();
              if (offset <= 0) expect(response.status).toBe(201);
              else
                expectBizError(
                  response,
                  field === 'registrationDeadline'
                    ? BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED
                    : BizCode.ACTIVITY_ENDED_REGISTRATION_FORBIDDEN,
                );
            }
          } finally {
            jest.useRealTimers();
          }
          const after = await facts(activityId);
          if (offset > 0) expect(after).toEqual(before);
          else {
            expect(after[0].map((i) => i.statusCode).sort()).toEqual(['accepted', 'pending']);
            expect(after[1]).toHaveLength(3);
            expect(after[2]).toBe(3);
          }
        }
      },
    );

    it('暂停与截止独立，原邀请保留；仅邀请模式允许负责人和报名协办发邀，不开放自主申请', async () => {
      const { activityId, apply, oldApply, accept, invite } = await arrange();
      const before = await facts(activityId);
      // 模拟历史公开标记和当前报名方式不一致。
      await prisma.activity.update({
        where: { id: activityId },
        data: { registrationModeCode: 'paused' },
      });
      for (const sendRequest of [apply, oldApply, accept, invite, () => send(activityId, target)]) {
        expectBizError(await sendRequest(), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
      }
      await prisma.activity.update({
        where: { id: activityId },
        data: {
          registrationModeCode: 'open_apply',
          registrationDeadline: new Date(Date.now() - 1000),
        },
      });
      expectBizError(await accept(), BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED);
      await prisma.activity.update({
        where: { id: activityId },
        data: { registrationModeCode: 'paused', registrationDeadline: FUTURE_START },
      });
      expectBizError(await accept(), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
      expect(await facts(activityId)).toEqual(before);
      await prisma.activity.update({
        where: { id: activityId },
        data: { registrationModeCode: 'invitation_only', isPublicRegistration: false },
      });
      expectBizError(await apply(), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
      expectBizError(await oldApply(), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
      expect((await accept()).status).toBe(201);
      expect((await invite()).status).toBe(201);
      expect((await send(activityId, applicant)).status).toBe(201);
    });

    it.each(['apply', 'oldApply', 'accept', 'invite'] as const)(
      '%s 等活动锁期间改为暂停，首笔拒绝且零写入',
      async (key) => {
        const context = await arrange();
        const { activityId } = context;
        const before = await facts(activityId);
        const response = await duringCreationWait(
          prisma,
          { activityId },
          () => context[key](),
          async (tx) => {
            await tx.activity.update({
              where: { id: activityId },
              data: { registrationModeCode: 'paused' },
            });
          },
        );
        expectBizError(response, BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
        expect(await facts(activityId)).toEqual(before);
      },
    );

    it('协办发邀等锁时失去报名权限，即使职责仍然在也不能发出邀请', async () => {
      const { activityId, invite } = await arrange();
      const before = await facts(activityId);
      const response = await duringCreationWait(prisma, { activityId }, invite, async (tx) => {
        const changed = await tx.roleBinding.updateMany({
          where: {
            principalId: helper.memberId,
            scopeActivityId: activityId,
            status: BindingStatus.ACTIVE,
          },
          data: { status: BindingStatus.SUSPENDED },
        });
        expect(changed.count).toBe(1);
      });
      expectBizError(response, BizCode.RBAC_FORBIDDEN);
      expect(await facts(activityId)).toEqual(before);
    });

    it('等活动锁时跨过截止，负责人不能按入口时刻发出邀请', async () => {
      const { activityId } = await arrange();
      const before = await facts(activityId);
      const response = await duringCreationWait(
        prisma,
        { activityId },
        () => send(activityId, target),
        async (tx) => {
          await tx.activity.update({
            where: { id: activityId },
            data: { registrationDeadline: new Date(Date.now() - 1) },
          });
        },
      );
      expectBizError(response, BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED);
      expect(await facts(activityId)).toEqual(before);
    });

    it('成功后丢回执，等活动锁时暂停或过截止仍可精确重试，异内容冲突，报名、通知和审计不增加', async () => {
      const { activityId, apply, accept } = await arrange();
      const first = await apply();
      const accepted = await accept();
      expect(first.status).toBe(201);
      expect(accepted.status).toBe(201);
      const before = await facts(activityId);
      expect(before[0]).toHaveLength(1);
      expect(before[0][0].statusCode).toBe('accepted');
      expect(before[2]).toBe(2);
      const again = await duringCreationWait(
        prisma,
        { activityId },
        () => accept(),
        async (tx) => {
          await tx.activity.update({
            where: { id: activityId },
            data: { registrationModeCode: 'paused', isPublicRegistration: false },
          });
        },
      );
      expect(again.status).toBe(201);
      expect(again.body.data).toEqual(accepted.body.data);
      const replay = await duringCreationWait(
        prisma,
        { activityId },
        () => apply(),
        async (tx) => {
          await tx.activity.update({
            where: { id: activityId },
            data: { registrationDeadline: new Date(Date.now() - 1) },
          });
        },
      );
      expect(replay.status).toBe(201);
      expect(replay.body.data).toEqual(first.body.data);
      expectBizError(await accept(2), BizCode.ACTIVITY_INVITATION_OPERATION_KEY_CONFLICT);
      expectBizError(await apply(2), BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT);
      expect(await facts(activityId)).toEqual(before);
    });

    it('恢复招募不重开被拒、已撤销或过期的邀请，暂停时仍可拒邀和撤销', async () => {
      const { activityId, invitationId, accept } = await arrange();
      const second = await send(activityId, target);
      expect(second.status).toBe(201);
      const secondId = (second.body.data as { invitationId: string }).invitationId;
      const third = await send(activityId, applicant);
      expect(third.status).toBe(201);
      const thirdId = (third.body.data as { invitationId: string }).invitationId;
      await prisma.activity.update({
        where: { id: activityId },
        data: { registrationModeCode: 'paused' },
      });
      await prisma.activityInvitation.update({
        where: { id: thirdId },
        data: { expiresAt: new Date(Date.now() - 1) },
      });
      await request(httpServer(app))
        .post(`/api/app/v1/my/activity-invitations/${invitationId}/decline`)
        .set('Authorization', invitee.auth)
        .send({ operationKey: 'window-decline' })
        .expect(200);
      await request(httpServer(app))
        .post(`/api/app/v1/my/managed-activities/${activityId}/invitations/${secondId}/revoke`)
        .set('Authorization', owner.auth)
        .send({ reason: '本次不再需要' })
        .expect(200);
      await prisma.activity.update({
        where: { id: activityId },
        data: { registrationModeCode: 'open_apply' },
      });
      const before = await facts(activityId);
      expectBizError(await accept(), BizCode.ACTIVITY_INVITATION_STATUS_INVALID);
      for (const [id, actor] of [
        [secondId, target],
        [thirdId, applicant],
      ] as const) {
        expectBizError(
          await request(httpServer(app))
            .post(`/api/app/v1/my/activity-invitations/${id}/accept`)
            .set('Authorization', actor.auth)
            .send({
              operationKey: `expired-${id}`,
              formVersion: null,
              answers: [],
              preferences: [],
            }),
          BizCode.ACTIVITY_INVITATION_STATUS_INVALID,
        );
      }
      expect(await facts(activityId)).toEqual(before);
    });
  });

  it('red-first: the managed invitation create route is a real HTTP runtime surface', async () => {
    const manager = await createMember('red-manager');
    const invitee = await createMember('red-invitee');
    const activity = await createPublishedActivity();
    const session = await createSession(activity.id);
    await grantManagedRegistrationAccess(activity.id, manager);

    const response = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activity.id}/invitations`)
      .set('Authorization', manager.auth)
      .send({
        memberId: invitee.memberId,
        sessionId: session.id,
        expiresAt: '2099-10-02T00:00:00.000Z',
      });

    // 修复前预期为 HTTP 404：schema 已有，管理 runtime 尚不存在。
    expect(response.status).toBe(201);
  });

  it('red-first: an expired pending invitation never grants member activity detail visibility', async () => {
    const viewer = await createMember('red-expired-viewer');
    const activity = await createPublishedActivity('invitation');
    await prisma.activityInvitation.create({
      data: {
        activityId: activity.id,
        memberId: viewer.memberId,
        statusCode: 'pending',
        expiresAt: new Date('2020-01-01T00:00:00.000Z'),
      },
    });

    const response = await request(httpServer(app))
      .get(`/api/app/v1/activities/${activity.id}`)
      .set('Authorization', viewer.auth);

    // 修复前错误返回 200：现有 where 仅检查 pending|accepted，遗漏 expiresAt。
    expect(response.status).toBe(404);
  });

  it('red-first: an invited member has a real HTTP decline action', async () => {
    const invitee = await createMember('red-decline-invitee');
    const activity = await createPublishedActivity('invitation');
    const invitation = await prisma.activityInvitation.create({
      data: {
        activityId: activity.id,
        memberId: invitee.memberId,
        statusCode: 'pending',
        expiresAt: new Date('2099-10-02T00:00:00.000Z'),
      },
      select: { id: true },
    });

    const response = await request(httpServer(app))
      .post(`/api/app/v1/my/activity-invitations/${invitation.id}/decline`)
      .set('Authorization', invitee.auth)
      .send({ operationKey: 'red-first-decline', reason: '无法参加' });

    // 修复前预期为 HTTP 404：本人 decline runtime 尚不存在。
    expect(response.status).toBe(200);
  });

  it('requires both the existing activity-registration permission and live responsibility, then lists only the managed activity invitations', async () => {
    const manager = await createMember('managed-list-manager');
    const globalOnly = await createMember('managed-list-global-only');
    const invitee = await createMember('managed-list-invitee');
    const activity = await createPublishedActivity();
    await grantManagedRegistrationAccess(activity.id, manager);
    await grantGlobalRegistrationAccess(globalOnly);
    await grantNonRegistrationResponsibility(activity.id, globalOnly);
    const invitation = await prisma.activityInvitation.create({
      data: {
        activityId: activity.id,
        memberId: invitee.memberId,
        statusCode: 'pending',
        expiresAt: new Date('2099-10-02T00:00:00.000Z'),
      },
      select: { id: true },
    });

    const list = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activity.id}/invitations?page=1&pageSize=10`)
      .set('Authorization', manager.auth);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual(
      expect.objectContaining({
        total: 1,
        page: 1,
        pageSize: 10,
        items: [
          expect.objectContaining({
            invitationId: invitation.id,
            activityId: activity.id,
            memberId: invitee.memberId,
            scope: 'activity',
            status: 'pending',
          }),
        ],
      }),
    );

    expectBizError(
      await request(httpServer(app))
        .get(`/api/app/v1/my/managed-activities/${activity.id}/invitations?page=1&pageSize=10`)
        .set('Authorization', globalOnly.auth),
      BizCode.RBAC_FORBIDDEN,
    );
  });

  it('expires an old pending row under the scope lock before re-inviting and rejects a still-live duplicate', async () => {
    const manager = await createMember('reinvite-manager');
    const invitee = await createMember('reinvite-invitee');
    const activity = await createPublishedActivity();
    const session = await createSession(activity.id);
    const position = await createSessionPosition(activity.id, session.id);
    await grantManagedRegistrationAccess(activity.id, manager);
    const old = await prisma.activityInvitation.create({
      data: {
        activityId: activity.id,
        memberId: invitee.memberId,
        sessionId: session.id,
        positionId: position.id,
        statusCode: 'pending',
        expiresAt: new Date('2020-01-01T00:00:00.000Z'),
      },
      select: { id: true },
    });

    const create = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activity.id}/invitations`)
      .set('Authorization', manager.auth)
      .send({
        memberId: invitee.memberId,
        sessionId: session.id,
        positionId: position.id,
        expiresAt: '2099-10-02T00:00:00.000Z',
      });
    expect(create.status).toBe(201);
    expect(create.body.data).toMatchObject({
      activityId: activity.id,
      memberId: invitee.memberId,
      sessionId: session.id,
      positionId: position.id,
      scope: 'position',
      status: 'pending',
    });
    const createdId = create.body.data.invitationId as string;
    await expect(
      prisma.activityInvitation.findUniqueOrThrow({
        where: { id: old.id },
        select: { statusCode: true },
      }),
    ).resolves.toEqual({ statusCode: 'expired' });
    const oldAudit = await prisma.auditLog.findFirst({
      where: { event: 'invitation.change', resourceId: old.id },
      select: { context: true },
    });
    expect(JSON.stringify(oldAudit?.context)).toContain('"operation":"expire"');

    expectBizError(
      await request(httpServer(app))
        .post(`/api/app/v1/my/managed-activities/${activity.id}/invitations`)
        .set('Authorization', manager.auth)
        .send({
          memberId: invitee.memberId,
          sessionId: session.id,
          positionId: position.id,
          expiresAt: '2099-10-03T00:00:00.000Z',
        }),
      BizCode.ACTIVITY_INVITATION_ALREADY_PENDING,
    );
    expect(
      await prisma.activityInvitation.count({ where: { id: createdId, statusCode: 'pending' } }),
    ).toBe(1);
  });

  it('projects an expired pending invitation as expired in a single list read without mutating it', async () => {
    const manager = await createMember('projection-manager');
    const invitee = await createMember('projection-invitee');
    const activity = await createPublishedActivity();
    await grantManagedRegistrationAccess(activity.id, manager);
    const invitation = await prisma.activityInvitation.create({
      data: {
        activityId: activity.id,
        memberId: invitee.memberId,
        statusCode: 'pending',
        expiresAt: new Date('2020-01-01T00:00:00.000Z'),
      },
      select: { id: true },
    });

    const list = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activity.id}/invitations?page=1&pageSize=10`)
      .set('Authorization', manager.auth);
    expect(list.status).toBe(200);
    expect(list.body.data.items).toContainEqual(
      expect.objectContaining({ invitationId: invitation.id, status: 'expired' }),
    );
    await expect(
      prisma.activityInvitation.findUniqueOrThrow({
        where: { id: invitation.id },
        select: { statusCode: true },
      }),
    ).resolves.toEqual({ statusCode: 'pending' });
  });

  it('rejects invalid expiry, inactive targets, and cross-activity scope anchors without exposing the foreign resource', async () => {
    const manager = await createMember('scope-manager');
    const invitee = await createMember('scope-invitee');
    const inactive = await createMember('scope-inactive');
    const activity = await createPublishedActivity();
    const foreignActivity = await createPublishedActivity();
    const foreignSession = await createSession(foreignActivity.id);
    await grantManagedRegistrationAccess(activity.id, manager);
    await prisma.member.update({
      where: { id: inactive.memberId },
      data: { status: MemberStatus.INACTIVE },
    });

    const endpoint = `/api/app/v1/my/managed-activities/${activity.id}/invitations`;
    expectBizError(
      await request(httpServer(app))
        .post(endpoint)
        .set('Authorization', manager.auth)
        .send({ memberId: invitee.memberId, expiresAt: '2020-01-01T00:00:00.000Z' }),
      BizCode.BAD_REQUEST,
    );
    expectBizError(
      await request(httpServer(app))
        .post(endpoint)
        .set('Authorization', manager.auth)
        .send({ memberId: inactive.memberId, expiresAt: '2099-10-02T00:00:00.000Z' }),
      BizCode.MEMBER_INACTIVE,
    );
    expectBizError(
      await request(httpServer(app)).post(endpoint).set('Authorization', manager.auth).send({
        memberId: invitee.memberId,
        sessionId: foreignSession.id,
        expiresAt: '2099-10-02T00:00:00.000Z',
      }),
      BizCode.ACTIVITY_INVITATION_NOT_FOUND,
    );
    expectBizError(
      await request(httpServer(app)).post(endpoint).set('Authorization', manager.auth).send({
        memberId: invitee.memberId,
        positionId: 'foreign-position-without-session',
        expiresAt: '2099-10-02T00:00:00.000Z',
      }),
      BizCode.BAD_REQUEST,
    );
  });

  it.each([
    { visibilityCode: 'internal', scoped: false },
    { visibilityCode: 'invitation', scoped: true },
  ] as const)(
    'preserves authorized acceptance and replay for $visibilityCode activities',
    async ({ visibilityCode, scoped }) => {
      const manager = await createMember('accept-manager');
      const invitee = await createMember('accept-invitee');
      await prisma.member.update({
        where: { id: invitee.memberId },
        data: { gradeCode: 'informal' },
      });
      const activity = await createPublishedActivity(visibilityCode);
      await prisma.activity.update({
        where: { id: activity.id },
        data: { isPublicRegistration: false },
      });
      await grantManagedRegistrationAccess(activity.id, manager);
      const session = scoped ? await createSession(activity.id) : null;
      const position = session ? await createSessionPosition(activity.id, session.id) : null;
      const created = await request(httpServer(app))
        .post(`/api/app/v1/my/managed-activities/${activity.id}/invitations`)
        .set('Authorization', manager.auth)
        .send({
          memberId: invitee.memberId,
          expiresAt: '2099-10-02T00:00:00.000Z',
          ...(session && position ? { sessionId: session.id, positionId: position.id } : {}),
        });
      expect(created.status).toBe(201);
      const invitationId = (created.body.data as { invitationId: string }).invitationId;
      const accept = () =>
        request(httpServer(app))
          .post(`/api/app/v1/my/activity-invitations/${invitationId}/accept`)
          .set('Authorization', invitee.auth)
          .send({
            operationKey: `invitation-accept-${visibilityCode}`,
            formVersion: null,
            answers: [],
            preferences:
              session && position ? [{ sessionId: session.id, positionIds: [position.id] }] : [],
          });

      const first = await accept();
      expect(first.status).toBe(201);
      const replay = await accept();
      expect(replay.status).toBe(201);
      expect(replay.body.data).toEqual(first.body.data);
      expect(
        await prisma.activityInvitation.findUnique({
          where: { id: invitationId },
          select: { statusCode: true },
        }),
      ).toEqual({ statusCode: 'accepted' });
      expect(
        await prisma.activityRegistrationRevision.count({
          where: { registration: { activityId: activity.id, memberId: invitee.memberId } },
        }),
      ).toBe(1);
    },
  );

  it('allows revoking only an unexpired pending invitation and leaves the free-text reason out of audit', async () => {
    const manager = await createMember('revoke-manager');
    const invitee = await createMember('revoke-invitee');
    const activity = await createPublishedActivity();
    await grantManagedRegistrationAccess(activity.id, manager);
    const invitation = await prisma.activityInvitation.create({
      data: {
        activityId: activity.id,
        memberId: invitee.memberId,
        statusCode: 'pending',
        expiresAt: new Date('2099-10-02T00:00:00.000Z'),
      },
      select: { id: true },
    });

    const revoked = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activity.id}/invitations/${invitation.id}/revoke`)
      .set('Authorization', manager.auth)
      .send({ reason: '人员安排变化' });
    expect(revoked.status).toBe(200);
    expect(revoked.body.data).toMatchObject({ invitationId: invitation.id, status: 'revoked' });
    const stored = await prisma.activityInvitation.findUniqueOrThrow({
      where: { id: invitation.id },
      select: { statusCode: true, revokedAt: true, reason: true },
    });
    expect(stored).toEqual(
      expect.objectContaining({
        statusCode: 'revoked',
        revokedAt: expect.any(Date),
        reason: '人员安排变化',
      }),
    );
    const audit = await prisma.auditLog.findFirst({
      where: { event: 'invitation.change', resourceId: invitation.id },
      select: { context: true },
    });
    expect(JSON.stringify(audit?.context)).toContain('"operation":"revoke"');
    expect(JSON.stringify(audit?.context)).not.toContain('人员安排变化');

    expectBizError(
      await request(httpServer(app))
        .post(
          `/api/app/v1/my/managed-activities/${activity.id}/invitations/${invitation.id}/revoke`,
        )
        .set('Authorization', manager.auth)
        .send({ reason: '不得二次撤回' }),
      BizCode.ACTIVITY_INVITATION_STATUS_INVALID,
    );
  });

  it('locks decline to the invitee and makes operation-key replay deterministic without auditing the reason', async () => {
    const invitee = await createMember('decline-invitee');
    const outsider = await createMember('decline-outsider');
    const activity = await createPublishedActivity('invitation');
    const invitation = await prisma.activityInvitation.create({
      data: {
        activityId: activity.id,
        memberId: invitee.memberId,
        statusCode: 'pending',
        expiresAt: new Date('2099-10-02T00:00:00.000Z'),
      },
      select: { id: true },
    });
    const endpoint = `/api/app/v1/my/activity-invitations/${invitation.id}/decline`;

    expectBizError(
      await request(httpServer(app))
        .post(endpoint)
        .set('Authorization', outsider.auth)
        .send({ operationKey: 'decline-outsider', reason: '外人不可操作' }),
      BizCode.ACTIVITY_INVITATION_NOT_FOUND,
    );

    const first = await request(httpServer(app))
      .post(endpoint)
      .set('Authorization', invitee.auth)
      .send({ operationKey: 'decline-replay-key', reason: '与既有安排冲突' });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ invitationId: invitation.id, status: 'declined' });
    const replay = await request(httpServer(app))
      .post(endpoint)
      .set('Authorization', invitee.auth)
      .send({ operationKey: 'decline-replay-key', reason: '与既有安排冲突' });
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(first.body.data);
    expectBizError(
      await request(httpServer(app))
        .post(endpoint)
        .set('Authorization', invitee.auth)
        .send({ operationKey: 'decline-replay-key', reason: '改了理由' }),
      BizCode.ACTIVITY_INVITATION_OPERATION_KEY_CONFLICT,
    );
    const audit = await prisma.auditLog.findFirst({
      where: { event: 'invitation.change', resourceId: invitation.id },
      select: { context: true },
    });
    expect(JSON.stringify(audit?.context)).toContain('"operation":"decline"');
    expect(JSON.stringify(audit?.context)).not.toContain('与既有安排冲突');
  });

  it('creates an external visitor in the visitor list only, keeps attendanceCode null, and rejects an uncontracted attendanceCode input', async () => {
    const manager = await createMember('visitor-manager');
    const referringMember = await createMember('visitor-referrer');
    const activity = await createPublishedActivity();
    const session = await createSession(activity.id);
    await grantManagedRegistrationAccess(activity.id, manager);
    const before = await externalParticipantSnapshot();

    const created = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activity.id}/visitors`)
      .set('Authorization', manager.auth)
      .send({
        sessionId: session.id,
        operationKey: 'visitor-create',
        name: '外部访客姓名',
        organization: '外部协作单位',
        invitedByMemberId: referringMember.memberId,
        note: '仅用于访客名单',
      });
    expect(created.status).toBe(201);
    const visitorId = created.body.data.visitorId as string;
    expect(created.body.data).toMatchObject({
      visitorId,
      activityId: activity.id,
      sessionId: session.id,
      name: '外部访客姓名',
      organization: '外部协作单位',
      invitedByMemberId: referringMember.memberId,
      note: '仅用于访客名单',
    });
    expect(await externalParticipantSnapshot()).toEqual(before);
    await expect(
      prisma.activityVisitor.findUniqueOrThrow({
        where: { id: visitorId },
        select: { attendanceCode: true },
      }),
    ).resolves.toEqual({ attendanceCode: null });
    const audit = await prisma.auditLog.findFirst({
      where: { event: 'visitor.create', resourceId: visitorId },
      select: { context: true },
    });
    const auditJson = JSON.stringify(audit?.context);
    expect(auditJson).toContain('"operation":"create"');
    expect(auditJson).not.toContain('外部访客姓名');
    expect(auditJson).not.toContain('外部协作单位');
    expect(auditJson).not.toContain('仅用于访客名单');

    const list = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${activity.id}/visitors?page=1&pageSize=10`)
      .set('Authorization', manager.auth);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual(
      expect.objectContaining({
        total: 1,
        items: [expect.objectContaining({ visitorId, name: '外部访客姓名' })],
      }),
    );
    expect(list.body.data.items[0]).not.toHaveProperty('attendanceCode');

    const invalid = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${activity.id}/visitors`)
      .set('Authorization', manager.auth)
      .send({
        sessionId: session.id,
        operationKey: 'visitor-invalid',
        name: '不得接收考勤码',
        attendanceCode: 'forbidden',
      });
    expectBizError(invalid, BizCode.BAD_REQUEST, { strictMessage: false });
  });

  it('rejects a cross-activity visitor session as a generic bad request without creating a visitor row', async () => {
    const manager = await createMember('visitor-cross-manager');
    const activity = await createPublishedActivity();
    const foreignActivity = await createPublishedActivity();
    const foreignSession = await createSession(foreignActivity.id);
    await grantManagedRegistrationAccess(activity.id, manager);

    const before = await prisma.activityVisitor.count();
    expectBizError(
      await request(httpServer(app))
        .post(`/api/app/v1/my/managed-activities/${activity.id}/visitors`)
        .set('Authorization', manager.auth)
        .send({
          sessionId: foreignSession.id,
          operationKey: 'visitor-foreign',
          name: '跨活动不允许',
        }),
      BizCode.BAD_REQUEST,
    );
    expect(await prisma.activityVisitor.count()).toBe(before);
  });

  it('serializes visitor retries, warns about a second intent and keeps confirmed people separate', async () => {
    const manager = await createMember('visitor-retry');
    const activity = await createPublishedActivity();
    const first = await createSession(activity.id);
    const other = await createSession(activity.id);
    await grantManagedRegistrationAccess(activity.id, manager);
    const before = await externalParticipantSnapshot();
    const url = `/api/app/v1/my/managed-activities/${activity.id}/visitors`;
    const submit = (fields: Record<string, unknown>) =>
      request(httpServer(app)).post(url).set('Authorization', manager.auth).send(fields);
    const original = {
      sessionId: first.id,
      name: '  同名访客  ',
      organization: '  ',
      operationKey: 'first-visitor',
    };
    const readIds = async () =>
      (
        await prisma.activityVisitor.findMany({
          where: { activityId: activity.id },
          select: { id: true },
        })
      ).map((row) => row.id);
    const [one, retry] = await Promise.all([submit(original), submit(original)]);
    expect(one.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.body.data).toEqual(one.body.data);
    expect(one.body.data).toMatchObject({ name: '同名访客', organization: null });
    const id = one.body.data.visitorId as string;
    expect(await readIds()).toEqual([id]);

    const second = {
      ...original,
      organization: null,
      name: '同名访客',
      operationKey: 'second-visitor',
      note: '另一位',
    };
    const warning = await submit(second);
    expect(warning.status).toBe(409);
    expect(warning.body.code).toBe(21042);
    const conflict = await submit({ ...original, note: '新意图', confirmDuplicate: true });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe(21043);
    const invalid = await submit({ ...second, confirmDuplicate: 'false' });
    expect(invalid.status).toBe(400);
    expect((await submit({ sessionId: first.id, name: '无操作键' })).status).toBe(400);
    expect((await submit({ ...original, name: '  ', operationKey: 'blank-name' })).status).toBe(
      400,
    );
    expect(await readIds()).toEqual([id]);

    const confirmed = { ...second, confirmDuplicate: true };
    const [two, again] = await Promise.all([submit(confirmed), submit(confirmed)]);
    expect(two.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.body.data).toEqual(two.body.data);
    expect(two.body.data.visitorId).not.toBe(id);
    expect((await submit(original)).body.data).toEqual(one.body.data);
    expect(
      (await submit({ ...second, operationKey: 'different-org', organization: '另一单位' })).status,
    ).toBe(201);
    expect(
      (await submit({ ...second, operationKey: 'different-session', sessionId: other.id })).status,
    ).toBe(201);
    const all = await readIds();
    expect(all).toHaveLength(4);
    expect(
      await prisma.auditLog.count({ where: { event: 'visitor.create', resourceId: { in: all } } }),
    ).toBe(4);
    expect(await externalParticipantSnapshot()).toEqual(before);
  });
});
