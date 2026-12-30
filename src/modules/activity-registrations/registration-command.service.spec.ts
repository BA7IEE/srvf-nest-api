import { Prisma, Role, UserStatus } from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode, REGISTRATION_MESSAGES } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { PrismaService } from '../../database/prisma.service';
import { ActivityParticipationPolicy } from '../activities/activity-participation-policy';
import type { AttachmentsService } from '../attachments/attachments.service';
import type { InsuranceRequirementService } from '../insurances/insurance-requirement.service';
import type { AppIdentityResolver } from '../users/app-identity.resolver';
import type { ActivityRegistrationAuditRecorder } from './activity-registration-audit-recorder';
import type { ActivityAllocationService } from './activity-allocation.service';
import type { ActivityRegistrationLifecycleService } from './activity-registration-lifecycle.service';
import type { ActivityQualificationEvaluatorService } from './activity-qualification-evaluator.service';
import type { AppActivityRegistrationCommandDto } from './dto/app/app-activity-registration-command.dto';
import { hashRegistrationCommand } from './registration-command-hash';
import { RegistrationCommandService } from './registration-command.service';

const NOW = new Date('2099-01-01T00:00:00.000Z');
const pendingInvitation = {
  id: 'invite-1',
  activityId: 'activity-1',
  memberId: 'member-1',
  sessionId: null,
  positionId: null,
  respondedAt: null,
  revokedAt: null,
  statusCode: 'pending',
  expiresAt: NOW,
  operationKey: null,
  requestHash: null,
};

function user(): CurrentUserPayload {
  return {
    id: 'user-1',
    username: 'user',
    role: Role.USER,
    status: UserStatus.ACTIVE,
    memberId: 'member-1',
  };
}

function command(
  overrides: Partial<AppActivityRegistrationCommandDto> = {},
): AppActivityRegistrationCommandDto {
  return {
    operationKey: 'operation-1',
    formVersion: null,
    answers: [],
    preferences: [],
    ...overrides,
  };
}

