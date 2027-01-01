// Opt-in provisioning only. Never run migrations or touch a pre-existing container.
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parse } from 'dotenv';
import { assertLocalEngine, isolatedUrl, testPostgresTarget } from '../test/setup/test-postgres';

const [mode, ...extra] = process.argv.slice(2);
if (
  !['--plan', '--start'].includes(mode) ||
  extra.length ||
  process.env.SRVF_TEST_PG_ID !== undefined
)
  throw new Error('使用 --plan 或在独占授权后使用 --start。已选实例时禁止重复启动。');
const suffix = randomBytes(12).toString('hex');
const name = 'srvf-test-pg-' + suffix;
const network = name + '-internal';
const args = [
  'run',
  '--pull=never',
  '--detach',
  '--name',
  name,
  '--label',
  'srvf.test=isolated-pg16',
  '--network',
  network,
  '--publish',
  '127.0.0.1::5432',
  '--env',
  'POSTGRES_PASSWORD',
  '--mount',
  'type=volume,destination=/var/lib/postgresql/data',
  'postgres:16-alpine',
  'postgres',
  '-c',
  'max_connections=200',
];
if (mode === '--plan') {
  console.log(JSON.stringify({ network, internal: true, args }));
} else {
  const env = { ...process.env };
  assertLocalEngine(env);
  const raw = parse(readFileSync(resolve(__dirname, '../.env.test'))).DATABASE_URL;
  const url = new URL(isolatedUrl(raw, '5432'));
  if (url.username !== 'postgres' || !url.password) throw new Error('需要本机测试账号');
  env.POSTGRES_PASSWORD = decodeURIComponent(url.password);
  const docker = (cmd: string[]) =>
    execFileSync('docker', cmd, { encoding: 'utf8', env, timeout: 30000 }).trim();
  console.error('本次专用资源', name, network);
  docker(['network', 'create', '--internal', '--label', 'srvf.test=isolated-pg16', network]);
  const id = docker(args);
  testPostgresTarget({ ...env, SRVF_TEST_PG_ID: id });
  console.log(id);
}
