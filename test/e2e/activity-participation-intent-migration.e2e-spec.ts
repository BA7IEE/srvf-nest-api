import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activityPublishReviewIdempotencySelect,
  hashCanonical,
} from '../../src/modules/activities/activity-publish-review-idempotency';
import { ActivityPublishReviewPresenter } from '../../src/modules/activities/activity-publish-review-presenter';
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
const previous = historicalMigrationSources(inventory, '20261225030000_member_account_grant_item');
const current = historicalMigrationSources(inventory, ACTIVITY_INTENT_MIGRATION.name);
// Fixed 178 receipt for submit:initial, independent of the running serializer.
const oldRequest = { confirmation: true, operationKey: 'old-weekend-key' };
const oldDigest = '5c3fe3d195013be9546820671f4a57d55d9cec162edff1cce758747b1d634398';
const ownerCheck = 'activity_owner_participation_intent_check';
const recruitmentCheck = 'activity_publish_reviews_recruitment_check';
// Existing internal IDs also include UUIDs. These fixed examples all start with a digit.
const uuid = {
  signer: '01234567-89ab-4cde-8fab-012345678901',
  member: '10112233-4455-4677-8899-aabbccddeeff',
  session: '23456789-abcd-4ef0-9123-456789abcdef',
  position: '34567890-ABCD-4EF0-A234-56789ABCDEF0',
  department: '45678901-2345-4678-bcde-f0123456789a',
};
const approval = {
  schemaVersion: 1,
  confirmedByUserId: 'userA',
  confirmedMemberId: 'memberA',
  basisHash: 'a'.repeat(64),
  mode: 'participate',
  sessions: { s1: [] },
};

