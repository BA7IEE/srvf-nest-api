import { execFileSync } from 'node:child_process';
import { assertConnectedTestDatabase, assertTestDatabaseUrl } from './test-db';
import { sealedRoleSql } from './local-sealed-roles';
import {
  composePostgres,
  instanceReceipt,
  postgresCall,
  postgresExec,
  runtimeTarget,
} from './test-postgres';
import { assertNamedTestDatabaseScope } from './test-run-scope';
import { deriveTemplateTestDbName } from './worktree-db';

export async function prepareTestTemplate(
  ensure: () => { name: string; fresh: boolean },
): Promise<void> {
  const name = deriveTemplateTestDbName();
  if (process.env.JEST_WORKER_ID) throw new Error('模板初始化禁止选择 worker');
  assertNamedTestDatabaseScope([name]);
  if (runtimeTarget() === composePostgres) {
    ensure();
    return; // Actions owns its own separate, fresh-only fixture.
  }

  const url = process.env.DATABASE_URL;
  assertTestDatabaseUrl(url);
  const { PrismaClient } = await import('@prisma/client');
  const { cluster } = instanceReceipt();
  const maintenance = new URL(url!);
  maintenance.pathname = '/postgres';
  const admin = new PrismaClient({ datasourceUrl: maintenance.toString() });
  try {
    const rows = await admin.$queryRaw<Array<{ cluster: string }>>`
      SELECT system_identifier::text AS cluster FROM pg_catalog.pg_control_system()
      WHERE current_database()='postgres' AND current_user='postgres'
      AND current_setting('server_version_num')::int BETWEEN 160000 AND 169999
    `;
    if (rows.length !== 1 || rows[0].cluster !== cluster) throw new Error();
  } catch {
    throw new Error('回环端口与专属 PG16 不匹配');
  } finally {
    await admin.$disconnect();
  }
  const template = ensure();
  if (template.name !== name) throw new Error('模板派生发生变化');
  const client = new PrismaClient({ datasourceUrl: url });
  try {
    await assertConnectedTestDatabase(client, name);
  } finally {
    await client.$disconnect();
  }
  const call = postgresCall([
    ...postgresExec(name),
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'postgres',
    '-d',
    name,
  ]);
  execFileSync(call.file, call.args, {
    env: call.env,
    input: sealedRoleSql(name, cluster, template.fresh),
    timeout: 15000,
    stdio: 'pipe',
  });
  if (process.env.DATABASE_URL !== url) throw new Error('模板连接已改变');
  assertTestDatabaseUrl(url);
}
