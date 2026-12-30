import { Prisma, Role, UserStatus } from '@prisma/client';
import { submissionAudit } from '../../../test/helpers/activity-review-visibility.fixture';
import { BizCode, type BizCodeEntry } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { hashCanonical } from './activity-publish-review-idempotency';
import { ActivityPublishReviewSubmitService } from './activity-publish-review-submit.service';

const activityId = 'fixture-activity';
const user = {
  id: 'fixture-user',
  username: 'fixture-user',
  role: Role.USER,
  status: UserStatus.ACTIVE,
  memberId: 'fixture-member',
};
const meta = { requestId: 'fixture-request', ip: null, ua: null };
const command = { operationKey: 'fixture-operation-key', confirmation: true };

function harness() {
  const tx = {
    user: { findFirst: jest.fn().mockResolvedValue(user) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([{ id: activityId }]),
    activityResponsibilityAssignment: { findFirst: jest.fn().mockResolvedValue({ id: 'owner' }) },
    activity: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        statusCode: 'draft',
        initiatorMemberId: user.memberId,
        startAt: new Date('2099-01-01'),
        endAt: new Date('2099-01-02'),
        registrationDeadline: null,
      }),
    },
    activityEmergencyInitiation: { findUnique: jest.fn().mockResolvedValue(null) },
    activityPublishReview: {
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn(),
      create: jest.fn(),
    },
  };
  const prisma = {
    activityPublishReview: tx.activityPublishReview,
    $transaction: (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  };
  const buildInitial = jest.fn<
    Promise<unknown>,
    [client: typeof tx, id: string, revalidate: () => Promise<void>, version?: number | null]
  >();
  const initialDraftHash = jest.fn().mockResolvedValue('b'.repeat(64));
  const audit = { log: jest.fn() };
  const resolve = jest.fn().mockResolvedValue({ canUseApp: true });
  const service = new ActivityPublishReviewSubmitService(
    prisma as never,
    { decide: () => ({ allowed: true, nextStatus: 'pending' }) } as never,
    { toDto: (row: unknown) => row } as never,
    audit as never,
    {} as never,
    {} as never,
    {
      buildInitial,
      initialDraftHash,
      getTemplateResolution: () => Promise.resolve({ version: 1 }),
    } as never,
    { assertLockedActivityConsistent: jest.fn().mockResolvedValue(undefined) } as never,
    { resolve } as never,
    {} as never,
  );
  return { service, tx, buildInitial, initialDraftHash, audit, resolve };
}

