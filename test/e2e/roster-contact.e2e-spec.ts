import { assertTestDatabaseUrl } from '../setup/test-db';
import { GroupRosterService } from '../../src/modules/members/group-roster.service';
import { GroupRosterQueryService } from '../../src/modules/members/group-roster-query.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { AppIdentityResolver } from '../../src/modules/users/app-identity.resolver';
import { upgradeRosterContact } from '../../scripts/upgrade-roster-contact';
import { AuditLogsService } from '../../src/modules/audit-logs/audit-logs.service';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { expectBizError } from '../helpers/biz-code.assert';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { TEST_PASSWORD_HASH } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

const paths = ['/api/admin/v1', '/api/app/v1/my'];
const startedAt = new Date('2021-01-01');
describe('名册单人档案电话', () => {
  let db: PrismaService;
  let app: INestApplication;
  const get = (path: string, auth: string) =>
    request(httpServer(app)).get(path).set('Authorization', auth);
  const reveal = (path: string, auth: string, memberNo: string) =>
    request(httpServer(app))
      .post(path + '/contact')
      .set('Authorization', auth)
      .send({ memberNo });
  async function tree(name: string) {
    const dept = await db.organization.create({ data: { name, nodeTypeCode: 'functional-dept' } });
    const group = await db.organization.create({
      data: { name: '一组', nodeTypeCode: 'group', parentId: dept.id },
    });
    await db.organizationClosure.createMany({
      data: [
        { ancestorId: dept.id, descendantId: dept.id, depth: 0 },
        { ancestorId: group.id, descendantId: group.id, depth: 0 },
        { ancestorId: dept.id, descendantId: group.id, depth: 1 },
      ],
    });
    return { dept: dept.id, group: group.id };
  }
  async function person(memberNo: string, organizationId: string, contact?: string) {
    const m = await db.member.create({
      data: { memberNo, ...memberIdentityData('队员' + memberNo), gradeCode: 'level-2' },
    });
    await db.memberOrganizationMembership.create({
      data: { memberId: m.id, organizationId, membershipType: 'PRIMARY', startedAt },
    });
    const u = await db.user.create({
      data: { username: 'contact-' + memberNo, memberId: m.id, passwordHash: TEST_PASSWORD_HASH },
    });
    if (contact)
      await db.memberProfile.create({
        data: { memberId: m.id, mobile: contact, workArea: '名册不返回工作区' },
      });
    return { id: m.id, uid: u.id, memberNo, auth: (await loginAs(app, u.username)).authHeader };
  }
  async function fixture() {
    const a = await tree('甲部'),
      b = await tree('乙部');
    const lead = await person('0001', a.dept),
      dep = await person('0002', a.group),
      supervisor = await person('0003', b.dept);
    const cross = await person('0004', b.dept, '13000000004'),
      ordinary = await person('0005', a.group, '13000000005');
    const join = (memberId: string, membershipType: 'SECONDARY' | 'SUPPORT' | 'TEMPORARY') =>
      db.memberOrganizationMembership.create({
        data: { organizationId: a.group, memberId, membershipType, startedAt },
      });
    const leadLeg = await join(lead.id, 'SECONDARY'),
      crossLeg = await join(cross.id, 'SECONDARY');
    const readGroup = await db.permission.create({
      data: {
        code: 'member.read.group-roster',
        module: 'member',
        action: 'read',
        resourceType: 'group-roster',
      },
    });
    const readMembers = await db.permission.create({
      data: {
        code: 'member.read.record',
        module: 'member',
        action: 'read',
        resourceType: 'record',
      },
    });
    const role = async (code: string, permissionId: string) =>
      db.rbacRole.create({
        data: { code, displayName: code, rolePermissions: { create: { permissionId } } },
      });
    const appoint = async (memberId: string, code: string, roleCode: string, isLead: boolean) => {
      const r = await role(roleCode, readGroup.id);
      const position = await db.organizationPosition.create({
        data: { code, name: code, categoryCode: isLead ? 'LEADER' : 'DEPUTY' },
      });
      const policy = await db.organizationPositionRolePolicy.create({
        data: { positionId: position.id, roleId: r.id, scopeMode: 'TREE' },
      });
      const term = await db.organizationPositionAssignment.create({
        data: { positionId: position.id, memberId, organizationId: a.group, startedAt },
      });
      return { r, term, policy };
    };
    const leader = await appoint(lead.id, 'group-leader', 'group-manager', true);
    const deputy = await appoint(dep.id, 'deputy-group-leader', 'group-readonly', false);
    const supervisorRole = await role('org-supervisor', readMembers.id);
    const supervision = await db.organizationSupervisionAssignment.create({
      data: {
        supervisorMemberId: supervisor.id,
        organizationId: a.dept,
        startedAt,
        scopeMode: 'TREE',
      },
    });
    return {
      a,
      b,
      lead,
      dep,
      supervisor,
      cross,
      ordinary,
      join,
      leadLeg,
      crossLeg,
      leader,
      deputy,
      supervisorRole,
      supervision,
    };
  }
  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(PrismaService);
  });
  beforeEach(async () => {
    await resetDb(app);
  });
  afterAll(async () => {
    await app.close();
  });
  const contactCode = 'member.read.roster-contact';
  const database = async () =>
    (await db.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`)[0].name;
  const apply = async () => upgradeRosterContact(db, await database(), 'apply');
  const groupPath = (base: string, org: string) => base + '/group-rosters/' + org;
  const supervised = (base: string, org: string) => base + '/supervised-rosters/' + org;
  const event = 'member.roster-contact.read';
  const readFields = ['departmentName', 'gradeLabel', 'groupName', 'memberNo', 'realName'];
  const assertRejected = (r: request.Response) => {
    expectBizError(r, BizCode.RBAC_FORBIDDEN);
    expect(JSON.stringify(r.body)).not.toMatch(/1300000|档案不透出/);
  };

  it('存量预览、精确增补、复跑及回退，异常职务策略和手误映射不自动修正', async () => {
    const { a, lead, cross, leader } = await fixture();
    const where = { code: contactCode };
    const name = await database();
    const path = groupPath(paths[0], a.group);
    assertRejected(await reveal(path, lead.auth, cross.memberNo));
    await expect(upgradeRosterContact(db, 'wrong', 'apply')).rejects.toThrow('数据库名');
    const plan = await upgradeRosterContact(db, name, 'check');
    expect(plan.createPermission).toBe(true);
    expect(plan.changes.map((x) => x.role)).toEqual([
      'group-manager',
      'group-readonly',
      'org-supervisor',
    ]);
    expect(await db.permission.findUnique({ where })).toBeNull();
    const mode = (scopeMode: 'EXACT' | 'TREE') =>
      db.organizationPositionRolePolicy.update({
        where: { id: leader.policy.id },
        data: { scopeMode },
      });
    await mode('EXACT');
    await expect(apply()).rejects.toThrow('小组职务策略');
    expect(await db.permission.findUnique({ where })).toBeNull();
    await mode('TREE');
    expect((await apply()).changes).toEqual(plan.changes);
    expect((await apply()).changes).toEqual([]);
    expect((await upgradeRosterContact(db, name, 'check')).changes).toEqual([]);
    await reveal(path, lead.auth, cross.memberNo).expect(200);
    const perm = await db.permission.findUniqueOrThrow({ where });
    const other = await db.rbacRole.create({
      data: {
        code: 'manual',
        displayName: '其他角色',
        rolePermissions: { create: { permissionId: perm.id } },
      },
    });
    await expect(apply()).rejects.toThrow('非预期角色映射');
    const undo = () => upgradeRosterContact(db, name, 'undo');
    expect((await undo()).changes).toHaveLength(3);
    expect((await undo()).changes).toEqual([]);
    expect(await db.permission.findUnique({ where })).not.toBeNull();
    assertRejected(await reveal(path, lead.auth, cross.memberNo));
    const manual = await db.rolePermission.findFirstOrThrow({
      where: { roleId: other.id, permissionId: perm.id },
    });
    await db.rolePermission.delete({ where: { id: manual.id } });
    expect((await apply()).changes).toHaveLength(3);
    const mapping = await db.rolePermission.findFirstOrThrow({
      where: { roleId: leader.r.id, permissionId: perm.id },
    });
    await db.rolePermission.delete({ where: { id: mapping.id } });
    const replaced = await db.rolePermission.create({
      data: { roleId: leader.r.id, permissionId: perm.id },
    });
    expect((await undo()).changes).toHaveLength(2);
    expect(await db.rolePermission.findUnique({ where: { id: replaced.id } })).not.toBeNull();
    await db.permission.update({ where, data: { description: '定义冲突' } });
    await expect(apply()).rejects.toThrow('定义冲突');
    expect(await db.auditLog.count({ where: { event: 'role-permission.replace' } })).toBe(11);
  });

  it('正副组长逐人查看本组主属与兼属。分管按主属和实际任期，纯外部门兼属不可见', async () => {
    const { a, b, lead, dep, supervisor, ordinary, cross, supervision, join } = await fixture();
    await apply();
    await db.user.update({
      where: { id: dep.uid },
      data: { phone: '13100000002', phoneVerifiedAt: new Date() },
    });
    const support = await person('0006', b.group),
      temp = await person('0007', b.group);
    await join(support.id, 'SUPPORT');
    await join(temp.id, 'TEMPORARY');
    for (const base of paths) {
      const path = groupPath(base, a.group);
      for (const actor of [lead, dep]) {
        const r = await get(path + '/members', actor.auth).expect(200);
        expect(r.body.data.total).toBe(4);
        for (const entry of r.body.data.items as Record<string, unknown>[])
          expect(Object.keys(entry).sort()).toEqual(readFields);
        expect(JSON.stringify(r.body)).not.toMatch(/1300000|1310000|名册不返回工作区/);
        const single = await reveal(path, actor.auth, cross.memberNo).expect(200);
        expect(single.body.data).toEqual({ mobile: '13000000004' });
        expect(single.headers['cache-control']).toMatch(/no-store/);
        expect((await reveal(path, actor.auth, ordinary.memberNo)).body.data).toEqual({
          mobile: '13000000005',
        });
        expect((await reveal(path, actor.auth, dep.memberNo)).body.data).toEqual({ mobile: null });
        for (const target of [support, temp])
          assertRejected(await reveal(path, actor.auth, target.memberNo));
        assertRejected(await reveal(groupPath(base, b.group), actor.auth, cross.memberNo));
        assertRejected(await reveal(path, actor.auth, '4'));
      }
      assertRejected(await reveal(path, ordinary.auth, cross.memberNo));
      assertRejected(await reveal(path, supervisor.auth, ordinary.memberNo));
      const scope = supervised(base, a.dept);
      const choices = await get(base + '/supervised-rosters', supervisor.auth).expect(200);
      expect(choices.body.data).toEqual([
        { organizationId: a.dept, organizationName: '甲部', includeDescendants: true },
      ]);
      const rows = await get(scope + '/members', supervisor.auth).expect(200);
      expect(rows.body.data.items.map((r: { memberNo: string }) => r.memberNo)).toEqual([
        '0001',
        '0002',
        '0005',
      ]);
      for (const row of rows.body.data.items as Record<string, unknown>[])
        expect(Object.keys(row).sort()).toEqual(readFields);
      expect((await reveal(scope, supervisor.auth, ordinary.memberNo)).body.data).toEqual({
        mobile: '13000000005',
      });
      assertRejected(await reveal(scope, supervisor.auth, cross.memberNo));
      assertRejected(await reveal(supervised(base, b.dept), supervisor.auth, cross.memberNo));
      assertRejected(await reveal(scope, lead.auth, ordinary.memberNo));
    }
    const exact = supervised(paths[0], a.dept);
    await db.organizationSupervisionAssignment.update({
      where: { id: supervision.id },
      data: { scopeMode: 'EXACT' },
    });
    const rows = await get(exact + '/members', supervisor.auth).expect(200);
    expect(rows.body.data.items.map((r: { memberNo: string }) => r.memberNo)).toEqual(['0001']);
    assertRejected(await reveal(exact, supervisor.auth, ordinary.memberNo));
    await reveal(exact, supervisor.auth, lead.memberNo).expect(200);
    await db.organizationSupervisionAssignment.update({
      where: { id: supervision.id },
      data: { status: 'REVOKED', endedAt: new Date() },
    });
    assertRejected(await reveal(exact, supervisor.auth, lead.memberNo));
    const entries = await db.auditLog.findMany({ where: { event } });
    expect(entries.some((x) => x.success && x.resourceId === cross.id)).toBe(true);
    expect(entries.some((x) => !x.success)).toBe(true);
    for (const row of entries) {
      const extra = (row.context as { extra: { outcome: string } }).extra;
      expect(row.success).toBe(extra.outcome === 'allowed');
      if (!row.success) expect(row.resourceId).toBeNull();
      expect(JSON.stringify(row.context)).not.toMatch(
        /1300000|1310000|名册不返回工作区|memberNo|mobile|手机号/,
      );
    }
  });
  it('撤职、离组、停用、无档案、旧号与跨角色拼接都按当前状态处理', async () => {
    const { a, lead, dep, cross, ordinary, leader, deputy, crossLeg, leadLeg } = await fixture();
    await apply();
    const path = groupPath(paths[0], a.group);
    await request(httpServer(app))
      .post(path + '/contact')
      .send({ memberNo: cross.memberNo })
      .expect(401);
    for (const data of [
      { memberNo: [cross.memberNo] },
      { memberNo: cross.memberNo, mobile: 'invalid' },
      { memberNo: ' 0004 ' },
      {},
    ]) {
      await request(httpServer(app))
        .post(path + '/contact')
        .set('Authorization', lead.auth)
        .send(data)
        .expect(400);
    }
    const getCross = () => reveal(path, lead.auth, cross.memberNo);
    await getCross().expect(200);
    await db.user.update({ where: { id: cross.uid }, data: { status: 'DISABLED' } });
    assertRejected(await getCross());
    await db.user.update({ where: { id: cross.uid }, data: { status: 'ACTIVE' } });
    await db.member.update({ where: { id: cross.id }, data: { status: 'INACTIVE' } });
    assertRejected(await getCross());
    await db.member.update({ where: { id: cross.id }, data: { status: 'ACTIVE' } });
    await db.memberProfile.update({
      where: { memberId: cross.id },
      data: { deletedAt: new Date() },
    });
    expect((await getCross().expect(200)).body.data).toEqual({ mobile: null });
    const end = (id: string) =>
      db.memberOrganizationMembership.update({
        where: { id },
        data: { status: 'ENDED', endedAt: new Date() },
      });
    await end(crossLeg.id);
    assertRejected(await getCross());
    const separate = await db.rbacRole.create({
      data: {
        code: 'extra-roster-contact',
        displayName: '独立来源',
        rolePermissions: { create: { permission: { connect: { code: contactCode } } } },
      },
    });
    const grant = async (user: string, roleId: string) =>
      db.roleBinding.create({
        data: { principalType: 'USER', principalId: user, roleId, scopeType: 'GLOBAL', startedAt },
      });
    await grant(lead.uid, separate.id);
    await grant(ordinary.uid, leader.r.id);
    assertRejected(await reveal(path, ordinary.auth, dep.memberNo));
    const link = await db.rolePermission.findFirstOrThrow({
      where: { roleId: leader.r.id, permission: { code: contactCode } },
    });
    await db.rolePermission.delete({ where: { id: link.id } });
    await get(path + '/members', lead.auth).expect(200);
    assertRejected(await reveal(path, lead.auth, ordinary.memberNo));
    await db.rolePermission.create({
      data: { roleId: leader.r.id, permissionId: link.permissionId },
    });
    await reveal(path, lead.auth, ordinary.memberNo).expect(200);
    await end(leadLeg.id);
    assertRejected(await reveal(path, lead.auth, ordinary.memberNo));
    await reveal(path, dep.auth, ordinary.memberNo).expect(200);
    await db.organizationPositionAssignment.update({
      where: { id: deputy.term.id },
      data: { status: 'REVOKED', endedAt: new Date() },
    });
    assertRejected(await reveal(path, dep.auth, ordinary.memberNo));
  });

  it('同一额度跨数据库会话时区计算，正负偏移不改变审计时间或连接设置', async () => {
    assertTestDatabaseUrl(process.env.DATABASE_URL);
    const { a, lead, cross } = await fixture();
    await apply();
    const actor = await db.user.findUniqueOrThrow({ where: { id: lead.uid } });
    const [{ before }] = await db.$queryRaw<
      Array<{ before: Date }>
    >`SELECT clock_timestamp() AS before`;
    for (const zone of ['Asia/Shanghai', 'UTC', 'America/New_York']) {
      const url = new URL(process.env.DATABASE_URL ?? '');
      url.searchParams.set('options', '-c TimeZone=' + zone);
      url.searchParams.set('connection_limit', '1');
      const scoped = new PrismaService({ datasourceUrl: url.toString() });
      try {
        const zoneNow = () => scoped.$queryRaw`SELECT current_setting('TimeZone') AS tz`;
        expect(await zoneNow()).toEqual([{ tz: zone }]);
        const service = new GroupRosterService(
          scoped,
          app.get(AuthzService),
          new AppIdentityResolver(scoped),
          app.get(GroupRosterQueryService),
          app.get(AuditLogsService),
        );
        const read = () =>
          service.contact(actor, 'admin', 'group', a.group, cross.memberNo, {
            requestId: 'test',
            ip: null,
            ua: null,
          });
        for (let i = 0; i < (zone === 'America/New_York' ? 8 : 6); i++) await read();
        if (zone === 'America/New_York')
          await expect(read()).rejects.toMatchObject({ biz: BizCode.TOO_MANY_REQUESTS });
        expect(await zoneNow()).toEqual([{ tz: zone }]);
      } finally {
        await scoped.$disconnect();
      }
    }
    const [{ after }] = await db.$queryRaw<
      Array<{ after: Date }>
    >`SELECT clock_timestamp() AS after`;
    expect(
      await db.auditLog.count({
        where: {
          actorUserId: actor.id,
          event: { in: [event, 'member.roster-contact.throttled'] },
          createdAt: { gte: before, lte: new Date(after.getTime() + 1) },
        },
      }),
    ).toBe(21);
  });

  it('审计落库失败不返回明文，多端在第 20 次受理边界只允许一笔，节流不续期', async () => {
    const { a, lead, cross, dep } = await fixture();
    await apply();
    const read = (idx: number, auth = lead.auth) =>
      reveal(groupPath(paths[idx], a.group), auth, cross.memberNo);
    const audit = app.get(AuditLogsService);
    const failed = jest
      .spyOn(audit, 'log')
      .mockRejectedValueOnce(new Error('synthetic audit unavailable'));
    try {
      const r = await read(0).expect(500);
      expect(JSON.stringify(r.body)).not.toContain('13000000004');
    } finally {
      failed.mockRestore();
    }
    const filter = { actorUserId: lead.uid, event };
    expect(await db.auditLog.count({ where: filter })).toBe(0);
    // 已经过期的一条追加记录不能占用新窗口，数据库和应用时区无关。
    await db.auditLog.create({
      data: { ...filter, resourceType: 'member', createdAt: new Date('2021-01-01'), context: {} },
    });
    assertRejected(await reveal(groupPath(paths[0], a.group), lead.auth, 'missing'));
    for (let i = 0; i < 18; i++) await read(i % 2).expect(200);
    const pair = await Promise.all([read(0), read(1)]);
    expect(pair.map((r) => r.status).sort()).toEqual([200, 429]);
    for (const i of [0, 1]) await read(i).expect(429);
    await read(1, dep.auth).expect(200);
    const rows = await db.auditLog.findMany({
      where: { ...filter, createdAt: { gte: new Date('2025-01-01') } },
    });
    expect(rows).toHaveLength(20);
    expect(rows.filter((r) => r.success)).toHaveLength(19);
    const limited = await db.auditLog.findMany({
      where: { actorUserId: lead.uid, event: 'member.roster-contact.throttled' },
    });
    expect(limited).toHaveLength(1);
    expect(limited[0]).toMatchObject({ resourceId: null, success: false });
  });
});
