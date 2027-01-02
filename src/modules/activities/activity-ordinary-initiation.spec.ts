import { Role, UserStatus, type Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import type { PrismaService } from '../../database/prisma.service';
import type { AuthzService } from '../authz/authz.service';
import type { RbacService } from '../permissions/rbac.service';
import { ActivityInitiationPolicy } from './activity-initiation-policy';

const actor = {
  id: 'login',
  username: 'member',
  memberId: 'self',
  status: UserStatus.ACTIVE,
  role: Role.USER,
};

function setup() {
  const member = {
    gradeCode: 'level-1',
    users: [{ id: actor.id }],
    memberOrganizationMemberships: [{ organizationId: 'home' }],
  };
  const readMode = jest.fn().mockResolvedValue([{ mode: 'B' }]);
  const tx = {
    $queryRaw: readMode,
    organization: {
      findFirst: jest.fn().mockResolvedValue({ status: 'ACTIVE', parentId: 'root' }),
    },
    member: { findFirst: jest.fn().mockResolvedValue(member) },
    user: {
      findFirst: jest.fn().mockResolvedValue({
        ...actor,
        member: { status: 'ACTIVE', deletedAt: null },
      }),
    },
  };
  const client = tx as unknown as Prisma.TransactionClient;
  const scope = { hasPermission: false, global: false, organizationIds: [] as string[] };
  const getVisibleOrganizationScope = jest.fn().mockResolvedValue(scope);
  const policy = new ActivityInitiationPolicy(
    {} as PrismaService,
    {
      getVisibleOrganizationScope,
      explain: jest.fn().mockResolvedValue({ allow: true }),
    } as unknown as AuthzService,
    {} as RbacService,
  );
  const start = (requested?: string) =>
    policy.resolveOrdinaryInitiator(actor, 'home', client, requested);
  const legacy = () => policy.resolveLegacyCreator(actor, 'home', client);
  return { start, legacy, scope, member, readMode, tx, client, getVisibleOrganizationScope };
}

describe('ordinary activity initiation', () => {
  it('denies a formal member without publication permission in B', async () => {
    const { start } = setup();
    await expect(start()).rejects.toMatchObject({ biz: BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN });
  });

  it.each([null, 'A'])('allows own draft with override %s without publication', async (mode) => {
    const { start, readMode, getVisibleOrganizationScope } = setup();
    readMode.mockResolvedValue([{ mode }]);
    await expect(start()).resolves.toBe('self');
    expect(readMode).toHaveBeenCalledWith(expect.any(Array), 'home');
    expect(getVisibleOrganizationScope).not.toHaveBeenCalled();
  });

  it('rechecks mode, target scope and revocation on repeated calls', async () => {
    const { start, readMode, client, scope, getVisibleOrganizationScope } = setup();
    readMode.mockResolvedValueOnce([{ mode: null }]);
    await expect(start()).resolves.toBe('self');
    scope.hasPermission = true;
    scope.organizationIds = ['other'];
    await expect(start()).rejects.toMatchObject({ biz: BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN });
    scope.organizationIds = ['home'];
    await expect(start()).resolves.toBe('self');
    expect(getVisibleOrganizationScope).toHaveBeenCalledWith(
      actor,
      'activity.publish.record',
      client,
    );
    scope.hasPermission = false;
    await expect(start()).rejects.toMatchObject({ biz: BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN });
    expect(readMode).toHaveBeenCalledTimes(4);
  });

  it('rejects transfer even with global publication and a cross-organization grant', async () => {
    const { start, member, scope } = setup();
    scope.global = true;
    scope.hasPermission = true;
    await expect(start()).resolves.toBe('self');
    member.memberOrganizationMemberships = [{ organizationId: 'other' }];
    await expect(start()).rejects.toMatchObject({ biz: BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN });
  });

  it('rejects a non-formal member and a rebound account after locking mode', async () => {
    const { start, member, tx, readMode } = setup();
    member.gradeCode = 'reserve';
    await expect(start()).rejects.toMatchObject({ biz: BizCode.ACTIVITY_INITIATOR_NOT_FORMAL });
    tx.user.findFirst.mockResolvedValue({ ...actor, memberId: 'someone-else' });
    await expect(start()).rejects.toMatchObject({ biz: BizCode.FORBIDDEN });
    expect(readMode).toHaveBeenCalledTimes(2);
  });

  it('rejects borrowed identity and a missing organization', async () => {
    const { start, readMode } = setup();
    readMode.mockResolvedValueOnce([{ mode: null }]).mockResolvedValueOnce([]);
    await expect(start('other')).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    await expect(start()).rejects.toMatchObject({ biz: BizCode.ORGANIZATION_NOT_FOUND });
  });

  it('checks the operator on the legacy admin path in B', async () => {
    const { legacy, readMode, scope } = setup();
    readMode.mockResolvedValueOnce([{ id: actor.id }]).mockResolvedValueOnce([{ mode: null }]);
    await expect(legacy()).resolves.toEqual(actor);
    await expect(legacy()).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN,
    });
    scope.hasPermission = true;
    scope.organizationIds = ['home'];
    await expect(legacy()).resolves.toEqual(actor);
  });

  it('never treats an unavailable or malformed configuration as inherited', async () => {
    const { start, readMode } = setup();
    const error = new Error('configuration unavailable');
    readMode.mockRejectedValueOnce(error).mockResolvedValueOnce([{ mode: undefined }]);
    await expect(start()).rejects.toBe(error);
    await expect(start()).rejects.toMatchObject({ biz: BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN });
  });
});