describe('initial proposal form confirmation', () => {
  it.each([
    [0, false],
    [1, false],
    [0, true],
    [1, true],
  ] as const)('复权和版本读取后再核初次送审时点，距截止 %i ms，整稿 %s', async (ms, guarded) => {
    const { service, tx, buildInitial, audit } = harness();
    const deadline = new Date('2099-01-01T04:00:00.000Z');
    jest.useFakeTimers().setSystemTime(deadline.getTime() - 1);
    try {
      tx.activity.findUniqueOrThrow.mockResolvedValue({
        statusCode: 'draft',
        initiatorMemberId: user.memberId,
        startAt: new Date('2099-01-01T01:00:00Z'),
        endAt: new Date('2099-01-01T09:00:00Z'),
        registrationDeadline: deadline,
      });
      buildInitial.mockImplementation(async (_tx, _id, check) => {
        await check();
        return { schemaVersion: 7 };
      });
      tx.activityPublishReview.aggregate.mockImplementation(() => {
        expect(tx.user.findFirst).toHaveBeenCalled();
        expect(
          tx.$queryRaw.mock.calls.some(
            ([q]) => Array.isArray(q) && q.join(' ').includes('FOR SHARE OF u, m'),
          ),
        ).toBe(true);
        jest.setSystemTime(deadline.getTime() + ms);
        return Promise.resolve({ _max: { requestVersion: null } });
      });
      tx.activityPublishReview.create.mockResolvedValue({ id: 'accepted', requestVersion: 1 });
      const result = service.submitInitialProposal(
        activityId,
        guarded ? { ...command, expectedInitialDraftHash: 'b'.repeat(64) } : command,
        user,
        meta,
      );
      if (ms) {
        await expect(result).rejects.toMatchObject({
          biz: BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED,
        });
        expect(tx.activityPublishReview.create).not.toHaveBeenCalled();
        expect(audit.log).not.toHaveBeenCalled();
      } else {
        await expect(result).resolves.toMatchObject({ id: 'accepted' });
        expect(tx.activityPublishReview.create.mock.calls).toMatchObject([
          [
            {
              data: { submittedAt: deadline },
            },
          ],
        ]);
        expect(audit.log).toHaveBeenCalledTimes(1);
      }
      expect(tx.activityPublishReview.aggregate).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('checks the version only after the Activity lock, and rejection never writes', async () => {
    const { service, tx, buildInitial, audit } = harness();
    let grantActivityLock!: (value: { id: string }[]) => void;
    tx.$queryRaw.mockReturnValueOnce(new Promise((resolve) => (grantActivityLock = resolve)));
    let currentVersion = 1;
    buildInitial.mockImplementation((_tx, _id, _revalidate, expectedVersion) =>
      expectedVersion === currentVersion
        ? Promise.resolve({})
        : Promise.reject(new BizException(BizCode.REGISTRATION_FORM_VERSION_INVALID)),
    );

    const result = service.submitInitialProposal(
      activityId,
      { ...command, expectedRegistrationFormVersion: 1 },
      user,
      meta,
    );
    await Promise.resolve();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(buildInitial).not.toHaveBeenCalled();
    currentVersion = 2;
    grantActivityLock([{ id: activityId }]);
    await expect(result).rejects.toMatchObject({ biz: BizCode.REGISTRATION_FORM_VERSION_INVALID });
    expect(tx.activityPublishReview.create).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([undefined, null, 1])(
    'replays a successful request with confirmation %s before reading the current form',
    async (version) => {
      const { service, tx, buildInitial, audit } = harness();
      const row = {
        id: 'fixture-review',
        activityId,
        requestType: 'initial',
        requestVersion: 1,
        directPublish: false,
        submittedByUserId: user.id,
        status: 'withdrawn',
        requestHash: hashCanonical({
          action: 'publish-review-submit:initial',
          activityId,
          payload:
            version === undefined
              ? command
              : { ...command, expectedRegistrationFormVersion: version },
        }),
      };
      tx.activityPublishReview.findUnique.mockResolvedValue(row);
      tx.auditLog.findMany.mockResolvedValue([submissionAudit(row, user.memberId)]);
      const submit = (expectedRegistrationFormVersion?: number | null) =>
        service.submitInitialProposal(
          activityId,
          { ...command, expectedRegistrationFormVersion },
          user,
          meta,
        );
      await expect(submit(version)).resolves.toBe(row);
      await expect(submit(2)).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
      });
      tx.activityPublishReview.findUnique.mockResolvedValue({
        ...row,
        submittedByUserId: 'different-user',
      });
      await expect(submit(version)).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
      });
      expect(buildInitial).not.toHaveBeenCalled();
      expect(tx.activityPublishReview.create).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
    },
  );
});

describe.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])('initial replay, P2002 recovery = %s, whole draft = %s', (recovery, guarded) => {
  const request = guarded ? { ...command, expectedInitialDraftHash: 'c'.repeat(64) } : command;
  it.each([
    'original',
    'rebound',
    'disabled',
    'revoked',
    'transfer',
    'missing',
    'mismatched',
    'duplicate',
    'wrong version',
    'different activity',
    'changed live link',
    'legacy pending',
    'legacy closed',
    'damaged digest',
  ] as const)('revalidates %s before returning any snapshot', async (scenario) => {
    const h = harness();
    const row = {
      id: 'fixture-review',
      activityId,
      submittedByUserId: user.id,
      requestType: 'initial',
      requestVersion: 1,
      directPublish: false,
      status: 'returned',
      snapshot: { private: '不应外露' },
      requestHash: hashCanonical({
        action: 'publish-review-submit:initial',
        activityId,
        payload: request,
      }),
    };
    const evidence = submissionAudit(row, scenario === 'rebound' ? 'prior-member' : user.memberId);
    if (scenario === 'legacy pending') row.status = 'pending';
    if (scenario === 'legacy pending' || scenario === 'legacy closed')
      Reflect.deleteProperty(evidence.context.extra, 'submissionIdentityDigest');
    if (scenario === 'damaged digest') {
      row.status = 'pending';
      evidence.context.extra.submissionIdentityDigest = '';
    }
    if (scenario === 'changed live link')
      h.tx.user.findFirst.mockResolvedValue({ ...user, memberId: 'new-live-member' });
    if (scenario === 'mismatched') evidence.actorUserId = 'foreign-account';
    if (scenario === 'wrong version') evidence.context.extra.requestVersion = 7;
    if (scenario === 'different activity') row.activityId = 'different';
    h.tx.auditLog.findMany.mockResolvedValue(
      scenario === 'missing' ? [] : scenario === 'duplicate' ? [evidence, evidence] : [evidence],
    );
    if (scenario === 'disabled') h.tx.user.findFirst.mockResolvedValue(null);
    if (scenario === 'revoked') h.resolve.mockResolvedValue({ canUseApp: false });
    if (recovery) {
      h.tx.activityPublishReview.findUnique.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('synthetic', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
    }
    if (scenario === 'transfer') {
      if (recovery)
        h.tx.activity.findUniqueOrThrow.mockResolvedValueOnce({ initiatorMemberId: user.memberId });
      h.tx.activity.findUniqueOrThrow.mockResolvedValue({ initiatorMemberId: 'different' });
    }
    h.tx.activityPublishReview.findUnique.mockResolvedValue(row);
    const adapter = jest.fn().mockResolvedValue(undefined);
    const result = h.service.submitInitialProposal(activityId, request, user, meta, adapter);
    if (scenario === 'original' || scenario === 'legacy pending')
      await expect(result).resolves.toBe(row);
    else {
      const errors: Partial<Record<typeof scenario, BizCodeEntry>> = {
        disabled: BizCode.UNAUTHORIZED,
        revoked: BizCode.FORBIDDEN,
        transfer: BizCode.ACTIVITY_NOT_FOUND,
        'changed live link': BizCode.RBAC_FORBIDDEN,
      };
      await expect(result).rejects.toMatchObject({
        biz: errors[scenario] ?? BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
      });
    }
    expect(adapter).toHaveBeenCalledTimes(recovery ? 2 : 1);
    expect(h.tx.$queryRaw.mock.calls.filter(([, id]) => id === activityId)).toHaveLength(
      recovery ? 2 : 1,
    );
    expect(h.buildInitial).not.toHaveBeenCalled();
    expect(h.initialDraftHash).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.tx.activityPublishReview.create).not.toHaveBeenCalled();
  });
});

