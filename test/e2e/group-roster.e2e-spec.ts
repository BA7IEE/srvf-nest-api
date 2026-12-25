import type { INestApplication } from '@nestjs/common';
import type { MembershipType, Prisma } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import request from 'supertest';
import { upgradeMemberAccess } from '../../scripts/upgrade-member-access';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { upgradeRosterContact } from '../../scripts/upgrade-roster-contact';
import { loginAs } from '../fixtures/auth.fixture';
import { TEST_PASSWORD, TEST_PASSWORD_HASH } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { assertTestDatabaseUrl } from '../setup/test-db';

const admin = '/api/admin/v1/group-rosters';
const mobile = '/api/app/v1/my/group-rosters';
const startedAt = new Date('2021-01-01');
const endedAt = new Date('2022-01-01');
const future = new Date('2100-01-01');

describe('小组名册独立读面', () => {
  let app: INestApplication;
  let db: PrismaService;
  let a: string, b: string, c: string, leader: string, deputy: string, ordinary: string;
  let leadId: string, deputyId: string, ordinaryId: string, crossId: string;
  const get = (path: string, auth: string) =>
    request(httpServer(app)).get(path).set('Authorization', auth);
  const list = (
    base: string,
    id: string,
    auth: string,
    query: Record<string, string | number | undefined> = {},
  ) => get(base + '/' + id + '/members', auth).query(query);
  async function org(parentId: string, name: string) {
    const { id } = await db.organization.create({
      data: { name, parentId, nodeTypeCode: 'group' },
    });
    await db.organizationClosure.createMany({
      data: [
        { ancestorId: id, descendantId: id, depth: 0 },
        { ancestorId: parentId, descendantId: id, depth: 1 },
      ],
    });
    return id;
  }
  async function join(
    memberId: string,
    organizationId: string,
    membershipType: MembershipType = 'SECONDARY',
    other: Partial<Prisma.MemberOrganizationMembershipUncheckedCreateInput> = {},
  ) {
    return db.memberOrganizationMembership.create({
      data: { memberId, organizationId, membershipType, startedAt, ...other },
    });
  }
  async function person(memberNo: string, name: string, department: string, registered = true) {
    const { id } = await db.member.create({
      data: { memberNo, ...memberIdentityData(name, '不应出现在名册'), gradeCode: 'level-2' },
    });
    await join(id, department, 'PRIMARY');
    if (!registered) return id;
    await db.user.create({
      data: { username: 'roster-' + memberNo, memberId: id, passwordHash: TEST_PASSWORD_HASH },
    });
    return id;
  }
  async function appoint(
    memberId: string,
    organizationId: string,
    code: string,
    other: Partial<Prisma.OrganizationPositionAssignmentUncheckedCreateInput> = {},
  ) {
    const position = await db.organizationPosition.findUniqueOrThrow({ where: { code } });
    return db.organizationPositionAssignment.create({
      data: { memberId, organizationId, positionId: position.id, startedAt, ...other },
    });
  }
  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    db = app.get(PrismaService);
    assertTestDatabaseUrl(process.env.DATABASE_URL);
    execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed.ts'], {
      stdio: 'pipe',
      env: {
        ...process.env,
        APP_ENV: 'test',
        SUPER_ADMIN_USERNAME: 'group-roster-sa',
        SUPER_ADMIN_PASSWORD: TEST_PASSWORD,
        SUPER_ADMIN_EMAIL: '',
        RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
      },
    });
    const first = await db.organization.findUniqueOrThrow({ where: { code: 'SECT' } });
    const second = await db.organization.findUniqueOrThrow({ where: { code: 'SWRT' } });
    a = await org(first.id, '一组');
    b = await org(first.id, '二组');
    c = await org(second.id, '一组');
    leadId = await person('0001', '正职', first.id);
    deputyId = await person('0002', '副职', first.id);
    ordinaryId = await person('0003', '普通成员', first.id);
    crossId = await person('0004', '跨部成员', second.id, false);
    for (const id of [leadId, deputyId, ordinaryId, crossId]) await join(id, a);
    await join(leadId, b);
    await join(crossId, c);
    await appoint(leadId, a, 'group-leader');
    await appoint(leadId, b, 'deputy-group-leader');
    await appoint(deputyId, a, 'deputy-group-leader');
    const only = await person('0005', '同名小组', second.id, false);
    await join(only, c);
    const pinned = await person('0006', '主属小组', a, false);
    await join(pinned, a);
    for (const [i, type] of (['SUPPORT', 'TEMPORARY'] as const).entries())
      await join(await person('001' + i, '临时支援', first.id, false), a, type);
    const invalid: Partial<Prisma.MemberOrganizationMembershipUncheckedCreateInput>[] = [
      { status: 'ENDED', endedAt },
      { status: 'SUSPENDED' },
      { startedAt: future },
      { deletedAt: endedAt },
    ];
    for (const [i, change] of invalid.entries())
      await join(await person('002' + i, '归属无效', first.id, false), a, 'SECONDARY', change);
    for (const n of ['30', '31', '32', '33']) {
      const id = await person(n, '停用或删除', first.id);
      await join(id, a);
      if (n === '30' || n === '31')
        await db.member.update({
          where: { id },
          data: n === '30' ? { status: 'INACTIVE' } : { deletedAt: endedAt },
        });
      else
        await db.user.updateMany({
          where: { memberId: id },
          data: n === '32' ? { status: 'DISABLED' } : { deletedAt: endedAt },
        });
    }
    leader = (await loginAs(app, 'roster-0001')).authHeader;
    deputy = (await loginAs(app, 'roster-0002')).authHeader;
    ordinary = (await loginAs(app, 'roster-0003')).authHeader;
  }, 60000);
  afterAll(async () => {
    await app.close();
  });

  it('新库只新增两个只读角色映射，增补脚本只读检查和重复执行均为空', async () => {
    const rows = await db.rolePermission.findMany({
      where: { permission: { code: 'member.read.group-roster' } },
      select: { role: { select: { code: true } } },
    });
    expect(rows.map((r) => r.role.code).sort()).toEqual(['group-manager', 'group-readonly']);
    const [{ name }] = await db.$queryRaw<
      Array<{ name: string }>
    >`SELECT current_database() AS name`;
    const contacts = await db.rolePermission.findMany({
      where: { permission: { code: 'member.read.roster-contact' } },
      select: { role: { select: { code: true } } },
    });
    expect(contacts.map((r) => r.role.code).sort()).toEqual([
      'group-manager',
      'group-readonly',
      'org-supervisor',
    ]);
    for (const mode of ['check', 'apply', 'undo'] as const) {
      expect((await upgradeRosterContact(db, name, mode)).changes).toEqual([]);
    }
    await expect(upgradeMemberAccess(db, 'other', true)).rejects.toThrow('数据库名');
    for (const apply of [false, true]) {
      await expect(upgradeMemberAccess(db, name, apply)).resolves.toEqual({
        apply,
        permissions: [],
        bindings: [],
      });
    }
  });

  it.each([admin, mobile])(
    '%s 同范围选项、查询与总数，编号精确、通配符为字面量，名单不含身份及敏感字段',
    async (base) => {
      const [first, second] = await Promise.all(
        ['SECT', 'SWRT'].map((code) => db.organization.findUniqueOrThrow({ where: { code } })),
      );
      const choices = await get(base, leader).expect(200);
      expect(choices.body.data).toEqual(
        expect.arrayContaining([
          { groupId: a, groupName: '一组', departmentName: first.name },
          { groupId: b, groupName: '二组', departmentName: first.name },
        ]),
      );
      expect(choices.body.data).toHaveLength(2);
      expect((await get(base, deputy)).body.data).toEqual([
        { groupId: a, groupName: '一组', departmentName: first.name },
      ]);
      expect((await get(base, ordinary)).body.data).toEqual([]);
      for (const auth of [leader, deputy]) {
        const r = await list(base, a, auth, { page: 2, pageSize: 3 }).expect(200);
        expect(r.headers['cache-control']).toContain('no-store');
        expect(r.body.data).toEqual({
          page: 2,
          pageSize: 3,
          total: 5,
          items: [
            {
              memberNo: '0004',
              realName: '跨部成员',
              departmentName: second.name,
              groupName: '一组',
              gradeLabel: '正式队员2级',
            },
            {
              memberNo: '0006',
              realName: '主属小组',
              departmentName: first.name,
              groupName: '一组',
              gradeLabel: '正式队员2级',
            },
          ],
        });
        for (const keyword of ['0004', ' 跨部 '])
          expect((await list(base, a, auth, { keyword })).body.data.total).toBe(1);
        for (const keyword of ['004', '同名', '%', '_', '不应'])
          expect((await list(base, a, auth, { keyword })).body.data.total).toBe(0);
        for (const testId of [c, first.id, 'missing-group'])
          expectBizError(await list(base, testId, auth), BizCode.RBAC_FORBIDDEN);
      }
      expect((await list(base, b, leader)).body.data.total).toBe(1);
      expectBizError(await list(base, b, deputy), BizCode.RBAC_FORBIDDEN);
      expectBizError(await list(base, a, ordinary), BizCode.RBAC_FORBIDDEN);
      for (const query of [
        { pageSize: 101 },
        { memberId: crossId },
        { includeDescendants: 'true' },
      ])
        await list(base, a, leader, query).expect(400);
      await list(base, a, leader, { page: '999999999999999' }).expect(400);
      await request(httpServer(app)).get(base).expect(401);
    },
  );

  it.each(['member.read.group-roster', 'member.read.roster-contact'])(
    '超管不能用手工授码或预览把 %s 变成自定义角色的一般权限',
    async (code) => {
      const sa = (await loginAs(app, 'group-roster-sa')).authHeader;
      const custom = await db.rbacRole.create({
        data: { code: 'roster-test-' + code.split('.').pop(), displayName: '合成权限试验' },
      });
      const path = '/api/system/v1/roles/' + custom.id + '/permissions';
      const input = { permissionCodes: [code], expectedRevision: 0 };
      const preview = await request(httpServer(app))
        .post(path + '/preview')
        .set('Authorization', sa)
        .send(input)
        .expect(200);
      expect(preview.body.data).toMatchObject({
        valid: false,
        blockingIssues: [{ bizCode: BizCode.RBAC_FORBIDDEN.code }],
      });
      expectBizError(
        await request(httpServer(app)).put(path).set('Authorization', sa).send(input),
        BizCode.RBAC_FORBIDDEN,
      );
      expect(await db.rolePermission.count({ where: { roleId: custom.id } })).toBe(0);
      expect((await get(admin, sa)).body.data).toEqual([]);
      expectBizError(await list(admin, a, sa), BizCode.RBAC_FORBIDDEN);
    },
  );

  it('名册不打开一般档案，直接给成员绑定小组角色或过期任职也不能换来名册', async () => {
    expectBizError(await get('/api/admin/v1/members/' + crossId, leader), BizCode.RBAC_FORBIDDEN);
    const role = await db.rbacRole.findUniqueOrThrow({ where: { code: 'group-manager' } });
    await db.roleBinding.create({
      data: {
        principalType: 'MEMBER',
        principalId: ordinaryId,
        scopeType: 'GLOBAL',
        roleId: role.id,
        startedAt,
      },
    });
    const assignment = await appoint(ordinaryId, a, 'group-leader', { endedAt });
    expectBizError(await list(admin, a, ordinary), BizCode.RBAC_FORBIDDEN);
    await db.organizationPositionAssignment.update({
      where: { id: assignment.id },
      data: { startedAt: future, endedAt: null },
    });
    expectBizError(await list(mobile, a, ordinary), BizCode.RBAC_FORBIDDEN);
    expect((await get(mobile, ordinary)).body.data).toEqual([]);
  });

  it('嵌套组只看当前层，部门取最近的非小组祖先，不能跨上下级扩权', async () => {
    const nested = await org(a, '分队');
    const parent = await db.organization.findUniqueOrThrow({
      where: { id: a },
      include: { parent: true },
    });
    const dept = parent.parent!;
    await db.organizationClosure.create({
      data: { ancestorId: dept.id, descendantId: nested, depth: 2 },
    });
    const member = await person('N01', '嵌套组组长', nested);
    await appoint(member, nested, 'group-leader');
    const auth = (await loginAs(app, 'roster-N01')).authHeader;
    expect((await get(mobile, auth)).body.data).toEqual([
      { groupId: nested, groupName: '分队', departmentName: dept.name },
    ]);
    const page = await list(admin, nested, auth).expect(200);
    expect(page.body.data.items).toEqual([
      {
        memberNo: 'N01',
        realName: '嵌套组组长',
        departmentName: dept.name,
        groupName: '分队',
        gradeLabel: '正式队员2级',
      },
    ]);
    expectBizError(await list(mobile, a, auth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await list(admin, nested, leader), BizCode.RBAC_FORBIDDEN);
    expect((await list(admin, a, leader)).body.data.total).toBe(5);
  });

  it('停用职务定义限制新任命，已有有效任职的权限与存量升级仍正常', async () => {
    const where = { code: 'deputy-group-leader' };
    await db.organizationPosition.update({ where, data: { status: 'INACTIVE' } });
    try {
      const [{ name }] = await db.$queryRaw<
        Array<{ name: string }>
      >`SELECT current_database() AS name`;
      await expect(upgradeMemberAccess(db, name, false)).resolves.toEqual({
        apply: false,
        permissions: [],
        bindings: [],
      });
      await list(mobile, a, deputy).expect(200);
      await list(admin, b, leader).expect(200);
    } finally {
      await db.organizationPosition.update({ where, data: { status: 'ACTIVE' } });
    }
  });

  it('撤职、离组和职务策略停用后旧会话只失去对应名册', async () => {
    await db.organizationPositionAssignment.updateMany({
      where: { memberId: deputyId },
      data: { status: 'REVOKED', endedAt },
    });
    await db.memberOrganizationMembership.updateMany({
      where: { memberId: leadId, organizationId: a },
      data: { status: 'SUSPENDED' },
    });
    for (const base of [mobile, admin]) {
      for (const auth of [leader, deputy])
        expectBizError(await list(base, a, auth), BizCode.RBAC_FORBIDDEN);
      expect((await get(base, leader)).body.data).toHaveLength(1);
      await list(base, b, leader).expect(200);
    }
    const policy = await db.organizationPositionRolePolicy.findFirstOrThrow({
      where: { role: { code: 'group-readonly' } },
    });
    await db.organizationPositionRolePolicy.update({
      where: { id: policy.id },
      data: { status: 'INACTIVE' },
    });
    expectBizError(await list(mobile, b, leader), BizCode.RBAC_FORBIDDEN);
    expect((await get(admin, leader)).body.data).toEqual([]);
  });
});
