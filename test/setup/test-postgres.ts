import { execFileSync } from 'child_process';

export const composePostgres = 'u-nest-api-postgres';

// Isolated runs use the immutable ID returned by docker run, never a name lookup.
export function testPostgresTarget(env: NodeJS.ProcessEnv = process.env): string {
  const id = env.SRVF_TEST_PG_ID;
  if (id === undefined) return composePostgres;
  if (id.length !== 64 || !/^[a-f0-9]+$/.test(id)) throw new Error('需要完整容器 ID');
  assertLocalEngine(env);
  return id;
}

export function assertLocalEngine(env: NodeJS.ProcessEnv): void {
  if (env.DOCKER_CONTEXT || !env.DOCKER_HOST?.startsWith('unix:///') || env.GITHUB_ACTIONS) {
    throw new Error('隔离测试需要明确的本机 Unix Docker 端点');
  }
}

const format = [
  '{{.Id}}',
  '{{.State.Running}}',
  '{{.Config.Image}}',
  '{{index .Config.Labels "srvf.test"}}',
  '{{json (index .NetworkSettings.Ports "5432/tcp")}}',
].join('|');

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

export function verifyTestPostgres(target: string): string | undefined {
  if (target !== testPostgresTarget()) throw new Error('测试容器选择发生变化');
  if (target === composePostgres) return;
  return isolatedPort(
    target,
    execFileSync('docker', ['container', 'inspect', '--format', format, target], {
      encoding: 'utf8',
      timeout: 5000,
    }),
  );
}

export function isolatedUrl(raw: string, port: string): string {
  const url = new URL(raw);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.pathname !== '/app_test' ||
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
