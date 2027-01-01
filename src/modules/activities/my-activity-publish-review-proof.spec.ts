import { ownedReviewQuery, pendingReviewsQuery } from './my-activity-publish-review.query';
import { measurePage } from '../../../test/helpers/my-activity-publish-review-proof.cases';

const audit = {
  'Relation Name': 'audit_logs',
  'Node Type': 'Bitmap Heap Scan',
  'Plan Rows': 12,
  'Actual Rows': 1,
  'Rows Removed by Filter': 499,
  'Actual Loops': 2,
  Filter: 'PRIVATE',
  Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': 'audit_logs_event_createdAt_idx' }],
};

function run(scans: object[], failAt = 3) {
  const once = { ...audit, 'Subplan Name': 'CTE by_review', 'Actual Loops': 1 };
  const page = [
    { id: 'PRIVATE', total: 2 },
    { id: 'PRIVATE', total: 2 },
  ];
  const query = jest
    .fn()
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce([{ diff: 0, copies: 2 }]);
  // current is second, third and sixth in the alternating sequence.
  for (let i = 1; i <= 6; i++) {
    const Plan = {
      'Node Type': 'Nested Loop',
      'Actual Rows': 2,
      'Actual Loops': 1,
      Plans: [
        { 'Relation Name': 'activity_publish_reviews' },
        once,
        ...(i === failAt ? scans : []),
      ],
    };
    query.mockResolvedValueOnce([{ 'QUERY PLAN': [{ Plan, 'Execution Time': i }] }]);
  }
  const tx = { $queryRaw: query } as unknown as Parameters<typeof measurePage>[0];
  return {
    query,
    result: measurePage(tx, { userId: 'PRIVATE', memberId: 'PRIVATE' }, 'history', 2),
  };
}

afterEach(() => {
  jest.restoreAllMocks();
});

it('identifies every repeated scan on the failing round without printing predicates or unknown labels', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const { query, result } = run([
    audit,
    { ...audit, 'Node Type': 'PRIVATE', 'Index Name': 'PRIVATE', 'Plan Rows': 'PRIVATE' },
  ]);
  await expect(result).rejects.toThrow(/Expected: false/);
  expect(query).toHaveBeenCalledTimes(6);
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0][0]).toBe('MY_PENDING_REVIEW_REPEAT_SCAN');
  const line = String(log.mock.calls[0][1]);
  expect(line).not.toContain('PRIVATE');
  const summary = JSON.parse(line) as { worker: unknown };
  expect(summary.worker).toEqual(expect.any(Number));
  expect(summary).toMatchObject({
    sample: 'history',
    round: 2,
    nodes: [
      { id: '0.1', byReview: true, repeated: false },
      {
        id: '0.2',
        byReview: false,
        repeated: true,
        scan: 'Bitmap Heap Scan',
        index: 'audit_logs_event_createdAt_idx',
        estimated: 12,
        rows: 1,
        filtered: 499,
        loops: 2,
      },
      { id: '0.3', repeated: true, scan: null, index: null, estimated: null },
    ],
  });
});

it('keeps the original failure if diagnostic output throws', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {
    throw new Error('output unavailable');
  });
  await expect(run([audit], 2).result).rejects.toThrow(/Expected: false/);
  expect(log).toHaveBeenCalledTimes(1);
});

it('leaves 499 per loop and 500 once alone and keeps both final summaries', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const { query, result } = run(
    [
      { ...audit, 'Actual Rows': 0 },
      { ...audit, 'Actual Loops': 1 },
    ],
    6,
  );
  await result;
  expect(query).toHaveBeenCalledTimes(9);
  expect(error).not.toHaveBeenCalled();
  expect(info).toHaveBeenCalledTimes(2);
  expect(info).toHaveBeenNthCalledWith(
    1,
    'MY_PENDING_REVIEW_COST',
    expect.stringContaining('"executionMs":[1,4,5]'),
  );
  expect(info).toHaveBeenNthCalledWith(
    2,
    'MY_PENDING_REVIEW_COST',
    expect.stringContaining('"executionMs":[2,3,6]'),
  );
});

it('bounds the other-resource receipt scan before joining candidates on list pages only', () => {
  const actor = { userId: 'synthetic-user', memberId: 'synthetic-member' };
  const list = pendingReviewsQuery(actor, { page: 2, pageSize: 2 });
  expect(list.sql).toMatch(/by_resource AS MATERIALIZED \(\s*SELECT s\.\* FROM submissions s/);
  expect(list.sql).toContain('jsonb_object_agg("activityId", true) FROM candidates');
  expect(list.sql).toContain('JOIN by_resource s ON s."resourceType"');
  expect(list.sql).not.toContain('JOIN submissions s ON');
  expect(list.sql).toContain("s.extra->>'reviewId' IS DISTINCT FROM c.id");
  expect(list.sql).toContain('UNION ALL');
  expect(list.sql).toContain('count(*) OVER (PARTITION BY id) AS copies');
  const locked = ownedReviewQuery(actor, {
    activityId: 'synthetic-activity',
    reviewId: 'synthetic-review',
  });
  expect(locked.sql).not.toContain('by_resource');
  expect(locked.sql).toContain('JOIN submissions s ON s."resourceType"');
});
