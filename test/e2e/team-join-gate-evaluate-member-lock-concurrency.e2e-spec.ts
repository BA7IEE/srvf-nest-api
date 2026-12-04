import { lockMembersForWrite } from '../../src/common/prisma/member-advisory-lock.util';
import { seedParticipationLedger } from '../fixtures/participation-ledger.fixture';
import { LedgerQueryService } from '../../src/modules/activities/ledger-query.service';
import { ActivityWorkflowGate } from '../../src/common/activity-workflow/activity-workflow.gate';
import type { INestApplication } from '@nestjs/common';
import { MemberStatus, Prisma, Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { BizException } from '../../src/common/exceptions/biz.exception';
import { PrismaService } from '../../src/database/prisma.service';
import type { AuditMeta } from '../../src/modules/audit-logs/audit-logs.types';
import { TeamJoinApplicationsService } from '../../src/modules/team-join/team-join-applications.service';
import { TeamJoinEnrollmentService } from '../../src/modules/team-join/team-join-enrollment.service';
import { computeContribution } from '../../src/modules/team-join/team-join-progress';
import { TEST_PASSWORD_HASH } from '../fixtures/users.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// Competing transactions hold the same member key as ledger posting before
// publishing a new committed balance. The team-join service must wait and reread.
const META: AuditMeta = {
  requestId: 'team-join-gate-evaluate-member-lock-concurrency',
  ip: '127.0.0.1',
  ua: 'jest/team-join-gate-evaluate-member-lock-concurrency',
};
// ⚠️ 被 barrier 钉住的是**生产事务**,它用 Prisma 默认 5s 交互事务预算。
// 观测窗必须远小于 5s:waiter 正常 20-40ms 就出现,等不到就是「锁没取」(那正是我们要的红)。
// 窗开大了会在并行负载下先撞 P2028(事务过期),用例以超时红、真判据被盖住。
const LOCK_WAIT_TIMEOUT_MS = 1_200;
const CASE_TIMEOUT_MS = 60_000;
const CYCLE_YEAR = 2026;
// cutoff = 2026-04-01 00:00 +08:00;贡献值只计 checkInAt 早于它的 approved 记录。
// 三个独立北京日 —— 每日封顶 3,同一天堆分会被钳掉,分不成 3 + 1 + 1。
const DAY_A = new Date('2026-01-10T02:00:00.000Z');
const DAY_B = new Date('2026-01-11T02:00:00.000Z');
const DAY_C = new Date('2026-01-12T02:00:00.000Z');

const GENERAL_GATES = [
  'fitness',
  'first-aid-training',
  'military',
  'psych',
  'interview',
  'dept-assessment',
  'entry-exam',
  'intermediate-outdoor',
] as const;
/** 用例 ④ 用它做「末次 gate」—— 前 7 条预置,第 8 条经 markGate 真实落地。 */
const LAST_GATE = GENERAL_GATES[GENERAL_GATES.length - 1];

const LIVE_APPLICATION_STATUSES = ['joining', 'pending_evaluation', 'approved'];

describe('markGate / evaluate × 贡献值写方并发(M1 · member-first 锁序)', () => {
  let appA: INestApplication;
  let appB: INestApplication;
  let prismaA: PrismaService;
  let prismaB: PrismaService;
  let applicationsB: TeamJoinApplicationsService;
  let enrollmentA: TeamJoinEnrollmentService;
  let admin: CurrentUserPayload;
  let adminUserId: string;
  let submitterUserId: string;
  let organizationId: string;
  let seq = 0;

  async function countAdvisoryWaiters(): Promise<number> {
    const [row] = await prismaB.$queryRaw<Array<{ n: number }>>(Prisma.sql`
      SELECT count(*)::int AS n
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND wait_event = 'advisory'
    `);
    return row?.n ?? 0;
  }

  async function countAnyLockWaiters(): Promise<number> {
    const [row] = await prismaB.$queryRaw<Array<{ n: number }>>(Prisma.sql`
      SELECT count(*)::int AS n
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
    `);
    return row?.n ?? 0;
  }

  interface Barrier {
    ready: Promise<void>;
    release: () => void;
    done: Promise<void>;
  }

  function holdInOwnTransaction(hold: (tx: Prisma.TransactionClient) => Promise<void>): Barrier {
    let signalReady!: () => void;
    let doRelease!: () => void;
    const ready = new Promise<void>((resolve) => {
      signalReady = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      doRelease = resolve;
    });
    const done = prismaA.$transaction(
      async (tx) => {
        await hold(tx);
        signalReady();
        await gate;
      },
      { timeout: 60_000, maxWait: 60_000 },
    );
    return { ready, release: () => doRelease(), done };
  }

  function holdMemberAdvisoryLock(memberId: string): Barrier {
    return holdInOwnTransaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${memberId}))::text AS locked`;
    });
  }

  function holdMemberRowLock(memberId: string): Barrier {
    return holdInOwnTransaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Member" WHERE "id" = ${memberId} FOR UPDATE`;
    });
  }

  /** 等被测事务进入锁等待;它若直接跑完也放行(那是另一条合法交错,由结果断言兜底)。 */
  async function untilParkedOrSettled(
    pending: Promise<unknown>,
    countWaiters: () => Promise<number>,
    threshold: number,
  ): Promise<number> {
    let settled = false;
    const mark = (): void => {
      settled = true;
    };
    pending.then(mark, mark);
    const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
    let observed = 0;
    while (Date.now() < deadline) {
      if (settled) return observed;
      observed = await countWaiters();
      if (observed >= threshold) return observed;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return observed;
  }

  function passedGates(codes: readonly string[]): Prisma.InputJsonValue {
    const nowIso = new Date().toISOString();
    return Object.fromEntries(
      codes.map((gate) => [
        gate,
        { at: nowIso, by: adminUserId, passed: true, completionDate: nowIso },
      ]),
    );
  }

  async function makeCycle(): Promise<string> {
    seq += 1;
    const cycle = await prismaA.teamJoinCycle.create({
      data: {
        year: CYCLE_YEAR,
        name: `M1 轮 ${seq}`,
        statusCode: 'closed',
        openedAt: new Date(),
      },
      select: { id: true },
    });
    return cycle.id;
  }

  async function makeMember(): Promise<string> {
    seq += 1;
    const member = await prismaA.member.create({
      data: {
        memberNo: `M1L${String(seq).padStart(3, '0')}`,
        ...memberIdentityData(`锁序${seq}`),
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    return member.id;
  }

  async function seedContribution(
    memberId: string,
    points: string,
    date: Date,
    status: 'committed' | 'preparing' = 'committed',
  ) {
    const activity = await prismaA.activity.create({
      data: {
        title: 'M1 contribution activity',
        activityTypeCode: 'm1-act',
        organizationId,
        startAt: date,
        endAt: new Date(date.getTime() + 3_600_000),
        location: '深圳',
        statusCode: 'completed',
      },
    });
    return seedParticipationLedger(prismaA, {
      activityId: activity.id,
      actorUserId: submitterUserId,
      status,
      rows: [{ memberId, date, points }],
    });
  }

  async function createApplication(
    cycleId: string,
    memberId: string,
    statusCode: string,
    gates: readonly string[],
  ): Promise<string> {
    const row = await prismaA.teamJoinApplication.create({
      data: {
        cycleId,
        memberId,
        statusCode,
        targetOrganizationIds: [],
        gateMarks: passedGates(gates),
      },
      select: { id: true },
    });
    return row.id;
  }

  async function readApplication(
    id: string,
  ): Promise<{ statusCode: string; eliminationStage: string | null }> {
    return prismaA.teamJoinApplication.findUniqueOrThrow({
      where: { id },
      select: { statusCode: true, eliminationStage: true },
    });
  }

  /**
   * §DoD 全库不变量:任何 `approved` 申请,其队员在该轮 cutoff 前的封顶贡献值都必须 ≥5。
   * 这正是 evaluate × 账本冲正 那条 write skew 的落地形态 —— 它留下的行光看状态是合法的,
   * 只有把状态和贡献值放在一起算才看得出来。
   */
  async function assertEveryApprovedApplicationSatisfiesContribution(): Promise<void> {
    const approved = await prismaA.teamJoinApplication.findMany({
      where: { deletedAt: null, statusCode: 'approved' },
      select: { id: true, memberId: true, cycle: { select: { year: true } } },
    });
    const offenders: string[] = [];
    for (const row of approved) {
      const contribution = await computeContribution(
        prismaA,
        row.memberId,
        row.cycle.year,
        appA.get(ActivityWorkflowGate),
        LedgerQueryService,
      );
      if (!contribution.satisfied) {
        offenders.push(
          `${row.id} (member=${row.memberId}, points=${contribution.points.toString()})`,
        );
      }
    }
    expect(offenders).toEqual([]);
  }

  beforeAll(async () => {
    appA = await createTestApp();
    appB = await createTestApp();
    await resetDb(appA);
    prismaA = appA.get(PrismaService);
    prismaB = appB.get(PrismaService);
    applicationsB = appB.get(TeamJoinApplicationsService);
    enrollmentA = appA.get(TeamJoinEnrollmentService);

    const submitter = await prismaA.user.create({
      data: {
        username: 'm1-submitter',
        passwordHash: TEST_PASSWORD_HASH,
        role: Role.ADMIN,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    submitterUserId = submitter.id;
    const adminRow = await prismaA.user.create({
      data: {
        username: 'm1-super-admin',
        passwordHash: TEST_PASSWORD_HASH,
        role: Role.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
      select: { id: true, username: true },
    });
    adminUserId = adminRow.id;
    admin = {
      id: adminRow.id,
      username: adminRow.username,
      role: Role.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      memberId: null,
    };

    organizationId = (
      await prismaA.organization.create({
        data: { name: 'M1 Org', nodeTypeCode: 'm1-node', status: 'ACTIVE' },
        select: { id: true },
      })
    ).id;
    // final join 写 gradeCode='level-1',依赖 member_grade 字典(resetDb 已 truncate)。
    const gradeType = await prismaA.dictType.create({
      data: { code: 'member_grade', label: '队员级别' },
      select: { id: true },
    });
    await prismaA.dictItem.create({
      data: { typeId: gradeType.id, code: 'level-1', label: '级别 1' },
    });
  });

  afterAll(async () => {
    await Promise.all([appA.close(), appB.close()]);
  });

  it('两个 app 确实是两条独立连接(否则下面的锁等待全是自欺)', async () => {
    expect(prismaA).not.toBe(prismaB);
    const [[a], [b]] = await Promise.all([
      prismaA.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
      prismaB.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
    ]);
    expect(a?.pid).not.toBe(b?.pid);
  });

  it(
    '① 结构位:evaluate 必须在 member 线性化键内读贡献聚合(键被占住时它得等)',
    async () => {
      const memberId = await makeMember();
      const cycleId = await makeCycle();
      await seedContribution(memberId, '3.00', DAY_A);
      await seedContribution(memberId, '2.00', DAY_B);
      const applicationId = await createApplication(
        cycleId,
        memberId,
        'pending_evaluation',
        GENERAL_GATES,
      );

      const barrier = holdMemberAdvisoryLock(memberId);
      await barrier.ready;

      const evaluating = applicationsB.evaluate(
        applicationId,
        { approved: true },
        admin,
        META,
        new Date(),
      );
      evaluating.catch(() => undefined);

      // 修复前:evaluate 从不碰 member 维度的共同键 —— 这里等不到任何 advisory waiter,直接红。
      let observed = 0;
      try {
        observed = await untilParkedOrSettled(evaluating, countAdvisoryWaiters, 1);
      } finally {
        barrier.release();
        await barrier.done;
      }
      await evaluating;
      expect(observed).toBeGreaterThanOrEqual(1);
      expect((await readApplication(applicationId)).statusCode).toBe('approved');
    },
    CASE_TIMEOUT_MS,
  );

  it(
    '② 结构位:markGate 必须在 member 线性化键内读贡献聚合(键被占住时它得等)',
    async () => {
      const memberId = await makeMember();
      const cycleId = await makeCycle();
      await seedContribution(memberId, '3.00', DAY_A);
      await seedContribution(memberId, '2.00', DAY_B);
      const applicationId = await createApplication(
        cycleId,
        memberId,
        'joining',
        GENERAL_GATES.slice(0, GENERAL_GATES.length - 1),
      );

      const barrier = holdMemberAdvisoryLock(memberId);
      await barrier.ready;

      const marking = applicationsB.markGate(
        applicationId,
        { gateCode: LAST_GATE, passed: true, completionDate: new Date().toISOString() },
        admin,
        META,
        new Date(),
      );
      marking.catch(() => undefined);

      let observed = 0;
      try {
        observed = await untilParkedOrSettled(marking, countAdvisoryWaiters, 1);
      } finally {
        barrier.release();
        await barrier.done;
      }
      await marking;
      expect(observed).toBeGreaterThanOrEqual(1);
      // 8 门槛齐 + 贡献值 5 ⇒ 自动推进。
      expect((await readApplication(applicationId)).statusCode).toBe('pending_evaluation');
    },
    CASE_TIMEOUT_MS,
  );

  it(
    '③ 行为位:evaluate(true) × 账本冲正 —— 不得留下 approved 却欠贡献的申请',
    async () => {
      const memberId = await makeMember();
      const cycleId = await makeCycle();
      await seedContribution(memberId, '3.00', DAY_A);
      const priorBatch = await seedContribution(memberId, '2.00', DAY_B);
      const applicationId = await createApplication(
        cycleId,
        memberId,
        'pending_evaluation',
        GENERAL_GATES,
      );
      // 前提自证:此刻确实满足 5 分,否则下面证明的是一个不成立的前提。
      expect(
        (
          await computeContribution(
            prismaA,
            memberId,
            CYCLE_YEAR,
            appA.get(ActivityWorkflowGate),
            LedgerQueryService,
          )
        ).points.toString(),
      ).toBe('5');

      const original = await prismaA.participationLedgerEntry.findFirstOrThrow({
        where: { postingBatchId: priorBatch.id, entryTypeCode: 'contribution_credit' },
      });
      const barrier = holdInOwnTransaction(async (tx) => {
        await lockMembersForWrite(tx, [memberId]);
        await tx.participationLedgerEntry.create({
          data: {
            postingBatchId: priorBatch.id,
            entryKey: original.entryKey + ':reversal',
            operationKey: original.operationKey + ':reversal',
            memberId,
            activityId: original.activityId,
            sessionId: original.sessionId,
            participationIdentityId: original.participationIdentityId,
            resultRevisionId: original.resultRevisionId,
            ledgerDate: original.ledgerDate,
            entryTypeCode: 'contribution_reversal',
            serviceHoursDelta: 0,
            recognizedPointsDelta: original.recognizedPointsDelta.negated(),
            creditedPointsDelta: original.creditedPointsDelta.negated(),
            cappedOutPointsDelta: original.cappedOutPointsDelta.negated(),
            reversesEntryId: original.id,
          },
        });
      });
      await Promise.race([barrier.ready, barrier.done]);

      const evaluating = applicationsB.evaluate(
        applicationId,
        { approved: true },
        admin,
        META,
        new Date(),
      );
      evaluating.catch(() => undefined);
      try {
        expect(
          await untilParkedOrSettled(evaluating, countAdvisoryWaiters, 1),
        ).toBeGreaterThanOrEqual(1);
      } finally {
        barrier.release();
        await barrier.done;
      }
      const [evaluateResult] = await Promise.allSettled([evaluating]);

      // 撤回后总分 3 < 5。修复前 evaluate 基于「撤回尚未提交」的快照通过,留下 approved 欠贡献行。
      expect(
        (
          await computeContribution(
            prismaA,
            memberId,
            CYCLE_YEAR,
            appA.get(ActivityWorkflowGate),
            LedgerQueryService,
          )
        ).points.toString(),
      ).toBe('3');
      expect(evaluateResult.status).toBe('rejected');
      const reason = evaluateResult.status === 'rejected' ? evaluateResult.reason : undefined;
      expect(reason).toBeInstanceOf(BizException);
      expect((reason as BizException).biz).toBe(BizCode.TEAM_JOIN_APPLICATION_WRONG_STATE);
      expect((await readApplication(applicationId)).statusCode).toBe('pending_evaluation');
      await assertEveryApprovedApplicationSatisfiesContribution();
    },
    CASE_TIMEOUT_MS,
  );

  it(
    '④ 行为位:markGate(末次) × 批次入账 —— 门槛齐且分够时不得把行按回 joining',
    async () => {
      const memberId = await makeMember();
      const cycleId = await makeCycle();
      await seedContribution(memberId, '3.00', DAY_A);
      await seedContribution(memberId, '1.00', DAY_B);
      const pendingBatch = await seedContribution(memberId, '1.00', DAY_C, 'preparing');
      const applicationId = await createApplication(
        cycleId,
        memberId,
        'joining',
        GENERAL_GATES.slice(0, GENERAL_GATES.length - 1),
      );
      expect(
        (
          await computeContribution(
            prismaA,
            memberId,
            CYCLE_YEAR,
            appA.get(ActivityWorkflowGate),
            LedgerQueryService,
          )
        ).points.toString(),
      ).toBe('4');

      const barrier = holdInOwnTransaction(async (tx) => {
        await lockMembersForWrite(tx, [memberId]);
        await tx.ledgerPostingBatch.update({
          where: { id: pendingBatch.id },
          data: {
            statusCode: 'committed',
            committedAt: new Date(),
            committedByUserId: adminUserId,
          },
        });
      });
      await Promise.race([barrier.ready, barrier.done]);

      const marking = applicationsB.markGate(
        applicationId,
        { gateCode: LAST_GATE, passed: true, completionDate: new Date().toISOString() },
        admin,
        META,
        new Date(),
      );
      marking.catch(() => undefined);
      try {
        expect(await untilParkedOrSettled(marking, countAdvisoryWaiters, 1)).toBeGreaterThanOrEqual(
          1,
        );
      } finally {
        barrier.release();
        await barrier.done;
      }
      await marking;

      expect(
        (
          await computeContribution(
            prismaA,
            memberId,
            CYCLE_YEAR,
            appA.get(ActivityWorkflowGate),
            LedgerQueryService,
          )
        ).points.toString(),
      ).toBe('5');
      // 修复前:markGate 读到尚未提交的 4 分 → nextStatus=joining,门槛全齐却卡住。
      expect((await readApplication(applicationId)).statusCode).toBe('pending_evaluation');
    },
    CASE_TIMEOUT_MS,
  );

  it.each([
    ['markGate', 'markGate'],
    ['evaluate', 'evaluate'],
  ])(
    '⑤ 死锁位:final join 持键争同人 sibling 行锁时,%s 必须也是 member-first(反序即 40P01)',
    async (_label, entry) => {
      const memberId = await makeMember();
      const targetOrg = (
        await prismaA.organization.create({
          data: {
            name: `M1 目标部门 ${memberId.slice(0, 6)}`,
            nodeTypeCode: 'm1-node',
            status: 'ACTIVE',
          },
          select: { id: true },
        })
      ).id;
      await seedContribution(memberId, '3.00', DAY_A);
      await seedContribution(memberId, '2.00', DAY_B);

      const joinCycleId = await makeCycle();
      const approvedId = await prismaA.teamJoinApplication
        .create({
          data: {
            cycleId: joinCycleId,
            memberId,
            statusCode: 'approved',
            targetOrganizationIds: [targetOrg],
            gateMarks: passedGates(GENERAL_GATES),
            evaluatedByUserId: adminUserId,
            evaluatedAt: new Date(),
          },
          select: { id: true },
        })
        .then((row) => row.id);
      // 同一队员名下的另一条 live 申请 —— final join 步骤 9 会**反向**回来锁它。
      const siblingCycleId = await makeCycle();
      const siblingId = await createApplication(
        siblingCycleId,
        memberId,
        entry === 'evaluate' ? 'pending_evaluation' : 'joining',
        entry === 'evaluate' ? GENERAL_GATES : GENERAL_GATES.slice(0, GENERAL_GATES.length - 1),
      );

      // 占住 Member 行锁 = 把 final join 钉在「已持 member 键 + 已锁 approved 申请行、
      // 尚未走到步骤 9 的 sibling 行锁」的位置上。
      const barrier = holdMemberRowLock(memberId);
      await barrier.ready;
      const joining = enrollmentA.join(
        approvedId,
        { organizationId: targetOrg },
        admin,
        META,
        new Date(),
      );
      joining.catch(() => undefined);
      await untilParkedOrSettled(joining, countAnyLockWaiters, 1);

      // 反序实现会在这里先抢到 sibling 的行锁、再去等 member 键 → 与 join 互等 → 40P01。
      // member-first 实现则空手在键上排队,join 步骤 9 畅通无阻。
      const contending =
        entry === 'evaluate'
          ? applicationsB.evaluate(siblingId, { approved: false }, admin, META, new Date())
          : applicationsB.markGate(
              siblingId,
              { gateCode: LAST_GATE, passed: true, completionDate: new Date().toISOString() },
              admin,
              META,
              new Date(),
            );
      contending.catch(() => undefined);
      try {
        await untilParkedOrSettled(contending, countAnyLockWaiters, 2);
      } finally {
        barrier.release();
        await barrier.done;
      }
      const [joinResult, contendResult] = await Promise.allSettled([joining, contending]);

      for (const result of [joinResult, contendResult]) {
        if (result.status === 'rejected') {
          // 断言直接吃原始错误串:死锁时 diff 里能看见是哪一对锁,不必再复现一次。
          expect(String(result.reason)).not.toMatch(/40P01|deadlock detected/i);
        }
      }
      expect(joinResult.status).toBe('fulfilled');
      // sibling 被入队事实顶掉(B-F5 级联),此后任何门槛写入都必须 28240。
      expect(contendResult.status).toBe('rejected');
      const contendReason = contendResult.status === 'rejected' ? contendResult.reason : undefined;
      expect(contendReason).toBeInstanceOf(BizException);
      expect((contendReason as BizException).biz).toBe(BizCode.TEAM_JOIN_APPLICATION_WRONG_STATE);

      const sibling = await readApplication(siblingId);
      expect(sibling.statusCode).toBe('rejected');
      expect(sibling.eliminationStage).toBe('already-enrolled');
      expect(
        await prismaA.teamJoinApplication.count({
          where: { memberId, deletedAt: null, statusCode: { in: LIVE_APPLICATION_STATUSES } },
        }),
      ).toBe(0);
      await assertEveryApprovedApplicationSatisfiesContribution();
    },
    CASE_TIMEOUT_MS,
  );
});
