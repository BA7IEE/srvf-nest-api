/**
 * 只增补本次引入的权限。默认只读检查，写入必须显式指定 --apply 和数据库名。
 * 无外部通道、无账号绑定、无默认账号、无字典变更，不负责运行迁移。
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { ALL_PERMISSION_SEED } from '../src/modules/permissions/permission-catalog';

const phone = 'member.change.login-phone';

export async function upgradeMemberAccess(client: PrismaClient, database: string, apply: boolean) {
  return client.$transaction(
    async (tx) => {
      if (!apply) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const [state] = await tx.$queryRaw<Array<{ name: string; migrated: boolean }>>`
      SELECT current_database() AS name,
        EXISTS(SELECT 1 FROM "_prisma_migrations"
          WHERE migration_name='20261224140000_member_login_phone_change'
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
      return { apply, permissions: added };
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
