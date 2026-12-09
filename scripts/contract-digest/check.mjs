import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const checkout = resolve(here, '../..');
const lockName = 'scripts/contract-digest/lock.json';
const checkerName = 'scripts/contract-digest/check.mjs';
const sourceRepository = 'BA7IEE/srvf-nest-api';
const sourcePath = 'docs/handoff/clients';
const shared = 'shared/types.ts';
const surface = name => [`${name}/client.ts`, `${name}/types.ts`];
const layouts = {
  app: ['src/api/generated', [...surface('app'), ...surface('auth'), shared]],
  admin: ['.generated', [...surface('admin'), shared]],
  backend: [sourcePath, [...['admin', 'app', 'auth', 'integration', 'open', 'system'].flatMap(surface), shared]]
};
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const hash = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const fail = message => { throw new Error(message); };

function readLock(root) {
  const bytes = readFileSync(join(root, lockName));
  const lock = JSON.parse(bytes.toString('utf8'));
  const expected = layouts.backend[1];
  if (
    lock?.schemaVersion !== 1 ||
    lock.source?.repository !== sourceRepository ||
    lock.source.path !== sourcePath ||
    !/^[0-9a-f]{40}$/.test(lock.source.commit) ||
    !digestPattern.test(lock.inputDigest) ||
    !lock.files || Object.keys(lock.files).length !== expected.length ||
    !expected.every(name => Object.hasOwn(lock.files, name) && digestPattern.test(lock.files[name]))
  ) fail(`invalid ${lockName}`);
  return { bytes, lock };
}

function scanGenerated(mode, root) {
  const [relative] = layouts[mode];
  let base = root;
  for (const part of relative.split('/')) {
    base = join(base, part);
    if (!lstatSync(base).isDirectory()) fail(`${relative}: expected a real directory (not a symlink)`);
  }
  const files = new Map();
  const walk = (dir, prefix = '') => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + item.name;
      const target = join(dir, item.name);
      if (item.isDirectory()) walk(target, `${name}/`);
      else if (!item.isFile()) fail(`${relative}/${name}: expected a regular file (not a symlink)`);
      else if (prefix !== '' || name !== 'README.md') files.set(name, target);
    }
  };
  walk(base);
  return files;
}

function inspect(mode, root, lock) {
  const [relative, expected] = layouts[mode];
  const actual = scanGenerated(mode, root);
  const errors = [];
  for (const name of expected) {
    const label = `${relative}/${name}`;
    const file = actual.get(name);
    if (!file) { errors.push(`${label}: missing generated file`); continue; }
    const bytes = readFileSync(file);
    const stamps = bytes.toString('utf8').split(/\r?\n/, 10)
      .filter(line => line.startsWith('// inputDigest:'));
    const digest = stamps[0]?.slice('// inputDigest: '.length);
    if (stamps.length !== 1 || !digestPattern.test(digest)) {
      errors.push(`${label}: missing, malformed or duplicate inputDigest header`);
    } else if (digest !== lock.inputDigest) {
      errors.push(`${label}: inputDigest ${digest}; expected ${lock.inputDigest}`);
    } else if (hash(bytes) !== lock.files[name]) {
      errors.push(`${label}: bytes differ from the locked artifact although inputDigest matches`);
    }
  }
  for (const name of [...actual.keys()].sort()) {
    if (!expected.includes(name)) errors.push(`${relative}/${name}: unexpected generated file`);
  }
  return errors;
}

function syncHint(lock) {
  return lock
    ? `Resync from ${lock.source.repository} ${lock.source.commit}:${lock.source.path}/; copy generated files without edits. Use the lock and checker distributed with that backend contract.`
    : `Restore ${lockName} from the approved ${sourceRepository} contract bundle (${sourcePath}/).`;
}

function check(mode, root, canonical, compareTooling = false) {
  const problems = [];
  if (compareTooling) {
    for (const name of [lockName, checkerName]) {
      try {
        const file = join(root, name);
        if (!lstatSync(file).isFile()) fail('expected a regular file');
        const expected = name === lockName ? canonical.bytes : readFileSync(join(checkout, name));
        if (!readFileSync(file).equals(expected)) problems.push(`${name}: differs from the backend copy`);
      } catch (error) {
        problems.push(`${name}: ${error.message}`);
      }
    }
  }
  try { problems.push(...inspect(mode, root, canonical.lock)); }
  catch (error) { problems.push(error.message); }
  if (problems.length) {
    console.error(`CONTRACT_DRIFT ${mode}\n${problems.map(message => `- ${message}`).join('\n')}\n${syncHint(canonical.lock)}`);
    return false;
  }
  console.log(`CONTRACT_MATCH ${mode} ${canonical.lock.inputDigest} (${layouts[mode][1].length} files; source only)`);
  return true;
}

try {
  const [mode, ...args] = process.argv.slice(2);
  const canonical = readLock(checkout);
  if (['app', 'admin', 'backend'].includes(mode) && args.length === 0) {
    if (!check(mode, checkout, canonical)) process.exitCode = 1;
  } else if (mode === 'report' && args.length === 2) {
    const backend = check('backend', checkout, canonical);
    if (!backend) {
      console.error('CONTRACT_REPORT unavailable: restore the locked backend artifacts before comparing frontends.');
      process.exitCode = 1;
    } else {
      const app = check('app', resolve(args[0]), canonical, true);
      const admin = check('admin', resolve(args[1]), canonical, true);
      console.log('CONTRACT_REPORT source artifacts only; not deployment evidence or cutover approval.');
      if (!app || !admin) process.exitCode = 1;
    }
  } else {
    fail('usage: node scripts/contract-digest/check.mjs app|admin|backend OR report <app-checkout> <admin-checkout>');
  }
} catch (error) {
  console.error(`CONTRACT_CHECK_ERROR ${error.message}\n${syncHint()}`);
  process.exitCode = 1;
}
