import { postgresExec } from '../setup/test-postgres';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  assertDroppableTestDbName,
  assertLocalPostgresServer,
  dropWorkerDatabase,
} from '../setup/test-db';
import { assertNamedTestDatabaseScope } from '../setup/test-run-scope';
import {
  deriveTestDbName,
  deriveTemplateTestDbName,
  deriveWorkerTestDbName,
} from '../setup/worktree-db';

// Keep the existing instance-wide D3 key: its four fixture roles are instance-wide too.
const W98_LEASE_KEY = 'SRVF:test:D3:app_test_w98';

export class ScratchDropBusy extends Error {
  constructor() {
    super('Scratch maintenance session ended: DROP refused (55006)');
  }
}

// psql ON_ERROR_STOP exits 3 on a script error. Require exactly one SQLSTATE,
// after stderr has drained. Never retain SQL, driver messages or fixture data.
export function scratchExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  diagnostic: string,
) {
  return code === 3 && signal === null && /^ERROR: +55006\r?\n?$/.test(diagnostic)
    ? 'busy'
    : 'lost';
}

export interface ScratchSessionTransport {
  send(this: void, value: string, beforeWrite: () => void): void;
  close(this: void): Promise<void>;
  stop(this: void): void;
  onData(listener: (value: string) => void): void;
  onClosed(listener: () => void): void;
}

type ScratchExit = 'busy' | 'lost' | 'clean';

export interface ScratchTaskTransport extends ScratchSessionTransport {
  finish(this: void, deadline: number, beforeWrite: () => void): Promise<string>;
  settle(this: void, pid: number | undefined, busy: boolean): Promise<void>;
  onClosed(listener: (reason?: ScratchExit) => void): void;
}

function supportsTask(transport: ScratchSessionTransport): transport is ScratchTaskTransport {
  return (
    'finish' in transport &&
    typeof transport.finish === 'function' &&
    'settle' in transport &&
    typeof transport.settle === 'function'
  );
}

// Jest stops waiting at 30s, but it does not cancel the callback. A phase
// owns its resources before the first await, and cannot revive after retirement.
export class ScratchScope {
  private open = true;
  private firstError?: Error;
  private readonly releases: Array<() => Promise<void>> = [];

  constructor(readonly deadline: number) {}

  get live(): boolean {
    return this.open && performance.now() < this.deadline;
  }

  check(): void {
    if (this.firstError) throw this.firstError;
    if (performance.now() >= this.deadline) {
      this.open = false;
      this.firstError = new Error('Scratch case timed out');
      throw this.firstError;
    }
    if (!this.open) throw new Error('Scratch case retired');
  }

  defer(release: () => Promise<void>): void {
    // A synchronous spawn may cross the deadline. Register the handle for
    // drainage even then, before any operation can use it.
    if (!this.open) throw new Error('Scratch case retired');
    this.releases.push(release);
  }

  async step<T>(work: () => Promise<T>): Promise<T> {
    this.check();
    try {
      const result = await work();
      this.check();
      return result;
    } catch (error) {
      this.open = false;
      this.firstError ??=
        error instanceof Error ? error : new Error('Scratch step failed', { cause: error });
      throw this.firstError;
    }
  }

  async run(work: (scope: ScratchScope) => Promise<void>): Promise<void> {
    this.check();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => {
            this.open = false;
            this.firstError ??= new Error('Scratch case timed out');
            reject(this.firstError);
          },
          Math.ceil(this.deadline - performance.now()),
        );
      });
      await Promise.race([this.step(() => work(this)), expired]);
      this.check();
    } finally {
      this.open = false;
      clearTimeout(timer);
    }
  }

  async drain(): Promise<void> {
    // Revoke synchronously even when afterEach overtakes the body. A fresh
    // bounded wait is only for natural exit proof; it grants no more writes.
    this.open = false;
    const deadline = performance.now() + 10000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Error('Scratch release timed out');
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeout), 10000);
      });
      const receipts = await Promise.race([
        Promise.allSettled(this.releases.map(async (release) => release())),
        limit,
      ]);
      if (performance.now() >= deadline) throw timeout;
      const failures = receipts.filter((r) => r.status === 'rejected');
      if (failures.length)
        throw new AggregateError(
          failures.map((r) => r.reason),
          'Scratch release incomplete',
        );
    } finally {
      clearTimeout(timer);
    }
  }
}

