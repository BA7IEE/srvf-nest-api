import { execFileSync } from 'child_process';
import { realpathSync } from 'node:fs';
import {
  assertInstanceUrl,
  assertPrivateDockerDirectory,
  checkTopology,
  composePostgres,
  dockerInvocation,
  dockerPaths,
  explicitCi,
  imageTag,
  runtimeTarget,
  type Docker,
} from './test-postgres';
import * as pg from './test-postgres';
import { createArgs, provision } from './provision-postgres';
import { captureWorker, captureCommand, frozenPsql } from './postgres-subprocess';
import { sealedRoleSql } from './local-sealed-roles';

const id = 'a'.repeat(64);
const name = 'srvf-test-pg-' + '1'.repeat(24);
const image = 'sha256:' + 'b'.repeat(64);
const network = 'c'.repeat(64);
const volume = 'd'.repeat(64);
const cluster = '7000000000000000000';
const port = '37217';
const tag = 'isolated-pg16';
const host = 'unix:///var/run/docker.sock';
const local = { DOCKER_HOST: host, SRVF_TEST_PG_ID: id };
const request = { name, engine: 'local', checkout: '/synthetic', scope: 'app_test' };
const net = [network, name + '-internal', 'true', tag];
const joined = [...net, '1', id].join('|');
const empty = [...net, '0', ''].join('|');
const fields = [
  id,
  'true',
  imageTag,
  tag,
  JSON.stringify([{ HostIp: '127.0.0.1', HostPort: port }]),
  '/' + name,
  image,
  '1',
  'volume:/var/lib/postgresql/data:' + volume,
  '1',
  network,
  '1',
  name + '-internal',
  '0',
  'started',
];
const identity = { id, name, image, network };

