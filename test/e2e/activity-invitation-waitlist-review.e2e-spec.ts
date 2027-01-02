import type { INestApplication } from '@nestjs/common';
import { BindingScopeType, BindingStatus, MemberStatus, PrincipalType, Role } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../../src/database/prisma.service';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

jest.setTimeout(120_000);

describe('受邀直录退出后的逐场审核', () => {
  let app: INestApplication;
  let appB: INestApplication;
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
    appB = await createTestApp();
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
    await appB.close();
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

  type SlotChoice = { sessionId: string; positionIds: string[] };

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

  type Person = Awaited<ReturnType<typeof createMember>>;

  async function contest(parallel: boolean) {
    const owner = await createMember('owner');
    const { id: activityId } = await createPublishedActivity('department');
    await grantManagedRegistrationAccess(activityId, owner);
    await prisma.activity.update({
      where: { id: activityId },
      data: {
        registrationModeCode: 'open_apply',
        isPublicRegistration: true,
        publishedBy: owner.userId,
      },
    });
    const { id: sessionId } = await createSession(activityId);
    const { id: positionId } = await createSessionPosition(activityId, sessionId);
    const slot = { sessionId, positionIds: [positionId] };
    await oneSeat(activityId, slot);
    const managed = '/api/app/v1/my/managed-activities/' + activityId;

    async function invite(person: Person) {
      const { memberId, auth } = person;
      const sent = await request(httpServer(app))
        .post(managed + '/invitations')
        .set('Authorization', owner.auth)
        .send({ memberId, sessionId, positionId, expiresAt: '2099-10-02T00:00:00.000Z' })
        .expect(201);
      const invitationId = sent.body.data.invitationId as string;
      const operationKey = 'accept-' + invitationId;
      const accept = (instance: INestApplication) =>
        request(httpServer(instance))
          .post('/api/app/v1/my/activity-invitations/' + invitationId + '/accept')
          .set('Authorization', auth)
          .send({ operationKey, formVersion: null, answers: [], preferences: [slot] })
          .expect(201);
      const read = async () => {
        const rows = await prisma.activityParticipationIdentity.findMany({
          where: { activityId, memberId, sessionId },
          include: { revisions: { orderBy: { revision: 'asc' } } },
        });
        expect(rows).toHaveLength(1);
        return rows[0];
      };
      const mine = async (statusCode: string) => {
        const list = await request(httpServer(app))
          .get('/api/app/v1/my/registrations')
          .set('Authorization', auth)
          .expect(200);
        expect(list.body.data.items).toMatchObject([{ activityId, statusCode }]);
      };
      return { memberId, auth, invitationId, operationKey, accept, read, mine };
    }

    async function capacity(identityId?: string) {
      const buckets = await prisma.activityCapacityBucket.findMany({
        where: { activityId },
        include: { reservations: { where: { status: 'active' } } },
      });
      expect(buckets.map((b) => b.scopeId).sort()).toEqual(
        [activityId, sessionId, positionId].sort(),
      );
      for (const bucket of buckets) {
        expect(bucket).toMatchObject({ capacity: 1, occupied: identityId ? 1 : 0 });
        expect(bucket.reservations.map((r) => r.identityId)).toEqual(
          identityId ? [identityId] : [],
        );
      }
    }

    const intents = (aggregateId: string, prefix: string) =>
      prisma.notificationOutboxIntent.findMany({
        where: { aggregateId, eventKey: { startsWith: prefix } },
        select: { eventKey: true, destinationRef: true, payload: true },
      });
    const a = await invite(await createMember('a'));
    const b = await invite(await createMember('b'));
    await capacity();
    const receipts = parallel
      ? await Promise.all([a.accept(app), b.accept(appB)])
      : [await a.accept(app), await b.accept(app)];
    const pair = [a, b];
    const states = await Promise.all(pair.map((p) => p.read()));
    const statuses = states.map((s) => s.currentStatusCode);
    expect(parallel ? [...statuses].sort() : statuses).toEqual(['pass', 'waitlisted']);
    for (const [i, p] of pair.entries()) {
      expect(states[i].registrationId).toBe(receipts[i].body.data.registrationId);
      expect(
        await prisma.activityInvitation.findUnique({ where: { id: p.invitationId } }),
      ).toMatchObject({
        memberId: p.memberId,
        statusCode: 'accepted',
        operationKey: p.operationKey,
      });
      const receipt = receipts[i].body.data;
      expect(
        await prisma.activityRegistrationRevision.findMany({
          where: { registrationId: states[i].registrationId },
          select: { id: true, sourceCode: true, requestKey: true },
        }),
      ).toEqual([
        {
          id: receipt.registrationRevisionId,
          sourceCode: 'invitation',
          requestKey: p.operationKey,
        },
      ]);
      expect(await intents(states[i].registrationId, 'allocation-outcome:')).toMatchObject([
        {
          destinationRef: p.memberId,
          payload: { title: expect.stringContaining(statuses[i] === 'pass' ? '已通过' : '候补') },
        },
      ]);
      await p.mine(statuses[i]);
    }
    const win = statuses.indexOf('pass');
    const lose = 1 - win;
    const holder = pair[win];
    const next = pair[lose];
    const queued = states[lose];
    const rid = queued.registrationId;
    const holderId = states[win].registrationId;
    expect(holderId).not.toBe(rid);
    expect(queued.revisions.map((r) => [r.statusCode, r.requestKey])).toEqual([
      ['pending', next.operationKey],
      ['waitlisted', next.operationKey],
    ]);
    await capacity(states[win].id);
    if (parallel) return;

    const original = () =>
      prisma.activityRegistrationRevision.findMany({
        where: { registrationId: rid },
        orderBy: { id: 'asc' },
      });
    const submitted = await original();
    // 同键同体重放只比原接邀回执。当前状态另读。
    expect((await next.accept(appB)).body.data).toEqual(receipts[lose].body.data);
    expect(await next.read()).toEqual(queued);
    expect(await original()).toEqual(submitted);
    expect(await intents(rid, 'allocation-outcome:')).toHaveLength(1);
    await capacity(states[win].id);
    await request(httpServer(app))
      .patch('/api/app/v1/my/registrations/' + holderId + '/cancel')
      .set('Authorization', holder.auth)
      .send({ cancelReason: '合成开场前退出' })
      .expect(200);
    expect(await holder.read()).toMatchObject({ currentStatusCode: 'cancelled' });
    const pending = await next.read();
    expect(pending).toMatchObject({
      id: queued.id,
      registrationId: rid,
      currentRevision: queued.currentRevision + 1,
      currentStatusCode: 'pending',
      populationIncluded: false,
      capacityReservationId: null,
      currentPositionId: null,
    });
    expect(pending.revisions.map((r) => r.statusCode)).toEqual([
      'pending',
      'waitlisted',
      'pending',
    ]);
    await next.mine('pending');
    await capacity();
    expect(await intents(holderId, 'registration-cancel:')).toMatchObject([
      { destinationRef: owner.memberId },
    ]);
    expect(await intents(rid, 'waitlist-promote:')).toMatchObject([
      { destinationRef: next.memberId, payload: { body: expect.stringContaining('待审核') } },
    ]);
    expect(await intents(rid, 'registration-session-review:')).toEqual([]);
    expect(await intents(rid, 'allocation-promotion:')).toEqual([]);

    const late = await invite(await createMember('late'));
    const lateReceipt = await late.accept(app);
    const tail = await late.read();
    expect(tail).toMatchObject({
      registrationId: lateReceipt.body.data.registrationId,
      currentStatusCode: 'waitlisted',
      populationIncluded: false,
      capacityReservationId: null,
    });
    await late.mine('waitlisted');
    expect(await next.read()).toEqual(pending);
    await capacity();

    const approve = (instance: INestApplication) =>
      request(httpServer(instance))
        .patch(managed + '/registrations/' + rid + '/sessions/' + sessionId + '/approve')
        .set('Authorization', owner.auth)
        .send({
          operationKey: 'approve-' + pending.id,
          participationIdentityId: pending.id,
          expectedIdentityRevision: pending.currentRevision,
          reviewNote: '合成逐场审核',
        })
        .expect(200);
    const result = await approve(app);
    expect(result.body.data).toMatchObject({
      registrationId: rid,
      sessionId,
      participationIdentityId: queued.id,
      identityRevision: pending.currentRevision + 1,
      statusCode: 'pass',
    });
    const passed = await next.read();
    expect(passed).toMatchObject({
      id: queued.id,
      registrationId: rid,
      currentRevision: pending.currentRevision + 1,
      currentStatusCode: 'pass',
      currentPositionId: positionId,
      populationIncluded: true,
      capacityReservationId: expect.any(String),
    });
    await capacity(queued.id);
    expect((await approve(appB)).body.data).toEqual(result.body.data);
    expect(await next.read()).toEqual(passed);
    expect(await original()).toEqual(submitted);
    expect(await intents(rid, 'allocation-promotion:')).toEqual([]);
    await next.mine('pass');
    await capacity(queued.id);
    expect((await late.read()).currentStatusCode).toBe('waitlisted');
    expect(await intents(tail.registrationId, 'registration-session-review:')).toEqual([]);
    expect(await intents(rid, 'waitlist-promote:')).toHaveLength(1);
    expect(await intents(rid, 'registration-session-review:')).toMatchObject([
      {
        eventKey: 'registration-session-review:' + queued.id + ':' + passed.currentRevision,
        destinationRef: next.memberId,
        payload: { title: expect.stringContaining('已通过') },
      },
    ]);
  }

  it('顺次接邀，直录者开场前退出，队首先审再占位，第三邀不插队', () => contest(false));
  it('双池同时接邀只录一人，另一人候补，胜者不限', () => contest(true));

  it('开场后负责人取消受邀直录只释放名额，候补保持原状', async () => {
    const owner = await createMember('started-owner');
    const { id: activityId } = await createPublishedActivity('department');
    await grantManagedRegistrationAccess(activityId, owner);
    await prisma.activity.update({
      where: { id: activityId },
      data: {
        registrationModeCode: 'open_apply',
        isPublicRegistration: true,
        publishedBy: owner.userId,
      },
    });
    const { id: sessionId } = await createSession(activityId);
    const { id: positionId } = await createSessionPosition(activityId, sessionId);
    await oneSeat(activityId, { sessionId, positionIds: [positionId] });
    const managed = '/api/app/v1/my/managed-activities/' + activityId;
    const invite = async (person: Person) => {
      const sent = await request(httpServer(app))
        .post(managed + '/invitations')
        .set('Authorization', owner.auth)
        .send({
          memberId: person.memberId,
          sessionId,
          positionId,
          expiresAt: '2099-10-02T00:00:00.000Z',
        })
        .expect(201);
      const invitationId = sent.body.data.invitationId as string;
      const accepted = await request(httpServer(app))
        .post('/api/app/v1/my/activity-invitations/' + invitationId + '/accept')
        .set('Authorization', person.auth)
        .send({
          operationKey: 'accept-' + invitationId,
          formVersion: null,
          answers: [],
          preferences: [{ sessionId, positionIds: [positionId] }],
        })
        .expect(201);
      return { person, registrationId: accepted.body.data.registrationId as string };
    };
    const holder = await invite(await createMember('started-holder'));
    const next = await invite(await createMember('started-next'));
    await prisma.activity.update({
      where: { id: activityId },
      data: { startAt: new Date(Date.now() - 60_000) },
    });
    await prisma.activitySession.update({
      where: { id: sessionId },
      data: { startAt: new Date(Date.now() - 60_000) },
    });
    await request(httpServer(app))
      .patch(managed + '/registrations/' + holder.registrationId + '/cancel')
      .set('Authorization', owner.auth)
      .send({ cancelReason: '合成开场后退出' })
      .expect(200);
    const rows = await prisma.activityParticipationIdentity.findMany({
      where: { activityId, memberId: { in: [holder.person.memberId, next.person.memberId] } },
      select: {
        memberId: true,
        currentStatusCode: true,
        capacityReservationId: true,
        populationIncluded: true,
      },
    });
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.memberId === holder.person.memberId)).toMatchObject({
      currentStatusCode: 'cancelled',
      capacityReservationId: null,
      populationIncluded: false,
    });
    expect(rows.find((row) => row.memberId === next.person.memberId)).toMatchObject({
      currentStatusCode: 'waitlisted',
      capacityReservationId: null,
      populationIncluded: false,
    });
    for (const bucket of await prisma.activityCapacityBucket.findMany({
      where: { activityId },
      select: { scopeId: true, occupied: true, reservations: { where: { status: 'active' } } },
    })) {
      expect(bucket).toMatchObject({ occupied: 0 });
      expect(bucket.reservations).toEqual([]);
    }
    expect(
      await prisma.notificationOutboxIntent.count({
        where: {
          aggregateId: next.registrationId,
          eventKey: { startsWith: 'waitlist-promote:' },
        },
      }),
    ).toBe(0);
    expect(
      await prisma.notificationOutboxIntent.count({
        where: {
          aggregateId: next.registrationId,
          eventKey: { startsWith: 'registration-session-review:' },
        },
      }),
    ).toBe(0);
  });
});
