import { loadTestEnv } from '../test/setup/load-env';
import { prepareTestTemplate } from '../test/setup/prepare-template';
import { ensureTemplateDatabaseExists } from '../test/setup/test-db';
import { composePostgres, runtimeTarget } from '../test/setup/test-postgres';

async function init() {
  if (runtimeTarget() !== composePostgres) loadTestEnv();
  await prepareTestTemplate(ensureTemplateDatabaseExists);
}

void init().catch(() => {
  console.error('测试库初始化失败，停止后续操作');
  process.exitCode = 1;
});
