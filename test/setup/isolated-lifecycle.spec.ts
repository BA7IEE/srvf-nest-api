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
      expect(captureWorker(env, receipt, worker)).toBe(worker);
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
