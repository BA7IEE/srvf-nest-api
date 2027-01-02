import type { ConfigService } from '@nestjs/config';
import { OrganizationStatus, Prisma, Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { AuthzService } from '../authz/authz.service';
import type { AppIdentityResolver } from '../users/app-identity.resolver';
import type { ActivityTimeSettlementAccessService } from './activity-time-settlement-access.service';
import { ActivityTimeCorrectionAccessService } from './activity-time-correction-access.service';
import type { HumanCorrectionItemAuthority } from './human-correction-item-authority';
import type { ActivityResponsibilityPolicy } from './activity-responsibility-policy';

const match: { any(sample: DateConstructor): jest.AsymmetricMatcher } = expect;

const actor: CurrentUserPayload = {
  id: 'actor',
  username: 'actor',
  role: Role.USER,
  status: UserStatus.ACTIVE,
  memberId: 'member',
};

function fixture(items?: HumanCorrectionItemAuthority) {
  const db = {
    $queryRaw: jest
      .fn<Promise<{ id: string; status: string }[]>, [Prisma.Sql]>()
      .mockResolvedValue([{ id: 'live', status: 'ACTIVE' }]),
    member: { findFirst: jest.fn().mockResolvedValue({ id: actor.memberId, status: 'ACTIVE' }) },
    memberOrganizationMembership: { findFirst: jest.fn().mockResolvedValue({ id: 'primary' }) },
    user: { findFirst: jest.fn().mockResolvedValue(actor) },
    activity: { findFirst: jest.fn().mockResolvedValue({ organizationId: 'org' }) },
    organization: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ parentId: 'root', status: OrganizationStatus.ACTIVE }),
    },
    attendanceSettlementVersion: { findFirst: jest.fn().mockResolvedValue({ id: 'base-version' }) },
  };
  const settlement = {
    authorize: jest.fn().mockResolvedValue({ actor, activity: { organizationId: 'org' } }),
  };
  const identities = { resolve: jest.fn().mockResolvedValue({ canUseApp: true }) };
  const authz = {
    getExplicitVisibleOrganizationScope: jest
      .fn()
      .mockResolvedValue({ hasPermission: true, global: true, organizationIds: [] }),
    can: jest.fn().mockResolvedValue(true),
  };
  const responsibility = { assertOwner: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue('review-dept') };
  const tx = db as unknown as Prisma.TransactionClient;
  const service = new ActivityTimeCorrectionAccessService(
    settlement as unknown as ActivityTimeSettlementAccessService,
    identities as unknown as AppIdentityResolver,
    authz as unknown as AuthzService,
    responsibility as unknown as ActivityResponsibilityPolicy,
    config as unknown as ConfigService,
    items,
  );
  return { db, tx, settlement, identities, authz, responsibility, config, service };
}

