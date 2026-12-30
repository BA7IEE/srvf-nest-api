import { activityMapPoint } from '../helpers/activity-map-location.fixture';
import type { INestApplication } from '@nestjs/common';
import { DictItemStatus, OrganizationStatus, Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { InsuranceRequirementService } from '../../src/modules/insurances/insurance-requirement.service';
import { loginAs } from '../fixtures/auth.fixture';
import { grantBizAdminToUser, seedBizAdminPermissionsAndRole } from '../fixtures/biz-admin.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// V2 第一阶段批次 3A activities 模块 e2e。
// 覆盖 7 接口主成功 + 关键失败:权限 / 字典 / 根节点 / 起止时间 / 状态机 /
// USER 角色过滤(Q-A7)/ cancelled 拒改(Q-A12)/ 软删 / 字段白名单。
//
// Slow-4 T3(2026-06-11,评审稿 §8 / D-S4-4):5 个写端点入口切到 service 层 rbac.can(),
// 失败统一 RBAC_FORBIDDEN(30100);列表/详情无码化(仅登录,USER 仍可读,Q-A7 过滤不变)。
// `adminAuth` 在 beforeAll 全局 grant biz-admin,业务断言零修改;
// 细粒度判权矩阵另见 activities-rbac-boundary.e2e-spec.ts。

describe('activities 模块', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let superAdminAuth: string;
  let adminAuth: string;
  let userAuth: string;

  let rootOrgId: string;
  let childOrgId: string;
  let inactiveOrgId: string;
  let activeActivityTypeCode: string;
  let inactiveActivityTypeCode: string;
  let activeGenderRequirementCode: string;
  let inactiveGenderRequirementCode: string;

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    await createTestUser(app, { username: 'act-su', role: Role.SUPER_ADMIN });
    const admin = await createTestUser(app, { username: 'act-adm', role: Role.ADMIN });
    await createTestUser(app, { username: 'act-user', role: Role.USER });
    superAdminAuth = (await loginAs(app, 'act-su')).authHeader;
    adminAuth = (await loginAs(app, 'act-adm')).authHeader;
    userAuth = (await loginAs(app, 'act-user')).authHeader;

    // Slow-4 T3:seed 36 条业务面码 + biz-admin;给 act-adm 全局 grant(沿 org e2e 范式)
    const bizSeed = await seedBizAdminPermissionsAndRole(app);
    await grantBizAdminToUser(app, admin.id, bizSeed.bizAdminRoleId);

    // node_type 字典(Organization.nodeTypeCode 校验依赖)
    const nodeTypeDict = await prisma.dictType.create({
      data: { code: 'node_type', label: '节点类型' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeTypeDict.id, code: 'demo-root', label: '根' },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeTypeDict.id, code: 'demo-child', label: '子' },
    });

    // 组织节点:根 + 子节点(根节点 parentId=null,activity 禁挂)
    const rootOrg = await prisma.organization.create({
      data: { name: 'Demo Root', nodeTypeCode: 'demo-root', parentId: null },
      select: { id: true },
    });
    rootOrgId = rootOrg.id;
    const childOrg = await prisma.organization.create({
      data: { name: 'Demo Child', nodeTypeCode: 'demo-child', parentId: rootOrgId },
      select: { id: true },
    });
    childOrgId = childOrg.id;
    const inactiveOrg = await prisma.organization.create({
      data: {
        name: 'Inactive organizer',
        nodeTypeCode: 'demo-child',
        parentId: rootOrgId,
        status: OrganizationStatus.INACTIVE,
      },
      select: { id: true },
    });
    inactiveOrgId = inactiveOrg.id;

    // activity_type 字典(active + inactive item)
    const actTypeDict = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    const actTypeActive = await prisma.dictItem.create({
      data: { typeId: actTypeDict.id, code: 'demo-rotation', label: '演示-轮值' },
      select: { code: true },
    });
    activeActivityTypeCode = actTypeActive.code;
    const actTypeInactive = await prisma.dictItem.create({
      data: {
        typeId: actTypeDict.id,
        code: 'demo-inactive',
        label: '已停用',
        status: DictItemStatus.INACTIVE,
      },
      select: { code: true },
    });
    inactiveActivityTypeCode = actTypeInactive.code;

    // gender_requirement 字典(seed 没有,e2e 手动建)
    const genderReqDict = await prisma.dictType.create({
      data: { code: 'gender_requirement', label: '性别要求' },
      select: { id: true },
    });
    const grActive = await prisma.dictItem.create({
      data: { typeId: genderReqDict.id, code: 'any', label: '不限' },
      select: { code: true },
    });
    activeGenderRequirementCode = grActive.code;
    const grInactive = await prisma.dictItem.create({
      data: {
        typeId: genderReqDict.id,
        code: 'gr-inactive',
        label: '已停用',
        status: DictItemStatus.INACTIVE,
      },
      select: { code: true },
    });
    inactiveGenderRequirementCode = grInactive.code;
  });

  afterAll(async () => {
    await app.close();
  });

  const baseCreatePayload = (override: Record<string, unknown> = {}): Record<string, unknown> => ({
    title: '梧桐山轮值演练',
    activityTypeCode: activeActivityTypeCode,
    organizationId: childOrgId,
    startAt: '2099-06-01T08:00:00.000Z',
    endAt: '2099-06-01T12:00:00.000Z',
    location: '梧桐山',
    ...activityMapPoint,
    allocationModeCode: 'first_come',
    ...override,
  });

  // ============ 权限边界 ============

  describe('权限边界', () => {
    it('未登录 GET list → 401', async () => {
      const res = await request(httpServer(app)).get('/api/admin/v1/activities');
      expectBizError(res, BizCode.UNAUTHORIZED);
    });

    it('USER POST → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', userAuth)
        .send(baseCreatePayload());
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER PATCH → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .patch('/api/admin/v1/activities/cl000000000000000000xxxx')
        .set('Authorization', userAuth)
        .send({ title: 'X' });
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER DELETE → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .delete('/api/admin/v1/activities/cl000000000000000000xxxx')
        .set('Authorization', userAuth);
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER PATCH /publish → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .patch('/api/admin/v1/activities/cl000000000000000000xxxx/publish')
        .set('Authorization', userAuth)
        .send({ requiresInsuranceConfirmed: true });
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER PATCH /cancel → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .patch('/api/admin/v1/activities/cl000000000000000000xxxx/cancel')
        .set('Authorization', userAuth)
        .send({});
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER GET list → 200(允许,Q-A7 同路由 + service Role 过滤)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .set('Authorization', userAuth);
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
    });
  });

  describe('地图地址与线上活动', () => {
    const root = '/api/admin/v1/activities';
    const post = (patch: Record<string, unknown>) =>
      request(httpServer(app))
        .post(root)
        .set('Authorization', adminAuth)
        .send(baseCreatePayload(patch));
    const edit = (id: string, patch: Record<string, unknown>) =>
      request(httpServer(app))
        .patch(root + '/' + id)
        .set('Authorization', adminAuth)
        .send(patch);
    const publish = (id: string) =>
      request(httpServer(app))
        .patch(root + '/' + id + '/publish')
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
    const withoutPoint = { locationLongitude: undefined, locationLatitude: undefined };
    it('offline by default; refuses text only, partial points, out-of-bounds and blank addresses even without attendance', async () => {
      for (const patch of [
        withoutPoint,
        { locationLatitude: undefined },
        { locationLongitude: 181 },
        { locationLatitude: 91 },
        { locationLongitude: 0, locationLatitude: 0 },
        { location: '   ' },
      ]) {
        await post({ ...patch, defaultLocationRequired: false }).expect(400);
      }
      const created = await post({ locationSupplement: '  北门停车场  ' }).expect(201);
      const id = created.body.data.id as string;
      expect(created.body.data).toMatchObject({
        isOnline: false,
        location: '梧桐山',
        locationSupplement: '北门停车场',
      });
      await edit(id, { location: '另一个地址' }).expect(400);
      await edit(id, { locationLatitude: 21.3 }).expect(400);
      const result = await edit(id, { locationSupplement: '3楼302室' }).expect(200);
      expect(result.body.data).toMatchObject({
        location: '梧桐山',
        locationSupplement: '3楼302室',
        locationLongitude: '114.0612',
        locationLatitude: '22.5461',
      });
    });
    it('keeps older rows readable, permits unrelated edits, requires a real point to publish', async () => {
      const id = (await post({}).expect(201)).body.data.id as string;
      await prisma.activity.update({
        where: { id },
        data: { locationLongitude: null, locationLatitude: null },
      });
      const row = await request(httpServer(app))
        .get(root + '/' + id)
        .set('Authorization', adminAuth)
        .expect(200);
      expect(row.body.data).toMatchObject({
        location: '梧桐山',
        locationLongitude: null,
        locationLatitude: null,
      });
      await request(httpServer(app)).get(root).set('Authorization', adminAuth).expect(200);
      await edit(id, { title: '只改标题' }).expect(200);
      await edit(id, { locationSupplement: '入口' }).expect(400);
      expectBizError(await publish(id), BizCode.ACTIVITY_MAP_LOCATION_INVALID);
      await edit(id, { location: '深圳市梧桐山', ...activityMapPoint }).expect(200);
      await publish(id).expect(200);
    });
    it('online descriptions work without a point. Switching clears coordinates and requires a fresh selection on return', async () => {
      await post({ isOnline: true }).expect(400);
      await post({ ...withoutPoint, isOnline: true, defaultLocationRequired: true }).expect(400);
      const online = await post({ ...withoutPoint, isOnline: true, location: '视频会议室' }).expect(
        201,
      );
      expect(online.body.data).toMatchObject({
        isOnline: true,
        location: '视频会议室',
        locationLongitude: null,
        locationLatitude: null,
      });
      await publish(online.body.data.id as string).expect(200);
      const id = (await post({ locationSupplement: '北门' }).expect(201)).body.data.id as string;
      await edit(id, { isOnline: true }).expect(400);
      const switched = await edit(id, { isOnline: true, location: '直播间' }).expect(200);
      expect(switched.body.data).toMatchObject({
        isOnline: true,
        location: '直播间',
        locationLongitude: null,
        locationLatitude: null,
        locationSupplement: null,
      });
      await edit(id, { isOnline: false, location: '线下会场' }).expect(400);
      await edit(id, { isOnline: false, location: '线下会场', ...activityMapPoint }).expect(200);
    });
  });

  // ============ POST 主路径 ============

  describe('POST 主路径', () => {
    it('ADMIN 创建仅必填 → 200,statusCode=draft / publishedBy=null / cancelledBy=null', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload());
      expect(res.status).toBe(201);
      expect(res.body.code).toBe(0);
      expect(res.body.data.statusCode).toBe('draft');
      expect(res.body.data.publishedBy).toBeNull();
      expect(res.body.data.publishedAt).toBeNull();
      expect(res.body.data.cancelledBy).toBeNull();
      expect(res.body.data.cancelledAt).toBeNull();
      expect(res.body.data.cancelReason).toBeNull();
      expect(res.body.data.isPublicRegistration).toBe(true); // Prisma default
      expect(res.body.data).not.toHaveProperty('deletedAt');
    });

    it('SUPER_ADMIN 完整字段 + 经纬度 → 201,Decimal 序列化为 string', async () => {
      const content = { format: 'markdown', body: '## 介绍\n\n- 活动安排' };
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', superAdminAuth)
        .send(
          baseCreatePayload({
            title: '完整字段活动',
            description: '说明',
            capacity: 20,
            genderRequirementCode: activeGenderRequirementCode,
            registrationDeadline: '2026-05-30T23:59:59.000Z',
            registrationNotes: '请提前报名',
            isPublicRegistration: true,
            // P2-14 刀 A:create 不再收 coverImageUrl / galleryImageUrls 裸 URL 字段
            // (附件必须先归属本活动,而创建那一刻活动还不存在)。改走
            // PUT :id/cover 与 PUT :id/gallery,覆盖在 activity-cover-attachment.e2e-spec.ts。
            content,
            registrationSchema: { fields: [] },
            locationLongitude: 114.123456,
            locationLatitude: 22.654321,
          }),
        );
      expect(res.status).toBe(201);
      expect(res.body.data.capacity).toBe(20);
      expect(typeof res.body.data.locationLongitude).toBe('string');
      expect(typeof res.body.data.locationLatitude).toBe('string');
      // 新建活动尚未设封面 / 图集 ⇒ 出参分别是 null 与空数组(不再是回显入参的裸 URL)。
      expect(res.body.data.coverImageUrl).toBeNull();
      expect(res.body.data.galleryImageUrls).toEqual([]);
      expect(res.body.data.content).toEqual(content);
    });

    it('根节点 organizationId → ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ organizationId: rootOrgId }));
      expectBizError(res, BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN);
    });

    it('organizationId 不存在 → ORGANIZATION_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ organizationId: 'cl0000000000000000000000' }));
      expectBizError(res, BizCode.ORGANIZATION_NOT_FOUND);
    });

    it('不能为停用组织新建普通活动', async () => {
      const title = 'AUD-0041 不应创建';
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title, organizationId: inactiveOrgId }));
      expectBizError(res, BizCode.ORGANIZATION_INACTIVE);
      expect(await prisma.activity.count({ where: { title } })).toBe(0);
    });

    it('activityTypeCode 不存在 → ACTIVITY_TYPE_CODE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ activityTypeCode: 'no-such-type' }));
      expectBizError(res, BizCode.ACTIVITY_TYPE_CODE_INVALID);
    });

    it('activityTypeCode INACTIVE → ACTIVITY_TYPE_CODE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ activityTypeCode: inactiveActivityTypeCode }));
      expectBizError(res, BizCode.ACTIVITY_TYPE_CODE_INVALID);
    });

    it('genderRequirementCode 不存在 → ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ genderRequirementCode: 'no-such-gr' }));
      expectBizError(res, BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID);
    });

    it('genderRequirementCode INACTIVE → ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ genderRequirementCode: inactiveGenderRequirementCode }));
      expectBizError(res, BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID);
    });

    it('startAt >= endAt → ACTIVITY_START_END_INVALID', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(
          baseCreatePayload({
            startAt: '2026-06-01T12:00:00.000Z',
            endAt: '2026-06-01T12:00:00.000Z',
          }),
        );
      expectBizError(res, BizCode.ACTIVITY_START_END_INVALID);
    });

    it('startAt > endAt → ACTIVITY_START_END_INVALID', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(
          baseCreatePayload({
            startAt: '2026-06-01T13:00:00.000Z',
            endAt: '2026-06-01T12:00:00.000Z',
          }),
        );
      expectBizError(res, BizCode.ACTIVITY_START_END_INVALID);
    });

    it('缺 title → 400', async () => {
      const payload = baseCreatePayload();
      delete payload.title;
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(payload);
      expect(res.status).toBe(400);
    });

    it('缺 organizationId → 400', async () => {
      const payload = baseCreatePayload();
      delete payload.organizationId;
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(payload);
      expect(res.status).toBe(400);
    });

    it('non-whitelisted statusCode → 400', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ statusCode: 'published' }));
      expect(res.status).toBe(400);
    });

    it('non-whitelisted publishedBy → 400', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ publishedBy: 'cl0000000000000000000000' }));
      expect(res.status).toBe(400);
    });

    it('non-whitelisted cancelledBy → 400', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ cancelledBy: 'cl0000000000000000000000' }));
      expect(res.status).toBe(400);
    });

    it('non-whitelisted cancelReason(应通过 /cancel 接口写入)→ 400', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ cancelReason: '禁止透传' }));
      expect(res.status).toBe(400);
    });

    it('capacity < 1 → 400', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ capacity: 0 }));
      expect(res.status).toBe(400);
    });

    it('registrationDeadline > endAt → ACTIVITY_REGISTRATION_DEADLINE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ registrationDeadline: '2099-06-01T12:00:00.001Z' }));
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_DEADLINE_INVALID);
    });

    it('locationLongitude 精度 > 7 位 → 400', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ locationLongitude: 114.12345678 }));
      expect(res.status).toBe(400);
    });

    it('Q-A13 extras 不在 Activity DTO 中,传入应被白名单拒绝 → 400', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ extras: { foo: 1 } }));
      expect(res.status).toBe(400);
    });

    it('Q-A13 registrationSchema 任意对象通过(@IsObject)', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ registrationSchema: { random: 'shape', arr: [1, 2] } }));
      expect(res.status).toBe(201);
      expect(res.body.data.registrationSchema).toEqual({ random: 'shape', arr: [1, 2] });
    });

    it('Q-A13 registrationSchema 非对象(string)→ 400', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ registrationSchema: 'plain string' }));
      expect(res.status).toBe(400);
    });
  });

  // ============ GET list + Role 过滤 ============

  describe('GET list + Q-A7 Role 过滤', () => {
    let draftId: string;
    let publishedId: string;
    let cancelledId: string;

    beforeAll(async () => {
      // 造一组状态:1 draft / 1 published / 1 cancelled
      const draft = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'LIST-DRAFT' }));
      draftId = draft.body.data.id;

      const pubCreate = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'LIST-PUB' }));
      publishedId = pubCreate.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${publishedId}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });

      const cancelCreate = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'LIST-CANCEL' }));
      cancelledId = cancelCreate.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelledId}/cancel`)
        .set('Authorization', adminAuth)
        .send({ cancelReason: '用于列表测试' });
    });

    it('ADMIN 列表见所有状态(含 draft / cancelled)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      const ids: string[] = (res.body.data.items as Array<{ id: string }>).map((i) => i.id);
      expect(ids).toEqual(expect.arrayContaining([draftId, publishedId, cancelledId]));
    });

    it('USER 列表只见 published / completed(Q-A7)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .set('Authorization', userAuth);
      expect(res.status).toBe(200);
      const statuses = (res.body.data.items as Array<{ statusCode: string }>).map(
        (i) => i.statusCode,
      );
      for (const s of statuses) {
        expect(['published', 'completed']).toContain(s);
      }
    });

    it('USER 传 statusCode=draft 仍被 service 强制过滤(只见 published)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .query({ statusCode: 'draft' })
        .set('Authorization', userAuth);
      expect(res.status).toBe(200);
      const statuses = (res.body.data.items as Array<{ statusCode: string }>).map(
        (i) => i.statusCode,
      );
      for (const s of statuses) {
        expect(['published', 'completed']).toContain(s);
      }
    });

    it('分页参数生效', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .query({ page: 1, pageSize: 2 })
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.items.length).toBeLessThanOrEqual(2);
      expect(res.body.data.page).toBe(1);
      expect(res.body.data.pageSize).toBe(2);
      expect(typeof res.body.data.total).toBe('number');
    });
  });

  // ============ F1/A6 搜索 & 选择器(admin-api-fe-integration-roadmap.md §4 A6)============

  describe('list 增强(q/dateFrom/dateTo/includeDescendants/includeStats)+ GET /options', () => {
    let statsParentOrgId: string;
    let statsChildOrgId: string;
    let activityInParent: string;
    let activityInChild: string;

    const createOrg = async (name: string, parentId: string) => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/organizations')
        .set('Authorization', superAdminAuth)
        .send({ name, parentId, nodeTypeCode: 'demo-child' });
      expect(res.status).toBe(201);
      return res.body.data.id as string;
    };

    beforeAll(async () => {
      // 独立子树(经真实 API 建,保证 closure 正确);挂在既有 childOrgId 之下,不动 rootOrgId 单根状态。
      statsParentOrgId = await createOrg('F1统计父组织', childOrgId);
      statsChildOrgId = await createOrg('F1统计子组织', statsParentOrgId);

      const parentAct = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(
          baseCreatePayload({
            title: 'F1统计唯一标题ABC',
            organizationId: statsParentOrgId,
            startAt: '2099-03-01T08:00:00.000Z',
            endAt: '2099-03-01T12:00:00.000Z',
          }),
        );
      activityInParent = parentAct.body.data.id;

      const childAct = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(
          baseCreatePayload({
            title: 'F1子组织活动',
            organizationId: statsChildOrgId,
            startAt: '2099-06-01T08:00:00.000Z',
            endAt: '2099-06-01T12:00:00.000Z',
          }),
        );
      activityInChild = childAct.body.data.id;

      // 给 activityInParent 加一条报名,供 includeStats 聚合断言。
      const member = await prisma.member.create({
        data: { memberNo: 'f1stats-mem-1', ...memberIdentityData('F1统计队员') },
      });
      await prisma.activityRegistration.create({
        data: { activityId: activityInParent, memberId: member.id, statusCode: 'pending' },
      });
    });

    it('q 模糊命中 title', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .query({ q: '统计唯一标题ABC' })
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      const ids = (res.body.data.items as Array<{ id: string }>).map((i) => i.id);
      expect(ids).toEqual([activityInParent]);
    });

    it('dateFrom/dateTo 按 startAt 区间过滤(含边界)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .query({ dateFrom: '2099-02-01T00:00:00.000Z', dateTo: '2099-04-01T00:00:00.000Z' })
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      const ids = (res.body.data.items as Array<{ id: string }>).map((i) => i.id);
      expect(ids).toContain(activityInParent);
      expect(ids).not.toContain(activityInChild);
    });

    it('organizationId + includeDescendants 展开后代组织', async () => {
      const parentOnly = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .query({ organizationId: statsParentOrgId })
        .set('Authorization', adminAuth);
      const parentOnlyIds = (parentOnly.body.data.items as Array<{ id: string }>).map((i) => i.id);
      expect(parentOnlyIds).toContain(activityInParent);
      expect(parentOnlyIds).not.toContain(activityInChild);

      const withDescendants = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .query({ organizationId: statsParentOrgId, includeDescendants: 'true' })
        .set('Authorization', adminAuth);
      expect(withDescendants.status).toBe(200);
      const ids = (withDescendants.body.data.items as Array<{ id: string }>).map((i) => i.id);
      expect(ids).toEqual(expect.arrayContaining([activityInParent, activityInChild]));
    });

    it('includeStats=true 附带 registrationCount(批量聚合);默认省略', async () => {
      const withStats = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .query({ organizationId: statsParentOrgId, includeStats: 'true' })
        .set('Authorization', adminAuth);
      expect(withStats.status).toBe(200);
      const item = (
        withStats.body.data.items as Array<{
          id: string;
          registrationCount: number;
        }>
      ).find((i) => i.id === activityInParent);
      expect(item).toMatchObject({ registrationCount: 1 });
      expect(item).not.toHaveProperty('attendanceSheetCount');

      const withoutStats = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .query({ organizationId: statsParentOrgId })
        .set('Authorization', adminAuth);
      const plainItem = (withoutStats.body.data.items as Array<Record<string, unknown>>).find(
        (i) => i.id === activityInParent,
      );
      expect(plainItem).not.toHaveProperty('registrationCount');
      expect(plainItem).not.toHaveProperty('attendanceSheetCount');
    });

    it('GET /options → 200,items 含 {id,label,startAt,statusCode},label=title,[auth]仅登录', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities/options')
        .query({ q: '统计唯一标题ABC' })
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.data as object).sort()).toEqual(['items']);
      expect(res.body.data.items).toEqual([
        {
          id: activityInParent,
          label: 'F1统计唯一标题ABC',
          startAt: '2099-03-01T08:00:00.000Z',
          statusCode: 'draft',
        },
      ]);
    });

    it('/options 对 USER 角色同样强制只见 published/completed(镜像 list Q-A7)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities/options')
        .query({ q: '统计唯一标题ABC' })
        .set('Authorization', userAuth);
      // draft 状态,USER 不可见 → q 命中但强制状态过滤后为空
      expect(res.status).toBe(200);
      expect(res.body.data.items).toEqual([]);
    });

    it('未登录调用 /options → 401', async () => {
      const res = await request(httpServer(app)).get('/api/admin/v1/activities/options');
      expectBizError(res, BizCode.UNAUTHORIZED);
    });
  });

  // ============ GET detail + Role 过滤 ============

  describe('GET detail + Q-A7 Role 过滤', () => {
    let draftId: string;
    let publishedId: string;

    beforeAll(async () => {
      const d = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'DETAIL-DRAFT' }));
      draftId = d.body.data.id;

      const p = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'DETAIL-PUB' }));
      publishedId = p.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${publishedId}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
    });

    it('ADMIN 详情:draft 可见', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${draftId}`)
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('draft');
    });

    it('USER 详情:draft → 404(避免存在性泄漏)', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${draftId}`)
        .set('Authorization', userAuth);
      expectBizError(res, BizCode.ACTIVITY_NOT_FOUND);
    });

    it('USER 详情:published 可见', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${publishedId}`)
        .set('Authorization', userAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('published');
    });

    it('不存在 id → ACTIVITY_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities/cl0000000000000000000000')
        .set('Authorization', adminAuth);
      expectBizError(res, BizCode.ACTIVITY_NOT_FOUND);
    });
  });

  // ============ PATCH update ============

  describe('PATCH update', () => {
    let id: string;

    beforeAll(async () => {
      const r = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'UPDATE-TARGET' }));
      id = r.body.data.id;
    });

    it('部分更新 title / location → 200', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth)
        .send({
          title: '新标题',
          location: '新地点',
          locationLongitude: 114.12,
          locationLatitude: 22.68,
        });
      expect(res.status).toBe(200);
      expect(res.body.data.title).toBe('新标题');
      expect(res.body.data.location).toBe('新地点');
    });

    it('保险 rollout gate=false：已有 live 报名仍保持旧行为，可改保险标记与活动时段', async () => {
      expect(app.get(InsuranceRequirementService).isEnforcementEnabled()).toBe(false);
      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(
          baseCreatePayload({
            title: 'INSURANCE-LIFECYCLE-GATE-OFF',
            requiresInsurance: true,
          }),
        );
      const activityId = created.body.data.id as string;
      const member = await prisma.member.create({
        data: {
          memberNo: `insurance-lifecycle-off-${Date.now()}`,
          ...memberIdentityData('保险生命周期兼容态'),
        },
        select: { id: true },
      });
      await prisma.activityRegistration.create({
        data: { activityId, memberId: member.id, statusCode: 'pending' },
      });

      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${activityId}`)
        .set('Authorization', adminAuth)
        .send({
          requiresInsurance: false,
          startAt: '2099-06-01T07:00:00.000Z',
        });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        requiresInsurance: false,
        startAt: '2099-06-01T07:00:00.000Z',
      });
    });

    it('更新 startAt 但 endAt 不变 → 起止合并复校(失败 → 20015)', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth)
        .send({ startAt: '2099-06-01T15:00:00.000Z' });
      expectBizError(res, BizCode.ACTIVITY_START_END_INVALID);
    });

    it('中途截止随草稿保存，缩短不能越过原截止，延期不擅改截止', async () => {
      const registrationDeadline = '2099-06-01T10:00:00.000Z';
      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ registrationDeadline }))
        .expect(201);
      const activityId = created.body.data.id as string;
      const patch = (body: Record<string, unknown>) =>
        request(httpServer(app))
          .patch('/api/admin/v1/activities/' + activityId)
          .set('Authorization', adminAuth)
          .send(body);
      expectBizError(
        await patch({ endAt: '2099-06-01T09:59:59.999Z' }),
        BizCode.ACTIVITY_REGISTRATION_DEADLINE_INVALID,
      );
      const read = () => prisma.activity.findUniqueOrThrow({ where: { id: activityId } });
      expect(await read()).toMatchObject({
        endAt: new Date('2099-06-01T12:00:00.000Z'),
        registrationDeadline: new Date(registrationDeadline),
      });
      await patch({ title: '只改名称' }).expect(200);
      expect((await read()).registrationDeadline?.toISOString()).toBe(registrationDeadline);
      await patch({ endAt: '2099-06-01T13:00:00.000Z' }).expect(200);
      expect((await read()).registrationDeadline?.toISOString()).toBe(registrationDeadline);
      await patch({ endAt: registrationDeadline, registrationDeadline }).expect(200);
      expect((await read()).endAt.toISOString()).toBe(registrationDeadline);
      await patch({ registrationDeadline: null }).expect(200);
      expect((await read()).registrationDeadline).toBeNull();
    });

    it('更新 registrationDeadline 超过合并后的 endAt → 20016', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth)
        .send({ registrationDeadline: '2099-06-01T12:00:00.001Z' });
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_DEADLINE_INVALID);
    });

    it('F3: 活动改窗若使任一 live 岗位越窗 → 复用 20017 且活动窗不变', async () => {
      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'POSITION-WINDOW-PARENT' }));
      const activityId = created.body.data.id as string;
      await prisma.activityPosition.create({
        data: {
          activityId,
          name: '岗位独立窗',
          attendanceRoleCode: 'member',
          startAt: new Date('2099-06-01T09:00:00.000Z'),
          endAt: new Date('2099-06-01T11:00:00.000Z'),
        },
      });

      const startOutside = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${activityId}`)
        .set('Authorization', adminAuth)
        .send({ startAt: '2099-06-01T10:00:00.000Z' });
      expectBizError(startOutside, BizCode.ACTIVITY_POSITION_TIME_RANGE_INVALID);

      const endOutside = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${activityId}`)
        .set('Authorization', adminAuth)
        .send({ endAt: '2099-06-01T10:00:00.000Z' });
      expectBizError(endOutside, BizCode.ACTIVITY_POSITION_TIME_RANGE_INVALID);
      expect(
        await prisma.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: { startAt: true, endAt: true },
        }),
      ).toEqual({
        startAt: new Date('2099-06-01T08:00:00.000Z'),
        endAt: new Date('2099-06-01T12:00:00.000Z'),
      });
    });

    it('capacity 不得缩到当前 pass 报名数以下', async () => {
      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'CAPACITY-SHRINK', capacity: 3 }));
      const member1 = await prisma.member.create({
        data: { memberNo: `cap-shrink-${Date.now()}-1`, ...memberIdentityData('cap1') },
      });
      const member2 = await prisma.member.create({
        data: { memberNo: `cap-shrink-${Date.now()}-2`, ...memberIdentityData('cap2') },
      });
      await prisma.activityRegistration.createMany({
        data: [member1, member2].map((member) => ({
          activityId: created.body.data.id,
          memberId: member.id,
          statusCode: 'pass',
        })),
      });

      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${created.body.data.id}`)
        .set('Authorization', adminAuth)
        .send({ capacity: 1 });
      expectBizError(res, BizCode.ACTIVITY_CAPACITY_INVALID);
    });

    it('non-whitelisted statusCode → 400', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth)
        .send({ statusCode: 'published' });
      expect(res.status).toBe(400);
    });

    it('non-whitelisted publishedAt → 400', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth)
        .send({ publishedAt: new Date().toISOString() });
      expect(res.status).toBe(400);
    });

    it('non-whitelisted cancelReason(应走 cancel 接口)→ 400', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth)
        .send({ cancelReason: '禁止透传' });
      expect(res.status).toBe(400);
    });

    it('activityTypeCode invalid → ACTIVITY_TYPE_CODE_INVALID', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth)
        .send({ activityTypeCode: 'no-such' });
      expectBizError(res, BizCode.ACTIVITY_TYPE_CODE_INVALID);
    });

    it('不能迁入停用组织，既有活动可编辑其他资料', async () => {
      const denied = await request(httpServer(app))
        .patch('/api/admin/v1/activities/' + id)
        .set('Authorization', adminAuth)
        .send({ organizationId: inactiveOrgId });
      expectBizError(denied, BizCode.ORGANIZATION_INACTIVE);
      expect(await prisma.activity.findUnique({ where: { id } })).toMatchObject({
        organizationId: childOrgId,
      });

      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: '活动创建后承办组织停用' }))
        .expect(201);
      const historical = await prisma.activity.update({
        where: { id: created.body.data.id as string },
        data: { organizationId: inactiveOrgId },
        select: { id: true },
      });
      const updated = await request(httpServer(app))
        .patch('/api/admin/v1/activities/' + historical.id)
        .set('Authorization', adminAuth)
        .send({ title: '补正历史活动名称', organizationId: inactiveOrgId });
      expect(updated.status).toBe(200);
      expect(updated.body.data).toMatchObject({
        title: '补正历史活动名称',
        organizationId: inactiveOrgId,
      });
    });

    it('改 organizationId 为根节点 → ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth)
        .send({ organizationId: rootOrgId });
      expectBizError(res, BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN);
    });

    it('不存在 id → ACTIVITY_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .patch('/api/admin/v1/activities/cl0000000000000000000000')
        .set('Authorization', adminAuth)
        .send({ title: 'X' });
      expectBizError(res, BizCode.ACTIVITY_NOT_FOUND);
    });
  });

  // ============ PATCH /publish 状态机 ============

  describe('PATCH /publish', () => {
    let alreadyPublishedId: string;
    let cancelledId: string;

    beforeAll(async () => {
      const p = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'PUB-ALREADY' }));
      alreadyPublishedId = p.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${alreadyPublishedId}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });

      const c = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'PUB-CANCEL' }));
      cancelledId = c.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelledId}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
    });

    it.each([undefined, false])(
      'requiresInsuranceConfirmed=%s 仍可发布，保留活动的保险要求',
      async (confirmed) => {
        const created = await request(httpServer(app))
          .post('/api/admin/v1/activities')
          .set('Authorization', adminAuth)
          .send(baseCreatePayload({ title: 'PUB-INSURANCE', requiresInsurance: true }))
          .expect(201);
        const requestBody =
          confirmed === undefined ? {} : { requiresInsuranceConfirmed: confirmed };
        const res = await request(httpServer(app))
          .patch(`/api/admin/v1/activities/${created.body.data.id}/publish`)
          .set('Authorization', adminAuth)
          .send(requestBody)
          .expect(200);
        expect(res.body.data).toMatchObject({ statusCode: 'published', requiresInsurance: true });
      },
    );

    it('endAt 已过 → publish 拒 ACTIVITY_STATUS_INVALID', async () => {
      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(
          baseCreatePayload({
            title: 'PUB-ENDED',
            startAt: '2020-01-01T08:00:00.000Z',
            endAt: '2020-01-01T12:00:00.000Z',
          }),
        );
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${created.body.data.id}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
      expectBizError(res, BizCode.ACTIVITY_STATUS_INVALID);
    });

    it.each(['empty', 'future', 'past'])('开场后初发按截止判断 %s', async (mode) => {
      const now = Date.now();
      const offset = (hours: number) => new Date(now + hours * 3600000).toISOString();
      const registrationDeadline = mode === 'empty' ? null : offset(mode === 'future' ? 2 : -1);
      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ startAt: offset(-2), endAt: offset(6), registrationDeadline }))
        .expect(201);
      const id = created.body.data.id as string;
      const response = await request(httpServer(app))
        .patch('/api/admin/v1/activities/' + id + '/publish')
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
      if (mode === 'past') expectBizError(response, BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED);
      else expect(response.status).toBe(200);
      expect(await prisma.activity.findUniqueOrThrow({ where: { id } })).toMatchObject({
        statusCode: mode === 'past' ? 'draft' : 'published',
        registrationDeadline: registrationDeadline ? new Date(registrationDeadline) : null,
      });
    });

    it('registrationDeadline 已过 → publish 拒 20123', async () => {
      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(
          baseCreatePayload({
            title: 'PUB-DEADLINE-PAST',
            registrationDeadline: '2020-01-01T00:00:00.000Z',
          }),
        );
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${created.body.data.id}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
      expectBizError(res, BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED);
    });

    it('draft → published 成功;写 publishedBy/At', async () => {
      const created = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'PUB-DRAFT' }))
        .expect(201);
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${created.body.data.id}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('published');
      expect(res.body.data.publishedBy).toBeTruthy();
      expect(res.body.data.publishedAt).toBeTruthy();
    });

    it('再次 publish 已 published → ACTIVITY_STATUS_INVALID', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${alreadyPublishedId}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
      expectBizError(res, BizCode.ACTIVITY_STATUS_INVALID);
    });

    it('publish cancelled → ACTIVITY_STATUS_INVALID(Q-A12 / 状态机)', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelledId}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
      expectBizError(res, BizCode.ACTIVITY_STATUS_INVALID);
    });

    it('不存在 id → ACTIVITY_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .patch('/api/admin/v1/activities/cl0000000000000000000000/publish')
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
      expectBizError(res, BizCode.ACTIVITY_NOT_FOUND);
    });
  });

  // ============ PATCH /cancel 状态机 ============

  describe('PATCH /cancel', () => {
    let draftId: string;
    let publishedId: string;
    let cancelledId: string;

    beforeAll(async () => {
      const d = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'CANCEL-DRAFT' }));
      draftId = d.body.data.id;

      const p = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'CANCEL-PUB' }));
      publishedId = p.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${publishedId}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });

      const c = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'CANCEL-CANCEL' }));
      cancelledId = c.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelledId}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
    });

    it('draft → cancelled 成功;cancelReason 写入', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${draftId}/cancel`)
        .set('Authorization', adminAuth)
        .send({ cancelReason: '雨天延期' });
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('cancelled');
      expect(res.body.data.cancelReason).toBe('雨天延期');
      expect(res.body.data.cancelledBy).toBeTruthy();
      expect(res.body.data.cancelledAt).toBeTruthy();
    });

    it('published → cancelled 成功', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${publishedId}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
      expect(res.status).toBe(200);
      expect(res.body.data.statusCode).toBe('cancelled');
      expect(res.body.data.cancelReason).toBeNull();
    });

    it('cancelled → cancelled 拒绝(Q-A12 防重复)', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelledId}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
      expectBizError(res, BizCode.ACTIVITY_STATUS_INVALID);
    });
  });

  // ============ Q-A12:cancelled Activity 拒改 ============

  describe('Q-A12 cancelled 拒改', () => {
    let cancelledId: string;

    beforeAll(async () => {
      const c = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'CANCEL-LOCK' }));
      cancelledId = c.body.data.id;
      await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelledId}/cancel`)
        .set('Authorization', adminAuth)
        .send({});
    });

    it('PATCH update cancelled → ACTIVITY_STATUS_INVALID', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelledId}`)
        .set('Authorization', adminAuth)
        .send({ title: '试图修改' });
      expectBizError(res, BizCode.ACTIVITY_STATUS_INVALID);
    });

    it('PATCH publish cancelled → ACTIVITY_STATUS_INVALID', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/activities/${cancelledId}/publish`)
        .set('Authorization', adminAuth)
        .send({ requiresInsuranceConfirmed: true });
      expectBizError(res, BizCode.ACTIVITY_STATUS_INVALID);
    });

    it('DELETE cancelled → 200(D3:删除 ≠ 取消,软删允许)', async () => {
      const res = await request(httpServer(app))
        .delete(`/api/admin/v1/activities/${cancelledId}`)
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
    });
  });

  // ============ DELETE 软删 ============

  describe('DELETE 软删', () => {
    let id: string;

    beforeAll(async () => {
      const r = await request(httpServer(app))
        .post('/api/admin/v1/activities')
        .set('Authorization', adminAuth)
        .send(baseCreatePayload({ title: 'DEL-TARGET' }));
      id = r.body.data.id;
    });

    it('软删 → 200 + DB.deletedAt 非空 + 列表过滤 + 详情 NOT_FOUND', async () => {
      const del = await request(httpServer(app))
        .delete(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth);
      expect(del.status).toBe(200);

      const dbRow = await prisma.activity.findUnique({ where: { id } });
      expect(dbRow?.deletedAt).not.toBeNull();

      const detail = await request(httpServer(app))
        .get(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth);
      expectBizError(detail, BizCode.ACTIVITY_NOT_FOUND);

      const list = await request(httpServer(app))
        .get('/api/admin/v1/activities')
        .set('Authorization', adminAuth);
      const ids: string[] = (list.body.data.items as Array<{ id: string }>).map((i) => i.id);
      expect(ids).not.toContain(id);
    });

    it('再次 DELETE 已软删 → ACTIVITY_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .delete(`/api/admin/v1/activities/${id}`)
        .set('Authorization', adminAuth);
      expectBizError(res, BizCode.ACTIVITY_NOT_FOUND);
    });
  });

  // ============ IdParamDto 长度边界 ============

  describe('IdParamDto 校验', () => {
    it('短 id(< 8 字符)→ 400', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/activities/short')
        .set('Authorization', adminAuth);
      expect(res.status).toBe(400);
    });
  });
});
