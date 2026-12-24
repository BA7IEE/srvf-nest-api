import { upgradeRegistrationExport } from '../../scripts/upgrade-registration-export';
import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../../src/database/prisma.service';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { loginAs } from '../fixtures/auth.fixture';
import { TEST_PASSWORD_HASH } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

const readCode = 'activity-registration.read.record';
const startedAt = new Date('2021-01-01');
describe('报名查看和导出按同一活动分别核权', () => {
  let app: INestApplication;
  let db: PrismaService;
  const get = (id: string, auth: string, suffix = '') =>
    request(httpServer(app))
      .get('/api/admin/v1/activities/' + id + '/registrations' + suffix)
      .set('Authorization', auth);
  async function member(name: string, orgId: string) {
    const m = await db.member.create({
      data: { memberNo: 'E-' + name, ...memberIdentityData('合成' + name), gradeCode: 'level-2' },
    });
    await db.memberOrganizationMembership.create({
      data: { memberId: m.id, organizationId: orgId, membershipType: 'PRIMARY', startedAt },
    });
    const u = await db.user.create({
      data: {
        username: 'export-' + name,
        memberId: m.id,
        role: Role.USER,
        passwordHash: TEST_PASSWORD_HASH,
      },
    });
    return { id: u.id, memberId: m.id, auth: (await loginAs(app, u.username)).authHeader };
  }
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
    const activity = await db.activity.create({
      data: {
        title: '合成活动' + name,
        activityTypeCode: 'test',
        startAt: new Date('2026-01-01'),
        endAt: new Date('2026-01-02'),
        location: '合成',
        statusCode: 'published',
        organizationId: group.id,
      },
    });
    return { dept: dept.id, group: group.id, act: activity.id };
  }
  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    db = app.get(PrismaService);
  });
  afterAll(async () => {
    await app.close();
  });
  it('正副组长和分管能查本次活动的外部门报名，单独浏览不授予下载', async () => {
    const a = await tree('甲'),
      b = await tree('乙');
    const viewer = await db.permission.create({
      data: {
        code: readCode,
        module: 'activity-registration',
        action: 'read',
        resourceType: 'record',
      },
    });
    const role = async (code: string) =>
      db.rbacRole.create({
        data: { code, displayName: code, rolePermissions: { create: { permissionId: viewer.id } } },
      });
    const leader = await member('lead', a.group),
      deputy = await member('deputy', a.group),
      supervisor = await member('supervisor', a.dept),
      outsider = await member('cross', b.dept);
    const appoint = async (who: typeof leader, code: string, roleCode: string, isLead: boolean) => {
      const r = await role(roleCode);
      const position = await db.organizationPosition.create({
        data: { code, name: code, categoryCode: isLead ? 'LEADER' : 'DEPUTY' },
      });
      await db.organizationPositionRolePolicy.create({
        data: { positionId: position.id, roleId: r.id, scopeMode: 'EXACT' },
      });
      return db.organizationPositionAssignment.create({
        data: {
          positionId: position.id,
          memberId: who.memberId,
          organizationId: a.group,
          startedAt,
        },
      });
    };
    const leadTerm = await appoint(leader, 'group-leader', 'group-manager', true);
    await appoint(deputy, 'deputy-group-leader', 'group-readonly', false);
    await role('org-supervisor');
    const supervision = await db.organizationSupervisionAssignment.create({
      data: {
        supervisorMemberId: supervisor.memberId,
        organizationId: a.dept,
        startedAt,
        scopeMode: 'TREE',
      },
    });
    await db.activityRegistration.create({
      data: { activityId: a.act, memberId: outsider.memberId, statusCode: 'pass' },
    });
    const statuses: number[] = [];
    for (const person of [leader, deputy, supervisor]) {
      const listed = await get(a.act, person.auth).expect(200);
      expect(listed.body.data.items).toHaveLength(1);
      expect(JSON.stringify(listed.body.data.items)).toContain('E-cross');
      expectBizError(await get(b.act, person.auth), BizCode.RBAC_FORBIDDEN);
      const file = await get(a.act, person.auth, '/export?scope=all');
      expect(listed.body.data.canExport).toBe(false);
      expectBizError(file, BizCode.RBAC_FORBIDDEN);
      expectBizError(await get(a.act, person.auth, '/export'), BizCode.RBAC_FORBIDDEN);
      statuses.push(file.status);
    }
    expect(statuses).toEqual([403, 403, 403]);
    const auditCount = () =>
      db.auditLog.count({
        where: {
          event: 'registration.review',
          resourceType: 'activity',
          resourceId: a.act,
          context: { path: ['extra', 'operation'], equals: 'export' },
        },
      });
    expect(await auditCount()).toBe(0);

    // 仿真已有的内置权限子集。只为四个保留导出资格的内置角色增补，不依赖全量 seed。
    for (const name of [
      'biz-admin',
      'org-admin',
      'activity-owner',
      'activity-registration-collaborator',
      'org-readonly',
    ])
      await role(name);
    const database = (await db.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`)[0]
      .db;
    await expect(upgradeRegistrationExport(db, 'wrong', 'apply')).rejects.toThrow(
      '数据库名或迁移基线不符',
    );
    const preview = await upgradeRegistrationExport(db, database, 'check');
    expect(preview.createPermission).toBe(true);
    expect(preview.changes.map((v) => v.role)).toEqual([
      'activity-owner',
      'activity-registration-collaborator',
      'biz-admin',
      'org-admin',
    ]);
    expect(await db.permission.count({ where: { action: 'export' } })).toBe(0);
    const applied = await upgradeRegistrationExport(db, database, 'apply');
    expect(applied.changes).toEqual(preview.changes);
    expect((await upgradeRegistrationExport(db, database, 'apply')).changes).toEqual([]);
    const code = 'activity-registration.export.record';
    const perm = await db.permission.findUniqueOrThrow({ where: { code } });
    const exportOnly = await db.rbacRole.create({
      data: {
        code: 'separate-download',
        displayName: '仅导出',
        rolePermissions: { create: { permissionId: perm.id } },
      },
    });
    const elsewhere = await db.roleBinding.create({
      data: {
        principalType: 'USER',
        principalId: leader.id,
        roleId: exportOnly.id,
        scopeType: 'ORGANIZATION_TREE',
        scopeOrgId: b.dept,
        startedAt,
      },
    });
    // A 仅能看，B 仅有下载，彼此不能相拼。
    for (const id of [a.act, b.act])
      expectBizError(await get(id, leader.auth, '/export'), BizCode.RBAC_FORBIDDEN);
    expect((await get(a.act, leader.auth).expect(200)).body.data.canExport).toBe(false);
    const explicit = await db.roleBinding.create({
      data: {
        principalType: 'USER',
        principalId: leader.id,
        roleId: exportOnly.id,
        scopeType: 'ACTIVITY',
        scopeActivityId: a.act,
        startedAt,
      },
    });
    expect((await get(a.act, leader.auth).expect(200)).body.data.canExport).toBe(true);
    const csv = await get(a.act, leader.auth, '/export').expect(200);
    expect(csv.headers['cache-control']).toContain('no-store');
    expect(csv.text).toContain('E-cross');
    expect(csv.text.split('\n')[0].split(',')).toHaveLength(11);
    expect(csv.text.split('\n')[0]).not.toMatch(/phone|mobile|contact/i);
    expect(await auditCount()).toBe(1);
    await db.roleBinding.update({
      where: { id: explicit.id },
      data: { status: 'ENDED', endedAt: new Date(2022, 0, 1) },
    });
    expectBizError(await get(a.act, leader.auth, '/export'), BizCode.RBAC_FORBIDDEN);
    expect(await auditCount()).toBe(1);

    const orgAdmin = await db.rbacRole.findUniqueOrThrow({ where: { code: 'org-admin' } });
    const other = await db.roleBinding.create({
      data: {
        principalType: 'USER',
        principalId: supervisor.id,
        roleId: orgAdmin.id,
        scopeType: 'ORGANIZATION_TREE',
        scopeOrgId: b.dept,
        startedAt,
      },
    });
    expectBizError(await get(a.act, supervisor.auth, '/export'), BizCode.RBAC_FORBIDDEN);
    await get(b.act, supervisor.auth, '/export').expect(200);
    await db.organizationSupervisionAssignment.update({
      where: { id: supervision.id },
      data: { status: 'REVOKED', endedAt: new Date() },
    });
    expectBizError(await get(a.act, supervisor.auth), BizCode.RBAC_FORBIDDEN);
    await get(b.act, supervisor.auth, '/export').expect(200);
    await db.organizationPositionAssignment.update({
      where: { id: leadTerm.id },
      data: { status: 'REVOKED', endedAt: new Date() },
    });
    expectBizError(await get(a.act, leader.auth), BizCode.RBAC_FORBIDDEN);

    // 撤回只碰本次增补，保留手工授权、现有身份和其他映射。
    expect((await upgradeRegistrationExport(db, database, 'undo')).changes).toHaveLength(4);
    expect((await upgradeRegistrationExport(db, database, 'undo')).changes).toHaveLength(0);
    expect(
      await db.rolePermission.count({ where: { permissionId: perm.id, roleId: exportOnly.id } }),
    ).toBe(1);
    expect(await db.roleBinding.count({ where: { id: { in: [other.id, elsewhere.id] } } })).toBe(2);
    expectBizError(await get(b.act, supervisor.auth, '/export'), BizCode.RBAC_FORBIDDEN);
    await get(b.act, supervisor.auth).expect(200);
    expect((await upgradeRegistrationExport(db, database, 'apply')).changes).toHaveLength(4);
    await get(b.act, supervisor.auth, '/export').expect(200);
    expect(await db.auditLog.count({ where: { event: 'role-permission.replace' } })).toBe(12);
  });
});
