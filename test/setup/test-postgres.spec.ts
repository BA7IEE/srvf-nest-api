import { composePostgres, isolatedPort, isolatedUrl, testPostgresTarget } from './test-postgres';

describe('isolated test postgres (no database)', () => {
  const id = 'a'.repeat(64);
  const local = { DOCKER_HOST: 'unix:///var/run/docker.sock', SRVF_TEST_PG_ID: id };
  const record = [
    id,
    'true',
    'postgres:16-alpine',
    'isolated-pg16',
    '[{"HostIp":"127.0.0.1","HostPort":"32781"}]',
  ].join('|');
  it('retains compose only when no ID was provided', () => {
    expect(testPostgresTarget({})).toBe(composePostgres);
    expect(testPostgresTarget(local)).toBe(id);
  });
  it.each(['', 'abc', composePostgres, id + ';', '-' + id.slice(1), id + '\n'])(
    'rejects invalid ID %p',
    (value) => {
      expect(() => testPostgresTarget({ ...local, SRVF_TEST_PG_ID: value })).toThrow();
    },
  );
  it.each([
    { DOCKER_CONTEXT: 'other' },
    { DOCKER_HOST: 'ssh://remote' },
    { DOCKER_HOST: '' },
    { GITHUB_ACTIONS: 'true' },
  ])('rejects ambiguous engine %p', (env) => {
    expect(() => testPostgresTarget({ ...local, ...env })).toThrow();
  });
  it('binds only the inspected loopback port', () => {
    const port = isolatedPort(id, record);
    expect(isolatedUrl('postgresql://localhost:5432/app_test?schema=public', port)).toBe(
      'postgresql://127.0.0.1:32781/app_test?schema=public',
    );
  });
  it.each([
    ['true', 'false'],
    [id, 'b'.repeat(64)],
    ['isolated-pg16', 'other'],
    ['16-alpine', '15'],
    ['127.0.0.1', '0.0.0.0'],
    ['32781', '70000'],
    ['32781', '0'],
    [']', ',{}]'],
  ])('rejects mismatched %s', (before, after) => {
    expect(() => isolatedPort(id, record.replace(before, after))).toThrow();
  });
  it.each([
    'remote/app_test',
    'localhost/app',
    'localhost/app_test?host=bad',
    'localhost/app_test?port=123',
  ])('rejects unsafe template %s', (part) => {
    expect(() => isolatedUrl('postgresql://' + part, '32781')).toThrow();
  });
});

describe('PG16 entry regressions (no engine or database)', () => {
  const { readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const source = (path: string) => readFileSync(path, 'utf8');
  it.each(['isolated', 'init', 'reset', 'prune'])('runs db:test:%s without tsx IPC', (name) => {
    const pkg = JSON.parse(source('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['db:test:' + name]).toMatch(/^ts-node --project tsconfig\.json /);
  });
  it.each([
    'test/e2e/activity-os-r3-c3-1-candidate-migration.e2e-spec.ts',
    'test/helpers/scratch-database-lease.ts',
    'test/e2e/scratch-database-isolation.e2e-spec.ts',
  ])('routes %s through the verified instance', (path) => {
    expect(source(path)).not.toContain('u-nest-api-postgres');
    expect(source(path)).toContain('postgresExec');
  });
  it('checks the local roles before migration and reset, never borrows the CI fixture', () => {
    for (const [file, command] of [
      ['global-setup', 'pnpm prisma migrate deploy'],
      ['reset-test-db-cli', 'pnpm prisma migrate reset'],
    ]) {
      const code = source('test/setup/' + file + '.ts');
      const guard = code.indexOf('await prepareTestTemplate(');
      expect(guard).toBeGreaterThanOrEqual(0);
      expect(code.indexOf(command, guard)).toBeGreaterThan(guard);
      expect(code).not.toMatch(/r5-ci-sealed-roles|GITHUB_ACTIONS\s*=/);
    }
  });
});
