import { execFileSync } from 'child_process';
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, relative, resolve } from 'node:path';
import { assertNamedTestDatabaseScope } from './test-run-scope';
import { deriveTemplateTestDbName, deriveTestDbName, deriveWorkerTestDbName } from './worktree-db';

export const composePostgres = 'u-nest-api-postgres';

// Isolated runs use the immutable ID returned by docker create, never a name lookup.
// Pure legacy configuration parser only. All I/O requires runtimeTarget().
export function testPostgresTarget(env: NodeJS.ProcessEnv): string {
  const id = env.SRVF_TEST_PG_ID;
  if (id === undefined) return composePostgres;
  if (id.length !== 64 || !/^[a-f0-9]+$/.test(id)) throw new Error('需要完整容器 ID');
  assertLocalEngine(env);
  return id;
}

export function assertLocalEngine(env: NodeJS.ProcessEnv): void {
  if (
    !env.DOCKER_HOST ||
    !sockets().includes(env.DOCKER_HOST.slice(7)) ||
    !env.DOCKER_HOST.startsWith('unix://') ||
    env.GITHUB_ACTIONS !== undefined ||
    env.SRVF_R5_CI_AUTHENTICATED !== undefined ||
    Object.keys(env).some(
      (key) =>
        /^(DOCKER_|PG[A-Z]|POSTGRES_|DIRECT_URL|SHADOW_DATABASE_URL)/.test(key) &&
        key !== 'DOCKER_HOST',
    )
  ) {
    throw new Error('隔离测试需要明确的本机 Unix Docker 端点');
  }
}

export function isolatedPort(id: string, record: string): string {
  const [actual, running, image, label, ports, ...extra] = record.trim().split('|');
  if (
    actual !== id ||
    running !== 'true' ||
    image !== 'postgres:16-alpine' ||
    label !== 'isolated-pg16' ||
    extra.length
  )
    throw new Error('隔离测试容器身份不符');
  const bindings = JSON.parse(ports) as { HostIp: string; HostPort: string }[];
  const port = bindings?.[0]?.HostPort;
  if (
    !Array.isArray(bindings) ||
    bindings.length !== 1 ||
    bindings[0].HostIp !== '127.0.0.1' ||
    typeof port !== 'string' ||
    !/^[1-9][0-9]{0,4}$/.test(port) ||
    Number(port) > 65535
  ) {
    throw new Error('隔离测试需要唯一的本地回环端口');
  }
  return port;
}

export function isolatedUrl(raw: string, port: string): string {
  const url = new URL(raw);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.pathname !== '/app_test' ||
    url.hash ||
    [...url.searchParams.keys()].some((k) => url.searchParams.getAll(k).length !== 1) ||
    (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public') ||
    !/^[1-9][0-9]{0,4}$/.test(port) ||
    Number(port) > 65535 ||
    [...url.searchParams.keys()].some(
      (k) => !['schema', 'connection_limit', 'pool_timeout'].includes(k),
    )
  ) {
    throw new Error('隔离模式只允许本地测试库模板');
  }
  url.hostname = '127.0.0.1';
  url.port = port;
  return url.toString();
}

function sockets(home = userInfo().homedir): string[] {
  return [
    '/var/run/docker.sock',
    '/private/var/run/docker.sock',
    '/run/docker.sock',
    resolve(home, '.docker/run/docker.sock'),
    resolve(home, '.orbstack/run/docker.sock'),
  ];
}

const orbApp = '/Applications/OrbStack.app';
const orbDocker = orbApp + '/Contents/MacOS/xbin/docker';
const orbTools = orbDocker + '-tools';
const publicDocker = '/usr/local/bin/docker';

