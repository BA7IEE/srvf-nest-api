import { postgresExec } from '../setup/test-postgres';
import { spawn } from 'node:child_process';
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
  send(this: void, value: string): void;
  close(this: void): Promise<void>;
  stop(this: void): void;
  onData(listener: (value: string) => void): void;
  onClosed(listener: () => void): void;
}

type ScratchExit = 'busy' | 'lost' | 'clean';

export interface ScratchTaskTransport extends ScratchSessionTransport {
  finish(this: void): Promise<string>;
  onClosed(listener: (reason?: ScratchExit) => void): void;
}

function supportsTask(transport: ScratchSessionTransport): transport is ScratchTaskTransport {
  return 'finish' in transport && typeof transport.finish === 'function';
}

/** One maintenance backend owns both the advisory lock and every scratch lifecycle DDL. */
export class ScratchLeaseSession {
  private readonly marker = 'SRVF_LEASE_' + randomUUID().replaceAll('-', '');
  private sequence = 0;
  private closed = false;
  private cleanExit = false;
  private acquired = false;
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

  constructor(private readonly transport: ScratchSessionTransport) {
    transport.onData((value) => this.receive(value));
    transport.onClosed((reason?: ScratchExit) => {
      this.cleanExit = !this.closed && reason === 'clean';
      this.invalidate(reason === 'busy' && this.pending?.drop ? new ScratchDropBusy() : undefined);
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
      if (performance.now() >= pending.deadline) {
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
    if (this.closed) return Promise.reject(new Error('Scratch lease session is no longer live'));
    if (this.pending)
      return Promise.reject(new Error('Concurrent scratch lifecycle operation refused'));
    return new Promise((resolve, reject) => {
      const marker = this.marker + '_' + ++this.sequence;
      const timer = setTimeout(() => {
        this.invalidate(new Error('Scratch maintenance session ended: timed out'));
        this.transport.stop();
      }, timeoutMs);
      this.pending = {
        deadline: performance.now() + timeoutMs,
        drop: sql.startsWith('DROP DATABASE '),
        marker,
        rows: [],
        resolve,
        reject,
        timer,
      };
      try {
        this.transport.send(sql + '\n\\echo ' + marker + '\n');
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
      await this.release();
      throw new Error('Scratch maintenance connection identity mismatch');
    }
    const pid = Number(await this.execute('SELECT pg_backend_pid();'));
    if (!Number.isInteger(pid) || pid <= 0) {
      await this.release();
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
    await this.execute('SET statement_timeout = 30000;');
    this.acquired = true;
  }

  assertHeld(): void {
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
    if (this.pending || !this.pid || this.buffer) throw new Error('Scratch task not idle');
    const deadline = performance.now() + 5000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const proof = await Promise.race([
        task.finish(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Scratch task exit timed out')), 5000);
        }),
      ]);
      if (performance.now() >= deadline) throw new Error('Scratch task exit timed out');
      if (!this.closed || !this.cleanExit || proof !== String(this.pid))
        throw new Error('Scratch task exit or lock proof missing');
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

  async release(): Promise<void> {
    if (this.pending) {
      this.invalidate();
      this.transport.stop();
      return;
    }
    this.acquired = false;
    if (this.closed) return;
    try {
      await this.transport.close();
    } finally {
      this.invalidate();
    }
  }
}

function openScratchMaintenanceSession(database: string): ScratchLeaseSession {
  assertDroppableTestDbName(database);
  assertNamedTestDatabaseScope([database]);
  assertLocalPostgresServer();
  const child = spawn(
    'docker',
    [
      ...postgresExec('postgres'),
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
  const transport: ScratchTaskTransport = {
    send: (value) => {
      if (/^(CREATE|DROP) DATABASE /.test(value)) assertLocalPostgresServer();
      if (!writable()) {
        throw new Error('Scratch maintenance process is not writable');
      }
      child.stdin.write(value);
    },
    // A failed or late task is quarantined. Never signal the client to force a handoff.
    stop: () => {
      fenced = true;
    },
    finish: () =>
      new Promise<string>((resolve, reject) => {
        if (!writable()) return reject(new Error('Scratch task client unavailable'));
        fenced = true;
        let proof = '';
        child.stdout.on('data', (chunk: Buffer) => {
          proof = proof.length + chunk.length > 32 ? 'invalid' : proof + chunk.toString();
        });
        child.once('close', (code, signal) => {
          if (!failed && code === 0 && signal === null && !diagnostic) resolve(proof.trim());
          else reject(new Error('Scratch task exit unconfirmed'));
        });
        // Submit the last read as a finite batch. psql processes the whole input
        // and exits on EOF, without a signal, backend cancellation or unlock.
        child.stdin.end(
          "SELECT pg_backend_pid() WHERE EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND granted);\n",
        );
      }),
    onData: (listener) => {
      child.stdout.on('data', (value: Buffer) => listener(value.toString()));
    },
    onClosed: (listener) => {
      child.once('close', (code, signal) => {
        if (!failed && code === 0 && signal === null && !diagnostic) listener('clean');
        else listener(scratchExit(code, signal, diagnostic));
      });
      const lost = () => {
        failed = true;
        fenced = true;
        listener('lost');
      };
      child.once('error', lost);
      child.stdin.once('error', lost);
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (failed || child.signalCode !== null)
          return reject(new Error('Scratch maintenance close failed'));
        if (child.exitCode !== null) {
          if (child.exitCode === 0) resolve();
          else reject(new Error('Scratch maintenance close failed'));
          return;
        }
        const timer = setTimeout(() => {
          fenced = true;
          reject(new Error('Scratch maintenance close timed out'));
        }, 10_000);
        child.once('exit', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(new Error('Scratch maintenance close failed'));
        });
        child.stdin.end('\\q\n');
      }),
  };
  return new ScratchLeaseSession(transport);
}

export function openScratchDatabaseSession(): ScratchLeaseSession {
  return openScratchMaintenanceSession(deriveWorkerTestDbName(98));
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
    await session.release();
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
    await session.release();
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
