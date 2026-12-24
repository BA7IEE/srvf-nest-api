import type { INestApplication } from '@nestjs/common';
import { RBAC_SEED_CATALOG } from '../../prisma/seed';
import { upgradeMemberAccess } from '../../scripts/upgrade-member-access';
import { PrismaService } from '../../src/database/prisma.service';
import { createTestApp } from '../setup/test-app';
import { resetDb } from '../setup/reset-db';

describe('已有内置角色的最小升级，不执行全量 seed', () => {
  let app: INestApplication;
  let db: PrismaService;
  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(PrismaService);
    await resetDb(app);
  });
  afterAll(async () => {
    await app.close();
  });

  it('第二个角色缺策略时审批前检查和落库均失败，恢复策略后仅添加两码及两条映射', async () => {
    const [{ name }] = await db.$queryRaw<
      Array<{ name: string }>
    >`SELECT current_database() AS name`;
    const before = await db.permission.create({
      data: {
        code: 'attendance.read.sheet',
        module: 'attendance',
        action: 'read',
        resourceType: 'sheet',
      },
    });
    const { groupManager, groupReadonly } = RBAC_SEED_CATALOG.roles;
    for (const { code } of [groupManager, groupReadonly]) {
      const policy = RBAC_SEED_CATALOG.positionRolePolicies.all.find((p) => p.roleCode === code)!;
      const role = await db.rbacRole.create({
        data: { code, displayName: code, permissionRevision: 4 },
      });
      const position = await db.organizationPosition.create({
        data: {
          code: policy.positionCode,
          name: policy.positionCode,
          categoryCode: code === groupManager.code ? 'LEADER' : 'DEPUTY',
          status: 'INACTIVE',
        },
      });
      await db.rolePermission.create({ data: { roleId: role.id, permissionId: before.id } });
      await db.organizationPositionRolePolicy.create({
        data: {
          roleId: role.id,
          positionId: position.id,
          scopeMode: policy.scopeMode,
          status: code === groupManager.code ? 'ACTIVE' : 'INACTIVE',
        },
      });
    }
    for (const apply of [false, true])
      await expect(upgradeMemberAccess(db, name, apply)).rejects.toThrow('职务策略');
    expect(await db.permission.count()).toBe(1);
    expect(await db.rolePermission.count()).toBe(2);
    expect(await db.rbacRole.count({ where: { permissionRevision: 4 } })).toBe(2);
    expect(await db.auditLog.count()).toBe(0);
    await db.organizationPositionRolePolicy.updateMany({
      where: { role: { code: groupReadonly.code } },
      data: { status: 'ACTIVE' },
    });
    const plan = await upgradeMemberAccess(db, name, false);
    expect(plan.permissions).toEqual(['member.change.login-phone', 'member.read.group-roster']);
    expect(plan.bindings).toEqual(
      [groupManager, groupReadonly].map(({ code }) => ({
        role: code,
        permission: 'member.read.group-roster',
        fromRevision: 4,
        toRevision: 5,
      })),
    );
    expect(await db.permission.count()).toBe(1);
    expect(await upgradeMemberAccess(db, name, true)).toEqual({ ...plan, apply: true });
    expect(await upgradeMemberAccess(db, name, true)).toEqual({
      apply: true,
      permissions: [],
      bindings: [],
    });
    expect(await db.rolePermission.count()).toBe(4);
    expect(await db.rolePermission.count({ where: { permissionId: before.id } })).toBe(2);
    expect(await db.rbacRole.count({ where: { permissionRevision: 5 } })).toBe(2);
    expect(
      await db.auditLog.count({ where: { actorUserId: null, event: 'role-permission.replace' } }),
    ).toBe(2);
    expect(await db.roleBinding.count()).toBe(0);
    expect(await db.user.count()).toBe(0);
  });
});