function orbIdentity(file: string, uid: number) {
  if (file !== publicDocker && file !== orbDocker) throw new Error('OrbStack CLI 调用名不符');
  const link = (alias: string, target: string) => {
    const meta = lstatSync(alias);
    if (
      !meta.isSymbolicLink() ||
      ![0, uid].includes(meta.uid) ||
      realpathSync(dirname(alias)) !== dirname(alias)
    )
      throw new Error('OrbStack CLI 链接身份不符');
    const hop = readlinkSync(alias);
    if (
      (hop !== target && hop !== relative(dirname(alias), target)) ||
      realpathSync(alias) !== orbTools
    )
      throw new Error('OrbStack CLI 链接目标不符');
    return [alias, hop, meta.dev, meta.ino, meta.uid, meta.ctimeMs];
  };
  const links = [...link(publicDocker, orbDocker), ...link(orbDocker, orbTools)];
  const app = lstatSync(orbApp);
  const tool = lstatSync(orbTools);
  if (
    !app.isDirectory() ||
    !tool.isFile() ||
    !(tool.mode & 0o111) ||
    ![app, tool].every((meta) => [0, uid].includes(meta.uid) && !(meta.mode & 0o022)) ||
    realpathSync(orbApp) !== orbApp ||
    realpathSync(orbTools) !== orbTools
  )
    throw new Error('OrbStack 安装或真实 CLI 身份不符');
  return JSON.stringify([
    file,
    ...links,
    orbApp,
    orbTools,
    ...[app, tool].map((meta) => [
      meta.dev,
      meta.ino,
      meta.uid,
      meta.mode,
      meta.size,
      meta.ctimeMs,
      meta.mtimeMs,
    ]),
  ]);
}

// Reuse a signature check only for the identical installation in this process.
// Both aliases and the executable are re-inspected before every invocation.
let signedOrb: string | undefined;
function signedOrbIdentity(file: string, home: string, uid: number): string {
  const current = orbIdentity(file, uid);
  if (signedOrb !== current) {
    for (const target of [orbApp, orbTools]) {
      execFileSync(
        '/usr/bin/codesign',
        [
          '--verify',
          '-R=anchor apple generic and certificate leaf[subject.OU] = "HUAQ24HBR6"',
          target,
        ],
        { stdio: 'ignore', timeout: 4000, env: { HOME: home, PATH: '/usr/bin:/bin' } },
      );
    }
    if (orbIdentity(file, uid) !== current) throw new Error('OrbStack 验签过程中身份漂移');
    signedOrb = current;
  }
  return current;
}

export function dockerPaths(account: string, home: string, file: string, host: string) {
  const allowed = [
    orbDocker,
    '/Applications/Docker.app/Contents/Resources/bin/docker',
    '/usr/bin/docker',
    publicDocker,
    '/opt/homebrew/bin/docker',
  ];
  if (
    !home ||
    resolve(home) !== home ||
    home === account ||
    home === '/' ||
    !allowed.includes(file) ||
    !sockets(account).some((path) => host === 'unix://' + path)
  )
    throw new Error('未固定私有 HOME、本机端点和 Docker CLI');
  return { home, file, host, config: resolve(home, '.docker') };
}

export function dockerInvocation(
  paths: ReturnType<typeof dockerPaths>,
  args: string[],
  password?: string,
) {
  const env: NodeJS.ProcessEnv = { HOME: paths.home, PATH: '/usr/bin:/bin' };
  if (password) env.POSTGRES_PASSWORD = password;
  return { file: paths.file, args: ['--host', paths.host, '--config', paths.config, ...args], env };
}

export function assertPrivateDockerDirectory(
  owned: boolean,
  directory: boolean,
  canonical: boolean,
  mode: number,
  countEntries?: () => number,
): void {
  if (
    !owned ||
    !directory ||
    !canonical ||
    (mode & 0o777) !== 0o700 ||
    (countEntries && countEntries() !== 0)
  )
    throw new Error('Docker 私有目录或空配置不符');
}

