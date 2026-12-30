import { createHash } from 'node:crypto';

import { Prisma, Role, UserStatus } from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { ActivityParticipationPolicy } from '../activities/activity-participation-policy';
import { RegistrationUploadSessionService } from './registration-upload-session.service';

const USER: CurrentUserPayload = {
  id: 'upload-user-1',
  username: 'upload-user',
  role: Role.USER,
  status: UserStatus.ACTIVE,
  memberId: 'upload-member-1',
};
const META: AuditMeta = { requestId: 'upload-unit', ip: null, ua: null };
const TOKEN = 'one-time-raw-token';

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a record');
  }
  return value as Record<string, unknown>;
}

function firstMockArgument(mock: jest.Mock): unknown {
  const calls = mock.mock.calls as unknown;
  if (!Array.isArray(calls) || !Array.isArray(calls[0])) {
    throw new Error('Expected a mock call');
  }
  return calls[0][0];
}

function liveActivity() {
  return {
    id: 'upload-activity-1',
    visibilityCode: 'department',
    statusCode: 'published',
    registrationModeCode: 'open_apply',
    invitations: [],
    isPublicRegistration: true,
    registrationDeadline: new Date('2099-01-01T00:00:00.000Z'),
    endAt: new Date('2099-01-02T00:00:00.000Z'),
  };
}

function activeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'upload-session-1',
    activityId: 'upload-activity-1',
    memberId: 'upload-member-1',
    formVersionId: 'upload-form-1',
    tokenHash: createHash('sha256').update(TOKEN, 'utf8').digest('hex'),
    expiresAt: new Date('2099-01-01T00:00:00.000Z'),
    statusCode: 'active',
    ...overrides,
  };
}

