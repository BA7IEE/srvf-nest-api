import { Role, UserStatus } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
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
      create: jest.fn(),
    },
  };
  const prisma = {
    $transaction: (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  };
  const buildInitial = jest.fn<
    Promise<unknown>,
    [client: typeof tx, id: string, revalidate: () => Promise<void>, version?: number | null]
  >();
  const audit = { log: jest.fn() };
  const service = new ActivityPublishReviewSubmitService(
    prisma as never,
    { decide: () => ({ allowed: true, nextStatus: 'pending' }) } as never,
    { toDto: (row: unknown) => row } as never,
    audit as never,
    {} as never,
    {} as never,
    { buildInitial, getTemplateResolution: () => Promise.resolve({ version: 1 }) } as never,
    { assertLockedActivityConsistent: jest.fn().mockResolvedValue(undefined) } as never,
    {} as never,
    {} as never,
  );
  return { service, tx, buildInitial, audit };
}

describe('initial proposal form confirmation', () => {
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