function localTransport() {
  assertLocalEngine(process.env);
  const account = userInfo().homedir;
  const host = process.env.DOCKER_HOST!;
  const cli = process.env.SRVF_TEST_DOCKER_CLI;
  if (!cli || resolve(cli) !== cli) throw new Error('需要已核实的 Docker CLI 绝对路径');
  const paths = dockerPaths(account, process.env.HOME ?? '', cli, host);
  const socket = realpathSync(host.slice(7));
  const stat = statSync(socket);
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('本机用户身份不明');
  const orbSocket = resolve(account, '.orbstack/run/docker.sock');
  const orb = socket === orbSocket || host === 'unix://' + orbSocket || cli === orbDocker;
  const target = realpathSync(cli);
  if (orb) {
    if (
      (host !== 'unix://' + orbSocket && host !== 'unix:///var/run/docker.sock') ||
      socket !== orbSocket ||
      stat.uid !== uid ||
      realpathSync('/var/run/docker.sock') !== socket ||
      target !== orbTools ||
      (cli !== publicDocker && cli !== orbDocker)
    )
      throw new Error('OrbStack 本机端点或调用路径不符');
  } else if (target !== cli) throw new Error('未核实 Docker CLI 链接');
  const binary = statSync(target);
  if (
    !sockets(account).includes(socket) ||
    !stat.isSocket() ||
    ![0, uid].includes(stat.uid) ||
    !binary.isFile() ||
    ![0, uid].includes(binary.uid) ||
    !(binary.mode & 0o111) ||
    binary.mode & 0o022
  )
    throw new Error('未核实本机 Docker 套接字或 CLI');
  const identity = [
    host,
    socket,
    stat.dev,
    stat.ino,
    stat.uid,
    paths.file,
    target,
    binary.dev,
    binary.ino,
    binary.size,
    binary.mtimeMs,
    paths.home,
  ];
  for (const dir of [paths.home, paths.config]) {
    const meta = lstatSync(dir);
    assertPrivateDockerDirectory(
      meta.uid === uid,
      meta.isDirectory(),
      realpathSync(dir) === dir,
      meta.mode,
      dir === paths.config ? () => readdirSync(dir).length : undefined,
    );
    identity.push(meta.dev, meta.ino);
  }
  if (orb) identity.push(signedOrbIdentity(cli, paths.home, uid));
  return { paths, engine: identity.join('|') };
}

export function engineIdentity(): string {
  return localTransport().engine;
}

export function dockerCall(engine: string, args: string[], password?: string) {
  const current = localTransport();
  if (current.engine !== engine) throw new Error('本机引擎、CLI 或私有配置已改变');
  return dockerInvocation(current.paths, args, password);
}

// CI keeps its existing command and environment. Local psql argv already carries --host.
export function postgresCall(args: string[]) {
  if (runtimeTarget() === composePostgres) return { file: 'docker', args, env: undefined };
  const receipt = instanceReceipt();
  if (args[0] !== '--host' || args[1] !== process.env.DOCKER_HOST)
    throw new Error('Docker 子进程端点不符');
  return dockerCall(receipt.engine, args.slice(2));
}

export function explicitCi(env: NodeJS.ProcessEnv): boolean {
  return (
    env.GITHUB_ACTIONS === 'true' &&
    env.CI === 'true' &&
    env.RUNNER_OS === 'Linux' &&
    env.GITHUB_REPOSITORY === 'BA7IEE/srvf-nest-api' &&
    /^[1-9]\d*$/.test(env.GITHUB_RUN_ID ?? '') &&
    env.DOCKER_HOST === undefined &&
    env.DOCKER_CONTEXT === undefined &&
    env.SRVF_TEST_PG_ID === undefined
  );
}

// testPostgresTarget also describes the legacy compose configuration. Never use
// that default to authorize I/O. Only the explicit Actions route can select it.
export function runtimeTarget(env: NodeJS.ProcessEnv = process.env): string {
  if (explicitCi(env) && process.platform === 'linux' && bound === undefined)
    return composePostgres;
  if (env.SRVF_TEST_PG_ID === undefined) throw new Error('缺少完整 SRVF_TEST_PG_ID');
  return testPostgresTarget(env);
}

export const imageTag = 'postgres:16-alpine';
export const root = resolve(__dirname, '../..');
export const receiptPath = resolve(root, 'tmp/isolated-postgres.json');

export interface Instance {
  id: string;
  name: string;
  network: string;
  image: string;
  engine: string;
  volume: string;
  port: string;
  cluster: string;
  checkout: string;
  scope: string;
}

export type Docker = (args: string[], password?: string) => string;

export function localDocker(engine: string): Docker {
  return (args, password) => {
    const call = dockerCall(engine, args, password);
    return execFileSync(call.file, call.args, {
      encoding: 'utf8',
      timeout: 10000,
      stdio: 'pipe',
      env: call.env,
    }).trim();
  };
}