function harness(options: { session?: Record<string, unknown>; existing?: unknown } = {}) {
  let transactionDepth = 0;
  const calls: string[] = [];
  const session = options.session ?? activeSession();
  const tx = {
    $queryRaw: jest.fn().mockImplementation((query: { strings?: readonly string[] }) => {
      const text = query.strings?.join('') ?? '';
      if (text.includes('"Activity"')) return [{ id: 'upload-activity-1' }];
      if (text.includes('"Member"')) return [{ status: 'ACTIVE', deletedAt: null }];
      if (text.includes('"User"')) return [{ status: 'ACTIVE', deletedAt: null, role: Role.USER }];
      if (text.includes('"RegistrationUploadSession"')) return [session];
      throw new Error('Unexpected query');
    }),
    activity: { findFirst: jest.fn().mockResolvedValue(liveActivity()) },
    activityRegistration: { findFirst: jest.fn().mockResolvedValue(null) },
    activityRegistrationRevision: { findFirst: jest.fn().mockResolvedValue(null) },
    activityParticipationIdentity: { findMany: jest.fn().mockResolvedValue([]) },
    attendancePunchEvent: { findFirst: jest.fn().mockResolvedValue(null) },
    activitySession: {
      findMany: jest.fn().mockResolvedValue([
        { id: 's1', positions: [{ id: 'p1' }, { id: 'other' }] },
        { id: 's2', positions: [{ id: 'p2' }] },
      ]),
    },
    registrationFormVersion: { findFirst: jest.fn().mockResolvedValue({ id: 'upload-form-1' }) },
    registrationUploadSession: {
      create: jest.fn().mockResolvedValue({
        id: 'upload-session-created',
        expiresAt: new Date('2099-01-01T00:00:00.000Z'),
      }),
    },
    attachment: { findFirst: jest.fn().mockResolvedValue(options.existing ?? null) },
  };
  const prisma = {
    $transaction: jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => {
      transactionDepth += 1;
      calls.push('transaction-open');
      try {
        return await callback(tx);
      } finally {
        calls.push('transaction-close');
        transactionDepth -= 1;
      }
    }),
    attachment: { findFirst: jest.fn().mockResolvedValue(options.existing ?? null) },
  };
  const attachments = {
    validateRegistrationUploadOutsideTransactionTrusted: jest.fn().mockImplementation(() => {
      expect(transactionDepth).toBe(0);
      calls.push('validate');
      return Promise.resolve({ opaque: 'validated' });
    }),
    prepareRegistrationUploadInTransactionTrusted: jest.fn().mockImplementation(() => {
      expect(transactionDepth).toBe(1);
      calls.push('prepare');
      return Promise.resolve({ opaque: 'prepared' });
    }),
    putRegistrationUploadAndVerifyOutsideTransactionTrusted: jest.fn().mockImplementation(() => {
      expect(transactionDepth).toBe(0);
      calls.push('provider');
      return Promise.resolve({ opaque: 'verified' });
    }),
    finalizeRegistrationUploadInTransactionTrusted: jest.fn().mockImplementation(() => {
      expect(transactionDepth).toBe(1);
      calls.push('finalize');
      return Promise.resolve({ opaque: 'finalized' });
    }),
    registrationUploadResponseTrusted: jest.fn().mockReturnValue({
      attachmentId: 'attachment-1',
      originalName: 'proof.png',
      mime: 'image/png',
      size: 12,
      createdAt: new Date('2099-01-01T00:00:00.000Z'),
    }),
  };
  const original = new ActivityParticipationPolicy();
  const policy = {
    canRegisterSelf: jest.fn(original.canRegisterSelf.bind(original)),
    canRegisterByInvitation: jest.fn(original.canRegisterByInvitation.bind(original)),
    canRegisterByAdmin: jest.fn(original.canRegisterByAdmin.bind(original)),
  };
  const evaluation = {
    activity: { resultCode: 'pass' },
    sessions: new Map([
      ['s1', { resultCode: 'pass' }],
      ['s2', { resultCode: 'pass' }],
    ]),
    positions: new Map([
      ['p1', { resultCode: 'pass' }],
      ['p2', { resultCode: 'pass' }],
      ['other', { resultCode: 'pass' }],
    ]),
  };
  const qualification = { evaluate: jest.fn().mockResolvedValue(evaluation) };
  const insurance = { isMemberInsuredForActivity: jest.fn().mockResolvedValue(true) };
  const lifecycle = {
    assertCapacityPointersReconciledInTransactionTrusted: jest.fn().mockResolvedValue(undefined),
    assertParticipationRevisionsReconciledInTransactionTrusted: jest
      .fn()
      .mockResolvedValue(new Map()),
  };
  return {
    service: new RegistrationUploadSessionService(
      prisma as never,
      policy as never,
      attachments as never,
      { getActivityManagementScope: jest.fn().mockResolvedValue(undefined) } as never,
      qualification as never,
      insurance as never,
      lifecycle as never,
    ),
    tx,
    prisma,
    attachments,
    policy,
    calls,
    evaluation,
    qualification,
    insurance,
    lifecycle,
  };
}

function file() {
  return {
    originalName: 'proof.png',
    mime: 'image/png',
    size: 12,
    buffer: Buffer.from('89504e470d0a1a0a00000000', 'hex'),
  };
}

function invitation(
  sessionId: string | null,
  positionId: string | null,
  expiresAt = new Date('2099-01-01T00:00:00Z'),
) {
  return { sessionId, positionId, expiresAt };
}

function open(service: RegistrationUploadSessionService) {
  return service.create('upload-activity-1', USER, 'upload-member-1');
}

function send(service: RegistrationUploadSessionService) {
  return service.upload({
    activityId: 'upload-activity-1',
    sessionId: 'upload-session-1',
    token: TOKEN,
    file: file(),
    user: USER,
    memberId: 'upload-member-1',
    auditMeta: META,
  });
}

function afterTransfer(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options);
  const row = {
    ...liveActivity(),
    requiresInsurance: false,
    invitations: [invitation('s1', 'p1')],
  };
  h.tx.activity.findFirst.mockImplementation(({ where }: { where: { visibilityCode?: string } }) =>
    where.visibilityCode === 'department' && row.invitations.length ? row : null,
  );
  return { ...h, row };
}

