import { Prisma, Role, UserStatus } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import {
  assertAttendanceReviewerInTx,
  lockAttendanceReviewerIdentityInTx,
} from './attendance-review-eligibility';

// Jest 全局声明没有限定这些匹配器的返回类型。
const match: {
  any(sample: DateConstructor): jest.AsymmetricMatcher;
  stringContaining(sample: string): jest.AsymmetricMatcher;
} = expect;

const actor = {
  id: 'review-account',
  memberId: 'review-member',
  username: 'review-account',
  role: Role.USER,
  status: UserStatus.ACTIVE,
};
const department = 'designated-review-department';

function fixture() {
  const findFirst = jest.fn().mockResolvedValue({ id: 'membership' });
  const org = jest
    .fn<Promise<{ status: string }[]>, [Prisma.Sql]>()
    .mockResolvedValue([{ status: 'ACTIVE' }]);
  const tx = {
    $queryRaw: jest.fn((sql: Prisma.Sql) => {
      if (sql.sql.includes('FROM "Organization"')) return org(sql);
      if (sql.sql.includes('FROM "Member"')) return Promise.resolve([{ id: actor.memberId }]);
      if (sql.sql.includes('FROM "User"')) return Promise.resolve([{ id: actor.id }]);
      throw new Error('Unexpected reviewer query');
    }),
    member: { findFirst: jest.fn().mockResolvedValue({ id: actor.memberId, status: 'ACTIVE' }) },
    memberOrganizationMembership: { findFirst },
  };
  const client = tx as unknown as Prisma.TransactionClient;
  return { client, findFirst, org, tx };
}

describe('考勤指定审核部门', () => {
  it.each([null, undefined, ''])('未指定部门时拒办 %j', async (id) => {
    const { client, tx } = fixture();
    await expect(assertAttendanceReviewerInTx(client, actor, id)).rejects.toMatchObject({
      biz: BizCode.RBAC_FORBIDDEN,
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('超管未绑定队员不能用账号身份代替在岗', async () => {
    const { client } = fixture();
    const admin = { ...actor, role: Role.SUPER_ADMIN, memberId: null };
    await expect(lockAttendanceReviewerIdentityInTx(client, admin)).rejects.toMatchObject({
      biz: BizCode.RBAC_FORBIDDEN,
    });
  });

  it.each(['missing', 'inactive'])('指定组织不可用时拒办 %s', async (state) => {
    const { client, findFirst, org } = fixture();
    org.mockResolvedValueOnce(state === 'missing' ? [] : [{ status: 'INACTIVE' }]);
    await expect(assertAttendanceReviewerInTx(client, actor, department)).rejects.toMatchObject({
      biz: BizCode.RBAC_FORBIDDEN,
    });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('每次按指定组织、当前本人和有效主归属核对，失去归属后不复用前次结果', async () => {
    const { client, findFirst, org } = fixture();
    await lockAttendanceReviewerIdentityInTx(client, actor);
    await assertAttendanceReviewerInTx(client, actor, department);
    expect(org).toHaveBeenCalledWith(
      expect.objectContaining({ values: [department], sql: match.stringContaining('FOR SHARE') }),
    );
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        memberId: actor.memberId,
        organizationId: department,
        membershipType: 'PRIMARY',
        deletedAt: null,
        status: 'ACTIVE',
        startedAt: { lte: match.any(Date) },
        endedAt: null,
      },
      select: { id: true },
    });
    findFirst.mockResolvedValueOnce(null);
    await expect(assertAttendanceReviewerInTx(client, actor, department)).rejects.toMatchObject({
      biz: BizCode.RBAC_FORBIDDEN,
    });
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});
