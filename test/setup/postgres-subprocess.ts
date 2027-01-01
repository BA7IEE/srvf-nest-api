import {
  assertInstanceUrl,
  composePostgres,
  postgresCall,
  postgresExec,
  type Instance,
  runtimeTarget,
  verifyTestPostgres,
} from './test-postgres';
import { deriveTemplateTestDbName } from './worktree-db';

export function captureCommand(isolated: boolean): string[] {
  return isolated
    ? ['exec', 'ts-node', '--project', 'tsconfig.json', '--transpile-only']
    : ['exec', 'tsx'];
}

type CaptureWorkerName = 'app_test_w1' | `app_test_${string}_w1`;

function isCaptureWorkerName(name: string): name is CaptureWorkerName {
  return name.length <= 63 && /^app_test(?:_[a-z0-9]+)*_w1$/.test(name);
}

// The default offline fixture is not the dedicated E4 run. Its evidence binds to
// the actual in-band worker, without replacing the checkout's full allowlist.
export function captureWorker(
  env: NodeJS.ProcessEnv,
  receipt: Pick<Instance, 'id' | 'scope' | 'engine' | 'port'>,
  worker: string,
): CaptureWorkerName {
  if (
    runtimeTarget(env) !== receipt.id ||
    receipt.engine.split('|')[0] !== env.DOCKER_HOST ||
    env.SRVF_TEST_RUN_SCOPE !== receipt.scope ||
    !receipt.scope.split(',').includes(worker) ||
    env.JEST_WORKER_ID !== '1' ||
    !isCaptureWorkerName(worker) ||
    (env.SRVF_E4_W98 !== undefined && env.SRVF_E4_W98 !== '0') ||
    env.SRVF_E4_LOCAL_ISOLATED ||
    env.SRVF_E4_GITHUB_ISOLATED ||
    env.SRVF_E4_N1_ADMISSION ||
    env.SRVF_E4_N1_LIFECYCLE
  )
    throw new Error('E4 offline worker scope refused');
  assertInstanceUrl(env.DATABASE_URL ?? '', receipt.port, worker);
  return worker;
}

// Two E4 suites self-verify their complete historical source bytes. Adapt only
// their exact legacy psql argv at the Jest module boundary, never the fixtures.
export function frozenPsql(args: string[]): string[] {
  const database = args[9];
  const expected = [
    'exec',
    '-i',
    composePostgres,
    'psql',
    '--no-psqlrc',
    '-qtA',
    '-U',
    'postgres',
    '-d',
    database,
    '-v',
    'ON_ERROR_STOP=1',
  ];
  if (args.length === 14) expected.push('-v', 'VERBOSITY=verbose');
  if (!database || args.length !== expected.length || args.some((v, i) => v !== expected[i]))
    throw new Error('未知的旧版 Docker 参数');
  return [...postgresExec(database), ...args.slice(3)];
}

export function guardPrismaProcess(args: string[], env: NodeJS.ProcessEnv): void {
  if (!args.includes('prisma/seed.ts') && (!args.includes('prisma') || !args.includes('migrate')))
    return;
  const id = runtimeTarget();
  const port = verifyTestPostgres(id);
  if (
    !port ||
    env.SRVF_TEST_PG_ID !== id ||
    env.DOCKER_HOST !== process.env.DOCKER_HOST ||
    env.SRVF_TEST_RUN_SCOPE !== process.env.SRVF_TEST_RUN_SCOPE ||
    !env.DATABASE_URL ||
    args.includes('--url') ||
    runtimeTarget(env) !== id
  )
    throw new Error('迁移子进程目标漂移');
  const database = new URL(env.DATABASE_URL).pathname.slice(1);
  if (!new RegExp('^' + deriveTemplateTestDbName() + '_w[1-9][0-9]?$').test(database))
    throw new Error('套件迁移只能操作已声明的 worker 库');
  assertInstanceUrl(env.DATABASE_URL, port, database);
}

// This factory is installed inside each isolated Jest VM, not in globalSetup
// or the host process. Real processes, return values and exit codes are retained.
export function guardedChildProcesses() {
  const native = jest.requireActual<typeof import('node:child_process')>('node:child_process');
  const wrap = <T extends (...args: never[]) => unknown>(fn: T) =>
    new Proxy(fn, {
      apply(target, receiver, parameters: unknown[]) {
        const [cmd, argv, options] = parameters as [string, string[], { env?: NodeJS.ProcessEnv }?];
        if (cmd === 'docker') {
          if (argv[0] !== '--host') parameters[1] = frozenPsql(argv);
          else if (
            argv[1] !== process.env.DOCKER_HOST ||
            argv[2] !== 'exec' ||
            (argv[argv.indexOf('psql') - 1] !== runtimeTarget() &&
              argv[argv.indexOf('createdb') - 1] !== runtimeTarget())
          )
            throw new Error('未知 Docker 目标');
          const call = postgresCall(parameters[1] as string[]);
          parameters[0] = call.file;
          parameters[1] = call.args;
          parameters[2] = { ...options, env: call.env };
        }
        if (cmd === 'pnpm' || cmd === process.execPath || cmd === 'node') {
          guardPrismaProcess(argv, options?.env ?? process.env);
          if (cmd === 'pnpm' && (argv[0] === 'tsx' || (argv[0] === 'exec' && argv[1] === 'tsx'))) {
            const index = argv.indexOf('tsx');
            parameters[1] = [
              ...argv.slice(0, index),
              'ts-node',
              '--project',
              'tsconfig.json',
              '--transpile-only',
              ...argv.slice(index + 1),
            ];
          } else if (argv[0] === '--import' && argv[1] === 'tsx') {
            parameters[1] = ['-r', 'ts-node/register/transpile-only', ...argv.slice(2)];
          }
        }
        if (cmd === 'pnpm tsx prisma/seed.ts') {
          const opts = parameters[1] as { env?: NodeJS.ProcessEnv };
          guardPrismaProcess(['prisma/seed.ts'], opts.env ?? process.env);
          parameters[0] = 'pnpm ts-node --project tsconfig.json --transpile-only prisma/seed.ts';
        }
        return Reflect.apply(target, receiver, parameters);
      },
    });
  return {
    ...native,
    execSync: wrap(native.execSync),
    spawn: wrap(native.spawn),
    spawnSync: wrap(native.spawnSync),
    execFileSync: wrap(native.execFileSync),
  };
}
