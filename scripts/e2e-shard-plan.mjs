#!/usr/bin/env node
/**
 * 夜间 E2E 以业务模块分片，每片由一个 Jest 进程串行执行 detectOpenHandles。
 * 保持同模块用例在一起，以便发现跨文件累积的句柄。不同片之间不共享进程。
 * --verify 检查清单互斥且完整，workflow 再核对每片实际执行的 suite 数。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const E2E_DIR = path.join(REPO_ROOT, 'test', 'e2e');
const SPEC_SUFFIX = '.e2e-spec.ts';
const OPERATOR_SUITES = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'test/r5-operator-suites.json'), 'utf8'),
);
const OPERATOR_PATHS = new Set(OPERATOR_SUITES.map(({ file }) => `test/e2e/${file}`));
const AUTHENTICATED_SUITES = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'test/r5-authenticated-ci-suites.json'), 'utf8'),
);
const AUTHENTICATED_PATHS = new Set(AUTHENTICATED_SUITES.map(({ file }) => `test/e2e/${file}`));

// #1332：原活动片按模块拆成三组，原平台片保持不变。按顺序匹配，
// 具体前缀优先于通用前缀（如 activity-os-r5- → activity-os- → activit）。
// 最后一片接收所有未匹配的文件，包括新模块。
const SHARDS = [
  {
    id: 1,
    name: '活动 R5 · 活动批次 · 报名',
    prefixes: ['activity-os-r5-', 'activity-batch', 'activity-registration', 'registration'],
  },
  {
    id: 2,
    name: '其余活动 OS · 服务时段 · 结算与台账',
    prefixes: ['activity-os-', 'activity-service', 'activity-settlement', 'activity-ledger'],
  },
  {
    id: 3,
    name: '活动与出勤 · 队员 · 招新',
    prefixes: [
      'activit',
      'app-activit',
      'app-managed-activit',
      'participation',
      'assignments',
      'supervision',
      'contribution',
      'attendance',
      'app-my-attendance',
      'app-my-registrations',
      'member',
      'team',
      'recruitment',
      'realname',
      'emergency',
    ],
  },
  { id: 4, name: '权限 · 通知 · 资产 · 平台', catchAll: true },
];

export const SHARD_COUNT = SHARDS.length;

const alternation = (prefixes) =>
  prefixes.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

/**
 * 生成传给 `jest --testPathPatterns` 的正则。
 * jest 拿它匹配**完整路径**,故以 `/test/e2e/` 定位目录,`[^/]*` 限定同级文件名。
 */
export function patternFor(shardId) {
  const shard = SHARDS.find((s) => s.id === shardId);
  if (!shard) throw new Error(`未知分片 ${shardId}(合法值 1..${SHARD_COUNT})`);
  // 排除前面已分配的前缀，再匹配本片。兜底片只做排除。
  const prior = SHARDS.slice(0, SHARDS.indexOf(shard)).flatMap((s) => s.prefixes);
  const exclude = prior.length ? `(?!(?:${alternation(prior)}))` : '';
  const include = shard.catchAll ? '' : `(?=(?:${alternation(shard.prefixes)}))`;
  return `/test/e2e/${exclude}${include}[^/]*\\.e2e-spec\\.ts$`;
}

function diskSpecs() {
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const full = path.join(dir, d.name);
      return d.isDirectory() ? walk(full) : d.name.endsWith(SPEC_SUFFIX) ? [full] : [];
    });
  return walk(E2E_DIR)
    .map((f) => path.relative(REPO_ROOT, f).split(path.sep).join('/'))
    .sort();
}

export function allSpecs() {
  return diskSpecs().filter((file) => !OPERATOR_PATHS.has(file) && !AUTHENTICATED_PATHS.has(file));
}

/** 某片实际会收到的文件 —— **用的就是发给 jest 的那条正则**,杜绝"算的"与"跑的"分叉。 */
export function specsFor(shardId) {
  const re = new RegExp(patternFor(shardId));
  return allSpecs().filter((f) => re.test(`/${f}`));
}

/**
 * 完整性核验:每个 spec 必须恰好落进一片。
 * 这是本仓最怕的静默失效形状 —— 漏跑不会变红,只会让覆盖面悄悄缩水。
 */
