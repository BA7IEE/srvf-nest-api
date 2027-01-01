import {
  clusterIdentity,
  containerFormat,
  imageTag,
  inspectTopology,
  networkFormat,
  type Docker,
  type Instance,
} from './test-postgres';

const label = 'srvf.test=isolated-pg16';
export function createArgs(name: string): string[] {
  return [
    'create',
    '--pull=never',
    '--name',
    name,
    '--label',
    label,
    '--network',
    name + '-internal',
    '--publish',
    '127.0.0.1::5432',
    '--env',
    'POSTGRES_PASSWORD',
    '--mount',
    'type=volume,destination=/var/lib/postgresql/data,volume-nocopy',
    imageTag,
    'postgres',
    '-c',
    'max_connections=200',
  ];
}

const fullId = /^[a-f0-9]{64}$/;
function checkCreated(docker: Docker, id: string, name: string, image: string): string {
  const value = docker(['container', 'inspect', '--format', containerFormat, id]).split('|');
  const volume = /^volume:\/var\/lib\/postgresql\/data:([0-9a-f]{64})$/.exec(value[8])?.[1];
  if (
    value[0] !== id ||
    value[2] !== imageTag ||
    value[3] !== 'isolated-pg16' ||
    value[5] !== '/' + name ||
    value[6] !== image ||
    value[7] !== '1' ||
    !volume ||
    value[12] !== name + '-internal'
  )
    throw new Error('新建容器或挂载不符');
  return volume;
}

export function provision(
  docker: Docker,
  request: Pick<Instance, 'name' | 'engine' | 'checkout' | 'scope'>,
  password: string,
  save: (record: Instance & { started: string }) => void,
): string {
  const { name } = request;
  const networkName = name + '-internal';
  const image = docker(['image', 'inspect', '--format', '{{.Id}}', imageTag]);
  if (!/^sha256:[0-9a-f]{64}$/.test(image)) throw new Error('缺少本机 PG16 镜像');
  const network = docker(['network', 'create', '--internal', '--label', label, networkName]);
  if (!fullId.test(network)) throw new Error('网络回执无效，保留现场');
  const emptyNetwork = () => {
    if (
      docker(['network', 'inspect', '--format', networkFormat, network]) !==
      [network, networkName, 'true', 'isolated-pg16', '0', ''].join('|')
    )
      throw new Error('非本次空专网，禁止操作');
  };
  let stage = '空专网';
  let verified: (Instance & { started: string }) | undefined;
  function exclusiveVolume(volume: string, id: string) {
    if (docker(['ps', '-aq', '--no-trunc', '--filter', 'volume=' + volume]) !== id)
      throw new Error('卷不独占');
  }
  try {
    emptyNetwork();
    // No volume source is accepted. Docker allocates the anonymous volume at create.
    stage = '完整容器 ID';
    const id = docker(createArgs(name), password);
    if (!fullId.test(id)) throw new Error('容器回执无效');
    stage = '新卷、标签和容器归属';
    const volume = checkCreated(docker, id, name, image);
    stage = '启动回执';
    if (docker(['start', id]) !== id) throw new Error('启动结果不明');
    const identity = { ...request, image, network, id };
    stage = '运行拓扑及卷归属';
    const facts = inspectTopology(docker, identity);
    if (facts.volume !== volume) throw new Error('卷已变更');
    exclusiveVolume(volume, id);
    stage = '就绪';
    // The entrypoint's temporary init server only listens on a socket.
    docker([
      'exec',
      id,
      'sh',
      '-ec',
      'for i in 1 2 3 4 5 6 7 8; do pg_isready -q -h 127.0.0.1 -U postgres -d postgres && exit 0; sleep 1; done; exit 1',
    ]);
    stage = 'PG16 集群标识';
    const cluster = clusterIdentity(docker, id);
    stage = '空实例';
    if (
      docker([
        'exec',
        id,
        'psql',
        '-X',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-Atqc',
        "SELECT NOT EXISTS (SELECT FROM pg_database WHERE datname NOT IN ('template0','template1','postgres')) AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname <> 'postgres' AND rolname !~ '^pg_')",
      ]) !== 't'
    )
      throw new Error('专库不是空实例');
    verified = { ...identity, ...facts, cluster };
    stage = '保存回执';
    save(verified);
    return id;
  } catch (failure) {
    // An incomplete start cannot prove an empty cluster or exclude other users.
    const keep = (reason: string) =>
      new Error('专库启动失败，保留现场，未确认' + reason + '，资源 ' + name + ' / ' + network);
    if (!verified) throw keep(stage);
    if (!(failure instanceof Error) || (failure as NodeJS.ErrnoException).code === 'EEXIST')
      throw keep('本批回执独占');
    const { id, volume, cluster, port, started } = verified;
    try {
      stage = '运行容器、专网和卷的独占归属';
      const facts = inspectTopology(docker, verified);
      if (facts.volume !== volume || facts.port !== port || facts.started !== started)
        throw keep(stage);
      exclusiveVolume(volume, id);
      stage = '同一集群';
      if (clusterIdentity(docker, id) !== cluster) throw keep(stage);
      stage = '无其他会话、预备事务和新增数据库或角色';
      if (
        docker([
          'exec',
          id,
          'psql',
          '-X',
          '-U',
          'postgres',
          '-d',
          'postgres',
          '-Atqc',
          "SELECT NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND (datname IS NOT NULL OR backend_type IN ('client backend','walsender'))) AND NOT EXISTS (SELECT FROM pg_prepared_xacts) AND NOT EXISTS (SELECT FROM pg_database WHERE datname NOT IN ('template0','template1','postgres')) AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname <> 'postgres' AND rolname !~ '^pg_')",
        ]) !== 't'
      )
        throw keep(stage);
      stage = '无其他容器执行者';
      if (
        docker([
          'container',
          'inspect',
          '--format',
          '{{if .ExecIDs}}busy{{else}}idle{{end}}',
          id,
        ]) !== 'idle'
      )
        throw keep(stage);
      // -1 disables Docker's timeout-to-KILL fallback. CLI timeout means retain, never retry.
      stage = '正常停止';
      if (docker(['stop', '--timeout', '-1', id]) !== id) throw keep(stage);
      stage = '已正常退出的原容器和卷';
      const stopped = docker([
        'container',
        'inspect',
        '--format',
        containerFormat + '|{{.State.Status}}|{{.State.ExitCode}}',
        id,
      ]).split('|');
      if (
        stopped.length !== 17 ||
        stopped[0] !== id ||
        stopped[1] !== 'false' ||
        stopped[2] !== imageTag ||
        stopped[3] !== 'isolated-pg16' ||
        stopped[5] !== '/' + name ||
        stopped[6] !== image ||
        stopped[7] !== '1' ||
        stopped[8] !== 'volume:/var/lib/postgresql/data:' + volume ||
        stopped[12] !== networkName ||
        stopped[13] !== '0' ||
        stopped[14] !== started ||
        stopped[15] !== 'exited' ||
        stopped[16] !== '0'
      )
        throw keep(stage);
      exclusiveVolume(volume, id);
      stage = '停止后专网无其他端点';
      emptyNetwork();
      stage = '容器及匿名卷回收结果';
      if (docker(['rm', '-v', id]) !== id) throw keep(stage);
      if (docker(['volume', 'ls', '-q', '--filter', 'name=' + volume]) !== '') throw keep(stage);
      stage = '空专网回收结果';
      emptyNetwork();
      if (docker(['network', 'rm', network]) !== network) throw keep(stage);
    } catch {
      throw keep(stage);
    }
    throw new Error('专库回执保存失败，已回收本次确认的资源');
  }
}
