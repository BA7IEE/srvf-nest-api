import { Prisma, PrismaClient, Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { PrismaService } from '../../database/prisma.service';
import type { RbacService } from '../permissions/rbac.service';
import { AuditLogsService, type AuditLogInput } from './audit-logs.service';
import type { AuditMeta } from './audit-logs.types';

// V2 第一阶段批次 6 audit_logs service 单元测试。
// 覆盖:
// 1. log() 写入路径:context 锁形(3 必填 + 3 可选)/ tx 透传 / null 字段
// 2. findOne() 权限路径:SUPER 全过 / 其它持权限账号统一看自己或 USER / 越界 →
//    14101 / 不存在 → 14001
// 3. P0-F PR-4B RBAC 入口判权:list / findOne 首句 rbac.can 返 false → 30100(沿评审稿 §8.2)
//
// list() 业务路径涉及 $transaction + findMany + count 复杂 mock,留 e2e 覆盖(D6 v1.1 §12.1);
// 这里仅覆盖 list 的 RBAC 入口判权。

const META: AuditMeta = {
  requestId: 'c1xqgkb0000001abcdef234567',
  ip: '127.0.0.1',
  ua: 'jest/30.x',
};

function makeCurrentUser(overrides: Partial<CurrentUserPayload> = {}): CurrentUserPayload {
  return {
    id: 'user-self-id',
    username: 'self',
    role: Role.ADMIN,
    status: UserStatus.ACTIVE,
    memberId: null,
    ...overrides,
  };
}

// log() 实际写入 prisma.auditLog.create({ data: { ... } }) 的形状(典型字段)。
// 单元测试只关心 data 部分,这里显式建模避免 unsafe member access。
interface CreatedData {
  actorUserId: string | null;
  actorRoleSnap: Role | null;
  resourceType: string;
  resourceId: string | null;
  event: string;
  context: AuditContextShape;
  success?: boolean;
}

interface AuditContextShape {
  requestId: string;
  ip: string | null;
  ua: string | null;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

// 最小 mock:只 mock 业务用到的方法,其他成员不需要
function makePrismaMock() {
  return {
    auditLog: {
      create: jest.fn<Promise<void>, [{ data: CreatedData }]>().mockResolvedValue(undefined),
      findUnique: jest.fn<Promise<unknown>, [{ where: { id: string }; select: unknown }]>(),
    },
  };
}

type PrismaMock = ReturnType<typeof makePrismaMock>;

function lastCreateData(prisma: PrismaMock): CreatedData {
  const calls = prisma.auditLog.create.mock.calls;
  if (calls.length === 0) throw new Error('expected auditLog.create to have been called');
  return calls[calls.length - 1][0].data;
}

// P0-F PR-4B:RbacService mock。默认 can 返 true(让既有 log() / findOne 路径用例继续生效);
// RBAC 入口判权段的用例显式覆盖 `mockRbacCan(false)`。
function makeRbacMock(canReturn = true) {
  return {
    can: jest
      .fn<Promise<boolean>, [CurrentUserPayload, string, unknown?]>()
      .mockResolvedValue(canReturn),
  };
}

type RbacMock = ReturnType<typeof makeRbacMock>;

function makeService(prisma: PrismaMock, rbac: RbacMock = makeRbacMock(true)): AuditLogsService {
  return new AuditLogsService(prisma as unknown as PrismaService, rbac as unknown as RbacService);
}

describe('AuditLogsService', () => {
  describe('D3 owner evidence projection under the caller transaction', () => {
    it('list uses one materialized page/count statement, never the primary audit delegate', async () => {
      const primary = makePrismaMock();
      const service = makeService(primary);
      const raw = jest.fn().mockResolvedValue([{ result: { items: [], total: 0 } }]);
      await expect(
        service.readShadowReconciliationPageInTx(
          { $queryRaw: raw } as unknown as Prisma.TransactionClient,
          'window-fixture',
          20,
          20,
        ),
      ).resolves.toEqual({ items: [], total: 0 });
      expect(raw).toHaveBeenCalledTimes(1);
      const call = (raw.mock.calls as unknown[][])[0];
      expect((call[0] as TemplateStringsArray).join('')).toContain('AS MATERIALIZED');
      expect(call.slice(1)).toContain('window-fixture');
      expect(primary.auditLog.findUnique).not.toHaveBeenCalled();
    });
    it('selected detail computes only its current digest via the safe SQL projection', async () => {
      const service = makeService(makePrismaMock());
      const value = { auditLogId: 'audit-fixture', candidateEvidenceHash: 'a'.repeat(64) };
      const raw = jest.fn().mockResolvedValue([{ value }]);
      await expect(
        service.readShadowReconciliationPageInTx(
          { $queryRaw: raw } as unknown as Prisma.TransactionClient,
          'window-fixture',
          0,
          1,
          'audit-fixture',
        ),
      ).resolves.toEqual({ items: [value], total: 1 });
      expect(raw).toHaveBeenCalledTimes(1);
      expect(((raw.mock.calls as unknown[][])[0][0] as TemplateStringsArray).join('')).toContain(
        'csd3_read_candidate_fn',
      );
    });
    it('summary is one database snapshot, and a missing projection is an error rather than zero', async () => {
      const service = makeService(makePrismaMock());
      const raw = jest.fn().mockResolvedValue([{ result: { candidateCount: 2 } }]);
      const tx = { $queryRaw: raw } as unknown as Prisma.TransactionClient;
      await expect(
        service.summarizeShadowReconciliationInTx(tx, 'window-fixture'),
      ).resolves.toEqual({ candidateCount: 2 });
      expect(raw).toHaveBeenCalledTimes(1);
      raw.mockResolvedValue([]);
      await expect(service.summarizeShadowReconciliationInTx(tx, 'window-fixture')).rejects.toThrow(
        'Missing shadow reconciliation summary',
      );
      await expect(
        service.readShadowReconciliationPageInTx(tx, 'window-fixture', 0, 20),
      ).rejects.toThrow('Missing shadow reconciliation projection');
    });
  });
  describe('readShadowSourceQualification()', () => {
    const projection = {
      createdAt: true,
      event: true,
      resourceId: true,
      resourceType: true,
      success: true,
      shadowProofRequired: true,
    };

    it('uses only the caller transaction and the six-field projection', async () => {
      const primary = makePrismaMock();
      const service = makeService(primary);
      const tx = new PrismaClient();
      const read = jest.spyOn(tx.auditLog, 'findUnique').mockResolvedValue(null);
      await expect(service.readShadowSourceQualification(tx, 'exact-audit-id')).resolves.toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith({ where: { id: 'exact-audit-id' }, select: projection });
      expect(primary.auditLog.findUnique).not.toHaveBeenCalled();
    });

    it('returns qualification anchors unchanged, including unsuccessful or unrequired rows', async () => {
      const service = makeService(makePrismaMock());
      const tx = new PrismaClient();
      const row = {
        id: 'exact-audit-id',
        createdAt: new Date('2025-01-01T00:00:00Z'),
        event: 'attendance-sheet.edit',
        resourceId: 'sheet-id',
        resourceType: 'attendance_sheet',
        success: false,
        shadowProofRequired: false,
        actorUserId: null,
        actorRoleSnap: null,
        actorServicePrincipalId: null,
        actorCredentialId: null,
        onBehalfOfUserId: null,
        onBehalfOfRoleSnap: null,
        context: {},
      };
      jest.spyOn(tx.auditLog, 'findUnique').mockResolvedValue(row);
      const result = await service.readShadowSourceQualification(tx, 'exact-audit-id');
      // No success/proof filtering: the qualified caller must reject invalid anchors.
      expect(result).toBe(row);
      expect(result?.success).toBe(false);
      expect(result?.shadowProofRequired).toBe(false);
    });

    it('propagates transaction failure without retrying or falling back to the primary client', async () => {
      const primary = makePrismaMock();
      const service = makeService(primary);
      const tx = new PrismaClient();
      const failure = new Error('isolated transaction failure');
      const read = jest.spyOn(tx.auditLog, 'findUnique').mockRejectedValue(failure);
      await expect(service.readShadowSourceQualification(tx, 'audit-id')).rejects.toBe(failure);
      expect(read).toHaveBeenCalledTimes(1);
      expect(primary.auditLog.findUnique).not.toHaveBeenCalled();
      expect(primary.auditLog.create).not.toHaveBeenCalled();
    });
  });

  describe('log()', () => {
    it('结算读取只在调用方事务中记审计，不再创建旧考勤单影子凭据', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);
      const create = jest
        .fn<Promise<{ id: string }>, [unknown]>()
        .mockResolvedValue({ id: 'audit-id' });
      const tx = { auditLog: { create } } as unknown as Prisma.TransactionClient;
      expect(service).not.toHaveProperty('logShadowProofRequired');
      await service.log({
        event: 'attendance-sheet.read.other',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'attendance_settlement_version',
        resourceId: 'version-1',
        meta: META,
        extra: { count: 1, filterFields: [] },
        tx,
      });
      expect(create).toHaveBeenCalledTimes(1);
      const call = create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(call.data).not.toHaveProperty('shadowProofRequired');
      expect(call.data).toMatchObject({
        event: 'attendance-sheet.read.other',
        resourceType: 'attendance_settlement_version',
        resourceId: 'version-1',
      });
      expect(call.data.context).toEqual({
        requestId: META.requestId,
        ip: META.ip,
        ua: META.ua,
        extra: { count: 1, filterFields: [] },
      });
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    });
    it('最简:不传 before / after / extra,context 只含 3 必填字段', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);
      const input: AuditLogInput = {
        event: 'emergency-contact.write',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'emergency_contact',
        resourceId: 'ec-1',
        meta: META,
      };

      await service.log(input);

      expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
      const data = lastCreateData(prisma);
      expect(data.context).toEqual({
        requestId: META.requestId,
        ip: META.ip,
        ua: META.ua,
      });
      // success 不显式传(走 schema default true)
      expect(data.success).toBeUndefined();
    });

    it('带 before:context 含 4 字段(3 必填 + before)', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);
      const before = { contactName: '张*', phonePrimary: '138****1111' };

      await service.log({
        event: 'emergency-contact.write',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'emergency_contact',
        resourceId: 'ec-1',
        meta: META,
        before,
      });

      expect(lastCreateData(prisma).context).toEqual({
        requestId: META.requestId,
        ip: META.ip,
        ua: META.ua,
        before,
      });
    });

    it('带 after:context 含 4 字段(3 必填 + after)', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);
      const after = { contactName: '王**', priority: 0 };

      await service.log({
        event: 'emergency-contact.write',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'emergency_contact',
        resourceId: 'ec-1',
        meta: META,
        after,
      });

      expect(lastCreateData(prisma).context).toEqual({
        requestId: META.requestId,
        ip: META.ip,
        ua: META.ua,
        after,
      });
    });

    it('带 extra:context 含 4 字段(3 必填 + extra)', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);
      const extra = { targetMemberId: 'mem-1', operation: 'create' };

      await service.log({
        event: 'certificate.create',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'certificate',
        resourceId: 'cert-1',
        meta: META,
        extra,
      });

      expect(lastCreateData(prisma).context).toEqual({
        requestId: META.requestId,
        ip: META.ip,
        ua: META.ua,
        extra,
      });
    });

    it('before + after + extra 全部传:context 含 6 字段', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);

      await service.log({
        event: 'certificate.update',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'certificate',
        resourceId: 'cert-1',
        meta: META,
        before: { certStatusCode: 'pending' },
        after: { certStatusCode: 'verified' },
        extra: { targetMemberId: 'mem-1' },
      });

      const ctx = lastCreateData(prisma).context;
      expect(Object.keys(ctx).sort()).toEqual(
        ['after', 'before', 'extra', 'ip', 'requestId', 'ua'].sort(),
      );
    });

    it('meta.ip / meta.ua 为 null:仍写入字段,值为 null', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);

      await service.log({
        event: 'emergency-contact.write',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'emergency_contact',
        resourceId: 'ec-1',
        meta: { requestId: META.requestId, ip: null, ua: null },
      });

      const ctx = lastCreateData(prisma).context;
      expect(ctx.ip).toBeNull();
      expect(ctx.ua).toBeNull();
      // 字段必须存在(锁形)
      expect('ip' in ctx).toBe(true);
      expect('ua' in ctx).toBe(true);
    });

    it('actorUserId / resourceId 为 null:落库 null', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);

      await service.log({
        event: 'emergency-contact.write',
        actorUserId: null,
        actorRoleSnap: null,
        resourceType: 'emergency_contact',
        resourceId: null,
        meta: META,
      });

      const data = lastCreateData(prisma);
      expect(data.actorUserId).toBeNull();
      expect(data.actorRoleSnap).toBeNull();
      expect(data.resourceId).toBeNull();
    });

    it('tx 透传:使用 tx.auditLog.create,而非 prisma.auditLog.create', async () => {
      const prisma = makePrismaMock();
      const service = makeService(prisma);
      const txCreate = jest
        .fn<Promise<void>, [{ data: CreatedData }]>()
        .mockResolvedValue(undefined);
      const tx = { auditLog: { create: txCreate } };

      await service.log({
        event: 'certificate.create',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'certificate',
        resourceId: 'cert-1',
        meta: META,
        // service 接口 tx 类型是 Prisma.TransactionClient,这里给的是最小契约 mock
        tx: tx as never,
      });

      expect(txCreate).toHaveBeenCalledTimes(1);
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    });
  });

  describe('findOne() 权限矩阵', () => {
    interface AuditRow {
      id: string;
      createdAt: Date;
      actorUserId: string | null;
      actorRoleSnap: Role | null;
      resourceType: string;
      resourceId: string | null;
      event: string;
      context: AuditContextShape;
      success: boolean;
    }

    function makeRow(overrides: Partial<AuditRow> = {}): AuditRow {
      return {
        id: 'log-1',
        createdAt: new Date('2026-05-12T10:00:00.000Z'),
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'emergency_contact',
        resourceId: 'ec-1',
        event: 'emergency-contact.write',
        context: { requestId: META.requestId, ip: META.ip, ua: META.ua },
        success: true,
        ...overrides,
      };
    }

    it.each([Role.SUPER_ADMIN, Role.ADMIN, Role.USER])(
      'omits the internal submission comparison on %s detail and list without mutating the audit',
      async (role) => {
        const prisma = makePrismaMock();
        const actor = makeCurrentUser({ role });
        const visible = {
          operation: 'publish-review-submit',
          reviewId: 'r1',
          requestVersion: 1,
          requestType: 'initial',
          directPublish: false,
        };
        const row = makeRow({
          actorRoleSnap: Role.USER,
          event: 'activity.publish',
          resourceType: 'activity',
          context: { ...META, extra: { ...visible, submissionIdentityDigest: 'a'.repeat(64) } },
        });
        prisma.auditLog.findUnique.mockResolvedValue(row);
        Object.assign(prisma.auditLog, { findMany: () => [row], count: () => 1 });
        Object.assign(prisma, { $transaction: (items: unknown[]) => Promise.all(items) });
        const svc = makeService(prisma);
        expect((await svc.findOne(row.id, actor)).context).toEqual({ ...META, extra: visible });
        const page = await svc.list({ page: 1, pageSize: 10 }, actor);
        expect(page.items[0].context).toEqual({ ...META, extra: visible });
        expect(row.context.extra?.submissionIdentityDigest).toBe('a'.repeat(64));
      },
    );

    it('不存在 → 14001 AUDIT_LOG_NOT_FOUND', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(null);
      const service = makeService(prisma);

      await expect(
        service.findOne('non-existent', makeCurrentUser({ role: Role.SUPER_ADMIN })),
      ).rejects.toEqual(new BizException(BizCode.AUDIT_LOG_NOT_FOUND));
    });

    it('SUPER_ADMIN 看 SUPER_ADMIN 操作的记录 → 通过', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(makeRow({ actorRoleSnap: Role.SUPER_ADMIN }));
      const service = makeService(prisma);

      const res = await service.findOne('log-1', makeCurrentUser({ role: Role.SUPER_ADMIN }));
      expect(res.id).toBe('log-1');
    });

    it('ADMIN 看自己操作的记录(actorUserId === self.id)→ 通过', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(
        makeRow({ actorUserId: 'user-self-id', actorRoleSnap: Role.ADMIN }),
      );
      const service = makeService(prisma);

      const res = await service.findOne('log-1', makeCurrentUser({ id: 'user-self-id' }));
      expect(res.id).toBe('log-1');
    });

    it('ADMIN 看 USER 操作的记录(actorRoleSnap === USER)→ 通过', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(
        makeRow({ actorUserId: 'other-user', actorRoleSnap: Role.USER }),
      );
      const service = makeService(prisma);

      const res = await service.findOne('log-1', makeCurrentUser({ role: Role.ADMIN }));
      expect(res.id).toBe('log-1');
    });

    it('ADMIN 越级查 SUPER_ADMIN 的 detail → 14101 FORBIDDEN_AUDIT_LOG_READ', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(
        makeRow({ actorUserId: 'super-admin-id', actorRoleSnap: Role.SUPER_ADMIN }),
      );
      const service = makeService(prisma);

      await expect(service.findOne('log-1', makeCurrentUser({ role: Role.ADMIN }))).rejects.toEqual(
        new BizException(BizCode.FORBIDDEN_AUDIT_LOG_READ),
      );
    });

    it('ADMIN 查另一个 ADMIN 操作的记录 → 14101', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(
        makeRow({ actorUserId: 'other-admin', actorRoleSnap: Role.ADMIN }),
      );
      const service = makeService(prisma);

      await expect(service.findOne('log-1', makeCurrentUser({ role: Role.ADMIN }))).rejects.toEqual(
        new BizException(BizCode.FORBIDDEN_AUDIT_LOG_READ),
      );
    });

    it('USER+permission 查范围外 ADMIN 记录 → 14101', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(makeRow());
      const service = makeService(prisma);

      await expect(service.findOne('log-1', makeCurrentUser({ role: Role.USER }))).rejects.toEqual(
        new BizException(BizCode.FORBIDDEN_AUDIT_LOG_READ),
      );
    });

    it('USER+permission 查本人记录(历史角色快照为 ADMIN)→ 通过', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(
        makeRow({ actorUserId: 'user-self-id', actorRoleSnap: Role.ADMIN }),
      );
      const service = makeService(prisma);

      const res = await service.findOne(
        'log-1',
        makeCurrentUser({ id: 'user-self-id', role: Role.USER }),
      );
      expect(res.id).toBe('log-1');
    });

    it('USER+permission 查另一个 USER 操作的记录 → 通过', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(
        makeRow({ actorUserId: 'other-user', actorRoleSnap: Role.USER }),
      );
      const service = makeService(prisma);

      const res = await service.findOne('log-1', makeCurrentUser({ role: Role.USER }));
      expect(res.id).toBe('log-1');
    });

    it('USER+permission 查 null/null system actor → 14101', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue(
        makeRow({ actorUserId: null, actorRoleSnap: null }),
      );
      const service = makeService(prisma);

      await expect(service.findOne('log-1', makeCurrentUser({ role: Role.USER }))).rejects.toEqual(
        new BizException(BizCode.FORBIDDEN_AUDIT_LOG_READ),
      );
    });
  });

  // ============ P0-F PR-4B RBAC 入口判权 ============
  // 沿评审稿 §8.2:list / findOne 首句调用 rbac.can('audit-log.read.entry');
  // 拒抛 RBAC_FORBIDDEN(30100),业务路径不进入。
  describe('RBAC 入口判权(P0-F PR-4B)', () => {
    it('list / rbac.can 返 false → 抛 RBAC_FORBIDDEN(30100,不进入数据范围)', async () => {
      const prisma = makePrismaMock();
      const rbac = makeRbacMock(false);
      const service = makeService(prisma, rbac);

      await expect(
        service.list(
          {
            page: 1,
            pageSize: 20,
          },
          makeCurrentUser({ role: Role.ADMIN }),
        ),
      ).rejects.toEqual(new BizException(BizCode.RBAC_FORBIDDEN));
      // RBAC 拒之后不应进入业务路径(prisma.auditLog.create / findUnique 都不会被调用)
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.findUnique).not.toHaveBeenCalled();
      // rbac.can 必须以 audit-log.read.entry 调用一次
      expect(rbac.can).toHaveBeenCalledWith(expect.anything(), 'audit-log.read.entry');
    });

    it('findOne / rbac.can 返 false → 抛 RBAC_FORBIDDEN(30100,不进入 findUnique)', async () => {
      const prisma = makePrismaMock();
      const rbac = makeRbacMock(false);
      const service = makeService(prisma, rbac);

      await expect(
        service.findOne('any-id', makeCurrentUser({ role: Role.ADMIN })),
      ).rejects.toEqual(new BizException(BizCode.RBAC_FORBIDDEN));
      expect(prisma.auditLog.findUnique).not.toHaveBeenCalled();
      expect(rbac.can).toHaveBeenCalledWith(expect.anything(), 'audit-log.read.entry');
    });

    it('findOne / rbac.can 返 true + 资源存在 → 业务正常进入共用 read scope 路径', async () => {
      const prisma = makePrismaMock();
      prisma.auditLog.findUnique.mockResolvedValue({
        id: 'log-1',
        createdAt: new Date('2026-05-12T10:00:00.000Z'),
        actorUserId: 'user-self-id',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'emergency_contact',
        resourceId: 'ec-1',
        event: 'emergency-contact.write',
        context: { requestId: META.requestId, ip: META.ip, ua: META.ua },
        success: true,
      });
      const rbac = makeRbacMock(true);
      const service = makeService(prisma, rbac);

      const res = await service.findOne(
        'log-1',
        makeCurrentUser({ id: 'user-self-id', role: Role.ADMIN }),
      );
      expect(res.id).toBe('log-1');
      expect(prisma.auditLog.findUnique).toHaveBeenCalledTimes(1);
    });

    it('log() 写入路径**不**调用 rbac.can(沿评审稿 §8.5 + 批次 6 R1 红线)', async () => {
      const prisma = makePrismaMock();
      const rbac = makeRbacMock(true);
      const service = makeService(prisma, rbac);

      await service.log({
        event: 'emergency-contact.write',
        actorUserId: 'actor-1',
        actorRoleSnap: Role.ADMIN,
        resourceType: 'emergency_contact',
        resourceId: 'ec-1',
        meta: META,
      });

      expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
      // 关键反向断言:log() 写入路径不接 RBAC
      expect(rbac.can).not.toHaveBeenCalled();
    });
  });
});