describe('RegistrationUploadSessionService', () => {
  it('returns a raw CSPRNG token only once while storing only its SHA-256 hash', async () => {
    const { service, tx } = harness();
    tx.registrationFormVersion.findFirst.mockResolvedValue({ id: 'upload-form-1', version: 6 });
    const created = await service.create('upload-activity-1', USER, 'upload-member-1');

    const persisted = record(record(firstMockArgument(tx.registrationUploadSession.create)).data);
    const tokenHash = persisted.tokenHash;
    if (typeof tokenHash !== 'string') throw new Error('Expected a token hash');
    expect(created.id).toBe('upload-session-created');
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(created.expiresAt).toBeInstanceOf(Date);
    expect(created.formVersion).toBe(6);
    expect(tokenHash).toBe(createHash('sha256').update(created.token, 'utf8').digest('hex'));
    expect(tokenHash).not.toBe(created.token);
    expect(created.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 60 * 1000);
  });

  it('delegates published/window/public-registration eligibility to ActivityParticipationPolicy', async () => {
    const { service, tx, policy } = harness();
    tx.activity.findFirst.mockImplementation(({ where }: { where: Record<string, unknown> }) => {
      expect(where.statusCode).toBeUndefined();
      return { ...liveActivity(), statusCode: 'draft' };
    });
    policy.canRegisterSelf.mockReturnValue({
      allowed: false,
      biz: BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN,
    });

    await expect(service.create('upload-activity-1', USER, 'upload-member-1')).rejects.toEqual(
      new BizException(BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN),
    );
    expect(tx.registrationUploadSession.create).not.toHaveBeenCalled();
  });

  it.each(['invitation_only', 'admin_only'])(
    '公开标记真，改为 %s 后不能新开或续传，仅有效邀请可办理',
    async (registrationModeCode) => {
      const h = harness();
      await open(h.service);
      h.tx.activity.findFirst.mockResolvedValue({ ...liveActivity(), registrationModeCode });
      await expect(open(h.service)).rejects.toEqual(
        new BizException(BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION),
      );
      await expect(send(h.service)).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));
      expect(h.tx.registrationUploadSession.create).toHaveBeenCalledTimes(1);
      expect(h.calls).not.toContain('validate');
      expect(
        h.attachments.putRegistrationUploadAndVerifyOutsideTransactionTrusted,
      ).not.toHaveBeenCalled();
      h.tx.activity.findFirst.mockResolvedValue({
        ...liveActivity(),
        registrationModeCode,
        invitations: [invitation(null, null)],
      });
      await expect(open(h.service)).resolves.toMatchObject({ id: 'upload-session-created' });
      await expect(send(h.service)).resolves.toMatchObject({ attachmentId: 'attachment-1' });
      expect(h.policy.canRegisterByInvitation).toHaveBeenCalled();
    },
  );

  it('allows an invited member to open and use an attachment session for a non-public activity', async () => {
    const { service, tx, policy } = harness();
    tx.activity.findFirst.mockResolvedValue({
      ...liveActivity(),
      isPublicRegistration: false,
      invitations: [invitation(null, null)],
    });
    await expect(
      service.create('upload-activity-1', USER, 'upload-member-1'),
    ).resolves.toMatchObject({
      id: 'upload-session-created',
    });
    expect(policy.canRegisterByAdmin).not.toHaveBeenCalled();
    expect(policy.canRegisterByInvitation).toHaveBeenCalled();
    expect(policy.canRegisterSelf).not.toHaveBeenCalled();
    const lookup = record(firstMockArgument(tx.activity.findFirst));
    const invitations = record(record(lookup.select).invitations);
    const where = record(invitations.where);
    expect(where.memberId).toBe('upload-member-1');
    expect(where.statusCode).toBe('pending');
    expect(record(where.expiresAt).gt).toBeInstanceOf(Date);
    expect(where).toMatchObject({
      revokedAt: null,
      respondedAt: null,
      operationKey: null,
      requestHash: null,
    });
    expect(invitations.take).toBeUndefined();
    await expect(send(service)).resolves.toMatchObject({ attachmentId: 'attachment-1' });
    expect(policy.canRegisterByAdmin).not.toHaveBeenCalled();
  });

  it('does not give a paused invitation the admin route, and retains only an existing safe response', async () => {
    const h = harness();
    const paused = {
      ...liveActivity(),
      isPublicRegistration: false,
      registrationModeCode: 'paused',
      invitations: [invitation('s1', 'p1')],
    };
    h.tx.activity.findFirst.mockResolvedValue(paused);
    await expect(open(h.service)).rejects.toEqual(
      new BizException(BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION),
    );
    await expect(send(h.service)).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));
    expect(h.policy.canRegisterByAdmin).not.toHaveBeenCalled();
    expect(h.tx.registrationUploadSession.create).not.toHaveBeenCalled();
    expect(
      h.attachments.validateRegistrationUploadOutsideTransactionTrusted,
    ).not.toHaveBeenCalled();
    h.tx.attachment.findFirst.mockResolvedValue({
      id: 'prior',
      originalName: 'proof.png',
      mime: 'image/png',
      size: 12,
      createdAt: new Date(),
    });
    await expect(send(h.service)).resolves.toMatchObject({ attachmentId: 'prior' });
    expect(h.calls).not.toContain('provider');
    h.tx.activity.findFirst.mockResolvedValue({ ...paused, invitations: [] });
    await expect(send(h.service)).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));
  });

  it('does not borrow invitation-only visibility for public registration or an accepted invitation', async () => {
    const h = harness();
    h.tx.activity.findFirst.mockResolvedValue({ ...liveActivity(), visibilityCode: 'invitation' });
    await expect(open(h.service)).rejects.toEqual(new BizException(BizCode.ACTIVITY_NOT_FOUND));
    await expect(send(h.service)).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));
    expect(h.tx.registrationUploadSession.create).not.toHaveBeenCalled();
    expect(h.calls).not.toContain('validate');
  });

  it('keeps ordinary self registration independent when a second path has no eligible invitation', async () => {
    const h = harness();
    h.tx.activity.findFirst.mockResolvedValue({
      ...liveActivity(),
      invitations: [invitation('removed', null)],
    });
    h.tx.activitySession.findMany.mockResolvedValue([]);
    await open(h.service);
    await send(h.service);
    expect(h.policy.canRegisterSelf).toHaveBeenCalled();
    expect(h.policy.canRegisterByAdmin).not.toHaveBeenCalled();
    expect(h.qualification.evaluate).not.toHaveBeenCalled();
  });

  it.each(['event', 'session', 'position', 'bare'])(
    'requires one eligible choice for a transferred %s invitation',
    async (kind) => {
      const h = afterTransfer();
      h.evaluation.positions.set('other', { resultCode: 'fail' });
      h.evaluation.positions.set('p1', { resultCode: 'warn' });
      h.evaluation.sessions.set('s2', { resultCode: 'fail' });
      if (kind === 'event') h.row.invitations = [invitation(null, null)];
      if (kind === 'session' || kind === 'bare') h.row.invitations = [invitation('s1', null)];
      if (kind === 'bare')
        h.tx.activitySession.findMany.mockResolvedValue([{ id: 's1', positions: [] }]);
      await open(h.service);
      expect(h.qualification.evaluate).toHaveBeenCalledTimes(1);
      await send(h.service);
      expect(h.qualification.evaluate).toHaveBeenCalledTimes(4);
      expect(h.policy.canRegisterSelf).not.toHaveBeenCalled();
      expect(h.policy.canRegisterByAdmin).not.toHaveBeenCalled();
      expect(h.insurance.isMemberInsuredForActivity).not.toHaveBeenCalled();
    },
  );

  it.each(['s1', 's2'])(
    'accepts the other invitation if %s is blocked and never joins across slots',
    async (blocked) => {
      const h = afterTransfer();
      h.row.invitations = [invitation('s1', 'p1'), invitation('s2', 'p2')];
      h.evaluation.sessions.set(blocked, { resultCode: 'fail' });
      await open(h.service);
      expect(h.qualification.evaluate).toHaveBeenCalledTimes(1);
      expect(record(firstMockArgument(h.qualification.evaluate)).targets).toEqual([
        { sessionId: 's1', positionId: 'p1' },
        { sessionId: 's2', positionId: 'p2' },
      ]);
      h.evaluation.positions.set(blocked === 's1' ? 'p2' : 'p1', { resultCode: 'fail' });
      await expect(open(h.service)).rejects.toEqual(new BizException(BizCode.ACTIVITY_NOT_FOUND));
      await expect(send(h.service)).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));
      expect(h.tx.registrationUploadSession.create).toHaveBeenCalledTimes(1);
      expect(h.calls).not.toContain('validate');
    },
  );

  it.each([
    'no-session',
    'foreign-position',
    'unbound-position',
    'blocked-position',
    'missing-position',
    'missing-session',
    'profile',
    'insurance',
    'no-form',
    'revoked',
  ])('denies creation and continuation without a feasible choice (%s)', async (reason) => {
    const h = afterTransfer();
    if (reason === 'no-session') h.tx.activitySession.findMany.mockResolvedValue([]);
    if (reason === 'foreign-position') h.row.invitations = [invitation('s1', 'p2')];
    if (reason === 'unbound-position') h.row.invitations = [invitation(null, 'p1')];
    if (reason === 'blocked-position') h.evaluation.positions.set('p1', { resultCode: 'fail' });
    if (reason === 'missing-position') h.evaluation.positions.delete('p1');
    if (reason === 'missing-session') h.evaluation.sessions.delete('s1');
    if (reason === 'profile') h.evaluation.activity.resultCode = 'fail';
    if (reason === 'insurance') {
      h.row.requiresInsurance = true;
      h.insurance.isMemberInsuredForActivity.mockResolvedValue(false);
    }
    if (reason === 'no-form') h.tx.registrationFormVersion.findFirst.mockResolvedValue(null);
    if (reason === 'revoked') h.row.invitations = [];
    await expect(open(h.service)).rejects.toEqual(new BizException(BizCode.ACTIVITY_NOT_FOUND));
    await expect(send(h.service)).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));
    expect(h.tx.registrationUploadSession.create).not.toHaveBeenCalled();
    expect(h.calls).not.toContain('validate');
  });

  it.each([
    'cancelled',
    'reject',
    'pending',
    'waitlisted',
    'pass',
    'soft-deleted',
    'punched',
    'orphan',
    'drift',
  ])(
    'checks the existing registration before receiving department invitation material (%s)',
    async (status) => {
      const h = afterTransfer();
      const head = {
        id: 'head',
        statusCode: status === 'punched' || status === 'drift' ? 'cancelled' : status,
        deletedAt: status === 'soft-deleted' ? new Date() : null,
        currentRevision: 1,
      };
      if (status !== 'orphan') h.tx.activityRegistration.findFirst.mockResolvedValue(head);
      h.tx.activityRegistrationRevision.findFirst.mockResolvedValue({ id: 'revision' });
      h.tx.activityParticipationIdentity.findMany.mockResolvedValue([
        {
          id: 'identity',
          registrationId: head.id,
          currentStatusCode: status === 'reject' ? 'rejected' : 'cancelled',
        },
      ]);
      if (status === 'punched')
        h.tx.attendancePunchEvent.findFirst.mockResolvedValue({ id: 'punch' });
      if (status === 'drift')
        h.lifecycle.assertCapacityPointersReconciledInTransactionTrusted.mockRejectedValue(
          new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED),
        );
      if (status === 'reject' || status === 'cancelled') {
        await open(h.service);
        await send(h.service);
        expect(h.calls).toContain('finalize');
        return;
      }
      await expect(open(h.service)).rejects.toEqual(new BizException(BizCode.ACTIVITY_NOT_FOUND));
      await expect(send(h.service)).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));
      expect(h.tx.registrationUploadSession.create).not.toHaveBeenCalled();
      expect(h.calls).not.toContain('validate');
    },
  );

  it.each(['activity', 'member', 'binding', 'prepare', 'finalize', 'session', 'existing'])(
    'rechecks after waiting or leaving the transaction at %s',
    async (stage) => {
      const h = afterTransfer();
      const query = h.tx.$queryRaw.getMockImplementation()!;
      const queries: string[] = [];
      h.tx.$queryRaw.mockImplementation((q: { strings?: readonly string[] }) => {
        const sql = q.strings?.join('') ?? '';
        queries.push(sql.match(/FROM "([^"]+)"/)?.[1] ?? '');
        if (stage === 'activity' && sql.includes('"Activity"')) h.row.invitations = [];
        if (stage === 'member' && sql.includes('"Member"'))
          return [{ status: 'INACTIVE', deletedAt: null }];
        if (stage === 'binding' && sql.includes('"User"')) return [];
        if (stage === 'session' && sql.includes('"RegistrationUploadSession"'))
          return [activeSession({ statusCode: 'consumed' })];
        return query(q) as unknown;
      });
      if (stage === 'prepare')
        h.attachments.validateRegistrationUploadOutsideTransactionTrusted.mockImplementationOnce(
          () => {
            h.row.registrationModeCode = 'paused';
            return Promise.resolve({ opaque: 'validated' });
          },
        );
      if (stage === 'finalize')
        h.attachments.putRegistrationUploadAndVerifyOutsideTransactionTrusted.mockImplementationOnce(
          () => {
            h.row.requiresInsurance = true;
            h.insurance.isMemberInsuredForActivity.mockResolvedValue(false);
            return Promise.resolve({ opaque: 'verified' });
          },
        );
      if (stage === 'existing') {
        h.tx.attachment.findFirst.mockResolvedValue({ id: 'prior' });
        h.row.invitations = [];
      }
      await expect(send(h.service)).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));
      expect(queries.slice(0, 4)).toEqual(
        ['Activity', 'Member', 'User', 'RegistrationUploadSession'].slice(
          0,
          stage === 'member' ? 2 : stage === 'binding' ? 3 : 4,
        ),
      );
      if (stage !== 'finalize')
        expect(h.attachments.prepareRegistrationUploadInTransactionTrusted).not.toHaveBeenCalled();
      expect(h.attachments.finalizeRegistrationUploadInTransactionTrusted).not.toHaveBeenCalled();
    },
  );

  it('does not extend the working invite with a longer, ineligible one while waiting for insurance', async () => {
    jest.useFakeTimers({ now: new Date('2098-01-02T00:00:00Z') });
    try {
      const h = afterTransfer();
      h.row.requiresInsurance = true;
      h.row.invitations = [
        invitation('s1', 'p1', new Date(Date.now() + 15)),
        invitation('s2', 'p2'),
      ];
      h.evaluation.positions.set('p2', { resultCode: 'fail' });
      h.insurance.isMemberInsuredForActivity.mockImplementation(() => {
        jest.advanceTimersByTime(15);
        return Promise.resolve(true);
      });
      await expect(open(h.service)).rejects.toEqual(new BizException(BizCode.ACTIVITY_NOT_FOUND));
      expect(h.tx.registrationUploadSession.create).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([true, false])(
    'rechecks a concurrent upload winner before returning it (still allowed=%s)',
    async (allowed) => {
      const h = afterTransfer();
      h.attachments.finalizeRegistrationUploadInTransactionTrusted.mockImplementationOnce(() => {
        h.tx.attachment.findFirst.mockResolvedValue({
          id: 'winner',
          originalName: 'proof.png',
          mime: 'image/png',
          size: 12,
          createdAt: new Date(),
        });
        if (!allowed) h.row.invitations = [];
        throw new Prisma.PrismaClientKnownRequestError('concurrent winner', {
          code: 'P2002',
          clientVersion: 'test',
        });
      });
      if (allowed) await expect(send(h.service)).resolves.toMatchObject({ attachmentId: 'winner' });
      else
        await expect(send(h.service)).rejects.toEqual(
          new BizException(BizCode.ATTACHMENT_NOT_FOUND),
        );
      expect(h.prisma.$transaction).toHaveBeenCalledTimes(4);
      expect(h.prisma.attachment.findFirst).not.toHaveBeenCalled();
      expect(
        h.attachments.putRegistrationUploadAndVerifyOutsideTransactionTrusted,
      ).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses session creation when the current active Form has no file question', async () => {
    const { service, tx } = harness();
    tx.registrationFormVersion.findFirst.mockResolvedValue(null);

    await expect(service.create('upload-activity-1', USER, 'upload-member-1')).rejects.toEqual(
      new BizException(BizCode.ATTACHMENT_NOT_FOUND),
    );
    expect(tx.registrationUploadSession.create).not.toHaveBeenCalled();
  });

  it.each([
    ['wrong member', activeSession({ memberId: 'someone-else' }), 'upload-member-1'],
    ['wrong route activity', activeSession({ activityId: 'other-activity' }), 'upload-member-1'],
    [
      'expired',
      activeSession({ expiresAt: new Date('2000-01-01T00:00:00.000Z') }),
      'upload-member-1',
    ],
    ['revoked', activeSession({ statusCode: 'revoked' }), 'upload-member-1'],
  ])(
    '%s short-circuits as 13001 before attachment/provider/audit work',
    async (_label, session, memberId) => {
      const { service, attachments } = harness({ session });

      await expect(
        service.upload({
          activityId: 'upload-activity-1',
          sessionId: 'upload-session-1',
          token: TOKEN,
          file: file(),
          user: USER,
          memberId,
          auditMeta: META,
        }),
      ).rejects.toEqual(new BizException(BizCode.ATTACHMENT_NOT_FOUND));

      expect(
        attachments.validateRegistrationUploadOutsideTransactionTrusted,
      ).not.toHaveBeenCalled();
      expect(attachments.prepareRegistrationUploadInTransactionTrusted).not.toHaveBeenCalled();
      expect(
        attachments.putRegistrationUploadAndVerifyOutsideTransactionTrusted,
      ).not.toHaveBeenCalled();
      expect(attachments.finalizeRegistrationUploadInTransactionTrusted).not.toHaveBeenCalled();
    },
  );

  it('replays existing safe metadata without making a second attachment/provider attempt', async () => {
    const existing = {
      id: 'attachment-winner',
      originalName: 'proof.png',
      mime: 'image/png',
      size: 12,
      createdAt: new Date('2099-01-01T00:00:00.000Z'),
    };
    const { service, attachments } = harness({ existing });

    await expect(
      service.upload({
        activityId: 'upload-activity-1',
        sessionId: 'upload-session-1',
        token: TOKEN,
        file: file(),
        user: USER,
        memberId: 'upload-member-1',
        auditMeta: META,
      }),
    ).resolves.toEqual({
      attachmentId: 'attachment-winner',
      originalName: 'proof.png',
      mime: 'image/png',
      size: 12,
      createdAt: existing.createdAt,
    });
    expect(attachments.validateRegistrationUploadOutsideTransactionTrusted).not.toHaveBeenCalled();
    expect(
      attachments.putRegistrationUploadAndVerifyOutsideTransactionTrusted,
    ).not.toHaveBeenCalled();
  });

  it('does validation and Provider work outside the three caller transactions, then finalizes exactly once', async () => {
    const { service, attachments, calls } = harness();

    await expect(
      service.upload({
        activityId: 'upload-activity-1',
        sessionId: 'upload-session-1',
        token: TOKEN,
        file: file(),
        user: USER,
        memberId: 'upload-member-1',
        auditMeta: META,
      }),
    ).resolves.toMatchObject({ attachmentId: 'attachment-1', mime: 'image/png' });

    expect(calls).toEqual([
      'transaction-open',
      'transaction-close',
      'validate',
      'transaction-open',
      'prepare',
      'transaction-close',
      'provider',
      'transaction-open',
      'finalize',
      'transaction-close',
    ]);
    expect(attachments.finalizeRegistrationUploadInTransactionTrusted).toHaveBeenCalledTimes(1);
  });
});