describe('local PostgreSQL boundaries without a daemon', () => {
  it('requires a complete local ID even if a generic CI flag was inherited', () => {
    expect(runtimeTarget(local)).toBe(id);
    for (const env of [{}, { GITHUB_ACTIONS: 'true' }, { CI: 'true' }, { DOCKER_HOST: host }])
      expect(() => runtimeTarget(env)).toThrow();
    const ci = {
      GITHUB_ACTIONS: 'true',
      CI: 'true',
      GITHUB_REPOSITORY: 'BA7IEE/srvf-nest-api',
      RUNNER_OS: 'Linux',
      GITHUB_RUN_ID: '123',
    };
    expect(explicitCi(ci)).toBe(true);
    expect(explicitCi({ ...ci, ...local })).toBe(false);
  });
  it.each([
    { DOCKER_HOST: 'unix:///tmp/relay.sock' },
    { PGHOST: 'other' },
    { DOCKER_TLS_VERIFY: '0' },
    { DOCKER_CONTEXT: '' },
    { SRVF_R5_CI_AUTHENTICATED: '1' },
    { DOCKER_CONFIG: '/tmp/override' },
    { DIRECT_URL: 'other' },
  ])('rejects endpoint or routing override %#', (override) => {
    expect(() => runtimeTarget({ ...local, ...override })).toThrow();
  });
  it('binds the login socket and absolute CLI to an empty private configuration', () => {
    const cli = '/Applications/OrbStack.app/Contents/MacOS/xbin/docker';
    const socket = 'unix:///Users/synthetic/.orbstack/run/docker.sock';
    const paths = dockerPaths('/Users/synthetic', '/private/tmp/isolated', cli, socket);
    const call = dockerInvocation(paths, ['exec', id, 'psql']);
    expect(call).toEqual({
      file: cli,
      args: ['--host', socket, '--config', '/private/tmp/isolated/.docker', 'exec', id, 'psql'],
      env: { HOME: '/private/tmp/isolated', PATH: '/usr/bin:/bin' },
    });
    expect(dockerInvocation(paths, ['create'], 'synthetic').env.POSTGRES_PASSWORD).toBe(
      'synthetic',
    );
    for (const [home, file, endpoint] of [
      ['/Users/synthetic', cli, socket],
      ['/private/tmp/isolated', '/tmp/docker', socket],
      ['/private/tmp/isolated', cli, 'unix:///private/tmp/isolated/.orbstack/run/docker.sock'],
      ['/private/tmp/isolated', cli, 'unix:///Users/other/.orbstack/run/docker.sock'],
    ])
      expect(() => dockerPaths('/Users/synthetic', home, file, endpoint)).toThrow();
  });
  it('rejects an existing config, wrong owner, symlink or shared directory', () => {
    expect(() => assertPrivateDockerDirectory(true, true, true, 0o700, () => 0)).not.toThrow();
    expect(() => assertPrivateDockerDirectory(true, true, true, 0o700, () => 1)).toThrow();
    expect(() => assertPrivateDockerDirectory(false, true, true, 0o700, () => 0)).toThrow();
    expect(() => assertPrivateDockerDirectory(true, true, false, 0o700, () => 0)).toThrow();
    expect(() => assertPrivateDockerDirectory(true, true, true, 0o755, () => 0)).toThrow();
  });
  it('keeps the full parent scope while binding offline evidence to the actual worker', () => {
    const worker = 'app_test_w1';
    const scope = 'app_test,app_test_w1,app_test_w98';
    const env = {
      ...local,
      JEST_WORKER_ID: '1',
      SRVF_TEST_RUN_SCOPE: scope,
      SRVF_E4_W98: '0',
      DATABASE_URL: 'postgresql://postgres:synthetic@127.0.0.1:' + port + '/' + worker,
    };
    const receipt = { id, scope, port, engine: host + '|socket' };
    const previous = process.env;
    process.env = env;
    try {
      const scoped: typeof import('../helpers/e4-d1-result-capture').E4_D1_SCOPE = captureWorker(
        env,
        receipt,
        worker,
      );
      expect(scoped).toBe(worker);
      for (const target of ['app_test_lane_12abcd_w1', 'postgres', 'other_w1', 'app_test__w1']) {
        const scopedEnv = {
          ...env,
          SRVF_TEST_RUN_SCOPE: target,
          DATABASE_URL: env.DATABASE_URL.replace(worker, target),
        };
        process.env = scopedEnv;
        const capture = () => captureWorker(scopedEnv, { ...receipt, scope: target }, target);
        if (target === 'app_test_lane_12abcd_w1') expect(capture()).toBe(target);
        else expect(capture).toThrow();
      }
      process.env = env;
      expect(captureCommand(true)).toEqual([
        'exec',
        'ts-node',
        '--project',
        'tsconfig.json',
        '--transpile-only',
      ]);
      expect(captureCommand(false)).toEqual(['exec', 'tsx']);
      for (const override of [
        { SRVF_TEST_PG_ID: network },
        { DOCKER_HOST: 'unix:///tmp/other' },
        { SRVF_TEST_RUN_SCOPE: 'app_test_srvf_nest_api_delivery_flow_pilot_f59fbc_w98' },
        { SRVF_TEST_RUN_SCOPE: worker },
        { JEST_WORKER_ID: '98' },
        { SRVF_E4_W98: '1' },
        { DATABASE_URL: env.DATABASE_URL.replace(worker, 'app_test_w98') },
      ])
        expect(() => captureWorker({ ...env, ...override }, receipt, worker)).toThrow();
      expect(() => captureWorker(env, receipt, 'app_test_w98')).toThrow();
    } finally {
      process.env = previous;
    }
  });
  it('accepts one exclusive running instance with an anonymous volume', () => {
    expect(checkTopology(identity, fields.join('|'), joined)).toEqual({
      volume,
      port,
      started: 'started',
    });
    expect(createArgs(name)).toEqual(
      expect.arrayContaining([
        '--pull=never',
        '127.0.0.1::5432',
        'type=volume,destination=/var/lib/postgresql/data,volume-nocopy',
      ]),
    );
  });
  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])(
    'rejects container drift at field %i',
    (index) => {
      const changed = fields.slice();
      changed[index] = '';
      expect(() => checkTopology(identity, changed.join('|'), joined)).toThrow();
    },
  );
  it.each([empty, joined.replace('true', 'false'), joined.replace(id, network), joined + '|other'])(
    'refuses shared, external or differently bound networks %#',
    (value) => {
      expect(() => checkTopology(identity, fields.join('|'), value)).toThrow();
    },
  );
  it('rejects a different port, database, transport override or undeclared target', () => {
    const original = process.env;
    process.env = { SRVF_TEST_RUN_SCOPE: 'app_test' };
    try {
      const url = 'postgresql://postgres:synthetic@127.0.0.1:' + port + '/app_test';
      expect(() => assertInstanceUrl(url, port, 'app_test')).not.toThrow();
      for (const wrong of [
        url.replace(port, '5432'),
        url + '_w1',
        url + '?host=other',
        url + '?schema=private',
        url.replace('127.0.0.1', 'localhost'),
      ])
        expect(() => assertInstanceUrl(wrong, port, 'app_test')).toThrow();
      expect(() => assertInstanceUrl(url + '_w1', port, 'app_test_w1')).toThrow();
    } finally {
      process.env = original;
    }
  });
  it.each([
    {
      suite: 'activity-os-r5-e4-assert-source-reuse-migration',
      tag: 'e4_assert_oracle_' + 'a'.repeat(16),
      jit: true,
    },
    { suite: 'organizations-concurrency', tag: 'org_topology_' + 'b'.repeat(32), jit: false },
  ])(
    'binds generated session parameters only to $suite and its verified worker',
    ({ suite, tag, jit }) => {
      const before = process.env;
      const worker = 'app_test_w1';
      const base =
        'postgresql://postgres:synthetic@127.0.0.1:' + port + '/' + worker + '?schema=public';
      const expected = base + '&application_name=' + tag + (jit ? '&options=-c+jit%3Doff' : '');
      const state = expect.getState();
      const path = pg.root + '/test/e2e/' + suite + '.e2e-spec.ts';
      const source = jest.spyOn(expect, 'getState');
      process.env = {
        ...local,
        SRVF_TEST_RUN_SCOPE: worker,
        JEST_WORKER_ID: '1',
        DATABASE_URL: base,
      };
      try {
        jest.isolateModules(() => {
          const module = jest.requireActual<typeof pg>('./test-postgres');
          const check = (url: string) => {
            process.env.DATABASE_URL = url;
            module.assertInstanceUrl(url, port, worker);
          };
          source.mockReturnValue({ ...state, testPath: path });
          expect(() => check(expected)).toThrow();
          expect(() => module.bindWorkerUrl(port)).toThrow();
          process.env.DATABASE_URL = base;
          module.bindWorkerUrl(port);
          expect(() => module.bindWorkerUrl(port)).toThrow();
          source.mockReturnValue({ ...state, testPath: '/other/' + suite + '.e2e-spec.ts' });
          expect(() => check(expected)).toThrow();
          source.mockReturnValue({ ...state, testPath: path });
          for (const bad of [
            expected + '&host=elsewhere',
            expected + '&options=-c+jit%3Doff',
            expected + '&application_name=' + tag,
            expected.replace(tag, tag + '_probe'),
            expected.replace(tag, tag.slice(1)),
            expected.replace(port, '5432'),
            expected.replace('synthetic', 'changed'),
            expected.replace(worker, 'app_test_w98'),
            jit ? expected.split('&options')[0] : expected + '&options=-c+jit%3Don',
            jit
              ? expected.replace('off', 'off+-c+role%3Dpostgres')
              : expected + '&options=-c+jit%3Doff',
          ])
            expect(() => check(bad)).toThrow();
          expect(() => check(expected)).not.toThrow();
          expect(() => check(expected.replace(tag, tag.slice(0, -1) + '1'))).toThrow();
          process.env.DATABASE_URL = base;
          expect(() => module.assertInstanceUrl(expected, port, worker)).toThrow();
          process.env.SRVF_TEST_PG_ID = network;
          expect(() => check(expected)).toThrow();
          expect(() => module.isolatedUrl(expected.replace(worker, 'app_test'), port)).toThrow();
        });
      } finally {
        source.mockRestore();
        process.env = before;
      }
    },
  );
  it('routes the frozen E4 psql template by ID and rejects unexpected arguments', () => {
    const exec = jest.spyOn(pg, 'postgresExec').mockReturnValue(['--host', host, 'exec', '-i', id]);
    try {
      const args = [
        'exec',
        '-i',
        composePostgres,
        'psql',
        '--no-psqlrc',
        '-qtA',
        '-U',
        'postgres',
        '-d',
        'app_test_w98',
        '-v',
        'ON_ERROR_STOP=1',
      ];
      expect(frozenPsql(args)).toEqual(['--host', host, 'exec', '-i', id, ...args.slice(3)]);
      expect(exec).toHaveBeenCalledWith('app_test_w98');
      expect(() => frozenPsql([...args, '-h', 'other'])).toThrow();
      expect(exec).toHaveBeenCalledTimes(1);
    } finally {
      exec.mockRestore();
    }
  });
});

