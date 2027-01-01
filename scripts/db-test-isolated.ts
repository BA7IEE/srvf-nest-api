import { randomBytes } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { parse } from 'dotenv';
import { createArgs, provision } from '../test/setup/provision-postgres';
import {
  engineIdentity,
  isolatedUrl,
  localDocker,
  receiptPath,
  root,
} from '../test/setup/test-postgres';
import { assertNamedTestDatabaseScope } from '../test/setup/test-run-scope';
import { deriveTemplateTestDbName } from '../test/setup/worktree-db';

const [mode, ...extra] = process.argv.slice(2);
if (
  !['--plan', '--start'].includes(mode) ||
  extra.length ||
  process.env.SRVF_TEST_PG_ID !== undefined
)
  throw new Error('使用 --plan 或在独占授权后使用 --start。已选实例时禁止重复启动。');
const name = 'srvf-test-pg-' + randomBytes(12).toString('hex');
const network = name + '-internal';
if (mode === '--plan') {
  console.log(JSON.stringify({ network, internal: true, args: createArgs(name) }));
} else {
  const engine = engineIdentity();
  const scope = process.env.SRVF_TEST_RUN_SCOPE;
  const template = deriveTemplateTestDbName();
  assertNamedTestDatabaseScope([template]);
  if (
    !scope ||
    scope
      .split(',')
      .some((db) => db !== template && !new RegExp('^' + template + '_w[1-9][0-9]?$').test(db))
  )
    throw new Error('只允许本检出专属模板和 worker');
  mkdirSync(dirname(receiptPath), { recursive: true, mode: 0o700 });
  if (existsSync(receiptPath)) throw new Error('此副本已有专库回执，拒绝覆盖');
  const raw = parse(readFileSync(resolve(root, '.env.test'))).DATABASE_URL;
  const url = new URL(isolatedUrl(raw, '5432'));
  if (url.username !== 'postgres' || !url.password) throw new Error('需要本机测试账号');
  console.error('本次专用资源', name, network);
  const id = provision(
    localDocker(engine),
    { name, engine, scope, checkout: root },
    decodeURIComponent(url.password),
    (record) => writeFileSync(receiptPath, JSON.stringify(record), { mode: 0o600, flag: 'wx' }),
  );
  console.log(id);
}
