import { Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import type { AuthzService } from '../authz/authz.service';
import type { RbacService } from '../permissions/rbac.service';
import type { ActivityInvitationAuditRecorder } from './activity-invitation-audit-recorder';
import { ActivityVisitorService } from './activity-visitor.service';

const USER: CurrentUserPayload = {
  id: 'user-manager',
  username: 'manager',
  role: Role.USER,
  status: UserStatus.ACTIVE,
  memberId: 'member-manager',
};
const META: AuditMeta = { requestId: 'req-visitor-service', ip: null, ua: null };
type VisitorAuditInput = Parameters<ActivityInvitationAuditRecorder['logVisitorCreate']>[0];

function makeTx() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'activity-1' }]),
    activity: { findFirst: jest.fn().mockResolvedValue({ id: 'activity-1' }) },
    activitySession: { findFirst: jest.fn().mockResolvedValue({ id: 'session-1' }) },
    member: { findFirst: jest.fn().mockResolvedValue({ id: 'member-inviter' }) },
    activityVisitor: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({
        id: 'visitor-1',
        activityId: 'activity-1',
        sessionId: 'session-1',
        name: '访客姓名',
        organization: '访客单位',
        invitedByMemberId: 'member-inviter',
        note: '访客备注',
        createdAt: new Date('2099-01-01T00:00:00.000Z'),
      }),
    },
  };
}

function makeService(args: { allow?: boolean; globalCan?: boolean } = {}) {
  const tx = makeTx();
  const prisma = {
    $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  } as unknown as PrismaService;
  const authz = {
    explain: jest.fn().mockResolvedValue({ allow: args.allow ?? true }),
  } as unknown as AuthzService;
  const rbac = {
    can: jest.fn().mockResolvedValue(args.globalCan ?? false),
  } as unknown as RbacService;
  const auditMock = {
    logVisitorCreate: jest.fn<Promise<void>, [VisitorAuditInput]>().mockResolvedValue(undefined),
  };
  const audit = auditMock as unknown as ActivityInvitationAuditRecorder;
  return { service: new ActivityVisitorService(prisma, authz, rbac, audit), tx, audit: auditMock };
}

describe('ActivityVisitorService', () => {
  it('rejects a managed create before opening a transaction when the registration permission is absent', async () => {
    const { service, tx } = makeService({ allow: false, globalCan: false });

    await expect(
      service.create(
        'activity-1',
        { operationKey: 'visitor-no-role', sessionId: 'session-1', name: '访客姓名' },
        USER,
        META,
      ),
    ).rejects.toEqual(new BizException(BizCode.RBAC_FORBIDDEN));
    expect(tx.activityVisitor.create).not.toHaveBeenCalled();
  });

  it('writes only the visitor payload with a null attendanceCode and same-transaction audit', async () => {
    const { service, tx, audit } = makeService();

    const result = await service.create(
      'activity-1',
      {
        operationKey: 'visitor-create',
        sessionId: 'session-1',
        name: '访客姓名',
        organization: '访客单位',
        invitedByMemberId: 'member-inviter',
        note: '访客备注',
      },
      USER,
      META,
    );

    expect(tx.activityVisitor.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          id: 'b881fb3eacca25b85840a4ce16e391d221da0db963bfc0e5118bb626dc9bd1f2',
          activityId: 'activity-1',
          sessionId: 'session-1',
          name: '访客姓名',
          organization: '访客单位',
          invitedByMemberId: 'member-inviter',
          note: '访客备注',
          attendanceCode: null,
        },
      }),
    );
    expect(audit.logVisitorCreate.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        visitorId: 'visitor-1',
        activityId: 'activity-1',
        sessionId: 'session-1',
      }),
    );
    expect(result).toMatchObject({ visitorId: 'visitor-1', activityId: 'activity-1' });
  });

  it('rechecks responsibility before replaying any visitor receipt', async () => {
    const { service, tx, audit } = makeService();
    tx.activity.findFirst.mockResolvedValue(null);
    await expect(
      service.create(
        'activity-1',
        { operationKey: 'already-saved', name: '测试', sessionId: 'session-1' },
        USER,
        META,
      ),
    ).rejects.toEqual(new BizException(BizCode.RBAC_FORBIDDEN));
    expect(tx.activityVisitor.findUnique).not.toHaveBeenCalled();
    expect(tx.activityVisitor.create).not.toHaveBeenCalled();
    expect(audit.logVisitorCreate).not.toHaveBeenCalled();
  });

  it('keys receipts by actor and activity, never by a guest name', async () => {
    const { service, tx } = makeService();
    const payload = { operationKey: 'same-op', name: '同名访客', sessionId: 'session-1' };
    await service.create('activity-1', payload, USER, META);
    await service.create('activity-1', payload, { ...USER, id: 'other-manager' }, META);
    await service.create('activity-2', payload, USER, META);
    const ids = tx.activityVisitor.findUnique.mock.calls.map(
      ([query]: [{ where: { id: string } }]) => query.where.id,
    );
    expect(new Set(ids).size).toBe(3);
  });
});
