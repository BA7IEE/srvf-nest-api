import { postgresExec } from '../setup/test-postgres';
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import {
  ScratchCases,
  type ScratchScope,
  openScratchDatabaseSession,
  ScratchDropBusy,
  type ScratchLeaseSession,
} from '../helpers/scratch-database-lease';
import { assertConnectedTestDatabase, assertTestDatabaseUrl } from '../setup/test-db';
import { deriveWorkerTestDbName } from '../setup/worktree-db';

function lockCount(pid: number, granted: boolean): number {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('Invalid fixture backend identity');
  const value = execFileSync(
    'docker',
    [
      ...postgresExec('postgres', false),
      'psql',
      '--no-psqlrc',
      '-qtA',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `SELECT count(*) FROM pg_locks WHERE pid=${pid} AND locktype='advisory' AND granted=${granted}
     AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`,
    ],
    { encoding: 'utf8', stdio: 'pipe' },
  ).trim();
  if (!/^\d+$/.test(value)) throw new Error('Unable to read fixture lock state');
  return Number(value);
}

function sessionGone(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('Invalid fixture backend identity');
  const result = execFileSync(
    'docker',
    [
      ...postgresExec('postgres', false),
      'psql',
      '--no-psqlrc',
      '-qtA',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `SELECT NOT EXISTS(SELECT FROM pg_stat_activity WHERE pid=${pid})
      AND NOT EXISTS(SELECT FROM pg_locks WHERE pid=${pid})`,
    ],
    { encoding: 'utf8', stdio: 'pipe' },
  ).trim();
  if (result !== 't' && result !== 'f') throw new Error('Unknown fixture session state');
  return result === 't';
}