export class ScratchCases {
  private current?: { body: ScratchScope; started: boolean; completed: boolean; closing: boolean };

  start(): void {
    if (this.current) throw new Error('Prior scratch lifecycle incomplete');
    this.current = {
      body: new ScratchScope(performance.now() + 27000),
      started: false,
      completed: false,
      closing: false,
    };
  }

  async run(work: (scope: ScratchScope) => Promise<void>): Promise<void> {
    const owner = this.current;
    if (!owner || owner.started || owner.closing) throw new Error('Scratch case unavailable');
    owner.started = true;
    await owner.body.run(work);
    if (owner.closing || performance.now() >= owner.body.deadline)
      throw new Error('Scratch case timed out or retired');
    owner.completed = true;
  }

  async finish(cleanup: (scope: ScratchScope) => Promise<void>): Promise<void> {
    const owner = this.current;
    if (!owner || owner.closing) return;
    owner.closing = true;
    await owner.body.drain();
    if (!owner.completed) return;
    const phase = new ScratchScope(owner.body.deadline);
    try {
      await phase.run(cleanup);
    } catch (error) {
      try {
        await phase.drain();
      } catch (secondary) {
        throw new AggregateError([error, secondary], 'Scratch cleanup and release failed');
      }
      throw error;
    }
    await phase.drain();
    if (performance.now() >= phase.deadline || this.current !== owner)
      throw new Error('Scratch cleanup timed out');
    this.current = undefined;
  }
}

/** One maintenance backend owns both the advisory lock and every scratch lifecycle DDL. */
export class ScratchLeaseSession {
  private readonly marker = 'SRVF_LEASE_' + randomUUID().replaceAll('-', '');
  private sequence = 0;
  private closed = false;
  private cleanExit = false;
  private acquired = false;
  private busy = false;
  private releasing?: Promise<void>;
  private pid?: number;
  private buffer = '';
  private pending?: {
    deadline: number;
    drop: boolean;
    marker: string;
    rows: string[];
    resolve: (value: string) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  };

  constructor(
    private readonly transport: ScratchSessionTransport,
    private readonly scope?: ScratchScope,
  ) {
    scope?.defer(() => this.release());
    transport.onData((value) => this.receive(value));
    transport.onClosed((reason?: ScratchExit) => {
      this.cleanExit = !this.closed && reason === 'clean';
      const pending = this.pending;
      this.busy =
        !this.closed &&
        (this.scope?.live ?? true) &&
        reason === 'busy' &&
        pending?.drop === true &&
        performance.now() < pending.deadline;
      this.invalidate(this.busy ? new ScratchDropBusy() : undefined);
    });
  }