describe('OrbStack multi-call CLI (synthetic filesystem, no socket or Docker)', () => {
  const account = '/Users/synthetic';
  const home = '/private/tmp/isolated';
  const socket = account + '/.orbstack/run/docker.sock';
  const endpoint = 'unix://' + socket;
  const app = '/Applications/OrbStack.app';
  const installed = app + '/Contents/MacOS/xbin/docker';
  const publicName = '/usr/local/bin/docker';
  const tool = installed + '-tools';

  function fixture(
    run: (
      module: typeof pg,
      files: Map<string, string>,
      invoke: jest.Mock<string, [string]>,
      drift: Set<string>,
    ) => void,
  ) {
    const before = process.env;
    const files = new Map([
      [publicName, installed],
      [installed, 'docker-tools'],
    ]);
    const drift = new Set<string>();
    const uid = process.getuid?.();
    const invoke = jest.fn((file: string) => {
      if (file === '/usr/bin/codesign' && drift.has('signature')) throw new Error('unsigned');
      if (file !== '/usr/bin/codesign' && file !== publicName && file !== installed)
        throw new Error('unexpected command');
      return 'ok';
    });
    const metadata = (path: string) => ({
      dev: 1,
      ino: drift.has(path) ? 44 : 33,
      size: 100,
      mtimeMs: 20,
      ctimeMs: 30,
      uid: path === socket && drift.has('foreign') ? 999999 : uid,
      mode: path === tool && drift.has('writable') ? 0o777 : 0o700,
      isFile: () => path === tool || path === pg.receiptPath,
      isSymbolicLink: () => files.has(path),
      isDirectory: () => [app, home, home + '/.docker'].includes(path),
      isSocket: () => path === socket,
    });
    let engine = '';
    // Jest normalizes fs and node:fs. Even inside isolateModules an existing
    // parent mock wins over a new factory. Extend only the two minimal mocks
    // owned by test-run-scope and remove the additions on every exit.
    const fs = jest.requireMock<Record<string, unknown>>('node:fs');
    const commands = jest.requireMock<Record<string, unknown>>('child_process');
    expect(fs).toBe(jest.requireMock('fs'));
    expect(fs).not.toBe(jest.requireActual('node:fs'));
    expect(commands).not.toBe(jest.requireActual('child_process'));
    expect(Object.keys(fs).sort()).toEqual(['existsSync', 'rmSync']);
    expect(Object.keys(commands)).toEqual(['execSync']);
    expect(jest.isMockFunction(commands.execSync)).toBe(true);
    expect(jest.isMockFunction(fs.existsSync)).toBe(true);
    const synthetic = {
      realpathSync: (path: string) => {
        if (path === '/var/run/docker.sock') return socket;
        if (path === installed || path === publicName || path === '/tmp/docker') return tool;
        return path;
      },
      readlinkSync: (path: string) => files.get(path),
      statSync: metadata,
      lstatSync: metadata,
      readdirSync: () => (drift.has('config') ? ['config.json'] : []),
      readFileSync: () =>
        JSON.stringify({
          ...identity,
          checkout: pg.root,
          engine,
          scope: process.env.SRVF_TEST_RUN_SCOPE,
          cluster,
        }),
    };
    const system = { userInfo: () => ({ homedir: account }) };
    process.env = {
      HOME: home,
      DOCKER_HOST: endpoint,
      SRVF_TEST_DOCKER_CLI: publicName,
      SRVF_TEST_RUN_SCOPE: 'app_test,app_test_w1',
      SRVF_TEST_PG_ID: id,
    };
    try {
      Object.assign(fs, synthetic);
      commands.execFileSync = invoke;
      // Check the same CJS bindings the module under test uses, before any I/O.
      expect(realpathSync).toBe(synthetic.realpathSync);
      expect(execFileSync).toBe(invoke);
      jest.isolateModules(() => {
        jest.doMock('node:os', () => system);
        expect(jest.requireMock('node:os')).toBe(system);
        expect(jest.requireMock('node:fs')).toBe(fs);
        expect(jest.requireMock('child_process')).toBe(commands);
        const module = jest.requireActual<typeof pg>('./test-postgres');
        engine = module.engineIdentity();
        expect(invoke).toHaveBeenCalledTimes(2);
        run(module, files, invoke, drift);
      });
    } finally {
      process.env = before;
      for (const key of Object.keys(synthetic)) Reflect.deleteProperty(fs, key);
      Reflect.deleteProperty(commands, 'execFileSync');
      jest.dontMock('node:os');
    }
  }

  it('restores parent mocks and the environment even when the fixture throws', () => {
    const fs = jest.requireMock<object>('fs');
    const commands = jest.requireMock<object>('child_process');
    const before = process.env;
    const originalFs = Object.getOwnPropertyDescriptors(fs);
    const originalCommands = Object.getOwnPropertyDescriptors(commands);
    expect(() =>
      fixture(() => {
        throw new Error('synthetic fixture failure');
      }),
    ).toThrow('synthetic fixture failure');
    expect(process.env).toBe(before);
    expect(jest.requireMock('node:fs')).toBe(fs);
    expect(jest.requireMock('child_process')).toBe(commands);
    expect(Object.getOwnPropertyDescriptors(fs)).toEqual(originalFs);
    expect(Object.getOwnPropertyDescriptors(commands)).toEqual(originalCommands);
  });

  it('verifies the signed targets but invokes docker for engine, psql and createdb', () => {
    fixture((module, _files, invoke) => {
      for (const target of [app, tool])
        expect(invoke).toHaveBeenCalledWith(
          '/usr/bin/codesign',
          [
            '--verify',
            '-R=anchor apple generic and certificate leaf[subject.OU] = "HUAQ24HBR6"',
            target,
          ],
          expect.any(Object),
        );
      const engine = module.engineIdentity();
      const prefix = ['--host', endpoint, '--config', home + '/.docker'];
      const env = { HOME: home, PATH: '/usr/bin:/bin' };
      expect(module.localDocker(engine)(['container', 'inspect', id])).toBe('ok');
      expect(invoke).toHaveBeenLastCalledWith(
        publicName,
        [...prefix, 'container', 'inspect', id],
        expect.objectContaining({ env }),
      );
      for (const command of ['psql', 'createdb']) {
        const args = ['exec', id, command, '-U', 'postgres'];
        expect(module.postgresCall(['--host', endpoint, ...args])).toEqual({
          file: publicName,
          args: [...prefix, ...args],
          env,
        });
      }
      process.env.SRVF_TEST_DOCKER_CLI = installed;
      expect(() => module.dockerCall(engine, ['ps'])).toThrow();
      const second = module.engineIdentity();
      expect(module.dockerCall(second, ['ps']).file).toBe(installed);
    });
  });

  it('forwards a child exec through the same alias and strips inherited options.env', () => {
    fixture(() => {
      const native = jest.requireActual<typeof import('node:child_process')>('node:child_process');
      const spawn = jest.spyOn(native, 'spawnSync').mockImplementation(() => {
        throw new Error('synthetic child intercepted');
      });
      try {
        const { guardedChildProcesses } =
          jest.requireActual<typeof import('./postgres-subprocess')>('./postgres-subprocess');
        const child = guardedChildProcesses();
        const args = ['exec', '-i', id, 'psql', '-U', 'postgres'];
        expect(() =>
          child.spawnSync('docker', ['--host', endpoint, ...args], { env: { HOME: account } }),
        ).toThrow('synthetic child intercepted');
        expect(spawn).toHaveBeenCalledWith(
          publicName,
          ['--host', endpoint, '--config', home + '/.docker', ...args],
          { env: { HOME: home, PATH: '/usr/bin:/bin' } },
        );
        expect(() =>
          child.spawnSync('docker', ['--host', endpoint, 'exec', network, 'psql']),
        ).toThrow('未知 Docker 目标');
        expect(spawn).toHaveBeenCalledTimes(1);
      } finally {
        spawn.mockRestore();
      }
    });
  });

  it.each([tool, '/tmp/docker', 'docker', '/usr/local/bin/../bin/docker'])(
    'rejects the bare tool or alias %s even for the same target',
    (file) => {
      fixture((module) => {
        process.env.SRVF_TEST_DOCKER_CLI = file;
        expect(() => module.engineIdentity()).toThrow();
      });
    },
  );

  it.each([publicName, installed])(
    'rejects a changed hop through %s even with the same final file',
    (file) => {
      fixture((module, files) => {
        files.set(file, file === installed ? '/tmp/docker' : tool);
        expect(() => module.engineIdentity()).toThrow('OrbStack CLI 链接目标不符');
      });
    },
  );

  it.each([publicName, installed, tool, app, socket, 'foreign', 'config', 'writable', 'signature'])(
    'stops before execution on drift %s',
    (fault) => {
      fixture((module, _files, invoke, drift) => {
        const engine = module.engineIdentity();
        invoke.mockClear();
        drift.add(fault);
        if (fault === 'signature') drift.add(tool);
        expect(() => module.localDocker(engine)(['start', id])).toThrow(
          fault === 'signature' ? 'unsigned' : /引擎|CLI|目录|端点|安装/,
        );
        expect(invoke).not.toHaveBeenCalledWith(publicName, expect.anything(), expect.anything());
      });
    },
  );
});

