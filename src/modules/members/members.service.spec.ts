import {
  AssignmentStatus,
  BindingStatus,
  MemberStatus,
  MembershipStatus,
  Prisma,
  Role,
  SupervisionStatus,
  UserStatus,
} from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { AuditLogsService } from '../audit-logs/audit-logs.service';
import { MemberAuditRecorder } from './member-audit-recorder';
import type { ActivityMemberOffboardImpactService } from '../activities/activity-member-offboard-impact.service';
import type { AuthzService } from '../authz/authz.service';
import type { PrismaService } from '../../database/prisma.service';
import type { LastAdminProtectionPolicy } from '../permissions/last-admin-protection.policy';
import type { RbacService } from '../permissions/rbac.service';
import type { MembersQueryService } from './members-query.service';
import { MemberAccessService } from './member-access.service';
import type { MemberGrantReceiptService } from './member-grant-receipt.service';
import { MemberAccountService } from './member-account.service';
import { MembersService } from './members.service';

// 队员账号闭环 v1 收尾补丁(2026-07-07,元核验 P3):runWithUniqueConstraintGuard 的
// memberId 分支 characterization spec(纯构造器注入 mock,不连库、不起 Nest)。
// 锁定:两个管理员并发对同一队员 grantAccount 时,输家 INSERT 撞 memberId 唯一约束 →
// MEMBER_HAS_LINKED_USER(语义同 grantAccount 第 462-466 行 existingLink 预检查);既有
// username 分支回归哨兵(逐字不动);非 P2002 / 未映射 target 原样上抛(§5 数组判断铁律,
// 不误吞他键冲突)。grantAccount 主流程 / 校验顺序 / 审计 / 全链登录由既有 19 例
// members-account-grant.e2e-spec.ts 覆盖,本文件不重复。

const USER: CurrentUserPayload = {
  id: 'u1',
  username: 'admin',
  role: Role.ADMIN,
  status: UserStatus.ACTIVE,
  memberId: null,
};

const META = { requestId: 'req-1', ip: null, ua: null };

const ACTIVE_MEMBER = { id: 'm1', memberNo: 'm-001', status: 'ACTIVE' };

function makeTx() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'm1' }]),
    // M3:runMemberLinearizedTransaction 给事务设 `SET LOCAL lock_timeout`。
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    member: { findFirst: jest.fn().mockResolvedValue(ACTIVE_MEMBER) },
    // M2:入队身份闸(0 条 live 申请 = 没有可破的不变量,直接放行)。
    teamJoinApplication: { count: jest.fn().mockResolvedValue(0) },
    user: {
      findFirst: jest
        .fn()
        .mockImplementation(({ where }: { where: Prisma.UserWhereInput }) =>
          Promise.resolve(where.id === USER.id && where.status === UserStatus.ACTIVE ? USER : null),
        ), // 身份有效，existingLink 仍未命中
      findUnique: jest.fn().mockResolvedValue(null), // username/phone 预检查未命中(两次调用共用)
      // 队员账号闭环 v2:computeNextUsername 的 count(0 = 该 memberId 从未创建过 User,
      // 沿用裸 memberNo,与本文件既有用例的 v1 行为逐字一致)。
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(), // 逐用例覆写
    },
  };
}

function makePrisma(tx: ReturnType<typeof makeTx>): PrismaService {
  const $transaction = jest.fn<Promise<unknown>, [(t: unknown) => Promise<unknown>]>((cb) =>
    cb(tx),
  );
  return { $transaction } as unknown as PrismaService;
}

