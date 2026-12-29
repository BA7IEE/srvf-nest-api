import { ValidationPipe } from '@nestjs/common';
import { MemberStatus, Prisma, Role, UserStatus } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import type { PrismaService } from '../../database/prisma.service';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import type { ActivityPublishReviewAuditRecorder } from './activity-publish-review-audit-recorder';
import { ActivityPublishReviewStateMachine } from './activity-publish-review-state-machine';
import {
  AppMyActivityPublishReviewParamsDto,
  AppWithdrawMyActivityPublishReviewDto,
  ListAppMyPendingActivityPublishReviewsQueryDto,
} from './dto/app/app-my-activity-publish-review.dto';
import {
  AdminMyActivityPublishReviewParamsDto,
  AdminWithdrawMyActivityPublishReviewDto,
  ListAdminMyPendingActivityPublishReviewsQueryDto,
} from './dto/admin/admin-my-activity-publish-review.dto';
import { MyActivityPublishReviewsService } from './my-activity-publish-reviews.service';

const actor = {
  id: 'account1',
  username: 'sender',
  memberId: 'member01',
  role: Role.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
};
const target = { activityId: 'activity1', reviewId: 'review01' };
const meta = { requestId: 'withdraw1', ip: null, ua: null };
const base = {
  id: target.reviewId,
  activityId: target.activityId,
  requestVersion: 2,
  requestType: 'change',
};
const pending = { ...base, status: 'pending', submittedAt: new Date(), title: null };

function setup() {
  const findFirst = jest.fn().mockResolvedValue(actor);
  const findUnique = jest.fn().mockResolvedValue({
    id: actor.memberId,
    status: MemberStatus.ACTIVE,
    deletedAt: null,
  });
  const security = jest.fn().mockResolvedValue(null);
  const query = jest
    .fn<Promise<unknown[]>, [Prisma.Sql | TemplateStringsArray, ...unknown[]]>()
    .mockResolvedValue([{ id: 'locked' }]);
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const log = jest.fn();
  const tx = {
    user: { findFirst },
    userLoginSecurity: { findUnique: security },
    member: { findUnique },
    $queryRaw: query,
    activityPublishReview: { updateMany },
  };
  const transaction = jest.fn((work: (client: typeof tx) => unknown) => work(tx));
  const prisma = { $transaction: transaction } as unknown as PrismaService;
  const service = new MyActivityPublishReviewsService(
    prisma,
    new AppIdentityResolver(prisma),
    new ActivityPublishReviewStateMachine(),
    { log } as unknown as ActivityPublishReviewAuditRecorder,
  );
  const withdraw = () => service.withdraw(target, actor, meta);
  const afterLocks = (rows: unknown[]) => {
    query
      .mockResolvedValueOnce([{ id: target.activityId }])
      .mockResolvedValueOnce([{ id: target.reviewId }])
      .mockResolvedValueOnce([{ id: actor.id }])
      .mockResolvedValueOnce(rows);
  };
  return {
    service,
    tx,
    transaction,
    withdraw,
    findFirst,
    findUnique,
    query,
    updateMany,
    log,
    afterLocks,
  };
}

describe.each([
  [
    AppMyActivityPublishReviewParamsDto,
    AppWithdrawMyActivityPublishReviewDto,
    ListAppMyPendingActivityPublishReviewsQueryDto,
  ],
  [
    AdminMyActivityPublishReviewParamsDto,
    AdminWithdrawMyActivityPublishReviewDto,
    ListAdminMyPendingActivityPublishReviewsQueryDto,
  ],
] as const)('self input %p', (params, body, query) => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  it('accepts current ID bounds and rejects missing, forged or oversized input', async () => {
    for (const [metatype, type, key] of [
      [params, 'param', 'reviewId'],
      [body, 'body', 'activityId'],
    ] as const) {
      for (const value of [undefined, null, 12345678, 'x'.repeat(7), 'x'.repeat(65)]) {
        await expect(pipe.transform({ [key]: value }, { metatype, type })).rejects.toThrow();
      }
      for (const value of ['x'.repeat(8), 'x'.repeat(64)]) {
        await expect(pipe.transform({ [key]: value }, { metatype, type })).resolves.toEqual({
          [key]: value,
        });
        await expect(
          pipe.transform({ [key]: value, memberId: 'someone' }, { metatype, type }),
        ).rejects.toThrow();
      }
    }
  });
  it('only accepts standard pagination', async () => {
    const transform = (raw: object) => pipe.transform(raw, { metatype: query, type: 'query' });
    await expect(transform({})).resolves.toEqual({ page: 1, pageSize: 20 });
    await expect(transform({ page: '2', pageSize: '100' })).resolves.toEqual({
      page: 2,
      pageSize: 100,
    });
    for (const bad of [{ page: 0 }, { pageSize: 101 }, { page: 1.5 }, { userId: 'somebody' }]) {
      await expect(transform(bad)).rejects.toThrow();
    }
  });
});

