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

// Phase 2 P2-4a App /api/app/v1/activities/available 列表 e2e。
// 沿 docs/app-api-p2-4-activities-review.md §10.2 九类 it block;字段集恰好 11 项(沿 §4.1)。
//
// 准入沿 §6.1:JwtAuthGuard + AppIdentityResolver.resolve + canUseApp;
// canUseApp=false → 403 FORBIDDEN(member 未关联 / INACTIVE / 软删 / Admin 无 member);
// 不沿 P2-3 admin-without-member 例外(沿 §6.2)。
//
// 可见性沿 D-P2-4-1 = A(v0.1 锁定):仅 statusCode='published' AND deletedAt IS NULL;
// draft / cancelled / completed / 软删 一律不返;query 严格 page / pageSize(沿 §9.1)。
//
// 后台列表返回活动可见范围。App 可报名列表维持原有字段集。

interface ResBody {
  code: number;
  message: string;
  data: Record<string, unknown>;
}

// 字段集恰好 11 项(沿评审稿 §4.1 v0.1 锁定)。
const APP_AVAILABLE_LIST_ITEM_KEYS = [
  'activityTypeCode',
  'capacity',
  'coverImageUrl',
  'createdAt',
  'endAt',
  'id',
  'location',
  'registrationDeadline',
  'startAt',
  'statusCode',
  'title',
].sort();

// 字段反向集合(沿评审稿 §4.2 v0.1 锁定 17 项 + admin/audit 字段)。
const FORBIDDEN_KEYS_ON_LIST_ITEM = [
  'description',
  'organizationId',
  'genderRequirementCode',
  'isPublicRegistration',
  'registrationNotes',
  'registrationSchema',
  'galleryImageUrls',
  'content',
  'locationLongitude',
  'locationLatitude',
  'updatedAt',
  'deletedAt',
  'publishedBy',
  'publishedAt',
  'cancelledBy',
  'cancelledAt',
  'cancelReason',
];

