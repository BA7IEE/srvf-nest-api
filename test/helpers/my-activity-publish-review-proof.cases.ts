import { Prisma } from '@prisma/client';
import type request from 'supertest';
import type { PrismaService } from '../../src/database/prisma.service';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { submissionIdentityDigest } from '../../src/modules/activities/activity-publish-review-identity';
import {
  pendingReviewsQuery,
  submissionIdentityDigestSql,
} from '../../src/modules/activities/my-activity-publish-review.query';
import { submissionAudit } from './activity-review-visibility.fixture';
import { expectBizError } from './biz-code.assert';

type Surface = 'admin' | 'app';
type Fixture = {
  db: PrismaService;
  activityTypeCode: string;
  organizationId: string;
  reviewerMemberId: string;
  reviewerUserId: string;
  sender: (key: string) => Promise<{ user: { id: string }; member: { id: string }; auth: string }>;
  list: (surface: Surface, auth: string, query: object) => request.Test;
  withdraw: (
    surface: Surface,
    auth: string,
    target: { id: string; activityId: string },
  ) => request.Test;
};

type Plan = {
  'Node Type': string;
  'Subplan Name'?: string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Plan Rows'?: number;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Join Filter'?: number;
  'Shared Hit Blocks': number;
  'Shared Read Blocks': number;
  'Shared Written Blocks': number;
  'Temp Read Blocks': number;
  'Temp Written Blocks': number;
  Plans?: Plan[];
};

// Only walk the failed EXPLAIN. The path identifies the parent and sibling position
// without logging aliases. Table statistics and ANALYZE timestamps aren't in this plan.
function reportRepeatedScan(root: Plan, sample: 'history' | 'many', round: number, total: number) {
  try {
    const scans = [
      'Seq Scan',
      'Index Scan',
      'Index Only Scan',
      'Bitmap Heap Scan',
      'Tid Scan',
      'Tid Range Scan',
    ];
    const indexes = [
      'audit_logs_pkey',
      'audit_logs_resourceType_resourceId_idx',
      'audit_logs_event_createdAt_idx',
      'audit_logs_actorUserId_createdAt_idx',
      'audit_logs_actorServicePrincipalId_createdAt_idx',
      'audit_logs_onBehalfOfUserId_createdAt_idx',
    ];
    const count = (value?: number) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
    const nodes: object[] = [];
    function visit(node: Plan, id: string, byReview: boolean) {
      const scoped = byReview || node['Subplan Name'] === 'CTE by_review';
      if (node['Relation Name'] === 'audit_logs') {
        const scan = node['Node Type'];
        const index = node['Index Name'] ?? node.Plans?.[0]?.['Index Name'];
        const rows = node['Actual Rows'];
        const filtered = node['Rows Removed by Filter'] ?? 0;
        const loops = node['Actual Loops'];
        nodes.push({
          id,
          byReview: scoped,
          repeated: loops > 1 && rows + filtered >= 500,
          scan: scans.includes(scan) ? scan : null,
          index: index && indexes.includes(index) ? index : null,
          estimated: count(node['Plan Rows']),
          rows: count(rows),
          filtered: count(filtered),
          loops: count(loops),
        });
      }
      node.Plans?.forEach((child, i) => visit(child, `${id}.${i}`, scoped));
    }
    visit(root, '0', false);
    const worker = process.env.JEST_WORKER_ID ?? '';
    console.error(
      'MY_PENDING_REVIEW_REPEAT_SCAN',
      JSON.stringify({
        sample,
        mode: 'current',
        round: round + 1,
        total: count(total),
        worker: /^[1-9]\d*$/.test(worker) ? count(Number(worker)) : null,
        nodes,
      }),
    );
  } catch {
    // A diagnostic failure must never replace the original Jest assertion.
  }
}

// Compare only the changed evidence join with 2c4ab144. All Prisma parameters stay bound.
function previousJoin(query: Prisma.Sql) {
  const original = query.strings.map((part) =>
    part
      .replace('JOIN by_resource s ON', 'JOIN submissions s ON')
      .replace(/WHERE EXISTS \(SELECT 1 FROM candidates\)\s+AND success/, 'WHERE success')
      .replace(
        /\), by_review AS MATERIALIZED \([\s\S]*?SELECT \* FROM by_review/,
        `), related AS (
      SELECT c.id, s.* FROM candidates c
      JOIN submissions s ON s.extra->>'reviewId' = c.id`,
      ),
  );
  const previous = Prisma.sql(original, ...query.values);
  expect(previous.sql).not.toContain('by_review');
  expect(previous.sql).not.toContain('by_resource');
  expect(previous.sql).toContain('JOIN submissions s ON s."resourceType"');
  expect(previous.sql).toContain("JOIN submissions s ON s.extra->>'reviewId' = c.id");
  return previous;
}