const receiptStub = {} as MemberGrantReceiptService;
const rbacAllow = { can: jest.fn().mockResolvedValue(true) } as unknown as RbacService;
const authzAllow = {
  explain: jest.fn().mockResolvedValue({ allow: true, reason: 'matched' }),
} as unknown as AuthzService;
const lastAdminProtectionNoop = {
  acquireOpsAdminInvariantLock: jest.fn().mockResolvedValue(undefined),
  assertCanDeactivateOpsAdminUser: jest.fn().mockResolvedValue(undefined),
} as unknown as LastAdminProtectionPolicy;
// Phase 6-B 第二刀:audit payload 组装移入 MemberAuditRecorder,service 只透传 tx + 上下文。
// grantAccount 的 P2002 兜底在 audit 之前触发,故这里只需 accountGranted 一个 noop。
const auditNoop = {
  accountGranted: jest.fn().mockResolvedValue(undefined),
} as unknown as MemberAuditRecorder;
const activityOffboardImpactNoop = {
  getImpact: jest.fn().mockResolvedValue({
    draftInitiatedActivities: [],
    activeOwnerActivities: [],
    activeCollaboratorActivities: [],
    futureRegistrations: [],
    historicalRegistrationsWithEvidence: [],
    canOffboard: true,
    blockingReasons: [],
  }),
} as unknown as ActivityMemberOffboardImpactService;
// Phase 6-B 第一刀:读侧边界抽出后,`OrganizationsService` 由 MembersQueryService 持有,
// MembersService 不再注入它。grantAccount 同样不触达查询边界,故沿用空 stub。
const membersQueryStub = {} as unknown as MembersQueryService;
// B7 构造器新增维护闸配置；既有用例只覆盖旧路径，显式置 true 以免该桩改变原断言语义。
const audienceTagsConfig = { activityAudienceTags: { httpEnabled: true } } as never;

function p2002(target: string[]): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target },
  });
}

describe('MembersService.update 等级变更', () => {
  it.each([
    { input: { gradeCode: null }, gradeCode: null, checksIdentity: true },
    { input: { nickname: '队员' }, gradeCode: 'level-1', checksIdentity: false },
  ])('显式清空与省略分开处理 $input', async ({ input, gradeCode, checksIdentity }) => {
    const tx = {
      ...makeTx(),
      memberOrganizationMembership: { findMany: jest.fn().mockResolvedValue([]) },
      member: {
        findFirst: jest.fn().mockResolvedValue({ ...ACTIVE_MEMBER, gradeCode: 'level-1' }),
        update: jest.fn().mockResolvedValue({ ...ACTIVE_MEMBER, gradeCode }),
      },
      dictItem: { findFirst: jest.fn() },
    };
    const prisma = makePrisma(tx);
    const access = new MemberAccessService(prisma, rbacAllow, authzAllow);
    const service = new MembersService(
      access,
      new MemberAccountService(
        prisma,
        access,
        auditNoop,
        authzAllow,
        lastAdminProtectionNoop,
        receiptStub,
      ),
      prisma,
      rbacAllow,
      authzAllow,
      lastAdminProtectionNoop,
      auditNoop,
      activityOffboardImpactNoop,
      { findLinkedUser: jest.fn().mockResolvedValue(undefined) } as unknown as MembersQueryService,
      audienceTagsConfig,
    );
    await expect(service.update('m1', input, USER)).resolves.toMatchObject({ gradeCode });
    expect(tx.member.update).toHaveBeenCalledWith(expect.objectContaining({ data: input }));
    expect(tx.memberOrganizationMembership.findMany).toHaveBeenCalledTimes(checksIdentity ? 1 : 0);
    expect(tx.dictItem.findFirst).not.toHaveBeenCalled();
  });
});

