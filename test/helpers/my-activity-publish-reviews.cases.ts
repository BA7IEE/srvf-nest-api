import type { INestApplication } from '@nestjs/common';
import { MemberStatus, Role, UserStatus } from '@prisma/client';
import request from 'supertest';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import type { PrismaService } from '../../src/database/prisma.service';
import { ActivityPublishReviewAuditRecorder } from '../../src/modules/activities/activity-publish-review-audit-recorder';
import type { ActivityPublishReviewService } from '../../src/modules/activities/activity-publish-review.service';
import { lockAuthSessionUser } from '../../src/modules/auth/auth-session-lock';
import { revokeLoginCredentials } from '../../src/modules/auth/login-revocation';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from './biz-code.assert';
import { httpServer } from './http-server';
import { memberIdentityData } from './member-identity.fixture';
import { registerPendingReviewProofCases } from './my-activity-publish-review-proof.cases';

const meta = { requestId: 'my-publish-review', ip: null, ua: null };
const missing = BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND;
const conflict = BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID;
const surfaces = ['app', 'admin'] as const;
type Surface = (typeof surfaces)[number];
type Target = { id: string; activityId: string };

type Fixture = {
  app: INestApplication;
  prisma: PrismaService;
  reviewService: ActivityPublishReviewService;
  creatorPayload: CurrentUserPayload;
  creatorAuth: string;
  reviewerAuth: string;
  delegatedCreatorAuth: string;
  reviewerMemberId: string;
  reviewerUserId: string;
  activityTypeCode: string;
  organizationId: string;
  createActivity: (overrides?: Record<string, unknown>) => Promise<string>;
  publishThroughReview: (activityId: string) => Promise<string>;
};