  private invalidate(
    error = new Error('Scratch maintenance session ended: connection lost'),
  ): void {
    this.closed = true;
    this.acquired = false;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(
        performance.now() >= this.pending.deadline
          ? new Error('Scratch maintenance session ended: timed out')
          : error,
      );
      this.pending = undefined;
    }
  }

  private receive(value: string): void {
    if (this.closed) return;
    this.buffer += value;
    if (this.buffer.length > 16_384) {
      this.invalidate();
      this.transport.stop();
      return;
    }
    let end: number;
    while ((end = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, end).replace(/\r$/, '');
      this.buffer = this.buffer.slice(end + 1);
      const pending = this.pending;
      if (!pending) continue;
      if (performance.now() >= pending.deadline || (this.scope && !this.scope.live)) {
        this.invalidate();
        this.transport.stop();
        return;
      }
      if (line === pending.marker) {
        clearTimeout(pending.timer);
        this.pending = undefined;
        pending.resolve(pending.rows.filter(Boolean).join('\n'));
      } else {
        pending.rows.push(line);
      }
    }
  }

  private execute(sql: string, timeoutMs = 30_000): Promise<string> {
    if (this.closed || this.releasing)
      return Promise.reject(new Error('Scratch lease session is no longer live'));
    if (this.pending)
      return Promise.reject(new Error('Concurrent scratch lifecycle operation refused'));
    this.scope?.check();
    return new Promise((resolve, reject) => {
      const deadline = Math.min(performance.now() + timeoutMs, this.scope?.deadline ?? Infinity);
      const marker = this.marker + '_' + ++this.sequence;
      const timer = setTimeout(
        () => {
          this.invalidate(new Error('Scratch maintenance session ended: timed out'));
          this.transport.stop();
        },
        Math.ceil(deadline - performance.now()),
      );
      this.pending = {
        deadline,
        drop: sql.startsWith('DROP DATABASE '),
        marker,
        rows: [],
        resolve,
        reject,
        timer,
      };
      try {
        const ddl = /^(CREATE|DROP) DATABASE /.test(sql);
        const beforeWrite = () => {
          this.scope?.check();
          if (
            this.closed ||
            this.releasing ||
            (ddl && !this.acquired) ||
            this.pending?.marker !== marker ||
            performance.now() >= deadline
          )
            throw new Error('Scratch request no longer writable');
        };
        this.transport.send(sql + '\n\\echo ' + marker + '\n', beforeWrite);
      } catch {
        this.invalidate();
        this.transport.stop();
      }
    });
  }

  async acquire(timeoutMs: number): Promise<void> {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 110_000) {
      throw new Error('Invalid scratch lease acquisition budget');
    }
    const identity = await this.execute(
      "SELECT current_database() || '|' || coalesce(host(inet_server_addr()), '');",
    );
    if (identity !== 'postgres|') {
      this.invalidate();
      this.transport.stop();
      throw new Error('Scratch maintenance connection identity mismatch');
    }
    const pid = Number(await this.execute('SELECT pg_backend_pid();'));
    if (!Number.isInteger(pid) || pid <= 0) {
      this.invalidate();
      this.transport.stop();
      throw new Error('Scratch maintenance backend identity unavailable');
    }
    this.pid = pid;
    await this.execute(
      `SET statement_timeout = '${timeoutMs}ms';\n` +
        `SELECT pg_advisory_lock(hashtextextended('${W98_LEASE_KEY}', 0));`,
      timeoutMs,
    );
    // Lifecycle DDL may wait for PostgreSQL's checkpoint. This is a bounded
    // maintenance session, not an application transaction; existing hook budgets remain unchanged.
    // DROP IF EXISTS on the initially absent w98 emits NOTICE. Suppress only
    // informational output at source; never strip lines from an error transcript.
    await this.execute('SET statement_timeout = 30000;\nSET client_min_messages = warning;');
    this.scope?.check();
    if (this.closed || this.releasing) throw new Error('Scratch lease lost during acquisition');
    this.acquired = true;
  }

  assertHeld(): void {
    this.scope?.check();
    if (!this.acquired || this.closed) throw new Error('Scratch lease lost; operation refused');
  }

  get backendPid(): number | undefined {
    return this.pid;
  }

  private taskTransport(): ScratchTaskTransport {
    this.assertHeld();
    if (!supportsTask(this.transport)) {
      this.acquired = false;
      throw new Error('Scratch read-only transport cannot run lifecycle operations');
    }
    return this.transport;
  }

  async finishTask(): Promise<void> {
    const task = this.taskTransport();
    this.acquired = false;
    if (this.pending || !this.pid || this.buffer) {
      this.invalidate();
      this.transport.stop();
      throw new Error('Scratch task not idle');
    }
    const deadline = Math.min(performance.now() + 5000, this.scope?.deadline ?? Infinity);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Scratch task exit timed out')),
          Math.ceil(deadline - performance.now()),
        );
      });
      const proof = await Promise.race([task.finish(deadline, () => this.scope?.check()), timeout]);
      this.scope?.check();
      if (performance.now() >= deadline) throw new Error('Scratch task exit timed out');
      if (!this.closed || !this.cleanExit || proof !== String(this.pid))
        throw new Error('Scratch task exit or lock proof missing');
      await Promise.race([this.release(), timeout]);
      this.scope?.check();
      if (performance.now() >= deadline) throw new Error('Scratch task exit timed out');
    } finally {
      clearTimeout(timer);
      this.invalidate();
    }
  }

  private target(): string {
    this.taskTransport();
    const name = deriveWorkerTestDbName(98);
    assertDroppableTestDbName(name);
    assertNamedTestDatabaseScope([name]);
    return name;
  }

  async dropDatabase(): Promise<void> {
    const name = this.target();
    // This same backend still holds the lock. Normal DROP closes the connection-count race
    // without terminating another process, including a holder surviving a lost lease child.
    await this.execute(`DROP DATABASE IF EXISTS "${name}";`);
  }

  async createDatabase(): Promise<void> {
    const name = this.target();
    await this.execute(`CREATE DATABASE "${name}";`);
  }

  async cloneDatabase(): Promise<void> {
    const name = this.target();
    const template = deriveTemplateTestDbName();
    assertDroppableTestDbName(template);
    assertNamedTestDatabaseScope([name, template]);
    await this.execute(`CREATE DATABASE "${name}" TEMPLATE "${template}";`);
  }

  release(): Promise<void> {
    return (this.releasing ??= this.drain());
  }

  private async drain(): Promise<void> {
    this.acquired = false;
    if (this.pending) {
      this.invalidate();
      this.transport.stop();
    }
    try {
      if (!this.closed) await this.transport.close();
      // A fenced protocol is not evidence of process exit. Even a late lock
      // acquisition must drain its finite input and disappear from PostgreSQL.
      if (supportsTask(this.transport)) await this.transport.settle(this.pid, this.busy);
    } finally {
      this.invalidate();
    }
  }
}