describe('App GET /api/app/v1/activities/available (P2-4a)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let childOrgId: string;
  let activityTypeCode: string;

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    // 字典 + 组织 fixture(沿 activities.e2e-spec.ts 范式;Activity FK 依赖)。
    const nodeTypeDict = await prisma.dictType.create({
      data: { code: 'node_type', label: '节点类型' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeTypeDict.id, code: 'p2-4a-root', label: '根' },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeTypeDict.id, code: 'p2-4a-child', label: '子' },
    });

    const root = await prisma.organization.create({
      data: { name: 'P2-4a Root', nodeTypeCode: 'p2-4a-root', parentId: null },
      select: { id: true },
    });
    const child = await prisma.organization.create({
      data: { name: 'P2-4a Child', nodeTypeCode: 'p2-4a-child', parentId: root.id },
      select: { id: true },
    });
    childOrgId = child.id;

    const actTypeDict = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    const actTypeActive = await prisma.dictItem.create({
      data: { typeId: actTypeDict.id, code: 'p2-4a-training', label: '训练' },
      select: { code: true },
    });
    activityTypeCode = actTypeActive.code;
  });

  afterAll(async () => {
    await app.close();
  });

  // ============== helpers ==============

  async function createActiveMember(memberNo: string, realName = '队员'): Promise<{ id: string }> {
    return prisma.member.create({
      data: {
        memberNo,
        ...memberIdentityData(realName),
        gradeCode: 'level-1',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
  }

  async function setupLinkedUser(opts: {
    username: string;
    role?: Role;
    memberNo: string;
  }): Promise<{ userId: string; memberId: string; authHeader: string }> {
    const user = await createTestUser(app, {
      username: opts.username,
      role: opts.role ?? Role.USER,
    });
    const member = await createActiveMember(opts.memberNo);
    await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    const { authHeader } = await loginAs(app, opts.username);
    return { userId: user.id, memberId: member.id, authHeader };
  }

  async function setupUnlinkedUser(
    username: string,
    role: Role = Role.USER,
  ): Promise<{ authHeader: string }> {
    await createTestUser(app, { username, role });
    return loginAs(app, username);
  }

  // 直接通过 Prisma 写 Activity 各状态;不走 controller 创建路径(避免依赖 admin 流程)。
  async function createActivity(
    state: 'draft' | 'published' | 'cancelled' | 'completed' | 'softDeleted',
    titleSuffix: string,
    isPublicRegistration = true,
  ): Promise<{ id: string }> {
    const base = {
      title: `P2-4a ${state} ${titleSuffix}`,
      activityTypeCode,
      organizationId: childOrgId,
      // 固定远未来 startAt/endAt,与 wall-clock 解耦(v0.40.0 参与域生命周期收口③:App 可报名池
      // 新增 endAt >= now 过滤;原 2026-07-01 硬编码已被墙钟越过 → 改远未来杜绝误触。已结束活动的
      // 过滤行为由本 spec 新增专门用例覆盖)。
      startAt: new Date('2099-06-01T08:00:00.000Z'),
      endAt: new Date('2099-06-01T12:00:00.000Z'),
      location: '梧桐山',
      // P2-14 刀 A:封面已改附件制,夹具**不再设封面**。
      // 直插一个悬空 key 会签不出 URL(没有对应 Attachment 行 ⇒ resolveDownloadUrl 返 null),
      // 看着像「设了封面」实际读出 null —— 比不设更容易误导。
      // 本 spec 只断字段**存在性**,封面的签名 / 过期 / 越权行为由
      // test/e2e/activity-cover-attachment.e2e-spec.ts 端到端覆盖。
      capacity: 30,
      // 固定远未来,与 wall-clock 解耦(镜像 #452 app-my-registrations-write 同款 fixture 修复)。
      registrationDeadline: new Date('2099-12-31T23:59:59.000Z'),
      isPublicRegistration,
    };
    if (state === 'draft') {
      return prisma.activity.create({
        data: { ...base, statusCode: 'draft' },
        select: { id: true },
      });
    }
    if (state === 'published') {
      return prisma.activity.create({
        data: { ...base, statusCode: 'published', publishedAt: new Date() },
        select: { id: true },
      });
    }
    if (state === 'cancelled') {
      return prisma.activity.create({
        data: {
          ...base,
          statusCode: 'cancelled',
          cancelledAt: new Date(),
          cancelReason: 'test cancel',
        },
        select: { id: true },
      });
    }
    if (state === 'completed') {
      return prisma.activity.create({
        data: { ...base, statusCode: 'completed' },
        select: { id: true },
      });
    }
    // softDeleted: published + deletedAt
    return prisma.activity.create({
      data: { ...base, statusCode: 'published', deletedAt: new Date() },
      select: { id: true },
    });
  }

  const get = (path: string, authHeader?: string) => {
    const r = request(httpServer(app)).get(path);
    return authHeader ? r.set('Authorization', authHeader) : r;
  };

  // =====================================================
  // 1. success + 字段集 + 仅 published
  // =====================================================

  describe('success + 字段集恰好 11 项', () => {
    it('200 + 所有 items statusCode=published + 字段集恰好 11', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24a_success_user',
        memberNo: 'P24A-S1',
      });
      // 至少 2 个 published,确保 list 非空
      await createActivity('published', 'A');
      await createActivity('published', 'B');

      const res = await get('/api/app/v1/activities/available', authHeader);
      expect(res.status).toBe(200);
      const body = res.body as ResBody;
      expect(body.code).toBe(0);
      expect(body.message).toBe('ok');

      const data = body.data as {
        items: Array<Record<string, unknown>>;
        total: number;
        page: number;
        pageSize: number;
      };
      expect(typeof data.total).toBe('number');
      expect(data.page).toBe(1);
      expect(data.pageSize).toBe(20);
      expect(data.items.length).toBeGreaterThanOrEqual(2);

      for (const item of data.items) {
        expect(Object.keys(item).sort()).toEqual(APP_AVAILABLE_LIST_ITEM_KEYS);
        expect(item.statusCode).toBe('published');
        for (const forbiddenKey of FORBIDDEN_KEYS_ON_LIST_ITEM) {
          expect(item).not.toHaveProperty(forbiddenKey);
        }
      }
    });
  });

  // =====================================================
  // 2. draft / cancelled / completed / 软删 全部不返
  // =====================================================

  describe('可见性: draft / cancelled / completed / soft-deleted 不返', () => {
    // 注:username 必须全小写(auth.service 登录前 trim().toLowerCase());label 同步小写
    // 避免 `softDeleted` 这类驼峰映射出大小写不一致账号查不到。
    it.each([
      ['draft', 'draft'],
      ['cancelled', 'cancelled'],
      ['completed', 'completed'],
      ['softdeleted', 'softDeleted'],
    ] as const)('%s 状态活动不出现在 list', async (label, state) => {
      const { authHeader } = await setupLinkedUser({
        username: `p24a_invisible_${label}`,
        memberNo: `P24A-INV-${label.substring(0, 3).toUpperCase()}`,
      });
      const invisible = await createActivity(state, `inv-${label}`);

      const res = await get('/api/app/v1/activities/available?pageSize=100', authHeader);
      expect(res.status).toBe(200);
      const data = res.body.data as { items: Array<{ id: string; statusCode: string }> };
      const ids = data.items.map((it) => it.id);
      expect(ids).not.toContain(invisible.id);
      // 同时正向断言:任何返回项的 statusCode 都是 published(双重保险)
      for (const it of data.items) {
        expect(it.statusCode).toBe('published');
      }
    });

    it('invite-only published 活动不出现在 available list', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24a_invite_only',
        memberNo: 'P24A-INVITE',
      });
      const inviteOnly = await createActivity('published', 'invite-only', false);

      const res = await get('/api/app/v1/activities/available?pageSize=100', authHeader);
      expect(res.status).toBe(200);
      expect(res.body.data.items.map((item: { id: string }) => item.id)).not.toContain(
        inviteOnly.id,
      );
    });

    // v0.40.0 参与域生命周期收口③:已结束(endAt < now)的 published 活动不出现在可报名池
    // (detail 口径不变,此处只测 list 过滤)。
    it('已结束(endAt < now)的 published 活动不出现在 available list', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24a_ended_activity',
        memberNo: 'P24A-ENDED',
      });
      // 一条昨日已结束的 published 活动 + 一条远未来 published 活动。
      const ended = await prisma.activity.create({
        data: {
          title: 'P2-4a ended',
          activityTypeCode,
          organizationId: childOrgId,
          startAt: new Date('2020-01-01T08:00:00.000Z'),
          endAt: new Date('2020-01-01T12:00:00.000Z'), // 远过去,必 < now
          location: '梧桐山',
          capacity: 30,
          statusCode: 'published',
          publishedAt: new Date(),
        },
        select: { id: true },
      });
      const upcoming = await createActivity('published', 'upcoming');

      const res = await get('/api/app/v1/activities/available?pageSize=100', authHeader);
      expect(res.status).toBe(200);
      const data = res.body.data as { items: Array<{ id: string }> };
      const ids = data.items.map((it) => it.id);
      expect(ids).not.toContain(ended.id); // 已结束 → 不返
      expect(ids).toContain(upcoming.id); // 未结束 → 返
    });
  });

  // =====================================================
  // 3. unauthenticated 401
  // =====================================================

  describe('unauthenticated → 401', () => {
    it.each([
      ['no token', undefined],
      ['bad token', 'Bearer not-a-real-token'],
    ])('%s → 401', async (_label, authHeader) => {
      expectBizError(
        await get('/api/app/v1/activities/available', authHeader),
        BizCode.UNAUTHORIZED,
      );
    });
  });

  // =====================================================
  // 4. member not linked → 403
  // =====================================================

  describe('member not linked / inactive / deleted → 403', () => {
    it('User.memberId=null → 403', async () => {
      const { authHeader } = await setupUnlinkedUser('p24a_user_nolink');
      expectBizError(await get('/api/app/v1/activities/available', authHeader), BizCode.FORBIDDEN);
    });

    it('Member.status=INACTIVE → 403', async () => {
      const { memberId, authHeader } = await setupLinkedUser({
        username: 'p24a_inactive',
        memberNo: 'P24A-IA',
      });
      await prisma.member.update({
        where: { id: memberId },
        data: { status: MemberStatus.INACTIVE },
      });
      expectBizError(await get('/api/app/v1/activities/available', authHeader), BizCode.FORBIDDEN);
    });

    it('Member.deletedAt!=null → 403', async () => {
      const { memberId, authHeader } = await setupLinkedUser({
        username: 'p24a_deleted',
        memberNo: 'P24A-DEL',
      });
      await prisma.member.update({ where: { id: memberId }, data: { deletedAt: new Date() } });
      expectBizError(await get('/api/app/v1/activities/available', authHeader), BizCode.FORBIDDEN);
    });
  });

  // =====================================================
  // 5. admin without member → 403(不沿 P2-3 例外)
  // =====================================================

  describe('admin without member → 403', () => {
    it.each([
      ['ADMIN 无 memberId → 403', Role.ADMIN],
      ['SUPER_ADMIN 无 memberId → 403', Role.SUPER_ADMIN],
    ] as const)('%s', async (_label, role) => {
      const { authHeader } = await setupUnlinkedUser(
        `p24a_admin_nomem_${role.toLowerCase()}`,
        role,
      );
      expectBizError(await get('/api/app/v1/activities/available', authHeader), BizCode.FORBIDDEN);
    });
  });

  // =====================================================
  // 6. admin-as-member → 200(可见集 = USER 兼队员零差异;沿 D-5.2)
  // =====================================================

  describe('admin-as-member → 200', () => {
    it('ADMIN + memberId + Member.ACTIVE → 200 + 仅 published(同 USER 兼队员)', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24a_admin_member',
        role: Role.ADMIN,
        memberNo: 'P24A-ADM',
      });
      // 同时造一个 draft,确认 admin 走 App 端点同样不见
      const draftInvisible = await createActivity('draft', 'admin-visible-test');
      await createActivity('published', 'admin-c');

      const res = await get('/api/app/v1/activities/available?pageSize=100', authHeader);
      expect(res.status).toBe(200);
      const data = res.body.data as { items: Array<{ id: string; statusCode: string }> };
      for (const item of data.items) {
        expect(item.statusCode).toBe('published');
      }
      expect(data.items.map((it) => it.id)).not.toContain(draftInvisible.id);
    });
  });

  // =====================================================
  // 7. pagination + forbidNonWhitelisted
  // =====================================================

  describe('pagination + forbidNonWhitelisted', () => {
    it('page=2 / pageSize=5 → 200 + total/page/pageSize 正确', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24a_page_user',
        memberNo: 'P24A-PG',
      });
      // 造足够多 published 活动确认分页字段语义
      for (let i = 0; i < 7; i++) {
        await createActivity('published', `pg-${i}`);
      }

      const res = await get('/api/app/v1/activities/available?page=2&pageSize=5', authHeader);
      expect(res.status).toBe(200);
      const data = res.body.data as {
        items: unknown[];
        total: number;
        page: number;
        pageSize: number;
      };
      expect(data.page).toBe(2);
      expect(data.pageSize).toBe(5);
      expect(data.total).toBeGreaterThanOrEqual(7);
    });

    it('pageSize=101 → 400(沿 PaginationQueryDto.@Max(100))', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24a_pgmax_user',
        memberNo: 'P24A-PGMAX',
      });
      expectBizError(
        await get('/api/app/v1/activities/available?pageSize=101', authHeader),
        BizCode.BAD_REQUEST,
        { strictMessage: false },
      );
    });

    // 沿 §9.1 v0 严格 2 参数;query 任何额外字段命中 forbidNonWhitelisted → 400
    it.each([
      ['statusCode=draft', 'statusCode=draft'],
      ['activityTypeCode', `activityTypeCode=${'training'}`],
      ['keyword', 'keyword=demo'],
      ['organizationId', 'organizationId=clxxx'],
      ['fromDate', 'fromDate=2026-01-01'],
      ['isPublicRegistration', 'isPublicRegistration=true'],
    ])('forbidNonWhitelisted query %s → 400', async (_label, qs) => {
      const { authHeader } = await setupLinkedUser({
        username: `p24a_q_${Math.random().toString(36).slice(2, 8)}`,
        memberNo: `P24A-Q-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      });
      expectBizError(
        await get(`/api/app/v1/activities/available?${qs}`, authHeader),
        BizCode.BAD_REQUEST,
        { strictMessage: false },
      );
    });
  });

  // =====================================================
  // 8. 后台活动列表的范围字段与状态过滤
  // =====================================================

  describe('后台 /api/admin/v1/activities 列表契约', () => {
    it('ADMIN 列表精确匹配 ActivityListItemDto，逐条返回三档可见范围及存量空值', async () => {
      const ADMIN_LIST_ITEM_KEYS = [
        'id',
        'title',
        'activityTypeCode',
        'organizationId',
        'startAt',
        'endAt',
        'location',
        'isOnline',
        'description',
        'capacity',
        'genderRequirementCode',
        'registrationDeadline',
        'statusCode',
        'phase',
        'isPublicRegistration',
        'visibilityCode',
        'requiresInsurance',
        'coverImageUrl',
        'locationLongitude',
        'locationLatitude',
        'createdAt',
        'updatedAt',
      ].sort();

      // ADMIN 不绑定队员，使用既有管理范围查看全部样本。
      // 列表已接组织数据范围:裸 ADMIN 无活动管理授权且无 memberId 时会得到空列表。
      // 按既有业务 e2e 约定补 GLOBAL 活动管理范围(与 activities.e2e-spec 相同),不放宽产品门。
      const admin = await createTestUser(app, { username: 'p24a_legacy_admin', role: Role.ADMIN });
      const bizSeed = await seedBizAdminPermissionsAndRole(app);
      await grantBizAdminToUser(app, admin.id, bizSeed.bizAdminRoleId);
      const { authHeader } = await loginAs(app, 'p24a_legacy_admin');
      const expected = new Map<string, string | null>();
      for (const visibilityCode of ['internal', 'department', 'invitation', null]) {
        const { id } = await createActivity(
          'published',
          `admin-scope-${visibilityCode ?? 'legacy'}`,
        );
        if (visibilityCode !== null) {
          await prisma.activity.update({ where: { id }, data: { visibilityCode } });
        }
        expected.set(id, visibilityCode);
      }

      const res = await get('/api/admin/v1/activities?pageSize=5&q=admin-scope-', authHeader);
      expect(res.status).toBe(200);
      const data = res.body.data as { items: Array<{ id: string; visibilityCode: string | null }> };
      expect(data.items).toHaveLength(expected.size);
      for (const item of data.items) {
        expect(Object.keys(item).sort()).toEqual(ADMIN_LIST_ITEM_KEYS);
      }
      expect(new Map(data.items.map((item) => [item.id, item.visibilityCode]))).toEqual(expected);
    });

    it('USER GET /api/admin/v1/activities Q-A7 仍仅返 published / completed', async () => {
      // 既有 USER 走 legacy 看 published + completed(沿 activities.service.ts Q-A7)
      await createTestUser(app, { username: 'p24a_legacy_user', role: Role.USER });
      const { authHeader } = await loginAs(app, 'p24a_legacy_user');
      await createActivity('published', 'legacy-u-pub');
      await createActivity('completed', 'legacy-u-cmp');
      await createActivity('draft', 'legacy-u-draft');

      const res = await get('/api/admin/v1/activities?pageSize=100', authHeader);
      expect(res.status).toBe(200);
      const data = res.body.data as { items: Array<{ statusCode: string }> };
      for (const it of data.items) {
        expect(['published', 'completed']).toContain(it.statusCode);
      }
    });
  });
});
