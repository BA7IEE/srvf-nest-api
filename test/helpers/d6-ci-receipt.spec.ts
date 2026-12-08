import { collect, readEvents } from '../../scripts/collect-d6-ci-receipt';

const at = '2026-01-01T00:00:00.000Z';
const events = [
  { event: 'start', at, pid: 17 },
  { event: 'wait', at, pid: 17 },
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
});
