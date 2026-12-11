import type { INestApplication } from '@nestjs/common';
import { MemberStatus, Prisma, Role } from '@prisma/client';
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

// Phase 2 P2-5a App /api/app/v1/my/* registrations e2e。
// 沿 docs/app-api-p2-5-registrations-review.md §13.3 + §13.4 共 ~30 用例:
//   - 通用 9 类(success / unauth / member-not-linked / inactive / soft-deleted /
//     scope-self / sensitive-field-not-returned / admin-as-member / path-stability)
//   - `/my/activities` 6 项特殊用例(multiple-reg-same-activity / all-cancelled / only-reject /
//     activity-cancelled-after-register / filter-by-registrationStatusCode / empty-list)
//
// 准入沿 §7.1 / §7.3:canUseApp=false → 403 FORBIDDEN(member 未关联 / INACTIVE / 软删 /
// Admin 无 member);**不**沿 D-P2-3-1 admin-without-member 例外。
//
// 数据范围沿 §7.6 + §11.6:where 永远含 memberId = currentUser.memberId;
// admin-as-member 走 linked-member self perspective(D-5.2);**不**因 role 看到他人。
//
// **关键铁律断言**:
//   - sensitive fields(memberId / reviewedBy / cancelledByUserId / member.memberNo /
//     member.realName / deletedAt)永不出现在 App 响应
//   - MEMBER_NOT_FOUND=15001 永不透出到 App path(由 AppIdentityResolver 拦截)
// 注:旧 v2 队员自助读路径已在 API surface 迁移(Route B)中删除,行为改由本 App 套件覆盖。

interface ResBody {
  code: number;
  message: string;
  data: Record<string, unknown>;
}

// 字段集:AppMyRegistrationListItemDto 基线 11 项 + waitlistPosition additive；仍不返 memberId。
const APP_MY_REG_LIST_KEYS = [
  'activityCoverImageUrl',
  'activityEndAt',
  'activityId',
  'activityStartAt',
  'activityTitle',
  'cancelledAt',
  'createdAt',
  'id',
  'registeredAt',
  'reviewedAt',
  'statusCode',
  'waitlistPosition',
].sort();

// GET 详情追加 sessionResults；写响应仍沿用 AppMyRegistrationDto。
const APP_MY_REG_DETAIL_KEYS = [
  'activityId',
  'activityTitle',
  'cancelReason',
  'cancelledAt',
  'createdAt',
  'extras',
  'id',
  'registeredAt',
  'reviewNote',
  'reviewedAt',
  'sessionResults',
  'statusCode',
  'updatedAt',
  'waitlistPosition',
].sort();

// AppMyActivityListItemDto 恰好 11 项(沿评审稿 §8.2.3)
const APP_MY_ACT_LIST_KEYS = [
  'activityId',
  'activityTypeCode',
  'coverImageUrl',
  'endAt',
  'location',
  'myRegisteredAt',
  'myRegistrationId',
  'myRegistrationStatusCode',
  'startAt',
  'statusCode',
  'title',
].sort();

// 禁返字段(沿 §8.2.1 / §8.2.2 / §8.2.3 + 风险 14.1)
const REG_FORBIDDEN_KEYS = [
  'memberId',
  'memberNo',
  // issue #1048 T1:`memberDisplayName` 已不可能出现,只留旧名 = 这道闸从此什么都不守。
  // 换成改名后的两个字段,App 侧「不泄露队员身份」才继续被守着。
  'memberRealName',
  'memberLabel',
  'reviewedBy',
  'cancelledByUserId',
  'deletedAt',
  'member',
];

const ACT_FORBIDDEN_KEYS = [
  'capacity',
  'registrationDeadline',
  'description',
  'registrationNotes',
  'organizationId',
  'genderRequirementCode',
  'isPublicRegistration',
  'registrationSchema',
  'galleryImageUrls',
  'content',
  'locationLongitude',
  'locationLatitude',
  'publishedBy',
  'publishedAt',
  'cancelledBy',
  'cancelledAt',
  'cancelReason',
  'deletedAt',
  'updatedAt',
  'myRegistrationCount',
];

