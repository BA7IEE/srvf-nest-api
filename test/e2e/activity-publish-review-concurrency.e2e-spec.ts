import { ActivityWorkflowQueryService } from '../../src/modules/activities/activity-workflow-query.service';
import { ActivityPublishReviewAuditRecorder } from '../../src/modules/activities/activity-publish-review-audit-recorder';
import { activityMapPoint, sessionMapPoint } from '../helpers/activity-map-location.fixture';
import type { INestApplication } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { BizException } from '../../src/common/exceptions/biz.exception';
import { PrismaService } from '../../src/database/prisma.service';
import { ActivityPublishReviewService } from '../../src/modules/activities/activity-publish-review.service';
import { createTestUser } from '../fixtures/users.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

async function waitForActivityLockWaiters(prisma: PrismaService, expected: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const [row] = await prisma.$queryRaw<Array<{ waitingCount: number }>>`
      SELECT count(*)::int AS "waitingCount"
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND query LIKE '%SELECT id FROM "Activity"%'
    `;
    if ((row?.waitingCount ?? 0) >= expected) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`expected at least ${expected} Activity row-lock waiter(s)`);
}

describe('activity publish review multi-instance concurrency', () => {
  let appA: INestApplication;
  let appB: INestApplication;
  let prismaA: PrismaService;
  let prismaB: PrismaService;
  let reviewServiceA: ActivityPublishReviewService;
  let reviewServiceB: ActivityPublishReviewService;
  let reviewer: CurrentUserPayload;
  let creator: CurrentUserPayload;
  let organizationId: string;
  let sequence = 0;
  const previousGate = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    appA = await createTestApp();
    appB = await createTestApp();
    await resetDb(appA);
    prismaA = appA.get(PrismaService);
    prismaB = appB.get(PrismaService);
    reviewServiceA = appA.get(ActivityPublishReviewService);
    reviewServiceB = appB.get(ActivityPublishReviewService);
    await seedActivityResponsibilitySystemRoles(appA);

    const reviewerUser = await createTestUser(appA, {
      username: 'activity-review-concurrency-reviewer',
      role: Role.SUPER_ADMIN,
    });
    reviewer = {
      id: reviewerUser.id,
      username: reviewerUser.username,
      role: reviewerUser.role,
      status: UserStatus.ACTIVE,
      memberId: null,
    };
    const creatorUser = await createTestUser(appA, {
      username: 'activity-review-concurrency-creator',
      role: Role.ADMIN,
    });
    const creatorMember = await prismaA.member.create({
      data: {
        memberNo: 'activity-review-concurrency-member',
        ...memberIdentityData('并发发布发起人'),
        gradeCode: 'level-2',
      },
      select: { id: true },
    });
    await prismaA.user.update({
      where: { id: creatorUser.id },
      data: { memberId: creatorMember.id },
    });
    creator = {
      id: creatorUser.id,
      username: creatorUser.username,
      role: creatorUser.role,
      status: UserStatus.ACTIVE,
      memberId: creatorMember.id,
    };

    const root = await prismaA.organization.create({
      data: { name: '并发发布根组织', nodeTypeCode: 'activity-review-root' },
      select: { id: true },
    });
    const organization = await prismaA.organization.create({
      data: {
        name: '并发发布执行组织',
        nodeTypeCode: 'activity-review-team',
        parentId: root.id,
      },
      select: { id: true },
    });
    organizationId = organization.id;
    await prismaA.organizationClosure.createMany({
      data: [
        { ancestorId: root.id, descendantId: root.id, depth: 0 },
        { ancestorId: root.id, descendantId: organization.id, depth: 1 },
        { ancestorId: organization.id, descendantId: organization.id, depth: 0 },
      ],
    });
    const activityType = await prismaA.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    await prismaA.dictItem.create({
      data: {
        typeId: activityType.id,
        code: 'activity-review-concurrency',
        label: '并发评审活动',
      },
    });
  });

  afterAll(async () => {
    await Promise.all([appA.close(), appB.close()]);
    if (previousGate === undefined) {
      delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
    } else {
      process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = previousGate;
    }
  });

  async function createReviewDraft(registrationDeadline: Date | null = null, version?: number) {
    sequence += 1;
    const activity = await prismaA.activity.create({
      data: {
        registrationDeadline,
        ...(version === 7
          ? { metricRequirementCode: 'not_required', metricSelectionRevision: 1 }
          : {}),
        title: `并发发布活动 ${sequence}`,
        activityTypeCode: 'activity-review-concurrency',
        organizationId,
        initiatorMemberId: creator.memberId,
        startAt: new Date('2099-09-01T01:00:00.000Z'),
        endAt: new Date(version ? '2099-09-01T09:00:00.000Z' : '2099-09-01T05:00:00.000Z'),
        location: '深圳',
        ...activityMapPoint,
        statusCode: 'draft',
      },
      select: { id: true },
    });
    await prismaA.activitySession.create({
      data: {
        activityId: activity.id,
        code: `concurrency-session-${sequence}`,
        name: '并发发布场次',
        startAt: new Date('2099-09-01T01:00:00.000Z'),
        endAt: new Date('2099-09-01T05:00:00.000Z'),
        locationText: '深圳会场',
        ...sessionMapPoint,
        checkInOpenAt: new Date('2099-09-01T00:30:00.000Z'),
        checkInCloseAt: new Date('2099-09-01T02:00:00.000Z'),
        checkOutOpenAt: new Date('2099-09-01T03:00:00.000Z'),
        checkOutCloseAt: new Date('2099-09-01T05:00:00.000Z'),
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
    });
    if (version)
      await prismaA.activitySession.create({
        data: {
          activityId: activity.id,
          code: 'later-' + sequence,
          name: '第二场',
          startAt: new Date('2099-09-01T06:00:00.000Z'),
          endAt: new Date('2099-09-01T09:00:00.000Z'),
          locationText: '深圳会场',
          ...sessionMapPoint,
          checkInOpenAt: new Date('2099-09-01T05:30:00.000Z'),
          checkInCloseAt: new Date('2099-09-01T07:00:00.000Z'),
          checkOutOpenAt: new Date('2099-09-01T08:00:00.000Z'),
          checkOutCloseAt: new Date('2099-09-01T09:00:00.000Z'),
          locationRequired: false,
          locationPolicySourceCode: 'session',
          statusCode: 'scheduled',
        },
      });
    return activity.id;
  }

  async function createPendingReview(): Promise<{ activityId: string; reviewId: string }> {
    const activity = { id: await createReviewDraft() };
    const review = await reviewServiceA.submitInitial(activity.id, creator, {
      requestId: `activity-review-concurrency-${sequence}`,
      ip: null,
      ua: null,
    });
    return { activityId: activity.id, reviewId: review.id };
  }

  it.each(['session', 'position'])(
    '确认后另端只改 %s，等到根锁后拒绝旧内容，重读方可提交',
    async (field) => {
      const id = await createReviewDraft(null, 7);
      const session = await prismaA.activitySession.findFirstOrThrow({
        where: { activityId: id },
        orderBy: { startAt: 'desc' },
      });
      const position = await prismaA.activitySessionPosition.create({
        data: {
          activityId: id,
          sessionId: session.id,
          name: '原岗位',
          code: 'post',
          attendanceRoleCode: 'volunteer',
        },
      });
      const read = (include = true) =>
        appA
          .get(ActivityWorkflowQueryService)
          .detail(id, creator.memberId!, creator, undefined, include);
      expect((await read(false)).initialDraftConfirmation).toBeUndefined();
      const before = await read();
      const shown = before.initialDraftConfirmation!;
      expect(shown.sessions).toHaveLength(2);
      expect(shown.positions).toMatchObject([
        { positionId: position.id, sessionId: session.id, name: '原岗位' },
      ]);
      expect(shown.registrationForm).toBeNull();
      const meta = { requestId: 'confirmed-' + id, ip: null, ua: null };
      const command = {
        operationKey: 'checked-' + id,
        confirmation: true,
        expectedRegistrationFormVersion: null,
      };
      const submit = (expectedInitialDraftHash: string) =>
        reviewServiceB.submitInitialProposal(
          id,
          { ...command, expectedInitialDraftHash },
          creator,
          meta,
        );
      const effects = async () => ({
        reviews: await prismaA.activityPublishReview.count({ where: { activityId: id } }),
        audits: await prismaA.auditLog.count({ where: { resourceId: id } }),
        notices: await prismaA.notificationOutboxIntent.count({ where: { aggregateId: id } }),
        rules: await prismaA.activityRuleSnapshot.count({ where: { activityId: id } }),
      });
      const empty = await effects();
      let pending!: ReturnType<typeof submit>;
      await prismaA.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Activity" WHERE id=${id} FOR UPDATE`;
        pending = submit(shown.hash);
        void pending.catch(() => undefined);
        await waitForActivityLockWaiters(prismaB, 1);
        if (field === 'session')
          await tx.activitySession.update({
            where: { id: session.id },
            data: { name: '另端新场次' },
          });
        else
          await tx.activitySessionPosition.update({
            where: { id: position.id },
            data: { name: '另端新岗位' },
          });
      });
      await expect(pending).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
      });
      expect(await effects()).toEqual(empty);
      const after = await read();
      expect(after.activity.updatedAt).toEqual(before.activity.updatedAt);
      const fresh = after.initialDraftConfirmation!;
      expect(fresh.hash).not.toBe(shown.hash);
      expect(fresh.sessions.find((row) => row.sessionId === session.id)?.name).toBe(
        field === 'session' ? '另端新场次' : session.name,
      );
      expect(fresh.positions[0].name).toBe(field === 'position' ? '另端新岗位' : position.name);
      const fail = jest
        .spyOn(appB.get(ActivityPublishReviewAuditRecorder), 'log')
        .mockRejectedValueOnce(new Error('synthetic audit failure'));
      try {
        await expect(submit(fresh.hash)).rejects.toThrow('synthetic audit failure');
        expect(await effects()).toEqual(empty);
      } finally {
        fail.mockRestore();
      }
      const accepted = await submit(fresh.hash);
      expect(accepted.status).toBe('pending');
      const once = await effects();
      expect(once).toEqual({ ...empty, reviews: 1, audits: empty.audits + 1 });
      expect((await submit(fresh.hash)).id).toBe(accepted.id);
      await expect(submit(shown.hash)).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
      });
      await expect(
        reviewServiceB.submitInitialProposal(id, command, creator, meta),
      ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT });
      expect(await effects()).toEqual(once);
      expect((await read()).initialDraftConfirmation).toBeUndefined();
    },
  );

  it.each([1, 7])('V%i 初次送审和批准均以真实锁等待后的时钟判定', async (version) => {
    const at = (hour: number, ms = 0) => new Date(Date.UTC(2099, 8, 1, hour - 8, 0, 0, ms));
    const meta = { requestId: 'late-initial-' + version, ip: null, ua: null };
    type Wait = 'root' | 'submission' | 'review';
    async function cross<T>(id: string, wait: Wait, target: Date, action: () => Promise<T>) {
      let completion: Promise<T> | undefined;
      try {
        await prismaA.$transaction(async (tx) => {
          if (wait === 'root')
            await tx.$queryRaw`SELECT id FROM "Activity" WHERE id=${id} FOR UPDATE`;
          else await tx.$queryRaw`SELECT id FROM "User" WHERE id=${creator.id} FOR UPDATE`;
          completion = action();
          // Observe this connection's blocker and actual statement, not a timer or call count.
          void completion.catch(() => undefined);
          const until = performance.now() + 3000;
          while (performance.now() < until) {
            await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
            const rows = await tx.$queryRaw<{ query: string }[]>`
              SELECT query FROM pg_stat_activity
              WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))
            `;
            if (rows.length) {
              const query = rows[0].query.replace(/\s+/g, ' ');
              if (wait === 'root') expect(query).toMatch(/FROM "Activity".*FOR UPDATE/);
              if (wait === 'submission')
                expect(query).toMatch(/FROM "User" u JOIN "Member" m.*FOR SHARE OF u, m/);
              if (wait === 'review') expect(query).toMatch(/FROM "User".*ORDER BY id FOR SHARE/);
              jest.setSystemTime(target);
              return;
            }
            await new Promise((resolve) => setTimeout(resolve, 15));
          }
          throw new Error('did not observe ' + wait + ' wait');
        });
        return await completion!;
      } finally {
        await completion?.catch(() => undefined);
      }
    }
    jest.useFakeTimers({
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    try {
      for (const h of [12, 17]) {
        jest.setSystemTime(at(10));
        const id = await createReviewDraft(h === 12 ? at(12) : null, version);
        const submit = () =>
          version === 1
            ? reviewServiceB.submitInitial(id, creator, meta)
            : reviewServiceB.submitInitialProposal(
                id,
                { operationKey: 'submit-' + id, confirmation: true },
                creator,
                meta,
              );
        const subjects = [id];
        const state = async () => ({
          activity: await prismaA.activity.findUniqueOrThrow({ where: { id } }),
          reviews: await prismaA.activityPublishReview.findMany({ where: { activityId: id } }),
          owners: await prismaA.activityResponsibilityAssignment.count({
            where: { activityId: id },
          }),
          rules: await prismaA.activityRuleSnapshot.count({ where: { activityId: id } }),
          audits: await prismaA.auditLog.findMany({
            where: { resourceId: id },
            select: { id: true, actorUserId: true, context: true, success: true },
            orderBy: { id: 'asc' },
          }),
          notices: await prismaA.notificationOutboxIntent.findMany({
            where: { aggregateId: { in: subjects } },
            select: { eventKey: true, aggregateId: true, destinationRef: true },
            orderBy: { eventKey: 'asc' },
          }),
        });
        const before = await state();
        const biz =
          h === 12
            ? BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED
            : BizCode.ACTIVITY_STATUS_INVALID;
        const late = at(h, h === 12 ? 1 : 0);
        jest.setSystemTime(at(h, -1));
        await expect(cross(id, 'submission', late, submit)).rejects.toMatchObject({ biz });
        expect(await state()).toEqual(before);
        jest.setSystemTime(at(10));
        const request = await submit();
        subjects.push(request.id);
        const pending = await state();
        const evidence = (actorUserId: string, operation: string) => ({
          actorUserId,
          success: true,
          context: { extra: { operation, reviewId: request.id } },
        });
        expect(pending.notices).toEqual([]);
        expect(pending.audits).toMatchObject([evidence(creator.id, 'publish-review-submit')]);
        expect(pending.reviews).toMatchObject([
          { id: request.id, status: 'pending', submittedAt: at(10) },
        ]);
        expect((pending.reviews[0].snapshot as { schemaVersion: number }).schemaVersion).toBe(
          version,
        );
        const approve = () =>
          reviewServiceB.approve(
            request.id,
            { operationKey: 'approve-' + id, requiresInsuranceConfirmed: true },
            reviewer,
            meta,
          );
        for (const wait of ['root', 'review'] as const) {
          jest.setSystemTime(at(h, -1));
          await expect(cross(id, wait, late, approve)).rejects.toMatchObject({ biz });
          expect(await state()).toEqual(pending);
        }
        if (version === 7) {
          expect((await submit()).id).toBe(request.id);
          expect(await state()).toEqual(pending);
        }
        if (h === 12) {
          jest.setSystemTime(at(12, -1));
          await cross(id, 'review', at(12), approve);
          const published = await state();
          expect(published.activity).toMatchObject({
            statusCode: 'published',
            publishedAt: at(12),
          });
          expect(published.reviews).toMatchObject([{ status: 'approved', reviewedAt: at(12) }]);
          const approval = published.audits.filter(
            (entry) =>
              (entry.context as { extra?: { operation?: string } } | null)?.extra?.operation ===
              'publish-review-approve',
          );
          expect(approval).toMatchObject([evidence(reviewer.id, 'publish-review-approve')]);
          jest.setSystemTime(late);
          await approve();
          expect(await state()).toEqual(published);
        }
      }
    } finally {
      jest.useRealTimers();
    }
  });

  async function createPendingChangeReview(): Promise<{
    activityId: string;
    reviewId: string;
    changedTitle: string;
  }> {
    const initial = await createPendingReview();
    await reviewServiceA.approve(
      initial.reviewId,
      { requiresInsuranceConfirmed: true, reviewNote: '初始发布通过' },
      reviewer,
      { requestId: `activity-review-initial-${sequence}`, ip: null, ua: null },
    );
    const changedTitle = `并发变更活动 ${sequence}`;
    const review = await reviewServiceA.submitChange(
      initial.activityId,
      { title: changedTitle },
      undefined,
      creator,
      { requestId: `activity-change-submit-${sequence}`, ip: null, ua: null },
    );
    return { activityId: initial.activityId, reviewId: review.id, changedTitle };
  }

  it('two Nest apps forced behind one PostgreSQL Activity lock produce exactly one approval', async () => {
    expect(prismaA).not.toBe(prismaB);
    expect(appA.getHttpServer()).not.toBe(appB.getHttpServer());
    const [[backendA], [backendB]] = await Promise.all([
      prismaA.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
      prismaB.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`,
    ]);
    expect(backendA?.pid).not.toBe(backendB?.pid);

    const { activityId, reviewId } = await createPendingReview();
    let signalBlockerReady!: () => void;
    let releaseBlocker!: () => void;
    const blockerReady = new Promise<void>((resolve) => {
      signalBlockerReady = resolve;
    });
    const blockerRelease = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    const blocker = prismaA.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "Activity" WHERE id = ${activityId} FOR UPDATE
      `;
      signalBlockerReady();
      await blockerRelease;
    });

    await blockerReady;
    const approveA = reviewServiceA.approve(
      reviewId,
      { requiresInsuranceConfirmed: true, reviewNote: 'A 通过' },
      reviewer,
      { requestId: 'activity-review-approve-a', ip: null, ua: null },
    );
    const approveB = reviewServiceB.approve(
      reviewId,
      { requiresInsuranceConfirmed: true, reviewNote: 'B 通过' },
      reviewer,
      { requestId: 'activity-review-approve-b', ip: null, ua: null },
    );

    let barrierError: unknown;
    try {
      await waitForActivityLockWaiters(prismaB, 2);
    } catch (error) {
      barrierError = error;
    } finally {
      releaseBlocker();
      await blocker;
    }
    const results = await Promise.allSettled([approveA, approveB]);
    if (barrierError instanceof Error) throw barrierError;
    if (barrierError !== undefined) {
      throw new Error('non-Error value thrown while forcing review interleaving');
    }

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected).toBeDefined();
    expect(rejected?.reason).toBeInstanceOf(BizException);
    expect((rejected?.reason as BizException).biz).toBe(
      BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
    );

    await expect(
      prismaA.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { statusCode: true, workflowRevision: true },
      }),
    ).resolves.toEqual({ statusCode: 'published', workflowRevision: 1 });
    await expect(
      prismaA.activityPublishReview.findUniqueOrThrow({
        where: { id: reviewId },
        select: { status: true, reviewedByUserId: true },
      }),
    ).resolves.toEqual({ status: 'approved', reviewedByUserId: reviewer.id });
    await expect(
      prismaA.activityResponsibilityAssignment.count({
        where: { activityId, responsibilityType: 'owner', status: 'active' },
      }),
    ).resolves.toBe(1);
    await expect(
      prismaA.roleBinding.count({
        where: {
          principalId: creator.memberId,
          scopeActivityId: activityId,
          status: 'ACTIVE',
          deletedAt: null,
        },
      }),
    ).resolves.toBe(1);
  });

  it('two Nest apps apply one pending change proposal exactly once under the Activity lock', async () => {
    const { activityId, reviewId, changedTitle } = await createPendingChangeReview();
    let signalBlockerReady!: () => void;
    let releaseBlocker!: () => void;
    const blockerReady = new Promise<void>((resolve) => {
      signalBlockerReady = resolve;
    });
    const blockerRelease = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    const blocker = prismaA.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "Activity" WHERE id = ${activityId} FOR UPDATE
      `;
      signalBlockerReady();
      await blockerRelease;
    });

    await blockerReady;
    const approveA = reviewServiceA.approve(
      reviewId,
      { requiresInsuranceConfirmed: true, reviewNote: '变更 A 通过' },
      reviewer,
      { requestId: 'activity-change-approve-a', ip: null, ua: null },
    );
    const approveB = reviewServiceB.approve(
      reviewId,
      { requiresInsuranceConfirmed: true, reviewNote: '变更 B 通过' },
      reviewer,
      { requestId: 'activity-change-approve-b', ip: null, ua: null },
    );

    let barrierError: unknown;
    try {
      await waitForActivityLockWaiters(prismaB, 2);
    } catch (error) {
      barrierError = error;
    } finally {
      releaseBlocker();
      await blocker;
    }
    const results = await Promise.allSettled([approveA, approveB]);
    if (barrierError instanceof Error) throw barrierError;
    if (barrierError !== undefined) {
      throw new Error('non-Error value thrown while forcing change-review interleaving');
    }

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected).toBeDefined();
    expect(rejected?.reason).toBeInstanceOf(BizException);
    expect((rejected?.reason as BizException).biz).toBe(
      BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
    );

    await expect(
      prismaA.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { title: true, statusCode: true, workflowRevision: true },
      }),
    ).resolves.toEqual({
      title: changedTitle,
      statusCode: 'published',
      workflowRevision: 2,
    });
    await expect(
      prismaA.activityPublishReview.findUniqueOrThrow({
        where: { id: reviewId },
        select: { requestType: true, status: true, reviewedByUserId: true },
      }),
    ).resolves.toEqual({
      requestType: 'change',
      status: 'approved',
      reviewedByUserId: reviewer.id,
    });
    await expect(
      prismaA.activityResponsibilityAssignment.count({
        where: { activityId, responsibilityType: 'owner', status: 'active' },
      }),
    ).resolves.toBe(1);
  });
});