function makeTx(
  options: {
    visibilityCode?: string | null;
    gradeCode?: string;
    memberStatus?: string;
    isPublicRegistration?: boolean;
    registrationModeCode?: string | null;
    deadline?: Date;
    allocationModeCode?: string;
  } = {},
) {
  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 'activity-1',
          statusCode: 'published',
          visibilityCode: options.visibilityCode ?? null,
          isPublicRegistration: options.isPublicRegistration ?? true,
          registrationModeCode: options.registrationModeCode ?? null,
          registrationDeadline: options.deadline ?? null,
          genderRequirementCode: null,
          requiresInsurance: false,
          allocationModeCode: options.allocationModeCode ?? 'manual',
          title: '活动',
          startAt: new Date('2099-12-30T00:00:00.000Z'),
          endAt: new Date('2099-12-31T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'member-1',
          status: options.memberStatus ?? 'ACTIVE',
          deletedAt: null,
          gradeCode: options.gradeCode ?? 'level-1',
        },
      ])
      .mockResolvedValueOnce([{ id: 'user-1', role: Role.USER, status: 'ACTIVE', deletedAt: null }])
      .mockResolvedValueOnce([]),
    activity: { findFirst: jest.fn().mockResolvedValue(null) },
    activityRegistrationRevision: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'registration-revision-1', submittedAt: NOW }),
    },
    registrationFormVersion: { findFirst: jest.fn().mockResolvedValue(null) },
    activitySession: { findFirst: jest.fn().mockResolvedValue(null) },
    activityPosition: { findFirst: jest.fn().mockResolvedValue(null) },
    activityRegistration: {
      create: jest.fn().mockResolvedValue({ id: 'registration-1', currentRevision: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    memberProfile: { findFirst: jest.fn().mockResolvedValue(null) },
    registrationFormAnswer: {
      create: jest.fn(),
      findFirst: jest.fn(),
    },
    activityPositionPreference: { createMany: jest.fn() },
    activityParticipationIdentity: {
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    activityParticipationRevision: { create: jest.fn() },
    attendanceRecord: { findFirst: jest.fn() },
    activityCheckIn: { findFirst: jest.fn() },
    attendancePunchEvent: { findFirst: jest.fn() },
  };
  return tx;
}

function makeService(tx: ReturnType<typeof makeTx>, opts: { transactionError?: Error } = {}) {
  const prisma = {
    $transaction: jest
      .fn()
      .mockImplementation(async (callback: (inner: typeof tx) => Promise<unknown>) => {
        if (opts.transactionError) throw opts.transactionError;
        return callback(tx);
      }),
    activityRegistrationRevision: { findFirst: jest.fn() },
  };
  const appIdentity = {
    resolve: jest.fn().mockResolvedValue({ canUseApp: true, member: { id: 'member-1' } }),
  };
  const attachments = {
    inspectRegistrationUploadsForSubmissionInTransactionTrusted: jest.fn(),
    consumeRegistrationUploadsForFormAnswersInTransactionTrusted: jest.fn(),
  };
  const insuranceRequirement = {
    requireForActivityRegistration: jest.fn().mockResolvedValue(null),
    createActivityRegistrationEvidence: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { logCommandCreate: jest.fn().mockResolvedValue(undefined) };
  const lifecycle = {
    assertCapacityPointersReconciledInTransactionTrusted: jest.fn().mockResolvedValue(undefined),
    assertParticipationRevisionsReconciledInTransactionTrusted: jest
      .fn()
      .mockResolvedValue(undefined),
  };
  const qualificationEvaluator = {
    evaluate: jest.fn().mockResolvedValue({
      resultCode: 'pass',
      activity: { resultCode: 'pass', unmetRules: [] },
      sessions: new Map(),
      positions: new Map(),
      snapshotCandidates: [],
    }),
    assertNoBlock: jest.fn(),
    appendSnapshots: jest.fn().mockResolvedValue(undefined),
  };
  const allocations = {
    hasInitializedCapacityTopologyInTransactionTrusted: jest.fn().mockResolvedValue(false),
    applyFirstComeAfterSubmissionInTransactionTrusted: jest.fn().mockResolvedValue(undefined),
  };
  return {
    service: new RegistrationCommandService(
      prisma as unknown as PrismaService,
      appIdentity as unknown as AppIdentityResolver,
      new ActivityParticipationPolicy(),
      insuranceRequirement as unknown as InsuranceRequirementService,
      attachments as unknown as AttachmentsService,
      audit as unknown as ActivityRegistrationAuditRecorder,
      lifecycle as unknown as ActivityRegistrationLifecycleService,
      qualificationEvaluator as unknown as ActivityQualificationEvaluatorService,
      allocations as unknown as ActivityAllocationService,
      { getActivityManagementScope: jest.fn().mockResolvedValue(undefined) } as never,
    ),
    prisma,
    appIdentity,
    attachments,
    insuranceRequirement,
    audit,
    qualificationEvaluator,
    allocations,
  };
}

describe('RegistrationCommandService', () => {
  it('有可报名场次但没有岗位时，先到先得拒绝空偏好且不写入报名', async () => {
    const tx = makeTx({ allocationModeCode: 'first_come' });
    tx.activitySession.findFirst.mockResolvedValue({ id: 'session-1' });
    const { service, allocations, audit } = makeService(tx);
    allocations.hasInitializedCapacityTopologyInTransactionTrusted.mockResolvedValue(true);
    await expect(
      service.submit('activity-1', command(), user(), {
        requestId: 'request-1',
        ip: null,
        ua: null,
      }),
    ).rejects.toMatchObject({ biz: BizCode.BAD_REQUEST });
    expect(tx.activitySession.findFirst).toHaveBeenCalledWith({
      where: { activityId: 'activity-1', statusCode: 'scheduled', deletedAt: null },
      select: { id: true },
    });
    expect(tx.activityRegistration.create).not.toHaveBeenCalled();
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
    expect(tx.activityParticipationIdentity.create).not.toHaveBeenCalled();
    expect(allocations.applyFirstComeAfterSubmissionInTransactionTrusted).not.toHaveBeenCalled();
    expect(audit.logCommandCreate).not.toHaveBeenCalled();
  });

  it.each([
    { visibilityCode: null, memberStatus: 'INACTIVE', biz: BizCode.FORBIDDEN },
    { visibilityCode: 'internal', memberStatus: 'INACTIVE', biz: BizCode.FORBIDDEN },
  ])(
    'denies registration (visibility=$visibilityCode) for $memberStatus ineligible members without writes',
    async ({ visibilityCode, memberStatus, biz }) => {
      const tx = makeTx({ visibilityCode, gradeCode: 'informal', memberStatus });
      const {
        service,
        attachments,
        audit,
        allocations,
        insuranceRequirement,
        qualificationEvaluator,
      } = makeService(tx);

      await expect(
        service.submit('activity-1', command(), user(), {
          requestId: 'request-1',
          ip: null,
          ua: null,
        }),
      ).rejects.toEqual(new BizException(biz));

      for (const effect of [
        tx.activityRegistrationRevision.findFirst,
        tx.activityRegistration.create,
        tx.activityRegistration.updateMany,
        tx.activityRegistrationRevision.create,
        tx.activityParticipationIdentity.create,
        tx.activityParticipationRevision.create,
        tx.registrationFormAnswer.create,
        tx.activityPositionPreference.createMany,
        attachments.consumeRegistrationUploadsForFormAnswersInTransactionTrusted,
        insuranceRequirement.createActivityRegistrationEvidence,
        qualificationEvaluator.appendSnapshots,
        allocations.applyFirstComeAfterSubmissionInTransactionTrusted,
        audit.logCommandCreate,
      ]) {
        expect(effect).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['volunteer', 'reserve'])(
    'uses the qualification evaluator for an active %s',
    async (gradeCode) => {
      const tx = makeTx({ visibilityCode: 'internal', gradeCode });
      const { service, qualificationEvaluator } = makeService(tx);
      await expect(
        service.submit('activity-1', command(), user(), { requestId: 'grade', ip: null, ua: null }),
      ).resolves.toMatchObject({ registrationId: 'registration-1' });
      expect(qualificationEvaluator.assertNoBlock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [{}, BizCode.ACTIVITY_POSITION_REQUIRED],
    [{ memberId: 'someone-else' }, BizCode.ACTIVITY_NOT_FOUND],
    [{ activityId: 'other' }, BizCode.ACTIVITY_NOT_FOUND],
    [{ revokedAt: NOW }, BizCode.ACTIVITY_NOT_FOUND],
    [{ positionId: 'unbound' }, BizCode.ACTIVITY_NOT_FOUND],
    [{ operationKey: 'previous' }, BizCode.ACTIVITY_INVITATION_STATUS_INVALID],
    [{ respondedAt: NOW }, BizCode.ACTIVITY_INVITATION_STATUS_INVALID],
    [{ requestHash: 'ambiguous' }, BizCode.ACTIVITY_INVITATION_STATUS_INVALID],
  ] as const)('仅凭部门邀请不能写入没有有效新增场次或关联不明的报名 %j', async (changes, biz) => {
    const tx = makeTx({ visibilityCode: 'department' });
    const { service, audit } = makeService(tx);
    await expect(
      service.submitInTransaction({
        tx: tx as unknown as Prisma.TransactionClient,
        activityId: 'activity-1',
        dto: command(),
        currentUser: user(),
        memberId: 'member-1',
        requestHash: 'new',
        auditMeta: { requestId: 'department', ip: null, ua: null },
        source: 'invitation',
        invitation: { ...pendingInvitation, ...changes },
      }),
    ).rejects.toEqual(new BizException(biz));
    expect(tx.registrationFormVersion.findFirst).not.toHaveBeenCalled();
    expect(tx.activityRegistration.create).not.toHaveBeenCalled();
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
    expect(audit.logCommandCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['invitation', 'paused'],
    ['self', 'paused'],
    ['self', 'invitation_only'],
    ['self', 'admin_only'],
    ['self', 'open_apply'],
  ] as const)(
    '%s 在 %s 时于表单及写入前拒绝，取锁时读取实际报名方式',
    async (source, registrationModeCode) => {
      const tx = makeTx({
        registrationModeCode,
        isPublicRegistration: source === 'self',
        visibilityCode: registrationModeCode === 'open_apply' ? 'invitation' : null,
      });
      if (registrationModeCode === 'open_apply')
        tx.activity.findFirst.mockResolvedValue({ id: 'activity-1' });
      const { service, audit } = makeService(tx);
      await expect(
        service.submitInTransaction({
          tx: tx as unknown as Prisma.TransactionClient,
          activityId: 'activity-1',
          dto: command(),
          currentUser: user(),
          memberId: 'member-1',
          requestHash: 'new-command',
          auditMeta: { requestId: 'paused', ip: null, ua: null },
          ...(source === 'self' ? { source } : { source, invitation: pendingInvitation }),
        }),
      ).rejects.toEqual(new BizException(BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION));
      const [lock] = tx.$queryRaw.mock.calls[0] as [Prisma.Sql];
      expect(lock.sql).toContain('"registrationModeCode"');
      expect(lock.sql).toContain('"visibilityCode"');
      expect(tx.registrationFormVersion.findFirst).not.toHaveBeenCalled();
      expect(tx.activityRegistration.create).not.toHaveBeenCalled();
      expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
      expect(audit.logCommandCreate).not.toHaveBeenCalled();
    },
  );

  it.each(['accepted', 'declined', 'expired', 'revoked', 'pending'])(
    '邀请 %s 留有操作键却缺报名回执时不得建单或补写',
    async (statusCode) => {
      const tx = makeTx();
      const { service, audit } = makeService(tx);
      const dto = command();
      await expect(
        service.submitInTransaction({
          tx: tx as unknown as Prisma.TransactionClient,
          activityId: 'activity-1',
          dto,
          currentUser: user(),
          memberId: 'member-1',
          requestHash: 'same-request',
          auditMeta: { requestId: 'orphan', ip: null, ua: null },
          source: 'invitation',
          invitation: {
            ...pendingInvitation,
            statusCode,
            operationKey: dto.operationKey,
            requestHash: 'same-request',
          },
        }),
      ).rejects.toEqual(new BizException(BizCode.ACTIVITY_INVITATION_STATUS_INVALID));
      expect(tx.activityRegistration.create).not.toHaveBeenCalled();
      expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
      expect(audit.logCommandCreate).not.toHaveBeenCalled();
    },
  );

  it.each(['self', 'invitation'] as const)(
    '首次 %s 申请在保险核验时过截止，拒绝且不写凭据',
    async (source) => {
      const tx = makeTx({ deadline: NOW });
      const { service, insuranceRequirement, audit } = makeService(tx);
      jest.useFakeTimers().setSystemTime(NOW);
      try {
        insuranceRequirement.requireForActivityRegistration.mockImplementationOnce(() => {
          jest.setSystemTime(+NOW + 1);
          return Promise.resolve(null);
        });
        await expect(
          service.submitInTransaction({
            tx: tx as unknown as Prisma.TransactionClient,
            activityId: 'activity-1',
            dto: command(),
            currentUser: user(),
            memberId: 'member-1',
            requestHash: 'new-request',
            auditMeta: { requestId: 'waiting', ip: null, ua: null },
            ...(source === 'self'
              ? { source }
              : {
                  source,
                  invitation: { ...pendingInvitation, expiresAt: new Date(+NOW + 60000) },
                }),
          }),
        ).rejects.toEqual(new BizException(BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED));
        expect(insuranceRequirement.requireForActivityRegistration).toHaveBeenCalledTimes(1);
        expect(tx.activityRegistration.create).not.toHaveBeenCalled();
        expect(insuranceRequirement.createActivityRegistrationEvidence).not.toHaveBeenCalled();
        expect(audit.logCommandCreate).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('creates a minimal first immutable command chain only after all pre-write rereads', async () => {
    const tx = makeTx({ visibilityCode: 'internal', gradeCode: 'level-1' });
    const { service, audit, insuranceRequirement } = makeService(tx);

    const receipt = await service.submit('activity-1', command(), user(), {
      requestId: 'request-1',
      ip: null,
      ua: null,
    });

    expect(receipt).toEqual({
      registrationId: 'registration-1',
      registrationRevisionId: 'registration-revision-1',
      revision: 1,
      submittedAt: NOW,
    });
    const createOrder = tx.activityRegistration.create.mock.invocationCallOrder[0];
    const formReadOrder = tx.registrationFormVersion.findFirst.mock.invocationCallOrder[0];
    if (createOrder === undefined || formReadOrder === undefined) {
      throw new Error('expected Form read before registration header write');
    }
    expect(createOrder).toBeGreaterThan(formReadOrder);
    const revisionCreateCalls = tx.activityRegistrationRevision.create.mock
      .calls as unknown as readonly [unknown][];
    const revisionCreateInput = revisionCreateCalls[0]?.[0];
    expect(revisionCreateInput).toMatchObject({
      data: {
        registrationId: 'registration-1',
        revision: 1,
        formVersionId: null,
        sourceCode: 'self',
        requestKey: 'operation-1',
      },
    });
    expect(audit.logCommandCreate).toHaveBeenCalledWith(
      expect.objectContaining({ answerCount: 0, preferenceCount: 0, source: 'self' }),
    );
    expect(insuranceRequirement.requireForActivityRegistration).toHaveBeenCalledWith(
      'member-1',
      expect.objectContaining({ id: 'activity-1', requiresInsurance: false }),
      tx,
    );
    expect(insuranceRequirement.createActivityRegistrationEvidence).toHaveBeenCalledWith(
      'registration-1',
      'registration-revision-1',
      'member-1',
      null,
      tx,
    );
  });

  it.each(['internal', null, 'invitation'])(
    'preserves the canonical command for a validated invitation to a %s activity',
    async (visibilityCode) => {
      const tx = makeTx({ visibilityCode, gradeCode: 'informal', isPublicRegistration: false });
      const { service, audit } = makeService(tx);

      await expect(
        service.submitInTransaction({
          tx: tx as unknown as Prisma.TransactionClient,
          activityId: 'activity-1',
          dto: command(),
          currentUser: user(),
          memberId: 'member-1',
          requestHash: 'validated-invitation-command',
          auditMeta: { requestId: 'request-1', ip: null, ua: null },
          source: 'invitation',
          invitation: pendingInvitation,
        }),
      ).resolves.toMatchObject({ registrationId: 'registration-1', revision: 1 });
      expect(audit.logCommandCreate).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'invitation' }),
      );
    },
  );

  it('rejects a missing MemberProfile against a required activity gender before Form or header writes', async () => {
    const tx = makeTx();
    tx.$queryRaw
      .mockReset()
      .mockResolvedValueOnce([
        {
          id: 'activity-1',
          statusCode: 'published',
          isPublicRegistration: true,
          registrationDeadline: null,
          genderRequirementCode: 'female',
          requiresInsurance: false,
          startAt: new Date('2099-12-30T00:00:00.000Z'),
          endAt: new Date('2099-12-31T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'member-1', status: 'ACTIVE', deletedAt: null, gradeCode: 'level-1' },
      ])
      .mockResolvedValueOnce([
        { id: 'user-1', role: Role.USER, status: 'ACTIVE', deletedAt: null },
      ]);
    const { service, insuranceRequirement } = makeService(tx);

    await expect(
      service.submit('activity-1', command(), user(), {
        requestId: 'request-1',
        ip: null,
        ua: null,
      }),
    ).rejects.toEqual(new BizException(REGISTRATION_MESSAGES.missingGender));
    expect(tx.registrationFormVersion.findFirst).not.toHaveBeenCalled();
    expect(tx.activityRegistration.create).not.toHaveBeenCalled();
    expect(insuranceRequirement.requireForActivityRegistration).not.toHaveBeenCalled();
  });

  it('rejects an empty position list for a selected session with a live position before header writes', async () => {
    const tx = makeTx();
    tx.$queryRaw
      .mockReset()
      .mockResolvedValueOnce([
        {
          id: 'activity-1',
          statusCode: 'published',
          isPublicRegistration: true,
          registrationDeadline: null,
          genderRequirementCode: null,
          requiresInsurance: false,
          startAt: new Date('2099-12-30T00:00:00.000Z'),
          endAt: new Date('2099-12-31T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'member-1', status: 'ACTIVE', deletedAt: null, gradeCode: 'level-1' },
      ])
      .mockResolvedValueOnce([{ id: 'user-1', role: Role.USER, status: 'ACTIVE', deletedAt: null }])
      .mockResolvedValueOnce([
        {
          id: 'session-1',
          activityId: 'activity-1',
          statusCode: 'scheduled',
          deletedAt: null,
        },
      ])
      .mockResolvedValueOnce([{ sessionId: 'session-1' }]);
    const { service } = makeService(tx);

    await expect(
      service.submit(
        'activity-1',
        command({ preferences: [{ sessionId: 'session-1', positionIds: [] }] }),
        user(),
        { requestId: 'request-1', ip: null, ua: null },
      ),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_POSITION_REQUIRED));
    expect(tx.activityRegistration.create).not.toHaveBeenCalled();
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
  });

  it('rejects an empty preference list when the activity has any live position before header writes', async () => {
    const tx = makeTx();
    tx.$queryRaw
      .mockReset()
      .mockResolvedValueOnce([
        {
          id: 'activity-1',
          statusCode: 'published',
          isPublicRegistration: true,
          registrationDeadline: null,
          genderRequirementCode: null,
          requiresInsurance: false,
          startAt: new Date('2099-12-30T00:00:00.000Z'),
          endAt: new Date('2099-12-31T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'member-1', status: 'ACTIVE', deletedAt: null, gradeCode: 'level-1' },
      ])
      .mockResolvedValueOnce([{ id: 'user-1', role: Role.USER, status: 'ACTIVE', deletedAt: null }])
      .mockResolvedValueOnce([{ id: 'position-1' }]);
    const { service, insuranceRequirement } = makeService(tx);

    await expect(
      service.submit('activity-1', command(), user(), {
        requestId: 'request-1',
        ip: null,
        ua: null,
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_POSITION_REQUIRED));
    expect(tx.activityRegistration.create).not.toHaveBeenCalled();
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
    expect(insuranceRequirement.requireForActivityRegistration).not.toHaveBeenCalled();
  });

  it('returns the immutable winner before Form/upload revalidation for same key/hash', async () => {
    const tx = makeTx({ visibilityCode: 'internal', gradeCode: 'level-7' });
    const { service } = makeService(tx);
    const dto = command();
    tx.activityRegistrationRevision.findFirst.mockResolvedValue({
      registrationId: 'registration-previous',
      id: 'revision-previous',
      revision: 7,
      submittedAt: NOW,
      requestHash: hashRegistrationCommand({
        actorUserId: 'user-1',
        memberId: 'member-1',
        activityId: 'activity-1',
        source: 'self',
        formVersion: null,
        answers: [],
        preferences: [],
      }),
    });

    await expect(
      service.submit('activity-1', dto, user(), { requestId: 'request-1', ip: null, ua: null }),
    ).resolves.toEqual({
      registrationId: 'registration-previous',
      registrationRevisionId: 'revision-previous',
      revision: 7,
      submittedAt: NOW,
    });
    expect(tx.registrationFormVersion.findFirst).not.toHaveBeenCalled();
  });

  it('maps a P2002 race to the winner receipt rather than exposing Prisma', async () => {
    const tx = makeTx();
    const p2002 = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    const { service, prisma } = makeService(tx, { transactionError: p2002 });
    prisma.activityRegistrationRevision.findFirst.mockResolvedValue({
      registrationId: 'registration-winner',
      id: 'revision-winner',
      revision: 1,
      submittedAt: NOW,
      requestHash: hashRegistrationCommand({
        actorUserId: 'user-1',
        memberId: 'member-1',
        activityId: 'activity-1',
        source: 'self',
        formVersion: null,
        answers: [],
        preferences: [],
      }),
    });

    await expect(
      service.submit('activity-1', command(), user(), {
        requestId: 'request-1',
        ip: null,
        ua: null,
      }),
    ).resolves.toMatchObject({ registrationId: 'registration-winner', revision: 1 });
  });

  it('rejects a different hash for an already-used operation key', async () => {
    const tx = makeTx();
    tx.activityRegistrationRevision.findFirst.mockResolvedValue({
      registrationId: 'registration-previous',
      id: 'revision-previous',
      revision: 1,
      submittedAt: NOW,
      requestHash: 'different',
    });
    const { service } = makeService(tx);

    await expect(
      service.submit('activity-1', command(), user(), {
        requestId: 'request-1',
        ip: null,
        ua: null,
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT));
    expect(tx.registrationFormVersion.findFirst).not.toHaveBeenCalled();
  });
});
