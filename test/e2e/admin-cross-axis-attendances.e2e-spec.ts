import { seedParticipationLedger } from '../fixtures/participation-ledger.fixture';
import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { grantBizAdminToUser, seedBizAdminPermissionsAndRole } from '../fixtures/biz-admin.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

const NONEXISTENT_MEMBER_ID = 'cl0nexistmember000000000x';

describe('跨轴只读:考勤 + 贡献值(Tier2 跨活动 + Tier3 队员 360)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAuth: string;
  let noPermAuth: string;

  let suUserId: string; // sheet.submitterUserId(真实 User FK)
  let memberAId: string;
  let memberBId: string;
  let memberEmptyId: string; // 无 approved 记录的队员(空集用)
  let act1Id: string;
  let act2Id: string;
  let rootOrgId: string; // F2/B2:供 organizationId/includeDescendants 测试复用根组织 id

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    const su = await createTestUser(app, { username: 'xatt-su', role: Role.SUPER_ADMIN });
    const adm = await createTestUser(app, { username: 'xatt-adm', role: Role.ADMIN });
    await createTestUser(app, { username: 'xatt-noperm', role: Role.USER });
    suUserId = su.id;
    adminAuth = (await loginAs(app, 'xatt-adm')).authHeader;
    noPermAuth = (await loginAs(app, 'xatt-noperm')).authHeader;

    const seed = await seedBizAdminPermissionsAndRole(app);
    await grantBizAdminToUser(app, adm.id, seed.bizAdminRoleId);

    const ma = await prisma.member.create({
      data: { memberNo: 'xatt-a', ...memberIdentityData('XAtt Member A') },
      select: { id: true },
    });
    const mb = await prisma.member.create({
      data: { memberNo: 'xatt-b', ...memberIdentityData('XAtt Member B') },
      select: { id: true },
    });
    const me = await prisma.member.create({
      data: { memberNo: 'xatt-empty', ...memberIdentityData('XAtt Member Empty') },
      select: { id: true },
    });
    memberAId = ma.id;
    memberBId = mb.id;
    memberEmptyId = me.id;

    const org = await prisma.organization.create({
      data: { name: 'XAtt Org', nodeTypeCode: 'team' },
      select: { id: true },
    });
    rootOrgId = org.id;
    const act1 = await prisma.activity.create({
      data: {
        title: 'XAtt Activity 1',
        activityTypeCode: 'demo',
        organizationId: org.id,
        startAt: new Date('2026-06-01T00:00:00.000Z'),
        endAt: new Date('2026-06-01T10:00:00.000Z'),
        location: 'L1',
        statusCode: 'completed',
      },
      select: { id: true },
    });
    const act2 = await prisma.activity.create({
      data: {
        title: 'XAtt Activity 2',
        activityTypeCode: 'demo',
        organizationId: org.id,
        startAt: new Date('2026-06-02T00:00:00.000Z'),
        endAt: new Date('2026-06-02T10:00:00.000Z'),
        location: 'L2',
        statusCode: 'completed',
      },
      select: { id: true },
    });
    act1Id = act1.id;
    act2Id = act2.id;

    await seedParticipationLedger(prisma, {
      activityId: act1Id,
      actorUserId: suUserId,
      rows: [
        {
          memberId: memberAId,
          date: new Date('2026-06-01T08:00:00Z'),
          hours: '8',
          points: '4',
          credited: '3',
        },
        { memberId: memberAId, date: new Date('2026-06-03T08:00:00Z'), hours: '2', points: '0.5' },
        { memberId: memberBId, date: new Date('2026-06-01T08:00:00Z'), hours: '2', points: '0.8' },
      ],
    });
    await seedParticipationLedger(prisma, {
      activityId: act2Id,
      actorUserId: suUserId,
      status: 'preparing',
      versionStatus: 'submitted',
      rows: [
        { memberId: memberAId, date: new Date('2026-06-05T08:00:00Z'), hours: '2', points: '1' },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /api/admin/v1/attendance-settlements(Tier2 跨活动横扫)', () => {
    it('存在:返回全部结算版本(2),item 带 activity 上下文(activityId/title)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(2);
      for (const item of res.body.data.items) {
        expect(item).toHaveProperty('activityId');
        expect(item).toHaveProperty('activityTitle');
        expect(typeof item.activityTitle).toBe('string');
      }
      const items = res.body.data.items as Array<{ activityId: string }>;
      const activityIds = new Set(items.map((i) => i.activityId));
      expect(activityIds.has(act1Id)).toBe(true);
      expect(activityIds.has(act2Id)).toBe(true);
    });

    it('statusCode 过滤:?statusCode=approved → 1 条', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements?statusCode=approved')
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      for (const item of res.body.data.items) {
        expect(item.statusCode).toBe('approved');
      }
    });

    it('空集:?statusCode=returned → total 0', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements?statusCode=returned')
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(0);
      expect(res.body.data.items).toEqual([]);
    });

    it('RBAC_FORBIDDEN:无 biz-admin → 30100', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .set('Authorization', noPermAuth);

      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });
  });

  it('member-axis participation-summary excludes other members and preparing batches', async () => {
    const [a, b] = await Promise.all(
      [memberAId, memberBId].map((memberId) =>
        request(httpServer(app))
          .get('/api/admin/v1/members/' + memberId + '/participation-summary')
          .set('Authorization', adminAuth),
      ),
    );
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.data).toMatchObject({
      memberId: memberAId,
      totalServiceHours: '10',
      recordCount: 2,
    });
    expect(b.body.data).toMatchObject({
      memberId: memberBId,
      totalServiceHours: '2',
      recordCount: 1,
    });
  });

  describe('GET /api/admin/v1/members/:memberId/contribution-summary(Tier3 贡献值生涯累计)', () => {
    it('生涯累计 capped:memberA = 3.5(封顶生效,严格 < 裸 SUM 4.5;在途批次不计)', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/members/${memberAId}/contribution-summary`)
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.memberId).toBe(memberAId);
      // Jun1: 2.0+2.0=4.0 → 封顶 3;Jun3: 0.5;总 3.5。裸 SUM(含封顶前)= 4.5。
      expect(Number(res.body.data.contributionPoints)).toBe(3.5);
      expect(Number(res.body.data.contributionPoints)).toBeLessThan(4.5);
    });

    it('生涯累计:无记录队员 → "0"', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/members/${memberEmptyId}/contribution-summary`)
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(Number(res.body.data.contributionPoints)).toBe(0);
    });

    it('MEMBER_NOT_FOUND:不存在的 memberId → 15001', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/members/${NONEXISTENT_MEMBER_ID}/contribution-summary`)
        .set('Authorization', adminAuth);

      expectBizError(res, BizCode.MEMBER_NOT_FOUND);
    });

    it('RBAC_FORBIDDEN:无 biz-admin → 30100', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/members/${memberAId}/contribution-summary`)
        .set('Authorization', noPermAuth);

      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });
  });

  // ============ F2/B2 搜索 & 组织过滤 & expand(admin-api-fe-integration-roadmap.md §4 B2)============

  describe('GET /api/admin/v1/attendance-settlements(F2/B2 q/activityQ/organizationId/includeDescendants/dateFrom/dateTo/expand)', () => {
    let childOrgId: string;
    let activityInChildId: string;
    let submitter2UserId: string;
    const OLD_SUBMITTED_AT = new Date('2020-06-01T00:00:00.000Z');

    beforeAll(async () => {
      const submitter2 = await prisma.user.create({
        data: {
          username: 'xatt-submitter2',
          passwordHash: 'not-used-in-this-spec',
          nickname: 'XAtt昵称哥',
        },
        select: { id: true },
      });
      submitter2UserId = submitter2.id;

      // 子组织(直接经 Prisma 建,镜像既有 `org` fixture 手法;手写 closure 行模拟真实
      // OrganizationsService.create() 维护的闭包表状态,供 queryDescendantOrgIds() 读取)。
      const childOrg = await prisma.organization.create({
        data: { name: 'XAtt Child Org', nodeTypeCode: 'team', parentId: rootOrgId },
        select: { id: true },
      });
      childOrgId = childOrg.id;
      await prisma.organizationClosure.createMany({
        data: [
          { ancestorId: rootOrgId, descendantId: rootOrgId, depth: 0 },
          { ancestorId: childOrgId, descendantId: childOrgId, depth: 0 },
          { ancestorId: rootOrgId, descendantId: childOrgId, depth: 1 },
        ],
      });

      const activityInChild = await prisma.activity.create({
        data: {
          title: 'XAtt Activity In Child',
          activityTypeCode: 'demo',
          organizationId: childOrgId,
          startAt: new Date('2026-06-04T00:00:00.000Z'),
          endAt: new Date('2026-06-04T10:00:00.000Z'),
          location: 'L4',
          statusCode: 'completed',
        },
        select: { id: true },
      });
      activityInChildId = activityInChild.id;

      // submitter2 在子组织活动下提交的单据,submittedAt 显式设为远早于其它 fixture 的旧日期,
      // 供 dateFrom/dateTo 区间过滤断言;同时唯一挂在 childOrgId,供 organizationId 断言。
      await seedParticipationLedger(prisma, {
        activityId: activityInChildId,
        actorUserId: submitter2UserId,
        submittedAt: OLD_SUBMITTED_AT,
        status: 'preparing',
        versionStatus: 'submitted',
        rows: [],
      });
    });

    it('q 命中活动标题(Activity 2 → sheet2)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ q: 'XAtt Activity 2' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      expect(res.body.data.items[0].activityId).toBe(act2Id);
    });

    it('q 命中提交人 username(submitter2 唯一挂子组织单据)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ q: 'xatt-submitter2' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      expect(res.body.data.items[0].submittedBy.id).toBe(submitter2UserId);
    });

    it('q 命中提交人 nickname', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ q: 'XAtt昵称哥' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      expect(res.body.data.items[0].submittedBy.id).toBe(submitter2UserId);
    });

    it('activityQ 仅命中活动标题(Activity 2 → sheet2)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ activityQ: 'Activity 2' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      expect(res.body.data.items[0].activityId).toBe(act2Id);
    });

    it('organizationId(不展开后代):仅根组织下活动的单据,不含子组织', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ organizationId: rootOrgId })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(2);
      const items = res.body.data.items as Array<{ submittedBy: { id: string } }>;
      expect(items.some((i) => i.submittedBy.id === submitter2UserId)).toBe(false);
    });

    it('organizationId + includeDescendants:展开后代组织,含子组织单据', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ organizationId: rootOrgId, includeDescendants: 'true' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(3);
      const items = res.body.data.items as Array<{ submittedBy: { id: string } }>;
      expect(items.some((i) => i.submittedBy.id === submitter2UserId)).toBe(true);
    });

    it('dateFrom 按 submittedAt 过滤:排除旧单据(submitter2),仅返近期 2 条', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ dateFrom: '2026-01-01T00:00:00.000Z' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(2);
      const items = res.body.data.items as Array<{ submittedBy: { id: string } }>;
      expect(items.some((i) => i.submittedBy.id === submitter2UserId)).toBe(false);
    });

    it('dateTo 按 submittedAt 过滤:仅命中旧单据(submitter2)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ dateTo: '2021-01-01T00:00:00.000Z' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      expect(res.body.data.items[0].submittedBy.id).toBe(submitter2UserId);
    });

    it('expand=activity:附带活动摘要子对象', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ activityQ: 'Activity 2', expand: 'activity' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      const item = res.body.data.items[0];
      expect(item.activity).toEqual({
        id: act2Id,
        title: 'XAtt Activity 2',
        startAt: '2026-06-02T00:00:00.000Z',
        organizationId: rootOrgId,
      });
    });

    it('expand 默认关闭:响应形状逐字不变(不含 activity 键)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ activityQ: 'Activity 2' })
        .set('Authorization', adminAuth);

      expect(res.status).toBe(200);
      const item = res.body.data.items[0] as Record<string, unknown>;
      expect(item).not.toHaveProperty('activity');
    });

    it('expand 白名单外值 → BAD_REQUEST', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attendance-settlements')
        .query({ expand: 'bogus' })
        .set('Authorization', adminAuth);

      expectBizError(res, BizCode.BAD_REQUEST, { strictMessage: false });
      expect(res.body.message).toContain('expand');
    });
  });
});