// Inspect only non-secret fields. Never load Config.Env or raw inspect output.
export const containerFormat = [
  '{{.Id}}',
  '{{.State.Running}}',
  '{{.Config.Image}}',
  '{{index .Config.Labels "srvf.test"}}',
  '{{json (index .NetworkSettings.Ports "5432/tcp")}}',
  '{{.Name}}',
  '{{.Image}}',
  '{{len .Mounts}}',
  '{{range .Mounts}}{{.Type}}:{{.Destination}}:{{.Name}}{{end}}',
  '{{len .NetworkSettings.Networks}}',
  '{{range .NetworkSettings.Networks}}{{.NetworkID}}{{end}}',
  '{{len .NetworkSettings.Ports}}',
  '{{.HostConfig.NetworkMode}}',
  '{{.RestartCount}}',
  '{{.State.StartedAt}}',
].join('|');

export const networkFormat = [
  '{{.Id}}',
  '{{.Name}}',
  '{{.Internal}}',
  '{{index .Labels "srvf.test"}}',
  '{{len .Containers}}',
  '{{range $id, $v := .Containers}}{{$id}}{{end}}',
].join('|');

export function checkTopology(
  instance: Pick<Instance, 'id' | 'name' | 'image' | 'network'>,
  record: string,
  networkRecord: string,
) {
  const { id, name, image, network } = instance;
  const fields = record.split('|');
  const port = isolatedPort(id, fields.slice(0, 5).join('|'));
  const [container, digest, count, mount, nets, net, ports, mode, restarts, started, ...extra] =
    fields.slice(5);
  const volume = /^volume:\/var\/lib\/postgresql\/data:([0-9a-f]{64})$/.exec(mount)?.[1];
  if (
    !/^[a-f0-9]{64}$/.test(id) ||
    !/^srvf-test-pg-[a-f0-9]{24}$/.test(name) ||
    !/^sha256:[a-f0-9]{64}$/.test(image) ||
    !/^[a-f0-9]{64}$/.test(network) ||
    container !== '/' + name ||
    digest !== image ||
    count !== '1' ||
    !volume ||
    nets !== '1' ||
    net !== network ||
    ports !== '1' ||
    mode !== name + '-internal' ||
    restarts !== '0' ||
    !started ||
    extra.length ||
    networkRecord !== [network, name + '-internal', 'true', 'isolated-pg16', '1', id].join('|')
  )
    throw new Error('专属容器、卷或网络不匹配');
  return { port, volume, started };
}

export function inspectTopology(
  docker: Docker,
  instance: Pick<Instance, 'id' | 'name' | 'image' | 'network'>,
) {
  return checkTopology(
    instance,
    docker(['container', 'inspect', '--format', containerFormat, instance.id]),
    docker(['network', 'inspect', '--format', networkFormat, instance.network]),
  );
}

export function clusterIdentity(docker: Docker, id: string): string {
  const cluster = docker([
    'exec',
    id,
    'psql',
    '-X',
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-Atqc',
    "SELECT system_identifier::text FROM pg_catalog.pg_control_system() WHERE current_database()='postgres' AND current_user='postgres' AND inet_server_addr() IS NULL AND current_setting('server_version_num')::int BETWEEN 160000 AND 169999 AND NOT pg_is_in_recovery()",
  ]);
  if (!/^[1-9][0-9]{15,19}$/.test(cluster)) throw new Error('专属 PG16 身份不明');
  return cluster;
}

let bound: string | undefined;
export function instanceReceipt(): Instance & { started: string } {
  const id = runtimeTarget();
  const stat = lstatSync(receiptPath);
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size > 4096)
    throw new Error('专库回执文件不安全');
  const raw = readFileSync(receiptPath, 'utf8');
  const r = JSON.parse(raw) as Instance & { started: string };
  if (
    (bound !== undefined && raw !== bound) ||
    r.id !== id ||
    r.checkout !== root ||
    r.engine !== engineIdentity() ||
    !r.scope ||
    r.scope !== process.env.SRVF_TEST_RUN_SCOPE ||
    !/^[1-9][0-9]{15,19}$/.test(r.cluster)
  )
    throw new Error('专库回执、范围或引擎漂移');
  bound = raw;
  return r;
}

export function verifyTestPostgres(target: string): string | undefined {
  if (target !== runtimeTarget()) throw new Error('测试容器选择发生变化');
  if (target === composePostgres) return;
  const r = instanceReceipt();
  const docker = localDocker(r.engine);
  const facts = inspectTopology(docker, r);
  if (
    facts.port !== r.port ||
    facts.volume !== r.volume ||
    facts.started !== r.started ||
    clusterIdentity(docker, target) !== r.cluster
  )
    throw new Error('专属 PG16 核验不符');
  return r.port;
}