export function verify() {
  const specs = allSpecs();
  const problems = [];
  // Every file remains accounted for: regular shard OR an exact, existing
  // dedicated operator config. Never silently ignore a missing/renamed entry.
  const disk = diskSpecs();
  if (OPERATOR_SUITES.length !== 6 || OPERATOR_PATHS.size !== 6)
    problems.push('R5 operator suite inventory must contain six distinct explicit entries');
  for (const { file, config } of OPERATOR_SUITES) {
    if (!disk.includes(`test/e2e/${file}`) || !fs.existsSync(path.join(REPO_ROOT, config)))
      problems.push(`Missing operator suite or dedicated config: ${file}`);
  }
  if (AUTHENTICATED_SUITES.length !== 4 || AUTHENTICATED_PATHS.size !== 4)
    problems.push('R5 authenticated CI inventory must contain four distinct complete files');
  for (const { file, config } of AUTHENTICATED_SUITES) {
    if (
      !disk.includes(`test/e2e/${file}`) ||
      !fs.existsSync(path.join(REPO_ROOT, config)) ||
      OPERATOR_PATHS.has(`test/e2e/${file}`)
    )
      problems.push(`Missing or duplicate authenticated CI suite/config: ${file}`);
  }
  if (disk.length !== specs.length + OPERATOR_PATHS.size + AUTHENTICATED_PATHS.size)
    problems.push(
      'Regular, authenticated and operator accounting differs from the complete disk inventory',
    );

  const nested = specs.filter((f) => f.split('/').length !== 3); // test/e2e/<name>
  if (nested.length > 0) {
    problems.push(
      `发现 ${nested.length} 个不在 test/e2e/ 同级的 spec(前缀规则按文件名匹配,嵌套目录会让分片失准):\n` +
        nested.map((f) => `    ${f}`).join('\n') +
        `\n    处置:要么把它们放回 test/e2e/ 同级,要么改本文件的匹配规则。`,
    );
  }

  const hits = new Map(specs.map((f) => [f, []]));
  for (const shard of SHARDS) {
    for (const f of specsFor(shard.id)) hits.get(f).push(shard.id);
  }
  const orphans = [...hits].filter(([, s]) => s.length === 0).map(([f]) => f);
  const dupes = [...hits].filter(([, s]) => s.length > 1);
  if (orphans.length > 0) {
    problems.push(
      `${orphans.length} 个 spec 不属于任何一片(会被静默漏跑,且每片仍然全绿):\n` +
        orphans.map((f) => `    ${f}`).join('\n'),
    );
  }
  if (dupes.length > 0) {
    problems.push(
      `${dupes.length} 个 spec 落进多片(重复跑,浪费且掩盖顺序相关的泄漏):\n` +
        dupes.map(([f, s]) => `    ${f} → 片 ${s.join(',')}`).join('\n'),
    );
  }
  for (const shard of SHARDS) {
    if (specsFor(shard.id).length === 0) {
      problems.push(
        `片 ${shard.id}(${shard.name})一个 spec 都没匹配到 —— 空片是配置错误,不是合法状态。`,
      );
    }
  }
  return {
    ok: problems.length === 0,
    problems,
    total: specs.length,
    operatorTotal: OPERATOR_PATHS.size,
    authenticatedTotal: AUTHENTICATED_PATHS.size,
    diskTotal: disk.length,
  };
}

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const valueOf = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
) {
  if (flag('shards')) {
    process.stdout.write(`${SHARD_COUNT}\n`);
  } else if (flag('verify')) {
    const { ok, problems, total, operatorTotal, authenticatedTotal, diskTotal } = verify();
    for (const shard of SHARDS) {
      process.stdout.write(`片 ${shard.id} ${shard.name}:${specsFor(shard.id).length} 个 spec\n`);
    }
    process.stdout.write(`合计 ${total} 个 spec / ${SHARD_COUNT} 片\n`);
    process.stdout.write(`另 ${operatorTotal} 个专用实验保留独立配置；磁盘总数 ${diskTotal}\n`);
    process.stdout.write(`另 ${authenticatedTotal} 个完整文件进入 required 单库认证 CI\n`);
    if (!ok) {
      process.stderr.write(`\n✗ 分片清单不完整:\n${problems.map((p) => `  - ${p}`).join('\n')}\n`);
      process.exit(1);
    }
    process.stdout.write('✓ 每个 spec 恰好落进一片\n');
  } else {
    const shardId = Number(valueOf('shard'));
    if (!Number.isInteger(shardId)) {
      process.stderr.write('用法:--shard <N> [--pattern|--count|--list] | --verify | --shards\n');
      process.exit(2);
    }
    if (flag('pattern')) process.stdout.write(`${patternFor(shardId)}\n`);
    else if (flag('count')) process.stdout.write(`${specsFor(shardId).length}\n`);
    else if (flag('list')) process.stdout.write(`${specsFor(shardId).join('\n')}\n`);
    else {
      const shard = SHARDS.find((s) => s.id === shardId);
      process.stdout.write(
        `片 ${shardId} ${shard?.name ?? ''}:${specsFor(shardId).length} 个 spec\n`,
      );
    }
  }
}
