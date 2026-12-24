import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertTestDatabaseUrl } from '../setup/test-db';
import { deriveTestDbName, deriveWorkerTestDbName } from '../setup/worktree-db';
import { currentMigrationInventory, historicalMigrationSources } from './migration-inventory';

const LAST_PRE_RETIREMENT = '20261129024500_admission_capacity_reservation_for_update';
export const PRE_RETIREMENT_MIGRATION_COUNT = 160;

function assertHistoricalWorker(): void {
  assertTestDatabaseUrl(process.env.DATABASE_URL);
  if (deriveTestDbName() !== deriveWorkerTestDbName(98) || process.env.JEST_WORKER_ID !== '98') {
    throw new Error('expected the leased historical test worker');
  }
}

/** Only for the leased historical worker. Never replay old attendance on a current schema. */
export function deployPreRetirementMigrations(): void {
  assertHistoricalWorker();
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

/** Reconstruct the audited historical SQL only for the lease-owned synthetic worker. */
export function readPreRetirementShadowRoleSql(): string {
  assertHistoricalWorker();
  const current = readFileSync(
    join(process.cwd(), 'scripts/sql/contribution-shadow-registration-roles.sql'),
    'utf8',
  );
  // D2 runs SQL-only fixtures against both the 160 and 135 prefixes.
  // Require exactly the new verification grant, then restore the frozen D2 ACL.
  const verification = `    EXECUTE format('GRANT SELECT("userId","loginValidFrom","phoneChangeHold") ON public."UserLoginSecurity" TO %I',registrar_role);\n`;
  if (current.split(verification).length !== 2) throw new Error('unexpected login grant');
  const snapshot = current
    .replace(verification, '')
    .replace(
      '      public."ContributionShadowMappingApplication",',
      '      public."AttendanceSheet",public."ContributionShadowMappingApplication",',
    )
    .replace(
      "      'audit_logs','ContributionShadowObservationWindow',",
      "      'AttendanceSheet','audit_logs','ContributionShadowObservationWindow',",
    )
    .replace(
      'GRANT SELECT ON public."ContributionShadowAttemptReceipt",',
      'GRANT INSERT,SELECT ON public."ContributionShadowAttemptReceipt",',
    );
  if (
    createHash('sha256').update(snapshot).digest('hex') !==
    '65746a8892017144270034e654b1cee77c539d7374b27e9daca1faa95225aa8b'
  ) {
    throw new Error('historical shadow-role SQL differs from the reviewed snapshot');
  }
  return snapshot;
}
