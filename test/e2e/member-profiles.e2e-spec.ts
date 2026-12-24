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

// V2 第一阶段批次 1 member_profiles 模块 e2e。
// 覆盖 3 接口主成功 + 关键失败:权限边界 / 1:1 unique / 字典 5 项校验 / 禁止白名单外字段。
//
// Slow-4 T2(2026-06-11,评审稿 §8 / D-S4-4):入口切到 service 层 rbac.can();
// 失败统一 RBAC_FORBIDDEN(30100)。`adminAuth` 在 beforeAll 全局 grant biz-admin,
// 业务断言零修改;细粒度判权矩阵另见 member-profiles-rbac-boundary.e2e-spec.ts。
//
// 注:reset-db 清空所有表(包括 dictionaries),每个 spec 必须自建字典(沿用 members.e2e-spec)。

describe('member-profiles 模块', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let superAdminAuth: string;
  let adminAuth: string;
  let userAuth: string;

  let memberId: string;
  let memberWithoutProfileId: string;

  // 字典 codes
  let genderCode: string;
  let documentTypeCode: string;
  let politicalStatusCode: string;
  let bloodTypeCode: string;
  let workNatureCode: string;
  let inactiveGenderCode: string;

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    await createTestUser(app, { username: 'mp-su', role: Role.SUPER_ADMIN });
    const admin = await createTestUser(app, { username: 'mp-adm', role: Role.ADMIN });
    await createTestUser(app, { username: 'mp-user', role: Role.USER });
    superAdminAuth = (await loginAs(app, 'mp-su')).authHeader;
    adminAuth = (await loginAs(app, 'mp-adm')).authHeader;
    userAuth = (await loginAs(app, 'mp-user')).authHeader;

    // Slow-4 T2:seed 36 条业务面码 + biz-admin;给 mp-adm 全局 grant(沿 org e2e 范式)
    const bizSeed = await seedBizAdminPermissionsAndRole(app);
    await grantBizAdminToUser(app, admin.id, bizSeed.bizAdminRoleId);

    // 创建 5 个字典 type + 各 1 个 ACTIVE item。沿用批次 1 草案 §12.1 必开 6 个的命名,
    // 但本 spec 只需要 service 层用到的 5 个(emergency_relation 由 emergency-contacts.spec 自建)。
    const seedDict = async (typeCode: string, itemCode: string): Promise<string> => {
      const t = await prisma.dictType.create({
        data: { code: typeCode, label: `Demo ${typeCode}` },
        select: { id: true },
      });
      const i = await prisma.dictItem.create({
        data: { typeId: t.id, code: itemCode, label: `Demo ${itemCode}` },
        select: { code: true },
      });
      return i.code;
    };

    genderCode = await seedDict('gender', 'demo-gender-male');
    documentTypeCode = await seedDict('document_type', 'demo-doc-id');
    politicalStatusCode = await seedDict('political_status', 'demo-pol-mass');
    bloodTypeCode = await seedDict('blood_type', 'demo-blood-O');
    workNatureCode = await seedDict('work_nature', 'demo-work-fulltime');

    // 一个 INACTIVE gender item(用于"INACTIVE → 拒绝"用例)
    const genderType = await prisma.dictType.findUnique({
      where: { code: 'gender' },
      select: { id: true },
    });
    const inactiveItem = await prisma.dictItem.create({
      data: {
        typeId: genderType!.id,
        code: 'demo-gender-inactive',
        label: 'Inactive',
        status: 'INACTIVE',
      },
      select: { code: true },
    });
    inactiveGenderCode = inactiveItem.code;

    // 也加上 join_source(NOT NULL,但本 spec 不直接 assert,只在 create 时需要传一个有效字符串)。
    await seedDict('join_source', 'demo-join-recruit');

    // 创建 2 个 member:一个会创建 profile,一个不会
    const m1 = await prisma.member.create({
      data: { memberNo: 'mp-m-1', ...memberIdentityData('Demo Member 1') },
      select: { id: true },
    });
    memberId = m1.id;
    const m2 = await prisma.member.create({
      data: { memberNo: 'mp-m-2', ...memberIdentityData('Demo Member 2') },
      select: { id: true },
    });
    memberWithoutProfileId = m2.id;
  });

  afterAll(async () => {
    await app.close();
  });

  const protocol = { writeProtocol: 'profile-v2' };

  // 旧版要求的完整资料。
  // issue #1048 T1:realName / joinedDate / joinSourceCode 已搬到 Member 主档,
  // 不再属于档案 DTO —— 继续传会被 forbidNonWhitelisted 打成 400。
  const completePayload = (): Record<string, unknown> => ({
    genderCode,
    birthDate: '1990-01-15T00:00:00.000Z',
    documentTypeCode,
    documentNumber: 'DEMO000000',
    mobile: '13800000001',
    email: 'demo@example.com',
    privacyConsentSigned: true,
  });

  // ============ 权限边界 ============

  describe('权限边界', () => {
    it('未登录 GET → 401', async () => {
      const res = await request(httpServer(app)).get(`/api/admin/v1/members/${memberId}/profile`);
      expectBizError(res, BizCode.UNAUTHORIZED);
    });

    it('USER GET → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/members/${memberId}/profile`)
        .set('Authorization', userAuth);
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER POST → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${memberId}/profile`)
        .set('Authorization', userAuth)
        .send({ ...protocol, ...completePayload() });
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER PATCH → 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/members/${memberId}/profile`)
        .set('Authorization', userAuth)
        .send({ ...protocol, expectedRevision: 0, genderCode });
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });
  });

  // ============ POST + GET 主路径 ============

  describe('POST + GET 主路径', () => {
    it('member 不存在 → MEMBER_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/members/cl0000000000000000000000/profile')
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload() });
      expectBizError(res, BizCode.MEMBER_NOT_FOUND);
    });

    it('ADMIN 创建(完整资料) → 201,响应不含 deletedAt', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${memberId}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload() });
      expect(res.status).toBe(201);
      expect(res.body.code).toBe(0);
      expect(res.body.data.memberId).toBe(memberId);
      expect(res.body.data.genderCode).toBe(genderCode);
      expect(res.body.data.privacyConsentSigned).toBe(true);
      expect(res.body.data).not.toHaveProperty('deletedAt');
      // 日期字段规范化为 UTC 00:00:00
      expect(res.body.data.birthDate).toMatch(/^1990-01-15T00:00:00\.000Z$/);
    });

    it('拒绝未授权却有授权日期，已授权但日期未知可建档', async () => {
      const member = await prisma.member.create({
        data: { memberNo: 'mp-aud0019-create', ...memberIdentityData('AUD-0019 Create') },
      });
      const path = `/api/admin/v1/members/${member.id}/profile`;
      const auditBefore = await prisma.auditLog.count();
      const rejected = await request(httpServer(app))
        .post(path)
        .set('Authorization', adminAuth)
        .send({ ...protocol, privacyConsentSigned: false, privacyConsentSignedAt: '2020-05-04' });
      expect({
        status: rejected.status,
        code: rejected.body.code,
        profileCount: await prisma.memberProfile.count({ where: { memberId: member.id } }),
        auditAdded: (await prisma.auditLog.count()) - auditBefore,
      }).toEqual({ status: 400, code: 40000, profileCount: 0, auditAdded: 0 });

      const created = await request(httpServer(app))
        .post(path)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), privacyConsentSignedAt: null });
      expect(created.status).toBe(201);
      expect(created.body.data.privacyConsentSignedAt).toBeNull();
    });

    it('GET 已存在 profile → 200 + 完整字段(含 medicalNotes 默认 null + exerciseMethods 空数组)', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/members/${memberId}/profile`)
        .set('Authorization', superAdminAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.memberId).toBe(memberId);
      expect(res.body.data.medicalNotes).toBeNull();
      expect(Array.isArray(res.body.data.exerciseMethods)).toBe(true);
      expect(res.body.data.exerciseMethods.length).toBe(0);
      expect(res.body.data.firstAidSkills.length).toBe(0);
      expect(res.body.data).not.toHaveProperty('deletedAt');
    });

    it('GET member 存在但未创建 profile → 200 + data: null', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/members/${memberWithoutProfileId}/profile`)
        .set('Authorization', adminAuth);
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data).toBeNull();
    });

    it('GET member 不存在 → MEMBER_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/members/cl0000000000000000000000/profile')
        .set('Authorization', adminAuth);
      expectBizError(res, BizCode.MEMBER_NOT_FOUND);
    });

    it('POST 重复创建 → MEMBER_PROFILE_ALREADY_EXISTS', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${memberId}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload() });
      expectBizError(res, BizCode.MEMBER_PROFILE_ALREADY_EXISTS);
    });

    it('POST 含 medicalNotes JSON + exerciseMethods 数组 → 201 + 字段往返', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${memberWithoutProfileId}/profile`)
        .set('Authorization', adminAuth)
        .send({
          ...protocol,
          ...completePayload(),
          medicalNotes: [
            { categoryCode: 'demo-medical-cat-1', note: '过敏史' },
            { categoryCode: 'demo-medical-cat-2' },
          ],
          exerciseMethods: ['demo-exer-run', 'demo-exer-swim'],
          firstAidSkills: ['demo-skill-cpr'],
        });
      expect(res.status).toBe(201);
      expect(res.body.data.medicalNotes).toHaveLength(2);
      expect(res.body.data.medicalNotes[0]).toEqual({
        categoryCode: 'demo-medical-cat-1',
        note: '过敏史',
      });
      expect(res.body.data.exerciseMethods).toEqual(['demo-exer-run', 'demo-exer-swim']);
      expect(res.body.data.firstAidSkills).toEqual(['demo-skill-cpr']);
    });
  });

  // ============ POST 校验 ============

  describe('POST DTO 校验', () => {
    let m3Id: string;

    beforeAll(async () => {
      const m = await prisma.member.create({
        data: { memberNo: 'mp-m-3', ...memberIdentityData('Demo 3') },
        select: { id: true },
      });
      m3Id = m.id;
    });

    it.each([
      {},
      { volunteerNo: null },
      { firstAidSkills: [] },
      { genderCode: ' ' },
      { birthDate: '2023-02-29' },
      { birthDate: '2024-02-30T00:00:00+08:00' },
      { privacyConsentSigned: 'false' },
      { privacyConsentSignedAt: '2024-01-01' },
      { mobile: '------' },
      { email: 'a@' },
      { volunteerNo: '  ' },
      { documentNumber: 'only-number' },
      { documentNumber: 'A***B', documentTypeCode: 'demo-doc-id' },
      { volunteerNo: 'test\u0000' },
      { firstAidSkills: ['\ud800'] },
      { medicalNotes: [{ categoryCode: 't', note: '\u0000' }] },
      { medicalNotes: [null] },
      { medicalNotes: [[]] },
      { medicalNotes: [{ categoryCode: ' ' }] },
    ])('空档案或格式非法的请求不落库 %#', async (payload) => {
      await request(httpServer(app))
        .post('/api/admin/v1/members/' + m3Id + '/profile')
        .set('Authorization', superAdminAuth)
        .send({ ...protocol, ...payload })
        .expect(400);
      expect(await prisma.memberProfile.count({ where: { memberId: m3Id } })).toBe(0);
    });

    it('non-whitelisted 字段(deletedAt) → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m3Id}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), deletedAt: new Date().toISOString() });
      expect(res.status).toBe(400);
    });

    it('non-whitelisted 字段(memberId) → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m3Id}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), memberId: 'cl0000000000000000000000' });
      expect(res.status).toBe(400);
    });

    it('genderCode 字典不存在 → MEMBER_PROFILE_GENDER_CODE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m3Id}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), genderCode: 'no-such-gender' });
      expectBizError(res, BizCode.MEMBER_PROFILE_GENDER_CODE_INVALID);
    });

    it('genderCode INACTIVE → MEMBER_PROFILE_GENDER_CODE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m3Id}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), genderCode: inactiveGenderCode });
      expectBizError(res, BizCode.MEMBER_PROFILE_GENDER_CODE_INVALID);
    });

    it('documentTypeCode 字典不存在 → MEMBER_PROFILE_DOCUMENT_TYPE_CODE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m3Id}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), documentTypeCode: 'no-such-doc' });
      expectBizError(res, BizCode.MEMBER_PROFILE_DOCUMENT_TYPE_CODE_INVALID);
    });

    it('email 格式非法 → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m3Id}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), email: 'not-an-email' });
      expect(res.status).toBe(400);
    });

    it('mobile 格式非法 → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m3Id}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), mobile: 'abc不是手机号' });
      expect(res.status).toBe(400);
    });

    it('birthDate 非 ISO 8601 → 400', async () => {
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m3Id}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload(), birthDate: '1990/01/15' });
      expect(res.status).toBe(400);
    });
  });

  // ============ PATCH ============

  describe('PATCH', () => {
    let mPatchId: string;
    let mPatchNoProfileId: string;
    let revision = 0;
    const patch = (data: Record<string, unknown>, auth = adminAuth) =>
      request(httpServer(app))
        .patch('/api/admin/v1/members/' + mPatchId + '/profile')
        .set('Authorization', auth)
        .send({ ...protocol, expectedRevision: revision, ...data })
        .expect((res) => {
          if (res.status === 200) revision = res.body.data.revision;
        });

    beforeAll(async () => {
      const a = await prisma.member.create({
        data: { memberNo: 'mp-m-patch', ...memberIdentityData('Patch Target') },
        select: { id: true },
      });
      mPatchId = a.id;
      // 先创一个 profile 用于 PATCH
      await request(httpServer(app))
        .post(`/api/admin/v1/members/${mPatchId}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, ...completePayload() });

      const b = await prisma.member.create({
        data: { memberNo: 'mp-m-patch-empty', ...memberIdentityData('Patch Empty') },
        select: { id: true },
      });
      mPatchNoProfileId = b.id;
    });

    it('部分字段更新 → 200', async () => {
      const res = await patch({ major: '测绘', volunteerNo: 'V123' }, superAdminAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.major).toBe('测绘');
      expect(res.body.data.volunteerNo).toBe('V123');
    });

    it('日期可明确清空，未授权和未确认不保留授权时间', async () => {
      const known = {
        privacyConsentSigned: true,
        privacyConsentSignedAt: '2024-08-09T00:00:00+08:00',
      };
      await patch(known).expect(200);
      expect((await patch({ birthDate: null }).expect(200)).body.data).toMatchObject({
        birthDate: null,
        privacyConsentSigned: true,
        privacyConsentSignedAt: '2024-08-09T00:00:00.000Z',
      });
      expect((await patch({ privacyConsentSignedAt: null }).expect(200)).body.data).toMatchObject({
        privacyConsentSigned: true,
        privacyConsentSignedAt: null,
      });
      for (const status of [false, null]) {
        await patch(known).expect(200);
        expect((await patch({ privacyConsentSigned: status }).expect(200)).body.data).toMatchObject(
          { privacyConsentSigned: status, privacyConsentSignedAt: null },
        );
        await patch({ privacyConsentSignedAt: '2024-08-10' }).expect(400);
        expect(
          (await patch({ privacyConsentSigned: true }).expect(200)).body.data
            .privacyConsentSignedAt,
        ).toBeNull();
      }
    });

    it('medicalNotes 整体替换 → 200', async () => {
      const res = await patch({
        medicalNotes: [{ categoryCode: 'demo-medical-cat-x' }],
      });
      expect(res.status).toBe(200);
      expect(res.body.data.medicalNotes).toEqual([{ categoryCode: 'demo-medical-cat-x' }]);
    });

    it('non-whitelisted 字段(id) → 400', async () => {
      const res = await patch({ id: 'cl0000000000000000000000' });
      expect(res.status).toBe(400);
    });

    it('non-whitelisted 字段(createdAt) → 400', async () => {
      const res = await patch({ createdAt: new Date().toISOString() });
      expect(res.status).toBe(400);
    });

    it('PATCH profile 不存在 → MEMBER_PROFILE_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/members/${mPatchNoProfileId}/profile`)
        .set('Authorization', adminAuth)
        .send({ ...protocol, expectedRevision: 0, major: 'X' });
      expectBizError(res, BizCode.MEMBER_PROFILE_NOT_FOUND);
    });

    it('PATCH bloodTypeCode 字典 invalid → MEMBER_PROFILE_BLOOD_TYPE_CODE_INVALID', async () => {
      const res = await patch({ bloodTypeCode: 'no-such-blood' });
      expectBizError(res, BizCode.MEMBER_PROFILE_BLOOD_TYPE_CODE_INVALID);
    });

    it('PATCH workNatureCode 有效 → 200', async () => {
      const res = await patch({ workNatureCode });
      expect(res.status).toBe(200);
      expect(res.body.data.workNatureCode).toBe(workNatureCode);
    });

    it('PATCH politicalStatusCode 有效 + bloodTypeCode 有效 → 200', async () => {
      const res = await patch({ politicalStatusCode, bloodTypeCode });
      expect(res.status).toBe(200);
      expect(res.body.data.politicalStatusCode).toBe(politicalStatusCode);
      expect(res.body.data.bloodTypeCode).toBe(bloodTypeCode);
    });

    it('PATCH member 不存在 → MEMBER_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .patch('/api/admin/v1/members/cl0000000000000000000000/profile')
        .set('Authorization', adminAuth)
        .send({ ...protocol, expectedRevision: 0, major: 'X' });
      expectBizError(res, BizCode.MEMBER_NOT_FOUND);
    });
  });

  describe('按真实掌握的资料建档及补录', () => {
    let seq = 0;
    async function setup() {
      const { id } = await prisma.member.create({
        data: { memberNo: 'mp-optional-' + ++seq, ...memberIdentityData('测试队员' + seq) },
      });
      const path = '/api/admin/v1/members/' + id + '/profile';
      // 普通编辑用上次成功读取或写入的版本。并发请求发出时各自锁定原版本，不自动重试。
      let revision = 0;
      return {
        id,
        create: (data: Record<string, unknown>) =>
          request(httpServer(app))
            .post(path)
            .set('Authorization', superAdminAuth)
            .send({ ...protocol, ...data }),
        change: (data: Record<string, unknown>) =>
          request(httpServer(app))
            .patch(path)
            .set('Authorization', superAdminAuth)
            .send({
              ...protocol,
              ...(data.writeMode === undefined ? { expectedRevision: revision } : {}),
              ...data,
            })
            .expect((res) => {
              if (res.status === 200) revision = res.body.data.revision;
            }),
        read: async () => {
          const { body } = await request(httpServer(app))
            .get(path)
            .set('Authorization', superAdminAuth)
            .expect(200);
          if (body.data) revision = body.data.revision;
          return body.data as Record<string, unknown> | null;
        },
      };
    }
    const empty = {
      genderCode: null,
      birthDate: null,
      documentTypeCode: null,
      documentNumber: null,
      mobile: null,
      email: null,
      privacyConsentSigned: null,
      privacyConsentSignedAt: null,
      volunteerNo: null,
      hasVehicle: null,
      isVeteran: null,
      noCriminalRecordSigned: null,
    };
    const birthDate = '1991-01-02T00:00:00.000Z';
    const mobile = '13800000091';
    const volunteerNo = '000019';
    it.each([
      { volunteerNo },
      { birthDate },
      { mobile },
      { birthDate, volunteerNo },
      { mobile, volunteerNo },
      { birthDate, mobile },
      { birthDate, mobile, volunteerNo },
      { email: 'a@example.org' },
      { privacyConsentSigned: false },
      { isVeteran: false },
      { noCriminalRecordSigned: false },
    ])('主档无档案到按实建档，回读无虚假默认值 %#', async (data) => {
      const { read, create } = await setup();
      expect(await read()).toBeNull();
      const expected = { ...empty, ...data, sensitiveMasked: false };
      expect((await create(data).expect(201)).body.data).toMatchObject(expected);
      expect(await read()).toMatchObject(expected);
    });

    it('新协议回传停用字典和同日授权，保留精确凭据时间；无偏移日期时间按北京解释', async () => {
      const { id, change, read } = await setup();
      const precision = new Date('2026-01-03T18:21:05.749Z');
      await prisma.memberProfile.create({
        data: {
          memberId: id,
          genderCode: inactiveGenderCode,
          privacyConsentSigned: true,
          privacyConsentSignedAt: precision,
        },
      });
      await change({
        volunteerNo,
        genderCode: inactiveGenderCode,
        privacyConsentSignedAt: '2026-01-04',
        birthDate: '1991-01-02T18:30:00',
      }).expect(200);
      expect(await read()).toMatchObject({
        volunteerNo,
        birthDate,
        genderCode: inactiveGenderCode,
        privacyConsentSignedAt: precision.toISOString(),
      });
    });

    it('完整档案只改义工号、手机号和清邮箱，登录手机号及验证时间不变', async () => {
      const { id, create, change, read } = await setup();
      const user = await createTestUser(app, { username: 'mp-independent' });
      const login = {
        memberId: id,
        phone: '13800009991',
        phoneVerifiedAt: new Date('2021-04-21T12:10:00Z'),
      };
      await prisma.user.update({ where: { id: user.id }, data: login });
      const source = completePayload();
      const saved = await create(source).expect(201);
      for (const values of [{ volunteerNo }, { mobile }, { email: null }]) {
        await change(values).expect(200);
        Object.assign(source, values);
        expect(await read()).toMatchObject(source);
      }
      await change({ mobile }).expect(200);
      await change({}).expect(200);
      const writes = await prisma.auditLog.findMany({
        where: { resourceId: saved.body.data.id, event: 'profile.write' },
        orderBy: { createdAt: 'asc' },
      });
      expect(writes).toHaveLength(4);
      expect(writes.slice(1).map((w) => w.context)).toMatchObject(
        ['volunteerNo', 'mobile', 'email'].map((field) => ({
          extra: { operation: 'update', targetMemberId: id, changedFields: [field] },
        })),
      );
      expect(writes[0]).toMatchObject({
        actorUserId: expect.any(String),
        createdAt: expect.any(Date),
      });
      for (const value of [mobile, '13800000001', 'DEMO000000', '1990-01-15', 'demo@example.com'])
        expect(JSON.stringify(writes)).not.toContain(value);
      await change({ mobile: null }).expect(200);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject(login);
    });

    it('读取到空值后另一管理员已补录，整笔条件写拒绝覆盖且不泄漏现值', async () => {
      const { id, create, read, change } = await setup();
      const saved = await create({ volunteerNo }).expect(201);
      expect(await read()).toMatchObject({
        mobile: null,
        birthDate: null,
        privacyConsentSigned: null,
        sensitiveMasked: false,
      });
      const winner = '13800008002';
      await request(httpServer(app))
        .patch('/api/admin/v1/members/' + id + '/profile')
        .set('Authorization', adminAuth)
        .send({ ...protocol, expectedRevision: 0, mobile: winner })
        .expect(200);
      const prior = await read();
      const result = await change({ writeMode: 'fill_empty', mobile, birthDate }).expect(409);
      expectBizError(result, BizCode.MEMBER_PROFILE_FILL_CONFLICT);
      for (const secret of [winner, mobile, birthDate])
        expect(JSON.stringify(result.body)).not.toContain(secret);
      expect(await read()).toEqual(prior);
      expect(await read()).toMatchObject({ mobile: winner, birthDate: null, volunteerNo });
      expect(
        await prisma.auditLog.count({
          where: { event: 'profile.write', resourceId: saved.body.data.id },
        }),
      ).toBe(2);
      // 未提供模式时仍为普通编辑，支持有意更正及清空。
      await change({ mobile }).expect(200);
      await change({ mobile: null }).expect(200);
      expect(await read()).toMatchObject({ mobile: null, volunteerNo });
    });

    it('并发条件补不同字段不会互相覆盖；同字段只有一笔成功，重复提交可回读核对', async () => {
      const { id, create, read, change } = await setup();
      const saved = await create({ major: '模拟专业' }).expect(201);
      const fill = (data: Record<string, unknown>) => change({ writeMode: 'fill_empty', ...data });
      await Promise.all([fill({ volunteerNo }).expect(200), fill({ birthDate }).expect(200)]);
      const contenders = [mobile, '13800008003'];
      const results = await Promise.all(contenders.map((value) => fill({ mobile: value })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = contenders[results.findIndex((r) => r.status === 200)];
      const expected = await read();
      expect(expected).toMatchObject({
        mobile: winner,
        volunteerNo,
        birthDate,
        privacyConsentSigned: null,
      });
      expectBizError(await fill({ mobile: winner }), BizCode.MEMBER_PROFILE_FILL_CONFLICT);
      expect(await read()).toEqual(expected);
      expect(await prisma.memberProfile.count({ where: { memberId: id } })).toBe(1);
      const writes = await prisma.auditLog.findMany({
        where: { resourceId: saved.body.data.id, event: 'profile.write' },
      });
      expect(writes).toHaveLength(4);
      expect(writes.map((w) => w.context)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            extra: expect.objectContaining({ changedFields: ['mobile'] }),
          }),
        ]),
      );
    });

    it('条件补录不把空白、空数组或 null 当成清空许可，拒绝拼错、缺值和用于 POST 的模式', async () => {
      const { create, change, read } = await setup();
      await create({ volunteerNo, writeMode: 'fill_empty' }).expect(400);
      await create({
        volunteerNo,
        isVeteran: false,
        heightCm: 0,
        privacyConsentSigned: false,
      }).expect(201);
      const original = await read();
      for (const data of [
        {},
        { volunteerNo: null },
        { volunteerNo: '' },
        { volunteerNo: '  ' },
        { mobile: null, birthDate },
        { exerciseMethods: [] },
        { writeMode: 'overwrite', volunteerNo: 'new' },
        { writeMode: null, volunteerNo: 'new' },
        { writeMode: false, volunteerNo: 'new' },
        { expectedRevision: 0, major: '不接受混合模式' },
      ])
        await change({ writeMode: 'fill_empty', ...data }).expect(400);
      for (const data of [
        { isVeteran: true },
        { heightCm: 180 },
        { privacyConsentSigned: true },
        { volunteerNo },
      ]) {
        expectBizError(
          await change({ writeMode: 'fill_empty', ...data }),
          BizCode.MEMBER_PROFILE_FILL_CONFLICT,
        );
      }
      expect(await read()).toEqual(original);
      await change({ writeMode: 'fill_empty', exerciseMethods: ['walking'], major: '演练' }).expect(
        200,
      );
      expect(await read()).toMatchObject({
        volunteerNo,
        isVeteran: false,
        heightCm: 0,
        privacyConsentSigned: false,
        exerciseMethods: ['walking'],
        major: '演练',
      });
    });

    it('新协议回传相同状态不抹掉未提交的历史日期；仅补空值也不能连带删除历史凭据', async () => {
      const { id, change, read } = await setup();
      const historical = new Date('2020-04-01T06:23:09.001Z');
      await prisma.memberProfile.create({
        data: { memberId: id, privacyConsentSigned: false, privacyConsentSignedAt: historical },
      });
      await change({ privacyConsentSigned: false, volunteerNo }).expect(200);
      expect(await read()).toMatchObject({
        volunteerNo,
        privacyConsentSigned: false,
        privacyConsentSignedAt: historical.toISOString(),
      });
      await prisma.memberProfile.update({
        where: { memberId: id },
        data: { privacyConsentSigned: null },
      });
      expectBizError(
        await change({ writeMode: 'fill_empty', privacyConsentSigned: true }),
        BizCode.MEMBER_PROFILE_FILL_CONFLICT,
      );
      expect(await read()).toMatchObject({
        privacyConsentSigned: null,
        privacyConsentSignedAt: historical.toISOString(),
      });
      await change({ privacyConsentSignedAt: null }).expect(200);
      expect(await read()).toMatchObject({
        privacyConsentSigned: null,
        privacyConsentSignedAt: null,
      });
    });

    it('按数据库最终组合检查证件，类型可先单填，号码可单改或与类型一起清空', async () => {
      const { create, change, read } = await setup();
      await create({ documentTypeCode }).expect(201);
      await change({ documentNumber: 'TEST-001' }).expect(200);
      await change({ documentTypeCode: null, volunteerNo }).expect(400);
      expect(await read()).toMatchObject({
        documentTypeCode,
        documentNumber: 'TEST-001',
        volunteerNo: null,
      });
      await change({ documentNumber: null, documentTypeCode: null }).expect(200);
      await change({ documentNumber: 'TEST-002' }).expect(400);
      expect(await read()).toMatchObject({ documentTypeCode: null, documentNumber: null });
    });

    it('同时操作不丢失其他字段，重复 POST 只创建一条，并发清类型和写号码不能拆散证件组合', async () => {
      const { create, change, read } = await setup();
      const creates = await Promise.all([
        create({ documentTypeCode }),
        create({ documentTypeCode }),
      ]);
      expect(creates.map((r) => r.status).sort()).toEqual([201, 409]);
      await Promise.all([
        change({ writeMode: 'fill_empty', volunteerNo }).expect(200),
        change({ writeMode: 'fill_empty', birthDate: '1991-01-01T16:01:00Z' }).expect(200),
      ]);
      expect(await read()).toMatchObject({ volunteerNo, birthDate });
      const writes = await Promise.all([
        change({ documentTypeCode: null }),
        change({ documentNumber: 'TEST-003' }),
      ]);
      expect(writes.map((r) => r.status).sort()).toEqual([200, 409]);
      expectBizError(
        writes.find((r) => r.status === 409)!,
        BizCode.MEMBER_PROFILE_REVISION_CONFLICT,
      );
      expect(await read()).toMatchObject(
        writes[0].status === 200
          ? { documentTypeCode: null, documentNumber: null }
          : { documentTypeCode, documentNumber: 'TEST-003' },
      );
      // 人工核对后，用最新版本执行另一笔意图，仍必须被证件组合校验拒绝。
      await change(
        writes[0].status === 200 ? { documentNumber: 'TEST-003' } : { documentTypeCode: null },
      ).expect(400);
    });

    it('补充后可清空其他选填字段，不自动联动清除车辆类型', async () => {
      const { create, change, read } = await setup();
      const values = {
        major: '救援',
        isVeteran: false,
        hasVehicle: true,
        vehicleType: '轿车',
        medicalNotes: [{ categoryCode: 'demo', note: '测试' }],
        exerciseMethods: ['a'],
        firstAidSkills: ['b'],
        noCriminalRecordSigned: true,
      };
      await create(values).expect(201);
      expect(await read()).toMatchObject(values);
      await change({ hasVehicle: null }).expect(200);
      expect(await read()).toMatchObject({ vehicleType: '轿车', hasVehicle: null });
      const cleared = Object.fromEntries(Object.keys(values).map((key) => [key, null]));
      await change(cleared).expect(200);
      expect(await read()).toMatchObject({ ...cleared, exerciseMethods: [], firstAidSkills: [] });
    });
  });
});
