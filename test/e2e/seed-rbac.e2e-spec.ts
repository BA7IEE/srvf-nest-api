import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import { execSync } from 'child_process';
import { RBAC_SEED_CATALOG } from '../../prisma/seed';
import { DICT_REGISTRY_PATH, parseRegistry } from '../../scripts/check-dictionary-seed-registry';
import { PrismaService } from '../../src/database/prisma.service';
import { PROTECTED_ROLE_CODES } from '../../src/modules/permissions/protected-role-codes';
import { RBAC_PERMISSION_SEED } from '../../src/modules/permissions/permission-catalog';
import { RESERVED_SUPER_ADMIN_ONLY_PERMISSION_CODES } from '../../src/modules/permissions/reserved-super-admin-permission-codes';
import { SYSTEM_MANAGED_ROLE_CODES } from '../../src/modules/permissions/system-managed-role-codes';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { assertTestDatabaseUrl } from '../setup/test-db';

// V2.x C-6 RBAC 实施 PR #8:seed RBAC bootstrap e2e。
// 沿 D7 v1.1 §10 + 用户拍板六项决策 + 既有 seed.e2e-spec.ts 子进程范式。
//
// 覆盖(沿用户决策方案 B):
// 1. 空 db → seed 后 101 条 permission 全部存在(14 rbac.* + 44 PR-2A + 15 PR-2B + 7 PR-3B + 1 PR-4B + 5 SMS + 4 WECHAT + 3 REALNAME + 3 AUTHZ + 2 ANNOUNCEMENT-IMPORT + 1 META + 2 MEMBER-ACCOUNT;终态 scoped-authz PR1 PR-2A 19→20 +org.move.node,PR2 20→24 +membership 4,PR3 24→32 +position 4 / position-rule 4,PR4 32→36 +position-assignment 4,PR5 36→40 +supervision-assignment 4,PR6 40→44 +role-binding 4,PR10 +1 authz.explain.decision,PR11 +2 announcement-import.{preview,execute}.record;F1「A 组」+1 meta.resolve.label;F3「C 组」+2 authz.{explain-batch,action-state}.decision;队员账号闭环 v1 +1 member.grant.account,v2 +1 member.bind.account)
// 2. ops-admin RbacRole 存在
// 3. ops-admin 绑定 96 条(14 rbac.* + 44 PR-2A + 14 PR-2B + 6 PR-3B + 1 PR-4B + 4 SMS + 3 WECHAT + 2 REALNAME + 3 AUTHZ + 2 ANNOUNCEMENT-IMPORT + 1 META + 2 MEMBER-ACCOUNT;**不含**
//    storage-setting.reset.credentials(沿 PR-2 D2=A)+ user.update.role(沿 PR-3 D1=A);
//    PR-4B D2=B audit-log.read.entry 整条加入;PR11 announcement-import 2 码整条加入;F1 meta.resolve.label / F3 authz 批量 2 码整条加入 / 队员账号闭环 v1 member.grant.account + v2 member.bind.account 整条加入)
// 4. 至少 1 个当前有效且 endedAt=null 的 global USER RoleBinding 持有 ops-admin(强校验通过)
// 5. fallback 路径:无 RBAC_INITIAL_OPS_ADMIN_USER_ID 时绑到 SUPER_ADMIN
// 6. 连续跑两次 seed 完全幂等:Permission / RbacRole / RolePermission / RoleBinding
//    数量与任期字段均不漂移
// 7. RBAC_INITIAL_OPS_ADMIN_USER_ID env 指定路径:绑到指定 user 而非 SUPER_ADMIN
// 8. RBAC_INITIAL_OPS_ADMIN_USER_ID 指定不存在的 userId → seed 失败(throw)
//
// 不覆盖(留 D7 §11.2 audit 后续 PR):
// - seed 是否落 audit_logs(本 PR 决策方案 A:不落)