describe('普通活动本人选择和招募范围，非空 178 → 179（独占 w98）', () => {
  const original = { worker: process.env.JEST_WORKER_ID, url: process.env.DATABASE_URL };
  let lease: ScratchLeaseSession | undefined;
  let db: PrismaClient;
  let oldRows: unknown;
  let oldProjection: Awaited<ReturnType<typeof reviewProjection>>;
  let oldColumns: unknown;
  let oldChecks: Awaited<ReturnType<typeof checks>>;

  function assertTarget() {
    if (!lease || deriveTestDbName() !== deriveWorkerTestDbName(98))
      throw new Error('Activity migration requires the exclusive w98 fixture');
    lease.assertHeld();
    assertTestDatabaseUrl(process.env.DATABASE_URL);
  }

  async function deploy(sources: readonly MigrationSource[]) {
    assertTarget();
    await assertConnectedTestDatabase(db, deriveWorkerTestDbName(98));
    const temp = mkdtempSync(join(tmpdir(), 'srvf-intent-'));
    try {
      const schema = join(temp, 'schema.prisma');
      copyFileSync('prisma/schema.prisma', schema);
      mkdirSync(join(temp, 'migrations'));
      copyFileSync(
        'prisma/migrations/migration_lock.toml',
        join(temp, 'migrations/migration_lock.toml'),
      );
      for (const { name } of sources) {
        const dir = join(temp, 'migrations', name);
        mkdirSync(dir);
        copyFileSync(join('prisma/migrations', name, 'migration.sql'), join(dir, 'migration.sql'));
      }
      try {
        execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--schema', schema], {
          env: process.env,
          stdio: 'pipe',
        });
      } catch {
        throw new Error('Activity migration failed at prefix ' + sources.length);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    assertTarget();
    await assertConnectedTestDatabase(db, deriveWorkerTestDbName(98));
    const installed = await db.$queryRaw`
      SELECT migration_name AS name, checksum AS sha256,
             finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count = 1 AS ok
      FROM _prisma_migrations ORDER BY migration_name`;
    expect(installed).toEqual(sources.map((m) => ({ ...m, ok: true })));
  }

  function rows() {
    return db.$queryRaw`
      SELECT to_jsonb(a) - 'ownerParticipationIntent' AS activity,
             to_jsonb(r) - 'recruitmentModeCode' - 'recruitmentTargets' AS review
      FROM "Activity" a JOIN activity_publish_reviews r ON r."activityId" = a.id
      ORDER BY r."requestVersion"`;
  }

  async function reviewProjection() {
    const presenter = new ActivityPublishReviewPresenter();
    const reviews = await db.activityPublishReview.findMany({
      where: { activityId: 'weekend' },
      select: activityPublishReviewIdempotencySelect,
      orderBy: { requestVersion: 'asc' },
    });
    return reviews.map((review) => presenter.toDto(review));
  }

  function columns() {
    return db.$queryRaw<
      { name: string; type: string; required: boolean; defaultValue: string | null }[]
    >`
      SELECT t.relname || '.' || a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
             a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS "defaultValue"
      FROM pg_attribute a JOIN pg_class t ON t.oid = a.attrelid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE t.oid IN ('"Activity"'::regclass, 'activity_publish_reviews'::regclass)
        AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY t.oid, a.attnum`;
  }

  function checks() {
    return db.$queryRaw<
      { name: string; relation: string; validated: boolean; definition: string }[]
    >`
      SELECT c.conname::text AS name, r.relname::text AS relation, c.convalidated AS validated,
             pg_get_constraintdef(c.oid, false) AS definition
      FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
      WHERE r.oid IN ('"Activity"'::regclass, 'activity_publish_reviews'::regclass)
      ORDER BY c.conname, r.relname`;
  }

  beforeAll(async () => {
    expect(previous).toHaveLength(178);
    expect(current).toEqual([...previous, ACTIVITY_INTENT_MIGRATION]);
    lease = await acquireScratchDatabaseLease();
    process.env.JEST_WORKER_ID = '98';
    loadTestEnv();
    assertTarget();
    await lease.dropDatabase();
    await lease.createDatabase();
    db = new PrismaClient();
    await deploy(previous);
    await db.user.create({
      data: { id: 'userA', username: 'weekend-owner', passwordHash: 'fixture' },
    });
    await db.organization.create({
      data: { id: 'orgA', name: '合成部门', nodeTypeCode: 'team' },
      select: { id: true },
    });
    await db.activity.create({
      data: {
        id: 'weekend',
        title: '周末训练',
        activityTypeCode: 'training',
        capacity: 10,
        organizationId: 'orgA',
        statusCode: 'draft',
        location: '训练场',
        startAt: new Date('2099-01-01T01:00:00Z'),
        endAt: new Date('2099-01-01T08:00:00Z'),
      },
    });
    const common = {
      activityId: 'weekend',
      requestType: 'initial',
      submittedByUserId: 'userA',
      baseRevision: 0,
      snapshot: { schemaVersion: 1, activity: { title: '周末训练', organizationId: 'orgA' } },
    };
    await db.activityPublishReview.createMany({
      data: [
        {
          ...common,
          id: 'returned',
          status: 'returned',
          requestVersion: 1,
          reviewNote: '请核对',
          audienceTagCodes: [],
          audienceOrganizationIds: [],
        },
        {
          ...common,
          id: 'targeted',
          status: 'withdrawn',
          requestVersion: 2,
          audienceTagCodes: ['tagA'],
          audienceOrganizationIds: ['orgA'],
        },
        {
          ...common,
          id: 'orgOnly',
          status: 'withdrawn',
          requestVersion: 3,
          audienceOrganizationIds: ['orgA'],
        },
        {
          ...common,
          id: 'tagOnly',
          status: 'withdrawn',
          requestVersion: 4,
          audienceTagCodes: ['tagB'],
        },
        {
          ...common,
          id: 'direct',
          status: 'approved',
          requestVersion: 5,
          directPublish: true,
          reviewedByUserId: 'userA',
          reviewedAt: new Date('2098-12-01T09:00:00Z'),
        },
        { ...common, id: 'change', requestType: 'change', status: 'cancelled', requestVersion: 6 },
        {
          ...common,
          id: 'pending',
          status: 'pending',
          requestVersion: 7,
          operationKey: oldRequest.operationKey,
          requestHash: oldDigest,
        },
      ],
    });
    oldRows = await rows();
    oldProjection = await reviewProjection();
    expect(oldProjection).toHaveLength(7);
    expect(oldRows).toHaveLength(7);
    oldColumns = await columns();
    oldChecks = await checks();
    expect(oldChecks.length).toBeGreaterThan(0);
    await db.$disconnect();
    await deploy(current);
  }, 180_000);

  afterAll(async () => {
    try {
      await db?.$disconnect();
      if (lease) {
        assertTarget();
        await lease.dropDatabase();
      }
    } finally {
      if (original.worker === undefined) delete process.env.JEST_WORKER_ID;
      else process.env.JEST_WORKER_ID = original.worker;
      if (original.url === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original.url;
      await lease?.release();
    }
  }, 120_000);

  beforeEach(assertTarget);
  it('原行、操作号、待审快照与标签和组织定向原样保留，仅多三列且全为 SQL NULL', async () => {
    expect(await rows()).toEqual(oldRows);
    const added = [
      { name: 'Activity.ownerParticipationIntent', type: 'jsonb' },
      { name: 'activity_publish_reviews.recruitmentModeCode', type: 'text' },
      { name: 'activity_publish_reviews.recruitmentTargets', type: 'jsonb' },
    ].map((c) => ({ ...c, required: false, defaultValue: null }));
    const actual = await columns();
    expect(actual).toEqual(expect.arrayContaining(added));
    expect(actual.filter((c) => !added.some((a) => a.name === c.name))).toEqual(oldColumns);
    expect(
      await db.$queryRaw`
      SELECT count(*)::int AS total FROM "Activity" a
      JOIN activity_publish_reviews r ON r."activityId" = a.id
      WHERE a."ownerParticipationIntent" IS NULL
        AND r."recruitmentModeCode" IS NULL AND r."recruitmentTargets" IS NULL
    `,
    ).toEqual([{ total: 7 }]);
  });

  it('原操作号取回同一条待审记录，提交摘要和七份申请投影不变', async () => {
    const replay = await db.activityPublishReview.findUniqueOrThrow({
      where: { operationKey: oldRequest.operationKey },
      select: activityPublishReviewIdempotencySelect,
    });
    expect(replay).toMatchObject({
      id: 'pending',
      requestVersion: 7,
      status: 'pending',
      requestHash: oldDigest,
    });
    expect(
      hashCanonical({
        action: 'publish-review-submit:initial',
        activityId: 'weekend',
        payload: oldRequest,
      }),
    ).toBe(oldDigest);
    expect(new ActivityPublishReviewPresenter().toDto(replay)).toEqual(oldProjection[6]);
    expect(await reviewProjection()).toEqual(oldProjection);
  });

  it('实际目录只新增两条已验证的检查，Activity 定义与离线预期一致', async () => {
    const all = await checks();
    const added = (c: { name: string }) => c.name === ownerCheck || c.name === recruitmentCheck;
    expect(all.filter((c) => !added(c))).toEqual(oldChecks);
    const constraints = all.filter(added);
    expect(
      constraints.map(({ name, relation, validated }) => ({ name, relation, validated })),
    ).toEqual([
      { name: ownerCheck, relation: 'Activity', validated: true },
      { name: recruitmentCheck, relation: 'activity_publish_reviews', validated: true },
    ]);
    const shape = readFileSync(
      join('prisma/migrations', ACTIVITY_INTENT_MIGRATION.name, 'migration.sql'),
      'utf8',
    ).split('$shape$')[1];
    expect(constraints[0].definition).toBe(
      `CHECK ((("ownerParticipationIntent" IS NULL) OR (jsonb_path_match("ownerParticipationIntent", ('${shape}'::text)::jsonpath, '{}'::jsonb, true) IS TRUE)))`,
    );
  });

  function intent(choice: unknown) {
    return db.$executeRaw`UPDATE "Activity" SET "ownerParticipationIntent" = ${JSON.stringify(choice)}::jsonb
      WHERE id = 'weekend'`;
  }

  function rejected(write: PromiseLike<unknown>, check: string) {
    return expect(write).rejects.toMatchObject({
      code: 'P2010',
      meta: expect.objectContaining({ code: '23514', message: expect.stringContaining(check) }),
    });
  }

  it('仅管理、单场无岗、另一场有岗和两场各选均可区分，换人确认不继承原绑定', async () => {
    for (const choice of [
      { ...approval, mode: 'manage_only', sessions: {} },
      approval,
      { ...approval, sessions: { s2: ['p2'] } },
      { ...approval, sessions: { s1: [], s2: ['p2'] } },
      {
        ...approval,
        confirmedByUserId: uuid.signer,
        confirmedMemberId: uuid.member,
        sessions: { [uuid.session]: [uuid.position], s1: [] },
      },
      {
        ...approval,
        confirmedByUserId: 'userB',
        confirmedMemberId: 'memberB',
        basisHash: 'b'.repeat(64),
      },
      { ...approval, confirmedMemberId: 'memberC', basisHash: 'c'.repeat(64) },
    ]) {
      expect(await intent(choice)).toBe(1);
      expect(
        await db.$queryRaw`SELECT "ownerParticipationIntent", capacity FROM "Activity" WHERE id = 'weekend'`,
      ).toEqual([{ ownerParticipationIntent: choice, capacity: 10 }]);
      expect(await db.activity.findUniqueOrThrow({ where: { id: 'weekend' } })).not.toHaveProperty(
        'ownerParticipationIntent',
      );
    }
    await db.$executeRaw`UPDATE "Activity" SET "ownerParticipationIntent" = NULL WHERE id = 'weekend'`;
    expect(await rows()).toEqual(oldRows);
  });

  it('JSON null、缺确认依据、无场、混入多岗、身份以外的资料与错误类型均拒绝', async () => {
    for (const choice of [
      null,
      [],
      {},
      true,
      'participate',
      ...[
        'mode',
        'schemaVersion',
        'confirmedByUserId',
        'confirmedMemberId',
        'basisHash',
        'sessions',
      ].flatMap((field) => [undefined, null].map((value) => ({ ...approval, [field]: value }))),
      { ...approval, schemaVersion: '1' },
      { ...approval, schemaVersion: 2 },
      { ...approval, confirmedMemberId: ' ' },
      { ...approval, confirmedByUserId: ['userA'] },
      { ...approval, basisHash: 'short' },
      { ...approval, basisHash: 'z'.repeat(64) },
      { ...approval, mode: 'unknown' },
      { ...approval, mode: ['participate'] },
      { ...approval, confirmedByUserId: '12345678901' },
      { ...approval, confirmedMemberId: 'name@fixture.invalid' },
      { ...approval, confirmedMemberId: 'a'.repeat(129) },
      { ...approval, schemaVersion: [1] },
      { ...approval, mode: 'manage_only' },
      { ...approval, phone: 'fixture' },
      { ...approval, answers: {} },
      { ...approval, token: 'fixture' },
      ...[
        {},
        [],
        { '': [] },
        { s1: 'p' },
        { s1: [null] },
        { s1: [1] },
        { s1: [''] },
        { s1: ['p1', 'p2'] },
        { s1: [], s2: {} },
        { s1: [['p1']] },
      ].map((sessions) => ({ ...approval, sessions })),
    ]) {
      await rejected(intent(choice), ownerCheck);
    }
    expect(
      await db.$queryRaw`SELECT "ownerParticipationIntent" IS NULL AS empty FROM "Activity" WHERE id = 'weekend'`,
    ).toEqual([{ empty: true }]);
  });

  // Undefined denotes SQL NULL, null denotes the explicit JSON null value.
  function recruit(mode: string | null, targets: unknown, id = 'pending', requestType = 'initial') {
    return db.$executeRaw`UPDATE activity_publish_reviews
      SET "recruitmentModeCode" = ${mode}, "recruitmentTargets" = ${JSON.stringify(targets) ?? null}::jsonb,
          "requestType" = ${requestType}
      WHERE id = ${id}`;
  }

  it('不发和全队必须明示空数组，指定部门和人员只能提供对应非空集合', async () => {
    const choices = [
      ['none', []],
      ['team', []],
      ['departments', { departments: { orgA: true } }],
      ['members', { members: { memberA: true, memberB: true } }],
      ['departments', { departments: { [uuid.department]: true } }],
      ['members', { members: { [uuid.member]: true, memberA: true } }],
    ] as const;
    for (const [mode, targets] of choices) {
      expect(await recruit(mode, targets)).toBe(1);
      expect(
        await db.$queryRaw`SELECT "recruitmentModeCode", "recruitmentTargets"
        FROM activity_publish_reviews WHERE id = 'pending'`,
      ).toEqual([{ recruitmentModeCode: mode, recruitmentTargets: targets }]);
      const review = await db.activityPublishReview.findUniqueOrThrow({ where: { id: 'pending' } });
      expect(review).not.toHaveProperty('recruitmentTargets');
      expect(review).not.toHaveProperty('recruitmentModeCode');
      expect(await reviewProjection()).toEqual(oldProjection);
      expect(await rows()).toEqual(oldRows);
    }
    expect(await recruit(null, undefined)).toBe(1);
    expect(await recruit('none', [], 'direct')).toBe(1);
    expect(await recruit(null, undefined, 'direct')).toBe(1);
    expect(await rows()).toEqual(oldRows);
  });

  it('每个内部编号都拒绝纯数字、畸形 UUID、联系方式和正文，失败不留半份选择', async () => {
    for (const id of [
      '',
      '13800001234',
      '0123456789ab4cde8fab012345678901',
      '01234567-89ab-4cde-8fab-01234567890',
      '01234567-89ab-4cde-8fab-01234567890G',
      '01234567-89ab4-cde-8fab-012345678901',
      '01234567-89ab-4cde-8fab-012345678901x',
      '01234567-89ab-4cde-8fab-012345678901@example.invalid',
      '请帮我报名',
    ]) {
      for (const choice of [
        { ...approval, confirmedByUserId: id },
        { ...approval, confirmedMemberId: id },
        { ...approval, sessions: { [id]: [] } },
        { ...approval, sessions: { s1: [id] } },
      ]) {
        await rejected(intent(choice), ownerCheck);
      }
      await rejected(recruit('members', { members: { [id]: true } }), recruitmentCheck);
      await rejected(recruit('departments', { departments: { [id]: true } }), recruitmentCheck);
    }
    await rejected(
      intent({ ...approval, sessions: { [uuid.session]: [uuid.position, 'p2'] } }),
      ownerCheck,
    );
    const departments = { departments: { [uuid.department]: true } };
    const members = { members: { [uuid.member]: true } };
    await rejected(recruit('departments', members), recruitmentCheck);
    await rejected(recruit('members', departments), recruitmentCheck);
    await rejected(recruit('members', { ...members, ...departments }), recruitmentCheck);
    expect(
      await db.$queryRaw`SELECT count(*)::int AS changed
      FROM "Activity" a JOIN activity_publish_reviews r ON r."activityId" = a.id
      WHERE a."ownerParticipationIntent" IS NOT NULL OR r."recruitmentModeCode" IS NOT NULL
         OR r."recruitmentTargets" IS NOT NULL`,
    ).toEqual([{ changed: 0 }]);
    expect(await rows()).toEqual(oldRows);
  });

  it('缺一列、错误目标、空定向、混用旧标签、变更申请带招募范围都失败', async () => {
    const members = { members: { memberA: true } };
    for (const [mode, targets] of [
      [null, null],
      [null, []],
      [null, members],
      ['unknown', []],
      ['', []],
      ['none', null],
      ['none', undefined],
      ['none', members],
      ['team', {}],
      ['team', ['memberA']],
      ['members', { members: { '': true } }],
      ['members', { members: { ' ': true } }],
      ['members', { members: { memberA: true, memberB: false } }],
      ['members', { members: { memberA: 1 } }],
      ['members', { members: { memberA: null } }],
      ['members', { members: { '11111111111': true } }],
      ['members', { members: { 'name@fixture.invalid': true } }],
      ['members', { members: { ['a'.repeat(129)]: true } }],
      ['departments', { departments: { orgA: true, orgB: 'true' } }],
      ['members', { ...members, contacts: {} }],
      ['members', { members: { memberA: { phone: 'fixture' } } }],
      ['members', { ...members, departments: { orgA: true } }],
      ['departments', members],
      ['members', { departments: { orgA: true } }],
    ] as const) {
      await rejected(recruit(mode, targets), recruitmentCheck);
    }
    for (const mode of ['departments', 'members']) {
      for (const targets of [
        undefined,
        null,
        [],
        {},
        { [mode]: {} },
        { [mode]: [] },
        { [mode]: null },
      ]) {
        await rejected(recruit(mode, targets), recruitmentCheck);
      }
    }
    await rejected(recruit('none', [], 'pending', 'change'), recruitmentCheck);
    await rejected(recruit('members', members, 'change', 'change'), recruitmentCheck);
    await rejected(recruit('team', [], 'orgOnly'), recruitmentCheck);
    await rejected(
      recruit('departments', { departments: { orgA: true } }, 'tagOnly'),
      recruitmentCheck,
    );
    await rejected(recruit('none', [], 'returned'), recruitmentCheck);
    await rejected(recruit('members', members, 'targeted'), recruitmentCheck);
    expect(
      await db.$queryRaw`SELECT count(*)::int AS modified FROM activity_publish_reviews
      WHERE "recruitmentModeCode" IS NOT NULL OR "recruitmentTargets" IS NOT NULL`,
    ).toEqual([{ modified: 0 }]);
    expect(await rows()).toEqual(oldRows);
  });
});