export function registerMyPublishReviewCases(getFixture: () => Fixture) {
  describe('exact withdrawal by the original account and member', () => {
    let f: Fixture;
    let db: PrismaService;

    beforeAll(() => {
      f = getFixture();
      db = f.prisma;
    });

    const path = (surface: Surface) => '/api/' + surface + '/v1/my/activity-publish-reviews';
    const list = (surface: Surface, auth: string, query: object = { pageSize: 100 }) =>
      request(httpServer(f.app))
        .get(path(surface) + '/pending')
        .set('Authorization', auth)
        .query(query);
    const withdraw = (surface: Surface, auth: string, target: Target) =>
      request(httpServer(f.app))
        .post(path(surface) + '/' + target.id + '/withdraw')
        .set('Authorization', auth)
        .send({ activityId: target.activityId });
    const initial = async () => {
      const activityId = await f.createActivity({ title: '待确认的原始标题' });
      return f.reviewService.submitInitial(activityId, f.creatorPayload, meta);
    };
    const decide = (id: string, action: 'approve' | 'return') =>
      request(httpServer(f.app))
        .post('/api/admin/v1/activity-publish-reviews/' + id + '/' + action)
        .set('Authorization', f.reviewerAuth)
        .send({ operationKey: 'exact-' + action + '-' + id, reviewNote: '合成审核意见' });
    const auditRows = (target: Target) =>
      db.auditLog.findMany({
        where: {
          resourceType: 'activity',
          resourceId: target.activityId,
          event: 'activity.publish',
          success: true,
          context: { path: ['extra', 'reviewId'], equals: target.id },
        },
        orderBy: { id: 'asc' },
        select: { id: true, actorUserId: true, context: true },
      });
    const reviewRow = (target: Target) =>
      db.activityPublishReview.findUniqueOrThrow({ where: { id: target.id } });
    // Compare exact recipients, queue and delivery records, including unrelated aggregate keys.
    const delivery = () =>
      Promise.all([
        db.notificationOutboxIntent.findMany({
          select: { id: true, aggregateId: true, destinationRef: true, status: true },
          orderBy: { id: 'asc' },
        }),
        db.notification.findMany({
          select: { id: true, recipientMemberId: true },
          orderBy: { id: 'asc' },
        }),
        db.notificationDelivery.findMany({
          select: { id: true, memberId: true, channel: true, status: true },
          orderBy: { id: 'asc' },
        }),
      ]);
    const facts = (target: Target) =>
      Promise.all([
        reviewRow(target),
        auditRows(target),
        delivery(),
        db.activity.findUniqueOrThrow({ where: { id: target.activityId } }),
        db.activityResponsibilityAssignment.findMany({
          where: { activityId: target.activityId },
          orderBy: { id: 'asc' },
        }),
      ]);

    async function sender(key: string) {
      const account = await createTestUser(f.app, { username: 'withdraw-' + key });
      const member = await db.member.create({
        data: {
          memberNo: 'withdraw-' + key,
          ...memberIdentityData('测试提交人'),
          gradeCode: 'level-4',
        },
      });
      await db.memberOrganizationMembership.create({
        data: { memberId: member.id, organizationId: f.organizationId },
      });
      const user = await db.user.update({
        where: { id: account.id },
        data: { memberId: member.id },
      });
      const auth = (await loginAs(f.app, user.username)).authHeader;
      return { user, auth, member };
    }

    it.each(surfaces)(
      '%s validates both IDs and never reveals another submission',
      async (surface) => {
        const target = await initial();
        const other = await f.createActivity();
        const before = await facts(target);
        const url = path(surface) + '/' + target.id + '/withdraw';
        const post = (body: object) =>
          request(httpServer(f.app)).post(url).set('Authorization', f.creatorAuth).send(body);
        expectBizError(
          await request(httpServer(f.app)).get(path(surface) + '/pending'),
          BizCode.UNAUTHORIZED,
        );
        expectBizError(
          await request(httpServer(f.app)).post(url).send({ activityId: target.activityId }),
          BizCode.UNAUTHORIZED,
        );
        for (const invalid of [
          {},
          { activityId: 'short' },
          { activityId: target.activityId, memberId: f.creatorPayload.memberId },
        ]) {
          expectBizError(await post(invalid), BizCode.BAD_REQUEST, { strictMessage: false });
        }
        for (const params of [
          { page: 0 },
          { pageSize: 101 },
          { submittedByUserId: f.creatorPayload.id },
        ]) {
          expectBizError(await list(surface, f.creatorAuth, params), BizCode.BAD_REQUEST, {
            strictMessage: false,
          });
        }
        expectBizError(await list(surface, f.delegatedCreatorAuth), BizCode.FORBIDDEN);
        expectBizError(await withdraw(surface, f.delegatedCreatorAuth, target), BizCode.FORBIDDEN);
        const reviewer = await list(surface, f.reviewerAuth).expect(200);
        expect(reviewer.body.data.items).not.toContainEqual(
          expect.objectContaining({ id: target.id }),
        );
        expectBizError(await withdraw(surface, f.reviewerAuth, target), missing);
        expectBizError(await post({ activityId: other }), missing);
        expectBizError(await post({ activityId: 'never-existed' }), missing);
        expectBizError(
          await withdraw(surface, f.creatorAuth, { ...target, id: 'unknown-review' }),
          missing,
        );
        expect(await facts(target)).toEqual(before);

        const page = await list(surface, f.creatorAuth).expect(200);
        expect(page.body.data.items).toContainEqual({
          id: target.id,
          activityId: target.activityId,
          requestType: 'initial',
          requestVersion: 1,
          submittedAt: before[0].submittedAt.toISOString(),
          title: '待确认的原始标题',
        });
        const result = await withdraw(surface, f.creatorAuth, target).expect(200);
        expect(result.body.data).toEqual({
          id: target.id,
          activityId: target.activityId,
          requestType: 'initial',
          requestVersion: 1,
          status: 'withdrawn',
        });
        expectBizError(await withdraw(surface, f.creatorAuth, target), conflict);
        const after = await facts(target);
        expect(after[0]).toEqual({
          ...before[0],
          status: 'withdrawn',
          updatedAt: expect.any(Date),
        });
        expect(after.slice(2)).toEqual(before.slice(2));
        expect(after[1]).toHaveLength(before[1].length + 1);
        expect(after[1]).toContainEqual(
          expect.objectContaining({
            actorUserId: f.creatorPayload.id,
            context: expect.objectContaining({
              extra: {
                operation: 'publish-review-withdraw',
                reviewId: target.id,
                requestType: 'initial',
                requestVersion: 1,
                directPublish: false,
              },
            }),
          }),
        );
      },
    );

    const transfer = (activityId: string, auth: string, newOwnerMemberId: string) =>
      request(httpServer(f.app))
        .post('/api/app/v1/my/managed-activities/' + activityId + '/transfer-owner')
        .set('Authorization', auth)
        .send({ newOwnerMemberId, reason: '合成交接', retainPreviousOwnerAsCollaborator: false })
        .expect(200);

    it('allows the former owner to withdraw a change without granting rights to the new owner', async () => {
      const previous = await sender('transfer');
      const activityId = await f.createActivity();
      await f.publishThroughReview(activityId);
      await transfer(activityId, f.creatorAuth, previous.member.id);
      const target = await f.reviewService.submitChange(
        activityId,
        { title: '提交时的变更标题' },
        undefined,
        previous.user,
        meta,
      );
      await transfer(activityId, previous.auth, f.creatorPayload.memberId!);
      const before = await facts(target);
      expect(before[4].filter((a) => a.status === 'active').map((a) => a.memberId)).toEqual([
        f.creatorPayload.memberId,
      ]);
      for (const surface of surfaces) {
        const page = await list(surface, previous.auth).expect(200);
        expect(page.body.data).toEqual({
          page: 1,
          pageSize: 100,
          total: 1,
          items: [
            {
              id: target.id,
              activityId,
              requestVersion: 2,
              requestType: 'change',
              title: '提交时的变更标题',
              submittedAt: before[0].submittedAt.toISOString(),
            },
          ],
        });
        const current = await list(surface, f.creatorAuth).expect(200);
        expect(current.body.data.items).not.toContainEqual(
          expect.objectContaining({ id: target.id }),
        );
        expectBizError(await withdraw(surface, f.creatorAuth, target), missing);
      }
      expect(await facts(target)).toEqual(before);
      await withdraw('admin', previous.auth, target).expect(200);
      expect((await list('app', previous.auth).expect(200)).body.data).toMatchObject({
        items: [],
        total: 0,
      });
      expect((await facts(target)).slice(2)).toEqual(before.slice(2));
    });

    it.each([
      ['initial', 'rebind'],
      ['initial', 'reopen'],
      ['change', 'rebind'],
      ['change', 'reopen'],
    ] as const)('does not transfer access to %s on %s after lookup', async (kind, mode) => {
      const submitted = await sender(kind + '-' + mode);
      const activityId = await f.createActivity();
      if (kind === 'change') {
        await f.publishThroughReview(activityId);
        await transfer(activityId, f.creatorAuth, submitted.member.id);
      } else {
        await db.activity.update({
          where: { id: activityId },
          data: { initiatorMemberId: submitted.member.id },
        });
      }
      const target =
        kind === 'change'
          ? await f.reviewService.submitChange(
              activityId,
              { title: '换绑前送审' },
              undefined,
              submitted.user,
              meta,
            )
          : await f.reviewService.submitInitial(activityId, submitted.user, meta);
      const listed = await list('app', submitted.auth).expect(200);
      expect(listed.body.data.items.map((r: Target) => r.id)).toEqual([target.id]);
      const before = await facts(target);
      if (mode === 'rebind') {
        const different = await db.member.create({
          data: {
            memberNo: 'wd-new-link-' + kind,
            ...memberIdentityData('合成新关联队员'),
            gradeCode: 'level-4',
          },
        });
        await db.user.update({
          where: { id: submitted.user.id },
          data: { memberId: different.id },
        });
      } else {
        await db.user.update({
          where: { id: submitted.user.id },
          data: { status: UserStatus.DISABLED, deletedAt: new Date() },
        });
      }
      const replacement = await createTestUser(f.app, {
        username: 'replaced-' + kind + '-' + mode,
        role: Role.SUPER_ADMIN,
      });
      await db.user.update({
        where: { id: replacement.id },
        data: { memberId: submitted.member.id },
      });
      const auth = (await loginAs(f.app, replacement.username)).authHeader;
      for (const surface of surfaces) {
        const page = await list(surface, auth).expect(200);
        expect(page.body.data).toMatchObject({ items: [], total: 0 });
        expectBizError(await withdraw(surface, auth, target), missing);
        if (mode === 'rebind') {
          const moved = await list(surface, submitted.auth).expect(200);
          expect(moved.body.data).toMatchObject({ items: [], total: 0 });
          expectBizError(await withdraw(surface, submitted.auth, target), missing);
        } else {
          expectBizError(await list(surface, submitted.auth), BizCode.UNAUTHORIZED);
          expectBizError(await withdraw(surface, submitted.auth, target), BizCode.UNAUTHORIZED);
        }
      }
      expect(await facts(target)).toEqual(before);
    });

    it.each(['account', 'member', 'link', 'revocation'] as const)(
      'rechecks %s after a real wait for the activity lock',
      async (lost) => {
        const submitted = await sender('lock-' + lost);
        const activityId = await f.createActivity();
        await db.activity.update({
          where: { id: activityId },
          data: { initiatorMemberId: submitted.member.id },
        });
        const target = await f.reviewService.submitInitial(activityId, submitted.user, meta);
        expect((await list('admin', submitted.auth).expect(200)).body.data.items[0].id).toBe(
          target.id,
        );
        const before = await facts(target);
        let result: Promise<request.Response> | undefined;
        try {
          await db.$transaction(async (tx) => {
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            await tx.$queryRaw`SELECT id FROM "Activity" WHERE id=${activityId} FOR UPDATE`;
            result = withdraw('app', submitted.auth, target).then((response) => response);
            const deadline = Date.now() + 3000;
            while (Date.now() < deadline) {
              const waiting = await db.$queryRaw<{ pid: number }[]>`
                SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                AND wait_event_type='Lock' AND ${pid}::int = ANY(pg_blocking_pids(pid))
                AND query LIKE '%FROM "Activity"%FOR UPDATE%'`;
              if (waiting.length) {
                const userId = submitted.user.id;
                if (lost === 'member') {
                  await tx.member.update({
                    where: { id: submitted.member.id },
                    data: { status: MemberStatus.INACTIVE },
                  });
                } else if (lost === 'revocation') {
                  // Model an administrative revocation committed while the original account stays active.
                  await lockAuthSessionUser(tx, userId);
                  await revokeLoginCredentials(tx, userId);
                } else {
                  await tx.user.update({
                    where: { id: userId },
                    data: lost === 'link' ? { memberId: null } : { status: UserStatus.DISABLED },
                  });
                }
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            throw new Error('withdrawal did not reach the locked activity');
          });
          const expected =
            lost === 'member' || lost === 'link' ? BizCode.FORBIDDEN : BizCode.UNAUTHORIZED;
          expectBizError(await result!, expected);
          expectBizError(await list('admin', submitted.auth), expected);
          expect(await facts(target)).toEqual(before);
          if (lost === 'revocation') {
            const fresh = (await loginAs(f.app, submitted.user.username)).authHeader;
            await withdraw('admin', fresh, target).expect(200);
          }
        } finally {
          await result;
        }
      },
    );

    it.each(['approve', 'return'] as const)(
      'does not redirect an old confirmation after %s',
      async (action) => {
        const first = await initial();
        const lookup = await list('app', f.creatorAuth).expect(200);
        expect(lookup.body.data.items).toContainEqual(expect.objectContaining({ id: first.id }));
        await decide(first.id, action).expect(200);
        const second =
          action === 'approve'
            ? await f.reviewService.submitChange(
                first.activityId,
                { title: '新变更' },
                undefined,
                f.creatorPayload,
                meta,
              )
            : await f.reviewService.submitInitial(first.activityId, f.creatorPayload, meta);
        expect(second.requestVersion).toBe(first.requestVersion + 1);
        const firstClosed = await facts(first);
        const secondOpen = await facts(second);
        for (const surface of surfaces) {
          expectBizError(await withdraw(surface, f.creatorAuth, first), conflict);
          expectBizError(await withdraw(surface, f.reviewerAuth, first), missing);
        }
        expect(await facts(first)).toEqual(firstClosed);
        expect(await facts(second)).toEqual(secondOpen);
        await withdraw('admin', f.creatorAuth, second).expect(200);
      },
    );

    it('rolls back audit and state together and allows one concurrent retry across surfaces', async () => {
      const target = await initial();
      const before = await facts(target);
      const recorder = f.app.get(ActivityPublishReviewAuditRecorder);
      const log = recorder.log.bind(recorder);
      const fail = jest.spyOn(recorder, 'log').mockImplementationOnce(async (input) => {
        await log(input);
        throw new Error('synthetic rollback after withdrawal audit');
      });
      try {
        await withdraw('app', f.creatorAuth, target).expect(500);
        expect(fail).toHaveBeenCalledWith(
          expect.objectContaining({
            operation: 'publish-review-withdraw',
            reviewId: target.id,
          }),
        );
      } finally {
        fail.mockRestore();
      }
      expect(await facts(target)).toEqual(before);
      const responses = await Promise.all(
        surfaces.map((surface) => withdraw(surface, f.creatorAuth, target)),
      );
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expectBizError(responses.find((r) => r.status !== 200)!, conflict);
      const after = await facts(target);
      expect(after[0].status).toBe('withdrawn');
      expect(after[1]).toHaveLength(before[1].length + 1);
      expect(after.slice(2)).toEqual(before.slice(2));
      const next = await f.reviewService.submitInitial(target.activityId, f.creatorPayload, meta);
      const beforeRetry = await facts(next);
      expectBizError(await withdraw('app', f.creatorAuth, target), conflict);
      expect(await facts(next)).toEqual(beforeRetry);
      await withdraw('admin', f.creatorAuth, next).expect(200);
    });

    it.each(['approve', 'return'] as const)('serializes withdrawal with %s', async (action) => {
      const target = await initial();
      const before = await facts(target);
      const [cancelled, decided] = await Promise.all([
        withdraw('admin', f.creatorAuth, target),
        decide(target.id, action),
      ]);
      expect([cancelled.status, decided.status].sort()).toEqual([200, 409]);
      expectBizError(cancelled.status === 200 ? decided : cancelled, conflict);
      const after = await facts(target);
      expect(after[0].status).toBe(
        cancelled.status === 200 ? 'withdrawn' : action === 'approve' ? 'approved' : 'returned',
      );
      expect(after[1]).toHaveLength(before[1].length + 1);
      if (cancelled.status === 200) expect(after.slice(2)).toEqual(before.slice(2));
    });

    registerPendingReviewProofCases(() => ({ ...f, db, sender, list, withdraw }));
  });
}
