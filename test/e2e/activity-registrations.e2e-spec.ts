import { activityMapPoint } from '../helpers/activity-map-location.fixture';
import type { INestApplication } from '@nestjs/common';
import { MemberStatus, Role } from '@prisma/client';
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

// Slow-4 T3(2026-06-11,评审稿 §8 / D-S4-4):管理端 6 端点入口切到 service 层 rbac.can(),
// 失败统一 RBAC_FORBIDDEN(30100)。`adminAuth` 在 beforeAll 全局 grant biz-admin,
// 业务断言零修改;细粒度判权矩阵另见 activity-registrations-rbac-boundary.e2e-spec.ts。
//
// V2 第一阶段批次 3A activity-registrations 模块 e2e。
// 覆盖管理端 6 + 队员端 4 = 10 接口主成功 + 关键失败:
// - 权限边界 / DTO 白名单(Q-A3 双路径)
// - 状态机 4 态(pending → pass/reject/cancelled;pass → cancelled)
// - capacity 校验(仅 pass 占名额,Q-D17;cancelled 释放)
// - permanent unique(同 activity 同 member 永久一个报名头；无参与身份的取消/拒绝头由 legacy 同头重报)
// - USER 越权访问他人 → 404
//   (统一断言 BizCode.ACTIVITY_REGISTRATION_NOT_FOUND,避免存在性泄漏)
// - CSV export(Q-A6:format=csv 默认;scope=pass 默认 / scope=all 可选;XLSX → 400;
//   副作用 0:不写库 / 不落 export_logs / 不生成 AttendanceRecord)

