import type { INestApplication } from '@nestjs/common';
import { BindingScopeType, BindingStatus, MemberStatus, PrincipalType, Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { ActivityCapacityBucketProjector } from '../../src/modules/activities/activity-capacity-bucket-projector';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { VALID_PNG_IMAGE } from '../helpers/file-fixtures';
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

  async function createPublishedActivity(
    visibilityCode: 'internal' | 'invitation' | 'department' = 'internal',
  ) {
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

  // 同一在册普通成员在不同活动自报，按需登录一次。访客、管理者与调动样本各自独立。
  let applicantLogin: ReturnType<typeof createMember> | undefined;
  function publicApplicant() {
    return (applicantLogin ??= createMember('window-self'));
  }

  // 不同活动复用同一批在册队员。每场的受邀人、两名候补和负责人仍各自独立。
  let invitedLogin: ReturnType<typeof createMember> | undefined;
  let nextLogin: ReturnType<typeof createMember> | undefined;
  function publicInvitee() {
    return (invitedLogin ??= createMember('window-invite'));
  }
  function nextApplicant() {
    return (nextLogin ??= createMember('window-next'));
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
      applicant = await publicApplicant();
      legacy = await createMember('window-old');
      invitee = await publicInvitee();
      target = await nextApplicant();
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

    it.each(['invitation_only', 'admin_only'])(
      '%s 覆盖旧公开标记，保留目录和详情，锁后拒绝两代自报',
      async (registrationModeCode) => {
        const { activityId, apply, oldApply, accept } = await arrange();
        const path = '/api/app/v1/activities';
        const read = (route: string) =>
          request(httpServer(app))
            .get(path + route)
            .set('Authorization', applicant.auth)
            .expect(200);
        const pool = async () =>
          (await read('/available?page=1&pageSize=100')).body.data as {
            total: number;
            items: { id: string }[];
          };
        const initial = await pool();
        expect(initial.items.map((row) => row.id)).toContain(activityId);
        await prisma.activityPosition.create({
          data: { activityId, name: '现场服务', attendanceRoleCode: 'member', capacity: 10 },
        });
        const positions = async () => (await read('/' + activityId + '/positions')).body.data;
        expect(await positions()).toMatchObject([{ canRegister: true }]);
        const before = await facts(activityId);
        const denied = await duringCreationWait(
          prisma,
          { activityId },
          () => apply(),
          async (tx) => {
            await tx.activity.update({ where: { id: activityId }, data: { registrationModeCode } });
          },
        );
        expectBizError(denied, BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
        expectBizError(await oldApply(), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
        expect(await facts(activityId)).toEqual(before);
        const current = await pool();
        expect(current.total).toBe(initial.total - 1);
        expect(current.items.map((row) => row.id).sort()).toEqual(
          initial.items
            .map((row) => row.id)
            .filter((id) => id !== activityId)
            .sort(),
        );
        expect((await read('/' + activityId)).body.data.publicRegistrationOpen).toBe(false);
        expect(await positions()).toMatchObject([{ canRegister: false }]);
        await accept().expect(201);
      },
    );

    it('开放报名已成功，改方式后原键只读，换键按当前条件拒绝', async () => {
      const { activityId, apply } = await arrange();
      const first = await apply().expect(201);
      const before = await facts(activityId);
      await prisma.activity.update({
        where: { id: activityId },
        data: { registrationModeCode: 'admin_only' },
      });
      expect((await apply().expect(201)).body.data).toEqual(first.body.data);
      expectBizError(await apply(2), BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT);
      const changed = await request(httpServer(app))
        .post('/api/app/v1/activities/' + activityId + '/registrations')
        .set('Authorization', applicant.auth)
        .send({
          operationKey: 'another-' + activityId,
          formVersion: null,
          answers: [],
          preferences: [],
        });
      expectBizError(changed, BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
      expect(await facts(activityId)).toEqual(before);
    });

    it('仅受邀可见时旧入口也不准自报，成功旧键须仍具可见权', async () => {
      const { activityId, apply, oldApply } = await arrange();
      const grant = await send(activityId, applicant).expect(201);
      const first = await apply().expect(201);
      const prior = await facts(activityId);
      const denied = await duringCreationWait(prisma, { activityId }, oldApply, async (tx) => {
        await tx.activity.update({
          where: { id: activityId },
          data: { visibilityCode: 'invitation' },
        });
      });
      expectBizError(denied, BizCode.ACTIVITY_NOT_FOUND);
      expect((await apply().expect(201)).body.data).toEqual(first.body.data);
      expectBizError(await apply(2), BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT);
      expect(await facts(activityId)).toEqual(prior);
      await send(activityId, legacy).expect(201);
      const invited = await facts(activityId);
      expectBizError(await oldApply(), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
      expect(await facts(activityId)).toEqual(invited);
      await prisma.activityInvitation.update({
        where: { id: grant.body.data.invitationId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const expired = await facts(activityId);
      expectBizError(await apply(), BizCode.ACTIVITY_NOT_FOUND);
      expect(await facts(activityId)).toEqual(expired);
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

  describe('部门外同一受邀人从查看到接受及重进', () => {
    type Person = Awaited<ReturnType<typeof createMember>>;
    type SlotChoice = { sessionId: string; positionIds: string[] };
    let owner: Person;
    let movedTo: string;
    beforeAll(async () => {
      owner = await createMember('d-owner');
      const org = await prisma.organization.create({
        data: { name: '邀请后调入的部门', nodeTypeCode: 'invitation-visitor-team' },
      });
      movedTo = org.id;
      await prisma.organizationClosure.createMany({
        data: [{ ancestorId: movedTo, descendantId: movedTo, depth: 0 }],
      });
    });

    async function transfer(person: Person) {
      const { memberId } = person;
      const ended = await prisma.memberOrganizationMembership.updateMany({
        where: { memberId, organizationId, status: 'ACTIVE' },
        data: { status: 'ENDED', endedAt: new Date() },
      });
      expect(ended.count).toBe(1);
      await prisma.memberOrganizationMembership.create({
        data: { memberId, organizationId: movedTo },
      });
    }

    async function scenario(reader?: Person) {
      const member = reader ?? (await createMember('d-reader'));
      const { id } = await createPublishedActivity('department');
      const title = 'department-' + id;
      await grantManagedRegistrationAccess(id, owner);
      await prisma.activity.update({
        where: { id },
        data: {
          title,
          registrationModeCode: 'open_apply',
          isPublicRegistration: true,
        },
      });
      const addSession = async () => {
        const session = await createSession(id);
        const position = await createSessionPosition(id, session.id);
        return { sessionId: session.id, positionIds: [position.id] };
      };
      const first = await addSession();
      const appPath = '/api/app/v1/activities/' + id;
      const pcPath = '/api/admin/v1/activities/' + id;
      const managed = '/api/app/v1/my/managed-activities/' + id;
      const get = (path: string, actor = member) =>
        request(httpServer(app)).get(path).set('Authorization', actor.auth);
      const post = (path: string, body: object, actor = member) =>
        request(httpServer(app)).post(path).set('Authorization', actor.auth).send(body);
      const send = async (sessionId?: string, positionId?: string) => {
        const created = await post(
          managed + '/invitations',
          {
            sessionId,
            positionId,
            memberId: member.memberId,
            expiresAt: '2099-10-02T00:00:00.000Z',
          },
          owner,
        ).expect(201);
        return created.body.data.invitationId as string;
      };
      const command = (preferences: SlotChoice[], operationKey: string) => ({
        operationKey,
        preferences,
        formVersion: null,
        answers: [],
      });
      const accept = (invitationId: string, choices: SlotChoice[], override: object = {}) =>
        post('/api/app/v1/my/activity-invitations/' + invitationId + '/accept', {
          ...command(choices, 'accept-' + invitationId),
          ...override,
        });
      const apply = (choices: SlotChoice[], actor = member) =>
        post(appPath + '/registrations', command(choices, 'apply-' + id + '-' + ++sequence), actor);
      const directory = async (visible: boolean) => {
        const path = '/api/app/v1/activities';
        for (const page of [1, 2]) {
          const result = await get(path).query({ q: title, page, pageSize: 1 }).expect(200);
          expect(result.body.data).toMatchObject({
            total: visible ? 1 : 0,
            items: visible && page === 1 ? [{ id }] : [],
          });
        }
      };
      const mine = async (status: string) => {
        const list = await get('/api/app/v1/my/activities').expect(200);
        const reg = await get('/api/app/v1/my/registrations').expect(200);
        expect(list.body.data).toMatchObject({
          total: 1,
          items: [{ activityId: id, myRegistrationStatusCode: status }],
        });
        expect(reg.body.data).toMatchObject({
          total: 1,
          items: [{ activityId: id, statusCode: status }],
        });
        return [list.body.data, reg.body.data];
      };
      const facts = () =>
        prisma.$transaction([
          prisma.activityInvitation.findMany({ where: { activityId: id }, orderBy: { id: 'asc' } }),
          prisma.activityRegistration.findMany({
            where: { activityId: id },
            orderBy: { id: 'asc' },
          }),
          prisma.activityRegistrationRevision.findMany({
            where: { registration: { activityId: id } },
            orderBy: { id: 'asc' },
          }),
          prisma.activityParticipationIdentity.findMany({
            where: { activityId: id },
            orderBy: { id: 'asc' },
          }),
          prisma.activityParticipationRevision.findMany({
            where: { identity: { activityId: id } },
            orderBy: { id: 'asc' },
          }),
          prisma.activityPositionPreference.findMany({
            where: { registrationRevision: { registration: { activityId: id } } },
            orderBy: { id: 'asc' },
          }),
          prisma.activityCapacityBucket.findMany({
            where: { activityId: id },
            orderBy: { id: 'asc' },
          }),
          prisma.notificationOutboxIntent.count(),
          prisma.auditLog.count({
            where: { event: { in: ['registration.create', 'invitation.change'] } },
          }),
          prisma.registrationFormAnswer.count({
            where: { registrationRevision: { registration: { activityId: id } } },
          }),
        ]);
      return {
        member,
        id,
        first,
        appPath,
        pcPath,
        managed,
        addSession,
        get,
        post,
        send,
        accept,
        apply,
        directory,
        mine,
        facts,
      };
    }

    it.each(['whole', 'session', 'position'])(
      '%s 在本部门受邀，调出后只可按邀请范围接受，取消不删除历史',
      async (scope) => {
        const {
          member,
          id,
          first,
          appPath,
          pcPath,
          managed,
          addSession,
          get,
          post,
          send,
          accept,
          apply,
          directory,
          mine,
          facts,
        } = await scenario();
        const scoped = scope !== 'whole';
        const other = scoped ? await addSession() : null;
        const otherPosition =
          scope === 'position' ? await createSessionPosition(id, first.sessionId) : null;
        await prisma.activityPlace.createMany({
          data: [
            { sessionId: null, addressText: '深圳' },
            { sessionId: first.sessionId, addressText: '深圳集合点' },
          ].map((place) => ({
            ...place,
            activityId: id,
            roleCode: 'primary',
            name: place.addressText,
            visibilityCode: 'staff',
            longitude: 114,
            latitude: 22,
            coordinateSystemCode: 'wgs84',
            checkInEligible: false,
          })),
        });
        const options = async () => {
          const list = await get(managed + '/registration-member-options', owner)
            .query({ page: 1, pageSize: 100 })
            .expect(200);
          return (list.body.data.items as { id: string }[]).map((row) => row.id);
        };
        expect(await options()).toContain(member.memberId);
        const invitationId = await send(
          scoped ? first.sessionId : undefined,
          scope === 'position' ? first.positionIds[0] : undefined,
        );
        const before = await get(appPath).expect(200);
        expect(before.body.data.publicRegistrationOpen).toBe(true);
        await transfer(member);
        expect(await options()).not.toContain(member.memberId);
        await directory(true);
        const detail = await get(appPath).expect(200);
        expect(detail.body.data).toMatchObject({
          publicRegistrationOpen: false,
          location: '',
          myInvitations: [
            { invitationId, status: 'pending', scope: scope === 'whole' ? 'activity' : scope },
          ],
          sessions: [
            { id: first.sessionId, locationText: '', positions: [{ id: first.positionIds[0] }] },
          ],
        });
        const pc = await get(pcPath).expect(200);
        expect(pc.body.data).toMatchObject({
          location: '',
          locationLongitude: null,
          locationLatitude: null,
        });
        expect(pc.body.data).not.toHaveProperty('editableCoverAttachmentId');
        await get(appPath + '/registration-insurance').expect(200);
        const pool = await get('/api/app/v1/activities/available?pageSize=100').expect(200);
        expect(pool.body.data.items).not.toContainEqual(expect.objectContaining({ id }));
        for (const path of [
          appPath + '/positions',
          pcPath + '/positions',
          pcPath + '/metric-selection',
        ]) {
          expectBizError(await get(path), BizCode.ACTIVITY_NOT_FOUND);
        }
        const unchanged = await facts();
        expectBizError(await apply([first]), BizCode.ACTIVITY_NOT_FOUND);
        expectBizError(
          await post('/api/app/v1/my/registrations', { activityId: id }),
          BizCode.ACTIVITY_NOT_FOUND,
        );
        expectBizError(
          await post(appPath + '/registration-upload-sessions', {}),
          BizCode.ACTIVITY_NOT_FOUND,
        );
        if (other) expectBizError(await accept(invitationId, [other]), BizCode.BAD_REQUEST);
        if (otherPosition)
          expectBizError(
            await accept(invitationId, [{ ...first, positionIds: [otherPosition.id] }]),
            BizCode.BAD_REQUEST,
          );
        expectBizError(
          await accept(invitationId, [first], { formVersion: 1 }),
          BizCode.REGISTRATION_FORM_VERSION_INVALID,
        );
        expect(await facts()).toEqual(unchanged);

        const receipt = await accept(invitationId, [first]).expect(201);
        const registrationId = receipt.body.data.registrationId as string;
        const accepted = await facts();
        expect(accepted[0][0]).toMatchObject({ id: invitationId, statusCode: 'accepted' });
        expect(accepted[2]).toHaveLength(1);
        expect(accepted[4]).toMatchObject([
          {
            revision: 1,
            statusCode: 'pending',
            sourceCode: 'invitation',
            requestKey: accepted[0][0].operationKey,
            requestHash: accepted[0][0].requestHash,
          },
        ]);
        expect((await accept(invitationId, [first]).expect(201)).body.data).toEqual(
          receipt.body.data,
        );
        expect(await facts()).toEqual(accepted);
        await directory(true);
        await get(pcPath).expect(200);
        // 新加一场不能把已接受的整场邀请变成新场资格。
        if (!other) await addSession();
        const reopened = await get(appPath).expect(200);
        expect(reopened.body.data).toMatchObject({
          publicRegistrationOpen: false,
          myInvitations: [{ invitationId, status: 'accepted' }],
          sessions: [{ id: first.sessionId, positions: [{ id: first.positionIds[0] }] }],
        });
        await mine('pending');
        const cancel = () =>
          request(httpServer(app))
            .patch('/api/app/v1/my/registrations/' + registrationId + '/cancel')
            .set('Authorization', member.auth)
            .send({});

        // 旧待审样本尚未建立名额账。缺账必须拒绝，整笔不动。
        const missing = await facts();
        expect(missing[6]).toHaveLength(0);
        expectBizError(await cancel(), BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
        expect(await facts()).toEqual(missing);

        // 补齐正式发布时的三层名额投影，不重交、不触发先到先得分配。
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${id} FOR UPDATE`;
          await app.get(ActivityCapacityBucketProjector).apply(tx, id);
        });
        const ready = await facts();
        expect(ready[6]).toHaveLength(otherPosition ? 6 : 5);
        expect(ready[6].every((bucket) => bucket.occupied === 0)).toBe(true);
        expect(ready.slice(0, 6)).toEqual(missing.slice(0, 6));
        await mine('pending');
        await cancel().expect(200);
        const exited = await facts();
        expect(exited[1]).toMatchObject([{ id: registrationId, statusCode: 'cancelled' }]);
        expect(exited[3]).toMatchObject([{ currentStatusCode: 'cancelled', currentRevision: 2 }]);
        expect(exited[4]).toHaveLength(2);
        expect(exited[4]).toEqual(
          expect.arrayContaining([
            ...accepted[4],
            expect.objectContaining({ revision: 2, statusCode: 'cancelled', sourceCode: 'self' }),
          ]),
        );
        expect(exited[6]).toEqual(ready[6]);
        expectBizError(await accept(invitationId, [first]), BizCode.ACTIVITY_NOT_FOUND);
        expect(await facts()).toEqual(exited);
        await directory(false);
        for (const path of [appPath, pcPath, appPath + '/registration-insurance'])
          expectBizError(await get(path), BizCode.ACTIVITY_NOT_FOUND);
        await mine('cancelled');
        expect(
          (await prisma.activityInvitation.findUniqueOrThrow({ where: { id: invitationId } }))
            .statusCode,
        ).toBe('accepted');
      },
    );
    // 同一名队员在原部门收到不同活动的邀请后一次调走。各例只改各自活动，
    // 会停用队员、改保险或产生报名记录的样本另建本人，不能影响其它用例。
    async function inviteToFirst(reader: Person) {
      const item = await scenario(reader);
      return { ...item, key: await item.send(item.first.sessionId) };
    }

    async function prepareReader() {
      const reader = await createMember('d-reader');
      const otherPerson = await inviteToFirst(reader);
      const paused = await inviteToFirst(reader);
      const deadline = await inviteToFirst(reader);
      const revoked = await inviteToFirst(reader);
      const multiple = await scenario(reader);
      const second = await multiple.addSession();
      const whole = await multiple.send();
      const original = await multiple.send(multiple.first.sessionId);
      const live = await multiple.send(second.sessionId);
      const qualification = await inviteToFirst(reader);
      const { id, get, appPath } = qualification;
      const set = await prisma.activityQualificationRuleSet.create({
        data: {
          activityId: id,
          version: 1,
          statusCode: 'draft',
          rules: {
            create: {
              ruleTypeCode: 'organization',
              enforcementCode: 'block',
              operator: 'in_subtree',
              valueJson: { organizationIds: [organizationId] },
              sortOrder: 1,
            },
          },
        },
      });
      await prisma.activityQualificationRuleSet.update({
        where: { id: set.id },
        data: { statusCode: 'active' },
      });
      const beforeMove = await get(appPath).expect(200);
      await transfer(reader);
      return {
        otherPerson,
        paused,
        deadline,
        revoked,
        multiple: { ...multiple, second, whole, original, live },
        qualification: { ...qualification, beforeMove },
      };
    }
    let invitations: Awaited<ReturnType<typeof prepareReader>>;
    beforeAll(async () => {
      invitations = await prepareReader();
    });

    it('发给指定本人不能让同部门的另一人打开、代接或者拿到材料', async () => {
      const { id, first, key, appPath, pcPath, post, get, facts } = invitations.otherPerson;
      const other = await createMember('d-uninvited');
      await transfer(other);
      await get(appPath).expect(200);
      const initial = await facts();
      for (const path of [appPath, pcPath, appPath + '/registration-insurance']) {
        expectBizError(await get(path, other), BizCode.ACTIVITY_NOT_FOUND);
      }
      const list = await get('/api/app/v1/activities', other)
        .query({ q: 'department-' + id, pageSize: 1 })
        .expect(200);
      expect(list.body.data).toMatchObject({ total: 0, items: [] });
      expectBizError(
        await post(
          '/api/app/v1/my/activity-invitations/' + key + '/accept',
          { operationKey: 'other-' + key, formVersion: null, answers: [], preferences: [first] },
          other,
        ),
        BizCode.ACTIVITY_INVITATION_NOT_FOUND,
      );
      expect(await facts()).toEqual(initial);
    });

    it('调出部门后仅可看活动，另设原部门报名条件仍拒绝，原邀请保留', async () => {
      const { first, get, appPath, key, accept, facts, beforeMove } = invitations.qualification;
      expect(beforeMove.body.data.qualification.resultCode).toBe('pass');
      expect((await get(appPath).expect(200)).body.data.qualification.resultCode).toBe('fail');
      const before = await facts();
      expectBizError(await accept(key, [first]), BizCode.ACTIVITY_QUALIFICATION_NOT_MET);
      expect(await facts()).toEqual(before);
    });

    it('调出部门后保险查询与接受使用同一本人，缺保险拒绝，补齐后可办', async () => {
      const { member, id, first, get, appPath, send, accept, facts, post } = await scenario();
      await prisma.activity.update({ where: { id }, data: { requiresInsurance: true } });
      const key = await send();
      await transfer(member);
      const insurance = async () => get(appPath + '/registration-insurance').expect(200);
      expect((await insurance()).body.data).toEqual({ required: true, eligible: false });
      const before = await facts();
      expectBizError(await accept(key, []), BizCode.ACTIVITY_POSITION_REQUIRED);
      expectBizError(await accept(key, [first]), BizCode.INSURANCE_REQUIRED);
      expect(await facts()).toEqual(before);
      const temporaryForm = await proofForm(id);
      const files = material({ id, member, post, appPath });
      expectBizError(await files.open(), BizCode.ACTIVITY_NOT_FOUND);
      expect((await files.state()).sessions).toHaveLength(0);
      await prisma.memberInsurance.create({
        data: {
          memberId: member.memberId,
          insurerName: '合成活动保险',
          policyNumber: 'INV-' + id,
          coverageStart: new Date('2099-01-01T00:00:00Z'),
          coverageEnd: new Date('2099-12-31T00:00:00Z'),
          reviewStatusCode: 'verified',
          reviewedByUserId: owner.userId,
          reviewedAt: new Date('2099-01-01T00:00:00Z'),
        },
      });
      expect((await insurance()).body.data).toEqual({ required: true, eligible: true });
      await files.start();
      await prisma.registrationFormVersion.update({
        where: { id: temporaryForm.id },
        data: { statusCode: 'retired', retiredAt: new Date() },
      });
      await accept(key, [first]).expect(201);
      await get(appPath).expect(200);
    });

    it.each(['paused', 'deadline', 'revoked', 'inactive'] as const)(
      '部门外接邀等待活动锁时变为 %s，拒绝首笔且不留报名',
      async (reason) => {
        const { member, id, first, key, accept, facts, directory, get, pcPath } =
          reason === 'inactive'
            ? await inviteToFirst(await createMember('d-inactive'))
            : invitations[reason];
        if (reason === 'inactive') await transfer(member);
        await directory(true);
        const before = await facts();
        const response = await duringCreationWait(
          prisma,
          { activityId: id },
          () => accept(key, [first]),
          async (tx) => {
            if (reason === 'inactive') {
              await tx.member.update({
                where: { id: member.memberId },
                data: { status: MemberStatus.INACTIVE },
              });
            } else if (reason === 'revoked') {
              await tx.activityInvitation.update({
                where: { id: key },
                data: { statusCode: 'revoked', revokedAt: new Date() },
              });
            } else {
              await tx.activity.update({
                where: { id },
                data:
                  reason === 'paused'
                    ? { registrationModeCode: 'paused' }
                    : { registrationDeadline: new Date(Date.now() - 1) },
              });
            }
          },
        );
        if (reason === 'revoked') {
          expectBizError(response, BizCode.ACTIVITY_INVITATION_STATUS_INVALID);
          const after = await facts();
          expect(after[0]).toMatchObject([{ id: key, statusCode: 'revoked' }]);
          expect(after.slice(1)).toEqual(before.slice(1));
          await directory(false);
        } else {
          if (reason === 'inactive') {
            expectBizError(response, BizCode.FORBIDDEN);
            expectBizError(await get(pcPath), BizCode.ACTIVITY_NOT_FOUND);
          } else {
            expectBizError(
              response,
              reason === 'paused'
                ? BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION
                : BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED,
            );
            await directory(true);
          }
          expect(await facts()).toEqual(before);
        }
      },
    );

    type Sample = Awaited<ReturnType<typeof scenario>>;
    type ProofSession = { id: string; token: string; formVersion: number };

    async function proofForm(activityId: string, version = 1) {
      return prisma.registrationFormVersion.create({
        data: {
          activityId,
          version,
          statusCode: 'active',
          workflowRevision: version,
          schemaHash: (version === 1 ? 'a' : 'b').repeat(64),
          activatedAt: new Date(),
          fields: {
            create: {
              fieldCode: 'proof',
              typeCode: 'file',
              label: '证明附件',
              required: true,
              sortOrder: 1,
              exportable: false,
              visibilityCode: 'self_only',
              dataClassCode: 'ordinary',
              retentionPolicyCode: 'activity_lifecycle',
              maskingPolicyCode: 'none',
              purposeCode: 'file_confirmation',
            },
          },
        },
      });
    }

    function material(sample: Pick<Sample, 'id' | 'member' | 'post' | 'appPath'>) {
      const { id, member, post, appPath } = sample;
      const route = appPath + '/registration-upload-sessions';
      const open = () => post(route, {});
      const start = async (version = 1) => {
        const session = (await open().expect(201)).body.data as ProofSession;
        expect(session.formVersion).toBe(version);
        return session;
      };
      const sendFile = (session: ProofSession, actor = member) =>
        request(httpServer(app))
          .post(route + '/' + session.id + '/files')
          .set('Authorization', actor.auth)
          .field('token', session.token)
          .attach('file', VALID_PNG_IMAGE, { filename: 'training.png', contentType: 'image/png' });
      const proof = (session: ProofSession) => ({
        formVersion: session.formVersion,
        answers: [{ fieldCode: 'proof', uploadSessionId: session.id }],
      });
      const state = async () => {
        const sessions = await prisma.registrationUploadSession.findMany({
          where: { activityId: id },
          orderBy: { id: 'asc' },
          select: {
            id: true,
            formVersionId: true,
            memberId: true,
            statusCode: true,
            consumedAt: true,
          },
        });
        const files = await prisma.attachment.findMany({
          where: {
            ownerType: 'registration-upload-session',
            ownerId: { in: sessions.map((s) => s.id) },
          },
          orderBy: { id: 'asc' },
          select: { id: true, ownerId: true },
        });
        return { sessions, files };
      };
      return { start, open, sendFile, proof, state };
    }

    async function fileCases(reader: Person) {
      // 每个活动独立。调动前由原负责人通过正式入口发出邀请，沿用同一账号和登录限制。
      const example = async (scope: 'whole' | 'position' | 'two' | 'single') => {
        const item = await scenario(reader);
        const { id, first, addSession, send } = item;
        const form = await proofForm(id);
        const second = scope === 'whole' || scope === 'two' ? await addSession() : null;
        const other =
          scope === 'position' ? await createSessionPosition(id, first.sessionId) : null;
        const key =
          scope === 'whole'
            ? await send()
            : await send(first.sessionId, scope === 'position' ? first.positionIds[0] : undefined);
        const next = second && scope === 'two' ? await send(second.sessionId) : null;
        return { ...item, ...material(item), form, second, other, key, next };
      };
      const whole = await example('whole');
      const fixed = await example('position');
      const early = await example('two');
      const late = await example('two');
      const replaced = await example('single');
      const queued = await example('single');
      const stopped = await example('single');
      const criteria = await example('single');
      const stale = await example('single');
      const repeat = await example('two');
      const rebind = await example('single');
      const beforeMove = await early.start();
      return {
        whole,
        fixed,
        early,
        late,
        replaced,
        queued,
        stopped,
        criteria,
        stale,
        repeat,
        rebind,
        beforeMove,
      };
    }

    describe('接邀报名表与同一份文件材料', () => {
      let files: Awaited<ReturnType<typeof fileCases>>;
      async function setupOriginal(file: boolean) {
        const item = await scenario();
        const { member, id, first, appPath, post, send } = item;
        const invitationId = await send(first.sessionId);
        const common = {
          exportable: false,
          required: true,
          visibilityCode: 'self_only',
          dataClassCode: 'ordinary',
          retentionPolicyCode: 'activity_lifecycle',
          maskingPolicyCode: 'none',
        };
        const form = await prisma.registrationFormVersion.create({
          data: {
            activityId: id,
            version: 1,
            statusCode: 'active',
            workflowRevision: 1,
            schemaHash: 'a'.repeat(64),
            activatedAt: new Date(),
            fields: {
              create: [
                {
                  ...common,
                  fieldCode: 'experience',
                  typeCode: 'short_text',
                  label: '相关经验',
                  sortOrder: 1,
                  minLength: 1,
                  maxLength: 100,
                  purposeCode: 'activity_specific_note',
                },
                ...(file
                  ? [
                      {
                        ...common,
                        fieldCode: 'proof',
                        typeCode: 'file',
                        label: '证明附件',
                        sortOrder: 2,
                        purposeCode: 'file_confirmation',
                      },
                    ]
                  : []),
              ],
            },
          },
        });
        const uploadPath = appPath + '/registration-upload-sessions';
        let valid: string | undefined;
        if (file) {
          // 在有独立资格时用 CI 隔离的本地文件目录完成一次合法上传。接邀只消费这份材料一次。
          await prisma.attachmentTypeConfig.create({
            data: {
              code: 'registration-upload-session',
              displayName: '报名会话附件',
              ownerTable: 'registration_upload_sessions',
              defaultMaxSizeBytes: 10 * 1024 * 1024,
              defaultMimeWhitelist: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
            },
          });
          const created = await post(uploadPath, {}).expect(201);
          const { id: session, token } = created.body.data as { id: string; token: string };
          await request(httpServer(app))
            .post(uploadPath + '/' + session + '/files')
            .set('Authorization', member.auth)
            .field('token', token)
            .attach('file', VALID_PNG_IMAGE, { filename: 'training.png', contentType: 'image/png' })
            .expect(200);
          valid = session;
        }
        if (file) files = await fileCases(member);
        await transfer(member);
        return { ...item, invitationId, form, valid, uploadPath };
      }
      let withProof: Awaited<ReturnType<typeof setupOriginal>>;
      beforeAll(async () => {
        withProof = await setupOriginal(true);
      });
      it.each([false, true])(
        '仅受邀可见，指定第一场岗不能自报任一场或两场，满额=%s',
        async (full) => {
          const item = await scenario(await publicApplicant());
          const {
            id,
            member,
            first,
            appPath,
            post,
            get,
            send,
            accept,
            apply,
            facts,
            addSession,
            directory,
          } = item;
          const second = await addSession();
          await oneSeat(id, first);
          await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${id} FOR UPDATE`;
            await app.get(ActivityCapacityBucketProjector).apply(tx, id);
          });
          if (full) await apply([second], owner).expect(201);
          await prisma.activityPosition.create({
            data: { activityId: id, name: '现场服务', attendanceRoleCode: 'member', capacity: 10 },
          });
          const key = await send(first.sessionId, first.positionIds[0]);
          await proofForm(id);
          await prisma.activity.update({ where: { id }, data: { visibilityCode: 'invitation' } });
          await directory(true);
          expect((await get(appPath).expect(200)).body.data.publicRegistrationOpen).toBe(false);
          expect((await get(appPath + '/positions').expect(200)).body.data).toMatchObject([
            { canRegister: false },
          ]);
          const available = await get('/api/app/v1/activities/available?pageSize=100').expect(200);
          expect(available.body.data.items).not.toContainEqual(expect.objectContaining({ id }));
          const { start, sendFile, proof, state, open } = material(item);
          const session = await start();
          await sendFile(session).expect(200);
          const reservations = () =>
            prisma.capacityReservation.findMany({
              where: { bucket: { activityId: id } },
              orderBy: { id: 'asc' },
              include: { bucket: true, identity: true },
            });
          const snapshot = async () => ({
            facts: await facts(),
            files: await state(),
            reservations: await reservations(),
            allocationAudits: await prisma.auditLog.count({
              where: { event: 'registration.review', success: true },
            }),
          });
          const before = await snapshot();
          expect(before.facts[6]).toHaveLength(5);
          expect(before.reservations).toHaveLength(full ? 3 : 0);
          const self = (preferences: SlotChoice[]) =>
            post(appPath + '/registrations', {
              operationKey: 'restricted-' + ++sequence,
              preferences,
              ...proof(session),
            });
          for (const choices of [[first], [second], [first, second]]) {
            expectBizError(await self(choices), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
            expect(await snapshot()).toEqual(before);
          }
          for (const choices of [[second], [first, second]]) {
            expectBizError(await accept(key, choices, proof(session)), BizCode.BAD_REQUEST);
            expect(await snapshot()).toEqual(before);
          }
          const submit = () => accept(key, [first], proof(session));
          const receipt = await submit().expect(201);
          const done = await snapshot();
          expect(done.facts[9]).toBe(1);
          expect(done.files.sessions).toMatchObject([{ id: session.id, statusCode: 'consumed' }]);
          expect(done.facts[3].find((r) => r.memberId === member.memberId)).toMatchObject({
            sessionId: first.sessionId,
            currentStatusCode: full ? 'waitlisted' : 'pass',
          });
          if (full) expect(done.reservations).toEqual(before.reservations);
          const target = full ? second : first;
          const holder = full ? owner : member;
          expect(done.reservations).toHaveLength(3);
          const slots = [
            ['activity_person', id],
            ['session_participation', target.sessionId],
            ['position_participation', target.positionIds[0]],
          ];
          for (const [reservationType, scopeId] of slots) {
            const row = done.reservations.find((r) => r.reservationType === reservationType);
            expect(row).toMatchObject({
              status: 'active',
              memberId: reservationType === 'activity_person' ? holder.memberId : null,
              activityId: reservationType === 'activity_person' ? id : null,
              bucket: { activityId: id, scopeId, scopeTypeCode: reservationType, occupied: 1 },
              identity: {
                activityId: id,
                memberId: holder.memberId,
                sessionId: target.sessionId,
                currentPositionId: target.positionIds[0],
              },
            });
          }
          expect(done.facts[6].filter((b) => b.occupied === 0)).toHaveLength(2);
          expect((await submit().expect(201)).body.data).toEqual(receipt.body.data);
          expectBizError(await open(), BizCode.ACTIVITY_NOT_FOUND);
          // 正式录取后原报名头已终态，仍优先拒绝改报。候补则继续核自报权限。
          expectBizError(
            await self([second]),
            full
              ? BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION
              : BizCode.ACTIVITY_REGISTRATION_STATUS_INVALID,
          );
          expect(await snapshot()).toEqual(done);
        },
      );

      it.each(['invitation_only', 'admin_only'])(
        '%s 分别在续传和交表时复核，文件只供合法接邀消费一次',
        async (registrationModeCode) => {
          const item = await scenario(await publicApplicant());
          const { id, first, appPath, post, send, accept, facts, directory } = item;
          await proofForm(id);
          const { open, start, sendFile, proof, state } = material(item);
          const waiting = await start();
          const uploaded = await start();
          await sendFile(uploaded).expect(200);
          const snapshot = async () => [
            await facts(),
            await state(),
            await prisma.capacityReservation.count(),
          ];
          const before = await snapshot();
          await prisma.activity.update({ where: { id }, data: { registrationModeCode } });
          await directory(true);
          expectBizError(await open(), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
          expectBizError(await sendFile(waiting), BizCode.ATTACHMENT_NOT_FOUND);
          const self = (session: ProofSession) =>
            post(appPath + '/registrations', {
              operationKey: 'self-' + session.id,
              preferences: [first],
              ...proof(session),
            });
          expectBizError(await self(uploaded), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
          expect(await snapshot()).toEqual(before);
          const key = await send(first.sessionId, first.positionIds[0]);
          await sendFile(waiting).expect(200);
          const invited = await snapshot();
          expectBizError(await self(waiting), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
          expect(await snapshot()).toEqual(invited);
          const submit = () => accept(key, [first], proof(waiting));
          const receipt = await submit().expect(201);
          expect((await facts())[9]).toBe(1);
          expect((await state()).sessions).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: waiting.id, statusCode: 'consumed' }),
              expect.objectContaining({ id: uploaded.id, consumedAt: null }),
            ]),
          );
          const done = await snapshot();
          expect((await submit().expect(201)).body.data).toEqual(receipt.body.data);
          expect(await snapshot()).toEqual(done);
        },
      );

      it.each([false, true])(
        '调出部门后继续校验原报名表和已有合法材料，必填附件=%s',
        async (file) => {
          const {
            member,
            id,
            first,
            appPath,
            get,
            post,
            accept,
            facts,
            invitationId,
            form,
            valid,
            uploadPath,
          } = file ? withProof : await setupOriginal(false);
          const detail = await get(appPath).expect(200);
          expect(detail.body.data.registrationForm.fields).toHaveLength(file ? 2 : 1);
          const before = await facts();
          if (file) {
            const opened = await post(uploadPath, {}).expect(201);
            expect(opened.body.data).toMatchObject({ formVersion: 1 });
            expect(opened.body.data.id).not.toBe(valid);
          } else expectBizError(await post(uploadPath, {}), BizCode.ACTIVITY_NOT_FOUND);
          const text = { fieldCode: 'experience', value: '合成训练记录' };
          const missing = await accept(invitationId, [first], {
            formVersion: 1,
            answers: file ? [text] : [],
          });
          expectBizError(missing, BizCode.REGISTRATION_FORM_ANSWER_INVALID);
          expect(await facts()).toEqual(before);
          const answers = [
            text,
            ...(valid ? [{ fieldCode: 'proof', uploadSessionId: valid }] : []),
          ];
          const submit = () => accept(invitationId, [first], { formVersion: 1, answers });
          const firstResult = await submit().expect(201);
          expect((await submit().expect(201)).body.data).toEqual(firstResult.body.data);
          const recorded = await prisma.registrationFormAnswer.findMany({
            where: {
              registrationRevision: {
                registration: { activityId: id, memberId: member.memberId },
                formVersionId: form.id,
              },
            },
            select: { valueText: true, attachmentId: true },
          });
          expect(recorded).toHaveLength(answers.length);
          expect(recorded).toContainEqual({ valueText: text.value, attachmentId: null });
          if (valid) {
            expect(recorded).toContainEqual({ valueText: null, attachmentId: expect.any(String) });
            expect(
              await prisma.registrationUploadSession.findUniqueOrThrow({ where: { id: valid } }),
            ).toMatchObject({ statusCode: 'consumed' });
          }
          const reopened = await get(appPath).expect(200);
          expect(JSON.stringify(reopened.body.data)).not.toContain(text.value);
          if (valid) expect(JSON.stringify(reopened.body.data)).not.toContain(valid);
        },
      );

      it('整活动上午和下午只收一份，重读不增加修订、附件、账或通知', async () => {
        const item = files.whole;
        const { id, member, key, first, second, start, sendFile, accept, proof, facts, state } =
          item;
        if (!second) throw new Error('missing second session');
        const opened = await start();
        const before = await state();
        expectBizError(await sendFile(opened, owner), BizCode.ATTACHMENT_NOT_FOUND);
        expect(await state()).toEqual(before);
        const received = await sendFile(opened).expect(200);
        expect((await sendFile(opened).expect(200)).body.data).toEqual(received.body.data);
        expect((await state()).files).toEqual([
          { id: received.body.data.attachmentId, ownerId: opened.id },
        ]);
        const submit = () => accept(key, [first, second], proof(opened));
        const receipt = await submit().expect(201);
        const done = await facts();
        expect(done[2]).toHaveLength(1);
        expect(done[3].map((i) => i.sessionId).sort()).toEqual(
          [first.sessionId, second.sessionId].sort(),
        );
        expect(done[9]).toBe(1);
        const answers = await prisma.registrationFormAnswer.findMany({
          where: {
            registrationRevision: { registration: { activityId: id, memberId: member.memberId } },
          },
          select: { id: true, attachmentId: true },
        });
        expect(answers).toEqual([
          { id: expect.any(String), attachmentId: received.body.data.attachmentId },
        ]);
        expect(
          await prisma.attachment.findUniqueOrThrow({
            where: { id: answers[0].attachmentId! },
            select: { ownerType: true, ownerId: true },
          }),
        ).toEqual({ ownerType: 'registration-form-answer', ownerId: answers[0].id });
        const bound = await state();
        expect(bound.files).toHaveLength(0);
        expect(bound.sessions).toMatchObject([
          { id: opened.id, statusCode: 'consumed', consumedAt: expect.any(Date) },
        ]);
        expect((await submit().expect(201)).body.data).toEqual(receipt.body.data);
        expectBizError(await item.open(), BizCode.ACTIVITY_NOT_FOUND);
        expectBizError(await sendFile(opened), BizCode.ATTACHMENT_NOT_FOUND);
        expect(await state()).toEqual(bound);
        expect(await facts()).toEqual(done);
      });

      it.each(['early', 'late'] as const)(
        '仅一份单场邀请仍能办理 %s，材料可续，正式申请不得借另一场或混选',
        async (which) => {
          const item = files[which];
          const { first, second, key, next, facts, state, start, sendFile, accept, proof } = item;
          if (!second || !next) throw new Error('missing second invitation');
          const [closed, oldSlot, live, slot] =
            which === 'early'
              ? ([key, first, next, second] as const)
              : ([next, second, key, first] as const);
          await prisma.activityInvitation.update({
            where: { id: closed },
            data: { expiresAt: new Date(Date.now() - 1) },
          });
          const fresh = await start();
          const opened = which === 'early' ? files.beforeMove : fresh;
          await sendFile(opened).expect(200);
          const bound = await state(),
            before = await facts();
          expectBizError(
            await accept(closed, [oldSlot], proof(opened)),
            BizCode.ACTIVITY_INVITATION_STATUS_INVALID,
          );
          expectBizError(await accept(live, [oldSlot], proof(opened)), BizCode.BAD_REQUEST);
          expectBizError(await accept(live, [slot, oldSlot], proof(opened)), BizCode.BAD_REQUEST);
          expect(await state()).toEqual(bound);
          expect(await facts()).toEqual(before);
          await accept(live, [slot], proof(opened)).expect(201);
          const after = await facts();
          expect(after[3]).toMatchObject([{ sessionId: slot.sessionId }]);
          expect(after[9]).toBe(1);
          expect((await state()).sessions.find((row) => row.id === opened.id)?.statusCode).toBe(
            'consumed',
          );
        },
      );

      it('本人受邀指定岗时拒绝换岗，已消费或另一场活动的材料不能另交', async () => {
        const { key, first, other, start, sendFile, proof, accept, state, facts } = files.fixed;
        if (!other) throw new Error('missing alternate position');
        const session = await start();
        await sendFile(session).expect(200);
        const before = await facts(),
          unbound = await state();
        expectBizError(
          await accept(key, [{ ...first, positionIds: [other.id] }], proof(session)),
          BizCode.BAD_REQUEST,
        );
        const second = files.stale;
        const crossBefore = await second.facts();
        const cross = () => second.accept(second.key, [second.first], proof(session));
        expectBizError(await cross(), BizCode.ATTACHMENT_NOT_FOUND);
        expect(await facts()).toEqual(before);
        expect(await second.facts()).toEqual(crossBefore);
        expect(await state()).toEqual(unbound);
        await accept(key, [first], proof(session)).expect(201);
        const consumed = await state(),
          done = await facts(),
          crossAfter = await second.facts();
        expectBizError(await cross(), BizCode.ATTACHMENT_NOT_FOUND);
        expect(await state()).toEqual(consumed);
        expect(await facts()).toEqual(done);
        expect(await second.facts()).toEqual(crossAfter);
      });

      it('表单换版，旧会话不能续传，旧材料不能跨版消费，新版可重新办理', async () => {
        const { id, key, first, form, start, sendFile, accept, proof, facts, state } =
          files.replaced;
        const opened = await start(),
          waiting = await start();
        await sendFile(opened).expect(200);
        const before = await facts(),
          unbound = await state();
        await prisma.registrationFormVersion.update({
          where: { id: form.id },
          data: { statusCode: 'retired', retiredAt: new Date() },
        });
        await proofForm(id, 2);
        expectBizError(await sendFile(waiting), BizCode.ATTACHMENT_NOT_FOUND);
        expectBizError(await sendFile(opened), BizCode.ATTACHMENT_NOT_FOUND);
        expectBizError(
          await accept(key, [first], proof(opened)),
          BizCode.REGISTRATION_FORM_VERSION_INVALID,
        );
        expectBizError(
          await accept(key, [first], { ...proof(opened), formVersion: 2 }),
          BizCode.ATTACHMENT_NOT_FOUND,
        );
        expect(await state()).toEqual(unbound);
        expect(await facts()).toEqual(before);
        const current = await start(2);
        await sendFile(current).expect(200);
        await accept(key, [first], proof(current)).expect(201);
        expect(
          (await state()).sessions.filter((s) => s.statusCode === 'consumed').map((s) => s.id),
        ).toEqual([current.id]);
      });

      it('等待创建活动锁时暂停，恢复后续传等锁时撤回，均不能新增材料', async () => {
        const { id, key, start, open, sendFile, state, facts } = files.queued;
        const initial = await state(),
          business = await facts();
        const denied = await duringCreationWait(prisma, { activityId: id }, open, async (tx) => {
          await tx.activity.update({ where: { id }, data: { registrationModeCode: 'paused' } });
        });
        expectBizError(denied, BizCode.ACTIVITY_NOT_FOUND);
        expect(await state()).toEqual(initial);
        expect(await facts()).toEqual(business);
        await prisma.activity.update({
          where: { id },
          data: { registrationModeCode: 'open_apply' },
        });
        const opened = await start();
        const waiting = await state();
        const revoked = await duringCreationWait(
          prisma,
          { activityId: id },
          () => sendFile(opened),
          async (tx) => {
            await tx.activityInvitation.update({
              where: { id: key },
              data: { statusCode: 'revoked', revokedAt: new Date() },
            });
          },
        );
        expectBizError(revoked, BizCode.ATTACHMENT_NOT_FOUND);
        expectBizError(await open(), BizCode.ACTIVITY_NOT_FOUND);
        expect(await state()).toEqual(waiting);
        expect((await facts()).slice(1)).toEqual(business.slice(1));
      });

      it('已上传后正式接邀等待时截止，原材料保持未消费、零登记', async () => {
        const { id, key, first, start, sendFile, proof, open, accept, state, facts } =
          files.stopped;
        const opened = await start();
        await sendFile(opened).expect(200);
        const waiting = await start();
        const before = await facts(),
          unbound = await state();
        const denied = await duringCreationWait(
          prisma,
          { activityId: id },
          () => accept(key, [first], proof(opened)),
          async (tx) => {
            await tx.activity.update({
              where: { id },
              data: { registrationDeadline: new Date(Date.now() - 1) },
            });
          },
        );
        expectBizError(denied, BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED);
        expectBizError(await sendFile(waiting), BizCode.ATTACHMENT_NOT_FOUND);
        expectBizError(await open(), BizCode.ACTIVITY_NOT_FOUND);
        expect(await state()).toEqual(unbound);
        expect(await facts()).toEqual(before);
      });

      it('同人同表再次接邀，原报名未退出不能代撤，退出后也不能复用已收材料', async () => {
        const {
          id,
          member,
          first,
          second,
          key,
          next,
          start,
          open,
          sendFile,
          proof,
          accept,
          state,
          facts,
        } = files.repeat;
        if (!second || !next) throw new Error('missing second invitation');
        const original = await start();
        const spare = await start();
        await sendFile(original).expect(200);
        const registration = await accept(key, [first], proof(original)).expect(201);
        const accepted = await facts(),
          bound = await state();
        expectBizError(await open(), BizCode.ACTIVITY_NOT_FOUND);
        expectBizError(await sendFile(spare), BizCode.ATTACHMENT_NOT_FOUND);
        expect(await state()).toEqual(bound);
        expect(await facts()).toEqual(accepted);
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${id} FOR UPDATE`;
          await app.get(ActivityCapacityBucketProjector).apply(tx, id);
        });
        await request(httpServer(app))
          .patch(
            '/api/app/v1/my/registrations/' +
              String(registration.body.data.registrationId) +
              '/cancel',
          )
          .set('Authorization', member.auth)
          .send({})
          .expect(200);
        const cancelled = await facts();
        expect(cancelled[1]).toMatchObject([{ statusCode: 'cancelled' }]);
        expectBizError(await accept(next, [second], proof(original)), BizCode.ATTACHMENT_NOT_FOUND);
        expect(await state()).toEqual(bound);
        expect(await facts()).toEqual(cancelled);
        const fresh = await start();
        expect(fresh.id).not.toBe(original.id);
        await sendFile(fresh).expect(200);
        expect((await state()).files).toMatchObject([{ ownerId: fresh.id }]);
      });

      it('等活动锁期间账号不再绑定，既有会话不再收件', async () => {
        const { member, id, start, sendFile, state, facts } = files.rebind;
        const session = await start();
        const before = await facts(),
          pending = await state();
        try {
          const response = await duringCreationWait(
            prisma,
            { activityId: id },
            () => sendFile(session),
            async (tx) => {
              await tx.user.update({ where: { id: member.userId }, data: { memberId: null } });
            },
          );
          expectBizError(response, BizCode.ATTACHMENT_NOT_FOUND);
          expect(await state()).toEqual(pending);
          expect(await facts()).toEqual(before);
        } finally {
          await prisma.user.update({
            where: { id: member.userId },
            data: { memberId: member.memberId },
          });
        }
      });

      it('新设组织资格不再通过，可看不表示能收材料', async () => {
        const { id, open, start, sendFile, state, facts, appPath, get } = files.criteria;
        const pending = await start();
        const before = await facts(),
          unbound = await state();
        const set = await prisma.activityQualificationRuleSet.create({
          data: {
            activityId: id,
            version: 1,
            statusCode: 'draft',
            rules: {
              create: {
                ruleTypeCode: 'organization',
                enforcementCode: 'block',
                operator: 'in_subtree',
                valueJson: { organizationIds: [organizationId] },
                sortOrder: 1,
              },
            },
          },
        });
        await prisma.activityQualificationRuleSet.update({
          where: { id: set.id },
          data: { statusCode: 'active' },
        });
        await get(appPath).expect(200);
        expectBizError(await open(), BizCode.ACTIVITY_NOT_FOUND);
        expectBizError(await sendFile(pending), BizCode.ATTACHMENT_NOT_FOUND);
        expect(await state()).toEqual(unbound);
        expect(await facts()).toEqual(before);
      });
    });

    async function oneSeat(id: string, slot: SlotChoice) {
      const positionId = slot.positionIds[0];
      await prisma.activity.update({ where: { id }, data: { capacity: 1 } });
      await prisma.activitySession.update({ where: { id: slot.sessionId }, data: { capacity: 1 } });
      await prisma.activitySessionPosition.update({
        where: { id: positionId },
        data: { capacity: 1 },
      });
      await prisma.activityCapacityBucket.createMany({
        data: [
          { activityId: id, scopeTypeCode: 'activity_person', scopeId: id, capacity: 1 },
          {
            activityId: id,
            scopeTypeCode: 'session_participation',
            scopeId: slot.sessionId,
            capacity: 1,
          },
          {
            activityId: id,
            scopeTypeCode: 'position_participation',
            scopeId: positionId,
            capacity: 1,
          },
        ],
      });
      await prisma.activityEvidenceState.create({ data: { activityId: id } });
    }

    it('有账空位或满额时均不能借旧开关写入报名或候补', async () => {
      const { id, first, apply, facts } = await scenario(await publicApplicant());
      await oneSeat(id, first);
      const setMode = async (registrationModeCode: string) =>
        prisma.activity.update({ where: { id }, data: { registrationModeCode } });
      for (const occupied of [0, 1]) {
        await setMode(occupied ? 'admin_only' : 'invitation_only');
        const before = await facts();
        expect(before[6].map((bucket) => bucket.occupied)).toEqual([occupied, occupied, occupied]);
        const reservations = await prisma.capacityReservation.count();
        expectBizError(await apply([first]), BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION);
        expect(await facts()).toEqual(before);
        expect(await prisma.capacityReservation.count()).toBe(reservations);
        if (!occupied) {
          await setMode('open_apply');
          await apply([first], owner).expect(201);
        }
      }
      await setMode('open_apply');
      await apply([first]).expect(201);
      expect(
        (await facts())[3].some((identity) => identity.currentStatusCode === 'waitlisted'),
      ).toBe(true);
    });

    it('邀请直录退出后按原申请顺序待审，拒绝队首才轮到第二人', async () => {
      const { id, first, member, send, accept, apply, managed } = await scenario(
        await publicInvitee(),
      );
      await oneSeat(id, first);
      const invite = await send(first.sessionId, first.positionIds[0]);
      const holder = await accept(invite, [first]).expect(201);
      const queue = async (applicant: Person) => {
        const result = await apply([first], applicant).expect(201);
        const read = () =>
          prisma.activityParticipationIdentity.findFirstOrThrow({
            where: { activityId: id, memberId: applicant.memberId, sessionId: first.sessionId },
          });
        const before = await read();
        expect(before).toMatchObject({
          registrationId: result.body.data.registrationId,
          currentStatusCode: 'waitlisted',
        });
        return { before, read };
      };
      const head = await queue(await publicApplicant());
      const next = await queue(await nextApplicant());
      await request(httpServer(app))
        .patch('/api/app/v1/my/registrations/' + holder.body.data.registrationId + '/cancel')
        .set('Authorization', member.auth)
        .send({ cancelReason: '开场前退出' })
        .expect(200);
      const pending = await head.read();
      expect(pending).toMatchObject({ id: head.before.id, currentStatusCode: 'pending' });
      expect(await next.read()).toEqual(next.before);
      const root = managed + '/registrations/' + pending.registrationId;
      const reject = () =>
        request(httpServer(app))
          .patch(root + '/sessions/' + first.sessionId + '/reject')
          .set('Authorization', owner.auth)
          .send({
            operationKey: 'reject-' + pending.id,
            participationIdentityId: pending.id,
            expectedIdentityRevision: pending.currentRevision,
            reviewNote: '合成拒绝轮转',
          })
          .expect(200);
      const decision = await reject();
      expect((await reject()).body.data).toEqual(decision.body.data);
      expect((await head.read()).currentStatusCode).toBe('rejected');
      expect(await next.read()).toMatchObject({
        id: next.before.id,
        registrationId: next.before.registrationId,
        currentRevision: next.before.currentRevision + 1,
        currentStatusCode: 'pending',
        populationIncluded: false,
        capacityReservationId: null,
      });
      expect(
        await prisma.capacityReservation.count({
          where: { bucket: { activityId: id }, status: 'active' },
        }),
      ).toBe(0);
      expect(
        await prisma.notificationOutboxIntent.count({
          where: {
            aggregateId: next.before.registrationId,
            eventKey: { startsWith: 'waitlist-promote:' },
          },
        }),
      ).toBe(1);
    });

    it('同一名额的两个受邀人，候补转录不另起报名，也不借已退出者续权', async () => {
      const { id, member, first, send, post, get, accept, appPath, mine } = await scenario();
      const holder = await createMember('d-holder');
      await oneSeat(id, first);
      const invitation = await send(first.sessionId, first.positionIds[0]);
      const held = await post(
        '/api/app/v1/my/managed-activities/' + id + '/invitations',
        {
          memberId: holder.memberId,
          sessionId: first.sessionId,
          expiresAt: '2099-10-02T00:00:00.000Z',
        },
        owner,
      ).expect(201);
      const heldId = held.body.data.invitationId as string;
      await transfer(holder);
      await transfer(member);
      const firstIn = await post(
        '/api/app/v1/my/activity-invitations/' + heldId + '/accept',
        {
          operationKey: 'take-' + heldId,
          formVersion: null,
          answers: [],
          preferences: [first],
        },
        holder,
      ).expect(201);
      await get(appPath, holder).expect(200);
      // 满额可候补。先对同一张邀请验证能申请文件，再按原无表单命令验证候补和递补。
      const temporaryForm = await proofForm(id);
      await material({ id, member, post, appPath }).start();
      await prisma.registrationFormVersion.update({
        where: { id: temporaryForm.id },
        data: { statusCode: 'retired', retiredAt: new Date() },
      });
      const secondIn = await accept(invitation, [first]).expect(201);
      const identity = () =>
        prisma.activityParticipationIdentity.findFirstOrThrow({
          where: { activityId: id, memberId: member.memberId },
          include: { revisions: { orderBy: { revision: 'asc' } } },
        });
      const queued = await identity();
      expect(queued.revisions.map((r) => [r.statusCode, r.requestKey])).toEqual([
        ['pending', 'accept-' + invitation],
        ['waitlisted', 'accept-' + invitation],
      ]);
      await mine('waitlisted');
      await get(appPath).expect(200);
      await request(httpServer(app))
        .patch(
          '/api/app/v1/my/registrations/' + String(firstIn.body.data.registrationId) + '/cancel',
        )
        .set('Authorization', holder.auth)
        .send({})
        .expect(200);
      expectBizError(await get(appPath, holder), BizCode.ACTIVITY_NOT_FOUND);
      const pending = await identity();
      expect(pending).toMatchObject({
        id: queued.id,
        registrationId: secondIn.body.data.registrationId,
        currentStatusCode: 'pending',
        currentRevision: queued.currentRevision + 1,
        capacityReservationId: null,
        currentPositionId: null,
        populationIncluded: false,
      });
      expect(
        await prisma.capacityReservation.count({
          where: { bucket: { activityId: id }, status: 'active' },
        }),
      ).toBe(0);
      expect(pending.revisions.map((r) => [r.statusCode, r.requestKey, r.requestHash])).toEqual(
        ['pending', 'waitlisted', 'pending'].map((status) => [
          status,
          'accept-' + invitation,
          queued.revisions[0].requestHash,
        ]),
      );
      await mine('pending');
      await get(appPath).expect(200);
      const root = '/api/app/v1/my/managed-activities/' + id + '/registrations';
      const review = await get(root + '?reviewPendingOnly=true', owner).expect(200);
      expect(review.body.data.items).toMatchObject([
        {
          registrationId: pending.registrationId,
          statusCode: 'pending',
          reviewTargets: [
            {
              sessionId: first.sessionId,
              participationIdentityId: queued.id,
              identityRevision: pending.currentRevision,
            },
          ],
        },
      ]);
      const [target] = review.body.data.items[0].reviewTargets;
      await request(httpServer(app))
        .patch(root + '/' + pending.registrationId + '/sessions/' + first.sessionId + '/approve')
        .set('Authorization', owner.auth)
        .send({
          operationKey: 'approve-' + queued.id,
          participationIdentityId: target.participationIdentityId,
          expectedIdentityRevision: target.identityRevision,
          reviewNote: '审核候补受邀人',
        })
        .expect(200);
      expect(await identity()).toMatchObject({
        id: queued.id,
        currentStatusCode: 'pass',
        registrationId: secondIn.body.data.registrationId,
      });
      await mine('pass');
      await get(appPath).expect(200);
    });

    it.each(['pending', 'waitlisted'])(
      '调出后再接邀不能代撤、重排原 %s 或更改初始岗位',
      async (status) => {
        const { member, id, first, addSession, apply, send, accept, mine, facts, get, appPath } =
          await scenario();
        if (status === 'waitlisted') {
          await oneSeat(id, first);
          await apply([first], await createMember('d-first')).expect(201);
        }
        await apply([first]).expect(201);
        const second = await addSession();
        const invite = await send();
        await transfer(member);
        const before = await facts();
        const lists = await mine(status);
        for (const choices of [[first], [second], [first, second]]) {
          const result = await accept(invite, choices);
          expectBizError(result, BizCode.ACTIVITY_REGISTRATION_ALREADY_EXISTS);
          expect(await facts()).toEqual(before);
        }
        expect(await mine(status)).toEqual(lists);
        const detail = await get(appPath).expect(200);
        expect(detail.body.data.myInvitations).toMatchObject([
          { invitationId: invite, status: 'pending' },
        ]);
      },
    );

    it.each([true, false])(
      '原有权限者整场接邀，保留 S1=%s，退出新增 S2 后旧场不能续权',
      async (keep) => {
        const { member, id, first, addSession, apply, send, accept, directory, get, appPath } =
          await scenario();
        const second = await addSession();
        await apply([first]).expect(201);
        const invite = await send();
        await accept(invite, keep ? [first, second] : [second]).expect(201);
        const choices = await prisma.activityParticipationRevision.findMany({
          where: { identity: { activityId: id }, requestKey: 'accept-' + invite },
          select: { identity: { select: { sessionId: true } }, statusCode: true },
        });
        expect(choices).toHaveLength(2);
        expect(choices).toEqual(
          expect.arrayContaining([
            {
              identity: { sessionId: first.sessionId },
              statusCode: keep ? 'pending' : 'cancelled',
            },
            { identity: { sessionId: second.sessionId }, statusCode: 'pending' },
          ]),
        );
        await transfer(member);
        await directory(true);
        expect((await get(appPath).expect(200)).body.data.sessions).toMatchObject([
          { id: second.sessionId },
        ]);
        const back = await prisma.memberOrganizationMembership.create({
          data: { memberId: member.memberId, organizationId, membershipType: 'SECONDARY' },
        });
        await apply([first]).expect(201);
        await prisma.memberOrganizationMembership.update({
          where: { id: back.id },
          data: { status: 'ENDED', endedAt: new Date() },
        });
        await directory(false);
        expectBizError(await get(appPath), BizCode.ACTIVITY_NOT_FOUND);
      },
    );

    it('撤销一张、过期一张，仅保留尚有效的本人邀请，不可借它接受原邀请', async () => {
      const {
        appPath,
        managed,
        first,
        directory,
        get,
        post,
        accept,
        facts,
        second,
        whole,
        original,
        live,
      } = invitations.multiple;
      await post(
        managed + '/invitations/' + whole + '/revoke',
        { reason: '合成撤回' },
        owner,
      ).expect(200);
      await prisma.activityInvitation.update({
        where: { id: original },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await directory(true);
      const detail = await get(appPath).expect(200);
      expect(detail.body.data.sessions).toMatchObject([{ id: second.sessionId }]);
      const unchanged = await facts();
      for (const key of [whole, original])
        expectBizError(await accept(key, [first]), BizCode.ACTIVITY_INVITATION_STATUS_INVALID);
      expectBizError(await accept(live, [first]), BizCode.BAD_REQUEST);
      expect(await facts()).toEqual(unchanged);
      await post('/api/app/v1/my/activity-invitations/' + live + '/decline', {
        operationKey: 'decline-' + live,
      }).expect(200);
      await directory(false);
      expectBizError(await get(appPath), BizCode.ACTIVITY_NOT_FOUND);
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
