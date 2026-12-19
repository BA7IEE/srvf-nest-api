import type { INestApplication } from '@nestjs/common';
import { MemberStatus, OrganizationStatus, Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { PrismaService } from '../../src/database/prisma.service';
import { AuditLogsService } from '../../src/modules/audit-logs/audit-logs.service';
import type { AuditMeta } from '../../src/modules/audit-logs/audit-logs.types';
import { MembershipsService } from '../../src/modules/member-departments/memberships.service';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// 通过真实事务核对归属审计、换部门原子性和日志失败回滚。
const AUDIT_META: AuditMeta = {
  requestId: 'membership-audit-charac-req-0000000001',
  ip: '127.0.0.1',
  ua: 'jest/30 memberships-audit-characterization',
};

const RESOURCE_TYPE = 'membership';

interface ReadAuditContext<E extends Record<string, unknown> = Record<string, unknown>> {
  requestId: string;
  ip: string | null;
  ua: string | null;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  extra?: E;
}

type ViaPathExtra = {
  viaPath?: string;
  operation?: string;
  targetMemberId?: string;
};

interface SeedContext {
  prisma: PrismaService;
  memberships: MembershipsService;
  auditLogs: AuditLogsService;
  adminUserId: string;
  adminPayload: CurrentUserPayload;
  memberId: string;
  orgIdA: string;
  orgIdB: string;
}

describe('memberships audit characterization', () => {
  let app: INestApplication;
  let ctx: SeedContext;

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);

    const prisma = app.get(PrismaService);
    const memberships = app.get(MembershipsService);
    const auditLogs = app.get(AuditLogsService);

    const admin = await prisma.user.create({
      data: {
        username: 'ms-audit-admin',
        passwordHash: '$2a$10$dummy-hash-not-used-since-no-login-needed',
        role: Role.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });

    const nodeDict = await prisma.dictType.create({
      data: { code: 'node_type', label: '节点类型' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: nodeDict.id, code: 'ms-audit-root', label: '根' },
    });
    const orgA = await prisma.organization.create({
      data: {
        name: 'MS Audit Org A',
        nodeTypeCode: 'ms-audit-root',
        status: OrganizationStatus.ACTIVE,
      },
      select: { id: true },
    });
    const orgB = await prisma.organization.create({
      data: {
        name: 'MS Audit Org B',
        nodeTypeCode: 'ms-audit-root',
        status: OrganizationStatus.ACTIVE,
      },
      select: { id: true },
    });

    const member = await prisma.member.create({
      data: {
        memberNo: 'ms-audit-m-1',
        ...memberIdentityData('Audit Member'),
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });

    ctx = {
      prisma,
      memberships,
      auditLogs,
      adminUserId: admin.id,
      adminPayload: {
        id: admin.id,
        username: 'ms-audit-admin',
        role: Role.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        memberId: null,
      },
      memberId: member.id,
      orgIdA: orgA.id,
      orgIdB: orgB.id,
    };
  });

  afterAll(async () => {
    await app.close();
  });

  // 每个 case 清:MemberOrganizationMembership + AuditLog;保留 User / Member / Organization。
  async function isolateFixtures(): Promise<void> {
    await ctx.prisma.memberOrganizationMembership.deleteMany({});
    await ctx.prisma.auditLog.deleteMany({});
  }

  function assertCommonAuditMetaFields(a: {
    event: string;
    resourceType: string;
    actorUserId: string | null;
    actorRoleSnap: Role | null;
    success: boolean;
  }): void {
    expect(a.resourceType).toBe(RESOURCE_TYPE);
    expect(a.actorUserId).toBe(ctx.adminUserId);
    expect(a.actorRoleSnap).toBe(Role.SUPER_ADMIN);
    expect(a.success).toBe(true);
  }

  function assertContextMeta(c: ReadAuditContext): void {
    expect(c.requestId).toBe(AUDIT_META.requestId);
    expect(c.ip).toBe(AUDIT_META.ip);
    expect(c.ua).toBe(AUDIT_META.ua);
  }

  // ============ A. memberships.create audit shape ============
  describe('A. memberships.create audit shape', () => {
    beforeEach(isolateFixtures);

    it('A1. event=membership.set + viaPath=membership + before 缺席 + after 快照', async () => {
      const result = await ctx.memberships.create(
        ctx.adminPayload,
        ctx.memberId,
        { organizationId: ctx.orgIdA, membershipType: 'PRIMARY', reason: '首次编入' },
        AUDIT_META,
      );

      const audits = await ctx.prisma.auditLog.findMany({ where: { event: 'membership.set' } });
      expect(audits).toHaveLength(1);
      const a = audits[0];
      assertCommonAuditMetaFields(a);
      expect(a.resourceId).toBe(result.id);

      const c = a.context as unknown as ReadAuditContext<ViaPathExtra>;
      assertContextMeta(c);
      expect(c.before).toBeUndefined();
      expect(c.after).toBeDefined();
      const after = c.after as {
        memberId: string;
        organizationId: string;
        membershipType: string;
        status: string;
        reason: string | null;
      };
      expect(after.memberId).toBe(ctx.memberId);
      expect(after.organizationId).toBe(ctx.orgIdA);
      expect(after.membershipType).toBe('PRIMARY');
      expect(after.status).toBe('ACTIVE');
      expect(after.reason).toBe('首次编入');

      expect(c.extra).toEqual({
        viaPath: 'membership',
        operation: 'create',
        targetMemberId: ctx.memberId,
      });
    });
  });

  // ============ B. memberships.end audit shape ============
  describe('B. memberships.end audit shape', () => {
    beforeEach(isolateFixtures);

    it('B1. event=membership.end + viaPath=membership + before/after status', async () => {
      const created = await ctx.memberships.create(
        ctx.adminPayload,
        ctx.memberId,
        { organizationId: ctx.orgIdA, membershipType: 'SECONDARY' },
        AUDIT_META,
      );
      await ctx.prisma.auditLog.deleteMany({}); // 只留 end 这一条

      await ctx.memberships.end(ctx.adminPayload, ctx.memberId, created.id, AUDIT_META);

      const audits = await ctx.prisma.auditLog.findMany({ where: { event: 'membership.end' } });
      expect(audits).toHaveLength(1);
      const a = audits[0];
      assertCommonAuditMetaFields(a);
      expect(a.resourceId).toBe(created.id);

      const c = a.context as unknown as ReadAuditContext<ViaPathExtra>;
      assertContextMeta(c);
      expect(c.before).toEqual({ status: 'ACTIVE' });
      const after = c.after as { status: string; endedAt: string; endedByUserId: string };
      expect(after.status).toBe('ENDED');
      expect(after.endedByUserId).toBe(ctx.adminUserId);
      expect(after.endedAt).not.toBeNull();

      expect(c.extra).toEqual({
        viaPath: 'membership',
        operation: 'end',
        targetMemberId: ctx.memberId,
      });
    });
  });

  const transfer = () =>
    ctx.memberships.transfer(
      ctx.adminPayload,
      {
        memberId: ctx.memberId,
        fromOrganizationId: ctx.orgIdA,
        toOrganizationId: ctx.orgIdB,
        membershipType: 'PRIMARY',
      },
      AUDIT_META,
    );

  it('换部门只记一次迁移，结束源任期且保留历史', async () => {
    await isolateFixtures();
    const before = await ctx.memberships.create(
      ctx.adminPayload,
      ctx.memberId,
      { organizationId: ctx.orgIdA, membershipType: 'PRIMARY' },
      AUDIT_META,
    );
    const after = await transfer();
    expect(after.organizationId).toBe(ctx.orgIdB);
    expect(
      await ctx.prisma.memberOrganizationMembership.findUniqueOrThrow({ where: { id: before.id } }),
    ).toMatchObject({ status: 'ENDED', deletedAt: null });
    const rows = await ctx.prisma.auditLog.findMany({
      where: { event: { in: ['membership.set', 'membership.end', 'membership.transfer'] } },
    });
    expect(rows.map((r) => r.event).sort()).toEqual(['membership.set', 'membership.transfer']);
    expect(rows.find((r) => r.event === 'membership.transfer')).toMatchObject({
      resourceId: after.id,
      context: {
        extra: {
          viaPath: 'membership-transfer',
          endedMembershipId: before.id,
          fromOrganizationId: ctx.orgIdA,
          toOrganizationId: ctx.orgIdB,
        },
      },
    });
    await expect(transfer()).rejects.toThrow();
    expect(await ctx.prisma.auditLog.count({ where: { event: 'membership.transfer' } })).toBe(1);
  });

  // ============ E. memberships.update(PATCH)不写 audit ============
  describe('E. memberships.update(PATCH)不写 audit', () => {
    beforeEach(isolateFixtures);

    it('E1. 改类型 / 任期 / 原因成功 → 0 条新 audit(锁定设计,非遗漏)', async () => {
      const created = await ctx.memberships.create(
        ctx.adminPayload,
        ctx.memberId,
        { organizationId: ctx.orgIdA, membershipType: 'SECONDARY' },
        AUDIT_META,
      );
      await ctx.prisma.auditLog.deleteMany({}); // 只留 update 之后的观察窗口

      await ctx.memberships.update(ctx.adminPayload, ctx.memberId, created.id, {
        reason: '调整',
      });

      const audits = await ctx.prisma.auditLog.findMany({});
      expect(audits).toHaveLength(0);
    });
  });

  // ============ F. Audit failure rollback(D-S7 红线;4 处写点各一例) ============
  describe('F. audit failure rollback', () => {
    beforeEach(isolateFixtures);

    it('F1. memberships.create 路径 auditLogs.log 抛错 → $transaction 回滚:无新 membership + 无 audit', async () => {
      const beforeCount = await ctx.prisma.memberOrganizationMembership.count();
      const logSpy = jest
        .spyOn(ctx.auditLogs, 'log')
        .mockRejectedValueOnce(new Error('simulated audit failure'));

      await expect(
        ctx.memberships.create(
          ctx.adminPayload,
          ctx.memberId,
          { organizationId: ctx.orgIdA, membershipType: 'PRIMARY' },
          AUDIT_META,
        ),
      ).rejects.toThrow('simulated audit failure');
      expect(logSpy).toHaveBeenCalledTimes(1);

      expect(await ctx.prisma.memberOrganizationMembership.count()).toBe(beforeCount);
      expect(await ctx.prisma.auditLog.count({ where: { event: 'membership.set' } })).toBe(0);
      logSpy.mockRestore();
    });

    it('F2. memberships.end 路径 auditLogs.log 抛错 → $transaction 回滚:status 仍 ACTIVE + 无 audit', async () => {
      const created = await ctx.memberships.create(
        ctx.adminPayload,
        ctx.memberId,
        { organizationId: ctx.orgIdA, membershipType: 'PRIMARY' },
        AUDIT_META,
      );
      await ctx.prisma.auditLog.deleteMany({});

      const logSpy = jest
        .spyOn(ctx.auditLogs, 'log')
        .mockRejectedValueOnce(new Error('simulated audit failure'));

      await expect(
        ctx.memberships.end(ctx.adminPayload, ctx.memberId, created.id, AUDIT_META),
      ).rejects.toThrow('simulated audit failure');
      expect(logSpy).toHaveBeenCalledTimes(1);

      const row = await ctx.prisma.memberOrganizationMembership.findUnique({
        where: { id: created.id },
      });
      expect(row?.status).toBe('ACTIVE'); // 回滚:未变 ENDED
      expect(await ctx.prisma.auditLog.count({ where: { event: 'membership.end' } })).toBe(0);
      logSpy.mockRestore();
    });

    it('F3. 换部门写审计失败则双方任期同时回滚', async () => {
      const created = await ctx.memberships.create(
        ctx.adminPayload,
        ctx.memberId,
        { organizationId: ctx.orgIdA, membershipType: 'PRIMARY' },
        AUDIT_META,
      );
      const spy = jest
        .spyOn(ctx.auditLogs, 'log')
        .mockRejectedValueOnce(new Error('simulated audit failure'));
      try {
        await expect(transfer()).rejects.toThrow('simulated audit failure');
        expect(spy).toHaveBeenCalledTimes(1);
        expect(
          await ctx.prisma.memberOrganizationMembership.findMany({
            where: { memberId: ctx.memberId },
          }),
        ).toMatchObject([{ id: created.id, status: 'ACTIVE', deletedAt: null, endedAt: null }]);
        expect(await ctx.prisma.auditLog.count({ where: { event: 'membership.transfer' } })).toBe(
          0,
        );
      } finally {
        spy.mockRestore();
      }
    });
  });
});