describe('MembersService.grantAccount — runWithUniqueConstraintGuard P2002 兜底', () => {
  it('target 含 memberId → MEMBER_HAS_LINKED_USER(并发双开号,输家 INSERT 撞 memberId 唯一约束)', async () => {
    const tx = makeTx();
    tx.user.create.mockRejectedValue(p2002(['memberId']));
    // Phase 6-B 第三域第五刀:共享准入层与账号族传**真实实例**并喂同一组 mock ——
    // 本 describe 测的正是 runWithUniqueConstraintGuard 的 P2002 翻译与账号族的判权/末位保护,
    // mock 掉它们等于把被测行为整个挖空。
    const prismaMock = makePrisma(tx);
    const access = new MemberAccessService(prismaMock, rbacAllow, authzAllow);
    const service = new MembersService(
      access,
      new MemberAccountService(
        prismaMock,
        access,
        auditNoop,
        authzAllow,
        lastAdminProtectionNoop,
        receiptStub,
      ),
      prismaMock,
      rbacAllow,
      authzAllow,
      lastAdminProtectionNoop,
      auditNoop,
      activityOffboardImpactNoop,
      membersQueryStub,
      audienceTagsConfig,
    );

    await expect(service.grantAccount('m1', { phone: '13800000001' }, USER, META)).rejects.toEqual(
      new BizException(BizCode.MEMBER_HAS_LINKED_USER),
    );
  });

  it('target 含手写 partial index 字面量名 User_memberId_active_key → 仍 MEMBER_HAS_LINKED_USER(队员账号闭环 v2,评审稿 §1.2 E-4)', async () => {
    const tx = makeTx();
    tx.user.create.mockRejectedValue(p2002(['User_memberId_active_key']));
    // Phase 6-B 第三域第五刀:共享准入层与账号族传**真实实例**并喂同一组 mock ——
    // 本 describe 测的正是 runWithUniqueConstraintGuard 的 P2002 翻译与账号族的判权/末位保护,
    // mock 掉它们等于把被测行为整个挖空。
    const prismaMock = makePrisma(tx);
    const access = new MemberAccessService(prismaMock, rbacAllow, authzAllow);
    const service = new MembersService(
      access,
      new MemberAccountService(
        prismaMock,
        access,
        auditNoop,
        authzAllow,
        lastAdminProtectionNoop,
        receiptStub,
      ),
      prismaMock,
      rbacAllow,
      authzAllow,
      lastAdminProtectionNoop,
      auditNoop,
      activityOffboardImpactNoop,
      membersQueryStub,
      audienceTagsConfig,
    );

    await expect(service.grantAccount('m1', { phone: '13800000006' }, USER, META)).rejects.toEqual(
      new BizException(BizCode.MEMBER_HAS_LINKED_USER),
    );
  });

  it('target 含 username → 仍 USERNAME_ALREADY_EXISTS(既有分支回归哨兵,逐字不动)', async () => {
    const tx = makeTx();
    tx.user.create.mockRejectedValue(p2002(['username']));
    // Phase 6-B 第三域第五刀:共享准入层与账号族传**真实实例**并喂同一组 mock ——
    // 本 describe 测的正是 runWithUniqueConstraintGuard 的 P2002 翻译与账号族的判权/末位保护,
    // mock 掉它们等于把被测行为整个挖空。
    const prismaMock = makePrisma(tx);
    const access = new MemberAccessService(prismaMock, rbacAllow, authzAllow);
    const service = new MembersService(
      access,
      new MemberAccountService(
        prismaMock,
        access,
        auditNoop,
        authzAllow,
        lastAdminProtectionNoop,
        receiptStub,
      ),
      prismaMock,
      rbacAllow,
      authzAllow,
      lastAdminProtectionNoop,
      auditNoop,
      activityOffboardImpactNoop,
      membersQueryStub,
      audienceTagsConfig,
    );

    await expect(service.grantAccount('m1', { phone: '13800000002' }, USER, META)).rejects.toEqual(
      new BizException(BizCode.USERNAME_ALREADY_EXISTS),
    );
  });

  it('P2002 但 target 不含已映射键(memberNo/username/phone/memberId)→ 原样上抛,不误吞他键冲突', async () => {
    const tx = makeTx();
    const unmapped = p2002(['someOtherColumn']);
    tx.user.create.mockRejectedValue(unmapped);
    // Phase 6-B 第三域第五刀:共享准入层与账号族传**真实实例**并喂同一组 mock ——
    // 本 describe 测的正是 runWithUniqueConstraintGuard 的 P2002 翻译与账号族的判权/末位保护,
    // mock 掉它们等于把被测行为整个挖空。
    const prismaMock = makePrisma(tx);
    const access = new MemberAccessService(prismaMock, rbacAllow, authzAllow);
    const service = new MembersService(
      access,
      new MemberAccountService(
        prismaMock,
        access,
        auditNoop,
        authzAllow,
        lastAdminProtectionNoop,
        receiptStub,
      ),
      prismaMock,
      rbacAllow,
      authzAllow,
      lastAdminProtectionNoop,
      auditNoop,
      activityOffboardImpactNoop,
      membersQueryStub,
      audienceTagsConfig,
    );

    await expect(service.grantAccount('m1', { phone: '13800000003' }, USER, META)).rejects.toBe(
      unmapped,
    );
  });

  it('非 P2002 错误 → 原样上抛', async () => {
    const tx = makeTx();
    const other = new Error('boom');
    tx.user.create.mockRejectedValue(other);
    // Phase 6-B 第三域第五刀:共享准入层与账号族传**真实实例**并喂同一组 mock ——
    // 本 describe 测的正是 runWithUniqueConstraintGuard 的 P2002 翻译与账号族的判权/末位保护,
    // mock 掉它们等于把被测行为整个挖空。
    const prismaMock = makePrisma(tx);
    const access = new MemberAccessService(prismaMock, rbacAllow, authzAllow);
    const service = new MembersService(
      access,
      new MemberAccountService(
        prismaMock,
        access,
        auditNoop,
        authzAllow,
        lastAdminProtectionNoop,
        receiptStub,
      ),
      prismaMock,
      rbacAllow,
      authzAllow,
      lastAdminProtectionNoop,
      auditNoop,
      activityOffboardImpactNoop,
      membersQueryStub,
      audienceTagsConfig,
    );

    await expect(service.grantAccount('m1', { phone: '13800000004' }, USER, META)).rejects.toBe(
      other,
    );
  });
});

