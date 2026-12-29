import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

type Roots = [api: string, app: string, admin: string];

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function reportContracts([api, app, admin]: Roots): void {
  execFileSync(
    process.execPath,
    [join(api, 'scripts/contract-digest/check.mjs'), 'report', app, admin],
    {
      cwd: api,
      stdio: 'inherit',
    },
  );
}

// Only clean, committed sources can be identified by a tuple of commit IDs.
// Development with uncommitted changes still uses contract:report and separate evidence.
export function verifyWorktrees(
  roots: Roots,
  expected?: string,
  runGit = git,
  report = reportContracts,
): string {
  if (new Set(roots).size !== 3) throw new Error('三仓需要三个独立的工作目录。');
  const snapshot = () =>
    roots
      .map((root, index) => {
        const name = ['API', 'SRVFApp', 'srvf-admin-web'][index];
        const top = runGit(root, 'rev-parse', '--show-toplevel').trimEnd();
        if (top !== root) throw new Error(name + ' 需提供仓库根目录。');
        const head = runGit(root, 'rev-parse', '--verify', 'HEAD').trim();
        if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(name + ' 无法识别提交。');
        if (
          runGit(
            root,
            'status',
            '--porcelain=v1',
            '-z',
            '--untracked-files=all',
            '--ignore-submodules=none',
          )
        ) {
          throw new Error(name + ' 有未提交的内容，不能按提交号认定组合。保留现场，核对原任务。');
        }
        return head;
      })
      .join('/');
  const before = snapshot();
  if (expected !== undefined && before !== expected) {
    throw new Error('三仓提交与原记录不符，请核对改动并重验受影响的场景。');
  }
  report(roots);
  if (snapshot() !== before) throw new Error('核对期间提交发生变化，请重查。');
  return before;
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2 && !(args.length === 4 && args[2] === '--expect' && args[3])) {
      throw new Error(
        '用法：pnpm exec tsx scripts/verify-worktrees.ts <队员端> <后台> [--expect API提交/队员端提交/后台提交]',
      );
    }
    const pair = verifyWorktrees(
      [realpathSync(join(__dirname, '..')), realpathSync(args[0]), realpathSync(args[1])],
      args[3],
    );
    console.log('SOURCE_SET ' + pair);
    console.log('只核对 Git 提交、工作区状态和接口制品。功能、构建、部署需另验。');
  } catch (error) {
    console.error('SOURCE_SET_ERROR', error instanceof Error ? error.message : '未能核实三仓版本');
    process.exitCode = 1;
  }
}
