import type { Prisma, PrismaClient } from '@prisma/client';
import { appendFileSync, mkdirSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { ActivityTimeSettlementService } from '../../src/modules/activities/activity-time-settlement.service';
import { projectD6Event } from './d6-ci-event';
import { assertTestDatabaseUrl } from '../setup/test-db';

export const evidenceDirectory = 'tmp/d6-receipt';

// Fixed fields only. A diagnostic I/O failure must never replace the business result.
function note(event: string, fields: Record<string, unknown> = {}) {
  try {
    const row = projectD6Event({ event, at: new Date().toISOString(), ...fields });
    if (!row) return;
    mkdirSync(evidenceDirectory, { recursive: true });
    appendFileSync(evidenceDirectory + '/events.jsonl', JSON.stringify(row) + '\n');
  } catch {
    console.info('D6 receipt evidence unavailable');
  }
}

type Receipt = (tx: Prisma.TransactionClient, ...args: unknown[]) => Promise<void>;

async function configure(tx: Prisma.TransactionClient): Promise<number | undefined> {
  // Only this connection, inside this transaction. Roll back a failed LOAD/SET
  // to its savepoint so an optional probe cannot poison the original INSERT.
  await tx.$executeRaw`SAVEPOINT d6_receipt_observer`;
  try {
    await tx.$executeRaw`LOAD 'auto_explain'`;
    const [row] = await tx.$queryRaw<{ pid: number; ready: boolean }[]>`
      SELECT pg_backend_pid() AS pid,
        set_config('auto_explain.log_parameter_max_length','0',true)='0'
        AND set_config('auto_explain.log_analyze','on',true)='on'
        AND set_config('auto_explain.log_buffers','on',true)='on'
        AND set_config('auto_explain.log_timing','on',true)='on'
        AND set_config('auto_explain.log_triggers','on',true)='on'
        AND set_config('auto_explain.log_nested_statements','on',true)='on'
        AND set_config('auto_explain.log_format','json',true)='json'
        AND set_config('auto_explain.log_level','log',true)='log'
        AND set_config('auto_explain.sample_rate','1',true)='1'
        AND set_config('auto_explain.log_min_duration','250ms',true)='250ms' AS ready`;
    if (!row?.ready) throw new Error('D6 setup');
    await tx.$executeRaw`RELEASE SAVEPOINT d6_receipt_observer`;
    return row.pid;
  } catch {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT d6_receipt_observer`;
    await tx.$executeRaw`RELEASE SAVEPOINT d6_receipt_observer`;
    return undefined;
  }
}

function sample(db: PrismaClient, pid: number) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let count = 0;
  const poll = async () => {
    try {
      const [row] = await db.$queryRaw<
        { type: string | null; wait: string | null; blockers: number[]; elapsedMs: number }[]
      >`
        SELECT wait_event_type AS type, wait_event AS wait, pg_blocking_pids(pid) AS blockers,
               (extract(epoch FROM clock_timestamp()-query_start)*1000)::float8 AS "elapsedMs"
        FROM pg_stat_activity
        WHERE pid=${pid} AND datname=current_database() AND state='active'
          AND query LIKE 'INSERT INTO "public"."ActivitySettlementTimeCommandReceipt" %'`;
      if (!stopped && row) note('wait', { pid, ...row });
    } catch {
      if (!stopped) note('sample-unavailable', { pid });
    }
    if (!stopped && ++count < 512) timer = setTimeout(() => void poll(), 250);
    if (count === 512) note('sample-limit', { pid });
  };
  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function observeD6Receipt(service: ActivityTimeSettlementService, db: PrismaClient) {
  assertTestDatabaseUrl(process.env.DATABASE_URL);
  // The original private method performs exactly one receipt INSERT.
  // Capture its actual transaction client; do not issue a second write to get a plan.
  const target = service as unknown as { receipt: Receipt };
  const original = target.receipt.bind(service);
  note('prepare');
  let reached = false;
  const spy = jest.spyOn(target, 'receipt').mockImplementation(async (tx, ...args) => {
    reached = true;
    let pid: number | undefined;
    try {
      pid = await configure(tx);
    } catch {
      /* Original call reports its own outcome. */
    }
    note('start', { pid: pid ?? null });
    const stop = pid ? sample(db, pid) : undefined;
    const start = performance.now();
    let outcome = 'error';
    try {
      await original(tx, ...args);
      outcome = 'ok';
    } finally {
      stop?.();
      note('end', { pid: pid ?? null, outcome, elapsedMs: performance.now() - start });
    }
  });
  return {
    restore(outcome: 'ok' | 'error') {
      spy.mockRestore();
      note('prepare-end', { reached, outcome });
    },
  };
}
