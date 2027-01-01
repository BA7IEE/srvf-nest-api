import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  scratchProcessTransport,
  scratchExit,
  ScratchDropBusy,
  ScratchLeaseSession,
  type ScratchSessionTransport,
  type ScratchTaskTransport,
} from './scratch-database-lease';

function fakeTransport() {
  let data: (value: string) => void = () => undefined;
  let closed: (reason?: 'busy' | 'lost' | 'clean') => void = () => undefined;
  const statements: string[] = [];
  let holdAcquire = false;
  const transport: ScratchTaskTransport = {
    send: (value) => {
      statements.push(value);
      if (holdAcquire && value.includes('pg_advisory_lock')) return;
      const marker = value
        .split('\n')
        .find((line) => line.startsWith('\\echo '))!
        .slice(6);
      const result = value.includes('current_database()')
        ? 'postgres|\n'
        : value.includes('SELECT pg_backend_pid()')
          ? '42\n'
          : '';
      data(result + marker + '\n');
    },
    onData: (listener) => {
      data = listener;
    },
    onClosed: (listener) => {
      closed = listener;
    },
    close: jest.fn(async () => {
      closed();
    }),
    finish: jest.fn(async () => {
      closed('clean');
      return '42';
    }),
    settle: jest.fn(async () => undefined),
    stop: jest.fn(() => {
      closed();
    }),
  };
  return {
    transport,
    statements,
    lose: () => closed('lost'),
    busy: () => closed('busy'),
    done: () => closed('clean'),
    hold: () => {
      holdAcquire = true;
    },
  };
}

