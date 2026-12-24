import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertTestDatabaseUrl } from '../setup/test-db';
import { deriveTestDbName, deriveWorkerTestDbName } from '../setup/worktree-db';
import { currentMigrationInventory } from './migration-inventory';

// 历史迁移用例通过现行 HTTP 签发、验证真实凭据。仅在空的历史测试 worker
// 引入本次签发与撤销所需的原表定义，绝不登记额外迁移或改写历史对象。
export async function addHistoricalLoginProjection(tx: Prisma.TransactionClient, prefix: number) {
  assertTestDatabaseUrl(process.env.DATABASE_URL);
  const worker = Number(process.env.JEST_WORKER_ID);
  if (
    !Number.isInteger(worker) ||
    worker < 1 ||
    ![136, 137, 160].includes(prefix) ||
    deriveWorkerTestDbName(worker) !== deriveTestDbName() ||
    (prefix === 160 && worker !== 98)
  )
    throw new Error('unexpected historical projection scope');
  const [state] = await tx.$queryRaw<{ name: string; count: number; empty: boolean }[]>`
    SELECT current_database()::text AS name,
           (SELECT count(*)::int FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS count,
           NOT EXISTS (SELECT FROM "User") AND NOT EXISTS (SELECT FROM "Activity")
             AND to_regclass('public."UserLoginSecurity"') IS NULL AS empty
  `;
  if (state.name !== deriveTestDbName() || state.count !== prefix || !state.empty)
    throw new Error('unexpected historical projection target');

  const name = '20261224160000_member_login_protection';
  const expected = currentMigrationInventory().migrations.find((m) => m.name === name);
  const sql = readFileSync(
    resolve(__dirname, '../../prisma/migrations', name, 'migration.sql'),
    'utf8',
  );
  const definitions = sql.match(/^CREATE TABLE "UserLoginSecurity" \([^;]+\n\);/gm);
  if (
    !expected ||
    createHash('sha256').update(sql).digest('hex') !== expected.sha256 ||
    definitions?.length !== 1
  )
    throw new Error('unverified login projection');
  await tx.$executeRawUnsafe(definitions[0]);
}