interface SeedRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runSeed(envOverrides: Record<string, string>): SeedRunResult {
  const envForChild = { ...process.env, ...envOverrides };
  assertTestDatabaseUrl(envForChild.DATABASE_URL);
  try {
    const stdout = execSync('pnpm tsx prisma/seed.ts', {
      env: envForChild,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as {
      status?: number | null;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
    };
    return {
      code: e.status ?? -1,
      stdout: typeof e.stdout === 'string' ? e.stdout : (e.stdout?.toString() ?? ''),
      stderr: typeof e.stderr === 'string' ? e.stderr : (e.stderr?.toString() ?? ''),
    };
  }
}

// 沿 prisma/seed.ts 中 ALL_PERMISSION_SEED 表(D7 v1.1 §10.2 14 rbac.* + P0-F PR-2A 20 + PR-2B 15 + PR-3B 7 + PR-4B 1);
// 本 spec 维护独立期望集合,与 seed 内部表对照防漂移。
//   全部绑给 ops-admin(D1=A);D3=A 软删放宽;D4=A set/clear。
// PR-2B(2026-05-18):新增 15 条配置类(attachment-config 12 + storage-setting 3);
//   D2=A:storage-setting.reset.credentials 加入 Permission upsert 但**不**绑 ops-admin(SA 短路);
//   其余 14 条全绑 ops-admin。
// PR-3B(2026-05-18):新增 7 条 user 管理(read/create/update/reset/update.role/update.status/delete);
//   D1=A:user.update.role 加入 Permission upsert 但**不**绑 ops-admin(SA 短路);
//   D2=B:user.reset.password 绑 ops-admin;D3=A:其余 5 条全绑;共 6 条 user.* 绑 ops-admin。
// PR-4B(2026-05-18):新增 1 条 audit-log.read.entry(list / findOne 共享 read);
//   D1=A 命名 audit-log.* 单数;D2=B audit-log.read.entry 整条绑 ops-admin(数据范围 service 层兜底);
//   D3=A 不拆 self/other;D4=A list/findOne 共用 code;D5=A 不预留 export/sensitive。
// SMS T2(2026-06-10):新增 5 条(sms-setting 3 + sms-send-log 1 + user.phone.clear;评审稿
//   docs/archive/reviews/sms-verification-infra-review.md §3.4 / E-3);
//   sms-setting.reset.credentials 镜像 D2=A 不绑 ops-admin;其余 4 条绑;76→81 / 54→58。
// WECHAT T2(2026-06-12):新增 4 条(wechat-setting 3 + user.wechat.clear;评审稿
//   docs/archive/reviews/wechat-mini-login-review.md §3.4 / E-22);
//   wechat-setting.reset.credentials 镜像 D2=A 不绑 ops-admin;其余 3 条绑;117→121 / 58→61。
const EXPECTED_RBAC_PERMISSIONS = RBAC_SEED_CATALOG.permissions.bootstrap;
const EXPECTED_RBAC_PERMISSION_CODES = EXPECTED_RBAC_PERMISSIONS.map(
  (permission) => permission.code,
);
const EXPECTED_PERMISSION_COUNT = EXPECTED_RBAC_PERMISSION_CODES.length;
const OPS_ADMIN_ROLE_SEED = RBAC_SEED_CATALOG.roles.opsAdmin;
const EXPECTED_OPS_ADMIN_ROLE_PERMISSION_COUNT = OPS_ADMIN_ROLE_SEED.permissionCodes.length;
const EXPECTED_OPS_ADMIN_BOUND_CODES = OPS_ADMIN_ROLE_SEED.permissionCodes;
const EXPECTED_OPS_ADMIN_EXCLUDED_CODES =
  RBAC_SEED_CATALOG.contract.opsAdminExcludedPermissionCodes;
const EXPECTED_RBAC_ONLY_COUNT = EXPECTED_RBAC_PERMISSIONS.filter(
  (permission) => permission.module === 'rbac',
).length;
const ACTIVITY_RESPONSIBILITY_ROLE_SEEDS = Object.freeze([
  ...RBAC_SEED_CATALOG.roles.activityResponsibility,
  RBAC_SEED_CATALOG.roles.attendanceFinalReviewer,
]);
const OWNER_TIME_CODES = [
  'activity.time-allocation.recognize',
  'activity.time-settlement.prepare',
  'activity.time-settlement.read',
];

describe('prisma/seed.ts — RBAC bootstrap', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDb(app);
  });

