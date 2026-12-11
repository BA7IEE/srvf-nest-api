import type { INestApplication } from '@nestjs/common';
import { MemberStatus, MembershipStatus, PolicyStatus, Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { grantOpsAdminToUser, seedRbacPermissionsAndOpsAdmin } from '../fixtures/rbac.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// 终态 scoped-authz PR4「任职」e2e(2026-07-01;冻结稿 §3.4 / §7.3 / §4.3 / R2 + goal DoD §7)。
// 覆盖:RBAC 边界 / 双轴 CRUD / 任命成功 + isConcurrent 回填 / 四类校验各自拒 + 任期 + 防重 + 存在性 /
//   撤销后不再 active + 历史可查 / 副队长甲兼任并存。
//
// RBAC:本仓 rbac.fixture 的 RBAC_PERMISSIONS 未含 position-assignment.*(且 membership/position 同样未含,
// 沿 PR2/PR3 只走 seed+contract 未写 CRUD e2e 的惯例);为不改共享 fixture(其 count 被 rbac 元 e2e 依赖),
// 本 spec 在 beforeAll 内联 seed 4 码 + 绑 ops-admin,再 grant 给 pa-adm(判权走 service 层 rbac.can,0 @Roles)。

const PA_CODES = [
  'position-assignment.read.record',
  'position-assignment.create.record',
  'position-assignment.revoke.record',
  'position-assignment.read.history',
] as const;

async function seedPositionAssignmentCodesAndBind(
  prisma: PrismaService,
  opsAdminRoleId: string,
): Promise<void> {
  for (const code of PA_CODES) {
    const [module, action, resourceType] = code.split('.');
    await prisma.permission.upsert({
      where: { code },
      update: {},
      create: { code, module, action, resourceType },
    });
  }
  const perms = await prisma.permission.findMany({
    where: { code: { in: [...PA_CODES] } },
    select: { id: true },
  });
  await prisma.rolePermission.createMany({
    data: perms.map((p) => ({ roleId: opsAdminRoleId, permissionId: p.id })),
    skipDuplicates: true,
  });
}

describe('position-assignments 任职双轴管理', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAuth: string;
  let adminDefaultAuth: string;
  let userAuth: string;

  // 配置面基线(beforeAll 建一次,只读复用)。
  let posTeamLeaderId: string; // allowMultiple=false, allowConcurrent=true
  let posViceId: string; // allowMultiple=true,  allowConcurrent=true
  let posGroupLeaderId: string; // allowMultiple=true,  allowConcurrent=true(group;requireMembership=true)
  let posSoloId: string; // allowMultiple=true,  allowConcurrent=false
  let orgTeamId: string; // rescue-team
  let orgTeam2Id: string; // rescue-team
  let orgGrpId: string; // group,parent=orgTeam

  let memberSeq = 0;
  let configSeq = 0;
  async function newMember(tag: string): Promise<string> {
    memberSeq += 1;
    const m = await prisma.member.create({
      data: {
        memberNo: `pa-e2e-${tag}-${memberSeq}`,
        ...memberIdentityData(`PA-${tag}-${memberSeq}`),
      },
      select: { id: true },
    });
    return m.id;
  }

  async function newPolicyConfig(
    tag: string,
    options: {
      position?: {
        allowMultiple?: boolean;
        allowConcurrent?: boolean;
        status?: PolicyStatus;
      };
      rule?: {
        required?: boolean;
        minCount?: number | null;
        maxCount?: number | null;
        requireMembership?: boolean;
        allowConcurrent?: boolean;
        status?: PolicyStatus;
      };
    } = {},
  ): Promise<string> {
    configSeq += 1;
    const position = await prisma.organizationPosition.create({
      data: {
        code: `pa-policy-${tag}-${configSeq}`,
        name: `PA policy ${tag} ${configSeq}`,
        categoryCode: 'STAFF',
        allowMultiple: true,
        allowConcurrent: true,
        status: PolicyStatus.ACTIVE,
        ...options.position,
      },
      select: { id: true },
    });
    await prisma.organizationPositionRule.create({
      data: {
        nodeTypeCode: 'rescue-team',
        positionId: position.id,
        required: false,
        minCount: null,
        maxCount: null,
        requireMembership: false,
        allowConcurrent: true,
        status: PolicyStatus.ACTIVE,
        ...options.rule,
      },
    });
    return position.id;
  }

  const startedAt = '2026-07-01T00:00:00.000Z';

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    const admin = await createTestUser(app, { username: 'pa-adm', role: Role.ADMIN });
    await createTestUser(app, { username: 'pa-adm-default', role: Role.ADMIN });
    await createTestUser(app, { username: 'pa-user', role: Role.USER });
    adminAuth = (await loginAs(app, 'pa-adm')).authHeader;
    adminDefaultAuth = (await loginAs(app, 'pa-adm-default')).authHeader;
    userAuth = (await loginAs(app, 'pa-user')).authHeader;

    const seed = await seedRbacPermissionsAndOpsAdmin(app);
    await seedPositionAssignmentCodesAndBind(prisma, seed.opsAdminRoleId);
    await grantOpsAdminToUser(app, admin.id, seed.opsAdminRoleId);

    // 职务定义
    const [teamLeader, vice, groupLeader, solo] = await Promise.all([
      prisma.organizationPosition.create({
        data: {
          code: 'pa-e2e-team-leader',
          name: '队长',
          categoryCode: 'LEADER',
          allowMultiple: false,
          allowConcurrent: true,
        },
        select: { id: true },
      }),
      prisma.organizationPosition.create({
        data: {
          code: 'pa-e2e-vice',
          name: '副队长',
          categoryCode: 'DEPUTY',
          allowMultiple: true,
          allowConcurrent: true,
        },
        select: { id: true },
      }),
      prisma.organizationPosition.create({
        data: {
          code: 'pa-e2e-group-leader',
          name: '组长',
          categoryCode: 'LEADER',
          allowMultiple: true,
          allowConcurrent: true,
        },
        select: { id: true },
      }),
      prisma.organizationPosition.create({
        data: {
          code: 'pa-e2e-solo',
          name: '独任',
          categoryCode: 'STAFF',
          allowMultiple: true,
          allowConcurrent: false,
        },
        select: { id: true },
      }),
    ]);
    posTeamLeaderId = teamLeader.id;
    posViceId = vice.id;
    posGroupLeaderId = groupLeader.id;
    posSoloId = solo.id;

    // 组织树:orgTeam(rescue-team)/ orgTeam2(rescue-team)/ orgGrp(group,parent=orgTeam)
    const team = await prisma.organization.create({
      data: { name: 'pa-e2e-team', nodeTypeCode: 'rescue-team' },
      select: { id: true },
    });
    orgTeamId = team.id;
    const team2 = await prisma.organization.create({
      data: { name: 'pa-e2e-team2', nodeTypeCode: 'rescue-team' },
      select: { id: true },
    });
    orgTeam2Id = team2.id;
    const grp = await prisma.organization.create({
      data: { name: 'pa-e2e-grp', nodeTypeCode: 'group', parentId: orgTeamId },
      select: { id: true },
    });
    orgGrpId = grp.id;

    // closure(手写,镜像 org service/migration 维护:depth-0 自身 + orgTeam→orgGrp 边)。
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: orgTeamId, descendantId: orgTeamId, depth: 0 },
        { ancestorId: orgTeam2Id, descendantId: orgTeam2Id, depth: 0 },
        { ancestorId: orgGrpId, descendantId: orgGrpId, depth: 0 },
        { ancestorId: orgTeamId, descendantId: orgGrpId, depth: 1 },
      ],
    });

    // 职务规则:rescue-team 允许 team-leader / vice / solo(requireMembership=false);
    //           group 允许 group-leader(requireMembership=true)。
    await prisma.organizationPositionRule.createMany({
      data: [
        { nodeTypeCode: 'rescue-team', positionId: posTeamLeaderId, requireMembership: false },
        { nodeTypeCode: 'rescue-team', positionId: posViceId, requireMembership: false },
        { nodeTypeCode: 'rescue-team', positionId: posSoloId, requireMembership: false },
        { nodeTypeCode: 'group', positionId: posGroupLeaderId, requireMembership: true },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  function appoint(auth: string, orgId: string, body: Record<string, unknown>) {
    return request(httpServer(app))
      .post(`/api/admin/v1/organizations/${orgId}/position-assignments`)
      .set('Authorization', auth)
      .send(body);
  }

  function preview(auth: string, body: Record<string, unknown>) {
    return request(httpServer(app))
      .post('/api/admin/v1/position-assignments/preview')
      .set('Authorization', auth)
      .send(body);
  }

  // ============ RBAC 权限边界 ============

  describe('RBAC 权限边界', () => {
    it('未登录 GET 组织轴 → 401', async () => {
      const res = await request(httpServer(app)).get(
        `/api/admin/v1/organizations/${orgTeamId}/position-assignments`,
      );
      expectBizError(res, BizCode.UNAUTHORIZED);
    });

    it('USER GET 组织轴 → 30100', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/organizations/${orgTeamId}/position-assignments`)
        .set('Authorization', userAuth);
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('USER POST 任命 → 30100', async () => {
      const res = await appoint(userAuth, orgTeamId, {
        positionId: posViceId,
        memberId: await newMember('rbac'),
        startedAt,
      });
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('ADMIN 默认无 ops-admin → 30100', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/organizations/${orgTeamId}/position-assignments`)
        .set('Authorization', adminDefaultAuth);
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });
  });

  // ============ 任命预检 ============

  describe('任命预检', () => {
    // 杀死“preview 只查 member.id、漏掉 create 的 ACTIVE 前置条件”与“遇非 ACTIVE 后提前返回”。
    it('非 ACTIVE member 返回 MEMBER_INACTIVE 且继续收集 maxCount violation', async () => {
      const positionId = await newPolicyConfig('preview-inactive-member', {
        rule: { maxCount: 0 },
      });
      memberSeq += 1;
      const member = await prisma.member.create({
        data: {
          memberNo: `pa-e2e-preview-inactive-${memberSeq}`,
          ...memberIdentityData(`PA-preview-inactive-${memberSeq}`),
          status: MemberStatus.INACTIVE,
        },
        select: { id: true },
      });

      const res = await preview(adminAuth, {
        organizationId: orgTeamId,
        positionId,
        memberId: member.id,
        startedAt,
      });

      expect(res.status).toBe(200);
      expect(res.body.data.valid).toBe(false);
      expect(
        (res.body.data.violations as Array<{ bizCode: number }>).map(({ bizCode }) => bizCode),
      ).toEqual([BizCode.MEMBER_INACTIVE.code, BizCode.POSITION_ASSIGNMENT_SINGLE_HOLDER.code]);
    });
  });

  // ============ 任命成功 + 双轴列表 + isConcurrent 回填 ============

  describe('任命成功 + 双轴列表', () => {
    it('任命成功 → 201 + status=ACTIVE + appointedByUserId + isConcurrent 默认 false', async () => {
      const memberId = await newMember('ok');
      const res = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      expect(res.status).toBe(201);
      expect(res.body.code).toBe(0);
      expect(res.body.data.status).toBe('ACTIVE');
      expect(res.body.data.organizationId).toBe(orgTeamId);
      expect(res.body.data.positionId).toBe(posViceId);
      expect(res.body.data.memberId).toBe(memberId);
      expect(res.body.data.appointedByUserId).toBeTruthy();
      expect(res.body.data.isConcurrent).toBe(false);
      expect(res.body.data).not.toHaveProperty('deletedAt');
    });

    it('组织轴列表含在任 + 队员轴列表含该任职', async () => {
      const memberId = await newMember('axis');
      const created = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      const paId = created.body.data.id as string;

      const orgList = await request(httpServer(app))
        .get(`/api/admin/v1/organizations/${orgTeamId}/position-assignments`)
        .set('Authorization', adminAuth);
      expect(orgList.status).toBe(200);
      expect((orgList.body.data as Array<{ id: string }>).some((a) => a.id === paId)).toBe(true);

      const memberList = await request(httpServer(app))
        .get(`/api/admin/v1/members/${memberId}/position-assignments`)
        .set('Authorization', adminAuth);
      expect(memberList.status).toBe(200);
      expect((memberList.body.data as Array<{ id: string }>).map((a) => a.id)).toEqual([paId]);
    });

    it('在任组织与带分页的总表只显示已生效、未到期任职，旧查询保留全部未撤销记录', async () => {
      const positionId = await newPolicyConfig('term-read');
      const now = Date.now();
      const date = (offsetDays: number) => new Date(now + offsetDays * 86400000).toISOString();
      const cases = [
        { tag: 'current-a', startedAt: date(-7) },
        { tag: 'current-b', startedAt: date(-7), endedAt: date(7) },
        { tag: 'upcoming', startedAt: date(3) },
        { tag: 'expired', startedAt: date(-7), endedAt: date(-3) },
      ];
      const ids: string[] = [];
      for (const { tag, ...term } of cases) {
        const memberId = await newMember(tag);
        const res = await appoint(adminAuth, orgTeamId, { positionId, memberId, ...term });
        expect(res.status).toBe(201);
        ids.push(res.body.data.id as string);
      }
      const [firstCurrent, secondCurrent, upcoming, expired] = ids;

      const roster = await request(httpServer(app))
        .get(`/api/admin/v1/organizations/${orgTeamId}/position-assignments`)
        .set('Authorization', adminAuth);
      expect(roster.status).toBe(200);
      const rosterIds = (roster.body.data as Array<{ id: string; positionId: string }>)
        .filter((item) => item.positionId === positionId)
        .map((item) => item.id);
      expect(rosterIds.sort()).toEqual([firstCurrent, secondCurrent].sort());

      const list = (page: number, effectiveOnly?: boolean) =>
        request(httpServer(app))
          .get('/api/admin/v1/position-assignments')
          .query({
            page,
            pageSize: 1,
            positionId,
            status: 'ACTIVE',
            ...(effectiveOnly === undefined ? {} : { effectiveOnly }),
          })
          .set('Authorization', adminAuth);
      const recent = await list(1, true);
      const older = await list(2, true);
      expect(recent.status).toBe(200);
      expect(older.status).toBe(200);
      expect(recent.body.data.total).toBe(2);
      expect(older.body.data.total).toBe(2);
      expect([recent.body.data.items[0].id, older.body.data.items[0].id].sort()).toEqual(
        [firstCurrent, secondCurrent].sort(),
      );
      for (const effectiveOnly of [undefined, false]) {
        const legacy = await list(1, effectiveOnly);
        expect(legacy.status).toBe(200);
        expect(legacy.body.data.total).toBe(4);
        expect([upcoming, expired]).toContain(legacy.body.data.items[0].id);
      }
    });

    it('isConcurrent=true 回填', async () => {
      const memberId = await newMember('conc');
      const res = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
        isConcurrent: true,
      });
      expect(res.status).toBe(201);
      expect(res.body.data.isConcurrent).toBe(true);
    });
  });

  // ============ 任命校验(四类各自拒 + 任期 + 防重 + 存在性)============

  describe('任命校验', () => {
    it('任期非法:endedAt ≤ startedAt → TENURE_INVALID', async () => {
      const res = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId: await newMember('tenure'),
        startedAt,
        endedAt: startedAt,
      });
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_TENURE_INVALID);
    });

    it('职务适配:该 org 类别无对应 active 规则 → RULE_NOT_MATCHED', async () => {
      // group-leader 无 rescue-team 规则(仅 group 有)
      const res = await appoint(adminAuth, orgTeamId, {
        positionId: posGroupLeaderId,
        memberId: await newMember('rule'),
        startedAt,
      });
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_RULE_NOT_MATCHED);
    });

    it('requireMembership:group-leader@组 且无本组织/祖先 active 归属 → MEMBERSHIP_REQUIRED', async () => {
      const res = await appoint(adminAuth, orgGrpId, {
        positionId: posGroupLeaderId,
        memberId: await newMember('nomem'),
        startedAt,
      });
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_MEMBERSHIP_REQUIRED);
    });

    it('requireMembership 祖先命中:归属在父队(orgTeam)→ 任命 group-leader@子组 成功', async () => {
      const memberId = await newMember('anc');
      // 在祖先 orgTeam 建 active PRIMARY 归属
      await prisma.memberOrganizationMembership.create({
        data: { memberId, organizationId: orgTeamId },
      });
      const res = await appoint(adminAuth, orgGrpId, {
        positionId: posGroupLeaderId,
        memberId,
        startedAt,
      });
      expect(res.status).toBe(201);
      expect(res.body.data.status).toBe('ACTIVE');
    });

    it('requireMembership 本组织命中:active 归属在子组自身 → 成功', async () => {
      const memberId = await newMember('self-membership');
      await prisma.memberOrganizationMembership.create({
        data: { memberId, organizationId: orgGrpId },
      });

      const res = await appoint(adminAuth, orgGrpId, {
        positionId: posGroupLeaderId,
        memberId,
        startedAt,
      });

      expect(res.status).toBe(201);
    });

    // 杀死“requireMembership 只看行存在、忽略 MembershipTermStateMachine 有效口径”。
    it('requireMembership 不把 SUSPENDED 祖先归属当作当前有效', async () => {
      const memberId = await newMember('suspended-membership');
      await prisma.memberOrganizationMembership.create({
        data: {
          memberId,
          organizationId: orgTeamId,
          status: MembershipStatus.SUSPENDED,
          startedAt: new Date('2026-07-01T00:00:00.000Z'),
        },
      });

      const res = await appoint(adminAuth, orgGrpId, {
        positionId: posGroupLeaderId,
        memberId,
        startedAt,
      });

      expectBizError(res, BizCode.POSITION_ASSIGNMENT_MEMBERSHIP_REQUIRED);
    });

    it('兼任:allowConcurrent=false 且已有其它 active 任职 → CONCURRENT_FORBIDDEN', async () => {
      const memberId = await newMember('conc-forbid');
      // 先给一条 active(vice allowConcurrent=true,不触发)
      const first = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      expect(first.status).toBe(201);
      // 再任 solo(allowConcurrent=false)→ 因已有 active 任职被拒
      const res = await appoint(adminAuth, orgTeamId, {
        positionId: posSoloId,
        memberId,
        startedAt,
      });
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_CONCURRENT_FORBIDDEN);
    });

    // 杀死“只看 Position.allowConcurrent、忽略目标 Rule”的变异。
    it('Position 允许但目标 Rule 禁止兼任 → CONCURRENT_FORBIDDEN', async () => {
      const restrictivePositionId = await newPolicyConfig('target-rule-no-concurrent', {
        position: { allowConcurrent: true },
        rule: { allowConcurrent: false },
      });
      const memberId = await newMember('target-rule-no-concurrent');
      const first = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      expect(first.status).toBe(201);

      const res = await appoint(adminAuth, orgTeamId, {
        positionId: restrictivePositionId,
        memberId,
        startedAt,
      });

      expectBizError(res, BizCode.POSITION_ASSIGNMENT_CONCURRENT_FORBIDDEN);
    });

    // 杀死“只看新任职、忽略已有任职 Rule”的变异。
    it('已有 Rule 禁止兼任时也拒绝新的 permissive 任职', async () => {
      const restrictivePositionId = await newPolicyConfig('existing-rule-no-concurrent', {
        position: { allowConcurrent: true },
        rule: { allowConcurrent: false },
      });
      const memberId = await newMember('existing-rule-no-concurrent');
      const first = await appoint(adminAuth, orgTeamId, {
        positionId: restrictivePositionId,
        memberId,
        startedAt,
      });
      expect(first.status).toBe(201);

      const res = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });

      expectBizError(res, BizCode.POSITION_ASSIGNMENT_CONCURRENT_FORBIDDEN);
    });

    // 杀死“既有任职配置停用/软删后被扩成全局兼任禁令”的变异。
    it('既有 Position/Rule 停用软删后，permissive target 仍可任命且旧 ACTIVE 任职保留', async () => {
      const retiredPositionId = await newPolicyConfig('retired-existing-config');
      const memberId = await newMember('retired-existing-config');
      const first = await appoint(adminAuth, orgTeamId, {
        positionId: retiredPositionId,
        memberId,
        startedAt,
      });
      expect(first.status).toBe(201);
      const firstId = first.body.data.id as string;

      const retiredAt = new Date('2026-07-18T00:00:00.000Z');
      await prisma.organizationPositionRule.updateMany({
        where: { nodeTypeCode: 'rescue-team', positionId: retiredPositionId },
        data: { status: PolicyStatus.INACTIVE, deletedAt: retiredAt },
      });
      await prisma.organizationPosition.update({
        where: { id: retiredPositionId },
        data: { status: PolicyStatus.INACTIVE, deletedAt: retiredAt },
      });

      const second = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });

      expect(second.status).toBe(201);
      await expect(
        prisma.organizationPositionAssignment.findUnique({
          where: { id: firstId },
          select: { status: true },
        }),
      ).resolves.toEqual({ status: 'ACTIVE' });
      await expect(
        prisma.organizationPositionAssignment.count({
          where: { memberId, status: 'ACTIVE', deletedAt: null },
        }),
      ).resolves.toBe(2);
    });

    // 杀死“只执行 allowMultiple、忽略 rule.maxCount”的变异。
    it('allowMultiple=true 时 rule.maxCount=2 仍硬限第 3 人', async () => {
      const cappedPositionId = await newPolicyConfig('rule-max-two', {
        position: { allowMultiple: true },
        rule: { maxCount: 2 },
      });
      const first = await appoint(adminAuth, orgTeamId, {
        positionId: cappedPositionId,
        memberId: await newMember('max-first'),
        startedAt,
      });
      const second = await appoint(adminAuth, orgTeamId, {
        positionId: cappedPositionId,
        memberId: await newMember('max-second'),
        startedAt,
      });
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);

      const third = await appoint(adminAuth, orgTeamId, {
        positionId: cappedPositionId,
        memberId: await newMember('max-third'),
        startedAt,
      });

      expectBizError(third, BizCode.POSITION_ASSIGNMENT_SINGLE_HOLDER);
    });

    // 杀死“rule.maxCount 放宽 Position.allowMultiple=false”的变异。
    it('allowMultiple=false 与 rule.maxCount=6 冲突时仍取上限 1', async () => {
      const cappedPositionId = await newPolicyConfig('position-max-one', {
        position: { allowMultiple: false },
        rule: { maxCount: 6 },
      });
      const first = await appoint(adminAuth, orgTeamId, {
        positionId: cappedPositionId,
        memberId: await newMember('strict-first'),
        startedAt,
      });
      expect(first.status).toBe(201);

      const second = await appoint(adminAuth, orgTeamId, {
        positionId: cappedPositionId,
        memberId: await newMember('strict-second'),
        startedAt,
      });

      expectBizError(second, BizCode.POSITION_ASSIGNMENT_SINGLE_HOLDER);
    });

    it('INACTIVE position 与 INACTIVE rule 都禁止新任命', async () => {
      const inactivePositionId = await newPolicyConfig('inactive-position', {
        position: { status: PolicyStatus.INACTIVE },
      });
      const inactiveRulePositionId = await newPolicyConfig('inactive-rule', {
        rule: { status: PolicyStatus.INACTIVE },
      });

      const inactivePosition = await appoint(adminAuth, orgTeamId, {
        positionId: inactivePositionId,
        memberId: await newMember('inactive-position'),
        startedAt,
      });
      const inactiveRule = await appoint(adminAuth, orgTeamId, {
        positionId: inactiveRulePositionId,
        memberId: await newMember('inactive-rule'),
        startedAt,
      });

      expectBizError(inactivePosition, BizCode.POSITION_ASSIGNMENT_RULE_NOT_MATCHED);
      expectBizError(inactiveRule, BizCode.POSITION_ASSIGNMENT_RULE_NOT_MATCHED);
    });

    it('单人独占:allowMultiple=false 且已有在任者(他人)→ SINGLE_HOLDER', async () => {
      const holder = await newMember('single-holder');
      const other = await newMember('single-other');
      const first = await appoint(adminAuth, orgTeam2Id, {
        positionId: posTeamLeaderId,
        memberId: holder,
        startedAt,
      });
      expect(first.status).toBe(201);
      const res = await appoint(adminAuth, orgTeam2Id, {
        positionId: posTeamLeaderId,
        memberId: other,
        startedAt,
      });
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_SINGLE_HOLDER);
    });

    it('防重:同人同组织同职务已有 active → ALREADY_EXISTS', async () => {
      const memberId = await newMember('dup');
      const first = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      expect(first.status).toBe(201);
      const res = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_ALREADY_EXISTS);
    });

    it('org 不存在 → ORGANIZATION_NOT_FOUND', async () => {
      const res = await appoint(adminAuth, 'cl0000000000000000000000', {
        positionId: posViceId,
        memberId: await newMember('noorg'),
        startedAt,
      });
      expectBizError(res, BizCode.ORGANIZATION_NOT_FOUND);
    });

    it('position 不存在 → POSITION_NOT_FOUND', async () => {
      const res = await appoint(adminAuth, orgTeamId, {
        positionId: 'cl0000000000000000000000',
        memberId: await newMember('nopos'),
        startedAt,
      });
      expectBizError(res, BizCode.POSITION_NOT_FOUND);
    });

    it('member 不存在 → MEMBER_NOT_FOUND', async () => {
      const res = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId: 'cl0000000000000000000000',
        startedAt,
      });
      expectBizError(res, BizCode.MEMBER_NOT_FOUND);
    });
  });

  // ============ 撤销 + 历史 ============

  describe('撤销 + 历史', () => {
    it('required/minCount 是 advisory:低于建议下限仍可撤销', async () => {
      const advisoryPositionId = await newPolicyConfig('advisory-lower-bound', {
        rule: { required: true, minCount: 2, maxCount: 3 },
      });
      const memberId = await newMember('advisory-revoke');
      const created = await appoint(adminAuth, orgTeamId, {
        positionId: advisoryPositionId,
        memberId,
        startedAt,
      });
      expect(created.status).toBe(201);

      const revoked = await request(httpServer(app))
        .post(`/api/admin/v1/position-assignments/${created.body.data.id}/revoke`)
        .set('Authorization', adminAuth);

      expect(revoked.status).toBe(200);
      expect(revoked.body.data.status).toBe('REVOKED');
      const activeCount = await prisma.organizationPositionAssignment.count({
        where: {
          organizationId: orgTeamId,
          positionId: advisoryPositionId,
          status: 'ACTIVE',
          deletedAt: null,
        },
      });
      expect(activeCount).toBe(0);
    });

    it('撤销 active → 200 + REVOKED + revokedByUserId + endedAt;org 轴不再 active,队员轴仍可见', async () => {
      const memberId = await newMember('revoke');
      const created = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      const paId = created.body.data.id as string;

      const rev = await request(httpServer(app))
        .post(`/api/admin/v1/position-assignments/${paId}/revoke`)
        .set('Authorization', adminAuth);
      expect(rev.status).toBe(200);
      expect(rev.body.data.status).toBe('REVOKED');
      expect(rev.body.data.revokedByUserId).toBeTruthy();
      expect(rev.body.data.endedAt).toBeTruthy();

      // 组织轴(仅 ACTIVE)不再含
      const orgList = await request(httpServer(app))
        .get(`/api/admin/v1/organizations/${orgTeamId}/position-assignments`)
        .set('Authorization', adminAuth);
      expect((orgList.body.data as Array<{ id: string }>).some((a) => a.id === paId)).toBe(false);

      // 队员轴(含历史)仍含,状态 REVOKED
      const memberList = await request(httpServer(app))
        .get(`/api/admin/v1/members/${memberId}/position-assignments`)
        .set('Authorization', adminAuth);
      const found = (memberList.body.data as Array<{ id: string; status: string }>).find(
        (a) => a.id === paId,
      );
      expect(found?.status).toBe('REVOKED');
    });

    it('重复撤销 → ALREADY_ENDED', async () => {
      const memberId = await newMember('re-revoke');
      const created = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      const paId = created.body.data.id as string;
      await request(httpServer(app))
        .post(`/api/admin/v1/position-assignments/${paId}/revoke`)
        .set('Authorization', adminAuth);
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/position-assignments/${paId}/revoke`)
        .set('Authorization', adminAuth);
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_ALREADY_ENDED);
    });

    it('撤销不存在 → NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/position-assignments/cl0000000000000000000000/revoke')
        .set('Authorization', adminAuth);
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_NOT_FOUND);
    });

    it('历史链:同人-组织-职务 任命→撤销→再任命,history(:firstId) 返 2 条', async () => {
      const memberId = await newMember('hist');
      const first = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt,
      });
      const firstId = first.body.data.id as string;
      await request(httpServer(app))
        .post(`/api/admin/v1/position-assignments/${firstId}/revoke`)
        .set('Authorization', adminAuth);
      // 撤销后再任命(旧行 REVOKED 不占 active 唯一)
      const second = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId,
        startedAt: '2099-08-01T00:00:00.000Z',
      });
      expect(second.status).toBe(201);

      const hist = await request(httpServer(app))
        .get(`/api/admin/v1/position-assignments/${firstId}/history`)
        .set('Authorization', adminAuth);
      expect(hist.status).toBe(200);
      const rows = hist.body.data as Array<{ id: string; status: string }>;
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.status)).toEqual(['REVOKED', 'ACTIVE']);
    });

    it('历史 :id 不存在 → NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/position-assignments/cl0000000000000000000000/history')
        .set('Authorization', adminAuth);
      expectBizError(res, BizCode.POSITION_ASSIGNMENT_NOT_FOUND);
    });
  });

  // ============ 副队长甲兼任并存(allowConcurrent) ============

  describe('副队长甲场景:同人两队职务并存', () => {
    it('副队长@team(兼容) + 队长@另一队(isConcurrent=true)两条 active 并存', async () => {
      const zhao = await newMember('zhao');
      // 另建一支独立救援队,避免与「单人独占」用例占用的 orgTeam2 team-leader 冲突(副队长甲兼 SAMT 队长)。
      const orgZhaoTeam = await prisma.organization.create({
        data: { name: 'pa-e2e-zhao-team', nodeTypeCode: 'rescue-team' },
        select: { id: true },
      });
      const a1 = await appoint(adminAuth, orgTeamId, {
        positionId: posViceId,
        memberId: zhao,
        startedAt,
      });
      expect(a1.status).toBe(201);
      const a2 = await appoint(adminAuth, orgZhaoTeam.id, {
        positionId: posTeamLeaderId,
        memberId: zhao,
        startedAt,
        isConcurrent: true,
      });
      expect(a2.status).toBe(201);
      expect(a2.body.data.isConcurrent).toBe(true);

      const memberList = await request(httpServer(app))
        .get(`/api/admin/v1/members/${zhao}/position-assignments`)
        .set('Authorization', adminAuth);
      const active = (memberList.body.data as Array<{ status: string }>).filter(
        (a) => a.status === 'ACTIVE',
      );
      expect(active).toHaveLength(2);
    });
  });
});