type ScratchProcess = Pick<
  ChildProcessWithoutNullStreams,
  'stdin' | 'stdout' | 'stderr' | 'pid' | 'exitCode' | 'signalCode' | 'killed'
> &
  Pick<EventEmitter, 'once'>;

async function sessionGone(pid: number, original: string[]): Promise<boolean> {
  const args = postgresExec('postgres', false);
  if (JSON.stringify(args) !== JSON.stringify(original.filter((arg) => arg !== '-i')))
    throw new Error('Scratch maintenance target changed');
  const probe = spawn(
    'docker',
    [
      ...args,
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
      'SET statement_timeout = 3000; SELECT NOT EXISTS(SELECT FROM pg_stat_activity WHERE pid=' +
        pid +
        ') AND NOT EXISTS(SELECT FROM pg_locks WHERE pid=' +
        pid +
        ');',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return new Promise<boolean>((resolve, reject) => {
    let result = '';
    let failed = false;
    probe.stdout.on('data', (chunk: Buffer) => {
      result = result.length + chunk.length > 4 ? 'invalid' : result + chunk.toString();
    });
    const fail = () => {
      failed = true;
    };
    probe.stderr.on('data', fail);
    probe.stderr.once('error', fail);
    probe.stdout.once('error', fail);
    probe.once('error', fail);
    probe.once('close', (code, signal) => {
      if (failed || code !== 0 || signal !== null || !/^[tf]\r?\n$/.test(result))
        reject(new Error('Scratch release probe failed'));
      else resolve(result.startsWith('t'));
    });
  });
}

function openScratchMaintenanceSession(
  database: string,
  scope?: ScratchScope,
): ScratchLeaseSession {
  scope?.check();
  assertDroppableTestDbName(database);
  assertNamedTestDatabaseScope([database]);
  assertLocalPostgresServer();
  const original = postgresExec('postgres');
  scope?.check();
  const child = spawn(
    'docker',
    [
      ...original,
      'psql',
      '--no-psqlrc',
      '-qtA',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'VERBOSITY=sqlstate',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  return new ScratchLeaseSession(
    scratchProcessTransport(child, assertLocalPostgresServer, (pid) => sessionGone(pid, original)),
    scope,
  );
}

export function scratchProcessTransport(
  child: ScratchProcess,
  verifyServer: () => void,
  gone: (pid: number) => boolean | Promise<boolean>,
): ScratchTaskTransport {
  let diagnostic = '';
  child.stderr.on('data', (chunk: Buffer) => {
    diagnostic = diagnostic.length + chunk.length > 64 ? 'invalid' : diagnostic + chunk.toString();
  });
  let fenced = false;
  let failed = false;
  const writable = () =>
    !fenced &&
    child.pid !== undefined &&
    child.exitCode === null &&
    child.signalCode === null &&
    !child.killed &&
    child.stdin.writable;
  const exited = new Promise<ScratchExit>((resolve) => {
    child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      fenced = true;
      const outcome = failed
        ? 'lost'
        : code === 0 && signal === null && !diagnostic
          ? 'clean'
          : scratchExit(code, signal, diagnostic);
      if (outcome === 'lost') {
        console.info('[scratch-psql-exit]', {
          code,
          signalled: signal !== null,
          streamError: failed,
          diagnostic: !diagnostic
            ? 'none'
            : /^ERROR: +[A-Z0-9]{5}\r?\n?$/.test(diagnostic)
              ? 'single state'
              : 'other',
        });
      }
      resolve(outcome);
    });
  });
  // No SQL, cancellation or signal on a failed request. EOF only bounds the
  // input: PostgreSQL finishes the already submitted statement under its timeout.
  const endInput = () => {
    fenced = true;
    if (child.stdin.writable && !child.stdin.writableEnded) child.stdin.end();
  };
  return {
    send: (value, beforeWrite) => {
      if (/^(CREATE|DROP) DATABASE /.test(value)) verifyServer();
      if (!writable()) throw new Error('Scratch maintenance process is not writable');
      beforeWrite();
      child.stdin.write(value);
    },
    stop: endInput,
    close: async () => {
      endInput();
    },
    finish: async (deadline, beforeWrite) => {
      if (!writable()) {
        endInput();
        throw new Error('Scratch task client unavailable');
      }
      fenced = true;
      let proof = '';
      child.stdout.on('data', (chunk: Buffer) => {
        proof = proof.length + chunk.length > 32 ? 'invalid' : proof + chunk.toString();
      });
      if (performance.now() >= deadline) {
        endInput();
        throw new Error('Scratch task exit timed out');
      }
      try {
        beforeWrite();
      } catch (error) {
        endInput();
        throw error;
      }
      child.stdin.end(
        "SELECT pg_backend_pid() WHERE EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND granted AND objsubid=1 AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND (classid::bigint << 32 | objid::bigint)=hashtextextended('" +
          W98_LEASE_KEY +
          "',0));\n",
      );
      if ((await exited) !== 'clean') throw new Error('Scratch task exit unconfirmed');
      return proof.trim();
    },
    onData: (listener) => {
      child.stdout.on('data', (value: Buffer) => listener(value.toString()));
    },
    onClosed: (listener) => {
      void exited.then(listener);
      const lost = () => {
        failed = true;
        endInput();
        listener('lost');
      };
      child.once('error', lost);
      child.stdin.once('error', lost);
      child.stdout.once('error', lost);
      child.stderr.once('error', lost);
    },
    settle: async (pid, busy) => {
      const deadline = performance.now() + 10_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Error('Scratch maintenance close timed out');
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeout), 10_000);
      });
      try {
        const outcome = await Promise.race([exited, limit]);
        if (performance.now() >= deadline) throw timeout;
        if (!pid || !Number.isSafeInteger(pid) || pid <= 0)
          throw new Error('Scratch release identity unavailable');
        const absent = await Promise.race([gone(pid), limit]);
        if (performance.now() >= deadline) throw timeout;
        if (!absent) throw new Error('Scratch maintenance session or lock remains');
        if (failed || outcome !== (busy ? 'busy' : 'clean'))
          throw new Error('Scratch maintenance close failed');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function openScratchDatabaseSession(scope?: ScratchScope): ScratchLeaseSession {
  return openScratchMaintenanceSession(deriveWorkerTestDbName(98), scope);
}

/** A measurement-only capability; it cannot issue scratch lifecycle DDL. */
export type ScratchReadLease = Pick<ScratchLeaseSession, 'assertHeld' | 'backendPid' | 'release'>;

export async function acquireScratchDatabaseReadLease(
  database: string,
  timeoutMs = 110_000,
): Promise<ScratchReadLease> {
  const worker = process.env.JEST_WORKER_ID;
  if (!worker || !/^[0-9]{1,2}$/u.test(worker) || database !== deriveTestDbName())
    throw new Error('Scratch read lease assigned worker differs');
  // The same existing instance-wide key also protects shared fixture roles.
  // Opening postgres is maintenance only; this view exposes no DROP/CREATE/clone.
  const session = openScratchMaintenanceSession(database);
  try {
    await session.acquire(timeoutMs);
    return Object.freeze({
      assertHeld: () => session.assertHeld(),
      get backendPid() {
        return session.backendPid;
      },
      release: () => session.release(),
    });
  } catch (error) {
    try {
      await session.release();
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        error instanceof Error ? error.message : 'Scratch acquisition failed',
      );
    }
    throw error;
  }
}

export async function acquireScratchDatabaseLease(
  timeoutMs = 110_000,
): Promise<ScratchLeaseSession> {
  const session = openScratchDatabaseSession();
  try {
    await session.acquire(timeoutMs);
    return session;
  } catch (error) {
    try {
      await session.release();
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        error instanceof Error ? error.message : 'Scratch acquisition failed',
      );
    }
    throw error;
  }
}

