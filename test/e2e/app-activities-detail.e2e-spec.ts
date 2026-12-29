import type { INestApplication } from '@nestjs/common';
import { MemberStatus, Role } from '@prisma/client';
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

// Phase 2 P2-4b App /api/app/v1/activities/:id 详情 e2e。
// 沿 docs/app-api-p2-4-activities-review.md §10.3 八类 it block;详情字段使用明确的允许集合。
//
// 准入沿 §6.1:JwtAuthGuard + AppIdentityResolver.resolve + canUseApp;
// canUseApp=false → 403 FORBIDDEN(member 未关联 / INACTIVE / 软删 / Admin 无 member);
// 不沿 P2-3 admin-without-member 例外(沿 §6.2)。
//
// 可见性沿 D-P2-4-1 = A(v0.1 锁定):仅 statusCode='published' AND deletedAt IS NULL;
// draft / cancelled / completed / 软删 / 不存在 id 统一 → 404 ACTIVITY_NOT_FOUND
// (沿 D-P2-4-3 v0.1 锁定;避免存在性侧信道)。
//
// 旧 /api/admin/v1/activities/:id 行为**逐字不变**(沿 §11.4 + 风险表 13.12)。

interface ResBody {
  code: number;
  message: string;
  data: Record<string, unknown>;
}

// 详情允许集合包括性别、保险、通过数、时间阶段与 Markdown 正文。
const APP_DETAIL_KEYS = [
  'activityTypeCode',
  'allocationMode',
  'capacity',
  'content',
  'coverImageUrl',
  'createdAt',
  'description',
  'endAt',
  'formVersion',
  'genderRequirementCode',
  'id',
  'location',
  'isOnline',
  'locationSupplement',
  'myInvitations',
  'passCount',
  'publicRegistrationOpen',
  'phase',
  'registrationDeadline',
  'registrationMode',
  'visibilityCode',
  'registrationNotes',
  'registrationForm',
  'qualification',
  'requiresInsurance',
  'sessions',
  'startAt',
  'statusCode',
  'title',
].sort();

// 字段反向集合(沿评审稿 §5.2 v0.1 锁定 + admin/audit 字段)。
const FORBIDDEN_KEYS_ON_DETAIL = [
  'registrationSchema',
  'galleryImageUrls',
  'locationLongitude',
  'locationLatitude',
  'updatedAt',
  'organizationId',
  'isPublicRegistration',
  'deletedAt',
  'publishedBy',
  'publishedAt',
  'cancelledBy',
  'cancelledAt',
  'cancelReason',
];

