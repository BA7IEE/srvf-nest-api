import { Prisma, Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { ActivityParticipationPolicy } from '../activities/activity-participation-policy';
import type { AuthzService } from '../authz/authz.service';
import type { RbacService } from '../permissions/rbac.service';
import type { ActivityInvitationAuditRecorder } from './activity-invitation-audit-recorder';
import type { RegistrationCommandService } from './registration-command.service';
import { ActivityInvitationService } from './activity-invitation.service';

const USER: CurrentUserPayload = {
  id: 'user-manager',
  username: 'manager',
  role: Role.USER,
  status: UserStatus.ACTIVE,
  memberId: 'member-manager',
};
const META: AuditMeta = { requestId: 'req-invitation-service', ip: null, ua: null };
const P2002 = new Prisma.PrismaClientKnownRequestError('unique', {
  code: 'P2002',
  clientVersion: 'test',
});

function makePrisma(transaction: jest.Mock) {
  return {
    $transaction: transaction,
    activityInvitation: { findFirst: jest.fn() },
  } as unknown as PrismaService;
}

function makeService(args: {
  transaction: jest.Mock;
  decision?: { allow: boolean; reason?: string };
  globalCan?: boolean;
  explain?: jest.Mock;
}) {
  const authz = {
    explain: args.explain ?? jest.fn().mockResolvedValue(args.decision ?? { allow: true }),
  } as unknown as AuthzService;
  const rbac = {
    can: jest.fn().mockResolvedValue(args.globalCan ?? false),
  } as unknown as RbacService;
  const audit = {
    logInvitationChange: jest.fn().mockResolvedValue(undefined),
  } as unknown as ActivityInvitationAuditRecorder;
  const registrationCommands = {
    submitInTransaction: jest.fn(),
  } as unknown as RegistrationCommandService;
  return new ActivityInvitationService(
    makePrisma(args.transaction),
    authz,
    rbac,
    audit,
    registrationCommands,
    new ActivityParticipationPolicy(),
  );
}

describe('发邀取锁后的资格和时间', () => {
  const limit = Date.parse('2099-02-01T03:05:00.137Z');
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(limit - 1);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function createAfterLock(opts: {
    mode?: string | null;
    status?: string;
    limitField?: 'registrationDeadline' | 'endAt' | 'expiresAt';
    offset?: number;
    unbound?: boolean;
    revoked?: boolean;
    unassigned?: boolean;
  }) {
    const activity = {
      id: 'activity-1',
      statusCode: opts.status ?? 'published',
      isPublicRegistration: false,
      registrationModeCode: opts.mode === undefined ? 'invitation_only' : opts.mode,
      registrationDeadline: opts.limitField === 'registrationDeadline' ? new Date(limit) : null,
      endAt: new Date(opts.limitField === 'endAt' ? limit : limit + 10000),
    };
    const create = jest
      .fn()
      .mockImplementation(({ data }: { data: object }) =>
        Promise.resolve({ ...data, id: 'invitation-1', createdAt: new Date() }),
      );
    const updateMany = jest.fn();
    const explain = jest
      .fn()
      .mockResolvedValueOnce({ allow: true })
      .mockResolvedValue({ allow: !opts.revoked });
    const tx = {
      $queryRaw: jest.fn((query: Prisma.Sql) => {
        if (query.sql.includes('FROM "Activity"')) {
          jest.setSystemTime(limit + (opts.offset ?? 0));
          return [activity];
        }
        if (query.sql.includes('FROM "Member"'))
          return [{ id: USER.memberId, status: 'ACTIVE', deletedAt: null }];
        if (query.sql.includes('FROM "User"'))
          return opts.unbound
            ? []
            : [{ id: USER.id, status: 'ACTIVE', role: USER.role, deletedAt: null }];
        if (query.sql.includes('FROM "ActivityInvitation"')) return [];
        throw new Error('未识别的取锁语句');
      }),
      member: { findFirst: jest.fn().mockResolvedValue({ status: 'ACTIVE' }) },
      activity: {
        findFirst: jest
          .fn()
          .mockResolvedValue(opts.unassigned ? null : { organizationId: 'org-1' }),
      },
      activityInvitation: { create, updateMany },
    };
    const transaction = jest
      .fn()
      .mockImplementation((work: (client: typeof tx) => Promise<unknown>) => work(tx));
    const service = makeService({ transaction, explain });
    const send = () =>
      service.create(
        'activity-1',
        {
          memberId: 'member-target',
          expiresAt: new Date(opts.limitField === 'expiresAt' ? limit : limit + 9000).toISOString(),
        },
        USER,
        META,
      );
    return { send, create, updateMany, explain, tx };
  }

  it.each([
    [{ mode: 'paused' }, BizCode.ACTIVITY_NOT_PUBLIC_REGISTRATION],
    [{ status: 'draft' }, BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN],
    [{ status: 'cancelled' }, BizCode.ACTIVITY_CANCELLED_REGISTRATION_FORBIDDEN],
    [{ status: 'completed' }, BizCode.ACTIVITY_NOT_PUBLISHED_PARTICIPATION_FORBIDDEN],
    [
      { limitField: 'registrationDeadline', offset: 1 },
      BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED,
    ],
    [{ limitField: 'endAt', offset: 1 }, BizCode.ACTIVITY_ENDED_REGISTRATION_FORBIDDEN],
    [{ limitField: 'expiresAt', offset: 0 }, BizCode.BAD_REQUEST],
    [{ revoked: true, mode: 'paused' }, BizCode.RBAC_FORBIDDEN],
    [{ unassigned: true, mode: 'paused' }, BizCode.RBAC_FORBIDDEN],
    [{ unbound: true, mode: 'paused' }, BizCode.FORBIDDEN],
  ] as const)('等待活动锁后拒绝 %j，既不发新邀请也不处理旧邀请', async (opts, biz) => {
    const { send, create, updateMany } = createAfterLock(opts);
    await expect(send()).rejects.toEqual(new BizException(biz));
    expect(updateMany).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it.each([null, 'open_apply', 'invitation_only', 'admin_only'])(
    '公开报名关闭不等同暂停，沿用 %s 的原邀请权限',
    async (mode) => {
      const { send, explain, tx } = createAfterLock({ mode, limitField: 'registrationDeadline' });
      await expect(send()).resolves.toMatchObject({ status: 'pending' });
      expect(explain).toHaveBeenLastCalledWith(
        USER,
        'activity-registration.create.record',
        { type: 'activity', id: 'activity-1' },
        tx,
      );
      const [lock] = tx.$queryRaw.mock.calls[0];
      expect(lock.sql).toContain('FOR UPDATE');
      expect(lock.sql).toContain('"registrationModeCode"');
    },
  );
});

describe('ActivityInvitationService', () => {
  it('rejects a managed create before opening a transaction when the registration permission is absent', async () => {
    const transaction = jest.fn();
    const service = makeService({
      transaction,
      decision: { allow: false, reason: 'forbidden' },
      globalCan: false,
    });

    await expect(
      service.create(
        'activity-1',
        { memberId: 'member-target', expiresAt: '2099-01-01T00:00:00.000Z' },
        USER,
        META,
      ),
    ).rejects.toEqual(new BizException(BizCode.RBAC_FORBIDDEN));
    expect(transaction).not.toHaveBeenCalled();
  });

  it('maps the pending partial-unique P2002 race to ACTIVITY_INVITATION_ALREADY_PENDING', async () => {
    const transaction = jest.fn().mockRejectedValue(P2002);
    const service = makeService({ transaction });

    await expect(
      service.create(
        'activity-1',
        { memberId: 'member-target', expiresAt: '2099-01-01T00:00:00.000Z' },
        USER,
        META,
      ),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_INVITATION_ALREADY_PENDING));
  });
});
