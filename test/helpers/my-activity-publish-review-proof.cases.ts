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
  'Relation Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Shared Hit Blocks': number;
  'Shared Read Blocks': number;
  'Temp Written Blocks': number;
  Plans?: Plan[];
};

async function measurePage(db: PrismaService, actor: { userId: string; memberId: string }) {
  const query = pendingReviewsQuery(actor, { page: 1, pageSize: 2 });
  const [row] = await db.$queryRaw<
    Array<{ 'QUERY PLAN': Array<{ Plan: Plan; 'Execution Time': number }> }>
  >(Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`);
  const [{ Plan: root, 'Execution Time': executionMs }] = row['QUERY PLAN'];
  expect(root['Actual Rows']).toBe(2);
  expect(root['Actual Loops']).toBe(1);
  const scans = (node: Plan): Plan[] => [
    ...(node['Relation Name'] ? [node] : []),
    ...(node.Plans ?? []).flatMap(scans),
  ];
  const relations = scans(root).map((node) => ({
    table: node['Relation Name'],
    scan: node['Node Type'],
    rows: node['Actual Rows'],
    loops: node['Actual Loops'],
  }));
  expect(relations.map((r) => r.table)).toEqual(
    expect.arrayContaining(['activity_publish_reviews', 'audit_logs']),
  );
  // Only aggregate diagnostics, never plan predicates or rows with synthetic identities.
  console.info(
    'MY_PENDING_REVIEW_COST',
    JSON.stringify({
      executionMs,
      sharedHits: root['Shared Hit Blocks'],
      sharedReads: root['Shared Read Blocks'],
      tempWrites: root['Temp Written Blocks'],
      relations,
    }),
  );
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
    await measurePage(db, { userId: user.id, memberId: member.id });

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
