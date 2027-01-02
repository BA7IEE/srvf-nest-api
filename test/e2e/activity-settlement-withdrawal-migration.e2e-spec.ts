import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACTIVITY_INTENT_MIGRATION,
  currentMigrationInventory,
  historicalMigrationSources,
  type MigrationSource,
} from '../helpers/migration-inventory';
import {
  acquireScratchDatabaseLease,
  type ScratchLeaseSession,
} from '../helpers/scratch-database-lease';
import { loadTestEnv } from '../setup/load-env';
import { assertConnectedTestDatabase, assertTestDatabaseUrl } from '../setup/test-db';
import { deriveTestDbName, deriveWorkerTestDbName } from '../setup/worktree-db';

const inventory = currentMigrationInventory();
const oldChain = historicalMigrationSources(inventory, ACTIVITY_INTENT_MIGRATION.name);
const newChain = historicalMigrationSources(
  inventory,
  '20261231140000_ordinary_settlement_withdrawal',
);

describe('普通考勤撤回回执，非空 179 → 180（独占 w98）', () => {
  const savedWorker = process.env.JEST_WORKER_ID;
  const savedUrl = process.env.DATABASE_URL;
  let session: ScratchLeaseSession | undefined;
  let db: PrismaClient;
  const owner = 'withdraw-migration-owner';
  const when = new Date('2026-01-02T07:12:34.123Z');

  function guard() {
    if (!session || deriveTestDbName() !== deriveWorkerTestDbName(98)) {
      throw new Error('Withdrawal migration requires leased worker 98');
    }
    session.assertHeld();
    assertTestDatabaseUrl(process.env.DATABASE_URL);
  }

  async function confirmTarget() {
    guard();
    await assertConnectedTestDatabase(db, deriveWorkerTestDbName(98));
  }

  async function deployPrefix(chain: readonly MigrationSource[]) {
    await confirmTarget();
    const root = mkdtempSync(join(tmpdir(), 'srvf-withdraw-'));
    try {
      const migrations = join(root, 'migrations');
      mkdirSync(migrations);
      const copy = (file: string) => copyFileSync(join('prisma', file), join(root, file));
      copy('schema.prisma');
      copy('migrations/migration_lock.toml');
      for (const row of chain) {
        mkdirSync(join(migrations, row.name));
        copy(join('migrations', row.name, 'migration.sql'));
      }
      guard();
      try {
        execFileSync(
          'pnpm',
          ['exec', 'prisma', 'migrate', 'deploy', '--schema', join(root, 'schema.prisma')],
          { stdio: 'pipe', env: process.env },
        );
      } catch {
        throw new Error('Withdrawal upgrade failed at migration ' + chain.length);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    await confirmTarget();
    const applied = await db.$queryRaw`
      SELECT migration_name AS name, checksum AS sha256, finished_at IS NOT NULL
        AND rolled_back_at IS NULL AND applied_steps_count = 1 AS complete
      FROM _prisma_migrations ORDER BY migration_name`;
    expect(applied).toEqual(chain.map((row) => ({ ...row, complete: true })));
  }

  beforeAll(async () => {
    expect(oldChain).toHaveLength(179);
    expect(newChain).toHaveLength(180);
    expect(newChain.slice(0, -1)).toEqual(oldChain);
    session = await acquireScratchDatabaseLease();
    process.env.JEST_WORKER_ID = '98';
    loadTestEnv();
    guard();
    await session.dropDatabase();
    await session.createDatabase();
    db = new PrismaClient();
    await deployPrefix(oldChain);
  }, 180_000);

  afterAll(async () => {
    try {
      await db?.$disconnect();
      if (session) {
        guard();
        await session.dropDatabase();
      }
    } finally {
      if (savedWorker === undefined) delete process.env.JEST_WORKER_ID;
      else process.env.JEST_WORKER_ID = savedWorker;
      if (savedUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = savedUrl;
      await session?.release();
    }
  }, 120_000);

  async function seedRun(activityId: string) {
    await db.activity.create({
      data: {
        id: activityId,
        title: '合成训练',
        activityTypeCode: 'training',
        organizationId: 'withdraw-org',
        statusCode: 'published',
        capacity: 10,
        location: '合成场地',
        startAt: new Date('2026-01-02T01:00:00Z'),
        endAt: new Date('2026-01-02T04:00:00Z'),
      },
    });
    const seal = await db.evidenceSeal.create({
      data: {
        activityId,
        sealRevision: 1,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        allWindowsClosedAt: when,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
        populationCountDistinct: 0,
        populationCountBySession: {},
        contentHash: activityId + '-seal',
        statusCode: 'active',
        sealedByUserId: owner,
        sealedAt: when,
      },
    });
    const run = await db.attendanceSettlementRun.create({
      data: {
        activityId,
        statusCode: 'pending_first_review',
        currentDraftVersion: 3,
        currentSubmittedVersion: 4,
      },
    });
    const common = {
      settlementRunId: run.id,
      evidenceSealId: seal.id,
      evidenceRevision: 0,
      populationRevision: 0,
      workflowRevision: 0,
      personCount: 0,
      sessionParticipationCount: 0,
      serviceSegmentCount: 0,
      createdByUserId: owner,
    };
    const returned = await db.attendanceSettlementVersion.create({
      data: {
        ...common,
        version: 2,
        statusCode: 'returned',
        submittedAt: when,
        returnFromStage: 'first',
        returnReason: '请核对名单',
        contentHash: activityId + '-returned',
        operationKey: activityId + '-first',
        requestHash: activityId + '-first-hash',
      },
    });
    await db.attendanceSettlementVersion.createMany({
      data: [
        { ...common, version: 1, statusCode: 'voided', contentHash: activityId + '-old-draft' },
        { ...common, version: 3, statusCode: 'draft', contentHash: activityId + '-draft' },
      ],
    });
    return db.attendanceSettlementVersion.create({
      data: {
        ...common,
        version: 4,
        statusCode: 'submitted',
        submittedAt: when,
        priorVersionId: returned.id,
        contentHash: activityId + '-pending',
        operationKey: activityId + '-resubmit',
        requestHash: activityId + '-hash',
      },
    });
  }

  function migrationHistory() {
    return db.$queryRaw<
      unknown[]
    >`SELECT id, migration_name, checksum, started_at, finished_at, applied_steps_count
      FROM _prisma_migrations ORDER BY migration_name`;
  }

  function snapshot(activityId: string) {
    return db.activity.findUniqueOrThrow({
      where: { id: activityId },
      include: {
        settlementRun: {
          include: { versions: { orderBy: { version: 'asc' }, include: { evidenceSeal: true } } },
        },
      },
    });
  }

  it('原单逐行保留，不从旧作废版推算撤回，新回执与原单经重复部署不变', async () => {
    await confirmTarget();
    expect(
      await db.$queryRaw`SELECT to_regclass('public."AttendanceSettlementWithdrawalReceipt"')::text AS name`,
    ).toEqual([{ name: null }]);
    await db.user.create({
      data: { id: owner, username: 'withdraw-migration', passwordHash: 'fixture' },
    });
    await db.organization.create({
      select: { id: true },
      data: { id: 'withdraw-org', name: '合成组织', nodeTypeCode: 'team' },
    });
    const old = await seedRun('before-withdraw');
    const before = await snapshot('before-withdraw');
    const previousHistory = await migrationHistory();
    expect(before.settlementRun?.versions.map((v) => v.statusCode)).toEqual([
      'voided',
      'returned',
      'draft',
      'submitted',
    ]);
    expect(before.settlementRun?.versions[3].id).toBe(old.id);
    await db.$disconnect();
    await deployPrefix(newChain);
    expect(await snapshot('before-withdraw')).toStrictEqual(before);
    expect(await db.attendanceSettlementWithdrawalReceipt.count()).toBe(0);
    const upgradedHistory = await migrationHistory();
    expect(upgradedHistory.slice(0, -1)).toStrictEqual(previousHistory);

    const activityId = 'after-withdraw';
    const next = await seedRun(activityId);
    const receipt = await db.$transaction(async (tx) => {
      await tx.attendanceSettlementVersion.update({
        where: { id: next.id },
        data: { statusCode: 'voided' },
      });
      await tx.attendanceSettlementRun.update({
        where: { id: next.settlementRunId },
        data: { statusCode: 'drafting', version: { increment: 1 } },
      });
      return tx.attendanceSettlementWithdrawalReceipt.create({
        data: {
          settlementVersionId: next.id,
          settlementRunId: next.settlementRunId,
          activityId,
          actorUserId: owner,
          operationKey: 'withdraw-new-version',
          requestHash: 'a'.repeat(64),
        },
      });
    });
    const after = await snapshot(activityId);
    expect(after.settlementRun).toMatchObject({
      statusCode: 'drafting',
      currentSubmittedVersion: 4,
      currentDraftVersion: 3,
    });
    expect(after.settlementRun?.versions[3]).toMatchObject({ id: next.id, statusCode: 'voided' });
    expect(await db.attendanceSettlementWithdrawalReceipt.findMany()).toStrictEqual([receipt]);
    await db.$disconnect();
    await deployPrefix(newChain);
    expect(await snapshot('before-withdraw')).toStrictEqual(before);
    expect(await snapshot(activityId)).toStrictEqual(after);
    expect(await migrationHistory()).toStrictEqual(upgradedHistory);
    expect(await db.attendanceSettlementWithdrawalReceipt.findMany()).toStrictEqual([receipt]);
  }, 180_000);
});
