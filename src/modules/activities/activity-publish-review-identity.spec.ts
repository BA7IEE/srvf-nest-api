import { Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { lockSubmissionMember } from './activity-publish-review-identity';
import { buildProposalSnapshot } from './activity-publish-review-access';
import { ActivityPublishReviewService } from './activity-publish-review.service';
import { ActivityPublishReviewStateMachine } from './activity-publish-review-state-machine';
import { hashCanonical } from './activity-publish-review-idempotency';

const meta = { requestId: 'review-identity', ip: null, ua: null };
const stop = new Error('first write');
const submittedAt = new Date('2026-01-01');
type Scenario =
  | 'same'
  | 'reopened'
  | 'rebound'
  | 'revoked'
  | 'other'
  | 'disabled'
  | 'unbound'
  | 'late';
async function setup(requestType: 'initial' | 'change', scenario: Scenario) {
  const original = {
    id: 'sender',
    memberId: scenario === 'rebound' ? 'm3' : 'm1',
    deletedAt: scenario === 'reopened' ? new Date() : null,
    updatedAt: new Date('2025-12-01'),
  };
  const actor: CurrentUserPayload = {
    id: scenario === 'same' ? 'sender' : 'reviewer',
    username: 'reviewer',
    role: Role.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    memberId:
      scenario === 'unbound'
        ? null
        : ['same', 'reopened', 'rebound'].includes(scenario)
          ? 'm1'
          : 'm2',
  };
  // For changes, the authorised reviewer originally initiated the activity.
  // m1 took over as owner and submitted this request.
  const activity = {
    id: 'activity',
    statusCode: requestType === 'change' ? 'published' : 'draft',
    initiatorMemberId: requestType === 'change' ? 'm2' : 'm1',
    workflowRevision: 1,
    organizationId: 'org',
    title: '合成',
    startAt: new Date('2099-01-01'),
    endAt: new Date('2099-01-02'),
    isOnline: true,
    location: '线上',
    content: null,
    registrationDeadline: null,
    capacity: null,
    activityPositions: [],
    sessions: [{ locationText: '线上', positions: [] }],
  };
  const review = {
    id: 'request',
    activityId: activity.id,
    status: 'pending',
    requestType,
    requestVersion: 1,
    submittedByUserId: original.id,
    submittedAt,
    reviewedByUserId: null as string | null,
    reviewRequestHash: null as string | null,
    baseRevision: 1,
    audienceTagCodes: null,
    audienceOrganizationIds: null,
    snapshot: {} as unknown,
  };
  const extra: Record<string, unknown> = {
    operation: 'publish-review-submit',
    reviewId: review.id,
    requestType,
    requestVersion: 1,
    directPublish: false,
    submissionIdentityDigest: hashCanonical({
      reviewId: review.id,
      actorUserId: original.id,
      memberId: 'm1',
    }),
  };
  const audits = [{ actorUserId: original.id, context: { extra } }];
  const accounts = [original, { ...actor }];
  const owners = [{ memberId: 'm1' }];
  let locked = false,
    validated = false;
  const update = jest.fn<never, [unknown]>(() => {
    throw stop;
  });
  const tx = {
    $queryRaw: jest.fn((_sql: TemplateStringsArray, id: string, second?: string) => {
      if (id === actor.id && second === original.id) return accounts;
      if (id === activity.id) locked = true;
      return [{ id }];
    }),
    user: {
      findFirst: jest.fn(() => (locked && scenario === 'disabled' ? null : actor)),
    },
    activity: { findUniqueOrThrow: jest.fn(() => activity) },
    activityEmergencyInitiation: { findUnique: () => null },
    activitySession: { count: () => 1 },
    activityQualificationRuleSet: { findMany: () => [] },
    auditLog: { findMany: jest.fn(() => audits) },
    activityResponsibilityAssignment: { findMany: jest.fn(() => owners) },
    activityPublishReview: { findUnique: () => review, findUniqueOrThrow: () => review, update },
  };
  review.snapshot = await buildProposalSnapshot(activity.id, tx as never);
  const explain = jest.fn(() => ({
    allow: !(locked && scenario === 'revoked') && !(validated && scenario === 'late'),
  }));
  const service = Object.assign(Object.create(ActivityPublishReviewService.prototype), {
    prisma: { ...tx, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) },
    presenter: { toDto: (row: unknown) => row },
    stateMachine: new ActivityPublishReviewStateMachine(),
    authz: { explain },
    proposalV2: { isSnapshot: () => false },
    proposalValidator: { assertOrganizationUnchanged: jest.fn(), validate: jest.fn() },
    allocationModes: {
      assertLockedActivityConsistent: () => {
        validated = true;
      },
    },
  }) as ActivityPublishReviewService;
  return {
    tx,
    extra,
    owners,
    accounts,
    audits,
    original,
    review,
    actor,
    explain,
    run: (action: 'approve' | 'returnReview', operationKey?: string) =>
      service[action](
        review.id,
        { reviewNote: '合成', ...(operationKey ? { operationKey } : {}) },
        actor,
        meta,
      ),
  };
}

