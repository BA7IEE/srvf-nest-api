import { postgresExec } from '../setup/test-postgres';
import { currentMigrationInventory } from '../helpers/migration-inventory';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { assertDroppableTestDbName, dropWorkerDatabase } from '../setup/test-db';
import { deriveWorkerTestDbName } from '../setup/worktree-db';

const SCRATCH_WORKER_ID = 84;
const MIGRATION_NAME = '20260812100000_activity_v11_batch4_activity_allocation_mode';
const MIGRATION_PATH = `prisma/migrations/${MIGRATION_NAME}/migration.sql`;
const MIGRATION_83_COUNT = 83;
// ⚠️ 与上面的 MIGRATION_<N>_COUNT 是**两件事**:那些是固定的历史世代基线(冷库重放的起点),
// 随仓库增长**永不变**;这个是仓库当前的 migration 总数,每加一刀就要 +1。
// 混改任何一个都会把冷库重放用例的语义整个改坏(issue #1055 T1 加第 91 刀时逐个复核过)。
const CURRENT_MIGRATION_COUNT = currentMigrationInventory().count;
const ALLOCATION_MODE_CONSTRAINT = 'activity_allocation_mode_code_ck';
const COLD_MIGRATION_REPLAY_TIMEOUT_MS = 300_000;

interface ActivityFixture {
  activityId: string;
  organizationId: string;
}

