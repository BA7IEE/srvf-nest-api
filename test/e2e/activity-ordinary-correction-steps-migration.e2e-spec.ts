import { Prisma, PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendCorrectionStep } from '../../src/modules/activities/correction-steps';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import {
  currentMigrationInventory,
  historicalMigrationSources,
  verifyMigrationInventory,
  type MigrationSource,
} from '../helpers/migration-inventory';
import {
  acquireScratchDatabaseLease,
  type ScratchLeaseSession,
} from '../helpers/scratch-database-lease';
import { loadTestEnv } from '../setup/load-env';
import { r5CiAuthenticated } from '../setup/r5-ci-instance-scope';
import { assertConnectedTestDatabase, assertTestDatabaseUrl } from '../setup/test-db';
import { deriveTestDbName, deriveWorkerTestDbName } from '../setup/worktree-db';

const inventory = currentMigrationInventory();
const oldChain = historicalMigrationSources(
  inventory,
  '20261231140000_ordinary_settlement_withdrawal',
);
const newChain = historicalMigrationSources(inventory, '20270101031800_completed_correction_steps');

const reviewChain = historicalMigrationSources(
  inventory,
  '20270101031900_trusted_correction_review',
);

describe('完结后更正逐级证据，非空 180 → 181 → 182（独占 w98）', () => {
  const savedWorker = process.env.JEST_WORKER_ID;
  const savedUrl = process.env.DATABASE_URL;
  let session: ScratchLeaseSession | undefined;
  let db: PrismaClient;
  let created = false;
  const owner = 'correction-migration-owner';
  const when = new Date('2026-01-02T07:12:34.123Z');

  function guard() {
    if (r5CiAuthenticated() || !session || deriveTestDbName() !== deriveWorkerTestDbName(98)) {
      throw new Error('Correction migration requires leased worker 98');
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
    await db.$disconnect();
    const root = mkdtempSync(join(tmpdir(), 'srvf-correction-'));
    try {
      const prisma = join(root, 'prisma');
      mkdirSync(prisma);
      const migrations = join(prisma, 'migrations');
      mkdirSync(migrations);
      const copy = (file: string) => copyFileSync(join('prisma', file), join(prisma, file));
      copy('schema.prisma');
      copy('migrations/migration_lock.toml');
      for (const row of chain) {
        mkdirSync(join(migrations, row.name));
        copy(join('migrations', row.name, 'migration.sql'));
      }
      verifyMigrationInventory(root, chain);
      guard();
      try {
        execFileSync(
          'pnpm',
          ['exec', 'prisma', 'migrate', 'deploy', '--schema', join(prisma, 'schema.prisma')],
          { stdio: 'pipe', env: process.env, timeout: 90_000 },
        );
      } catch {
        throw new Error('Correction upgrade failed at migration ' + chain.length);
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
    if (r5CiAuthenticated()) throw new Error('仅限普通合成测试库');
    expect(oldChain).toHaveLength(180);
    expect(newChain).toHaveLength(181);
    expect(reviewChain).toHaveLength(182);
    expect(reviewChain.slice(0, -1)).toStrictEqual(newChain);
    expect(reviewChain.at(-1)?.sha256).toBe(
      'c8590597a13a0a1fd57b2ecdf8e8d762dfbbc49473a3833f87dd9e5576d85773',
    );
    expect(newChain.slice(0, -1)).toEqual(oldChain);
    expect(newChain.at(-1)?.sha256).toBe(
      '6c4486a865268530cc08cd0f18bf8ec6548ba7475cf8a42299fc3a9b201f22c8',
    );
    session = await acquireScratchDatabaseLease();
    process.env.JEST_WORKER_ID = '98';
    loadTestEnv();
    guard();
    // 只接全新专库。若目标已存在，创建失败即交还，不能删去其他批次的现场。
    await session.createDatabase();
    created = true;
    db = new PrismaClient();
    await deployPrefix(oldChain);
  }, 180_000);

  afterAll(async () => {
    try {
      await db?.$disconnect();
      if (created && session) {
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

  // 只构造约束所需的历史锚与原文，不建立入账、执行业务或补造审核步骤。
  async function seedRequest(activityId: string, historical: boolean) {
    await db.activity.create({
      data: {
        id: activityId,
        title: '合成训练',
        activityTypeCode: 'training',
        organizationId: 'correction-org',
        statusCode: 'completed',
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
        statusCode: 'correction_open',
        currentPostedVersion: 1,
      },
    });
    const base = await db.attendanceSettlementVersion.create({
      data: {
        settlementRunId: run.id,
        evidenceSealId: seal.id,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        personCount: 0,
        sessionParticipationCount: 0,
        serviceSegmentCount: 0,
        createdByUserId: owner,
        version: 1,
        statusCode: 'approved',
        submittedAt: when,
        contentHash: activityId + '-v1',
      },
    });
    return db.attendanceCorrectionRequest.create({
      data: {
        activityId,
        settlementRunId: run.id,
        baseSettlementVersionId: base.id,
        baseClosureRevision: 1,
        requestedChangeJson: { schemaVersion: 1, results: [], segments: [] },
        requestTypeCode: 'other',
        reason: '原始说明保留',
        operationKey: activityId + '-operation',
        requestHash: historical ? 'a'.repeat(64) : 'b'.repeat(64),
        statusCode: historical ? 'approved' : 'pending',
        submittedByUserId: owner,
        submittedAt: when,
        ...(historical
          ? {
              version: 1,
              reviewedByUserId: 'old-reviewer',
              reviewNote: '旧制单审原文',
              reviewedAt: when,
            }
          : {}),
      },
    });
  }

  function migrationHistory() {
    return db.$queryRaw<unknown[]>`SELECT id, migration_name, checksum, started_at, finished_at,
      applied_steps_count FROM _prisma_migrations ORDER BY migration_name`;
  }

  // 即使防改有所退化，也回滚负例。
  async function refused(statement: Prisma.Sql, code: '23503' | '23514') {
    await confirmTarget();
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw(statement);
        throw new Error('更正证据的同链或防改保护未生效');
      }),
    ).rejects.toMatchObject({ code: 'P2010', meta: { code } });
  }

  it('历史单审逐列保留且不补步骤，新步骤核同链和当时本人，禁止修改、删除和清空', async () => {
    await confirmTarget();
    expect(
      await db.$queryRaw`SELECT to_regclass('public."AttendanceCorrectionStep"')::text AS name`,
    ).toEqual([{ name: null }]);
    const member = await db.member.create({
      data: { memberNo: 'correction-owner', ...memberIdentityData('合成发起人') },
    });
    const actor = await db.user.create({
      data: { id: owner, username: owner, passwordHash: 'fixture', memberId: member.id },
      select: { id: true, username: true, memberId: true, status: true, role: true },
    });
    await db.user.create({
      data: { id: 'old-reviewer', username: 'old-reviewer', passwordHash: 'fixture' },
    });
    await db.organization.create({
      data: { id: 'correction-org', name: '合成组织', nodeTypeCode: 'team' },
      select: { id: true },
    });
    const old = await seedRequest('old-correction', true);
    const snapshot = () =>
      db.$queryRaw`SELECT * FROM "AttendanceCorrectionRequest" WHERE id = ${old.id}`;
    const prior = await snapshot();
    expect(prior).toMatchObject([
      { version: 1, statusCode: 'approved', reviewNote: '旧制单审原文' },
    ]);
    const history = await migrationHistory();
    await deployPrefix(newChain);
    const upgraded = await migrationHistory();
    expect(upgraded.slice(0, -1)).toStrictEqual(history);
    expect(await snapshot()).toStrictEqual(prior);
    expect(await db.attendanceCorrectionStep.count()).toBe(0);

    const pending = await seedRequest('new-correction', false);
    const insert = (activityId: string, memberId: string) => Prisma.sql`
      INSERT INTO "AttendanceCorrectionStep" (
        "correctionRequestId", "activityId", "settlementRunId", "baseSettlementVersionId",
        "baseClosureRevision", "requestVersion", "stageCode", "actionCode", "runStatus",
        "actorUserId", "actorMemberId", "operationHash"
      ) VALUES (
        ${pending.id}, ${activityId}, ${pending.settlementRunId},
        ${pending.baseSettlementVersionId},
        1, 0, 'submit', 'submit', 'correction_open', ${owner}, ${memberId}, ${pending.requestHash}
      )`;
    await refused(insert(old.activityId, member.id), '23503');
    await refused(insert(pending.activityId, 'not-the-owner'), '23514');
    await db.$transaction((tx) => appendCorrectionStep(tx, pending, actor));
    const steps = await db.attendanceCorrectionStep.findMany();
    expect(steps).toMatchObject([
      {
        correctionRequestId: pending.id,
        stageCode: 'submit',
        requestVersion: 0,
        actorUserId: owner,
        actorMemberId: member.id,
      },
    ]);
    await refused(Prisma.sql`UPDATE "AttendanceCorrectionStep" SET note = '篡改'`, '23514');
    await refused(Prisma.sql`DELETE FROM "AttendanceCorrectionStep"`, '23514');
    await refused(Prisma.sql`TRUNCATE "AttendanceCorrectionStep"`, '23514');
    await deployPrefix(newChain);
    expect(await migrationHistory()).toStrictEqual(upgraded);
    expect(await snapshot()).toStrictEqual(prior);
    expect(await db.attendanceCorrectionStep.findMany()).toStrictEqual(steps);

    // 未绑定的普通升级不能顺带开通受信任路径，也不能重建原审核历史。
    await deployPrefix(reviewChain);
    const lockedHistory = await migrationHistory();
    expect(lockedHistory.slice(0, -1)).toStrictEqual(upgraded);
    expect(await snapshot()).toStrictEqual(prior);
    expect(await db.attendanceCorrectionStep.findMany()).toStrictEqual(steps);
    expect(
      await db.$queryRaw`SELECT NOT prosecdef AND NOT has_function_privilege(
        'r5_human_queue_login_20261030_q1', oid, 'EXECUTE') AS closed
        FROM pg_proc WHERE oid='public.r5_review_completed(text,text,text,text,jsonb)'::regprocedure`,
    ).toStrictEqual([{ closed: true }]);
    await refused(Prisma.sql`UPDATE "AttendanceCorrectionStep" SET note = '篡改'`, '23514');
    await refused(Prisma.sql`DELETE FROM "AttendanceCorrectionStep"`, '23514');
    await refused(Prisma.sql`TRUNCATE "AttendanceCorrectionStep"`, '23514');
    await deployPrefix(reviewChain);
    expect(await migrationHistory()).toStrictEqual(lockedHistory);
    expect(await snapshot()).toStrictEqual(prior);
    expect(await db.attendanceCorrectionStep.findMany()).toStrictEqual(steps);
  }, 180_000);
});
