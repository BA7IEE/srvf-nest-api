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
