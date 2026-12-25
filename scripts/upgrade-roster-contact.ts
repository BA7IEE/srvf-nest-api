/**
 * 只为现有的正副组长和分管增加逐人查看电话的权限。只导入目录，不运行 seed。
 * 首先 --check 核定差异。--undo 仅撤回本脚本仍持有原映射的增量，保留目录、审计和手工授权。
 */
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { RBAC_SEED_CATALOG } from '../prisma/seed';
import type { AuditContext, AuditLogEvent } from '../src/modules/audit-logs/audit-logs.types';
import { GROUP_ROSTER_PERMISSION_SEED } from '../src/modules/permissions/permission-catalog';

const roster = 'member.read.group-roster';
const directory = 'member.read.record';
const contact = 'member.read.roster-contact';
const source = 'upgrade-roster-contact';
type Mode = 'check' | 'apply' | 'undo';

export async function upgradeRosterContact(client: PrismaClient, database: string, mode: Mode) {
  if (!['check', 'apply', 'undo'].includes(mode) || !database)
    throw new Error('操作或数据库名称无效');
  const { roles, positionRolePolicies } = RBAC_SEED_CATALOG;
  const expected = [roles.groupManager, roles.groupReadonly, roles.orgSupervisor];
  const codes = expected.map((r) => r.code).sort();
  const prerequisite = (code: string) => (code === roles.orgSupervisor.code ? directory : roster);
  if (
    codes.join(',') !== 'group-manager,group-readonly,org-supervisor' ||
    expected.some(
      (r) =>
        !r.permissionCodes.includes(prerequisite(r.code)) || !r.permissionCodes.includes(contact),
    )
  )
    throw new Error('角色目录与电话核对范围不符');
  const definition = GROUP_ROSTER_PERMISSION_SEED.find((p) => p.code === contact);
  if (!definition) throw new Error('未找到电话权限定义');
  return client.$transaction(
    async (tx) => {
      if (mode === 'check') await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const [state] = await tx.$queryRaw<Array<{ name: string; migrated: boolean }>>`
      SELECT current_database() AS name,
        EXISTS(SELECT 1 FROM "_prisma_migrations"
          WHERE migration_name='20261224160000_member_login_protection'
          AND checksum='469126e7cf0b7eb71f7d937c432a7b82f440a16429d0b4015ecba1e19f82a87c'
          AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS migrated`;
      if (state?.name !== database || !state.migrated) throw new Error('数据库名或迁移基线不符');
      if (mode !== 'check') {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('roster-contact-upgrade'))::text`;
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM roles WHERE code IN (${Prisma.join(codes)}) ORDER BY id FOR UPDATE`,
        );
      }
      let permission = await tx.permission.findUnique({ where: { code: contact } });
      const createPermission = !permission && mode !== 'undo';
      if (
        permission &&
        (permission.module !== definition.module ||
          permission.action !== definition.action ||
          permission.resourceType !== definition.resourceType ||
          permission.description !== definition.description ||
          permission.servicePrincipalAllowed ||
          permission.delegatedAccessAllowed)
      )
        throw new Error('已有名册电话权限定义冲突');
      if (!permission && mode === 'apply')
        permission = await tx.permission.create({ data: definition });
      if (
        permission &&
        mode !== 'undo' &&
        (await tx.rolePermission.count({
          where: {
            permissionId: permission.id,
            role: { code: { notIn: codes } },
          },
        }))
      )
        throw new Error('名册电话存在非预期角色映射，请人工核对');
      const rolesInDb = await tx.rbacRole.findMany({
        where: { code: { in: codes }, deletedAt: null },
        orderBy: { code: 'asc' },
        select: {
          id: true,
          code: true,
          permissionRevision: true,
          rolePermissions: { select: { id: true, permission: { select: { code: true } } } },
        },
      });
      if (rolesInDb.length !== codes.length) throw new Error('缺少内置角色，不执行增补');
      const changes = [];
      const requestId = randomUUID();
      for (const role of rolesInDb) {
        const existing = role.rolePermissions.map((m) => m.permission.code);
        const mapping = role.rolePermissions.find((m) => m.permission.code === contact);
        if (mode === 'undo') {
          if (!mapping) continue;
          const origin = await tx.auditLog.findFirst({
            where: {
              resourceId: role.id,
              resourceType: 'role_permission',
              event: 'role-permission.replace',
              actorUserId: null,
              AND: [
                { context: { path: ['extra', 'source'], equals: source } },
                { context: { path: ['extra', 'addedMappingId'], equals: mapping.id } },
              ],
            },
            select: { id: true },
          });
          if (!origin) continue;
        } else {
          if (!existing.includes(prerequisite(role.code)))
            throw new Error('内置角色缺少原有查看权，请人工核对');
          // 分管直接取有效分管关系。正副组长只有明确在役的内置策略可以增补。
          const configured = await tx.organizationPositionRolePolicy.findMany({
            where: { roleId: role.id, deletedAt: null, status: 'ACTIVE' },
            select: {
              scopeMode: true,
              conditionJson: true,
              position: { select: { code: true, deletedAt: true } },
            },
          });
          if (role.code === roles.orgSupervisor.code) {
            if (configured.length) throw new Error('分管角色存在非预期职务策略，请人工核对');
          } else {
            const policies = positionRolePolicies.all.filter((p) => p.roleCode === role.code);
            const [row] = configured;
            if (
              policies.length !== 1 ||
              configured.length !== 1 ||
              row.position.code !== policies[0].positionCode ||
              row.position.deletedAt ||
              row.scopeMode !== policies[0].scopeMode ||
              row.conditionJson !== null
            )
              throw new Error('小组职务策略与内置定义不符，请人工核对');
          }
          if (mapping) continue;
        }
        const fromRevision = role.permissionRevision;
        const toRevision = fromRevision + 1;
        changes.push({ role: role.code, fromRevision, toRevision });
        if (mode === 'check') continue;
        if (!permission) throw new Error('名册电话权限不存在');
        const added = mode === 'apply';
        const link = added
          ? await tx.rolePermission.create({
              data: { roleId: role.id, permissionId: permission.id },
            })
          : await tx.rolePermission.delete({ where: { id: mapping!.id } });
        await tx.rbacRole.update({
          where: { id: role.id },
          data: { permissionRevision: { increment: 1 } },
        });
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
                source,
                ...(added ? { addedMappingId: link.id } : { removedMappingId: link.id }),
                addedCodes: added ? [contact] : [],
                removedCodes: added ? [] : [contact],
                resultCodes: (added
                  ? [...existing, contact]
                  : existing.filter((c) => c !== contact)
                ).sort(),
                fromRevision,
                toRevision,
              },
            } satisfies AuditContext,
          },
        });
      }
      return { mode, createPermission, changes };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
  );
}

async function run() {
  const [, , database, flag] = process.argv;
  if (!database || !['--check', '--apply', '--undo'].includes(flag) || process.argv.length !== 4)
    throw new Error(
      '用法 pnpm exec tsx scripts/upgrade-roster-contact.ts <数据库名> --check|--apply|--undo',
    );
  const client = new PrismaClient();
  try {
    console.log(
      JSON.stringify(await upgradeRosterContact(client, database, flag.slice(2) as Mode)),
    );
  } finally {
    await client.$disconnect();
  }
}
if (require.main === module) {
  run().catch((error: unknown) => {
    console.error(
      error instanceof Error && error.constructor === Error
        ? error.message
        : '名册电话权限增补未确认成功，请先只读复核',
    );
    process.exitCode = 1;
  });
}