describe('dedicated provision and bounded failure cleanup (simulated Docker)', () => {
  function simulate(fault = '') {
    const commands: string[][] = [];
    const save = jest.fn(() => {
      if (fault === 'save-exists') throw Object.assign(new Error('conflict'), { code: 'EEXIST' });
      if (fault.startsWith('save')) throw new Error('save');
    });
    let stopped = false;
    let running = false;
    const docker: Docker = (args) => {
      commands.push(args);
      const [first, second] = args;
      if (first === 'image') return image;
      if (first === 'volume') return '';
      if (first === 'ps')
        return fault === 'save-shared' && save.mock.calls.length ? id + '\n' + network : id;
      if (first === 'network') {
        if (second === 'inspect' && fault === 'save-network' && save.mock.calls.length)
          return empty;
        if (second === 'inspect') return running ? joined : empty;
        return network;
      }
      if (first === 'create') return fault === 'short' ? id.slice(0, 12) : id;
      if (first === 'container') {
        if (args[3].includes('.ExecIDs')) return fault === 'save-exec' ? 'busy' : 'idle';
        const record = fields.slice();
        if (stopped) {
          record[1] = 'false';
          return [...record, 'exited', fault === 'save-exit' ? '137' : '0'].join('|');
        }
        if (fault === 'save-volume' && save.mock.calls.length)
          record[8] = record[8].replace(volume, id);
        if (fault === 'owner') record[5] = '/other';
        return record.join('|');
      }
      if (first === 'start') {
        running = true;
        return id;
      }
      if (first === 'stop') {
        stopped = true;
        running = false;
        return id;
      }
      if (first === 'rm') {
        running = false;
        return id;
      }
      if (first === 'exec') {
        if (fault === 'readiness') throw new Error('timeout');
        if (args[2] === 'sh') return '';
        if (args.at(-1)?.includes('pg_stat_activity')) return fault === 'save-busy' ? 'f' : 't';
        if (fault === 'save-cluster' && save.mock.calls.length) return '7000000000000000001';
        if (args.at(-1)?.includes('pg_control_system')) return fault === 'cluster' ? '' : cluster;
        return fault === 'nonempty' ? 'f' : 't';
      }
      throw new Error('unexpected operation');
    };
    return { commands, save, start: () => provision(docker, request, 'synthetic', save) };
  }
  it('publishes a complete receipt only after readiness and fresh-cluster validation', () => {
    const sim = simulate();
    expect(sim.start()).toBe(id);
    expect(sim.save).toHaveBeenCalledWith({
      ...request,
      ...identity,
      volume,
      port,
      cluster,
      started: 'started',
    });
    expect(JSON.stringify(sim.commands)).not.toContain('synthetic');
  });
  it('stops normally only after fresh ownership, connection and cluster checks', () => {
    const sim = simulate('save');
    expect(sim.start).toThrow('已回收');
    expect(sim.commands.filter((args) => args.includes('rm') || args.includes('stop'))).toEqual([
      ['stop', '--timeout', '-1', id],
      ['rm', '-v', id],
      ['network', 'rm', network],
    ]);
    expect(sim.commands.some((args) => args.includes('-f'))).toBe(false);
  });
  it.each([
    'short',
    'owner',
    'readiness',
    'cluster',
    'nonempty',
    'save-busy',
    'save-shared',
    'save-cluster',
    'save-network',
    'save-volume',
    'save-exists',
    'save-exec',
  ])('retains uncertain resources on %s', (fault) => {
    const sim = simulate(fault);
    expect(sim.start).toThrow('保留');
    if (!fault.startsWith('save')) expect(sim.save).not.toHaveBeenCalled();
    expect(sim.commands.some((args) => args.includes('rm') || args.includes('stop'))).toBe(false);
  });
  it('retains a stopped container with an abnormal exit', () => {
    const sim = simulate('save-exit');
    expect(sim.start).toThrow('保留');
    expect(sim.commands.some((args) => args.includes('rm'))).toBe(false);
  });
});