function sqlValue(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function scratchDatabaseUrl(databaseName: string): string {
  const source = process.env.DATABASE_URL;
  if (!source) throw new Error('DATABASE_URL is required for allocation-mode migration E2E');
  if (databaseName !== deriveWorkerTestDbName(SCRATCH_WORKER_ID)) {
    throw new Error(`refusing non-derived scratch database ${databaseName}`);
  }
  const parsed = new URL(source);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function runPsql(databaseName: string, sql: string): string {
  if (databaseName !== deriveWorkerTestDbName(SCRATCH_WORKER_ID)) {
    throw new Error(`refusing psql against non-derived scratch database ${databaseName}`);
  }
  return execFileSync(
    'docker',
    [
      ...postgresExec(databaseName),
      'psql',
      '--no-psqlrc',
      '-q',
      '-tA',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      databaseName,
    ],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}

function runPsqlFailure(databaseName: string, sql: string): string {
  if (databaseName !== deriveWorkerTestDbName(SCRATCH_WORKER_ID)) {
    throw new Error(`refusing psql against non-derived scratch database ${databaseName}`);
  }
  const result = spawnSync(
    'docker',
    [
      ...postgresExec(databaseName),
      'psql',
      '--no-psqlrc',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      databaseName,
    ],
    { input: `\\set VERBOSITY verbose\n${sql}`, encoding: 'utf8' },
  );
  expect(result.status).not.toBe(0);
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

function successfulMigrationCount(databaseName: string): number {
  return Number(
    runPsql(
      databaseName,
      `SELECT COUNT(*)
       FROM "_prisma_migrations"
       WHERE finished_at IS NOT NULL
         AND rolled_back_at IS NULL`,
    ),
  );
}

function recreateEmptyScratchDatabase(): string {
  const databaseName = deriveWorkerTestDbName(SCRATCH_WORKER_ID);
  assertDroppableTestDbName(databaseName);
  dropWorkerDatabase(SCRATCH_WORKER_ID);
  execFileSync(
    'docker',
    [...postgresExec(databaseName, false), 'createdb', '-U', 'postgres', databaseName],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  return databaseName;
}

function migrationNames(): string[] {
  return readdirSync(path.resolve(process.cwd(), 'prisma/migrations'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function deployMigrationsThrough83(databaseName: string): void {
  const prismaRoot = path.resolve(process.cwd(), 'prisma');
  const sourceMigrationsRoot = path.join(prismaRoot, 'migrations');
  const names = migrationNames();
  const migration84Index = names.indexOf(MIGRATION_NAME);
  const baselineEnd = migration84Index === -1 ? names.length : migration84Index;
  if (baselineEnd !== MIGRATION_83_COUNT) {
    throw new Error(`expected an exact 83-migration baseline; got ${baselineEnd}`);
  }

  const temporaryPrismaRoot = mkdtempSync(path.join(tmpdir(), 'srvf-allocation-mode-83-'));
  const temporaryMigrationsRoot = path.join(temporaryPrismaRoot, 'migrations');
  const temporarySchemaPath = path.join(temporaryPrismaRoot, 'schema.prisma');
  try {
    mkdirSync(temporaryMigrationsRoot);
    copyFileSync(path.join(prismaRoot, 'schema.prisma'), temporarySchemaPath);
    copyFileSync(
      path.join(sourceMigrationsRoot, 'migration_lock.toml'),
      path.join(temporaryMigrationsRoot, 'migration_lock.toml'),
    );
    for (const name of names.slice(0, baselineEnd)) {
      cpSync(path.join(sourceMigrationsRoot, name), path.join(temporaryMigrationsRoot, name), {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    }
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--schema', temporarySchemaPath], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: scratchDatabaseUrl(databaseName) },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    rmSync(temporaryPrismaRoot, { recursive: true, force: true });
  }
}

function recreateMigration83Scratch(): string {
  const databaseName = recreateEmptyScratchDatabase();
  try {
    deployMigrationsThrough83(databaseName);
    if (successfulMigrationCount(databaseName) !== MIGRATION_83_COUNT) {
      throw new Error('failed to build a true 83-migration scratch database');
    }
  } catch (error) {
    dropWorkerDatabase(SCRATCH_WORKER_ID);
    throw error;
  }
  return databaseName;
}

function deployCurrentMigrations(databaseName: string): void {
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: scratchDatabaseUrl(databaseName) },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function createActivity(databaseName: string, suffix: string): ActivityFixture {
  const fixture = {
    organizationId: `allocation-mode-organization-${suffix}`,
    activityId: `allocation-mode-activity-${suffix}`,
  };
  runPsql(
    databaseName,
    `INSERT INTO "Organization" ("id","name","nodeTypeCode","updatedAt")
     VALUES (${sqlValue(fixture.organizationId)},${sqlValue(`allocation mode ${suffix}`)},'team',CURRENT_TIMESTAMP);
     INSERT INTO "Activity"
       ("id","title","activityTypeCode","organizationId","startAt","endAt","location","statusCode","updatedAt")
     VALUES
       (${sqlValue(fixture.activityId)},${sqlValue(`allocation mode ${suffix}`)},'allocation-mode',
        ${sqlValue(fixture.organizationId)},TIMESTAMP '2099-08-12 08:00:00',
        TIMESTAMP '2099-08-12 10:00:00','test','draft',CURRENT_TIMESTAMP);`,
  );
  return fixture;
}

function allocationMode(databaseName: string, activityId: string): string {
  return runPsql(
    databaseName,
    `SELECT "allocationModeCode" FROM "Activity" WHERE "id" = ${sqlValue(activityId)}`,
  );
}

function activityWithoutAllocationMode(databaseName: string, activityId: string): string {
  return runPsql(
    databaseName,
    `SELECT (to_jsonb(activity) - 'allocationModeCode')::text
     FROM "Activity" activity WHERE "id" = ${sqlValue(activityId)}`,
  );
}

/**
 * 83 库里存在、而后被一次**获授权的** migration DROP 掉的 `Activity` 列。
 *
 * 🔴 **这不是「允许漂移」的开关,是一份具名、可证伪的事实登记。** 每加一条都要写清出处。
 *
 * - `coverImageUrl` / `galleryImageUrls` —— 第 98 条 migration
 *   `20260825170000_activity_drop_legacy_image_url_columns`(P2-14 刀 B,维护者
 *   2026-08-25 拍板「现在就删」;E1/E2/E3 三条读数见该 migration 头注)。
 *
 * ⚠️ **为什么不是放宽 `toEqual([])`**:本函数是全仓**唯一**能发现「`Activity` 表少了一列」
 *    的探测器 —— 另两处碰 `Activity` 列的断言
 *    (`activity-batch3-1p5-schema-constraints` / `activity-responsibility-workflow-expand-migration`)
 *    都是 `column_name IN (显式清单)`,清单里没有这些列,对「列消失」结构性失明。
 *    把 `toEqual([])` 改成「只要没新增就行」= 以后**任何** DROP 都不会被发现,那是半瞎不是收窄。
 *
 * ⚠️ **为什么不是裸白名单**:仓内刚修过这个形态(`C1_EXEMPT` 指着一个已被删掉的文件,
 *    **不生效、不报错、没人发现**)。所以本清单**自带防腐自证**,见下方函数体的自证①②。
 */
const COLUMNS_DROPPED_SINCE_83 = ['coverImageUrl', 'galleryImageUrls'] as const;

/**
 * 断言「既有列一个都没被改写」—— 只比对 `before` 里出现过的键。
 *
 * ⚠️ 为什么不整串比对:`to_jsonb(activity)` 吐的是**当时的全部列**,于是**任何**
 * 后续给 `Activity` 加列的 migration 都会让断言变红,而那与本用例要测的
 * 「升级不改写既有数据」毫无关系 —— P2-14(封面/图集改附件制)加了 4 列,当场打挂。
 *
 * 收窄不削弱:既有列被改值 → 键值不同,红;
 * **除 `COLUMNS_DROPPED_SINCE_83` 具名的那几列外**,既有列被删 → after 里 undefined,红;
 * 物理行被重写 → 由紧随其后的 xmin 断言兜住。新增列取默认值是预期行为,不该由本用例拦。
 *
 * ⚠️ 上面那条「除具名列外」是 **P2-14 刀 B 改的**:本函数由刀 A(#1146)引入时,
 * 「既有列被删 → 红」是当初论证「收窄不削弱」时**点名保住**的三条能力之一;刀 B 拿到
 * 「删这两列」的授权后与它相撞。处置是**加具名白名单 + 自证**,不是放宽断言 ——
 * 保护面**恰好只缩这几个具名列**,其余所有列的改值与删除照旧红。
 *
 * ⚠️ **只用在「迁移已升到最新」那条用例上**。回滚用例(库停在 83)必须继续整串严格比对 ——
 * 那里「一列都不许多出来」正是要测的东西,换成本函数会把「回滚没删干净」放过去。
 */
function expectExistingColumnsUnchanged(before: string, after: string): void {
  const b = JSON.parse(before) as Record<string, unknown>;
  const a = JSON.parse(after) as Record<string, unknown>;

  // ── 白名单防腐自证:条目一旦变假,自己就红,不会像 `C1_EXEMPT` 那样静默腐烂。
  for (const column of COLUMNS_DROPPED_SINCE_83) {
    // 自证①:它必须**真的**在 83 库上存在过 —— 否则是列名写错 / 条目早已过期,
    //        而一个指不到任何东西的豁免项会静悄悄地什么都不豁免、也什么都不报。
    expect({ column, existedAt83: Object.hasOwn(b, column) }).toEqual({
      column,
      existedAt83: true,
    });
    // 自证②:它必须**真的**在 HEAD 上消失了 —— 否则说明列被加回来了,该撤掉这条豁免,
    //        否则从此刻起这一列的任何改值都会被这份清单悄悄放过去。
    expect({ column, goneAtHead: Object.hasOwn(a, column) }).toEqual({ column, goneAtHead: false });
  }

  const drifted = Object.keys(b)
    .filter((k) => !(COLUMNS_DROPPED_SINCE_83 as readonly string[]).includes(k))
    .filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]));
  expect(drifted).toEqual([]);
}

function activityXmin(databaseName: string, activityId: string): string {
  return runPsql(
    databaseName,
    `SELECT xmin::text FROM "Activity" WHERE "id" = ${sqlValue(activityId)}`,
  );
}

function allocationArtifactCount(databaseName: string): number {
  return Number(
    runPsql(
      databaseName,
      `SELECT
         (SELECT COUNT(*) FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'Activity'
            AND column_name = 'allocationModeCode')
       + (SELECT COUNT(*) FROM information_schema.table_constraints
          WHERE table_schema = 'public' AND table_name = 'Activity'
            AND constraint_name = ${sqlValue(ALLOCATION_MODE_CONSTRAINT)})`,
    ),
  );
}

function columnContract(databaseName: string): {
  columnDefault: string;
  dataType: string;
  isNullable: string;
} {
  return JSON.parse(
    runPsql(
      databaseName,
      `SELECT json_build_object(
         'columnDefault', column_default,
         'dataType', data_type,
         'isNullable', is_nullable
       )::text
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'Activity'
         AND column_name = 'allocationModeCode'`,
    ),
  );
}

function checkClause(databaseName: string): string {
  return runPsql(
    databaseName,
    `SELECT check_clause
     FROM information_schema.table_constraints tc
     JOIN information_schema.check_constraints cc
       ON cc.constraint_catalog = tc.constraint_catalog
      AND cc.constraint_schema = tc.constraint_schema
      AND cc.constraint_name = tc.constraint_name
     WHERE tc.table_schema = 'public'
       AND tc.table_name = 'Activity'
       AND tc.constraint_name = ${sqlValue(ALLOCATION_MODE_CONSTRAINT)}`,
  );
}

function removeMarkedBlock(source: string, beginMarker: string, endMarker: string): string {
  const start = source.indexOf(beginMarker);
  const end = source.indexOf(endMarker, start);
  if (start < 0 || end < 0) {
    throw new Error(`expected migration marker pair ${beginMarker} / ${endMarker}`);
  }
  return `${source.slice(0, start)}${source.slice(end + endMarker.length)}`;
}

function deployMutatedMigration(
  databaseName: string,
  mutationName: string,
  mutate: (source: string) => string,
): void {
  const prismaRoot = path.resolve(process.cwd(), 'prisma');
  const sourceMigrationsRoot = path.join(prismaRoot, 'migrations');
  const sourceMigrationPath = path.join(sourceMigrationsRoot, MIGRATION_NAME, 'migration.sql');
  const source = readFileSync(sourceMigrationPath, 'utf8');
  const mutated = mutate(source);
  if (mutated === source) {
    throw new Error(`${mutationName} did not alter the real ${MIGRATION_NAME} source`);
  }

  const temporaryPrismaRoot = mkdtempSync(path.join(tmpdir(), `srvf-allocation-${mutationName}-`));
  const temporaryMigrationsRoot = path.join(temporaryPrismaRoot, 'migrations');
  const temporarySchemaPath = path.join(temporaryPrismaRoot, 'schema.prisma');
  try {
    mkdirSync(temporaryMigrationsRoot);
    copyFileSync(path.join(prismaRoot, 'schema.prisma'), temporarySchemaPath);
    copyFileSync(
      path.join(sourceMigrationsRoot, 'migration_lock.toml'),
      path.join(temporaryMigrationsRoot, 'migration_lock.toml'),
    );
    for (const entry of readdirSync(sourceMigrationsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      cpSync(
        path.join(sourceMigrationsRoot, entry.name),
        path.join(temporaryMigrationsRoot, entry.name),
        {
          recursive: true,
          force: false,
          errorOnExist: true,
        },
      );
    }
    writeFileSync(path.join(temporaryMigrationsRoot, MIGRATION_NAME, 'migration.sql'), mutated);
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--schema', temporarySchemaPath], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: scratchDatabaseUrl(databaseName) },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    rmSync(temporaryPrismaRoot, { recursive: true, force: true });
  }
}

describe('第 84 migration activity allocation mode', () => {
  afterAll(() => {
    dropWorkerDatabase(SCRATCH_WORKER_ID);
  });

  it(
    'upgrades a true 83 database and exposes every legacy activity as first_come without rewriting it',
    () => {
      const databaseName = recreateMigration83Scratch();
      try {
        const fixture = createActivity(databaseName, 'legacy-upgrade');
        const rowBefore = activityWithoutAllocationMode(databaseName, fixture.activityId);
        const xminBefore = activityXmin(databaseName, fixture.activityId);

        deployCurrentMigrations(databaseName);

        expect(allocationMode(databaseName, fixture.activityId)).toBe('first_come');
        expect(successfulMigrationCount(databaseName)).toBe(CURRENT_MIGRATION_COUNT);
        expectExistingColumnsUnchanged(
          rowBefore,
          activityWithoutAllocationMode(databaseName, fixture.activityId),
        );
        expect(activityXmin(databaseName, fixture.activityId)).toBe(xminBefore);
      } finally {
        dropWorkerDatabase(SCRATCH_WORKER_ID);
      }
    },
    COLD_MIGRATION_REPLAY_TIMEOUT_MS,
  );

  it('contains one atomic additive migration and an exact Prisma scalar default', async () => {
    const migration = await readFile(path.resolve(process.cwd(), MIGRATION_PATH), 'utf8');
    const executable = migration.replace(/^\s*--.*$/gm, '');
    expect(migration.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(migration.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(executable).not.toMatch(/^\s*(?:INSERT|UPDATE|DELETE)\b/im);
    expect(executable).not.toMatch(/\b(?:UNIQUE|FOREIGN KEY)\b/i);
    expect(migration).toContain(
      `ADD COLUMN "allocationModeCode" TEXT NOT NULL DEFAULT 'first_come'`,
    );
    expect(migration).toContain(
      `CHECK ("allocationModeCode" IN ('first_come', 'qualification_rank', 'lottery'))`,
    );

    const schema = await readFile(path.resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');
    const activityModel = /model Activity \{([\s\S]*?)\n\}/.exec(schema)?.[1];
    expect(activityModel).toBeDefined();
    expect(activityModel).toMatch(/^\s*allocationModeCode\s+String\s+@default\("first_come"\)/m);
    expect(activityModel).not.toMatch(/@@unique\(\[allocationModeCode\]/);
  });

  it(
    `replays all current ${CURRENT_MIGRATION_COUNT} migrations from an empty database and enforces the exact column contract`,
    () => {
      const databaseName = recreateEmptyScratchDatabase();
      try {
        deployCurrentMigrations(databaseName);
        expect(successfulMigrationCount(databaseName)).toBe(CURRENT_MIGRATION_COUNT);
        expect(allocationArtifactCount(databaseName)).toBe(2);
        expect(columnContract(databaseName)).toEqual({
          columnDefault: "'first_come'::text",
          dataType: 'text',
          isNullable: 'NO',
        });
        const clause = checkClause(databaseName);
        for (const value of ['first_come', 'qualification_rank', 'lottery']) {
          expect(clause).toContain(value);
        }

        const fixture = createActivity(databaseName, 'closed-set');
        expect(allocationMode(databaseName, fixture.activityId)).toBe('first_come');
        for (const value of ['first_come', 'qualification_rank', 'lottery']) {
          runPsql(
            databaseName,
            `UPDATE "Activity" SET "allocationModeCode" = ${sqlValue(value)}
             WHERE "id" = ${sqlValue(fixture.activityId)}`,
          );
          expect(allocationMode(databaseName, fixture.activityId)).toBe(value);
        }

        const invalidFailure = runPsqlFailure(
          databaseName,
          `UPDATE "Activity" SET "allocationModeCode" = 'manual'
           WHERE "id" = ${sqlValue(fixture.activityId)};`,
        );
        expect(invalidFailure).toContain('23514');
        expect(invalidFailure).toContain(ALLOCATION_MODE_CONSTRAINT);

        const nullFailure = runPsqlFailure(
          databaseName,
          `UPDATE "Activity" SET "allocationModeCode" = NULL
           WHERE "id" = ${sqlValue(fixture.activityId)};`,
        );
        expect(nullFailure).toContain('23502');
        expect(nullFailure).toContain('allocationModeCode');
      } finally {
        dropWorkerDatabase(SCRATCH_WORKER_ID);
      }
    },
    COLD_MIGRATION_REPLAY_TIMEOUT_MS,
  );

  it(
    'rolls back the new column and CHECK together when the final DDL step fails',
    async () => {
      const databaseName = recreateMigration83Scratch();
      try {
        const fixture = createActivity(databaseName, 'late-failure');
        const rowBefore = activityWithoutAllocationMode(databaseName, fixture.activityId);
        const migration = await readFile(path.resolve(process.cwd(), MIGRATION_PATH), 'utf8');
        const failingMigration = migration.replace(
          /\nCOMMIT;\s*$/,
          `\nDO $allocation_mode_84_late_failure$\nBEGIN\n  RAISE EXCEPTION 'allocation mode 84 late DDL failure';\nEND\n$allocation_mode_84_late_failure$;\n\nCOMMIT;\n`,
        );
        if (failingMigration === migration) {
          throw new Error('allocation mode 84 COMMIT marker disappeared before failure injection');
        }

        const failure = runPsqlFailure(databaseName, failingMigration);
        expect(failure).toContain('allocation mode 84 late DDL failure');
        expect(successfulMigrationCount(databaseName)).toBe(MIGRATION_83_COUNT);
        expect(allocationArtifactCount(databaseName)).toBe(0);
        expect(activityWithoutAllocationMode(databaseName, fixture.activityId)).toBe(rowBefore);
      } finally {
        dropWorkerDatabase(SCRATCH_WORKER_ID);
      }
    },
    COLD_MIGRATION_REPLAY_TIMEOUT_MS,
  );

  it(
    'CHECK deletion mutation first proves 23514 on the real migration, then lets only the invalid probe pass',
    () => {
      let databaseName = recreateMigration83Scratch();
      try {
        let fixture = createActivity(databaseName, 'check-control');
        deployCurrentMigrations(databaseName);
        expect(
          runPsqlFailure(
            databaseName,
            `UPDATE "Activity" SET "allocationModeCode" = 'manual'
             WHERE "id" = ${sqlValue(fixture.activityId)};`,
          ),
        ).toContain('23514');

        databaseName = recreateMigration83Scratch();
        fixture = createActivity(databaseName, 'check-mutated');
        deployMutatedMigration(databaseName, 'without-check', (source) =>
          removeMarkedBlock(
            source,
            '-- allocation-mode-84:check:begin',
            '-- allocation-mode-84:check:end',
          ),
        );
        runPsql(
          databaseName,
          `UPDATE "Activity" SET "allocationModeCode" = 'manual'
           WHERE "id" = ${sqlValue(fixture.activityId)};`,
        );
        expect(allocationMode(databaseName, fixture.activityId)).toBe('manual');
      } finally {
        dropWorkerDatabase(SCRATCH_WORKER_ID);
      }
    },
    COLD_MIGRATION_REPLAY_TIMEOUT_MS,
  );

  it(
    'NULL mutation first proves 23502 on the real migration, then lets only the NULL probe pass',
    () => {
      let databaseName = recreateMigration83Scratch();
      try {
        let fixture = createActivity(databaseName, 'null-control');
        deployCurrentMigrations(databaseName);
        expect(
          runPsqlFailure(
            databaseName,
            `UPDATE "Activity" SET "allocationModeCode" = NULL
             WHERE "id" = ${sqlValue(fixture.activityId)};`,
          ),
        ).toContain('23502');

        databaseName = recreateMigration83Scratch();
        fixture = createActivity(databaseName, 'null-mutated');
        deployMutatedMigration(databaseName, 'nullable-column', (source) => {
          const target = `TEXT NOT NULL DEFAULT 'first_come'`;
          if (!source.includes(target))
            throw new Error('NOT NULL source disappeared before mutation');
          return source.replace(target, `TEXT DEFAULT 'first_come'`);
        });
        runPsql(
          databaseName,
          `UPDATE "Activity" SET "allocationModeCode" = NULL
           WHERE "id" = ${sqlValue(fixture.activityId)};`,
        );
        expect(
          runPsql(
            databaseName,
            `SELECT "allocationModeCode" IS NULL FROM "Activity"
             WHERE "id" = ${sqlValue(fixture.activityId)}`,
          ),
        ).toBe('t');
      } finally {
        dropWorkerDatabase(SCRATCH_WORKER_ID);
      }
    },
    COLD_MIGRATION_REPLAY_TIMEOUT_MS,
  );

  it(
    'default mutation first proves legacy first_come on the real migration, then exposes lottery',
    () => {
      let databaseName = recreateMigration83Scratch();
      try {
        let fixture = createActivity(databaseName, 'default-control');
        deployCurrentMigrations(databaseName);
        expect(allocationMode(databaseName, fixture.activityId)).toBe('first_come');

        databaseName = recreateMigration83Scratch();
        fixture = createActivity(databaseName, 'default-mutated');
        deployMutatedMigration(databaseName, 'lottery-default', (source) => {
          const target = `TEXT NOT NULL DEFAULT 'first_come'`;
          if (!source.includes(target))
            throw new Error('default source disappeared before mutation');
          return source.replace(target, `TEXT NOT NULL DEFAULT 'lottery'`);
        });
        expect(allocationMode(databaseName, fixture.activityId)).toBe('lottery');
      } finally {
        dropWorkerDatabase(SCRATCH_WORKER_ID);
      }
    },
    COLD_MIGRATION_REPLAY_TIMEOUT_MS,
  );
});