  // ⚠️ 标题里不再写死总数 —— 两个期望值都从 EXPECTED_RBAC_PERMISSION_CODES 派生
  // (`EXPECTED_PERMISSION_COUNT` = 清单长度;ops-admin = 长度 − 6 把不绑的码)。
  // 此前标题写死的「101 条 / 96 条」早已与真实值脱钩,读起来像断言其实是死字符串;
  // 企业微信 T2 又 +4,与其把错的数字改成另一个会再次过期的数字,不如让标题只讲结构。
  it('空 db + 合法 env → 全量 permission(rbac / PR-2A / PR-2B / PR-3B / PR-4B / SMS / WECHAT / WECOM / REALNAME / AUTHZ / ANNOUNCEMENT-IMPORT / META / MEMBER-ACCOUNT)+ ops-admin role + role-permission(**6 把**不绑:4+1 既有 + WECOM T2 的 wecom-setting.reset.credentials;D1=A user.update.role 亦不绑;D2=B audit-log.read.entry 整条绑)+ 强校验通过', async () => {
    const result = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-su',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
    });
    expect(result.code).toBe(0);
    // 验真实 seed 子进程的写入结果，避免仅靠源码中的数组判定字典已经初始化。
    const registry = parseRegistry(readFileSync(resolve(DICT_REGISTRY_PATH), 'utf8'));
    expect(registry.defects).toEqual([]);
    const stored = await prisma.dictType.findMany({
      select: { code: true, label: true, items: { select: { code: true, label: true } } },
    });
    expect(stored).toHaveLength(registry.sections.size);
    const dictCodes = stored.map((row) => row.code);
    expect(dictCodes.sort()).toEqual([...registry.sections.keys()].sort());
    for (const { code, label, items } of stored) {
      const section = registry.sections.get(code);
      if (!section) throw new Error('Unregistered dictionary: ' + code);
      expect({ code, label }).toEqual({ code, label: section.label });
      expect(items).toHaveLength(section.items.length);
      expect(items).toEqual(expect.arrayContaining([...section.items]));
    }
    const freshAttendance = await prisma.dictType.findMany({
      where: { code: { in: ['attendance_role', 'attendance_sheet_status', 'attendance_status'] } },
      select: {
        code: true,
        items: { orderBy: { sortOrder: 'asc' }, select: { code: true } },
      },
    });
    expect(freshAttendance).toEqual([
      {
        code: 'attendance_role',
        items: [
          { code: 'member' },
          { code: 'instructor' },
          { code: 'assistant' },
          { code: 'coach' },
          { code: 'front_command' },
          { code: 'back_command' },
          { code: 'info' },
        ],
      },
    ]);
    expect(RBAC_SEED_CATALOG.permissions.rbac).toEqual(RBAC_PERMISSION_SEED);
    expect(RBAC_SEED_CATALOG.contract.reservedSuperAdminOnlyPermissionCodes).toEqual(
      RESERVED_SUPER_ADMIN_ONLY_PERMISSION_CODES,
    );

    // 1. 97 条 permission 全部存在(14 rbac.* + 44 PR-2A + 15 PR-2B + 7 PR-3B + 1 PR-4B + 5 SMS + 4 WECHAT + 3 REALNAME + 1 AUTHZ + 2 ANNOUNCEMENT-IMPORT + 1 META;
    //    含 4 把 reset.credentials + user.update.role)
    const perms = await prisma.permission.findMany({
      where: { code: { in: [...EXPECTED_RBAC_PERMISSION_CODES] } },
      select: { code: true, module: true, resourceType: true },
    });
    expect(perms).toHaveLength(EXPECTED_PERMISSION_COUNT);
    const codes = perms.map((p) => p.code).sort();
    expect(codes).toEqual([...EXPECTED_RBAC_PERMISSION_CODES].sort());

