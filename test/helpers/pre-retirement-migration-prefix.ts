import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertTestDatabaseUrl } from '../setup/test-db';
import { deriveTestDbName, deriveWorkerTestDbName } from '../setup/worktree-db';
import { currentMigrationInventory, historicalMigrationSources } from './migration-inventory';

const LAST_PRE_RETIREMENT = '20261129024500_admission_capacity_reservation_for_update';
export const PRE_RETIREMENT_MIGRATION_COUNT = 160;

/** Only for the leased historical worker. Never replay old attendance on a current schema. */
export function deployPreRetirementMigrations(): void {
  assertTestDatabaseUrl(process.env.DATABASE_URL);
  if (deriveTestDbName() !== deriveWorkerTestDbName(98) || process.env.JEST_WORKER_ID !== '98') {
    throw new Error('expected the leased historical test worker');
  }
  const root = join(process.cwd(), 'prisma');
  const migrations = join(root, 'migrations');
  const sources = historicalMigrationSources(currentMigrationInventory(), LAST_PRE_RETIREMENT);
  if (sources.length !== PRE_RETIREMENT_MIGRATION_COUNT) {
    throw new Error('pre-retirement migration prefix changed');
  }
  const directory = mkdtempSync(join(tmpdir(), 'srvf-pre-attendance-retirement-'));
  try {
    const schema = join(directory, 'schema.prisma');
    const target = join(directory, 'migrations');
    mkdirSync(target);
    copyFileSync(join(root, 'schema.prisma'), schema);
    copyFileSync(join(migrations, 'migration_lock.toml'), join(target, 'migration_lock.toml'));
    for (const { name } of sources) {
      cpSync(join(migrations, name), join(target, name), { recursive: true });
    }
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--schema', schema], {
      env: process.env,
      stdio: 'pipe',
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