it('keeps draft template data private even with a stale owner assignment', async () => {
  const { service, tx } = harness();
  const other = { ...user, memberId: 'other' };
  await expect(service.templateResolution(activityId, user)).resolves.toEqual({ version: 1 });
  await expect(service.templateResolution(activityId, other)).rejects.toMatchObject({
    biz: BizCode.ACTIVITY_NOT_FOUND,
  });
  tx.activity.findUniqueOrThrow.mockResolvedValueOnce({
    statusCode: 'published',
    initiatorMemberId: user.memberId,
  });
  await expect(service.templateResolution(activityId, other)).resolves.toEqual({ version: 1 });
});

it('compares the final proposal after locking the submitting member and refuses a stale confirmation', async () => {
  const { service, tx, buildInitial, initialDraftHash, audit } = harness();
  const snapshot = { schemaVersion: 7, sessions: [{ name: 'edited' }] };
  tx.activityPublishReview.aggregate.mockResolvedValue({ _max: { requestVersion: null } });
  tx.activityPublishReview.create.mockResolvedValue({ id: 'accepted', requestVersion: 1 });
  buildInitial.mockResolvedValue(snapshot);
  const request = { ...command, expectedInitialDraftHash: 'a'.repeat(64) };
  await expect(
    service.submitInitialProposal(activityId, request, user, meta),
  ).rejects.toMatchObject({
    biz: BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
  });
  expect(initialDraftHash).toHaveBeenCalledWith(tx, activityId, user, snapshot);
  expect(tx.$queryRaw.mock.invocationCallOrder.at(-1)).toBeLessThan(
    initialDraftHash.mock.invocationCallOrder[0],
  );
  expect(tx.activityPublishReview.create).not.toHaveBeenCalled();
  expect(audit.log).not.toHaveBeenCalled();
});