describe('App /api/app/v1/my/* (P2-5a 只读 3 endpoint)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let childOrgId: string;
  let activityTypeCode: string;

  // 单调递增计数器,确保跨 it 用例的 username / memberNo 不撞键。
  let seq = 0;
  const nextSeq = (): string => `${++seq}-${Math.random().toString(36).slice(2, 6)}`;

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    const nodeDict = await prisma.dictType.create({
      data: { code: 'node_type', label: '节点类型' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeDict.id, code: 'p25a-root', label: '根' },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeDict.id, code: 'p25a-child', label: '子' },
    });
    const rootOrg = await prisma.organization.create({
      data: { name: 'P2-5a Root', nodeTypeCode: 'p25a-root', parentId: null },
      select: { id: true },
    });
    const childOrg = await prisma.organization.create({
      data: { name: 'P2-5a Child', nodeTypeCode: 'p25a-child', parentId: rootOrg.id },
      select: { id: true },
    });
    childOrgId = childOrg.id;

    const actTypeDict = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    const ti = await prisma.dictItem.create({
      data: { typeId: actTypeDict.id, code: 'p25a-training', label: '训练' },
      select: { code: true },
    });
    activityTypeCode = ti.code;
  });

  afterAll(async () => {
    await app.close();
  });

  // ============== helpers ==============

  async function createMember(opts: {
    memberNo: string;
    status?: MemberStatus;
    deleted?: boolean;
  }): Promise<{ id: string }> {
    return prisma.member.create({
      data: {
        memberNo: opts.memberNo,
        ...memberIdentityData('Tester'),
        status: opts.status ?? MemberStatus.ACTIVE,
        deletedAt: opts.deleted === true ? new Date() : null,
      },
      select: { id: true },
    });
  }

  async function setupLinkedUser(opts: {
    username: string;
    role?: Role;
    memberNo: string;
    memberStatus?: MemberStatus;
    memberDeleted?: boolean;
  }): Promise<{ userId: string; memberId: string; authHeader: string }> {
    const user = await createTestUser(app, {
      username: opts.username,
      role: opts.role ?? Role.USER,
    });
    const member = await createMember({
      memberNo: opts.memberNo,
      status: opts.memberStatus,
      deleted: opts.memberDeleted,
    });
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

  async function createActivity(
    state: 'draft' | 'published' | 'cancelled' | 'completed',
    titleSuffix: string,
  ): Promise<{ id: string }> {
    const base = {
      title: `P2-5a ${state} ${titleSuffix}`,
      activityTypeCode,
      organizationId: childOrgId,
      startAt: new Date('2026-07-01T08:00:00.000Z'),
      endAt: new Date('2026-07-01T12:00:00.000Z'),
      location: '梧桐山',
      // P2-14 刀 A:封面已改附件制,夹具**不再设封面**。
      // 直插一个悬空 key 会签不出 URL(没有对应 Attachment 行 ⇒ resolveDownloadUrl 返 null),
      // 看着像「设了封面」实际读出 null —— 比不设更容易误导。
      // 本 spec 只断字段**存在性**,封面的签名 / 过期 / 越权行为由
      // test/e2e/activity-cover-attachment.e2e-spec.ts 端到端覆盖。
      capacity: 30,
      // 固定远未来,与 wall-clock 解耦(镜像 #452 app-my-registrations-write 同款 fixture 修复)。
      // 本只读套件不返也不过滤 registrationDeadline(读路径仅 ownership + 软删 + status),原近未来
      // 默认值当前不 failing;但属硬编码潜在时间炸弹 → 改远未来。test/** fixture 修复,零业务行为变更。
      registrationDeadline: new Date('2099-12-31T23:59:59.000Z'),
    };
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
    if (state === 'published') {
      return prisma.activity.create({
        data: { ...base, statusCode: 'published', publishedAt: new Date() },
        select: { id: true },
      });
    }
    return prisma.activity.create({ data: { ...base, statusCode: 'draft' }, select: { id: true } });
  }

  async function createRegistration(opts: {
    memberId: string;
    activityId: string;
    statusCode: 'pending' | 'pass' | 'reject' | 'cancelled';
    reviewNote?: string;
    cancelReason?: string;
    deleted?: boolean;
    extras?: Record<string, unknown>;
  }): Promise<{ id: string }> {
    return prisma.activityRegistration.create({
      data: {
        memberId: opts.memberId,
        activityId: opts.activityId,
        statusCode: opts.statusCode,
        reviewNote: opts.reviewNote ?? null,
        cancelReason: opts.cancelReason ?? null,
        ...(opts.extras !== undefined ? { extras: opts.extras as Prisma.InputJsonValue } : {}),
        deletedAt: opts.deleted === true ? new Date() : null,
        ...(opts.statusCode === 'cancelled' ? { cancelledAt: new Date() } : {}),
        ...(opts.statusCode === 'pass' || opts.statusCode === 'reject'
          ? { reviewedAt: new Date() }
          : {}),
      },
      select: { id: true },
    });
  }

  const get = (path: string, authHeader?: string) => {
    const r = request(httpServer(app)).get(path);
    return authHeader ? r.set('Authorization', authHeader) : r;
  };

  // =====================================================
  // 1. GET /my/registrations success + 字段集
  // =====================================================

  describe('GET /my/registrations — success + 字段集', () => {
    it('200 + 字段集 12 项 + 仅本人 + 不含 sensitive 字段', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-list-${u}`,
        memberNo: `P25A-L-${u}`,
      });
      const act1 = await createActivity('published', `list-a-${u}`);
      const act2 = await createActivity('published', `list-b-${u}`);
      await createRegistration({ memberId, activityId: act1.id, statusCode: 'pending' });
      await createRegistration({
        memberId,
        activityId: act2.id,
        statusCode: 'pass',
        reviewNote: 'looks good',
      });

      const res = await get('/api/app/v1/my/registrations', authHeader);
      expect(res.status).toBe(200);
      const body = res.body as ResBody;
      expect(body.code).toBe(0);
      const data = body.data as {
        items: Array<Record<string, unknown>>;
        total: number;
        page: number;
        pageSize: number;
      };
      expect(data.page).toBe(1);
      expect(data.pageSize).toBe(20);
      expect(data.items.length).toBeGreaterThanOrEqual(2);

      for (const item of data.items) {
        expect(Object.keys(item).sort()).toEqual(APP_MY_REG_LIST_KEYS);
        for (const forbidden of REG_FORBIDDEN_KEYS) {
          expect(item).not.toHaveProperty(forbidden);
        }
        // 派生字段一定有值
        expect(typeof item.activityTitle).toBe('string');
        expect(item.activityStartAt).toBeDefined();
        expect(item.waitlistPosition).toBeNull();
      }
    });

    it('filter ?statusCode=pass 仅返 pass', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-flt-${u}`,
        memberNo: `P25A-F-${u}`,
      });
      const a = await createActivity('published', `flt-a-${u}`);
      const b = await createActivity('published', `flt-b-${u}`);
      await createRegistration({ memberId, activityId: a.id, statusCode: 'pending' });
      await createRegistration({ memberId, activityId: b.id, statusCode: 'pass' });

      const res = await get('/api/app/v1/my/registrations?statusCode=pass', authHeader);
      expect(res.status).toBe(200);
      const items = (res.body as ResBody).data.items as Array<{ statusCode: string }>;
      expect(items.length).toBeGreaterThanOrEqual(1);
      for (const it of items) {
        expect(it.statusCode).toBe('pass');
      }
    });

    it('pageSize=101 → 400', async () => {
      const u = nextSeq();
      const { authHeader } = await setupLinkedUser({
        username: `p25a-pg-${u}`,
        memberNo: `P25A-PG-${u}`,
      });
      expectBizError(
        await get('/api/app/v1/my/registrations?pageSize=101', authHeader),
        BizCode.BAD_REQUEST,
        { strictMessage: false },
      );
    });

    it('未声明 query 字段(activityId)→ 400(forbidNonWhitelisted;沿 §16.B.4 不支持 activityId filter)', async () => {
      const u = nextSeq();
      const { authHeader } = await setupLinkedUser({
        username: `p25a-fnw-${u}`,
        memberNo: `P25A-FNW-${u}`,
      });
      expectBizError(
        await get('/api/app/v1/my/registrations?activityId=cabcdef12345', authHeader),
        BizCode.BAD_REQUEST,
        { strictMessage: false },
      );
    });

    it('scope-self:不能看到他人 registration', async () => {
      const u = nextSeq();
      const me = await setupLinkedUser({
        username: `p25a-self-${u}`,
        memberNo: `P25A-SELF-${u}`,
      });
      const other = await setupLinkedUser({
        username: `p25a-other-${u}`,
        memberNo: `P25A-OTHER-${u}`,
      });
      const act = await createActivity('published', `self-${u}`);
      await createRegistration({
        memberId: me.memberId,
        activityId: act.id,
        statusCode: 'pending',
      });
      const otherReg = await createRegistration({
        memberId: other.memberId,
        activityId: act.id,
        statusCode: 'pending',
      });

      const res = await get('/api/app/v1/my/registrations?pageSize=100', me.authHeader);
      expect(res.status).toBe(200);
      const items = (res.body as ResBody).data.items as Array<{ id: string }>;
      const ids = items.map((it) => it.id);
      expect(ids).not.toContain(otherReg.id);
    });

    it('admin-as-member:ADMIN + memberId 走 self perspective,看不到他人', async () => {
      const u = nextSeq();
      const admin = await setupLinkedUser({
        username: `p25a-adm-${u}`,
        role: Role.ADMIN,
        memberNo: `P25A-ADM-${u}`,
      });
      const other = await setupLinkedUser({
        username: `p25a-other2-${u}`,
        memberNo: `P25A-O2-${u}`,
      });
      const act = await createActivity('published', `adm-${u}`);
      await createRegistration({
        memberId: admin.memberId,
        activityId: act.id,
        statusCode: 'pending',
      });
      const otherReg = await createRegistration({
        memberId: other.memberId,
        activityId: act.id,
        statusCode: 'pending',
      });

      const res = await get('/api/app/v1/my/registrations?pageSize=100', admin.authHeader);
      expect(res.status).toBe(200);
      const items = (res.body as ResBody).data.items as Array<{ id: string }>;
      expect(items.map((it) => it.id)).not.toContain(otherReg.id);
    });

    it('软删 registration 不出现在列表', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-sdel-${u}`,
        memberNo: `P25A-SDEL-${u}`,
      });
      const act = await createActivity('published', `sdel-${u}`);
      const live = await createRegistration({
        memberId,
        activityId: act.id,
        statusCode: 'pending',
      });
      const act2 = await createActivity('published', `sdel-b-${u}`);
      const deleted = await createRegistration({
        memberId,
        activityId: act2.id,
        statusCode: 'pending',
        deleted: true,
      });

      const res = await get('/api/app/v1/my/registrations?pageSize=100', authHeader);
      const items = (res.body as ResBody).data.items as Array<{ id: string }>;
      const ids = items.map((it) => it.id);
      expect(ids).toContain(live.id);
      expect(ids).not.toContain(deleted.id);
    });
  });

  // =====================================================
  // 2. GET /my/registrations/:id success + owner
  // =====================================================

  describe('GET /my/registrations/:id — detail', () => {
    it('200 + 保留旧字段、无参与身份时返回空数组、不含 sensitive', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-det-${u}`,
        memberNo: `P25A-DET-${u}`,
      });
      const act = await createActivity('published', `det-${u}`);
      const reg = await createRegistration({
        memberId,
        activityId: act.id,
        statusCode: 'reject',
        reviewNote: 'docs incomplete',
        extras: { foo: 'bar' },
      });

      const res = await get(`/api/app/v1/my/registrations/${reg.id}`, authHeader);
      expect(res.status).toBe(200);
      const data = (res.body as ResBody).data;
      expect(Object.keys(data).sort()).toEqual(APP_MY_REG_DETAIL_KEYS);
      for (const forbidden of REG_FORBIDDEN_KEYS) {
        expect(data).not.toHaveProperty(forbidden);
      }
      expect(data.id).toBe(reg.id);
      expect(data.activityTitle).toBe(`P2-5a published det-${u}`);
      expect(data.statusCode).toBe('reject');
      expect(data.waitlistPosition).toBeNull();
      expect(data.sessionResults).toEqual([]);
      // L1 对本人:reviewNote 可返
      expect(data.reviewNote).toBe('docs incomplete');
      // extras 透传(沿 D-P2-5-12 不嵌套校验)
      expect(data.extras).toEqual({ foo: 'bar' });
    });

    it('projects only the owner’s current participation results, not the pass header', async () => {
      const u = nextSeq();
      const owner = await setupLinkedUser({
        username: `p25a-sessions-${u}`,
        memberNo: `P25A-SESSIONS-${u}`,
      });
      const other = await setupLinkedUser({
        username: `p25a-sessions-other-${u}`,
        memberNo: `P25A-SESSIONS-OTHER-${u}`,
      });
      const activity = await createActivity('published', `sessions-${u}`);
      const reg = await createRegistration({
        activityId: activity.id,
        memberId: owner.memberId,
        statusCode: 'pass',
      });
      const otherReg = await createRegistration({
        activityId: activity.id,
        memberId: other.memberId,
        statusCode: 'pass',
      });
      const startAt = new Date('2099-01-01T08:00:00Z');
      const endAt = new Date('2099-01-01T12:00:00Z');
      const cases = [
        { current: 'pass', expected: 'allocated', position: '服务引导', isOwner: true },
        { current: 'settled', expected: 'allocated', isOwner: true },
        {
          current: 'waitlisted',
          expected: 'waitlisted',
          position: '不应显示的候补岗位',
          isOwner: true,
        },
        { current: 'pending', isOwner: true },
        { current: 'not_selected', expected: 'unallocated', isOwner: true },
        { current: 'cancelled', isOwner: true },
        { current: 'pass', expected: 'allocated', position: '不应显示的他人岗位', isOwner: false },
      ];
      const sessionResults = [];
      for (const [sortOrder, { current, expected, position, isOwner }] of cases.entries()) {
        const sessionName = `Projection ${sortOrder}`;
        const { id: sessionId } = await prisma.activitySession.create({
          data: {
            activityId: activity.id,
            code: `projection-${sortOrder}`,
            name: sessionName,
            sortOrder,
            startAt,
            endAt,
            checkInOpenAt: startAt,
            checkInCloseAt: new Date('2099-01-01T09:00:00Z'),
            checkOutOpenAt: new Date('2099-01-01T11:00:00Z'),
            checkOutCloseAt: endAt,
            locationText: 'Synthetic field',
            locationRequired: false,
            locationPolicySourceCode: 'activity',
            statusCode: 'scheduled',
          },
          select: { id: true },
        });
        const assigned = position
          ? await prisma.activitySessionPosition.create({
              data: {
                activityId: activity.id,
                sessionId,
                code: 'projection',
                name: position,
                attendanceRoleCode: 'volunteer',
              },
            })
          : null;
        await prisma.activityParticipationIdentity.create({
          data: {
            activityId: activity.id,
            sessionId,
            memberId: isOwner ? owner.memberId : other.memberId,
            registrationId: isOwner ? reg.id : otherReg.id,
            currentStatusCode: current,
            currentPositionId: assigned?.id,
          },
        });
        if (isOwner && expected) {
          sessionResults.push({
            sessionId,
            sessionName,
            statusCode: expected,
            positionName: expected === 'allocated' ? (position ?? null) : null,
          });
        }
      }

      await prisma.activity.update({ where: { id: activity.id }, data: { deletedAt: new Date() } });
      const path = `/api/app/v1/my/registrations/${reg.id}`;
      const response = await get(path, owner.authHeader);
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        activityTitle: `P2-5a published sessions-${u}`,
        statusCode: 'pass',
        waitlistPosition: null,
      });
      expect(response.body.data.sessionResults).toEqual(sessionResults);
      expectBizError(await get(path, other.authHeader), BizCode.ACTIVITY_REGISTRATION_NOT_FOUND);
    });

    it('他人 registration → 404 ACTIVITY_REGISTRATION_NOT_FOUND(防侧信道)', async () => {
      const u = nextSeq();
      const me = await setupLinkedUser({
        username: `p25a-ownme-${u}`,
        memberNo: `P25A-OWNME-${u}`,
      });
      const other = await setupLinkedUser({
        username: `p25a-ownot-${u}`,
        memberNo: `P25A-OWNOT-${u}`,
      });
      const act = await createActivity('published', `own-${u}`);
      const otherReg = await createRegistration({
        memberId: other.memberId,
        activityId: act.id,
        statusCode: 'pending',
      });

      expectBizError(
        await get(`/api/app/v1/my/registrations/${otherReg.id}`, me.authHeader),
        BizCode.ACTIVITY_REGISTRATION_NOT_FOUND,
      );
    });

    it('不存在的 id → 404', async () => {
      const u = nextSeq();
      const { authHeader } = await setupLinkedUser({
        username: `p25a-nf-${u}`,
        memberNo: `P25A-NF-${u}`,
      });
      expectBizError(
        await get('/api/app/v1/my/registrations/cnonexistent00000', authHeader),
        BizCode.ACTIVITY_REGISTRATION_NOT_FOUND,
      );
    });

    it('软删 registration → 404', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-dets-${u}`,
        memberNo: `P25A-DETS-${u}`,
      });
      const act = await createActivity('published', `dets-${u}`);
      const reg = await createRegistration({
        memberId,
        activityId: act.id,
        statusCode: 'pending',
        deleted: true,
      });
      expectBizError(
        await get(`/api/app/v1/my/registrations/${reg.id}`, authHeader),
        BizCode.ACTIVITY_REGISTRATION_NOT_FOUND,
      );
    });

    it('IdParamDto 校验 → 400', async () => {
      const u = nextSeq();
      const { authHeader } = await setupLinkedUser({
        username: `p25a-iderr-${u}`,
        memberNo: `P25A-IDE-${u}`,
      });
      expectBizError(await get('/api/app/v1/my/registrations/x', authHeader), BizCode.BAD_REQUEST, {
        strictMessage: false,
      });
    });
  });

  // =====================================================
  // 3. GET /my/activities — success + derivation rules
  // =====================================================

  describe('GET /my/activities — 汇总', () => {
    it('200 + 字段集恰好 11 + 排除 forbidden', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-mya-${u}`,
        memberNo: `P25A-MYA-${u}`,
      });
      const act1 = await createActivity('published', `mya-a-${u}`);
      const act2 = await createActivity('published', `mya-b-${u}`);
      await createRegistration({ memberId, activityId: act1.id, statusCode: 'pending' });
      await createRegistration({ memberId, activityId: act2.id, statusCode: 'pass' });

      const res = await get('/api/app/v1/my/activities', authHeader);
      expect(res.status).toBe(200);
      const data = (res.body as ResBody).data as {
        items: Array<Record<string, unknown>>;
        total: number;
      };
      expect(data.items.length).toBeGreaterThanOrEqual(2);
      expect(data.total).toBeGreaterThanOrEqual(2);
      for (const item of data.items) {
        expect(Object.keys(item).sort()).toEqual(APP_MY_ACT_LIST_KEYS);
        for (const f of ACT_FORBIDDEN_KEYS) {
          expect(item).not.toHaveProperty(f);
        }
      }
    });

    it('AUD-0256 applies the primary place audience to my activities without changing registration status', async () => {
      const { memberId, authHeader } = await setupLinkedUser({
        username: 'aud0256-mine',
        memberNo: 'AUD0256-MINE',
      });
      const scenarios = [
        { code: 'staff', state: 'pass', address: '仅工作人员的合成地址', visible: '' },
        { code: 'accepted', state: 'pending', address: '录取后可见的合成地址', visible: '' },
        {
          code: 'accepted',
          state: 'pass',
          address: '已录取的合成地址',
          visible: '已录取的合成地址',
        },
        { code: 'accepted', state: 'cancelled', address: '已取消的受限地址', visible: '' },
      ] as const;
      const expected = [];
      for (const scenario of scenarios) {
        const activity = await createActivity('published', `location-${scenario.state}`);
        await prisma.activity.update({
          where: { id: activity.id },
          data: { location: scenario.address },
        });
        await prisma.activityPlace.create({
          data: {
            activityId: activity.id,
            name: scenario.address,
            roleCode: 'primary',
            addressText: scenario.address,
            visibilityCode: scenario.code,
            checkInEligible: false,
          },
        });
        await createRegistration({ memberId, activityId: activity.id, statusCode: scenario.state });
        expected.push(
          expect.objectContaining({
            activityId: activity.id,
            location: scenario.visible,
            myRegistrationStatusCode: scenario.state,
          }),
        );
      }
      const legacy = await createActivity('published', 'location-legacy');
      await createRegistration({ memberId, activityId: legacy.id, statusCode: 'pending' });
      expected.push(expect.objectContaining({ activityId: legacy.id, location: '梧桐山' }));
      const response = await get('/api/app/v1/my/activities', authHeader).expect(200);
      expect(response.body.data.items).toEqual(expect.arrayContaining(expected));
    });

    it('同一永久报名头状态更新 → 取当前 pending 状态', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-prio-${u}`,
        memberNo: `P25A-PRIO-${u}`,
      });
      const act = await createActivity('published', `prio-${u}`);
      const header = await createRegistration({
        memberId,
        activityId: act.id,
        statusCode: 'cancelled',
      });
      const active = await prisma.activityRegistration.update({
        where: { id: header.id },
        data: { statusCode: 'pending', cancelledAt: null },
        select: { id: true },
      });

      const res = await get('/api/app/v1/my/activities', authHeader);
      const items = (res.body as ResBody).data.items as Array<{
        activityId: string;
        myRegistrationId: string;
        myRegistrationStatusCode: string;
      }>;
      const row = items.find((it) => it.activityId === act.id);
      expect(row).toBeDefined();
      expect(row?.myRegistrationStatusCode).toBe('pending');
      expect(row?.myRegistrationId).toBe(active.id);
    });

    it('仅 cancelled 历史 → myRegistrationStatusCode=cancelled', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-canc-${u}`,
        memberNo: `P25A-CANC-${u}`,
      });
      const act = await createActivity('published', `canc-${u}`);
      const old = await createRegistration({
        memberId,
        activityId: act.id,
        statusCode: 'cancelled',
      });
      const res = await get('/api/app/v1/my/activities', authHeader);
      const row = (
        (res.body as ResBody).data.items as Array<{
          activityId: string;
          myRegistrationId: string;
          myRegistrationStatusCode: string;
        }>
      ).find((it) => it.activityId === act.id);
      expect(row?.myRegistrationStatusCode).toBe('cancelled');
      expect(row?.myRegistrationId).toBe(old.id);
    });

    it('仅 reject 历史 → myRegistrationStatusCode=reject', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-rej-${u}`,
        memberNo: `P25A-REJ-${u}`,
      });
      const act = await createActivity('published', `rej-${u}`);
      await createRegistration({ memberId, activityId: act.id, statusCode: 'reject' });
      const res = await get('/api/app/v1/my/activities', authHeader);
      const row = (
        (res.body as ResBody).data.items as Array<{
          activityId: string;
          myRegistrationStatusCode: string;
        }>
      ).find((it) => it.activityId === act.id);
      expect(row?.myRegistrationStatusCode).toBe('reject');
    });

    it('报名后活动被 cancelled:Activity.statusCode=cancelled + myRegistrationStatusCode 保留', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-actc-${u}`,
        memberNo: `P25A-ACTC-${u}`,
      });
      const act = await createActivity('published', `actc-${u}`);
      await createRegistration({ memberId, activityId: act.id, statusCode: 'pass' });
      // admin 取消活动
      await prisma.activity.update({
        where: { id: act.id },
        data: { statusCode: 'cancelled', cancelledAt: new Date() },
      });

      const res = await get('/api/app/v1/my/activities', authHeader);
      const row = (
        (res.body as ResBody).data.items as Array<{
          activityId: string;
          statusCode: string;
          myRegistrationStatusCode: string;
        }>
      ).find((it) => it.activityId === act.id);
      expect(row).toBeDefined();
      expect(row?.statusCode).toBe('cancelled');
      expect(row?.myRegistrationStatusCode).toBe('pass');
    });

    it('filter ?registrationStatusCode=pass 仅返 pass', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-flt2-${u}`,
        memberNo: `P25A-F2-${u}`,
      });
      const a = await createActivity('published', `flt2-a-${u}`);
      const b = await createActivity('published', `flt2-b-${u}`);
      await createRegistration({ memberId, activityId: a.id, statusCode: 'pending' });
      await createRegistration({ memberId, activityId: b.id, statusCode: 'pass' });

      const res = await get('/api/app/v1/my/activities?registrationStatusCode=pass', authHeader);
      const items = (res.body as ResBody).data.items as Array<{
        activityId: string;
        myRegistrationStatusCode: string;
      }>;
      for (const it of items) {
        expect(it.myRegistrationStatusCode).toBe('pass');
      }
      // 至少看到 b
      expect(items.map((it) => it.activityId)).toContain(b.id);
      // 不包含 a(它是 pending)
      expect(items.map((it) => it.activityId)).not.toContain(a.id);
    });

    it('empty-list:无任何 registration → items=[] / total=0', async () => {
      const u = nextSeq();
      const { authHeader } = await setupLinkedUser({
        username: `p25a-empty-${u}`,
        memberNo: `P25A-EMP-${u}`,
      });
      const res = await get('/api/app/v1/my/activities', authHeader);
      expect(res.status).toBe(200);
      const data = (res.body as ResBody).data as {
        items: unknown[];
        total: number;
        page: number;
        pageSize: number;
      };
      expect(data.items).toEqual([]);
      expect(data.total).toBe(0);
      expect(data.page).toBe(1);
      expect(data.pageSize).toBe(20);
    });

    it('全部 registration 软删 → 该活动不出现', async () => {
      const u = nextSeq();
      const { memberId, authHeader } = await setupLinkedUser({
        username: `p25a-asd-${u}`,
        memberNo: `P25A-ASD-${u}`,
      });
      const act = await createActivity('published', `asd-${u}`);
      await createRegistration({
        memberId,
        activityId: act.id,
        statusCode: 'pending',
        deleted: true,
      });
      const res = await get('/api/app/v1/my/activities', authHeader);
      const items = (res.body as ResBody).data.items as Array<{ activityId: string }>;
      expect(items.map((it) => it.activityId)).not.toContain(act.id);
    });

    it('admin-as-member:仅本人活动汇总;不因 role 看到他人', async () => {
      const u = nextSeq();
      const admin = await setupLinkedUser({
        username: `p25a-admact-${u}`,
        role: Role.ADMIN,
        memberNo: `P25A-AA-${u}`,
      });
      const other = await setupLinkedUser({
        username: `p25a-othact-${u}`,
        memberNo: `P25A-OA-${u}`,
      });
      const mine = await createActivity('published', `mine-${u}`);
      const theirs = await createActivity('published', `theirs-${u}`);
      await createRegistration({
        memberId: admin.memberId,
        activityId: mine.id,
        statusCode: 'pending',
      });
      await createRegistration({
        memberId: other.memberId,
        activityId: theirs.id,
        statusCode: 'pending',
      });

      const res = await get('/api/app/v1/my/activities?pageSize=100', admin.authHeader);
      const ids = ((res.body as ResBody).data.items as Array<{ activityId: string }>).map(
        (it) => it.activityId,
      );
      expect(ids).toContain(mine.id);
      expect(ids).not.toContain(theirs.id);
    });
  });

  // =====================================================
  // 4. unauthenticated → 401(3 endpoints × 2 cases)
  // =====================================================

  describe('unauthenticated → 401', () => {
    const PATHS = [
      '/api/app/v1/my/registrations',
      '/api/app/v1/my/registrations/cabcdef12345678',
      '/api/app/v1/my/activities',
    ];
    it.each(PATHS)('no token: %s → 401', async (path) => {
      expectBizError(await get(path), BizCode.UNAUTHORIZED);
    });
    it.each(PATHS)('bad token: %s → 401', async (path) => {
      expectBizError(await get(path, 'Bearer not-a-real-token'), BizCode.UNAUTHORIZED);
    });
  });

  // =====================================================
  // 5. canUseApp=false → 403(3 endpoints × 4 reasons)
  // =====================================================

  describe('canUseApp=false → 403(MEMBER_NOT_FOUND 不可透出)', () => {
    it('User.memberId=null → 403', async () => {
      const u = nextSeq();
      const { authHeader } = await setupUnlinkedUser(`p25a-nl-${u}`);
      for (const path of ['/api/app/v1/my/registrations', '/api/app/v1/my/activities']) {
        expectBizError(await get(path, authHeader), BizCode.FORBIDDEN);
      }
    });

    it('Member.status=INACTIVE → 403', async () => {
      const u = nextSeq();
      const { authHeader } = await setupLinkedUser({
        username: `p25a-ina-${u}`,
        memberNo: `P25A-IA-${u}`,
        memberStatus: MemberStatus.INACTIVE,
      });
      for (const path of ['/api/app/v1/my/registrations', '/api/app/v1/my/activities']) {
        expectBizError(await get(path, authHeader), BizCode.FORBIDDEN);
      }
    });

    it('Member.deletedAt != null → 403', async () => {
      const u = nextSeq();
      const { authHeader } = await setupLinkedUser({
        username: `p25a-mdel-${u}`,
        memberNo: `P25A-MDEL-${u}`,
        memberDeleted: true,
      });
      for (const path of ['/api/app/v1/my/registrations', '/api/app/v1/my/activities']) {
        expectBizError(await get(path, authHeader), BizCode.FORBIDDEN);
      }
    });

    it.each([
      ['ADMIN 无 memberId → 403', Role.ADMIN],
      ['SUPER_ADMIN 无 memberId → 403', Role.SUPER_ADMIN],
    ] as const)('admin without member: %s', async (_label, role) => {
      const u = nextSeq();
      const { authHeader } = await setupUnlinkedUser(`p25a-adm-${role.toLowerCase()}-${u}`, role);
      expectBizError(await get('/api/app/v1/my/registrations', authHeader), BizCode.FORBIDDEN);
      expectBizError(await get('/api/app/v1/my/activities', authHeader), BizCode.FORBIDDEN);
    });

    it('canUseApp=false 走 detail 也是 403,**不**透 ACTIVITY_REGISTRATION_NOT_FOUND', async () => {
      const u = nextSeq();
      const { authHeader } = await setupUnlinkedUser(`p25a-detnl-${u}`);
      expectBizError(
        await get('/api/app/v1/my/registrations/cabcdef12345678', authHeader),
        BizCode.FORBIDDEN,
      );
    });
  });
});
