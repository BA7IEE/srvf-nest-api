/**
 * 只增补本次引入的权限。须指定数据库名与 --check（只读）或 --apply（写入）。
 * 无外部通道、无账号绑定、无默认账号、无字典变更，不负责运行迁移。
 */
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { RBAC_SEED_CATALOG } from '../prisma/seed';
import type { AuditContext, AuditLogEvent } from '../src/modules/audit-logs/audit-logs.types';
import { ALL_PERMISSION_SEED } from '../src/modules/permissions/permission-catalog';

const phone = 'member.change.login-phone';
const roster = 'member.read.group-roster';

// 仅复用 seed 导出的只读清单。不运行 seed，不接收外部角色或权限参数。
async function addRosterBindings(
  tx: Prisma.TransactionClient,
  permissionId: string | null,
  apply: boolean,
) {
  const { roles, positionRolePolicies } = RBAC_SEED_CATALOG;
  const targets = [roles.groupManager, roles.groupReadonly];
  const codes = targets.map((r) => r.code);
  if (!targets.every((r) => r.permissionCodes.includes(roster)))
    throw new Error('内置角色清单不符');
  if (apply) {
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM roles WHERE code IN (${Prisma.join(codes)}) ORDER BY id FOR UPDATE`,
    );
  }
  if (
    permissionId &&
    (await tx.rolePermission.count({ where: { permissionId, role: { code: { notIn: codes } } } }))
  ) {
    throw new Error('小组名册存在非预期角色映射，请人工复核');
  }
  const changes = [];
  const requestId = randomUUID();
  for (const code of codes) {
    const policies = positionRolePolicies.all.filter((p) => p.roleCode === code);
    const role = await tx.rbacRole.findFirst({
      where: { code, deletedAt: null },
      select: {
        id: true,
        permissionRevision: true,
        rolePermissions: { select: { permission: { select: { code: true } } } },
      },
    });
    if (!role || policies.length !== 1) throw new Error('缺少有效小组角色或职务定义');
    const [policy] = policies;
    const configured = await tx.organizationPositionRolePolicy.findMany({
      where: { roleId: role.id, deletedAt: null, status: 'ACTIVE' },
      select: {
        scopeMode: true,
        conditionJson: true,
        position: { select: { code: true, deletedAt: true } },
      },
    });
    const [row] = configured;
    if (
      configured.length !== 1 ||
      row.position.code !== policy.positionCode ||
      row.position.deletedAt ||
      row.scopeMode !== policy.scopeMode ||
      row.conditionJson !== null
    ) {
      throw new Error('小组职务策略与内置定义不符，请人工复核');
    }
    const existing = role.rolePermissions.map((m) => m.permission.code);
    if (existing.includes(roster)) continue;
    const fromRevision = role.permissionRevision;
    const toRevision = fromRevision + 1;
    changes.push({ role: code, permission: roster, fromRevision, toRevision });
    if (!apply) continue;
    if (!permissionId) throw new Error('缺少小组名册权限');
    await tx.rolePermission.create({ data: { roleId: role.id, permissionId } });
    await tx.rbacRole.update({
      where: { id: role.id },
      data: { permissionRevision: { increment: 1 } },
    });
    // 维护者离线执行，逐角色记录系统审计，不冒用用户身份。
    await tx.auditLog.create({
      data: {
        event: 'role-permission.replace' satisfies AuditLogEvent,
        actorUserId: null,
        actorRoleSnap: null,
        resourceType: 'role_permission',
        resourceId: role.id,
        context: {
          requestId,
          ip: null,
          ua: null,
          extra: {
            operation: 'replace',
            source: 'upgrade-member-access',
            addedCodes: [roster],
            removedCodes: [],
            resultCodes: [...existing, roster].sort(),
            fromRevision,
            toRevision,
          },
        } satisfies AuditContext,
      },
    });
  }
  return changes;
}

export async function upgradeMemberAccess(client: PrismaClient, database: string, apply: boolean) {
  return client.$transaction(
    async (tx) => {
      if (!apply) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const [state] = await tx.$queryRaw<Array<{ name: string; migrated: boolean }>>`
      SELECT current_database() AS name,
        EXISTS(SELECT 1 FROM "_prisma_migrations"
          WHERE migration_name='20261224160000_member_login_protection'
          AND checksum='f4d4bd3e07c59155b025f912b3164bdefda1fe839656289c0f58fab9e7cc09d6'
          AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS migrated`;
      if (state?.name !== database || !state.migrated) throw new Error('数据库名或迁移状态不符');
      if (apply) {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('member-access-upgrade'))::text`;
      }
      const added: string[] = [];
      async function permission(code: string) {
        const definition = ALL_PERMISSION_SEED.find((item) => item.code === code);
        if (!definition) throw new Error('目录缺少权限定义');
        const current = await tx.permission.findUnique({ where: { code } });
        if (current) {
          if (
            current.module !== definition.module ||
            current.action !== definition.action ||
            current.resourceType !== definition.resourceType ||
            current.description !== definition.description ||
            current.servicePrincipalAllowed ||
            current.delegatedAccessAllowed
          ) {
            throw new Error('已有权限定义冲突，请人工核对');
          }
          return current.id;
        }
        added.push(code);
        return apply ? (await tx.permission.create({ data: definition })).id : null;
      }
      const phoneId = await permission(phone);
      if (phoneId && (await tx.rolePermission.count({ where: { permissionId: phoneId } }))) {
        throw new Error('超级管理员保留码不应有任何角色映射');
      }
      const rosterId = await permission(roster);
      const bindings = await addRosterBindings(tx, rosterId, apply);
      return { apply, permissions: added, bindings };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
  );
}

async function run() {
  const [, , database, mode] = process.argv;
  if (!database || !['--check', '--apply'].includes(mode) || process.argv.length !== 4) {
    throw new Error(
      '用法 pnpm exec tsx scripts/upgrade-member-access.ts <数据库名> --check|--apply',
    );
  }
  const client = new PrismaClient();
  try {
    console.log(JSON.stringify(await upgradeMemberAccess(client, database, mode === '--apply')));
  } finally {
    await client.$disconnect();
  }
}

if (require.main === module) {
  run().catch((error: unknown) => {
    console.error(
      error instanceof Error && error.constructor === Error
        ? error.message
        : '权限增补失败，未确认成功前请只读复核',
    );
    process.exitCode = 1;
  });
}