describe('App GET /api/app/v1/activities/:id (P2-4b)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let childOrgId: string;
  let activityTypeCode: string;

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    // 字典 + 组织 fixture(沿 app-activities-available.e2e-spec.ts 范式)。
    const nodeTypeDict = await prisma.dictType.create({
      data: { code: 'node_type', label: '节点类型' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeTypeDict.id, code: 'p2-4b-root', label: '根' },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeTypeDict.id, code: 'p2-4b-child', label: '子' },
    });

    const root = await prisma.organization.create({
      data: { name: 'P2-4b Root', nodeTypeCode: 'p2-4b-root', parentId: null },
      select: { id: true },
    });
    const child = await prisma.organization.create({
      data: { name: 'P2-4b Child', nodeTypeCode: 'p2-4b-child', parentId: root.id },
      select: { id: true },
    });
    childOrgId = child.id;

    const actTypeDict = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    const actTypeActive = await prisma.dictItem.create({
      data: { typeId: actTypeDict.id, code: 'p2-4b-training', label: '训练' },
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
  ): Promise<{ id: string }> {
    const base = {
      title: `P2-4b ${state} ${titleSuffix}`,
      activityTypeCode,
      organizationId: childOrgId,
      startAt: new Date('2026-07-01T08:00:00.000Z'),
      endAt: new Date('2026-07-01T12:00:00.000Z'),
      location: '梧桐山',
      description: 'P2-4b 详情测试用活动描述',
      registrationNotes: 'P2-4b 报名须知',
      // P2-14 刀 A:封面已改附件制,夹具**不再设封面**。
      // 直插一个悬空 key 会签不出 URL(没有对应 Attachment 行 ⇒ resolveDownloadUrl 返 null),
      // 看着像「设了封面」实际读出 null —— 比不设更容易误导。
      // 本 spec 只断字段**存在性**,封面的签名 / 过期 / 越权行为由
      // test/e2e/activity-cover-attachment.e2e-spec.ts 端到端覆盖。
      capacity: 30,
      // 固定远未来,与 wall-clock 解耦(镜像 #452 app-my-registrations-write 同款 fixture 修复)。
      // 详情可见性仅 statusCode='published' + 未软删,不按截止闸过滤,原近未来默认值当前不 failing;
      // 但属硬编码潜在时间炸弹 → 改远未来杜绝墙钟越过误触。test/** fixture 修复,零业务行为变更。
      registrationDeadline: new Date('2099-12-31T23:59:59.000Z'),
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

  it.each(['internal', null, 'department'])(
    '已绑定在册成员可看 %s，未设等级条件时均可自助报名',
    async (visibilityCode) => {
      const label = visibilityCode ?? 'legacy';
      const { authHeader, memberId, userId } = await setupLinkedUser({
        username: `p24b_${label}_registration`,
        memberNo: `P24B-${label}-REG`,
      });
      if (visibilityCode === 'department') {
        await prisma.memberOrganizationMembership.create({
          data: { memberId, organizationId: childOrgId },
        });
      }
      const title = `${label}-public-registration`;
      const activity = await createActivity('published', title);
      await prisma.activity.update({
        where: { id: activity.id },
        data: {
          visibilityCode,
          isPublicRegistration: true,
          startAt: new Date('2099-06-01T08:00:00.000Z'),
          endAt: new Date('2099-06-01T12:00:00.000Z'),
          registrationDeadline: null,
        },
      });
      const path = `/api/app/v1/activities/${activity.id}`;
      const directory = () => get(`/api/app/v1/activities?q=${title}`, authHeader);
      const submit = () =>
        request(httpServer(app))
          .post(`${path}/registrations`)
          .set('Authorization', authHeader)
          .send({
            operationKey: `${title}-0001`,
            formVersion: null,
            answers: [],
            preferences: [],
          });

      for (const gradeCode of ['reserve', 'volunteer', null]) {
        await prisma.member.update({ where: { id: memberId }, data: { gradeCode } });
        const listed = await directory();
        expect(listed.status).toBe(200);
        expect(listed.body.data.items).toEqual([expect.objectContaining({ id: activity.id })]);
        const available = await get('/api/app/v1/activities/available?pageSize=100', authHeader);
        expect(available.body.data.items).toContainEqual(
          expect.objectContaining({ id: activity.id }),
        );
        const detail = await get(path, authHeader);
        expect(detail.status).toBe(200);
        expect(detail.body.data.visibilityCode).toBe(visibilityCode ?? 'internal');
        expect(detail.body.data.publicRegistrationOpen).toBe(true);
        expect((await get(path + '/positions', authHeader)).status).toBe(200);
      }
      expect(await prisma.activityRegistration.count({ where: { activityId: activity.id } })).toBe(
        0,
      );
      expect(
        await prisma.activityParticipationIdentity.count({ where: { activityId: activity.id } }),
      ).toBe(0);
      expect(
        await prisma.auditLog.count({
          where: { actorUserId: userId, event: 'registration.create' },
        }),
      ).toBe(0);

      for (const gradeCode of ['level-2', 'level-3', 'level-4', 'level-5', 'level-6', 'level-7']) {
        await prisma.member.update({ where: { id: memberId }, data: { gradeCode } });
        expect((await directory()).body.data.items).toContainEqual(
          expect.objectContaining({ id: activity.id }),
        );
        expect((await get(path, authHeader)).body.data.publicRegistrationOpen).toBe(true);
      }
      await prisma.member.update({ where: { id: memberId }, data: { gradeCode: 'level-1' } });
      expect((await directory()).body.data.items).toEqual([
        expect.objectContaining({ id: activity.id }),
      ]);
      expect((await get(path, authHeader)).status).toBe(200);
      const registered = await submit();
      expect(registered.status).toBe(201);
      const replay = await submit();
      expect(replay.status).toBe(201);
      expect(replay.body.data).toEqual(registered.body.data);
      if (visibilityCode === 'department') {
        await prisma.memberOrganizationMembership.updateMany({
          where: { memberId },
          data: { status: 'ENDED', endedAt: new Date() },
        });
        expect((await directory()).body.data.total).toBe(0);
        expect((await get(path, authHeader)).status).toBe(404);
        expect((await submit()).status).toBe(404);
      }
    },
  );

  // =====================================================
  // 1. success published + 详情允许字段
  // =====================================================

  it.each(['internal', 'department'])(
    '%s 自主报名：等级只影响资格，不隐藏详情或岗位；空等级按志愿者处理',
    async (visibilityCode) => {
      const roster = await Promise.all(
        ['volunteer', 'reserve', null, 'level-1', 'level-7'].map(async (gradeCode, index) => {
          const person = await setupLinkedUser({
            username: `grades_${visibilityCode}_${index}`,
            memberNo: `GR-${visibilityCode}-${index}`,
          });
          await prisma.member.update({ where: { id: person.memberId }, data: { gradeCode } });
          if (visibilityCode === 'department') {
            await prisma.memberOrganizationMembership.create({
              data: { memberId: person.memberId, organizationId: childOrgId },
            });
          }
          return { ...person, gradeCode };
        }),
      );
      const formal = ['level-1', 'level-2', 'level-3', 'level-4', 'level-5', 'level-6', 'level-7'];
      for (const [kind, codes] of Object.entries({
        unrestricted: [] as string[],
        formal,
        selected: ['volunteer', 'level-7'],
        reserve: ['reserve'],
      })) {
        const title = `matrix-${visibilityCode}-${kind}`;
        const { id } = await createActivity('published', title);
        await prisma.activity.update({
          where: { id },
          data: {
            visibilityCode,
            isPublicRegistration: true,
            startAt: new Date('2099-06-01T08:00:00Z'),
            endAt: new Date('2099-06-01T12:00:00Z'),
            registrationDeadline: null,
          },
        });
        await prisma.activityPosition.create({
          data: { activityId: id, name: '现场服务', attendanceRoleCode: 'member', capacity: 10 },
        });
        if (codes.length) {
          const ruleSet = await prisma.activityQualificationRuleSet.create({
            data: {
              activityId: id,
              version: 1,
              statusCode: 'draft',
              rules: {
                create: {
                  ruleTypeCode: 'grade',
                  operator: 'in',
                  enforcementCode: 'block',
                  valueJson: { codes },
                  sortOrder: 1,
                },
              },
            },
          });
          await prisma.activityQualificationRuleSet.update({
            where: { id: ruleSet.id },
            data: { statusCode: 'active' },
          });
        }
        const path = `/api/app/v1/activities/${id}`;
        for (const { authHeader, memberId, gradeCode, userId } of roster) {
          const allowed = codes.length === 0 || codes.includes(gradeCode ?? 'volunteer');
          const listed = await get(`/api/app/v1/activities?q=${title}`, authHeader).expect(200);
          expect(listed.body.data.items).toEqual([expect.objectContaining({ id })]);
          const detail = (await get(path, authHeader).expect(200)).body.data;
          expect(detail.publicRegistrationOpen).toBe(allowed);
          expect(detail.qualification.resultCode).toBe(allowed ? 'pass' : 'fail');
          const positions = await get(path + '/positions', authHeader).expect(200);
          expect(positions.body.data).toEqual([
            expect.objectContaining({ name: '现场服务', canRegister: allowed }),
          ]);
          const response = await request(httpServer(app))
            .post(path + '/registrations')
            .set('Authorization', authHeader)
            .send({
              operationKey: `apply-${id}-${memberId}`,
              formVersion: null,
              answers: [],
              preferences: [],
            });
          if (allowed) {
            expect(response.status).toBe(201);
          } else {
            expect(detail.qualification.unmetRules[0].message).toContain('队员等级');
            expect(response.status).toBe(409);
            expectBizError(response, BizCode.ACTIVITY_QUALIFICATION_NOT_MET, {
              strictMessage: false,
            });
            expect(response.body.message).toContain('队员等级');
            expect(
              await prisma.activityParticipationIdentity.count({
                where: { activityId: id, memberId },
              }),
            ).toBe(0);
            expect(
              await prisma.auditLog.count({
                where: { resourceId: id, actorUserId: userId, event: 'registration.create' },
              }),
            ).toBe(0);
          }
          expect(
            await prisma.activityRegistration.count({ where: { activityId: id, memberId } }),
          ).toBe(allowed ? 1 : 0);
        }
      }
    },
    60000,
  );

  it('仅本部门：同树下级和外部普通账号即使拿到活动 ID 也不能读、取表或报名', async () => {
    const outsider = await setupLinkedUser({ username: 'p24b_outsider', memberNo: 'P24B-OUT' });
    const sibling = await prisma.organization.create({
      data: { name: '其他部门', nodeTypeCode: 'p2-4b-child', parentId: childOrgId },
    });
    await prisma.memberOrganizationMembership.create({
      data: { memberId: outsider.memberId, organizationId: sibling.id },
    });
    const title = 'private-host-department';
    const { id } = await createActivity('published', title);
    await prisma.activity.update({
      where: { id },
      data: {
        visibilityCode: 'department',
        isPublicRegistration: true,
        startAt: new Date('2099-06-01T08:00:00Z'),
        endAt: new Date('2099-06-01T12:00:00Z'),
        registrationDeadline: null,
      },
    });
    const auth = outsider.authHeader;
    const root = '/api/app/v1/activities';
    const page = await get(`${root}?q=${title}&pageSize=1`, auth);
    expect(page.body.data).toMatchObject({ total: 0, items: [] });
    expect((await get(`${root}/available?pageSize=100`, auth)).body.data.items).not.toContainEqual(
      expect.objectContaining({ id }),
    );
    const url = `${root}/${id}`;
    for (const route of [
      url,
      url + '/positions',
      url + '/registration-insurance',
      `/api/admin/v1/activities/${id}`,
      `/api/admin/v1/activities/${id}/positions`,
      `/api/admin/v1/activities/${id}/metric-selection`,
    ]) {
      const denied = await get(route, auth);
      expect(denied.status).toBe(404);
      expectBizError(denied, BizCode.ACTIVITY_NOT_FOUND);
    }
    const submit = await request(httpServer(app))
      .post(url + '/registrations')
      .set('Authorization', auth)
      .send({
        operationKey: 'department-deny-write-1',
        formVersion: null,
        answers: [],
        preferences: [],
      });
    expect(submit.status).toBe(404);
    expectBizError(submit, BizCode.ACTIVITY_NOT_FOUND);
    const upload = await request(httpServer(app))
      .post(url + '/registration-upload-sessions')
      .set('Authorization', auth)
      .send({});
    expect(upload.status).toBe(404);
    expectBizError(upload, BizCode.ACTIVITY_NOT_FOUND);
    expect(await prisma.activityRegistration.count({ where: { activityId: id } })).toBe(0);
    const admin = await setupLinkedUser({
      username: 'p24b_global',
      memberNo: 'P24B-GL',
      role: Role.SUPER_ADMIN,
    });
    expect((await get(url, admin.authHeader)).status).toBe(200);
    expect((await get(`${root}?q=${title}`, admin.authHeader)).body.data.total).toBe(1);
  });

  describe('success + 详情允许字段', () => {
    it('200 + statusCode=published + 正文原样显示且没有审计字段', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24b_success_user',
        memberNo: 'P24B-S1',
      });
      const activity = await createActivity('published', 'success');
      const content = { format: 'markdown', body: '## 集合安排\n\n- 请按时到达' };
      await prisma.activity.update({ where: { id: activity.id }, data: { content } });

      const res = await get(`/api/app/v1/activities/${activity.id}`, authHeader);
      expect(res.status).toBe(200);
      const body = res.body as ResBody;
      expect(body.code).toBe(0);
      expect(body.message).toBe('ok');

      const data = body.data;
      expect(Object.keys(data).sort()).toEqual(APP_DETAIL_KEYS);
      expect(data.id).toBe(activity.id);
      expect(data.content).toEqual(content);
      expect(data.statusCode).toBe('published');
      expect(data.allocationMode).toBe('first_come');
      expect(data.genderRequirementCode).toBeNull();
      expect(data.requiresInsurance).toBe(false);
      expect(data.registrationForm).toBeNull();
      expect(data.passCount).toBe(0);
      expect(data.phase).toBe('ended');

      for (const forbiddenKey of FORBIDDEN_KEYS_ON_DETAIL) {
        expect(data).not.toHaveProperty(forbiddenKey);
      }
    });

    it('only offers scheduled sessions while preserving cancelled history', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24b_active_session',
        memberNo: 'P24B-ACTIVE-SESSION',
      });
      const { id: activityId } = await createActivity('published', 'scheduled-sessions');
      const startAt = new Date('2026-07-01T08:00:00.000Z');
      const endAt = new Date('2026-07-01T12:00:00.000Z');
      const base = {
        activityId,
        startAt,
        endAt,
        locationText: '梧桐山',
        checkInOpenAt: startAt,
        checkInCloseAt: endAt,
        checkOutOpenAt: startAt,
        checkOutCloseAt: endAt,
        locationRequired: false,
        locationPolicySourceCode: 'activity',
      };
      const active = await prisma.activitySession.create({
        data: { ...base, code: 'active', name: '正常场次', statusCode: 'scheduled' },
      });
      const cancelled = await prisma.activitySession.create({
        data: { ...base, code: 'cancelled', name: '已取消场次', statusCode: 'cancelled' },
      });

      const result = await get(`/api/app/v1/activities/${activityId}`, authHeader).expect(200);
      expect(result.body.data.sessions).toEqual([expect.objectContaining({ id: active.id })]);
      await expect(
        prisma.activitySession.findUnique({ where: { id: cancelled.id } }),
      ).resolves.toMatchObject({
        deletedAt: null,
        statusCode: 'cancelled',
      });
    });

    it.each(['public', 'accepted', 'staff', 'command'] as const)(
      'AUD-0256 gates compatibility addresses for a %s primary place',
      async (visibilityCode) => {
        const reader = await setupLinkedUser({
          username: `aud0256_${visibilityCode}_reader`,
          memberNo: `AUD0256-${visibilityCode}-READER`,
        });
        const allowed = await setupLinkedUser({
          username: `aud0256_${visibilityCode}_eligible`,
          memberNo: `AUD0256-${visibilityCode}-ELIGIBLE`,
        });
        const { id: activityId } = await createActivity('published', `AUD-0256-${visibilityCode}`);
        const startAt = new Date('2099-12-31T20:00:00.000Z');
        const endAt = new Date('2099-12-31T22:00:00.000Z');
        const address = '合成主活动地点';
        const sessionAddress = '合成场次地点';
        await prisma.activity.update({
          where: { id: activityId },
          data: {
            startAt,
            endAt,
            isPublicRegistration: true,
            location: address,
            locationSupplement: '合成主地点补充',
            locationLongitude: 114,
            locationLatitude: 22,
          },
        });
        const session = await prisma.activitySession.create({
          data: {
            activityId,
            code: 'visibility',
            name: '合成活动场次',
            statusCode: 'scheduled',
            startAt,
            endAt,
            locationText: sessionAddress,
            locationRequired: false,
            locationPolicySourceCode: 'activity',
            checkInOpenAt: startAt,
            checkInCloseAt: endAt,
            checkOutOpenAt: startAt,
            checkOutCloseAt: endAt,
            longitude: 114,
            latitude: 22,
          },
        });
        await prisma.activityPlace.createMany({
          data: [
            { sessionId: null, addressText: address },
            { sessionId: session.id, addressText: sessionAddress },
          ].map((place) => ({
            ...place,
            activityId,
            roleCode: 'primary',
            name: place.addressText,
            visibilityCode,
            longitude: 114,
            latitude: 22,
            coordinateSystemCode: 'wgs84',
            checkInEligible: false,
          })),
        });
        if (visibilityCode === 'accepted') {
          const registration = await prisma.activityRegistration.create({
            data: { activityId, memberId: allowed.memberId, statusCode: 'pass' },
          });
          await prisma.activityParticipationIdentity.create({
            data: {
              activityId,
              sessionId: session.id,
              registrationId: registration.id,
              memberId: allowed.memberId,
              currentStatusCode: 'pass',
              populationIncluded: true,
            },
          });
        }
        if (visibilityCode === 'staff' || visibilityCode === 'command') {
          await prisma.activityResponsibilityAssignment.create({
            data: {
              activityId,
              memberId: allowed.memberId,
              responsibilityType: 'owner',
              status: 'active',
              canManageRegistrations: true,
              canManageAttendance: true,
              assignedByUserId: allowed.userId,
              source: 'admin',
            },
          });
        }

        for (const view of [
          { authHeader: reader.authHeader, canSee: visibilityCode === 'public' },
          { authHeader: allowed.authHeader, canSee: visibilityCode !== 'command' },
        ]) {
          const expectedAddress = view.canSee ? address : '';
          const detail = await get(`/api/app/v1/activities/${activityId}`, view.authHeader).expect(
            200,
          );
          expect(detail.body.data).toMatchObject({
            location: expectedAddress,
            sessions: [{ id: session.id, locationText: view.canSee ? sessionAddress : '' }],
          });
          const adminRead = await get(
            `/api/admin/v1/activities/${activityId}`,
            view.authHeader,
          ).expect(200);
          expect(adminRead.body.data).toMatchObject({
            location: expectedAddress,
            locationSupplement: view.canSee ? '合成主地点补充' : null,
            locationLongitude: view.canSee ? expect.any(String) : null,
            locationLatitude: view.canSee ? expect.any(String) : null,
          });
          expect(detail.body.data.locationSupplement).toBe(view.canSee ? '合成主地点补充' : null);
          expect(detail.body.data).not.toHaveProperty('locationLongitude');
          expect(detail.body.data.sessions[0]).not.toHaveProperty('longitude');

          for (const path of [
            `/api/app/v1/activities?q=AUD-0256-${visibilityCode}`,
            '/api/app/v1/activities/available?page=1&pageSize=100',
          ]) {
            const result = await get(path, view.authHeader).expect(200);
            expect(result.body.data.items).toEqual(
              expect.arrayContaining([
                expect.objectContaining({ id: activityId, location: expectedAddress }),
              ]),
            );
          }
        }

        if (visibilityCode === 'accepted') {
          // A historical activity-level acceptance still grants the activity address,
          // without granting this session once its own participation is no longer accepted.
          await prisma.activityParticipationIdentity.updateMany({
            where: { activityId, sessionId: session.id, memberId: allowed.memberId },
            data: { currentStatusCode: 'waitlisted', populationIncluded: false },
          });
          const detail = await get(
            `/api/app/v1/activities/${activityId}`,
            allowed.authHeader,
          ).expect(200);
          expect(detail.body.data).toMatchObject({
            location: address,
            sessions: [{ id: session.id, locationText: '' }],
          });
        }

        if (visibilityCode === 'staff') {
          // No per-session place row in a historical projection: carrying a copy of the
          // current staff-only activity address must not make it visible.
          await prisma.activityPlace.deleteMany({ where: { activityId, sessionId: session.id } });
          await prisma.activitySession.update({
            where: { id: session.id },
            data: { locationText: address },
          });
          const detail = await get(
            `/api/app/v1/activities/${activityId}`,
            reader.authHeader,
          ).expect(200);
          expect(detail.body.data).toMatchObject({
            location: '',
            sessions: [{ id: session.id, locationText: '' }],
          });

          // A public primary does not make a different, precisely matched staff address public.
          await prisma.activityPlace.create({
            data: {
              activityId,
              sessionId: session.id,
              roleCode: 'primary',
              name: '公开场次旧主地点',
              addressText: '公开场次旧主地点',
              visibilityCode: 'public',
              checkInEligible: false,
            },
          });
          const shadow = await get(
            `/api/app/v1/activities/${activityId}`,
            reader.authHeader,
          ).expect(200);
          expect(shadow.body.data.sessions).toMatchObject([{ id: session.id, locationText: '' }]);

          await prisma.activitySession.update({
            where: { id: session.id },
            data: { locationText: '已批准的新公开场次地址' },
          });
          const nonRestrictedEdit = await get(
            `/api/app/v1/activities/${activityId}`,
            reader.authHeader,
          ).expect(200);
          expect(nonRestrictedEdit.body.data.sessions).toMatchObject([
            { id: session.id, locationText: '已批准的新公开场次地址' },
          ]);
        }
      },
    );

    it('limits insurance preflight to the signed-in member and visible published activity', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24_ins_member',
        memberNo: 'P24-INS-MEMBER',
      });
      const published = await createActivity('published', 'insurance-preview');
      const draft = await createActivity('draft', 'insurance-hidden');
      const probe = (id: string) =>
        request(httpServer(app))
          .get('/api/app/v1/activities/' + id + '/registration-insurance')
          .set('Authorization', authHeader);
      await prisma.activity.update({
        where: { id: published.id },
        data: {
          isPublicRegistration: true,
          registrationModeCode: null,
          endAt: new Date(Date.now() + 86400000),
        },
      });
      const detail = () => get('/api/app/v1/activities/' + published.id, authHeader);
      expect((await detail()).body.data).toMatchObject({
        registrationMode: null,
        publicRegistrationOpen: true,
      });
      await prisma.activity.update({
        where: { id: published.id },
        data: { isPublicRegistration: false },
      });
      expect((await detail()).body.data.publicRegistrationOpen).toBe(false);
      const allowed = await probe(published.id).expect(200);
      expect(allowed.body.data).toEqual({ required: false, eligible: true });
      await prisma.activity.update({
        where: { id: published.id },
        data: { requiresInsurance: true },
      });
      expect((await probe(published.id).expect(200)).body.data).toEqual({
        required: true,
        eligible: false,
      });
      await probe(draft.id).expect(404);
    });

    it.each(['level-1', 'reserve', 'volunteer', null])(
      'AUD-0052 reads canonical position availability for %s from each visible session',
      async (gradeCode) => {
        const { authHeader, memberId } = await setupLinkedUser({
          username: `aud0052_${gradeCode}`,
          memberNo: `AUD0052-${gradeCode}`,
        });
        await prisma.member.update({ where: { id: memberId }, data: { gradeCode } });
        const { id: activityId } = await createActivity('published', 'capacity-projection');
        const startAt = new Date('2099-12-31T23:10:00Z');
        const endAt = new Date('2100-01-01T00:10:00Z');
        await prisma.activity.update({
          where: { id: activityId },
          data: { startAt, endAt, isPublicRegistration: true },
        });
        const session = (code: string, name: string, statusCode = 'scheduled') =>
          prisma.activitySession.create({
            data: {
              activityId,
              code,
              name,
              statusCode,
              startAt,
              endAt,
              locationText: '本地合成场次',
              locationRequired: false,
              locationPolicySourceCode: 'activity',
              checkInOpenAt: startAt,
              checkInCloseAt: endAt,
              checkOutOpenAt: startAt,
              checkOutCloseAt: endAt,
            },
          });
        const morning = await session('morning', '第一场');
        const evening = await session('evening', '第二场');
        const cancelled = await session('cancelled', '取消场次', 'cancelled');
        const position = (
          sessionId: string,
          code: string,
          capacity: number | null,
          deletedAt?: Date,
        ) =>
          prisma.activitySessionPosition.create({
            data: {
              activityId,
              sessionId,
              code,
              capacity,
              deletedAt,
              name: code === 'service' ? '同名合成岗位' : `合成岗位 ${code}`,
              attendanceRoleCode: 'service',
            },
          });
        const full = await position(morning.id, 'service', 1);
        const room = await position(evening.id, 'service', 2);
        const unlimited = await position(evening.id, 'unlimited', null);
        const unresolved = await position(evening.id, 'unresolved', 3);
        const hiddenBySession = await position(cancelled.id, 'service', 7);
        const hiddenByDelete = await position(evening.id, 'removed', 8, new Date());
        const legacy = await prisma.activityPosition.create({
          data: { activityId, name: full.name, attendanceRoleCode: 'service', capacity: 9 },
        });
        await prisma.activityCapacityBucket.createMany({
          data: [full, room, hiddenBySession, hiddenByDelete].map((row) => ({
            activityId,
            scopeId: row.id,
            scopeTypeCode: 'position_participation',
            capacity: row.capacity,
            occupied: 1,
          })),
        });
        const detail = await get(`/api/app/v1/activities/${activityId}`, authHeader).expect(200);
        const returnedSessions = detail.body.data.sessions as Array<{
          id: string;
          positions: Array<Record<string, unknown>>;
        }>;
        const rows = new Map(returnedSessions.map((s) => [s.id, s.positions]));
        expect([...rows.keys()].sort()).toEqual([morning.id, evening.id].sort());
        expect(rows.get(morning.id)).toEqual([
          expect.objectContaining({ id: full.id, capacity: 1, remainingCapacity: 0 }),
        ]);
        expect(rows.get(evening.id)).toHaveLength(3);
        expect(rows.get(evening.id)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: room.id, capacity: 2, remainingCapacity: 1 }),
            expect.objectContaining({ id: unlimited.id, capacity: null, remainingCapacity: null }),
            expect.objectContaining({ id: unresolved.id, capacity: 3 }),
          ]),
        );
        expect(rows.get(evening.id)?.find((p) => p.id === unresolved.id)).not.toHaveProperty(
          'remainingCapacity',
        );
        expect(JSON.stringify(detail.body.data.sessions)).not.toContain(legacy.id);
        const old = await get(`/api/app/v1/activities/${activityId}/positions`, authHeader).expect(
          200,
        );
        expect(old.body.data).toEqual([
          expect.objectContaining({ activityPositionId: legacy.id, remainingCapacity: 9 }),
        ]);
      },
    );

    it('returns a safe failed qualification projection without creating or changing display snapshots', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24b_qualification_display',
        memberNo: 'P24B-QUAL-DISPLAY',
      });
      const activity = await createActivity('published', 'qualification-display');
      const ruleSet = await prisma.activityQualificationRuleSet.create({
        data: {
          activityId: activity.id,
          version: 1,
          statusCode: 'draft',
          rules: {
            create: {
              ruleTypeCode: 'grade',
              enforcementCode: 'block',
              operator: 'in',
              valueJson: { codes: ['L2'] },
              message: '需达到 L2',
              sortOrder: 1,
            },
          },
        },
        select: { id: true },
      });
      await prisma.activityQualificationRuleSet.update({
        where: { id: ruleSet.id },
        data: { statusCode: 'active' },
      });

      const snapshotsBefore = await prisma.qualificationEvaluationSnapshot.findMany({
        where: { ruleSetVersionId: ruleSet.id },
        select: { id: true, inputFactsHash: true },
        orderBy: { id: 'asc' },
      });

      const response = await get(`/api/app/v1/activities/${activity.id}`, authHeader);
      expect(response.status).toBe(200);
      expect(response.body.data.qualification).toEqual({
        resultCode: 'fail',
        unmetRules: [
          {
            ruleId: expect.any(String),
            enforcementCode: 'block',
            resultCode: 'fail',
            message: '需达到 L2',
            warnScore: null,
          },
        ],
      });
      const snapshotsAfter = await prisma.qualificationEvaluationSnapshot.findMany({
        where: { ruleSetVersionId: ruleSet.id },
        select: { id: true, inputFactsHash: true },
        orderBy: { id: 'asc' },
      });
      expect(snapshotsAfter).toEqual(snapshotsBefore);
      expect(snapshotsAfter).toHaveLength(0);
    });

    it('active Form is an additive safe projection: real version + full fields, without ids/hash/workflow/storage data', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24b_active_form',
        memberNo: 'P24B-FORM-1',
      });
      const activity = await createActivity('published', 'active-form');
      await prisma.registrationFormVersion.create({
        data: {
          activityId: activity.id,
          version: 4,
          statusCode: 'active',
          workflowRevision: 9,
          schemaHash: 'a'.repeat(64),
          activatedAt: new Date(),
          fields: {
            create: [
              {
                fieldCode: 'experience',
                typeCode: 'short_text',
                label: '相关经验',
                required: true,
                visibilityCode: 'self_only',
                exportable: false,
                sortOrder: 1,
                minLength: 1,
                maxLength: 100,
                purposeCode: 'activity_specific_note',
                dataClassCode: 'ordinary',
                retentionPolicyCode: 'activity_lifecycle',
                maskingPolicyCode: 'none',
                prefillSourceCode: null,
              },
              {
                fieldCode: 'proof',
                typeCode: 'file',
                label: '证明附件',
                required: false,
                visibilityCode: 'self_and_owner',
                exportable: false,
                sortOrder: 2,
                purposeCode: 'file_confirmation',
                dataClassCode: 'ordinary',
                retentionPolicyCode: 'activity_lifecycle',
                maskingPolicyCode: 'none',
                prefillSourceCode: null,
              },
            ],
          },
        },
      });

      const res = await get('/api/app/v1/activities/' + activity.id, authHeader);
      expect(res.status).toBe(200);
      expect(res.body.data.formVersion).toBe(4);
      expect(res.body.data.registrationForm).toEqual({
        version: 4,
        fields: [
          expect.objectContaining({ fieldCode: 'experience', typeCode: 'short_text' }),
          expect.objectContaining({ fieldCode: 'proof', typeCode: 'file' }),
        ],
      });
      expect(JSON.stringify(res.body.data.registrationForm)).not.toMatch(
        /schemaHash|workflowRevision|createdAt|updatedAt|storage|"id"|purposeCode|dataClassCode|retentionPolicyCode|maskingPolicyCode|prefillSourceCode|governance/,
      );
    });
  });

  // =====================================================
  // 2. draft / cancelled / completed / 软删 / 不存在 → 404
  // =====================================================

  describe('不可见统一 → 404 ACTIVITY_NOT_FOUND', () => {
    // 注:username 必须全小写(auth.service 登录前 trim().toLowerCase())。
    it.each([
      ['draft', 'draft'],
      ['cancelled', 'cancelled'],
      ['completed', 'completed'],
      ['softdeleted', 'softDeleted'],
    ] as const)('%s 状态 → 404', async (label, state) => {
      const { authHeader } = await setupLinkedUser({
        username: `p24b_inv_${label}`,
        memberNo: `P24B-INV-${label.substring(0, 3).toUpperCase()}`,
      });
      const invisible = await createActivity(state, `inv-${label}`);
      expectBizError(
        await get(`/api/app/v1/activities/${invisible.id}`, authHeader),
        BizCode.ACTIVITY_NOT_FOUND,
      );
    });

    it('不存在的 id → 404', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24b_notfound',
        memberNo: 'P24B-NF',
      });
      // 长度 ≥ 8 通过 IdParamDto,确保命中 service 而非 ValidationPipe
      expectBizError(
        await get('/api/app/v1/activities/cnonexistent00000', authHeader),
        BizCode.ACTIVITY_NOT_FOUND,
      );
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
      // 即使 id 命中不存在,也必须先走 JwtAuthGuard
      expectBizError(
        await get('/api/app/v1/activities/cl9z3a8b00000abcd1234efgh', authHeader),
        BizCode.UNAUTHORIZED,
      );
    });
  });

  // =====================================================
  // 4. member not linked / inactive / deleted → 403
  // =====================================================

  describe('member not linked / inactive / deleted → 403', () => {
    it('User.memberId=null → 403', async () => {
      const { authHeader } = await setupUnlinkedUser('p24b_user_nolink');
      const activity = await createActivity('published', 'access-nolink');
      expectBizError(
        await get(`/api/app/v1/activities/${activity.id}`, authHeader),
        BizCode.FORBIDDEN,
      );
    });

    it('Member.status=INACTIVE → 403', async () => {
      const { memberId, authHeader } = await setupLinkedUser({
        username: 'p24b_inactive',
        memberNo: 'P24B-IA',
      });
      await prisma.member.update({
        where: { id: memberId },
        data: { status: MemberStatus.INACTIVE },
      });
      const activity = await createActivity('published', 'access-inactive');
      expectBizError(
        await get(`/api/app/v1/activities/${activity.id}`, authHeader),
        BizCode.FORBIDDEN,
      );
    });

    it('Member.deletedAt!=null → 403', async () => {
      const { memberId, authHeader } = await setupLinkedUser({
        username: 'p24b_deleted',
        memberNo: 'P24B-DEL',
      });
      await prisma.member.update({ where: { id: memberId }, data: { deletedAt: new Date() } });
      const activity = await createActivity('published', 'access-deleted');
      expectBizError(
        await get(`/api/app/v1/activities/${activity.id}`, authHeader),
        BizCode.FORBIDDEN,
      );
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
        `p24b_admin_nomem_${role.toLowerCase()}`,
        role,
      );
      const activity = await createActivity('published', `access-admin-nomem-${role}`);
      expectBizError(
        await get(`/api/app/v1/activities/${activity.id}`, authHeader),
        BizCode.FORBIDDEN,
      );
    });
  });

  // =====================================================
  // 6. admin-as-member → 200(沿 D-5.2 self perspective)
  // =====================================================

  describe('admin-as-member → 200', () => {
    it('ADMIN + memberId + Member.ACTIVE → 200 + 字段集与 USER 兼队员一致', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24b_admin_member',
        role: Role.ADMIN,
        memberNo: 'P24B-ADM',
      });
      const activity = await createActivity('published', 'admin-member');

      const res = await get(`/api/app/v1/activities/${activity.id}`, authHeader);
      expect(res.status).toBe(200);
      const data = (res.body as ResBody).data;
      expect(Object.keys(data).sort()).toEqual(APP_DETAIL_KEYS);
      expect(data.statusCode).toBe('published');
    });

    it('ADMIN 兼队员看 draft 同样 → 404(self perspective;不因 role 扩大范围)', async () => {
      const { authHeader } = await setupLinkedUser({
        username: 'p24b_admin_draft',
        role: Role.ADMIN,
        memberNo: 'P24B-ADM-DR',
      });
      const draft = await createActivity('draft', 'admin-draft-invisible');
      expectBizError(
        await get(`/api/app/v1/activities/${draft.id}`, authHeader),
        BizCode.ACTIVITY_NOT_FOUND,
      );
    });
  });

  // =====================================================
  // 7. IdParamDto 反向 → 400
  // =====================================================

  describe('IdParamDto 校验 → 400', () => {
    it.each([
      ['长度 < 8', 'ab12'],
      ['长度 > 64', 'a'.repeat(65)],
    ])('id %s → 400', async (_label, badId) => {
      const { authHeader } = await setupLinkedUser({
        username: `p24b_id_${Math.random().toString(36).slice(2, 8)}`,
        memberNo: `P24B-ID-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      });
      expectBizError(
        await get(`/api/app/v1/activities/${badId}`, authHeader),
        BizCode.BAD_REQUEST,
        { strictMessage: false },
      );
    });
  });

  // =====================================================
  // 8. 旧 /api/admin/v1/activities/:id 行为不变(沿 §11.4 + 风险表 13.12)
  // =====================================================

  describe('legacy /api/admin/v1/activities/:id 行为不变', () => {
    it('ADMIN GET /api/admin/v1/activities/:id draft 仍 200 + 看到全字段(含 organizationId)', async () => {
      const { authHeader, memberId } = await setupLinkedUser({
        username: 'p24b_legacy_admin',
        role: Role.ADMIN,
        memberNo: 'p24b-legacy-owner',
      });
      const draft = await createActivity('draft', 'legacy-admin-draft');

      await prisma.activity.update({
        where: { id: draft.id },
        data: { initiatorMemberId: memberId },
      });
      const res = await get(`/api/admin/v1/activities/${draft.id}`, authHeader);
      expect(res.status).toBe(200);
      const data = (res.body as ResBody).data;
      // 旧 admin 视角看到 organizationId(App 视角永不返,沿 §5.2)
      expect(data).toHaveProperty('organizationId');
      expect(data.statusCode).toBe('draft');
    });

    it('USER GET /api/admin/v1/activities/:id draft 仍 404(沿 v2 Q-A7)', async () => {
      await createTestUser(app, { username: 'p24b_legacy_user', role: Role.USER });
      const { authHeader } = await loginAs(app, 'p24b_legacy_user');
      const draft = await createActivity('draft', 'legacy-user-draft');
      expectBizError(
        await get(`/api/admin/v1/activities/${draft.id}`, authHeader),
        BizCode.ACTIVITY_NOT_FOUND,
      );
    });

    it('ADMIN GET /api/admin/v1/activities/:id cancelled 仍 200 + 看到 cancelReason', async () => {
      await createTestUser(app, { username: 'p24b_legacy_admin_cx', role: Role.ADMIN });
      const { authHeader } = await loginAs(app, 'p24b_legacy_admin_cx');
      const cancelled = await createActivity('cancelled', 'legacy-admin-cancelled');

      expectBizError(
        await get(`/api/admin/v1/activities/${cancelled.id}`, authHeader),
        BizCode.ACTIVITY_NOT_FOUND,
      );
      await prisma.activity.update({
        where: { id: cancelled.id },
        data: { publishedAt: new Date() },
      });
      const res = await get(`/api/admin/v1/activities/${cancelled.id}`, authHeader);
      expect(res.status).toBe(200);
      const data = (res.body as ResBody).data;
      expect(data.cancelReason).toBe('test cancel');
      expect(data.statusCode).toBe('cancelled');
    });
  });
});