describe.each(['initial', 'change'] as const)('%s reviewer identity', (type) => {
  describe.each(['approve', 'returnReview'] as const)('%s', (action) => {
    it.each(['same', 'reopened', 'rebound'] as const)(
      'blocks the sender after %s',
      async (scenario) => {
        const f = await setup(type, scenario);
        await expect(f.run(action)).rejects.toMatchObject({
          biz: BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
        });
        expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
      },
    );
    it.each(['revoked', 'disabled'] as const)(
      'checks %s after the activity lock',
      async (scenario) => {
        const f = await setup(type, scenario);
        await expect(f.run(action)).rejects.toMatchObject({
          biz: scenario === 'revoked' ? BizCode.RBAC_FORBIDDEN : BizCode.UNAUTHORIZED,
        });
        expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
      },
    );
    it.each(['other', 'unbound'] as const)(
      'keeps an authorised %s account with no identity overlap',
      async (scenario) => {
        const f = await setup(type, scenario);
        await expect(f.run(action)).rejects.toBe(stop);
        expect(f.tx.activityPublishReview.update.mock.calls[0][0]).toMatchObject({
          data: {
            reviewedByUserId: f.actor.id,
            status: action === 'approve' ? 'approved' : 'returned',
          },
        });
      },
    );
    it.each(['sender', 'reviewer', 'rebound'] as const)(
      'stops when the locked %s identity cannot be verified',
      async (variant) => {
        const f = await setup(type, 'other');
        if (variant === 'sender') f.accounts.shift();
        if (variant === 'reviewer') f.accounts.pop();
        if (variant === 'rebound') f.accounts[1].memberId = 'm3';
        await expect(f.run(action)).rejects.toMatchObject({
          biz:
            variant === 'sender'
              ? BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID
              : BizCode.RBAC_FORBIDDEN,
        });
        expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
      },
    );

    it('blocks a match on the current link even if the frozen identity differs', async () => {
      const f = await setup(type, 'other');
      f.original.memberId = 'm2';
      await expect(f.run(action)).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
      });
      expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
    });
    it('corroborates the legacy submitter with their responsibility, never the change initiator', async () => {
      const f = await setup(type, 'other');
      delete f.extra.submissionIdentityDigest;
      await expect(f.run(action)).rejects.toBe(stop);
      if (type === 'change')
        expect(f.tx.activityResponsibilityAssignment.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              activityId: 'activity',
              responsibilityType: 'owner',
              startedAt: { lte: submittedAt },
              OR: [{ endedAt: null }, { endedAt: { gte: submittedAt } }],
            },
          }),
        );
    });

    it('does not infer a different person from a changed link on a legacy submission', async () => {
      const f = await setup(type, 'rebound');
      delete f.extra.submissionIdentityDigest;
      await expect(f.run(action)).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
      });
      expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
    });

    it.each([
      'duplicate',
      'different user',
      'different type',
      'another version',
      'another review',
      'another operation',
      'copied digest',
      'malformed',
      'direct',
    ] as const)('rejects %s evidence', async (variant) => {
      const f = await setup(type, 'other');
      if (variant === 'duplicate') f.audits.push(f.audits[0]);
      if (variant === 'different user') f.audits[0].actorUserId = 'somebody-else';
      if (variant === 'different type')
        f.extra.requestType = type === 'initial' ? 'change' : 'initial';
      if (variant === 'another version') f.extra.requestVersion = 2;
      if (variant === 'another review') f.extra.reviewId = 'different';
      if (variant === 'another operation') f.extra.operation = 'publish-review-return';
      if (variant === 'copied digest')
        f.extra.submissionIdentityDigest = hashCanonical({
          reviewId: 'different',
          actorUserId: f.original.id,
          memberId: 'm1',
        });
      if (variant === 'malformed') f.extra.submissionIdentityDigest = null;
      if (variant === 'direct') f.extra.directPublish = true;
      await expect(f.run(action)).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      });
      expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
    });

    it('replays only the original authorised decision, including after revoke', async () => {
      const operationKey = 'review-key';
      for (const mode of ['other', 'revoked'] as const) {
        const f = await setup(type, mode);
        f.review.status = action === 'approve' ? 'approved' : 'returned';
        f.review.reviewRequestHash = hashCanonical({
          action: action === 'approve' ? 'publish-review-approve' : 'publish-review-return',
          reviewId: f.review.id,
          payload: { reviewNote: '合成', operationKey },
        });
        f.review.reviewedByUserId = f.actor.id;
        if (mode === 'revoked') {
          await expect(f.run(action, operationKey)).rejects.toMatchObject({
            biz: BizCode.RBAC_FORBIDDEN,
          });
        } else {
          await expect(f.run(action, operationKey)).resolves.toBe(f.review);
          f.review.reviewedByUserId = 'a-different-reviewer';
          await expect(f.run(action, operationKey)).rejects.toMatchObject({
            biz: BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
          });
        }
        expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
      }
    });

    it('lets another authorised reviewer act after a sender rebind with a matching frozen origin', async () => {
      const f = await setup(type, 'other');
      f.original.memberId = 'm3';
      await expect(f.run(action)).rejects.toBe(stop);
    });

    it('does not accept missing submission evidence', async () => {
      const f = await setup(type, 'other');
      f.audits.length = 0;
      await expect(f.run(action)).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
      });
      expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
    });
  });
  it('rechecks approval after proposal validation', async () => {
    const f = await setup(type, 'late');
    await expect(f.run('approve')).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
  });
});

it.each([0, 2])('fails closed with %i possible historical owners', async (count) => {
  const f = await setup('change', 'other');
  delete f.extra.submissionIdentityDigest;
  if (count === 0) f.owners.length = 0;
  else f.owners.push({ memberId: 'm4' });
  await expect(f.run('approve')).rejects.toMatchObject({
    biz: BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
  });
  expect(f.tx.activityPublishReview.update).not.toHaveBeenCalled();
});

it('locks and reads the current binding instead of accepting a stale sender', async () => {
  const f = await setup('initial', 'other');
  const stale = { ...f.actor, memberId: 'm3' };
  await expect(lockSubmissionMember(f.tx as never, stale)).rejects.toMatchObject({
    biz: BizCode.RBAC_FORBIDDEN,
  });
  expect(f.tx.$queryRaw).toHaveBeenCalledWith(expect.anything(), stale.id, 'm3');
  expect(f.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
    f.tx.user.findFirst.mock.invocationCallOrder[0],
  );
});