async function until(predicate: () => boolean, scope?: ScratchScope): Promise<void> {
  const deadline = performance.now() + 5000;
  for (;;) {
    scope?.check();
    if (performance.now() >= deadline) throw new Error('Fixture lock barrier timed out');
    const ready = predicate();
    scope?.check();
    if (performance.now() >= deadline) throw new Error('Fixture lock barrier timed out');
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function dropWithBoundedEvidence(
  scope: ScratchScope,
  session: ScratchLeaseSession,
): Promise<void> {
  let complete = false;
  const drop = scope
    .step(() => session.dropDatabase())
    .finally(() => {
      complete = true;
    });
  void drop.catch(() => undefined);
  for (const delay of [100, 1000]) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (complete) break;
    scope.check();
    const pid = session.backendPid!;
    const value = execFileSync(
      'docker',
      [
        ...postgresExec('postgres', false),
        'psql',
        '--no-psqlrc',
        '-qtA',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `SELECT state || '|' || coalesce(wait_event_type,'') || '|' || coalesce(wait_event,'')
       FROM pg_stat_activity WHERE pid=${pid} AND datname=current_database()`,
      ],
      { encoding: 'utf8', stdio: 'pipe' },
    ).trim();
    const allowed = /^[a-z ]*\|[A-Za-z]*\|[A-Za-z0-9]*$/;
    console.info(
      '[scratch-drop-wait] ' +
        JSON.stringify({
          sample: delay,
          state: allowed.test(value) ? value : 'unknown',
        }),
    );
  }
  await drop;
}

function open(scope: ScratchScope): ScratchLeaseSession {
  const session = openScratchDatabaseSession(scope);
  scope.defer(async () => {
    await session.release();
    const pid = session.backendPid;
    if (!pid) throw new Error('Missing scratch session identity');
    await until(() => sessionGone(pid));
  });
  return session;
}

async function acquire(scope: ScratchScope) {
  const session = open(scope);
  await scope.step(() => session.acquire(5000));
  return session;
}

describe('scratch database physical-process isolation', () => {
  const target = deriveWorkerTestDbName(98);
  const cases = new ScratchCases();
  beforeEach(() => cases.start());
  afterEach(() =>
    cases.finish(async (scope) => {
      const cleanup = await acquire(scope);
      await scope.step(() => cleanup.dropDatabase());
      await scope.step(() => cleanup.release());
      await until(() => sessionGone(cleanup.backendPid!), scope);
    }),
  );

  it('two maintenance processes serialize the full w98 lifecycle; the waiter sends no DROP', () =>
    cases.run(async (scope) => {
      let phase = 'holder_acquire';
      const holder = await acquire(scope);
      phase = 'holder_drop';
      await scope.step(() => holder.dropDatabase());
      phase = 'holder_create';
      await scope.step(() => holder.createDatabase());
      phase = 'contender_connect';
      const contender = open(scope);
      let acquired = false;
      const waiting = scope
        .step(() => contender.acquire(5000))
        .then(() => {
          scope.check();
          acquired = true;
        });
      void waiting.catch(() => undefined);
      try {
        await until(() => contender.backendPid !== undefined, scope);
        phase = 'waiter_lock_barrier';
        await until(() => lockCount(contender.backendPid!, false) === 1, scope);
        expect(lockCount(holder.backendPid!, true)).toBe(1);
        expect(acquired).toBe(false);
        await scope.step(() =>
          expect(contender.dropDatabase()).rejects.toThrow('operation refused'),
        );
        phase = 'holder_release';
        const holderPid = holder.backendPid!;
        await scope.step(() => holder.release());
        await until(() => sessionGone(holderPid), scope);
        phase = 'contender_acquire';
        await scope.step(() => waiting);
        expect(acquired).toBe(true);
        expect(lockCount(contender.backendPid!, true)).toBe(1);
        phase = 'contender_drop';
        await dropWithBoundedEvidence(scope, contender);
        phase = 'contender_create';
        await scope.step(() => contender.createDatabase());
      } catch (error) {
        console.info('[scratch-isolation-stage] ' + JSON.stringify({ phase, acquired }));
        throw error;
      }
    }));

  it('ordinary DROP refuses a live foreign connection without killing it', () =>
    cases.run(async (scope) => {
      const holder = await acquire(scope);
      await scope.step(() => holder.dropDatabase());
      await scope.step(() => holder.createDatabase());
      assertTestDatabaseUrl(process.env.DATABASE_URL);
      const url = new URL(process.env.DATABASE_URL!);
      url.pathname = '/' + target;
      scope.check();
      const active = new PrismaClient({ datasources: { db: { url: url.toString() } } });
      const client: { pid?: number; pending?: Promise<unknown> } = {};
      // Let the current client operation settle before normal disposal. The
      // scope's bounded drain fails closed if that operation never completes.
      function clientStep<T>(work: () => Promise<T>): Promise<T> {
        return scope.step(() => {
          const operation = Promise.resolve(work());
          client.pending = operation;
          return operation;
        });
      }
      scope.defer(async () => {
        if (client.pending) await Promise.allSettled([client.pending]);
        await active.$disconnect();
        const pid = client.pid;
        if (pid === undefined) throw new Error('Missing scratch client identity');
        await until(() => sessionGone(pid));
      });
      await clientStep(() => active.$connect());
      await clientStep(() => assertConnectedTestDatabase(active, target));
      const before = await clientStep(
        () => active.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
      );
      expect(before).toHaveLength(1);
      scope.check();
      client.pid = before[0].pid;
      expect(lockCount(holder.backendPid!, true)).toBe(1);
      scope.check();
      const refusal = holder.dropDatabase();
      await expect(refusal).rejects.toThrow('session ended');
      await scope.step(() => expect(refusal).rejects.toBeInstanceOf(ScratchDropBusy));
      await scope.step(() => holder.release());
      await until(() => sessionGone(holder.backendPid!), scope);
      const after = await clientStep(
        () => active.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
      );
      expect(after).toEqual(before);
      await clientStep(() =>
        expect(active.$queryRaw`SELECT 1 AS alive`).resolves.toEqual([{ alive: 1 }]),
      );
    }));

  it('a completed finite lock holder cannot send later lifecycle commands', () =>
    cases.run(async (scope) => {
      const holder = await acquire(scope);
      const pid = holder.backendPid!;
      expect(lockCount(pid, true)).toBe(1);
      await scope.step(() => holder.finishTask());
      await scope.step(() => expect(holder.createDatabase()).rejects.toThrow('lease lost'));
      await scope.step(() => expect(holder.dropDatabase()).rejects.toThrow('lease lost'));
      await until(() => lockCount(pid, true) === 0, scope);
      await until(() => sessionGone(pid), scope);
      const contender = await acquire(scope);
      expect(contender.backendPid).not.toBe(pid);
    }));
});
