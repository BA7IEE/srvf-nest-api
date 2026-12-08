import { collect, readEvents } from '../../scripts/collect-d6-ci-receipt';

const at = '2026-01-01T00:00:00.000Z';
const events = [
  { event: 'start', at, pid: 17 },
  { event: 'wait', at, pid: 17, elapsedMs: 5, type: null, wait: null, blockers: [] },
  { event: 'end', at, pid: 17, outcome: 'ok', elapsedMs: 900 },
];
const secret = 'private-filter-value';
function frame(pid: number, query: string) {
  const raw = {
    'Query Text': query,
    Plan: {
      'Node Type': 'ModifyTable',
      'Actual Rows': 1,
      'Actual Loops': 1,
      'Actual Total Time': 895,
      Filter: secret,
    },
    Triggers: [{ 'Trigger Name': 'astcr_receipt_complete_guard', Calls: 1, Time: 888 }],
  };
  return (
    '2026-01-01 00:00:00.000 UTC [' +
    pid +
    '] LOG:  duration: 896 ms  plan:\n' +
    JSON.stringify(raw) +
    '\n'
  );
}

describe('D6 receipt CI collection', () => {
  it('associates only the target backend and exports safe plan fields', async () => {
    const result = await collect(
      events,
      async () =>
        frame(99, secret) +
        frame(17, 'INSERT INTO "public"."ActivitySettlementTimeCommandReceipt" ' + secret),
    );
    expect(result).toMatchObject({
      status: 'CAPTURED',
      waitSamples: 1,
      plans: [
        {
          role: 'RECEIPT_INSERT',
          durationMs: 896,
          triggers: [{ role: 'RECEIPT_COMPLETE', timeMs: 888 }],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(secret);
    if (!('plans' in result)) throw new Error('Expected a captured plan');
    expect(result.plans[0].nodes[0].values.at(-1)).toBe(895);
  });
  it('retains coverage if only nested plans completed before cancellation', async () => {
    const result = await collect(events.slice(0, 2), async () =>
      frame(17, 'internal expression ' + secret),
    );
    expect(result).toMatchObject({ status: 'NESTED_ONLY', outcome: 'interrupted', waitSamples: 1 });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it('distinguishes an absent plan and never emits a bare log exception', async () => {
    expect(await collect(events, async () => '')).toMatchObject({
      status: 'PLAN_UNAVAILABLE',
      reason: 'E4_LOG_MISSING',
    });
    const result = await collect(events, async () => {
      throw new Error(secret);
    });
    expect(result).toMatchObject({ status: 'PLAN_UNAVAILABLE', reason: 'UNAVAILABLE' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(await collect([])).toMatchObject({ status: 'NOT_REACHED' });
  });
  it('preserves complete events when a hard stop interrupts the last write', () => {
    expect(readEvents(JSON.stringify(events[0]) + '\n{"' + secret)).toEqual({
      events: [events[0]],
      partial: true,
    });
  });
  it('keeps already projected frames when the next same-backend frame is cut off', async () => {
    const truncated =
      '2026-01-01 00:00:00.000 UTC [17] LOG:  duration: 900 ms  plan:\n{"Query Text":"' + secret;
    const result = await collect(events, async () => frame(17, 'nested ' + secret) + truncated);
    expect(result).toMatchObject({
      status: 'NESTED_ONLY',
      partialPlans: true,
      plans: [{ role: 'NESTED' }],
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it('rejects unexpected values and projects safe fields before publishing events or plans', async () => {
    const lines = [
      { event: 'prepare', at, sql: secret },
      { event: 'end', at, pid: 17, outcome: secret, elapsedMs: 1 },
      { event: 'prepare-end', at, reached: true, outcome: secret },
      {
        event: 'wait',
        at,
        pid: 17,
        elapsedMs: 5,
        type: 'Lock',
        wait: secret,
        blockers: [23],
        raw: secret,
      },
      { event: 'start', at, pid: secret },
      { event: secret, at },
    ];
    const parsed = readEvents(lines.map((row) => JSON.stringify(row)).join('\n'));
    expect(parsed.partial).toBe(true);
    expect(parsed.events).toEqual([
      { event: 'prepare', at },
      { event: 'wait', at, pid: 17, elapsedMs: 5, type: 'Lock', wait: 'OTHER', blockers: [23] },
    ]);
    expect(JSON.stringify(await collect(lines))).not.toContain(secret);
  });
});
