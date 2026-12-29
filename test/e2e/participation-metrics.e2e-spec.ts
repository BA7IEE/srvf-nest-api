import { seedParticipationLedger } from '../fixtures/participation-ledger.fixture';
import {
  seedClosedSegment,
  seedParticipationIdentity,
} from '../fixtures/registration-participation.fixture';
import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// 审计刀 5 F1–F4：三条核心口径锁 + admin/App scope 边界。
describe('participation metrics F1-F4', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let superAdminAuth: string;
  let bareUserAuth: string;
  let memberUserAuth: string;
  let activityId: string;
  let draftActivityId: string;
  let memberAId: string;
  let memberBId: string;
  let memberDId: string;

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    const superAdmin = await createTestUser(app, {
      username: 'pmx-super-admin',
      role: Role.SUPER_ADMIN,
    });
    await createTestUser(app, { username: 'pmx-bare-user', role: Role.USER });

    const org = await prisma.organization.create({
      data: { name: 'PMX Org', nodeTypeCode: 'team' },
      select: { id: true },
    });
    const members = await Promise.all(
      [
        ['pmx-a', 'Pending Evidence'],
        ['pmx-b', 'No Show'],
        ['pmx-c', 'Temporary'],
        ['pmx-d', 'Approved Participant'],
        ['pmx-e', 'Pending Registration'],
        ['pmx-f', 'Rejected Registration'],
        ['pmx-g', 'Cancelled Registration'],
        ['pmx-h', 'Waitlisted Registration'],
      ].map(([memberNo, realName]) =>
        prisma.member.create({
          data: { memberNo, ...memberIdentityData(realName) },
          select: { id: true, memberNo: true },
        }),
      ),
    );
    [memberAId, memberBId, , memberDId] = members.map((member) => member.id);

    const memberUser = await createTestUser(app, {
      username: 'pmx-member-user',
      role: Role.USER,
    });
    await prisma.user.update({
      where: { id: memberUser.id },
      data: { memberId: memberDId },
    });

    const activity = await prisma.activity.create({
      data: {
        title: 'PMX Completed Activity',
        activityTypeCode: 'pmx-type',
        organizationId: org.id,
        startAt: new Date('2026-07-10T01:00:00.000Z'),
        endAt: new Date('2026-07-10T09:00:00.000Z'),
        location: 'PMX',
        statusCode: 'completed',
      },
      select: { id: true },
    });
    activityId = activity.id;
    const author = await prisma.member.create({
      data: { memberNo: 'pmx-owner', ...memberIdentityData('PMXOwner') },
    });
    await prisma.user.update({ where: { id: superAdmin.id }, data: { memberId: author.id } });
    draftActivityId = (
      await prisma.activity.create({
        data: {
          title: 'PMX Draft Activity',
          initiatorMemberId: author.id,
          activityTypeCode: 'pmx-type',
          organizationId: org.id,
          startAt: new Date('2099-08-10T01:00:00.000Z'),
          endAt: new Date('2099-08-10T09:00:00.000Z'),
          location: 'PMX',
          statusCode: 'draft',
        },
        select: { id: true },
      })
    ).id;

    await prisma.activityRegistration.createMany({
      data: [
        { activityId, memberId: memberAId, statusCode: 'pass' },
        { activityId, memberId: memberBId, statusCode: 'pass' },
        { activityId, memberId: memberDId, statusCode: 'pass' },
        { activityId, memberId: members[4].id, statusCode: 'pending' },
        { activityId, memberId: members[5].id, statusCode: 'reject' },
        { activityId, memberId: members[6].id, statusCode: 'cancelled' },
        { activityId, memberId: members[7].id, statusCode: 'waitlisted' },
      ],
    });
    const startsAt = new Date('2026-07-10T01:00:00.000Z');
    const temporaryMemberId = members[2].id;
    await seedParticipationLedger(prisma, {
      activityId,
      actorUserId: superAdmin.id,
      rows: [
        { memberId: temporaryMemberId, date: startsAt, hours: '1.5', points: '0.5' },
        { memberId: memberDId, date: startsAt, hours: '2.5', points: '2' },
        {
          memberId: memberDId,
          date: new Date('2026-07-11T01:00:00.000Z'),
          hours: '3',
          points: '2',
          credited: '1',
        },
      ],
    });
    for (const [memberId, hours] of [
      [temporaryMemberId, 1.5],
      [memberDId, 5.5],
    ] as const) {
      const identity = await prisma.activityParticipationIdentity.findFirstOrThrow({
        where: { activityId, memberId },
      });
      await seedClosedSegment(prisma, identity, superAdmin.id, startsAt, hours, 'committed');
      if (memberId === temporaryMemberId) {
        // A historical source retains its anchor even when there is no live registration.
        await prisma.activityRegistration.update({
          where: { id: identity.registrationId },
          data: { deletedAt: startsAt },
        });
      }
    }
    const pendingRegistration = await prisma.activityRegistration.findFirstOrThrow({
      where: { activityId, memberId: memberAId },
    });
    const pendingIdentity = await seedParticipationIdentity(
      prisma,
      pendingRegistration.id,
      startsAt,
    );
    await seedClosedSegment(prisma, pendingIdentity, superAdmin.id, startsAt, 6, 'draft');

    superAdminAuth = (await loginAs(app, 'pmx-super-admin')).authHeader;
    bareUserAuth = (await loginAs(app, 'pmx-bare-user')).authHeader;
    memberUserAuth = (await loginAs(app, 'pmx-member-user')).authHeader;
  });

  afterAll(async () => {
    await app.close();
  });

  it('F1: 草稿服务段算到场；工时只读 committed 账本', async () => {
    const res = await request(httpServer(app))
      .get(`/api/admin/v1/activities/${activityId}/reconciliation`)
      .set('Authorization', superAdminAuth);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      passRegistrationCount: 3,
      attendedCount: 2,
      noShowCount: 1,
    });
    const pendingEvidence = res.body.data.registeredParticipants.find(
      (item: { memberId: string }) => item.memberId === memberAId,
    );
    expect(pendingEvidence).toMatchObject({
      outcome: 'attended',
      recordCount: 1,
      approvedRecordCount: 0,
      totalServiceHours: '0',
    });
    const noShow = res.body.data.registeredParticipants.find(
      (item: { memberId: string }) => item.memberId === memberBId,
    );
    expect(noShow).toMatchObject({ outcome: 'no-show', recordCount: 0 });
    expect(res.body.data.temporaryParticipants).toHaveLength(1);
    expect(res.body.data.temporaryParticipants[0]).toMatchObject({
      outcome: 'temporary',
      recordCount: 1,
      totalServiceHours: '1.5',
    });
  });

  it('F1 boundary: 非 completed 复用 ACTIVITY_STATUS_INVALID(409)', async () => {
    const res = await request(httpServer(app))
      .get(`/api/admin/v1/activities/${draftActivityId}/reconciliation`)
      .set('Authorization', superAdminAuth);
    expectBizError(res, BizCode.ACTIVITY_STATUS_INVALID);
  });

  it('F1/F2 authz: 两项读权限任一缺失即 30100；未登录 40100', async () => {
    const denied = await request(httpServer(app))
      .get(`/api/admin/v1/activities/${activityId}/participation-summary`)
      .set('Authorization', bareUserAuth);
    expectBizError(denied, BizCode.RBAC_FORBIDDEN);

    const unauthenticated = await request(httpServer(app)).get(
      `/api/admin/v1/activities/${activityId}/reconciliation`,
    );
    expectBizError(unauthenticated, BizCode.UNAUTHORIZED);
  });

  it('F2: 报名/实到/到场率正确，时长贡献与直方图只计 committed 账本', async () => {
    const res = await request(httpServer(app))
      .get(`/api/admin/v1/activities/${activityId}/participation-summary`)
      .set('Authorization', superAdminAuth);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      activityId,
      activityStatusCode: 'completed',
      registrationCounts: {
        total: 7,
        pending: 1,
        pass: 3,
        reject: 1,
        cancelled: 1,
        waitlisted: 1,
      },
      attendeeCount: 3,
      registeredAttendeeCount: 2,
      temporaryAttendeeCount: 1,
      noShowCount: 1,
      attendanceRate: 0.6667,
      totalServiceHours: '7',
      totalContributionPoints: '3.5',
      durationHistogram: {
        under2Hours: 1,
        from2To4Hours: 0,
        from4To8Hours: 1,
        atLeast8Hours: 0,
      },
      feedback: { count: 0, avgRating: null },
    });
    const counts = res.body.data.registrationCounts as Record<string, number>;
    expect(
      counts.pending + counts.pass + counts.reject + counts.cancelled + counts.waitlisted,
    ).toBe(counts.total);
  });

  it('F3: 个人累计 committed-only，贡献值与既有 contribution-summary 严格等值', async () => {
    const [participation, contribution] = await Promise.all([
      request(httpServer(app))
        .get(`/api/admin/v1/members/${memberDId}/participation-summary`)
        .set('Authorization', superAdminAuth),
      request(httpServer(app))
        .get(`/api/admin/v1/members/${memberDId}/contribution-summary`)
        .set('Authorization', superAdminAuth),
    ]);

    expect(participation.status).toBe(200);
    expect(participation.body.data).toEqual({
      memberId: memberDId,
      totalServiceHours: '5.5',
      activityCount: 1,
      recordCount: 2,
      contributionPoints: '3',
      ledgerTotals: {
        committedServiceHours: '5.5',
        committedContributionPoints: '3',
        inFlightServiceHours: '0',
        inFlightContributionPoints: '0',
      },
    });
    expect(contribution.status).toBe(200);
    expect(participation.body.data.contributionPoints).toBe(
      contribution.body.data.contributionPoints,
    );
  });

  it('F4: App participation-summary 恒本人且 DTO 只含正向四字段 + 账本两轴', async () => {
    const res = await request(httpServer(app))
      .get('/api/app/v1/my/participation-summary')
      .set('Authorization', memberUserAuth);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      totalServiceHours: '5.5',
      activityCount: 1,
      recordCount: 2,
      contributionPoints: '3',
      ledgerTotals: {
        committedServiceHours: '5.5',
        committedContributionPoints: '3',
        inFlightServiceHours: '0',
        inFlightContributionPoints: '0',
      },
    });
    expect(res.body.data).not.toHaveProperty('memberId');
    expect(res.body.data).not.toHaveProperty('noShowCount');
  });
});