describe('activity-registrations 模块', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let superAdminAuth: string;
  let adminAuth: string;
  let userWithMemberAuth: string; // USER + 已绑 Member(代报名 / 越权对照场景)

  let memberAId: string; // 绑定 userWithMember
  let memberCId: string; // 自由用 Member(代报名)
  let memberDId: string; // capacity 满测试

  let childOrgId: string;
  let activityTypeCode: string;

  // 测试用活动 id 集合(每个测试段独立创建,避免相互干扰)。
  let openActivityId: string; // public + 不限名额(主测试用)
  let privateActivityId: string; // isPublicRegistration=false
  let cancelledActivityId: string; // 已取消
  let capacityActivityId: string; // capacity=1(满名额测试)

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    // user(代报名 + 越权对照只需 1 个已绑 member 的 USER)
    await createTestUser(app, { username: 'reg-su', role: Role.SUPER_ADMIN });
    const admin = await createTestUser(app, { username: 'reg-adm', role: Role.ADMIN });
    await createTestUser(app, { username: 'reg-user-with-mem', role: Role.USER });
    superAdminAuth = (await loginAs(app, 'reg-su')).authHeader;
    adminAuth = (await loginAs(app, 'reg-adm')).authHeader;
    userWithMemberAuth = (await loginAs(app, 'reg-user-with-mem')).authHeader;

    // Slow-4 T3:seed 36 条业务面码 + biz-admin;给 reg-adm 全局 grant(沿 org e2e 范式)
    const bizSeed = await seedBizAdminPermissionsAndRole(app);
    await grantBizAdminToUser(app, admin.id, bizSeed.bizAdminRoleId);

    // 3 个 member(memberA 绑 USER;memberC / memberD 自由用于代报名 / capacity)
    const ma = await prisma.member.create({
      data: { memberNo: 'reg-m-a', ...memberIdentityData('Member A') },
      select: { id: true },
    });
    memberAId = ma.id;
    const mc = await prisma.member.create({
      data: { memberNo: 'reg-m-c', ...memberIdentityData('Member C') },
      select: { id: true },
    });
    memberCId = mc.id;
    const md = await prisma.member.create({
      data: { memberNo: 'reg-m-d', ...memberIdentityData('Member D') },
      select: { id: true },
    });
    memberDId = md.id;

    // 绑定 user.memberId
    await prisma.user.update({
      where: { username: 'reg-user-with-mem' },
      data: { memberId: memberAId },
    });

    // node_type + organization(子节点,Activity 可挂)
    const nodeDict = await prisma.dictType.create({
      data: { code: 'node_type', label: '节点类型' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeDict.id, code: 'reg-root', label: '根' },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeDict.id, code: 'reg-child', label: '子' },
    });
    const rootOrg = await prisma.organization.create({
      data: { name: 'Reg Root', nodeTypeCode: 'reg-root', parentId: null },
      select: { id: true },
    });
    const childOrg = await prisma.organization.create({
      data: { name: 'Reg Child', nodeTypeCode: 'reg-child', parentId: rootOrg.id },
      select: { id: true },
    });
    childOrgId = childOrg.id;

    // activity_type 字典
    const actTypeDict = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    const ti = await prisma.dictItem.create({
      data: { typeId: actTypeDict.id, code: 'reg-demo-type', label: '演示类型' },
      select: { code: true },
    });
    activityTypeCode = ti.code;

    // 造 5 个不同业务态的活动(降低耦合,各段测试独立)。
    openActivityId = await createActivityHelper({
      title: 'OPEN-PUB',
      isPublicRegistration: true,
      capacity: undefined,
      publish: true,
    });
    privateActivityId = await createActivityHelper({
      title: 'PRIVATE-PUB',
      isPublicRegistration: false,
      capacity: undefined,
      publish: true,
    });
    cancelledActivityId = await createActivityHelper({
      title: 'CANCEL-PUB',
      isPublicRegistration: true,
      capacity: undefined,
      publish: true,
      cancel: true,
    });
    capacityActivityId = await createActivityHelper({
      title: 'CAP-PUB',
      isPublicRegistration: true,
      capacity: 1,
      publish: true,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  // ============ helpers ============

  async function createActivityHelper(opts: {
    title: string;
    isPublicRegistration: boolean;
    capacity: number | undefined;
    publish: boolean;
    cancel?: boolean;
    registrationDeadline?: string;
    startAt?: string;
    endAt?: string;
  }): Promise<string> {
    const create = await request(httpServer(app))
      .post('/api/admin/v1/activities')
      .set('Authorization', adminAuth)
      .send({
        title: opts.title,
        activityTypeCode,
        organizationId: childOrgId,
        // v0.40.0 endAt 闸:默认远未来避免墙钟越过;可覆写为已结束(过去 endAt)测 endAt 闸。
        startAt: opts.startAt ?? '2099-06-01T08:00:00.000Z',
        endAt: opts.endAt ?? '2099-06-01T12:00:00.000Z',
        location: '演示地点',
        ...activityMapPoint,
        allocationModeCode: 'first_come',
        isPublicRegistration: opts.isPublicRegistration,
        ...(opts.capacity !== undefined ? { capacity: opts.capacity } : {}),
        ...(opts.registrationDeadline !== undefined
          ? { registrationDeadline: opts.registrationDeadline }
          : {}),
      });
    const id: string = create.body.data.id as string;
    if (opts.publish) {
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
    }
    if (opts.cancel) {
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
    }
    return id;
  }

  // ============ 权限边界 ============

  describe('权限边界', () => {
    it('未登录 GET admin list → 401', async () => {
      const res = await request(httpServer(app)).get(
        `/api/admin/v1/activities/${openActivityId}/registrations`,
      );
      expectBizError(res, BizCode.UNAUTHORIZED);
    });

    it('USER GET admin list → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', userWithMemberAuth);
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER POST 代报名路径 → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', userWithMemberAuth)
        .send({ memberId: memberCId });
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER PATCH approve → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .patch(
          `/api/admin/v1/activities/${openActivityId}/registrations/cl000000000000000000xxxx/approve`,
        )
        .set('Authorization', userWithMemberAuth)
        .send({});
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER GET export → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${openActivityId}/registrations/export`)
        .set('Authorization', userWithMemberAuth);
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });
  });

  // ============ ADMIN POST 代报名 ============

  describe('ADMIN POST 代报名', () => {
    it('正常 → 201,statusCode=pending,memberId 来自 body', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expect(res.status).toBe(201);
      expect(res.body.data.activityId).toBe(openActivityId);
      expect(res.body.data.memberId).toBe(memberCId);
      expect(res.body.data.statusCode).toBe('pending');
      expect(res.body.data.reviewedAt).toBeNull();
      expect(res.body.data.cancelledAt).toBeNull();
      expect(res.body.data).not.toHaveProperty('deletedAt');
    });

    it('SUPER_ADMIN 代报名 + extras → 201', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', superAdminAuth)
        .send({ memberId: memberDId, extras: { tShirtSize: 'L' } });
      expect(res.status).toBe(201);
      expect(res.body.data.extras).toEqual({ tShirtSize: 'L' });
    });

    it('memberId 不存在 → MEMBER_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: 'cl0000000000000000000000' });
      expectBizError(res, BizCode.MEMBER_NOT_FOUND);
    });

    it('inactive Member 代报名 → MEMBER_INACTIVE，且 registration/evidence/audit 均不产生', async () => {
      const member = await prisma.member.create({
        data: {
          memberNo: 'reg-inactive-create',
          ...memberIdentityData('Inactive Registration Target'),
          status: MemberStatus.INACTIVE,
        },
        select: { id: true },
      });
      const activityId = await createActivityHelper({
        title: 'INACTIVE-MEMBER-ADMIN-CREATE',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      const auditCountBefore = await prisma.auditLog.count();

      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${activityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: member.id });

      expectBizError(res, BizCode.MEMBER_INACTIVE);
      expect(
        await prisma.activityRegistration.count({
          where: { activityId, memberId: member.id },
        }),
      ).toBe(0);
      expect(
        await prisma.insuranceEligibilityEvidence.count({
          where: { activityRegistration: { activityId, memberId: member.id } },
        }),
      ).toBe(0);
      expect(await prisma.auditLog.count()).toBe(auditCountBefore);
    });

    it('deleted Member 代报名 → MEMBER_NOT_FOUND，且 registration/evidence/audit 均不产生', async () => {
      const member = await prisma.member.create({
        data: {
          memberNo: 'reg-deleted-create',
          ...memberIdentityData('Deleted Registration Target'),
          deletedAt: new Date(),
        },
        select: { id: true },
      });
      const activityId = await createActivityHelper({
        title: 'DELETED-MEMBER-ADMIN-CREATE',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      const auditCountBefore = await prisma.auditLog.count();

      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${activityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: member.id });

      expectBizError(res, BizCode.MEMBER_NOT_FOUND);
      expect(
        await prisma.activityRegistration.count({
          where: { activityId, memberId: member.id },
        }),
      ).toBe(0);
      expect(
        await prisma.insuranceEligibilityEvidence.count({
          where: { activityRegistration: { activityId, memberId: member.id } },
        }),
      ).toBe(0);
      expect(await prisma.auditLog.count()).toBe(auditCountBefore);
    });

    it('activity 不存在 → ACTIVITY_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities/cl0000000000000000000000/registrations')
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expectBizError(res, BizCode.ACTIVITY_NOT_FOUND);
    });

    it('admin 代报名 invite-only activity → 201(公开性只约束自助报名)', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${privateActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        activityId: privateActivityId,
        memberId: memberCId,
        statusCode: 'pending',
      });
    });

    it('activity cancelled → ACTIVITY_CANCELLED_REGISTRATION_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${cancelledActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expectBizError(res, BizCode.ACTIVITY_CANCELLED_REGISTRATION_FORBIDDEN);
    });

    it('draft activity → admin 代报名拒 ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN', async () => {
      const draftId = await createActivityHelper({
        title: 'DRAFT-ADMIN-REGISTER',
        isPublicRegistration: true,
        capacity: undefined,
        publish: false,
      });
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${draftId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expectBizError(res, BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN);
    });

    it('draft activity → approve pending 报名拒 ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN', async () => {
      const draftId = await createActivityHelper({
        title: 'DRAFT-APPROVE',
        isPublicRegistration: true,
        capacity: undefined,
        publish: false,
      });
      const registration = await prisma.activityRegistration.create({
        data: { activityId: draftId, memberId: memberCId, statusCode: 'pending' },
        select: { id: true },
      });
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${draftId}/registrations/${registration.id}/approve`)
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(res, BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN);
    });

    it('同一 member 同一活动二次报名 → ACTIVITY_REGISTRATION_ALREADY_EXISTS', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_ALREADY_EXISTS);
    });

    it('缺 memberId → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({});
      expect(res.status).toBe(400);
    });

    it('non-whitelisted statusCode → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId, statusCode: 'pass' });
      expect(res.status).toBe(400);
    });

    it('non-whitelisted reviewedBy → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId, reviewedBy: 'cl0000000000000000000000' });
      expect(res.status).toBe(400);
    });

    it('non-whitelisted cancelledByUserId → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${openActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId, cancelledByUserId: 'cl0000000000000000000000' });
      expect(res.status).toBe(400);
    });
  });

  // ============ 报名截止(deadline 闸;create 两路生效,approve 不加)============

  describe('报名截止(deadline 闸)', () => {
    const PAST_DEADLINE = '2020-01-01T00:00:00.000Z';
    const FUTURE_DEADLINE = '2099-05-31T23:59:59.000Z';

    it('截止前(deadline 未到)→ 代报名成功 pending', async () => {
      const id = await createActivityHelper({
        title: 'DL-FUTURE',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
        registrationDeadline: FUTURE_DEADLINE,
      });
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expect(res.status).toBe(201);
      expect(res.body.data.statusCode).toBe('pending');
    });

    it('截止后(deadline 已过)→ 代报名拒 ACTIVITY_REGISTRATION_DEADLINE_PASSED', async () => {
      const id = await createActivityHelper({
        title: 'DL-PAST',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      // publish 本身会拦过期 deadline；此处直写模拟发布后随时间自然越过截止点。
      await prisma.activity.update({
        where: { id },
        data: { registrationDeadline: new Date(PAST_DEADLINE) },
      });
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED);
    });

    it('活动已结束(endAt < now)→ 代报名拒 ACTIVITY_ENDED_REGISTRATION_FORBIDDEN(v0.40.0)', async () => {
      const id = await createActivityHelper({
        title: 'ENDED-ACT',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      // publish 本身会拦已结束活动；此处直写模拟发布后随时间自然跨过 endAt。
      await prisma.activity.update({
        where: { id },
        data: {
          startAt: new Date('2020-01-01T08:00:00.000Z'),
          endAt: new Date('2020-01-01T12:00:00.000Z'),
        },
      });
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expectBizError(res, BizCode.ACTIVITY_ENDED_REGISTRATION_FORBIDDEN);
    });

    it('联动:complete 活动后,该活动 pending 报名 approve 被 T1 活动状态闸拦(20124)', async () => {
      // published + future endAt → 先代报名成功(pending)。
      const id = await createActivityHelper({
        title: 'COMPLETE-THEN-APPROVE',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      const regRes = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expect(regRes.status).toBe(201);
      const regId = regRes.body.data.id as string;

      // pending 已创建后模拟活动自然跨过 endAt，再验证显式完结与后续审批闸。
      await prisma.activity.update({
        where: { id },
        data: {
          startAt: new Date('2020-01-01T08:00:00.000Z'),
          endAt: new Date('2020-01-01T12:00:00.000Z'),
        },
      });

      // 经 complete 端点完结活动(published → completed)。
      const completeRes = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/complete`)
        .set('Authorization', adminAuth);
      expect(completeRes.status).toBe(200);
      expect(completeRes.body.data.statusCode).toBe('completed');

      // 完结后 approve 该 pending 报名 → T1 活动状态闸拦(20124)。
      const approveRes = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/registrations/${regId}/approve`)
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(approveRes, BizCode.ACTIVITY_ENDED_OR_CANCELLED_APPROVE_FORBIDDEN);
    });

    it('deadline=null → 不拦(代报名成功 pending)', async () => {
      const id = await createActivityHelper({
        title: 'DL-NULL',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
        // 不传 registrationDeadline → 列为 null,不设截止
      });
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expect(res.status).toBe(201);
      expect(res.body.data.statusCode).toBe('pending');
    });

    it('截止后已 pending 仍可 approve(approve 不加截止闸)', async () => {
      const id = await createActivityHelper({
        title: 'DL-APPROVE',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      await prisma.activity.update({
        where: { id },
        data: { registrationDeadline: new Date(PAST_DEADLINE) },
      });
      // 模拟「截止前已报」的 pending(直接插入,绕过 create 闸);截止后 approve 仍应成功。
      const reg = await prisma.activityRegistration.create({
        data: { activityId: id, memberId: memberCId, statusCode: 'pending' },
        select: { id: true },
      });
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/registrations/${reg.id}/approve`)
        .set('Authorization', adminAuth)
        .send({});
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('pass');
    });
  });

  // ============ Capacity 校验(只 pass 占名额;cancelled 释放)============

  describe('Capacity 校验', () => {
    it('capacity=1 + pending 占位时,创建第二条 pending 仍允许', async () => {
      // 第一条 pending(memberC)
      const r1 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${capacityActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expect(r1.status).toBe(201);
      // 第二条 pending(memberD)— 应被允许(还没占名额)
      const r2 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${capacityActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberDId });
      expect(r2.status).toBe(201);
    });

    it('capacity=1 + 1 pass 时,approve 第二条 pending → ACTIVITY_CAPACITY_EXCEEDED', async () => {
      // 找出 memberC / memberD 的两条 pending
      const rows = await prisma.activityRegistration.findMany({
        where: { activityId: capacityActivityId, deletedAt: null },
        select: { id: true, memberId: true },
      });
      const regC = rows.find((r) => r.memberId === memberCId);
      const regD = rows.find((r) => r.memberId === memberDId);
      expect(regC).toBeTruthy();
      expect(regD).toBeTruthy();
      // approve C → 200(占满)
      const a1 = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${capacityActivityId}/registrations/${regC!.id}/approve`)
        .set('Authorization', adminAuth)
        .send({});
      expect(a1.status).toBe(200);
      // approve D → 21032
      const a2 = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${capacityActivityId}/registrations/${regD!.id}/approve`)
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(a2, BizCode.ACTIVITY_CAPACITY_EXCEEDED);
    });

    it('cancel pass 释放名额后,可再次 approve', async () => {
      const rows = await prisma.activityRegistration.findMany({
        where: { activityId: capacityActivityId, deletedAt: null },
        select: { id: true, memberId: true, statusCode: true },
      });
      const regC = rows.find((r) => r.memberId === memberCId && r.statusCode === 'pass');
      const regD = rows.find((r) => r.memberId === memberDId);
      expect(regC).toBeTruthy();
      expect(regD).toBeTruthy();
      // 取消 C(释放名额)
      const c = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${capacityActivityId}/registrations/${regC!.id}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
      expect(c.status).toBe(200);
      expect(c.body.data.statusCode).toBe('cancelled');
      // 现在 approve D 应成功
      const a = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${capacityActivityId}/registrations/${regD!.id}/approve`)
        .set('Authorization', adminAuth)
        .send({});
      expect(a.status).toBe(200);
      expect(a.body.data.statusCode).toBe('pass');
    });

    it('capacity 满时,POST 新报名创建 waitlisted', async () => {
      // 造一个 capacity=1 的活动,1 pass + 第二个 member create → waitlisted
      const id = await createActivityHelper({
        title: 'CAP-FULL',
        isPublicRegistration: true,
        capacity: 1,
        publish: true,
      });
      const r1 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      expect(r1.status).toBe(201);
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/registrations/${r1.body.data.id}/approve`)
        .set('Authorization', adminAuth)
        .send({});

      // memberD create → 201 + waitlisted
      const r2 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberDId });
      expect(r2.status).toBe(201);
      expect(r2.body.data.statusCode).toBe('waitlisted');
    });

    it('capacity=1 并发 approve 两条 pending → 恰一条 pass、一条 21032(FOR UPDATE 串行化防超容量;F11 #399)', async () => {
      // 独立活动(不复用 capacityActivityId 链式状态);两条 pending(memberC / memberD)
      const id = await createActivityHelper({
        title: 'CAP-CONCURRENT',
        isPublicRegistration: true,
        capacity: 1,
        publish: true,
      });
      const r1 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      const r2 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberDId });
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);

      // 并发 approve 两条:无行锁会双双过 COUNT 闸 → pass=2 超 capacity;FOR UPDATE 串行化 → 恰一过
      const [a1, a2] = await Promise.all([
        request(httpServer(app))
          .patch(
            `/api/admin/v1/activities/${id}/registrations/${r1.body.data.id as string}/approve`,
          )
          .set('Authorization', adminAuth)
          .send({}),
        request(httpServer(app))
          .patch(
            `/api/admin/v1/activities/${id}/registrations/${r2.body.data.id as string}/approve`,
          )
          .set('Authorization', adminAuth)
          .send({}),
      ]);

      const ok = [a1, a2].filter((r) => r.status === 200);
      const failed = [a1, a2].filter((r) => r.status !== 200);
      expect(ok).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect(ok[0].body.data.statusCode).toBe('pass');
      expectBizError(failed[0], BizCode.ACTIVITY_CAPACITY_EXCEEDED);
      // 最终恰 1 条 pass(未超 capacity)
      const passCount = await prisma.activityRegistration.count({
        where: { activityId: id, statusCode: 'pass', deletedAt: null },
      });
      expect(passCount).toBe(1);
    });

    it('总容量=1、两个岗位各容量=1，并发跨岗位 approve → 恰一条 pass（杀死岗位子上限架空总上限）', async () => {
      const id = await createActivityHelper({
        title: 'CAP-POSITION-GLOBAL-CONCURRENT',
        isPublicRegistration: true,
        capacity: 1,
        publish: true,
      });
      const [positionA, positionB] = await Promise.all([
        prisma.activityPosition.create({
          data: { activityId: id, name: '岗位A', attendanceRoleCode: 'member', capacity: 1 },
          select: { id: true },
        }),
        prisma.activityPosition.create({
          data: { activityId: id, name: '岗位B', attendanceRoleCode: 'member', capacity: 1 },
          select: { id: true },
        }),
      ]);
      const [r1, r2] = await Promise.all([
        request(httpServer(app))
          .post(`/api/admin/v1/activities/${id}/registrations`)
          .set('Authorization', adminAuth)
          .send({ memberId: memberCId, activityPositionId: positionA.id }),
        request(httpServer(app))
          .post(`/api/admin/v1/activities/${id}/registrations`)
          .set('Authorization', adminAuth)
          .send({ memberId: memberDId, activityPositionId: positionB.id }),
      ]);
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);

      const approvals = await Promise.all([
        request(httpServer(app))
          .patch(`/api/admin/v1/activities/${id}/registrations/${r1.body.data.id}/approve`)
          .set('Authorization', adminAuth)
          .send({}),
        request(httpServer(app))
          .patch(`/api/admin/v1/activities/${id}/registrations/${r2.body.data.id}/approve`)
          .set('Authorization', adminAuth)
          .send({}),
      ]);
      expect(approvals.filter((response) => response.status === 200)).toHaveLength(1);
      const rejected = approvals.find((response) => response.status !== 200);
      expect(rejected).toBeDefined();
      if (rejected === undefined) throw new Error('expected one rejected approval');
      expectBizError(rejected, BizCode.ACTIVITY_CAPACITY_EXCEEDED);
      expect(
        await prisma.activityRegistration.count({
          where: { activityId: id, statusCode: 'pass', deletedAt: null },
        }),
      ).toBe(1);
    });
  });

  // ============ approve / reject / cancel 状态机 ============

  describe('approve 状态机', () => {
    let pendingRegId: string;
    let alreadyPassedRegId: string;

    beforeAll(async () => {
      const id = await createActivityHelper({
        title: 'APP-A',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      const r1 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      pendingRegId = r1.body.data.id;

      const r2 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberDId });
      alreadyPassedRegId = r2.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/registrations/${alreadyPassedRegId}/approve`)
        .set('Authorization', adminAuth)
        .send({});

      // 保留 activityId for next tests via closure
      approveActivityId = id;
    });

    let approveActivityId: string;

    it('approve pending → pass;写 reviewedBy/At', async () => {
      const res = await request(httpServer(app))
        .patch(
          `/api/admin/v1/activities/${approveActivityId}/registrations/${pendingRegId}/approve`,
        )
        .set('Authorization', adminAuth)
        .send({ reviewNote: '通过' });
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('pass');
      expect(res.body.data.reviewNote).toBe('通过');
      expect(res.body.data.reviewedBy).toBeTruthy();
      expect(res.body.data.reviewedAt).toBeTruthy();
    });

    it('再次 approve 已 pass → ACTIVITY_REGISTRATION_STATUS_INVALID', async () => {
      const res = await request(httpServer(app))
        .patch(
          `/api/admin/v1/activities/${approveActivityId}/registrations/${alreadyPassedRegId}/approve`,
        )
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_STATUS_INVALID);
    });

    it('approve 不存在 id → ACTIVITY_REGISTRATION_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .patch(
          `/api/admin/v1/activities/${approveActivityId}/registrations/cl0000000000000000000000/approve`,
        )
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_NOT_FOUND);
    });

    it('跨 activityId 访问 → 404(避免存在性泄漏)', async () => {
      // pendingRegId 实际属于 approveActivityId,用 openActivityId 当父路径 → 404
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${openActivityId}/registrations/${pendingRegId}/approve`)
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_NOT_FOUND);
    });
  });

  describe('reject 状态机', () => {
    let pendingRegId: string;
    let passRegId: string;
    let activityId: string;

    beforeAll(async () => {
      activityId = await createActivityHelper({
        title: 'REJ-A',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      const r1 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${activityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      pendingRegId = r1.body.data.id;
      const r2 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${activityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberDId });
      passRegId = r2.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${activityId}/registrations/${passRegId}/approve`)
        .set('Authorization', adminAuth)
        .send({});
    });

    it('reject pending → reject;reviewNote 必填(传)', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${activityId}/registrations/${pendingRegId}/reject`)
        .set('Authorization', adminAuth)
        .send({ reviewNote: '资格不符' });
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('reject');
      expect(res.body.data.reviewNote).toBe('资格不符');
    });

    it('reject 缺 reviewNote → 400(必填)', async () => {
      const id = await createActivityHelper({
        title: 'REJ-B',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      const r = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      const regId: string = r.body.data.id;
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/registrations/${regId}/reject`)
        .set('Authorization', adminAuth)
        .send({});
      expect(res.status).toBe(400);
    });

    it('reject pass(非 pending)→ ACTIVITY_REGISTRATION_STATUS_INVALID', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${activityId}/registrations/${passRegId}/reject`)
        .set('Authorization', adminAuth)
        .send({ reviewNote: '试图驳回已通过' });
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_STATUS_INVALID);
    });
  });

  describe('cancel 状态机(管理员代取消)', () => {
    let pendingRegId: string;
    let passRegId: string;
    let cancelActivityId: string;

    beforeAll(async () => {
      cancelActivityId = await createActivityHelper({
        title: 'CXL-A',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      const r1 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${cancelActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      pendingRegId = r1.body.data.id;
      const r2 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${cancelActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberDId });
      passRegId = r2.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelActivityId}/registrations/${passRegId}/approve`)
        .set('Authorization', adminAuth)
        .send({});
    });

    it('cancel pending → cancelled;cancelReason 入库', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelActivityId}/registrations/${pendingRegId}/cancel`)
        .set('Authorization', adminAuth)
        .send({ cancelReason: '队员请假' });
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('cancelled');
      expect(res.body.data.cancelReason).toBe('队员请假');
      expect(res.body.data.cancelledByUserId).toBeTruthy();
      expect(res.body.data.cancelledAt).toBeTruthy();
    });

    it('cancel pass → cancelled', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelActivityId}/registrations/${passRegId}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('cancelled');
      expect(res.body.data.cancelReason).toBeNull();
    });

    it('cancel 再次取消 cancelled → ACTIVITY_REGISTRATION_STATUS_INVALID', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelActivityId}/registrations/${passRegId}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_STATUS_INVALID);
    });

    it('cancel reject 态 → ACTIVITY_REGISTRATION_STATUS_INVALID', async () => {
      const id = await createActivityHelper({
        title: 'CXL-REJ',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      const r = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${id}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: memberCId });
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/registrations/${r.body.data.id}/reject`)
        .set('Authorization', adminAuth)
        .send({ reviewNote: '拒绝' });

      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}/registrations/${r.body.data.id}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_STATUS_INVALID);
    });
  });

  // ============ ADMIN list ============

  describe('ADMIN GET list', () => {
    let listActivityId: string;

    beforeAll(async () => {
      listActivityId = await createActivityHelper({
        title: 'LIST-A',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      // 造 3 条:pending / pass / cancelled
      const m1 = memberCId;
      const m2 = memberDId;
      const m3 = (
        await prisma.member.create({
          data: { memberNo: 'reg-m-list', ...memberIdentityData('List Member') },
          select: { id: true },
        })
      ).id;

      const r1 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${listActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: m1 });
      const r2 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${listActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: m2 });
      await request(httpServer(app))
        .patch(
          `/api/admin/v1/activities/${listActivityId}/registrations/${r2.body.data.id}/approve`,
        )
        .set('Authorization', adminAuth)
        .send({});

      const r3 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${listActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: m3 });
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${listActivityId}/registrations/${r3.body.data.id}/cancel`)
        .set('Authorization', adminAuth)
        .send({});

      void r1;
    });

    it('list 返回所有状态(含 cancelled)', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${listActivityId}/registrations`)
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.items.length).toBeGreaterThanOrEqual(3);
      const statuses = (res.body.data.items as Array<{ statusCode: string }>).map(
        (i) => i.statusCode,
      );
      expect(statuses).toEqual(expect.arrayContaining(['pending', 'pass', 'cancelled']));
    });

    it('list + statusCode=pass 过滤', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${listActivityId}/registrations`)
        .query({ statusCode: 'pass' })
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      const statuses = (res.body.data.items as Array<{ statusCode: string }>).map(
        (i) => i.statusCode,
      );
      for (const s of statuses) expect(s).toBe('pass');
    });

    it('list 列表项含 memberNo / memberRealName / memberLabel 冗余字段', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${listActivityId}/registrations`)
        .set('Authorization', adminAuth);
      const first = res.body.data.items[0] as Record<string, unknown>;
      expect(first).toHaveProperty('memberNo');
      // issue #1048 T1:memberDisplayName → memberRealName + memberLabel(统一标签)
      expect(first).toHaveProperty('memberRealName');
      expect(first).toHaveProperty('memberLabel');
    });

    it('activity 不存在 → ACTIVITY_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities/cl0000000000000000000000/registrations')
        .set('Authorization', adminAuth);
      expectBizError(res, BizCode.ACTIVITY_NOT_FOUND);
    });
  });

  // ============ CSV export(Q-A6) ============

  describe('CSV export(Q-A6)', () => {
    let exActivityId: string;

    beforeAll(async () => {
      exActivityId = await createActivityHelper({
        title: 'EX-CSV',
        isPublicRegistration: true,
        capacity: undefined,
        publish: true,
      });
      // 造 3 条:1 pending / 1 pass / 1 cancelled
      const m1 = memberCId;
      const m2 = memberDId;
      const m3 = (
        await prisma.member.create({
          data: { memberNo: 'reg-m-csv', ...memberIdentityData('CSV Member') },
          select: { id: true },
        })
      ).id;

      await request(httpServer(app))
        .post(`/api/admin/v1/activities/${exActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: m1 });
      const r2 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${exActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: m2 });
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${exActivityId}/registrations/${r2.body.data.id}/approve`)
        .set('Authorization', adminAuth)
        .send({});
      const r3 = await request(httpServer(app))
        .post(`/api/admin/v1/activities/${exActivityId}/registrations`)
        .set('Authorization', adminAuth)
        .send({ memberId: m3 });
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${exActivityId}/registrations/${r3.body.data.id}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
    });

    it('默认 format=csv + scope=pass → 200 + text/csv + 仅 pass 行', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${exActivityId}/registrations/export`)
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      const body = res.text;
      expect(body).toContain('registration_id,member_id');
      // pass 行计数:数据行(不含 header)
      const lines = body.split('\n').filter((l) => l.length > 0);
      expect(lines.length).toBe(2); // 1 header + 1 pass(BOM 不算行)
    });

    it('scope=all → 200 + 3 数据行(pending + pass + cancelled)', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${exActivityId}/registrations/export`)
        .query({ scope: 'all' })
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      const lines = res.text.split('\n').filter((l) => l.length > 0);
      expect(lines.length).toBe(4); // 1 header + 3 data
    });

    it('format=xlsx → 400(Q-A6 第一版仅 CSV)', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${exActivityId}/registrations/export`)
        .query({ format: 'xlsx' })
        .set('Authorization', adminAuth);
      expect(res.status).toBe(400);
    });

    it('scope=invalid → 400', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${exActivityId}/registrations/export`)
        .query({ scope: 'invalid' })
        .set('Authorization', adminAuth);
      expect(res.status).toBe(400);
    });

    it('USER 调 export → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${exActivityId}/registrations/export`)
        .set('Authorization', userWithMemberAuth);
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('未登录调 export → 401', async () => {
      const res = await request(httpServer(app)).get(
        `/api/admin/v1/activities/${exActivityId}/registrations/export`,
      );
      expectBizError(res, BizCode.UNAUTHORIZED);
    });

    it('activity 不存在 → ACTIVITY_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities/cl0000000000000000000000/registrations/export')
        .set('Authorization', adminAuth);
      expectBizError(res, BizCode.ACTIVITY_NOT_FOUND);
    });

    it('Q-A6 副作用 0:导出后 ActivityRegistration / AttendanceRecord 行数不变', async () => {
      const beforeReg = await prisma.activityRegistration.count();
      const beforeRec = await prisma.participantServiceSegmentRevision.count();
      await request(httpServer(app))
        .get(`/api/admin/v1/activities/${exActivityId}/registrations/export`)
        .query({ scope: 'all' })
        .set('Authorization', adminAuth);
      const afterReg = await prisma.activityRegistration.count();
      const afterRec = await prisma.participantServiceSegmentRevision.count();
      expect(afterReg).toBe(beforeReg);
      expect(afterRec).toBe(beforeRec);
    });

    it('CSV 内含 UTF-8 BOM 前缀(让 Excel 自动识别中文)', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${exActivityId}/registrations/export`)
        .set('Authorization', adminAuth);
      expect(res.text.charCodeAt(0)).toBe(0xfeff);
    });
  });
});