it.each(['revoked', 'rebound'])(
  'checks the final %s identity before revealing a changed draft',
  async (scenario) => {
    const h = harness();
    h.buildInitial.mockImplementation(async (_tx, _id, check) => {
      await check();
      if (scenario === 'revoked') h.resolve.mockResolvedValue({ canUseApp: false });
      else h.tx.user.findFirst.mockResolvedValue({ ...user, memberId: 'later-member' });
      return { schemaVersion: 7 };
    });
    await expect(
      h.service.submitInitialProposal(
        activityId,
        { ...command, expectedInitialDraftHash: 'a'.repeat(64) },
        user,
        meta,
      ),
    ).rejects.toMatchObject({
      biz: scenario === 'revoked' ? BizCode.FORBIDDEN : BizCode.RBAC_FORBIDDEN,
    });
    expect(h.initialDraftHash).not.toHaveBeenCalled();
    expect(h.tx.activityPublishReview.create).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  },
);

it('replays the same confirmed request after the deadline but rejects adding, changing or removing a condition', async () => {
  const h = harness();
  const guarded = { ...command, expectedInitialDraftHash: 'b'.repeat(64) };
  h.tx.activity.findUniqueOrThrow.mockResolvedValue({
    initiatorMemberId: user.memberId,
    statusCode: 'draft',
    registrationDeadline: new Date(0),
    endAt: new Date(1),
  });
  const row = {
    id: 'old-review',
    activityId,
    submittedByUserId: user.id,
    requestType: 'initial',
    requestVersion: 1,
    directPublish: false,
    status: 'withdrawn',
    requestHash: hashCanonical({
      action: 'publish-review-submit:initial',
      activityId,
      payload: guarded,
    }),
  };
  h.tx.auditLog.findMany.mockResolvedValue([submissionAudit(row, user.memberId)]);
  h.tx.activityPublishReview.findUnique.mockResolvedValue(row);
  const submit = (expectedInitialDraftHash?: string) =>
    h.service.submitInitialProposal(
      activityId,
      { ...command, expectedInitialDraftHash },
      user,
      meta,
    );
  await expect(submit(guarded.expectedInitialDraftHash)).resolves.toBe(row);
  for (const hash of [undefined, 'c'.repeat(64)])
    await expect(submit(hash)).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    });
  row.requestHash = hashCanonical({
    action: 'publish-review-submit:initial',
    activityId,
    payload: command,
  });
  await expect(submit(guarded.expectedInitialDraftHash)).rejects.toMatchObject({
    biz: BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
  });
  await expect(submit()).resolves.toBe(row);
  expect(h.buildInitial).not.toHaveBeenCalled();
  expect(h.initialDraftHash).not.toHaveBeenCalled();
  expect(h.tx.activityPublishReview.create).not.toHaveBeenCalled();
  expect(h.audit.log).not.toHaveBeenCalled();
});