// setupFiles runs once per Jest VM, after live instance and worker checks, before
// suite code. Never infer a trusted starting URL from the first decorated URL.
let workerUrl:
  | {
      base: string;
      worker: string;
      id: string;
      host: string | undefined;
      scope: string | undefined;
      tagged?: string;
    }
  | undefined;

export function bindWorkerUrl(port: string): void {
  const base = process.env.DATABASE_URL;
  const index = process.env.JEST_WORKER_ID;
  const id = runtimeTarget();
  if (workerUrl || !base || !index || !/^[1-9][0-9]?$/.test(index) || id === composePostgres)
    throw new Error('无法绑定专库 worker 起始地址');
  const worker = deriveWorkerTestDbName(index);
  assertInstanceUrl(base, port, worker);
  workerUrl = {
    base,
    worker,
    id,
    host: process.env.DOCKER_HOST,
    scope: process.env.SRVF_TEST_RUN_SCOPE,
  };
}

function untagWorkerUrl(raw: string, name: string): URL {
  const url = new URL(raw);
  if (!url.searchParams.has('application_name') && !url.searchParams.has('options')) return url;
  const source = typeof expect === 'undefined' ? undefined : expect.getState().testPath;
  const tag = url.searchParams.get('application_name') ?? '';
  const binding = workerUrl;
  if (
    !binding ||
    !source ||
    !tag ||
    raw !== process.env.DATABASE_URL ||
    name !== binding.worker ||
    name !== deriveWorkerTestDbName(process.env.JEST_WORKER_ID ?? '') ||
    runtimeTarget() !== binding.id ||
    process.env.DOCKER_HOST !== binding.host ||
    process.env.SRVF_TEST_RUN_SCOPE !== binding.scope ||
    (binding.tagged && binding.tagged !== raw)
  )
    throw new Error('测试连接来源或身份漂移');
  const expected = new URL(binding.base);
  expected.searchParams.set('application_name', tag);
  if (
    source ===
      resolve(root, 'test/e2e/activity-os-r5-e4-assert-source-reuse-migration.e2e-spec.ts') &&
    /^e4_assert_oracle_[a-f0-9]{16}$/.test(tag)
  ) {
    expected.searchParams.set('options', '-c jit=off');
  } else if (
    source !== resolve(root, 'test/e2e/organizations-concurrency.e2e-spec.ts') ||
    !/^org_topology_[a-f0-9]{32}$/.test(tag)
  ) {
    throw new Error('测试连接标记来源不符');
  }
  if (expected.toString() !== raw) throw new Error('测试连接参数不符');
  binding.tagged = raw;
  return new URL(binding.base);
}

export function assertInstanceUrl(raw: string, port: string, name: string): void {
  const url = untagWorkerUrl(raw, name);
  if (
    url.hostname !== '127.0.0.1' ||
    url.port !== port ||
    url.username !== 'postgres' ||
    !url.password ||
    url.pathname !== '/' + name
  )
    throw new Error('地址与专库不符');
  url.pathname = '/app_test';
  isolatedUrl(url.toString(), port);
  assertNamedTestDatabaseScope([name]);
}

export function postgresEngine(): string {
  if (runtimeTarget() === composePostgres)
    return execFileSync(
      'docker',
      ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
      {
        encoding: 'utf8',
      },
    ).trim();
  instanceReceipt();
  return process.env.DOCKER_HOST!;
}

// One construction point for raw psql, createdb and maintenance subprocesses.
export function postgresExec(database: string, interactive = true, appName?: string): string[] {
  const id = runtimeTarget();
  if (database !== 'postgres') {
    const base = deriveTemplateTestDbName();
    if (database !== base && !new RegExp('^' + base + '_w[1-9][0-9]?$').test(database))
      throw new Error('数据库不属于本次检出');
    assertNamedTestDatabaseScope([database]);
  }
  const port = verifyTestPostgres(id);
  if (port) assertInstanceUrl(process.env.DATABASE_URL ?? '', port, deriveTestDbName());
  return [
    ...(port ? ['--host', process.env.DOCKER_HOST!] : []),
    'exec',
    ...(interactive ? ['-i'] : []),
    ...(appName ? ['-e', 'PGAPPNAME=' + appName] : []),
    id,
  ];
}