function receipts(query: Prisma.Sql) {
  const boundary = '), owners AS (';
  const n = query.strings.findIndex((part) => part.includes(boundary));
  if (n < 0) throw new Error('Missing receipt CTE');
  const end = query.strings[n].split(boundary)[0] + ') SELECT * FROM receipts';
  return Prisma.sql([...query.strings.slice(0, n), end], ...query.values.slice(0, n));
}

export async function measurePage(
  tx: Prisma.TransactionClient,
  actor: { userId: string; memberId: string },
  sample: 'history' | 'empty' | 'many',
  total: number,
) {
  const full = pendingReviewsQuery(actor, { page: 1, pageSize: 100 });
  const actual = await tx.$queryRaw<{ id: string | null; total: number }[]>(full);
  expect(actual).toEqual(await tx.$queryRaw(previousJoin(full)));
  expect(actual.filter((row) => row.id !== null)).toHaveLength(total);
  expect(actual.map((row) => row.total)).toEqual(Array<number>(Math.max(1, total)).fill(total));

  // Compare the multiset before eligibility checks too. Losing either copy of a duplicate
  // could otherwise be hidden by a different reason for denying the same review.
  const prior = receipts(previousJoin(full));
  const current = receipts(full);
  const [comparison] = await tx.$queryRaw<{ diff: number; copies: number }[]>`
    WITH old_rows AS (${prior}), new_rows AS (${current}), delta AS (
      (SELECT * FROM old_rows EXCEPT ALL SELECT * FROM new_rows)
      UNION ALL
      (SELECT * FROM new_rows EXCEPT ALL SELECT * FROM old_rows)
    )
    SELECT (SELECT count(*)::int FROM delta) AS diff,
      (SELECT count(*)::int FROM new_rows WHERE copies > 1) AS copies`;
  expect(comparison.diff).toBe(0);
  if (sample === 'history') expect(comparison.copies).toBeGreaterThan(0);

  const page = pendingReviewsQuery(actor, { page: 1, pageSize: 2 });
  const queries = { previous: previousJoin(page), current: page };
  const times = { previous: [] as number[], current: [] as number[] };
  const order = ['previous', 'current'] as const;
  // Alternate on the same snapshot. Check work performed, never elapsed time.
  for (let round = 0; round < 3; round++) {
    for (const mode of round % 2 ? [...order].reverse() : order) {
      const [row] = await tx.$queryRaw<
        Array<{ 'QUERY PLAN': Array<{ Plan: Plan; 'Execution Time': number }> }>
      >(Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${queries[mode]}`);
      const [{ Plan: root, 'Execution Time': executionMs }] = row['QUERY PLAN'];
      expect(root['Actual Rows']).toBe(total === 0 ? 1 : 2);
      expect(root['Actual Loops']).toBe(1);
      times[mode].push(executionMs);
      const relations: Array<{
        table: string;
        parent: string;
        scan: string;
        index?: string;
        byReview: boolean;
        rows: number;
        loops: number;
        filtered: number;
      }> = [];
      let joinFiltered = 0;
      function visit(node: Plan, parent = 'root', byReview = false) {
        const scoped = byReview || node['Subplan Name'] === 'CTE by_review';
        const table = node['Relation Name'];
        joinFiltered += (node['Rows Removed by Join Filter'] ?? 0) * node['Actual Loops'];
        if (table)
          relations.push({
            table,
            parent,
            scan: node['Node Type'],
            index: node['Index Name'] ?? node.Plans?.[0]?.['Index Name'],
            byReview: scoped,
            rows: node['Actual Rows'],
            loops: node['Actual Loops'],
            filtered: node['Rows Removed by Filter'] ?? 0,
          });
        for (const child of node.Plans ?? []) visit(child, node['Node Type'], scoped);
      }
      visit(root);
      expect(relations.map((r) => r.table)).toEqual(
        expect.arrayContaining(['activity_publish_reviews', 'audit_logs']),
      );
      const audit = relations.filter((r) => r.table === 'audit_logs');
      if (mode === 'current') {
        if (sample === 'empty') expect(audit.every((r) => r.loops === 0)).toBe(true);
        else {
          expect(audit.filter((r) => r.byReview).reduce((count, r) => count + r.loops, 0)).toBe(1);
          const repeated = audit.some((r) => r.loops > 1 && r.rows + r.filtered >= 500);
          if (repeated) reportRepeatedScan(root, sample, round, total);
          expect(repeated).toBe(false);
        }
      }
      if (round !== 2) continue;
      // Aggregate diagnostics only. Do not print predicates, bound parameters or row values.
      console.info(
        'MY_PENDING_REVIEW_COST',
        JSON.stringify({
          sample,
          mode,
          total,
          ...comparison,
          executionMs: times[mode],
          joinFiltered,
          sharedHits: root['Shared Hit Blocks'],
          sharedReads: root['Shared Read Blocks'],
          sharedWrites: root['Shared Written Blocks'],
          tempReads: root['Temp Read Blocks'],
          tempWrites: root['Temp Written Blocks'],
          relations,
        }),
      );
    }
  }
}

export function registerPendingReviewProofCases(getFixture: () => Fixture) {
  it('matches the server submission serializer in PostgreSQL, including JSON escapes and SQL NULL', async () => {
    const { db } = getFixture();
    const [{ version }] = await db.$queryRaw<{ version: string }[]>`
      SELECT current_setting('server_version') AS version`;
    const values = [
      'cl9z3a8b00000abcd1234efgh',
      '中文队员😀',
      '"引号"\\斜线',
      '\b\f\n\r\t\u0001\u000b\u001f',
      '',
    ];
    const sqlValue = (v: string | null) => Prisma.sql`${v}`;
    const calculate = async (
      review: string | null,
      account: string | null,
      member: string | null,
    ) => {
      const digest = submissionIdentityDigestSql(
        sqlValue(review),
        sqlValue(account),
        sqlValue(member),
      );
      const [row] = await db.$queryRaw<{ digest: string | null }[]>(
        Prisma.sql`SELECT ${digest} AS digest`,
      );
      return row.digest;
    };
    for (const v of values) {
      const args = ['r-' + v, 'u-' + v, 'm-' + v] as const;
      expect(await calculate(...args)).toBe(submissionIdentityDigest(...args));
    }
    expect(await calculate(null, 'a', 'm')).toBeNull();
    expect(await calculate('r', null, 'm')).toBeNull();
    expect(await calculate('r', 'a', null)).toBeNull();
    console.info('MY_PENDING_REVIEW_SERIALIZATION', { version, strings: values.length, nulls: 3 });
  });

  it('proves every row before pagination and refuses conflicts on both read and write', async () => {
    const {
      db,
      sender,
      list,
      withdraw,
      activityTypeCode,
      organizationId,
      reviewerMemberId,
      reviewerUserId,
    } = getFixture();
    const { user, member, auth } = await sender('proof');
    const at = new Date('2026-03-20T10:00:00.000Z');
    const before = new Date(at.getTime() - 5000);
    const after = new Date(at.getTime() + 5000);
    const activities: Prisma.ActivityCreateManyInput[] = [];
    const rows: Prisma.ActivityPublishReviewCreateManyInput[] = [];
    const events: Prisma.AuditLogCreateManyInput[] = [];
    const owners: Prisma.ActivityResponsibilityAssignmentCreateManyInput[] = [];
    const rejected: { id: string; activityId: string }[] = [];

    function candidate(
      key: string,
      version: number,
      kind: 'initial' | 'change' = 'initial',
      title: string | number | null = '送审标题',
      invalid = false,
    ) {
      const activityId = 'proof-activity-' + key;
      activities.push({
        id: activityId,
        title: '今天的活动标题不能补到旧快照',
        activityTypeCode,
        organizationId,
        startAt: new Date('2099-10-01'),
        endAt: new Date('2099-10-02'),
        location: '合成地点',
        statusCode: kind === 'initial' ? 'draft' : 'published',
        initiatorMemberId: kind === 'initial' ? member.id : reviewerMemberId,
      });
      const row = {
        id: 'proof-review-' + key,
        activityId,
        requestType: kind,
        requestVersion: version,
        baseRevision: 0,
        status: 'pending',
        submittedByUserId: user.id,
        submittedAt: at,
        createdAt: invalid ? after : at,
        snapshot: { activity: title === null ? {} : { title }, confidential: '绝不外露' },
      };
      rows.push(row);
      if (invalid) rejected.push({ id: row.id, activityId });
      return row;
    }
    type Row = ReturnType<typeof candidate>;
    function receipt(row: Row, patch: Prisma.InputJsonObject = {}, legacy = false) {
      const submit = submissionAudit(row, member.id);
      const { submissionIdentityDigest: frozen, ...details } = submit.context.extra;
      const event = {
        actorUserId: user.id,
        resourceType: 'activity',
        resourceId: row.activityId,
        event: 'activity.publish',
        success: true,
        context: {
          requestId: 'self-proof',
          ip: null,
          ua: null,
          extra: { ...details, ...(legacy ? {} : { submissionIdentityDigest: frozen }), ...patch },
        },
      };
      events.push(event);
      return event;
    }
    function owner(row: Row, memberId: string, startedAt: Date, endedAt: Date | null) {
      owners.push({
        activityId: row.activityId,
        memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        assignedByUserId: user.id,
        source: 'transfer',
        startedAt,
        endedAt,
        status: endedAt ? 'ended' : 'active',
      });
    }

    // One old R1 and the real pending request can share a timestamp. Include a long history
    // on this same resource so receipt joins and pagination have to discard the exact old rows.
    const current = candidate('new', 501);
    receipt(current);
    const history = Array.from({ length: 500 }, (_, i) => ({
      ...current,
      id: 'proof-closed-' + i,
      requestVersion: i + 1,
      status: 'withdrawn',
    }));
    for (const old of history) {
      rows.push(old);
      receipt(old);
    }
    const fixedChange = candidate('frozen', 7, 'change', '原变更');
    receipt(fixedChange); // the frozen identity does not require surviving owner intervals
    const ended = candidate('ended', 7, 'change', null);
    owner(ended, member.id, before, after);
    owner(ended, reviewerMemberId, after, null);
    receipt(ended, {}, true);
    const versionOnly = candidate('old-version', 4, 'initial', 123);
    receipt(versionOnly, { requestVersion: 3 }, true);
    const oldChange = candidate('old-change', 3, 'change', '   ');
    owner(oldChange, member.id, before, after);
    receipt(oldChange, { requestVersion: 2 }, true);
    const absent = candidate('missing', 2, 'initial', null);
    const absentChange = candidate('missing-change', 1, 'change', '旧变更');
    owner(absentChange, member.id, before, after);
    // A failed attempt is not a second successful receipt.
    receipt(current, { submissionIdentityDigest: null }).success = false;

    const bad = (key: string, type: 'initial' | 'change' = 'initial') =>
      candidate('bad-' + key, 2, type, '不可见', true);
    const malformed: Record<string, Prisma.InputJsonObject> = {
      null: { submissionIdentityDigest: null },
      malformed: { submissionIdentityDigest: 42 },
      mismatch: { submissionIdentityDigest: 'a'.repeat(64) },
      version: { requestVersion: 1 },
      numericString: { requestVersion: '2' },
      reviewKey: { reviewId: 'unrelated-review' },
      displaced: { reviewId: null },
      type: { requestType: 'change' },
      direct: { directPublish: true },
      boolString: { directPublish: 'false' },
    };
    for (const [key, patch] of Object.entries(malformed)) receipt(bad(key), patch);
    for (const [key, patch] of Object.entries({
      wrongType: { requestType: 'change' },
      wrongFlag: { directPublish: true },
      versionString: { requestVersion: '2' },
      versionNull: { requestVersion: null },
    }))
      receipt(bad(key), patch, true);
    receipt(bad('account')).actorUserId = reviewerUserId;
    receipt(bad('old-account'), {}, true).actorUserId = reviewerUserId;
    receipt(bad('resource')).resourceId = 'other-activity';
    const duplicate = bad('duplicate');
    receipt(duplicate);
    receipt(duplicate);
    const conflict = bad('conflict');
    receipt(conflict);
    receipt(conflict, { submissionIdentityDigest: null }).actorUserId = reviewerUserId;
    receipt(bad('transferred'));
    activities[activities.length - 1].initiatorMemberId = reviewerMemberId;
    receipt(bad('deleted'));
    activities[activities.length - 1].deletedAt = after;
    const direct = bad('direct-publish', 'change');
    Object.assign(direct, {
      directPublish: true,
      status: 'approved',
      reviewedByUserId: user.id,
      reviewedAt: at,
    });
    const wrongOwner = bad('wrong-owner', 'change');
    owner(wrongOwner, reviewerMemberId, before, null);
    const contradicted = bad('frozen-owner', 'change');
    receipt(contradicted);
    owner(contradicted, reviewerMemberId, before, null);
    const gap = bad('gap', 'change');
    owner(gap, member.id, after, null);
    for (const second of [member.id, reviewerMemberId]) {
      const tied = bad(second === member.id ? 'same-tie' : 'tie', 'change');
      owner(tied, member.id, before, at);
      owner(tied, second, at, null);
    }
    const other = candidate('different-account', 1);
    other.submittedByUserId = reviewerUserId;
    rejected.push(other);
    await db.activity.createMany({ data: activities });
    await db.activityPublishReview.createMany({ data: rows });
    await db.activityResponsibilityAssignment.createMany({ data: owners });
    await db.auditLog.createMany({ data: events });

    const valid = [current, fixedChange, ended, versionOnly, oldChange, absent, absentChange];
    const expected = valid.map((row) => {
      const { id, activityId, requestVersion, requestType } = row;
      const title = row.snapshot.activity.title;
      return {
        id,
        activityId,
        requestVersion,
        requestType,
        submittedAt: at.toISOString(),
        title: typeof title === 'string' && title.trim() ? title : null,
      };
    });
    expect(rejected.length).toBeGreaterThan(20);
    for (const surface of ['app', 'admin'] as const) {
      for (const page of [1, 2, 3, 4, 5, 1]) {
        const offset = (page - 1) * 2;
        const result = await list(surface, auth, { page, pageSize: 2 }).expect(200);
        expect(result.body.data).toEqual({
          page,
          pageSize: 2,
          total: expected.length,
          items: expected.slice(offset, offset + 2),
        });
      }
      const full = await list(surface, auth, {}).expect(200);
      expect(full.body.data).toEqual({
        page: 1,
        pageSize: 20,
        total: expected.length,
        items: expected,
      });
    }
    const many = await sender('many');
    const bulk = { userId: many.user.id, memberId: many.member.id };
    await db.$transaction(
      async (tx) => {
        await measurePage(tx, { userId: user.id, memberId: member.id }, 'history', expected.length);
        await measurePage(tx, bulk, 'empty', 0);
        const batch = Array.from({ length: 64 }, (_, i) => ({
          ...current,
          id: 'bulk-review-' + i,
          activityId: 'bulk-activity-' + i,
          submittedByUserId: bulk.userId,
        }));
        await tx.activity.createMany({
          data: batch.map((item) => ({
            ...activities[0],
            id: item.activityId,
            initiatorMemberId: bulk.memberId,
          })),
        });
        await tx.activityPublishReview.createMany({ data: batch });
        await tx.auditLog.createMany({
          data: batch.map((item) => ({
            ...events[0],
            ...submissionAudit(item, bulk.memberId),
          })),
        });
        await measurePage(tx, bulk, 'many', batch.length);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    const state = () =>
      Promise.all([
        db.activityPublishReview.findMany({
          where: { id: { startsWith: 'proof-review-' } },
          orderBy: { id: 'asc' },
        }),
        db.auditLog.findMany({
          where: { resourceId: { startsWith: 'proof-activity-' } },
          orderBy: { id: 'asc' },
          select: { id: true },
        }),
      ]);
    const unchanged = await state();
    expectBizError(
      await withdraw('app', auth, history[0]),
      BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
    );
    for (const [index, target] of rejected.entries()) {
      expectBizError(
        await withdraw(index % 2 ? 'app' : 'admin', auth, target),
        BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
      );
    }
    expect(await state()).toEqual(unchanged);
    for (const [index, target] of valid.entries()) {
      const response = await withdraw(index % 2 ? 'admin' : 'app', auth, target).expect(200);
      expect(response.body.data).toEqual({
        id: target.id,
        activityId: target.activityId,
        requestVersion: target.requestVersion,
        requestType: target.requestType,
        status: 'withdrawn',
      });
    }
    const empty = await list('app', auth, {}).expect(200);
    expect(empty.body.data).toEqual({ page: 1, pageSize: 20, total: 0, items: [] });
    // Once closed, a legacy ownership inference is no longer available.
    expectBizError(
      await withdraw('admin', auth, absent),
      BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
    );
  });
}
