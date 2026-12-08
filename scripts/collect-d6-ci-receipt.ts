import { projectD6Event, type D6Event } from '../test/helpers/d6-ci-event';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  dockerLogs,
  projectE4NestedPlan,
  projectE4ServerLogs,
} from '../test/helpers/e4-same-backend-plan-diagnostic';

type RawNode = { 'Actual Total Time'?: number; Plans?: RawNode[] };
function receiptPlan(raw: unknown, durationMs: number) {
  const plan = projectE4NestedPlan(raw, durationMs);
  const data = raw as {
    Plan: RawNode;
    'Query Text'?: string;
    Triggers?: { 'Trigger Name'?: string }[];
  };
  const sql = data['Query Text'] ?? '';
  // Keep the existing bounded, allow-listed tree. Timings are per loop (PostgreSQL units).
  let index = 0;
  const timings = (node: RawNode) => {
    const time = node['Actual Total Time'];
    plan.nodes[index++].values.push(
      typeof time === 'number' && Number.isFinite(time) && time >= 0 ? time : null,
    );
    node.Plans?.forEach(timings);
  };
  timings(data.Plan);
  plan.role = /^\s*INSERT INTO "public"\."ActivitySettlementTimeCommandReceipt"/u.test(sql)
    ? 'RECEIPT_INSERT'
    : /astr_source_set_hash\(/u.test(sql) && /astr_bucket_content_hash\(/u.test(sql)
      ? 'RECEIPT_COMPLETENESS'
      : /WITH source_facts AS/u.test(sql)
        ? 'SOURCE_FACTS'
        : /astr_canonical_json\(item\)/u.test(sql)
          ? 'CANONICAL_JSON'
          : /SELECT encode\(sha256/u.test(sql)
            ? 'HASH'
            : 'NESTED';
  for (const [index, trigger] of plan.triggers.entries()) {
    if (data.Triggers?.[index]['Trigger Name'] === 'astcr_receipt_complete_guard')
      trigger.role = 'RECEIPT_COMPLETE';
  }
  return plan;
}

export async function collect(input: unknown[], logs = dockerLogs) {
  let events = input.map(projectD6Event).filter((event): event is D6Event => event !== undefined);
  // A CLI retry in the same workspace may contain an earlier prepare.
  events = events.slice(Math.max(0, events.map((e) => e.event).lastIndexOf('prepare')));
  const prepareOutcome = events.find((e) => e.event === 'prepare-end')?.outcome ?? 'interrupted';
  const start = events.find((e) => e.event === 'start');
  if (!start) return { status: 'NOT_REACHED', prepareOutcome };
  if (!start.pid) return { status: 'SETUP_UNAVAILABLE', prepareOutcome };
  const end = events.find((e) => e.event === 'end' && e.pid === start.pid);
  const samples = events.filter((e) => e.event === 'wait' && e.pid === start.pid);
  // If the worker died, never extend the window into a reused backend.
  const last = end ?? samples.at(-1) ?? start;
  const until = new Date(Date.parse(last.at) + 1).toISOString();
  const coverage = {
    prepareOutcome,
    waitSamples: samples.length,
    sampleIntervalMs: 250,
    sampleErrors: events.filter((e) => e.event === 'sample-unavailable').length,
    sampleLimitReached: events.some((e) => e.event === 'sample-limit'),
    firstSampleAt: samples[0]?.at ?? null,
    lastSampleAt: samples.at(-1)?.at ?? null,
    outcome: end?.outcome ?? 'interrupted',
    receiptWallMs: end?.elapsedMs ?? null,
  };
  try {
    let partialPlans = false;
    const plans = projectE4ServerLogs(await logs(start.at, until), start.pid, receiptPlan, () => {
      partialPlans = true;
    });
    return {
      ...coverage,
      partialPlans,
      status: plans.some((p) => p.role === 'RECEIPT_INSERT') ? 'CAPTURED' : 'NESTED_ONLY',
      // Positions match the existing E4 projection; expressions and bind values are never emitted.
      nodeFields: [
        'Actual Rows',
        'Actual Loops',
        'Plan Rows',
        'Plan Width',
        'Shared Hit Blocks',
        'Shared Read Blocks',
        'Temp Read Blocks',
        'Temp Written Blocks',
        'Sort Space Used',
        'Hash Batches',
        'Actual Total Time',
      ],
      plans,
    };
  } catch (error) {
    // Cancelled statements need not produce a completed plan. Preserve the separate
    // live wait samples, even if the server log was unavailable or exceeded its bound.
    return {
      ...coverage,
      status: 'PLAN_UNAVAILABLE',
      reason:
        error instanceof Error &&
        ['E4_LOG_MISSING', 'E4_LOG_UNCLOSED', 'E4_LOG_OUTPUT', 'E4_LOG_INPUT'].includes(
          error.message,
        )
          ? error.message
          : 'UNAVAILABLE',
      slowThresholdMs: 250,
    };
  }
}

export function readEvents(text: string): { events: D6Event[]; partial: boolean } {
  const events: D6Event[] = [];
  let partial = false;
  for (const line of text.trimEnd().split('\n')) {
    try {
      const row = projectD6Event(JSON.parse(line));
      if (!row) throw new Error();
      events.push(row);
    } catch {
      partial = true;
    }
  }
  return { events, partial };
}

if (require.main === module) {
  const dir = 'tmp/d6-receipt';
  const { events, partial } = readEvents(readFileSync(dir + '/events.jsonl', 'utf8'));
  writeFileSync(dir + '/safe-events.jsonl', events.map((e) => JSON.stringify(e) + '\n').join(''));
  void collect(events)
    .then((result) => {
      writeFileSync(
        dir + '/plans.json',
        JSON.stringify({ ...result, partialEvents: partial }) + '\n',
      );
      console.info('D6 receipt plan:', result.status);
    })
    .catch(() => {
      console.error('D6 receipt collection unavailable');
      process.exitCode = 1;
    });
}