describe('my activity publish reviews', () => {
  it('lists only receipt fields with a single proof query in the same read snapshot', async () => {
    const { service, query, transaction } = setup();
    query.mockResolvedValueOnce([{ ...pending, total: 4, snapshot: { secret: true } }]);
    const page = { page: 1, pageSize: 1 };
    await expect(service.pending(page, actor)).resolves.toEqual({
      ...page,
      total: 4,
      items: [{ ...base, title: null, submittedAt: pending.submittedAt }],
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
    expect(query).toHaveBeenCalledTimes(1);
    query.mockResolvedValueOnce([{ total: 4, id: null }]);
    await expect(service.pending({ ...page, page: 9 }, actor)).resolves.toEqual({
      page: 9,
      pageSize: 1,
      total: 4,
      items: [],
    });
  });

  it('locks activity, the exact pair and identity before testing proof and writing once', async () => {
    const { withdraw, query, afterLocks, tx, log, updateMany } = setup();
    afterLocks([{ ...pending, reviewNote: 'hidden' }]);
    await expect(withdraw()).resolves.toEqual({ ...base, status: 'withdrawn' });
    const [activity, review, identity, proof] = query.mock.calls;
    const sql = (call: typeof activity) =>
      'strings' in call[0] ? call[0].strings.join('') : call[0].join('');
    expect(sql(activity)).toMatch(/FROM "Activity"[\s\S]+FOR UPDATE/);
    expect(sql(review)).toMatch(/FROM "activity_publish_reviews"[\s\S]+FOR UPDATE/);
    expect(review.slice(1)).toEqual(expect.arrayContaining([target.activityId, target.reviewId]));
    expect(sql(identity)).toContain('FOR SHARE OF u, m');
    expect('strings' in proof[0] && proof[0].values).toEqual(
      expect.arrayContaining([actor.id, actor.memberId, target.activityId, target.reviewId]),
    );
    expect(updateMany).toHaveBeenCalledWith({
      where: { ...base, status: 'pending', submittedByUserId: actor.id, directPublish: false },
      data: { status: 'withdrawn' },
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith({
      ...target,
      operation: 'publish-review-withdraw',
      requestType: 'change',
      requestVersion: 2,
      actorUserId: actor.id,
      actorRoleSnap: actor.role,
      directPublish: false,
      auditMeta: meta,
      tx,
    });
  });

  it.each(['activity', 'review', 'proof'] as const)(
    'hides missing %s identically',
    async (missing) => {
      const { withdraw, query, afterLocks, log, updateMany } = setup();
      if (missing === 'proof') afterLocks([]);
      else {
        if (missing === 'review') query.mockResolvedValueOnce([{ id: target.activityId }]);
        query.mockResolvedValueOnce([]);
      }
      await expect(withdraw()).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
      });
      expect(updateMany).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    },
  );

  it.each(['account', 'link', 'role', 'member'] as const)(
    'rechecks %s after waiting',
    async (lost) => {
      const { withdraw, findFirst, findUnique, updateMany, log } = setup();
      findFirst.mockResolvedValueOnce(actor);
      findUnique.mockResolvedValueOnce({
        id: actor.memberId,
        status: MemberStatus.ACTIVE,
        deletedAt: null,
      });
      if (lost === 'account') findFirst.mockResolvedValueOnce(null);
      if (lost === 'link') findFirst.mockResolvedValueOnce({ ...actor, memberId: 'other' });
      if (lost === 'role') findFirst.mockResolvedValueOnce({ ...actor, role: Role.USER });
      if (lost === 'member') findUnique.mockResolvedValueOnce(null);
      await expect(withdraw()).rejects.toMatchObject({
        biz: lost === 'account' ? BizCode.UNAUTHORIZED : BizCode.FORBIDDEN,
      });
      expect(updateMany).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    },
  );

  it('rejects a login revocation while waiting even if the account is active again', async () => {
    const { tx, withdraw, updateMany, log } = setup();
    tx.userLoginSecurity.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      loginValidFrom: new Date(),
      phoneChangeHold: false,
    });
    await expect(withdraw()).rejects.toMatchObject({ biz: BizCode.UNAUTHORIZED });
    expect(updateMany).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('denies stale sessions before any resource lookup, including privileged accounts', async () => {
    const { withdraw, service, query, findFirst } = setup();
    findFirst.mockResolvedValue({ ...actor, memberId: null });
    await expect(withdraw()).rejects.toMatchObject({ biz: BizCode.FORBIDDEN });
    await expect(service.pending({ page: 1, pageSize: 5 }, actor)).rejects.toMatchObject({
      biz: BizCode.FORBIDDEN,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['returned', 'approved', 'withdrawn', 'cancelled', 'pending'])(
    'refuses closed or lost write: %s',
    async (status) => {
      const { withdraw, afterLocks, updateMany, log } = setup();
      afterLocks([{ ...pending, status }]);
      updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(withdraw()).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
      });
      expect(updateMany).toHaveBeenCalledTimes(status === 'pending' ? 1 : 0);
      expect(log).not.toHaveBeenCalled();
    },
  );

  it('propagates storage and audit failure to the transaction', async () => {
    const { withdraw, query, afterLocks, log } = setup();
    query.mockRejectedValueOnce(new Error('storage'));
    await expect(withdraw()).rejects.toThrow('storage');
    afterLocks([pending]);
    log.mockRejectedValueOnce(new Error('audit'));
    await expect(withdraw()).rejects.toThrow('audit');
  });
});
