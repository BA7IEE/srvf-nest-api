import { execFileSync } from 'child_process';
import { testPostgresTarget, verifyTestPostgres } from '../test/setup/test-postgres';

const target = testPostgresTarget();
verifyTestPostgres(target);
const result = execFileSync(
  'docker',
  [
    'exec',
    target,
    'psql',
    '-X',
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-tAc',
    "SELECT 1 FROM pg_database WHERE datname='app_test'",
  ],
  { encoding: 'utf8' },
).trim();
if (result === '') {
  execFileSync('docker', ['exec', target, 'createdb', '-U', 'postgres', 'app_test'], {
    stdio: 'inherit',
  });
} else if (result !== '1') throw new Error('测试库状态不明');
