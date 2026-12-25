/**
 * 仅为既有合法管理员和活动责任角色分离报名导出权。只导入目录，不运行 seed。
 * 首先 --check 核定差异。--undo 仅撤回本脚本仍持有原映射的增量，保留目录、审计和手工授权。
 */
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { RBAC_SEED_CATALOG } from '../prisma/seed';
import type { AuditContext, AuditLogEvent } from '../src/modules/audit-logs/audit-logs.types';
import { ACTIVITY_REGISTRATION_PERMISSION_SEED } from '../src/modules/permissions/permission-catalog';

const read = 'activity-registration.read.record';
const download = 'activity-registration.export.record';
const source = 'upgrade-registration-export';
const oldReadDescription = '查看活动报名(列表 + CSV 导出共用 read)';
type Mode = 'check' | 'apply' | 'undo';

export async function upgradeRegistrationExport(
  client: PrismaClient,
  database: string,
  mode: Mode,
) {
  if (!['check', 'apply', 'undo'].includes(mode) || !database)
    throw new Error('操作或数据库名称无效');
  const { roles } = RBAC_SEED_CATALOG;
  const expected = [
    roles.bizAdmin,
    roles.orgAdmin,
    ...roles.activityResponsibility.filter((r) => r.permissionCodes.includes(download)),
  ];
  const codes = expected.map((r) => r.code).sort();
  const forbidden = [
    roles.groupManager,
    roles.groupReadonly,
    roles.orgSupervisor,
    roles.orgReadonly,
  ];
  if (
    codes.join(',') !== 'activity-owner,activity-registration-collaborator,biz-admin,org-admin' ||
    expected.some(
      (r) => !r.permissionCodes.includes(read) || !r.permissionCodes.includes(download),
    ) ||
    forbidden.some((r) => r.permissionCodes.includes(download))
  )
    throw new Error('角色目录与导出范围不匹配');
  const definition = ACTIVITY_REGISTRATION_PERMISSION_SEED.find((p) => p.code === download);
  const readDefinition = ACTIVITY_REGISTRATION_PERMISSION_SEED.find((p) => p.code === read);
  if (!definition || !readDefinition) throw new Error('未找到权限定义');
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
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('registration-export-upgrade'))::text`;
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM roles WHERE code IN (${Prisma.join(codes)}) ORDER BY id FOR UPDATE`,
        );
      }
      const currentRead = await tx.permission.findUnique({ where: { code: read } });
      if (
        !currentRead ||
        currentRead.module !== readDefinition.module ||
        currentRead.action !== readDefinition.action ||
        currentRead.resourceType !== readDefinition.resourceType
      )
        throw new Error('查看权限缺失或定义冲突');
      const updateReadDescription =
        currentRead.description === oldReadDescription && mode !== 'undo';
      if (updateReadDescription && mode === 'apply')
        await tx.permission.update({
          where: { id: currentRead.id },
          data: { description: readDefinition.description },
        });
      let permission = await tx.permission.findUnique({ where: { code: download } });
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
        throw new Error('已有导出权限定义冲突');
      if (!permission && mode === 'apply')
        permission = await tx.permission.create({ data: definition });
      if (
        permission &&
        mode !== 'undo' &&
        (await tx.rolePermission.count({
          where: {
            permissionId: permission.id,
            role: { code: { in: forbidden.map((r) => r.code) } },
          },
        }))
      )
        throw new Error('只读角色存在非预期导出授权，请人工核对');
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
        const mapping = role.rolePermissions.find((m) => m.permission.code === download);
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
          if (!existing.includes(read)) throw new Error('内置角色缺少原有查看权，请人工核对');
          if (mapping) continue;
        }
        const fromRevision = role.permissionRevision;
        const toRevision = fromRevision + 1;
        changes.push({ role: role.code, fromRevision, toRevision });
        if (mode === 'check') continue;
        if (!permission) throw new Error('导出权限不存在');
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
                addedCodes: added ? [download] : [],
                removedCodes: added ? [] : [download],
                resultCodes: (added
                  ? [...existing, download]
                  : existing.filter((c) => c !== download)
                ).sort(),
                fromRevision,
                toRevision,
              },
            } satisfies AuditContext,
          },
        });
      }
      return { mode, createPermission, updateReadDescription, changes };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
  );
}

async function run() {
  const [, , database, flag] = process.argv;
  if (!database || !['--check', '--apply', '--undo'].includes(flag) || process.argv.length !== 4)
    throw new Error(
      '用法 pnpm exec tsx scripts/upgrade-registration-export.ts <数据库名> --check|--apply|--undo',
    );
  const client = new PrismaClient();
  try {
    console.log(
      JSON.stringify(await upgradeRegistrationExport(client, database, flag.slice(2) as Mode)),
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
        : '导出权限增补未确认成功，请先只读复核',
    );
    process.exitCode = 1;
  });
}