// Run the production framing, timeout and stderr paths against in-memory pipes only.
function processFixture() {
  const child = Object.assign(new EventEmitter(), {
    pid: 88,
    killed: false,
    exitCode: null,
    signalCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const verify = jest.fn(() => undefined);
  const gone = jest.fn((pid: number) => pid === 42);
  const statements: string[] = [];
  let hold = false;
  let late = '';
  let busy = false;
  let notices = true;
  child.stdin.on('data', (chunk: Buffer) => {
    const sql = chunk.toString();
    statements.push(sql);
    if (sql.includes('SET client_min_messages = warning;')) notices = false;
    if (sql.startsWith('DROP DATABASE')) {
      if (busy) {
        child.stderr.write('ERROR:  55');
        child.stderr.write('006\n');
        child.emit('close', 3, null);
        return;
      }
      if (notices) child.stderr.write('NOTICE:  00000\n');
    }
    if (sql.includes('FROM pg_locks')) {
      child.stdout.write('42\n');
      child.emit('close', 0, null);
      return;
    }
    const marker = sql.split('\\echo ')[1];
    if (hold && sql.includes('pg_advisory_lock')) {
      late = marker;
      return;
    }
    const prefix = sql.includes('current_database()')
      ? 'postgres|\n'
      : sql.includes('SELECT pg_backend_pid()')
        ? '42\n'
        : '';
    child.stdout.write(prefix + marker);
  });
  const session = new ScratchLeaseSession(scratchProcessTransport(child, verify, gone));
  return {
    session,
    child,
    verify,
    gone,
    statements,
    refuse: () => {
      busy = true;
    },
    hold: () => {
      hold = true;
    },
    delayed: () => {
      child.stdout.write(late);
    },
  };
}

function readOnly(transport: ScratchSessionTransport): ScratchSessionTransport {
  return {
    send: transport.send,
    stop: transport.stop,
    close: transport.close,
    onData: (listener) => transport.onData(listener),
    onClosed: (listener) => transport.onClosed(listener),
  };
}

describe('scratch maintenance lease protocol (no database)', () => {
  const originalScope = process.env.SRVF_TEST_RUN_SCOPE;
  beforeEach(() => {
    process.env.SRVF_TEST_RUN_SCOPE = 'app_test_w98';
  });
  afterEach(() => {
    if (originalScope === undefined) delete process.env.SRVF_TEST_RUN_SCOPE;
    else process.env.SRVF_TEST_RUN_SCOPE = originalScope;
    jest.useRealTimers();
  });

  it('keeps a missing first target from contaminating the later busy DROP in one psql process', async () => {
    const f = processFixture();
    await f.session.acquire(1000);
    await f.session.dropDatabase();
    await f.session.createDatabase();
    f.refuse();
    await expect(f.session.dropDatabase()).rejects.toBeInstanceOf(ScratchDropBusy);
    await f.session.release();
    expect(f.gone).toHaveBeenCalledWith(42);
    expect(f.verify).toHaveBeenCalledTimes(3);
    expect(scratchExit(3, null, 'NOTICE:  00000\nERROR:  55006\n')).toBe('lost');
    expect(scratchExit(3, null, 'ERROR:  55006\nERROR:  55006\n')).toBe('lost');
  });

  it.each(['drop', 'create', 'clone'])(
    'fences %s at the final write after a synchronous identity check exhausts the budget',
    async (operation) => {
      jest.useFakeTimers();
      const f = processFixture();
      await f.session.acquire(1000);
      const count = f.statements.length;
      if (operation === 'clone') process.env.SRVF_TEST_RUN_SCOPE = 'app_test,app_test_w98';
      const now = jest.spyOn(performance, 'now').mockReturnValue(0);
      try {
        f.verify.mockImplementation(() => {
          now.mockReturnValue(30000);
          return undefined;
        });
        const request =
          operation === 'drop'
            ? f.session.dropDatabase()
            : operation === 'clone'
              ? f.session.cloneDatabase()
              : f.session.createDatabase();
        await expect(request).rejects.toThrow('timed out');
        expect(f.verify).toHaveBeenCalledTimes(1);
        expect(f.statements).toHaveLength(count);
        await expect(f.session.dropDatabase()).rejects.toThrow('lease lost');
        expect(f.child.stdin.writableEnded).toBe(true);
        f.child.emit('close', 0, null);
        await f.session.release();
        expect(f.gone).toHaveBeenCalledWith(42);
      } finally {
        now.mockRestore();
      }
    },
  );

  it('waits for real close and proof after late acquisition without sending another statement', async () => {
    jest.useFakeTimers();
    const f = processFixture();
    f.hold();
    const first = expect(f.session.acquire(1000)).rejects.toThrow('timed out');
    await jest.advanceTimersByTimeAsync(1000);
    await first;
    const count = f.statements.length;
    expect(f.child.stdin.writableEnded).toBe(true);
    const release = f.session.release();
    f.delayed();
    f.child.emit('exit', 0, null);
    await Promise.resolve();
    expect(f.gone).not.toHaveBeenCalled();
    await expect(f.session.dropDatabase()).rejects.toThrow('lease lost');
    f.child.emit('close', 0, null);
    await release;
    expect(f.gone).toHaveBeenCalledWith(42);
    expect(f.statements).toHaveLength(count);
    jest.runAllTicks();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('observes the finite holder close and checks its PID before returning success', async () => {
    const f = processFixture();
    await f.session.acquire(1000);
    await f.session.finishTask();
    expect(f.child.stdin.writableEnded).toBe(true);
    expect(f.gone).toHaveBeenCalledWith(42);
    await f.session.release();
    expect(f.gone).toHaveBeenCalledTimes(1);
    await expect(f.session.createDatabase()).rejects.toThrow('lease lost');
  });

  it('never accepts an exit proof returned after synchronous inspection crosses the limit', async () => {
    jest.useFakeTimers();
    const f = processFixture();
    await f.session.acquire(1000);
    const now = jest.spyOn(performance, 'now').mockReturnValue(0);
    try {
      f.gone.mockImplementation(() => {
        now.mockReturnValue(10000);
        return true;
      });
      const release = f.session.release();
      f.child.emit('close', 0, null);
      await expect(release).rejects.toThrow('timed out');
      await expect(f.session.dropDatabase()).rejects.toThrow('lease lost');
    } finally {
      now.mockRestore();
    }
  });

  it.each(['residual', 'signal', 'exit', 'late', 'unknown'])(
    'refuses handoff on %s after a finite input',
    async (fault) => {
      jest.useFakeTimers();
      const f = processFixture();
      await f.session.acquire(1000);
      if (fault === 'residual') f.gone.mockReturnValue(false);
      if (fault === 'unknown')
        f.gone.mockImplementation(() => {
          throw new Error('unknown');
        });
      const release = expect(f.session.release()).rejects.toThrow();
      expect(f.child.stdin.writableEnded).toBe(true);
      if (fault === 'late') await jest.advanceTimersByTimeAsync(10001);
      f.child.emit(
        'close',
        fault === 'signal' ? null : fault === 'exit' ? 1 : 0,
        fault === 'signal' ? 'SIGTERM' : null,
      );
      await jest.advanceTimersByTimeAsync(10001);
      await release;
      await expect(f.session.dropDatabase()).rejects.toThrow('lease lost');
      await expect(f.session.release()).rejects.toThrow();
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('refuses lifecycle commands before lock acquisition', async () => {
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await expect(session.dropDatabase()).rejects.toThrow('operation refused');
    expect(fake.statements).toHaveLength(0);
    await session.release();
  });

  it('uses the existing instance-wide key and the same session for ordinary DROP and CREATE', async () => {
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    await session.dropDatabase();
    await session.createDatabase();
    expect(fake.statements.some((value) => value.includes('SRVF:test:D3:app_test_w98'))).toBe(true);
    expect(fake.statements.filter((value) => value.includes('DROP DATABASE'))).toHaveLength(1);
    expect(fake.statements.some((value) => value.includes('WITH (FORCE)'))).toBe(false);
    expect(fake.statements.some((value) => value.includes('CREATE DATABASE "app_test_w98"'))).toBe(
      true,
    );
    await session.release();
    expect(fake.transport.close).toHaveBeenCalledTimes(1);
  });

  it('loss after successful acquisition fences all later lifecycle calls', async () => {
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    const previous = fake.statements.length;
    fake.lose();
    await expect(session.dropDatabase()).rejects.toThrow('lease lost');
    await expect(session.createDatabase()).rejects.toThrow('lease lost');
    expect(fake.statements).toHaveLength(previous);
    await session.release();
  });

  it('a waiting contender sends no lifecycle DDL and acquisition failure closes it', async () => {
    const fake = fakeTransport();
    fake.hold();
    const session = new ScratchLeaseSession(fake.transport);
    const acquisition = session.acquire(1000);
    await Promise.resolve();
    const rejected = expect(acquisition).rejects.toThrow('session ended');
    await expect(session.dropDatabase()).rejects.toThrow('operation refused');
    fake.lose();
    await rejected;
    expect(fake.statements.some((value) => value.includes('DROP DATABASE'))).toBe(false);
    await session.release();
  });

  it('acquisition timeout ends the process without any DROP', async () => {
    jest.useFakeTimers();
    const fake = fakeTransport();
    fake.hold();
    const session = new ScratchLeaseSession(fake.transport);
    const rejected = expect(session.acquire(1000)).rejects.toThrow('session ended');
    await Promise.resolve();
    await jest.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(fake.transport.stop).toHaveBeenCalledTimes(1);
    expect(fake.statements.some((value) => value.includes('DROP DATABASE'))).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('only classifies the final psql busy SQLSTATE on a pending DROP as a refusal', async () => {
    expect(scratchExit(3, null, 'ERROR:  55006\n')).toBe('busy');
    for (const text of ['', 'ERROR:  57014', 'ERROR:  55006\nother', '55006'])
      expect(scratchExit(3, null, text)).toBe('lost');
    expect(scratchExit(1, null, 'ERROR:  55006')).toBe('lost');
    expect(scratchExit(null, 'SIGTERM', 'ERROR:  55006')).toBe('lost');
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    fake.transport.send = () => fake.busy();
    await expect(session.dropDatabase()).rejects.toBeInstanceOf(ScratchDropBusy);
    await expect(session.createDatabase()).rejects.toThrow('lease lost');
    const another = fakeTransport();
    const other = new ScratchLeaseSession(another.transport);
    await other.acquire(1000);
    another.transport.send = () => another.busy();
    await expect(other.createDatabase()).rejects.toThrow('connection lost');
  });

  it('preserves timeout on late busy evidence and never signals on failure', async () => {
    jest.useFakeTimers();
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    fake.transport.send = jest.fn();
    const pending = session.dropDatabase();
    const rejected = expect(pending).rejects.toThrow('timed out');
    await jest.advanceTimersByTimeAsync(30000);
    fake.busy();
    await rejected;
    await expect(pending).rejects.not.toBeInstanceOf(ScratchDropBusy);
    await expect(session.finishTask()).rejects.toThrow('lease lost');
    await expect(session.createDatabase()).rejects.toThrow('lease lost');
    expect(fake.transport.finish).not.toHaveBeenCalled();
    expect(fake.transport.send).toHaveBeenCalledTimes(1);
  });

  it('fences lifecycle commands while the finite lock proof drains and after exit', async () => {
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    const finish = session.finishTask();
    await expect(session.createDatabase()).rejects.toThrow('lease lost');
    await finish;
    await expect(session.dropDatabase()).rejects.toThrow('lease lost');
    expect(fake.transport.finish).toHaveBeenCalledTimes(1);
    expect(fake.transport.stop).not.toHaveBeenCalled();
  });

  it.each(['wrong pid', 'not closed', 'timeout'])(
    'rejects a finite task with %s and fences late work',
    async (fault) => {
      const fake = fakeTransport();
      const session = new ScratchLeaseSession(fake.transport);
      await session.acquire(1000);
      fake.transport.finish = async () => {
        if (fault === 'timeout') throw new Error('timed out');
        if (fault !== 'not closed') fake.done();
        return fault === 'wrong pid' ? '43' : '42';
      };
      await expect(session.finishTask()).rejects.toThrow();
      fake.lose();
      await expect(session.createDatabase()).rejects.toThrow('lease lost');
      expect(fake.transport.stop).not.toHaveBeenCalled();
    },
  );

  it.each(['finish', 'drop', 'create', 'clone'])(
    'denies %s on the read-only protocol before any write and allows normal release',
    async (operation) => {
      const fake = fakeTransport();
      const read = readOnly(fake.transport);
      const session = new ScratchLeaseSession(read);
      await session.acquire(1000);
      session.assertHeld();
      const count = fake.statements.length;
      const request =
        operation === 'finish'
          ? session.finishTask()
          : operation === 'drop'
            ? session.dropDatabase()
            : operation === 'create'
              ? session.createDatabase()
              : session.cloneDatabase();
      await expect(request).rejects.toThrow('read-only');
      await expect(session.dropDatabase()).rejects.toThrow('lease lost');
      await session.release();
      expect(read.close).toHaveBeenCalledTimes(1);
      expect(read.stop).not.toHaveBeenCalled();
      expect(fake.statements).toHaveLength(count);
    },
  );

  it('keeps a failed read-only release fenced and surfaces the original error', async () => {
    const fake = fakeTransport();
    const failure = new Error('read-only release failed');
    const session = new ScratchLeaseSession({
      ...readOnly(fake.transport),
      close: () => Promise.reject(failure),
    });
    await session.acquire(1000);
    await expect(session.release()).rejects.toBe(failure);
    await expect(session.dropDatabase()).rejects.toThrow('lease lost');
    expect(fake.statements.some((sql) => sql.includes('DROP DATABASE'))).toBe(false);
  });

  it('rejects even the right PID after an abnormal client exit', async () => {
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    fake.transport.finish = async () => {
      fake.lose();
      return '42';
    };
    await expect(session.finishTask()).rejects.toThrow('exit or lock proof missing');
    await expect(session.dropDatabase()).rejects.toThrow('lease lost');
  });

  it('rejects a busy response after the wall budget even if its timer has not run', async () => {
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    jest.useFakeTimers();
    const now = jest.spyOn(performance, 'now').mockReturnValue(0);
    try {
      fake.transport.send = () => {
        now.mockReturnValue(30001);
        fake.busy();
      };
      await expect(session.dropDatabase()).rejects.toThrow('timed out');
      await expect(session.createDatabase()).rejects.toThrow('lease lost');
    } finally {
      now.mockRestore();
    }
  });

  it('never accepts late successful task completion after the deadline', async () => {
    jest.useFakeTimers();
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    const original = fake.transport.finish;
    fake.transport.finish = async (deadline) => {
      await new Promise<void>((resolve) => setTimeout(resolve, 5001));
      return original(deadline);
    };
    const finished = expect(session.finishTask()).rejects.toThrow('timed out');
    await jest.advanceTimersByTimeAsync(5001);
    await finished;
    await expect(session.dropDatabase()).rejects.toThrow('lease lost');
    expect(fake.transport.stop).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('release prevents reuse and remains idempotent', async () => {
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    await session.release();
    await session.release();
    await expect(session.dropDatabase()).rejects.toThrow('lease lost');
    expect(fake.transport.close).toHaveBeenCalledTimes(1);
  });

  it('refuses a scratch target missing from the declared scope', async () => {
    const fake = fakeTransport();
    const session = new ScratchLeaseSession(fake.transport);
    await session.acquire(1000);
    process.env.SRVF_TEST_RUN_SCOPE = 'app_test_w1';
    await expect(session.createDatabase()).rejects.toThrow('超出已声明范围');
    expect(fake.statements.some((value) => value.includes('CREATE DATABASE'))).toBe(false);
    await session.release();
  });
});