    // module 分布:14 rbac + 32 PR-2A + 15 PR-2B + 7 PR-3B + 1 PR-4B
    const rbacOnly = perms.filter((p) => p.module === 'rbac');
    expect(rbacOnly).toHaveLength(EXPECTED_RBAC_ONLY_COUNT);
    // PR-2A 6 module 至少各 1 条(终态 scoped-authz PR3 新增 position / position-rule)
    expect(perms.some((p) => p.module === 'dict')).toBe(true);
    expect(perms.some((p) => p.module === 'org')).toBe(true);
    expect(perms.some((p) => p.module === 'member-department')).toBe(false);
    expect(perms.some((p) => p.module === 'membership')).toBe(true);
    expect(perms.some((p) => p.module === 'contribution')).toBe(true);
    expect(perms.some((p) => p.module === 'position')).toBe(true);
    expect(perms.some((p) => p.module === 'position-rule')).toBe(true);
    // 终态 scoped-authz PR4 新增 position-assignment
    expect(perms.some((p) => p.module === 'position-assignment')).toBe(true);
    // 终态 scoped-authz PR11 新增 announcement-import
    expect(perms.some((p) => p.module === 'announcement-import')).toBe(true);
    // F1「A 组」新增 meta(admin-api-fe-integration-roadmap.md §4 A7)
    expect(perms.some((p) => p.module === 'meta')).toBe(true);
    // PR-2B 2 module 至少各 1 条
    expect(perms.some((p) => p.module === 'attachment-config')).toBe(true);
    expect(perms.some((p) => p.module === 'storage-setting')).toBe(true);
    // PR-3B 1 module 至少 1 条
    expect(perms.some((p) => p.module === 'user')).toBe(true);
    // PR-4B 1 module 至少 1 条
    expect(perms.some((p) => p.module === 'audit-log')).toBe(true);
    // seed upsert 的全部“ops-admin 不绑”码仍必须作为 Permission 存在。
    for (const code of EXPECTED_OPS_ADMIN_EXCLUDED_CODES) {
      expect(codes).toContain(code);
    }
    // PR-4B D2=B:audit-log.read.entry 整条绑 ops-admin(下方反向断言验证)
    expect(codes).toContain('audit-log.read.entry');

    // 2. ops-admin role 存在
    const opsAdmin = await prisma.rbacRole.findUnique({
      where: { code: OPS_ADMIN_ROLE_SEED.code },
      select: { id: true, displayName: true, deletedAt: true },
    });
    expect(opsAdmin).not.toBeNull();
    expect(opsAdmin!.deletedAt).toBeNull();
    expect(opsAdmin!.displayName).toBe('运营管理员');

    // 3. ops-admin 绑定 92 条 role-permission(14 rbac.* + 44 PR-2A + 14 PR-2B + 6 PR-3B + 1 PR-4B + 4 SMS + 3 WECHAT + 2 REALNAME + 1 AUTHZ + 2 ANNOUNCEMENT-IMPORT + 1 META;
    //    沿 PR-2 D1=A 全绑 + PR-2 D2=A 凭证 reset 不绑 + PR-3 D1=A user.update.role 不绑 +
    //    PR-3 D2=B user.reset.password 绑 + PR-3 D3=A 其余 5 条 user.* 全绑 +
    //    PR-4 D2=B audit-log.read.entry 整条绑;PR11 announcement-import 2 码整条绑;
    //    F1「A 组」meta.resolve.label 整条绑;详见 §6.2)
    const rolePerms = await prisma.rolePermission.findMany({
      where: { roleId: opsAdmin!.id },
      select: { permission: { select: { code: true } } },
    });
    expect(rolePerms).toHaveLength(EXPECTED_OPS_ADMIN_ROLE_PERMISSION_COUNT);
    const boundCodes = rolePerms.map((rp) => rp.permission.code).sort();
    expect(boundCodes).toEqual([...EXPECTED_OPS_ADMIN_BOUND_CODES].sort());
    // 声明为“ops-admin 不绑”的全部码都不能出现在 RolePermission。
    for (const code of EXPECTED_OPS_ADMIN_EXCLUDED_CODES) {
      expect(boundCodes).not.toContain(code);
    }
    // PR-4 D2=B 正向断言:audit-log.read.entry **在** ops-admin RolePermission 中
    expect(boundCodes).toContain('audit-log.read.entry');