describe('MembersService member lifecycle authorization closure', () => {
  function makeLifecycleTx() {
    return {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'm1' }]),
      // M3:runMemberLinearizedTransaction 给事务设 `SET LOCAL lock_timeout`。
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      member: {
        // 两次 ACTIVE:第 1 次是 M2 入队身份闸的读(它随后按 activeDepts 判定该队员
        // 不是「未入队志愿者」而直接放行),第 2 次才是 offboardCore 自己的 findMemberOrThrow。
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ ...ACTIVE_MEMBER, status: MemberStatus.ACTIVE })
          .mockResolvedValueOnce({ ...ACTIVE_MEMBER, status: MemberStatus.ACTIVE })
          .mockResolvedValue({ ...ACTIVE_MEMBER, status: MemberStatus.INACTIVE }),
        update: jest.fn().mockResolvedValue(undefined),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'linked-u1',
          status: UserStatus.ACTIVE,
          role: Role.USER,
        }),
        update: jest.fn().mockResolvedValue(undefined),
      },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      smsVerificationCode: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      memberOrganizationMembership: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'membership-1',
            status: MembershipStatus.ACTIVE,
            startedAt: new Date('2026-01-01T00:00:00.000Z'),
            endedAt: null,
          },
        ]),
        update: jest.fn().mockResolvedValue(undefined),
      },
      organizationPositionAssignment: {
        findMany: jest.fn().mockResolvedValue([{ id: 'pa-1' }, { id: 'pa-2' }]),
        updateMany: jest
          .fn<Promise<{ count: number }>, [Prisma.OrganizationPositionAssignmentUpdateManyArgs]>()
          .mockResolvedValue({ count: 2 }),
        count: jest.fn().mockResolvedValue(0),
      },
      organizationSupervisionAssignment: {
        updateMany: jest
          .fn<
            Promise<{ count: number }>,
            [Prisma.OrganizationSupervisionAssignmentUpdateManyArgs]
          >()
          .mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      activityResponsibilityAssignment: {
        updateMany: jest.fn().mockResolvedValue({ count: 3 }),
      },
      roleBinding: {
        updateMany: jest
          .fn<Promise<{ count: number }>, [Prisma.RoleBindingUpdateManyArgs]>()
          .mockResolvedValue({ count: 4 }),
      },
    };
  }

  it('offboard 同事务终止 assignments/supervisions/direct bindings，残留探针恒为 0', async () => {
    const tx = makeLifecycleTx();
    const acquireOpsAdminInvariantLock = jest.fn().mockResolvedValue(undefined);
    const lastAdminProtection = {
      acquireOpsAdminInvariantLock,
      assertCanDeactivateOpsAdminUser: jest.fn().mockResolvedValue(undefined),
    } as unknown as LastAdminProtectionPolicy;
    const auditCalls: Array<{ event: string; extra?: Record<string, unknown>; tx?: unknown }> = [];
    const audit = {
      log: jest.fn((entry: { event: string; extra?: Record<string, unknown>; tx?: unknown }) => {
        auditCalls.push(entry);
        return Promise.resolve();
      }),
    };
    // 第五刀:共享层与账号族同传真实实例(本组测 offboard,账号族不触发,但注入必须成立)。
    const prismaMock = makePrisma(tx as unknown as ReturnType<typeof makeTx>);
    const access = new MemberAccessService(prismaMock, rbacAllow, authzAllow);
    // 第二刀:接**真** recorder(而不是把它 stub 掉)——下面对 event / extra / tx 的
    // 断言因此逐字不变,且额外证明了 recorder 组装出的 payload 与抽出前一致。
    const recorder = new MemberAuditRecorder(audit as unknown as AuditLogsService);
    const service = new MembersService(
      access,
      new MemberAccountService(
        prismaMock,
        access,
        recorder,
        authzAllow,
        lastAdminProtection,
        receiptStub,
      ),
      prismaMock,
      rbacAllow,
      authzAllow,
      lastAdminProtection,
      recorder,
      activityOffboardImpactNoop,
      membersQueryStub,
      audienceTagsConfig,
    );

    const result = await service.offboard('m1', USER, META);

    const positionUpdate = tx.organizationPositionAssignment.updateMany.mock.calls[0]?.[0];
    expect(positionUpdate?.data.status).toBe(AssignmentStatus.REVOKED);
    const supervisionUpdate = tx.organizationSupervisionAssignment.updateMany.mock.calls[0]?.[0];
    expect(supervisionUpdate?.data.status).toBe(SupervisionStatus.REVOKED);
    const bindingUpdate = tx.roleBinding.updateMany.mock.calls[0]?.[0];
    expect(bindingUpdate?.data.status).toBe(BindingStatus.ENDED);
    expect(bindingUpdate?.data.deletedAt).toBeInstanceOf(Date);
    const auditCall = auditCalls[0];
    expect(auditCall?.event).toBe('member.offboard');
    expect(auditCall?.extra).toEqual(
      expect.objectContaining({
        positionAssignmentsRevoked: 2,
        supervisionsRevoked: 1,
        activityResponsibilitiesEnded: 3,
        roleBindingsEnded: 4,
      }) as Record<string, unknown>,
    );
    expect(auditCall?.tx).toBe(tx);
    expect(result.residualActivePositionAssignments).toBe(0);
    expect(result.residualActiveSupervisions).toBe(0);
    expect(acquireOpsAdminInvariantLock).toHaveBeenCalledWith(tx);
    expect(acquireOpsAdminInvariantLock.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$queryRaw.mock.invocationCallOrder[0],
    );
  });

  it('member account status 不能把 INACTIVE Member 的 linked User 重新启用', async () => {
    const tx = makeLifecycleTx();
    tx.member.findFirst.mockReset().mockResolvedValue({
      ...ACTIVE_MEMBER,
      status: MemberStatus.INACTIVE,
    });
    // 第五刀:updateAccountStatus 已迁至账号族 —— 必须传真实实例,否则薄委托打到空对象上。
    const prismaMock = makePrisma(tx as unknown as ReturnType<typeof makeTx>);
    const access = new MemberAccessService(prismaMock, rbacAllow, authzAllow);
    const service = new MembersService(
      access,
      new MemberAccountService(
        prismaMock,
        access,
        auditNoop,
        authzAllow,
        lastAdminProtectionNoop,
        receiptStub,
      ),
      prismaMock,
      rbacAllow,
      authzAllow,
      lastAdminProtectionNoop,
      auditNoop,
      activityOffboardImpactNoop,
      membersQueryStub,
      audienceTagsConfig,
    );

    await expect(
      service.updateAccountStatus('m1', { status: UserStatus.ACTIVE }, USER, META),
    ).rejects.toEqual(new BizException(BizCode.MEMBER_INACTIVE));
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});
