import { postgresExec } from '../setup/test-postgres';
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import {
  acquireScratchDatabaseLease,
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

async function until(predicate: () => boolean): Promise<void> {
  const deadline = performance.now() + 5000;
  for (;;) {
    if (performance.now() >= deadline) throw new Error('Fixture lock barrier timed out');
    const ready = predicate();
    if (performance.now() >= deadline) throw new Error('Fixture lock barrier timed out');
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function dropWithBoundedEvidence(session: ScratchLeaseSession): Promise<void> {
  let complete = false;
  const drop = session.dropDatabase().finally(() => {
    complete = true;
  });
  void drop.catch(() => undefined);
  for (const delay of [100, 1000]) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (complete) break;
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

describe('scratch database physical-process isolation', () => {
  let holder: ScratchLeaseSession | undefined;
  let contender: ScratchLeaseSession | undefined;
  let active: PrismaClient | undefined;
  const target = deriveWorkerTestDbName(98);

  // A timeout, lost client or failed assertion must not trigger another DROP.
  let mayStart = true;
  let completed = false;
  let activePid: number | undefined;
  beforeEach(() => {
    completed = false;
    if (!mayStart) throw new Error('Prior scratch lifecycle incomplete');
    mayStart = false;
  });
  afterEach(async () => {
    const allowCleanup = completed;
    const sessions = [holder, contender];
    // A failed receipt must not leave another finite maintenance input open.
    const receipts = await Promise.allSettled([
      active?.$disconnect(),
      contender?.release(),
      holder?.release(),
    ]);
    active = undefined;
    contender = undefined;
    holder = undefined;
    const failed = receipts.filter((receipt) => receipt.status === 'rejected');
    if (failed.length)
      throw new AggregateError(
        failed.map((receipt) => receipt.reason),
        'Scratch release incomplete',
      );
    if (!allowCleanup) return;
    const pid = activePid;
    if (pid !== undefined) await until(() => sessionGone(pid));
    activePid = undefined;
    for (const session of sessions) {
      if (!session) continue;
      const pid = session.backendPid;
      if (!pid) throw new Error('Missing scratch session identity');
      await until(() => sessionGone(pid));
    }
    // Cleanup is itself fenced by a newly acquired live session, never FORCE.
    const cleanup = await acquireScratchDatabaseLease(5000);
    try {
      await cleanup.dropDatabase();
    } finally {
      await cleanup.release();
    }
    await until(() => sessionGone(cleanup.backendPid!));
    mayStart = true;
  });

  it('two maintenance processes serialize the full w98 lifecycle; the waiter sends no DROP', async () => {
    let phase = 'holder_acquire';
    holder = await acquireScratchDatabaseLease(5000);
    phase = 'holder_drop';
    await holder.dropDatabase();
    phase = 'holder_create';
    await holder.createDatabase();
    phase = 'contender_connect';
    contender = openScratchDatabaseSession();
    let acquired = false;
    const waiting = contender.acquire(5000).then(() => {
      acquired = true;
    });
    void waiting.catch(() => undefined);
    try {
      await until(() => contender?.backendPid !== undefined);
      phase = 'waiter_lock_barrier';
      await until(() => lockCount(contender!.backendPid!, false) === 1);
      expect(lockCount(holder.backendPid!, true)).toBe(1);
      expect(acquired).toBe(false);
      await expect(contender.dropDatabase()).rejects.toThrow('operation refused');
      phase = 'holder_release';
      const holderPid = holder.backendPid!;
      await holder.release();
      await until(() => sessionGone(holderPid));
      holder = undefined;
      phase = 'contender_acquire';
      await waiting;
      expect(acquired).toBe(true);
      expect(lockCount(contender.backendPid!, true)).toBe(1);
      phase = 'contender_drop';
      await dropWithBoundedEvidence(contender);
      phase = 'contender_create';
      await contender.createDatabase();
      completed = true;
    } catch (error) {
      console.info('[scratch-isolation-stage] ' + JSON.stringify({ phase, acquired }));
      throw error;
    } finally {
      if (!acquired) await contender.release();
      await waiting.catch(() => undefined);
    }
  });

  it('ordinary DROP refuses a live foreign connection without killing it', async () => {
    holder = await acquireScratchDatabaseLease(5000);
    await holder.dropDatabase();
    await holder.createDatabase();
    assertTestDatabaseUrl(process.env.DATABASE_URL);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = '/' + target;
    active = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    await active.$connect();
    await assertConnectedTestDatabase(active, target);
    const before = await active.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    expect(before).toHaveLength(1);
    activePid = before[0].pid;
    expect(lockCount(holder.backendPid!, true)).toBe(1);
    const refusal = holder.dropDatabase();
    await expect(refusal).rejects.toThrow('session ended');
    await expect(refusal).rejects.toBeInstanceOf(ScratchDropBusy);
    await holder.release();
    await until(() => sessionGone(holder!.backendPid!));
    const after = await active.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    expect(after).toEqual(before);
    await expect(active.$queryRaw`SELECT 1 AS alive`).resolves.toEqual([{ alive: 1 }]);
    completed = true;
  });

  it('a completed finite lock holder cannot send later lifecycle commands', async () => {
    holder = await acquireScratchDatabaseLease(5000);
    const pid = holder.backendPid!;
    expect(lockCount(pid, true)).toBe(1);
    await holder.finishTask();
    await expect(holder.createDatabase()).rejects.toThrow('lease lost');
    await expect(holder.dropDatabase()).rejects.toThrow('lease lost');
    await until(() => lockCount(pid, true) === 0);
    await until(() => sessionGone(pid));
    contender = await acquireScratchDatabaseLease(5000);
    expect(contender.backendPid).not.toBe(pid);
    completed = true;
  });
});