    // 4. 至少 1 个当前有效且 endedAt=null 的 global USER RoleBinding 持有 ops-admin；
    //    holder User 同时必须 ACTIVE + 未软删。
    const holderNow = new Date();
    const opsAdminBindings = await prisma.roleBinding.findMany({
      where: {
        role: { code: OPS_ADMIN_ROLE_SEED.code, deletedAt: null },
        principalType: 'USER',
        scopeType: 'GLOBAL',
        status: 'ACTIVE',
        deletedAt: null,
        startedAt: { lte: holderNow },
        OR: [{ endedAt: null }, { endedAt: { gte: holderNow } }],
      },
      select: { principalId: true, endedAt: true },
    });
    const activeHolderIds = new Set(
      (
        await prisma.user.findMany({
          where: {
            id: { in: opsAdminBindings.flatMap((binding) => binding.principalId ?? []) },
            status: UserStatus.ACTIVE,
            deletedAt: null,
          },
          select: { id: true },
        })
      ).map((user) => user.id),
    );
    expect(
      opsAdminBindings.filter(
        (binding) =>
          binding.principalId !== null &&
          activeHolderIds.has(binding.principalId) &&
          binding.endedAt === null,
      ),
    ).not.toHaveLength(0);
  });

  // F1(#399)漂移哨兵:RESERVED_SUPER_ADMIN_ONLY_PERMISSION_CODES(role-permission.assign
  // 分级闸的单一事实来源)必须与 seed「不绑」矩阵一致 —— 每条保留码都(a)存在为 Permission、
  // (b)未绑 ops-admin、(c)未绑 biz-admin。seed 重命名/改绑任一保留码而未同步常量,本测试即红。
  it('F1 漂移哨兵:7 保留码均存在为 Permission 且未绑 ops-admin / biz-admin', async () => {
    const result = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-f1',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
    });
    expect(result.code).toBe(0);

    const reserved = [...RESERVED_SUPER_ADMIN_ONLY_PERMISSION_CODES];

    // (a) 每条保留码都存在为 Permission(重命名即此处缺项 → 红)
    const perms = await prisma.permission.findMany({
      where: { code: { in: reserved } },
      select: { code: true },
    });
    expect(new Set(perms.map((p) => p.code))).toEqual(new Set(reserved));

    // (b) + (c) 任一保留码都不在 ops-admin / biz-admin 的 RolePermission 绑定中
    const bindings = await prisma.rolePermission.findMany({
      where: {
        role: {
          code: {
            in: [OPS_ADMIN_ROLE_SEED.code, RBAC_SEED_CATALOG.roles.bizAdmin.code],
          },
        },
        permission: { code: { in: reserved } },
      },
      select: { role: { select: { code: true } }, permission: { select: { code: true } } },
    });
    expect(bindings).toEqual([]);
  });

  it('活动责任闭环漂移哨兵:15 个 protected 角色、7 组固定码集与 3 个 system-managed 角色均精确落地', async () => {
    const result = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-protected',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
    });
    expect(result.code).toBe(0);

    const roles = await prisma.rbacRole.findMany({
      where: { code: { in: [...PROTECTED_ROLE_CODES] } },
      select: { code: true, deletedAt: true },
    });
    expect(new Set(roles.map((role) => role.code))).toEqual(new Set(PROTECTED_ROLE_CODES));
    expect(roles.every((role) => role.deletedAt === null)).toBe(true);

    const workflowRoles = await prisma.rbacRole.findMany({
      where: { code: { in: ACTIVITY_RESPONSIBILITY_ROLE_SEEDS.map((role) => role.code) } },
      select: {
        id: true,
        code: true,
        rolePermissions: { select: { permission: { select: { code: true } } } },
      },
    });
    expect(workflowRoles).toHaveLength(ACTIVITY_RESPONSIBILITY_ROLE_SEEDS.length);
    for (const role of workflowRoles) {
      const expected = ACTIVITY_RESPONSIBILITY_ROLE_SEEDS.find(
        (seedRole) => seedRole.code === role.code,
      );
      expect(expected).toBeDefined();
      expect(role.rolePermissions.map((item) => item.permission.code).sort()).toEqual(
        [...expected!.permissionCodes].sort(),
      );
    }

    const seededSystemManagedRoleCodes = ACTIVITY_RESPONSIBILITY_ROLE_SEEDS.map(
      (role) => role.code,
    ).filter((code) => (SYSTEM_MANAGED_ROLE_CODES as readonly string[]).includes(code));
    expect(new Set(SYSTEM_MANAGED_ROLE_CODES)).toEqual(new Set(seededSystemManagedRoleCodes));
    expect(
      await prisma.roleBinding.count({
        where: { role: { code: { in: [...SYSTEM_MANAGED_ROLE_CODES] } } },
      }),
    ).toBe(0);
    // 只有发布审核员可按职务赋权。结算两审和系统托管角色仍禁止职务映射。
    const reviewerPolicies = await prisma.organizationPositionRolePolicy.findMany({
      where: {
        role: {
          code: {
            in: [
              ...ACTIVITY_RESPONSIBILITY_ROLE_SEEDS.filter((role) =>
                role.code.endsWith('reviewer'),
              ).map((role) => role.code),
              ...SYSTEM_MANAGED_ROLE_CODES,
            ],
          },
        },
      },
      select: {
        position: { select: { code: true } },
        role: { select: { code: true } },
        scopeMode: true,
        status: true,
        conditionJson: true,
        deletedAt: true,
      },
      orderBy: { position: { code: 'asc' } },
    });
    expect(reviewerPolicies).toEqual(
      ['dept-deputy', 'dept-leader', 'team-leader', 'vice-captain'].map((code) => ({
        position: { code },
        role: { code: 'activity-publish-reviewer' },
        scopeMode: 'TREE',
        status: 'ACTIVE',
        conditionJson: null,
        deletedAt: null,
      })),
    );
  });

  it('fallback 路径:RBAC_INITIAL_OPS_ADMIN_USER_ID 留空 → 绑到 SUPER_ADMIN(本 seed 刚创建的)', async () => {
    const result = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-fallback',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('source=SUPER_ADMIN fallback');

    const su = await prisma.user.findUniqueOrThrow({
      where: { username: 'rbac-seed-fallback' },
      select: { id: true },
    });
    const opsAdmin = await prisma.rbacRole.findUniqueOrThrow({
      where: { code: OPS_ADMIN_ROLE_SEED.code },
      select: { id: true },
    });
    // 终态 scoped-authz PR6:bootstrap 授予现写 global RoleBinding(判权唯一读源;旧 UserRole 表已 DROP)。
    const binding = await prisma.roleBinding.findFirst({
      where: {
        principalType: 'USER',
        principalId: su.id,
        roleId: opsAdmin.id,
        scopeType: 'GLOBAL',
        status: 'ACTIVE',
        deletedAt: null,
      },
    });
    expect(binding).not.toBeNull();
  });

  it('env 路径:RBAC_INITIAL_OPS_ADMIN_USER_ID 指定已有 user → 绑到该 user 而非 SUPER_ADMIN', async () => {
    // 先用 fallback 路径建出 SUPER_ADMIN + ops-admin role
    const first = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-env-su',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
    });
    expect(first.code).toBe(0);

    // 再造一个普通 user 作为 env 指定目标
    const target = await prisma.user.create({
      data: {
        username: 'rbac-seed-env-target',
        passwordHash: '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy',
        role: Role.USER,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });

    // 清掉已有的 ops-admin 绑定(避免和 fallback 创建的混淆),仅观察 env 路径效果
    // 终态 scoped-authz PR6:判权授予现写 global RoleBinding,故清 role_bindings。
    await prisma.roleBinding.deleteMany({});

    const second = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-env-su',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: target.id,
    });
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('source=env RBAC_INITIAL_OPS_ADMIN_USER_ID');

    const opsAdmin = await prisma.rbacRole.findUniqueOrThrow({
      where: { code: OPS_ADMIN_ROLE_SEED.code },
      select: { id: true },
    });
    // 终态 scoped-authz PR6:env 指定目标现绑 global RoleBinding。
    const binding = await prisma.roleBinding.findFirst({
      where: {
        principalType: 'USER',
        principalId: target.id,
        roleId: opsAdmin.id,
        scopeType: 'GLOBAL',
        status: 'ACTIVE',
        deletedAt: null,
      },
    });
    expect(binding).not.toBeNull();
  });

  it('env 指定不存在的 userId → seed 失败 throw,exit ≠ 0', async () => {
    // 先用 fallback 路径建 SUPER_ADMIN(否则 SUPER_ADMIN 校验先失败,无法触达 RBAC 路径)
    // 但这次仅是为了触发 env 校验失败 — SUPER_ADMIN 已存在不影响 RBAC env 校验路径
    const result = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-bad-env',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: 'nonexistent000000000000000000',
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr.toLowerCase()).toMatch(/rbac_initial_ops_admin_user_id|bootstrap/);
  });

  it.each([
    {
      label: 'future',
      mutation: () => ({ startedAt: new Date(Date.now() + 60 * 60_000) }),
      expectedCounts: 'currentEffectiveOpsAdminCount=0,currentPermanentOpsAdminCount=0',
    },
    {
      label: 'expired',
      mutation: () => ({
        startedAt: new Date(Date.now() - 2 * 60 * 60_000),
        endedAt: new Date(Date.now() - 60 * 60_000),
      }),
      expectedCounts: 'currentEffectiveOpsAdminCount=0,currentPermanentOpsAdminCount=0',
    },
    {
      label: 'temporary-only',
      mutation: () => ({ endedAt: new Date(Date.now() + 60 * 60_000) }),
      expectedCounts: 'currentEffectiveOpsAdminCount=1,currentPermanentOpsAdminCount=0',
    },
  ])(
    '已有唯一 bootstrap binding 变为 $label 时 seed fail-closed 且不改写任期',
    async ({ mutation, expectedCounts }) => {
      const env = {
        APP_ENV: 'test',
        SUPER_ADMIN_USERNAME: 'rbac-seed-invalid-term',
        SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
        SUPER_ADMIN_EMAIL: '',
        RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
      };
      expect(runSeed(env).code).toBe(0);

      const opsAdmin = await prisma.rbacRole.findUniqueOrThrow({
        where: { code: OPS_ADMIN_ROLE_SEED.code },
        select: { id: true },
      });
      const binding = await prisma.roleBinding.findFirstOrThrow({
        where: {
          roleId: opsAdmin.id,
          principalType: 'USER',
          scopeType: 'GLOBAL',
          status: 'ACTIVE',
          deletedAt: null,
        },
        select: { id: true },
      });
      await prisma.roleBinding.update({
        where: { id: binding.id },
        data: mutation(),
      });
      const beforeRetry = await prisma.roleBinding.findUniqueOrThrow({
        where: { id: binding.id },
        select: { id: true, startedAt: true, endedAt: true, status: true, deletedAt: true },
      });

      const retry = runSeed(env);
      expect(retry.code).not.toBe(0);
      expect(retry.stderr).toContain(expectedCounts);
      expect(
        await prisma.roleBinding.findUniqueOrThrow({
          where: { id: binding.id },
          select: { id: true, startedAt: true, endedAt: true, status: true, deletedAt: true },
        }),
      ).toEqual(beforeRetry);
    },
  );

  it('幂等补齐旧活动负责人的分类时长权限，重跑不改变映射、数量与 global RoleBinding 任期', async () => {
    // 旧库已有负责人和提交权限。重跑 seed 应沿用原角色及映射，不需要重新投影。
    const owner = await prisma.rbacRole.create({
      data: {
        code: 'activity-owner',
        displayName: '活动负责人',
        rolePermissions: {
          create: {
            permission: {
              create: {
                code: 'activity.settlement-submit.record',
                module: 'activity',
                action: 'settlement-submit',
                resourceType: 'record',
              },
            },
          },
        },
      },
      include: { rolePermissions: true },
    });
    const timeGrants = () =>
      prisma.rolePermission.findMany({
        where: { permission: { code: { in: OWNER_TIME_CODES } } },
        select: { id: true, roleId: true, permission: { select: { code: true } } },
        orderBy: { permission: { code: 'asc' } },
      });
    expect(await timeGrants()).toEqual([]);

    // 第一次
    const first = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-idem',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
    });
    expect(first.code).toBe(0);
    const grants = await timeGrants();
    expect(grants).toEqual(
      OWNER_TIME_CODES.map((code) => ({
        id: expect.any(String),
        roleId: owner.id,
        permission: { code },
      })),
    );

    const opsAdminAfter1 = await prisma.rbacRole.findUniqueOrThrow({
      where: { code: OPS_ADMIN_ROLE_SEED.code },
      select: { id: true, createdAt: true },
    });
    const permCountAfter1 = await prisma.permission.count();
    const rolePermCountAfter1 = await prisma.rolePermission.count({
      where: { roleId: opsAdminAfter1.id },
    });
    const bindingCountAfter1 = await prisma.roleBinding.count({
      where: { roleId: opsAdminAfter1.id, principalType: 'USER', scopeType: 'GLOBAL' },
    });
    const bindingsAfter1 = await prisma.roleBinding.findMany({
      where: { roleId: opsAdminAfter1.id, principalType: 'USER', scopeType: 'GLOBAL' },
      orderBy: { id: 'asc' },
      select: { id: true, startedAt: true, endedAt: true, status: true, deletedAt: true },
    });

    // 第二次:相同 env,seed 应全部 no-op
    const second = runSeed({
      APP_ENV: 'test',
      SUPER_ADMIN_USERNAME: 'rbac-seed-idem',
      SUPER_ADMIN_PASSWORD: 'Passw0rd1!',
      SUPER_ADMIN_EMAIL: '',
      RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
    });
    expect(second.code).toBe(0);
    expect(await timeGrants()).toEqual(grants);
    expect(
      await prisma.rolePermission.findUnique({ where: { id: owner.rolePermissions[0].id } }),
    ).toEqual(owner.rolePermissions[0]);

    const opsAdminAfter2 = await prisma.rbacRole.findUniqueOrThrow({
      where: { code: OPS_ADMIN_ROLE_SEED.code },
      select: { id: true, createdAt: true },
    });
    expect(opsAdminAfter2.id).toBe(opsAdminAfter1.id);
    // createdAt 不变 = 第二次走 update: {} 没有重建
    expect(opsAdminAfter2.createdAt.toISOString()).toBe(opsAdminAfter1.createdAt.toISOString());

    expect(await prisma.permission.count()).toBe(permCountAfter1);
    expect(await prisma.rolePermission.count({ where: { roleId: opsAdminAfter1.id } })).toBe(
      rolePermCountAfter1,
    );
    expect(
      await prisma.roleBinding.count({
        where: { roleId: opsAdminAfter1.id, principalType: 'USER', scopeType: 'GLOBAL' },
      }),
    ).toBe(bindingCountAfter1);
    expect(
      await prisma.roleBinding.findMany({
        where: { roleId: opsAdminAfter1.id, principalType: 'USER', scopeType: 'GLOBAL' },
        orderBy: { id: 'asc' },
        select: { id: true, startedAt: true, endedAt: true, status: true, deletedAt: true },
      }),
    ).toEqual(bindingsAfter1);
  });
});
