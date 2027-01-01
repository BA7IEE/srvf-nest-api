import { parse } from 'dotenv';
import { readFileSync } from 'node:fs';
import * as path from 'path';
import { applyTestDbDerivation, deriveTemplateTestDbName } from './worktree-db';

import { assertInstanceUrl, isolatedUrl, runtimeTarget, verifyTestPostgres } from './test-postgres';
const ENV_TEST_PATH = path.resolve(__dirname, '../../.env.test');

// 双层加载:
// - Jest globalSetup 启动时调用一次,让 globalSetup 自身能读到 DATABASE_URL 跑 migrate deploy。
// - Jest setupFiles 在每个 worker 进程入口再调用一次,因为 Jest 30 的 globalSetup 改动 process.env
//   不会传给 worker(worker 自带一份干净 env)。
//
// Parse into a private object, reject routing overrides before applying any value.
export function loadTestEnv(): void {
  const target = runtimeTarget();
  const parsed = parse(readFileSync(ENV_TEST_PATH));
  if (
    Object.keys(parsed).some((key) =>
      /^(HOME$|PATH$|DOCKER_|PG[A-Z]|POSTGRES_|SRVF_|GITHUB_|RUNNER_|CI$|JEST_|DIRECT_URL|SHADOW_DATABASE_URL)/i.test(
        key,
      ),
    )
  )
    throw new Error('测试配置不得覆盖运行范围或目标');
  const port = verifyTestPostgres(target);
  if (!parsed.DATABASE_URL) throw new Error('缺少测试库模板');
  if (port) {
    if (process.env.DATABASE_URL !== undefined) {
      const prior = new URL(process.env.DATABASE_URL).pathname.slice(1);
      const template = deriveTemplateTestDbName();
      if (prior !== template && !new RegExp('^' + template + '_w[1-9][0-9]?$').test(prior))
        throw new Error('已有连接不在专库内');
      assertInstanceUrl(process.env.DATABASE_URL, port, prior);
    }
    parsed.DATABASE_URL = isolatedUrl(parsed.DATABASE_URL, port);
  }
  Object.assign(process.env, parsed);
  applyTestDbDerivation();
}
