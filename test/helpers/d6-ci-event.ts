// Only these event fields may leave the ephemeral runner. PostgreSQL extensions may
// supply custom wait names; keep unrecognized names as OTHER, never arbitrary text.
const waitTypes = new Set([
  'Lock',
  'LWLock',
  'IO',
  'Client',
  'IPC',
  'Timeout',
  'BufferPin',
  'Activity',
  'Extension',
]);
const waitEvents = new Set([
  'relation',
  'transactionid',
  'tuple',
  'advisory',
  'virtualxid',
  'extend',
  'object',
  'ClientRead',
  'ClientWrite',
  'DataFileRead',
  'DataFileWrite',
  'BufFileRead',
  'BufFileWrite',
  'BufferIO',
  'WALWrite',
  'WALSync',
  'BufferMapping',
  'BufferContent',
  'ProcArray',
  'LockManager',
]);

export type D6Event = {
  event: string;
  at: string;
  pid?: number | null;
  elapsedMs?: number;
  outcome?: string;
  reached?: boolean;
  type?: string | null;
  wait?: string | null;
  blockers?: number[];
};
function isPid(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483647
  );
}
function isMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 86_400_000;
}
function waitName(value: unknown, known: Set<string>) {
  return value === null ? null : typeof value === 'string' && known.has(value) ? value : 'OTHER';
}
export function projectD6Event(input: unknown): D6Event | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const { event, at, pid, elapsedMs, outcome, reached, type, wait, blockers } = input as Record<
    string,
    unknown
  >;
  if (
    typeof at !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(at) ||
    !Number.isFinite(Date.parse(at))
  )
    return undefined;
  switch (event) {
    case 'prepare':
      return { event, at };
    case 'prepare-end':
      return typeof reached === 'boolean' && (outcome === 'ok' || outcome === 'error')
        ? { event, at, reached, outcome }
        : undefined;
    case 'start':
      return pid === null || isPid(pid) ? { event, at, pid } : undefined;
    case 'end':
      return (pid === null || isPid(pid)) &&
        isMs(elapsedMs) &&
        (outcome === 'ok' || outcome === 'error')
        ? { event, at, pid, elapsedMs, outcome }
        : undefined;
    case 'sample-limit':
    case 'sample-unavailable':
      return isPid(pid) ? { event, at, pid } : undefined;
    case 'wait':
      if (
        !isPid(pid) ||
        !isMs(elapsedMs) ||
        !Array.isArray(blockers) ||
        blockers.length > 200 ||
        !blockers.every(isPid)
      )
        return undefined;
      return {
        event,
        at,
        pid,
        elapsedMs,
        type: waitName(type, waitTypes),
        wait: waitName(wait, waitEvents),
        blockers,
      };
    default:
      return undefined;
  }
}