/** Register at file root; call finish() at file end, after all cleanup hooks. */
export function installScratchDatabaseLease(enabled: boolean) {
  let session: ScratchLeaseSession | undefined;
  if (enabled) {
    beforeAll(async () => {
      session = await acquireScratchDatabaseLease();
    }, 120_000);
  }
  const held = () => {
    if (!session) throw new Error('Scratch lifecycle lease was not acquired');
    session.assertHeld();
    return session;
  };
  return {
    finish(): void {
      if (enabled)
        afterAll(async () => {
          await session?.release();
        }, 120_000);
    },
    async drop(worker: string | number): Promise<void> {
      if (!enabled) {
        dropWorkerDatabase(worker);
        return;
      }
      if (String(worker) !== '98') throw new Error('Scratch lifecycle worker mismatch');
      await held().dropDatabase();
    },
    async create(database: string): Promise<void> {
      if (!enabled) {
        assertDroppableTestDbName(database);
        assertNamedTestDatabaseScope([database]);
        execFileSync(
          'docker',
          [...postgresExec(database, false), 'createdb', '-U', 'postgres', database],
          {
            stdio: 'pipe',
          },
        );
        return;
      }
      if (database !== deriveWorkerTestDbName(98))
        throw new Error('Scratch lifecycle database mismatch');
      await held().createDatabase();
    },
    async clone(): Promise<void> {
      if (!enabled) throw new Error('Scratch clone requires explicit dedicated mode');
      await held().dropDatabase();
      await held().cloneDatabase();
    },
  };
}