describe('D7-2 Human fact-correction access', () => {
  it('核岗走同一可信事务，调离、换绑及核验失败不回退普通路径', async () => {
    const authority = {
      hasConnectionBinding: true,
      lockReviewerInTx: jest.fn().mockResolvedValue(true),
      currentPrimaryInTx: jest.fn().mockResolvedValue(true),
    };
    const f = fixture(authority as unknown as HumanCorrectionItemAuthority);
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    const review = () =>
      f.service.authorizeReview(f.tx, actor, 'activity', 'base-version', 'first');
    await expect(review()).resolves.toEqual(actor);
    expect(authority.lockReviewerInTx).toHaveBeenCalledWith(f.tx, actor.id, actor.memberId);
    expect(authority.currentPrimaryInTx).toHaveBeenCalledWith(f.tx, actor.memberId, 'review-dept');
    expect(authority.lockReviewerInTx.mock.invocationCallOrder[0]).toBeLessThan(
      f.db.user.findFirst.mock.invocationCallOrder[1],
    );
    expect(f.db.user.findFirst.mock.invocationCallOrder[1]).toBeLessThan(
      authority.currentPrimaryInTx.mock.invocationCallOrder[0],
    );
    f.authz.can.mockClear();
    authority.currentPrimaryInTx.mockResolvedValue(false);
    await expect(
      f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(new BizException(BizCode.RBAC_FORBIDDEN));
    f.db.user.findFirst.mockResolvedValueOnce(actor).mockResolvedValueOnce({
      ...actor,
      memberId: 'another-member',
    });
    await expect(review()).rejects.toThrow(new BizException(BizCode.RBAC_FORBIDDEN));
    const denied = new Error('review connection rejected');
    authority.lockReviewerInTx.mockRejectedValueOnce(denied);
    await expect(review()).rejects.toBe(denied);
    expect(authority.currentPrimaryInTx).toHaveBeenCalledTimes(2);
    expect(f.authz.can).not.toHaveBeenCalled();
    expect(f.db.$queryRaw).not.toHaveBeenCalled();
    expect(f.db.memberOrganizationMembership.findFirst).not.toHaveBeenCalled();
  });

  it('keeps submit/resubmit on existing owner write grants and adds allocation only for V3', async () => {
    const f = fixture();
    await expect(f.service.authorizeSubmission(f.tx, actor, 'activity', 2)).resolves.toEqual(actor);
    expect(f.settlement.authorize.mock.calls).toEqual([
      [f.tx, actor, 'activity', 'submit', undefined, 'correction'],
    ]);

    f.settlement.authorize.mockClear();
    await expect(f.service.authorizeSubmission(f.tx, actor, 'activity', 3)).resolves.toEqual(actor);
    expect(f.settlement.authorize.mock.calls).toEqual([
      [f.tx, actor, 'activity', 'submit', undefined, 'correction'],
      [f.tx, actor, 'activity', 'allocate', undefined, 'correction'],
    ]);
  });

  it('fails closed for an unknown schema before checking any write grant', async () => {
    const f = fixture();
    await expect(f.service.authorizeSubmission(f.tx, actor, 'activity', 99)).rejects.toThrow(
      new BizException(BizCode.CORRECTION_CHANGE_SET_INVALID),
    );
    expect(f.settlement.authorize).not.toHaveBeenCalled();
  });

  it.each([
    [
      'review',
      (service: ActivityTimeCorrectionAccessService, tx: Prisma.TransactionClient) =>
        service.authorizeReview(tx, actor, 'activity', 'base-version'),
    ],
    [
      'prepare',
      (service: ActivityTimeCorrectionAccessService, tx: Prisma.TransactionClient) =>
        service.authorizePrepare(tx, actor, 'activity', 'base-version'),
    ],
    [
      'commit',
      (service: ActivityTimeCorrectionAccessService, tx: Prisma.TransactionClient) =>
        service.authorizeCommit(tx, actor, 'activity', 'base-version'),
    ],
  ] as const)(
    '%s requires current App admission, a GLOBAL final-review grant, and the exact base version',
    async (_operation, authorize) => {
      const f = fixture();
      await expect(authorize(f.service, f.tx)).resolves.toEqual(actor);
      expect(f.authz.getExplicitVisibleOrganizationScope).toHaveBeenCalledWith(
        actor,
        'activity.settlement-final-review.record',
        f.tx,
      );
      expect(f.authz.can).toHaveBeenCalledWith(
        actor,
        'activity.settlement-final-review.record',
        { type: 'attendance_settlement_version', id: 'base-version' },
        f.tx,
      );
    },
  );

  it('does not treat an organization-scoped or role-only final-review grant as GLOBAL', async () => {
    const f = fixture();
    f.db.user.findFirst.mockResolvedValue({ ...actor, role: Role.SUPER_ADMIN });
    f.authz.getExplicitVisibleOrganizationScope.mockResolvedValue({
      hasPermission: true,
      global: false,
      organizationIds: ['org'],
    });
    await expect(
      f.service.authorizeReview(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(new BizException(BizCode.RBAC_FORBIDDEN));
    expect(f.authz.can).not.toHaveBeenCalled();
  });

  it('rejects loss of resource-target qualification even with a GLOBAL directory grant', async () => {
    const f = fixture();
    f.authz.can.mockResolvedValue(false);
    await expect(
      f.service.authorizePrepare(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(new BizException(BizCode.RBAC_FORBIDDEN));
  });

  it('fails closed for a disabled user, invalid App member, missing activity, or wrong base version', async () => {
    const f = fixture();
    f.db.user.findFirst.mockResolvedValue(null);
    await expect(
      f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(new BizException(BizCode.UNAUTHORIZED));

    f.db.user.findFirst.mockResolvedValue(actor);
    f.identities.resolve.mockResolvedValue({ canUseApp: false });
    await expect(
      f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(new BizException(BizCode.FORBIDDEN));

    f.identities.resolve.mockResolvedValue({ canUseApp: true });
    f.db.activity.findFirst.mockResolvedValue(null);
    await expect(
      f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE));

    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org' });
    f.db.attendanceSettlementVersion.findFirst.mockResolvedValue(null);
    await expect(
      f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE));
  });

  it('only the designated stage can approve the completed request in its exact scope', async () => {
    const f = fixture();
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    f.authz.getExplicitVisibleOrganizationScope.mockResolvedValue({
      hasPermission: true,
      global: false,
      organizationIds: ['org'],
    });
    const review = (stage: 'first' | 'final') =>
      f.service.authorizeReview(f.tx, actor, 'activity', 'base-version', stage);
    await expect(review('first')).resolves.toEqual(actor);
    expect(f.authz.can).toHaveBeenCalledWith(
      actor,
      'activity.settlement-first-review.record',
      { type: 'attendance_settlement_version', id: 'base-version' },
      f.tx,
    );
    await expect(review('final')).rejects.toThrow(new BizException(BizCode.RBAC_FORBIDDEN));
    f.authz.getExplicitVisibleOrganizationScope.mockResolvedValue({
      hasPermission: true,
      global: false,
      organizationIds: ['another'],
    });
    await expect(review('first')).rejects.toThrow(new BizException(BizCode.RBAC_FORBIDDEN));
  });

  it('loses a completed review and processing on transfer even with an admin and a surviving grant', async () => {
    const f = fixture();
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    f.db.user.findFirst.mockResolvedValue({ ...actor, role: Role.SUPER_ADMIN });
    f.db.memberOrganizationMembership.findFirst.mockResolvedValue(null);
    const deny = new BizException(BizCode.RBAC_FORBIDDEN);
    await expect(
      f.service.authorizeReview(f.tx, actor, 'activity', 'base-version', 'first'),
    ).rejects.toThrow(deny);
    await expect(
      f.service.authorizePrepare(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(deny);
    await expect(
      f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(deny);
    expect(f.authz.can).not.toHaveBeenCalled();
  });

  it('allows a designated applicant without making them owner or implying V3 allocation', async () => {
    const f = fixture();
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    f.settlement.authorize.mockRejectedValue(
      new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE),
    );
    f.authz.getExplicitVisibleOrganizationScope.mockImplementation(
      (_actor: unknown, code: string) => ({
        hasPermission: code === 'activity.settlement-first-review.record',
        global: false,
        organizationIds: ['org'],
      }),
    );
    const submit = (version: number) =>
      f.service.authorizeSubmission(f.tx, actor, 'activity', version, 'base-version');
    await expect(submit(2)).resolves.toEqual(actor);
    await expect(submit(3)).rejects.toThrow(new BizException(BizCode.RBAC_FORBIDDEN));
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'published' });
    await expect(submit(2)).rejects.toThrow(new BizException(BizCode.RBAC_FORBIDDEN));
  });

  it('完结后负责人凭原组合权发起，不要求兼任审核员', async () => {
    const f = fixture();
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    f.db.$queryRaw.mockResolvedValue([]);
    await expect(
      f.service.authorizeSubmission(f.tx, actor, 'activity', 3, 'base-version'),
    ).resolves.toEqual(actor);
    expect(f.settlement.authorize.mock.calls).toEqual([
      [f.tx, actor, 'activity', 'submit', undefined, 'correction'],
      [f.tx, actor, 'activity', 'allocate', undefined, 'correction'],
    ]);
    expect(f.db.$queryRaw).not.toHaveBeenCalled();
    expect(f.authz.can).not.toHaveBeenCalled();
  });

  it.each(['first', 'final'] as const)(
    '指定 %s 审核员凭独立分摊权提 V3，复核不通过时直授不能单独办理',
    async (stage) => {
      const f = fixture();
      f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
      f.settlement.authorize.mockRejectedValue(
        new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE),
      );
      const permission = `activity.settlement-${stage}-review.record`;
      f.authz.getExplicitVisibleOrganizationScope.mockImplementation(
        (_user: unknown, code: string) => ({
          hasPermission: code === permission || code === 'activity.time-allocation.recognize',
          global: stage === 'final' && code === permission,
          organizationIds: ['org'],
        }),
      );
      const submit = () =>
        f.service.authorizeSubmission(f.tx, actor, 'activity', 3, 'base-version');
      await expect(submit()).resolves.toEqual(actor);
      expect(f.authz.can.mock.calls).toEqual([
        [actor, permission, { type: 'attendance_settlement_version', id: 'base-version' }, f.tx],
        [actor, 'activity.time-allocation.recognize', { type: 'activity', id: 'activity' }, f.tx],
      ]);
      f.db.memberOrganizationMembership.findFirst.mockResolvedValue(null);
      await expect(submit()).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    },
  );

  it('每次处理和重放都核指定部门当前主归属，未指定时不回退到旧任职', async () => {
    const f = fixture();
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    const commit = () => f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version');
    await expect(commit()).resolves.toEqual(actor);
    const locks = f.db.$queryRaw.mock.calls.map(([query]) => query);
    expect(locks.map((query) => query.values)).toEqual([
      [actor.memberId],
      [actor.id],
      ['review-dept'],
    ]);
    expect(locks[0].sql).toMatch(/FROM "Member".*FOR UPDATE/s);
    expect(locks[1].sql).toMatch(/FROM "User".*FOR UPDATE/s);
    expect(locks[2].sql).toMatch(/FROM "Organization".*FOR SHARE/s);
    expect(f.config.get).toHaveBeenCalledWith('app.attendance.reviewOrganizationId');
    expect(f.db.memberOrganizationMembership.findFirst).toHaveBeenCalledWith({
      where: {
        memberId: actor.memberId,
        organizationId: 'review-dept',
        membershipType: 'PRIMARY',
        status: 'ACTIVE',
        deletedAt: null,
        endedAt: null,
        startedAt: { lte: match.any(Date) },
      },
      select: { id: true },
    });
    f.db.memberOrganizationMembership.findFirst.mockResolvedValue(null);
    await expect(commit()).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    f.db.memberOrganizationMembership.findFirst.mockResolvedValue({ id: 'primary' });
    f.config.get.mockReturnValue(null);
    await expect(commit()).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    expect(f.db.memberOrganizationMembership.findFirst).toHaveBeenCalledTimes(2);
    expect(f.authz.can).toHaveBeenCalledTimes(1);
  });

  it('超管仍核实际版本授权，允许时返回真实审计身份', async () => {
    const f = fixture();
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    const admin = { ...actor, role: Role.SUPER_ADMIN };
    f.db.user.findFirst.mockResolvedValue(admin);
    const approve = () =>
      f.service.authorizeReview(f.tx, admin, 'activity', 'base-version', 'final');
    f.authz.can.mockResolvedValueOnce(false);
    await expect(approve()).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    expect(f.authz.can).toHaveBeenCalledWith(
      actor,
      'activity.settlement-final-review.record',
      { type: 'attendance_settlement_version', id: 'base-version' },
      f.tx,
    );
    await expect(approve()).resolves.toEqual(admin);
  });

  it('终审等锁时全局授权缩至本组织，即使仍能读到该版本也不能确认', async () => {
    const f = fixture();
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    f.db.memberOrganizationMembership.findFirst.mockImplementationOnce(() => {
      f.authz.getExplicitVisibleOrganizationScope.mockResolvedValue({
        hasPermission: true,
        global: false,
        organizationIds: ['org'],
      });
      return { id: 'primary' };
    });
    await expect(
      f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    expect(f.authz.can).not.toHaveBeenCalled();
  });

  it('锁后换绑队员，即便仍具原审核权也不能提交终审', async () => {
    const f = fixture();
    f.db.activity.findFirst.mockResolvedValue({ organizationId: 'org', statusCode: 'completed' });
    f.db.user.findFirst
      .mockResolvedValueOnce(actor)
      .mockResolvedValue({ ...actor, memberId: 'new' });
    await expect(
      f.service.authorizeReview(f.tx, actor, 'activity', 'base-version', 'final'),
    ).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    expect(f.authz.can).not.toHaveBeenCalled();
  });

  it('delegates read to the existing current reviewed-version visibility surface', async () => {
    const f = fixture();
    await expect(f.service.authorizeRead(f.tx, actor, 'activity', 'base-version')).resolves.toEqual(
      actor,
    );
    expect(f.settlement.authorize).toHaveBeenCalledWith(
      f.tx,
      actor,
      'activity',
      'read',
      'base-version',
      'correction',
    );
  });

  it('lets an owner list every base, but requires a non-owner reviewer to name one exact base', async () => {
    const f = fixture();
    await expect(f.service.authorizeListRead(f.tx, actor, 'activity')).resolves.toEqual({
      actor,
      baseSettlementVersionId: null,
    });

    f.responsibility.assertOwner.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
    await expect(f.service.authorizeListRead(f.tx, actor, 'activity')).rejects.toThrow(
      new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE),
    );
    await expect(
      f.service.authorizeListRead(f.tx, actor, 'activity', 'base-version'),
    ).resolves.toEqual({ actor, baseSettlementVersionId: 'base-version' });
  });

  it('rechecks identity on every final action; a replay cannot reuse an earlier grant', async () => {
    const f = fixture();
    await f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version');
    f.db.user.findFirst.mockResolvedValue(null);
    await expect(
      f.service.authorizeCommit(f.tx, actor, 'activity', 'base-version'),
    ).rejects.toThrow(new BizException(BizCode.UNAUTHORIZED));
    expect(f.db.user.findFirst).toHaveBeenCalledTimes(2);
  });
});