describe('local migration 155 transaction (SQL contract only)', () => {
  it('matches the five sealed definitions and exactly two memberships', () => {
    const sql = sealedRoleSql('app_test', cluster, true);
    expect(sql).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    const { readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
    const statements = (text: string) => text.match(/(?:CREATE ROLE|GRANT ")[^;]+;/g);
    expect(statements(sql)).toEqual(
      statements(readFileSync('test/fixtures/r5-ci-sealed-roles.sql', 'utf8')),
    );
    expect(sql).not.toMatch(/\b(ALTER ROLE|DROP ROLE|REVOKE|LOGIN)\b/);
    expect(sql).toContain('rolpassword IS NOT NULL');
    expect(sql).toContain('cardinality(ids) IS DISTINCT FROM 5');
    expect(sql).toContain('OR member=ANY(ids)) <> 2');
    expect(sql).toContain('AND NOT admin_option');
    expect(sql).toContain("a.privilege_type='CONNECT' AND NOT a.is_grantable");
  });
  it('forbids new role creation on repeat, validates instead of repairing, and binds the cluster', () => {
    const repeat = sealedRoleSql('app_test', cluster, false);
    expect(repeat).toContain('IF NOT FALSE');
    expect(repeat).toContain(
      "system_identifier::text FROM pg_control_system()) <> '" + cluster + "'",
    );
    expect(repeat.indexOf('fresh empty isolated template required')).toBeLessThan(
      repeat.indexOf('CREATE ROLE'),
    );
    expect(repeat.indexOf('sealed source role mismatch')).toBeLessThan(repeat.indexOf('COMMIT;'));
    expect(() => sealedRoleSql('wrong', cluster, true)).toThrow();
    expect(() => sealedRoleSql('app_test', 'bad', true)).toThrow();
  });
});
