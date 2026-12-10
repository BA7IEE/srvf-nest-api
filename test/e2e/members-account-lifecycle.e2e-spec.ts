import type { INestApplication } from '@nestjs/common';
import { MemberStatus, Role, UserStatus } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { grantOpsAdminToUser, seedRbacPermissionsAndOpsAdmin } from '../fixtures/rbac.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// 队员账号闭环 v2(完整生命周期,2026-07-07;goal「队员账号闭环 v2(完整生命周期)」;
// 冻结评审稿 docs/archive/reviews/member-account-loop-v2-review.md)e2e。
//
// RBAC:member.grant.account / member.bind.account 不在共享 rbac.fixture(其 count 被 rbac
// 元 e2e 依赖);沿 members-account-grant.e2e-spec.ts 先例,本 spec 在 beforeAll 内联 seed
// 两码 + 绑 ops-admin,不改共享 fixture。user.update.status 已在共享 fixture 56 码内。
//
// 覆盖:
// - 绑定既有悬空账号(权限边界 / member 状态 / 目标账号状态 + 成功)
// - 既有普通账号可按原权限绑定；只有超管可绑定超管，ADMIN 目标和非 ACTIVE 目标继续拒绝。
//   关联 ADMIN/SUPER_ADMIN 的队员账号启停和重开仍拒绝(MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE)。
// - 解绑(只断链,账号回悬空 ACTIVE,不停用不软删)
// - 解绑后再开号(队员账号闭环 v2 收尾修复,2026-07-08):computeNextUsername 改探测式,
//   修复"悬空账号仍占 username → 误撞 USERNAME_ALREADY_EXISTS"边角;全链验证新号可登录
// - 退号重开(单事务原子;username 代际后缀;phone 结构性冲突固化为有意行为)
// - 队员面启停账号(禁自我操作;禁用联动撤销 refresh token;同事务结构化 audit)
// - 完整生命周期链:开号 → 解绑 → 绑定回 → 退号重开 → 启停,全程两面回显正确翻转
// - auth 既有 e2e zero-touch(本文件未修改任何既有 auth spec)

const MEMBER_ACCOUNT_CODES = ['member.grant.account', 'member.bind.account'] as const;
const LOGIN_SMS_FIXED_CODE = '888888'; // DEV_STUB 固定验证码(沿 auth-login-sms.e2e-spec.ts 范式)

async function seedMemberAccountCodesAndBind(
  prisma: PrismaService,
  opsAdminRoleId: string,
): Promise<void> {
  for (const code of MEMBER_ACCOUNT_CODES) {
    const [module, action, resourceType] = code.split('.');
    await prisma.permission.upsert({
      where: { code },
      update: {},
      create: { code, module, action, resourceType },
    });
  }
  const perms = await prisma.permission.findMany({
    where: { code: { in: [...MEMBER_ACCOUNT_CODES] } },
    select: { id: true },
  });
  await prisma.rolePermission.createMany({
    data: perms.map((p) => ({ roleId: opsAdminRoleId, permissionId: p.id })),
    skipDuplicates: true,
  });
}

describe('队员账号闭环 v2:完整生命周期(bind/unbind/reopen/status)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let superAdminAuth: string;
  let opsAdminAuth: string;
  let opsAdminRoleId: string;
  let userAuth: string;

  let memberSeq = 0;
  async function newMember(
    status: MemberStatus = MemberStatus.ACTIVE,
  ): Promise<{ id: string; memberNo: string }> {
    memberSeq += 1;
    const memberNo = `mal-e2e-${memberSeq}`;
    return prisma.member.create({
      data: { memberNo, ...memberIdentityData(`MAL-${memberSeq}`), status },
      select: { id: true, memberNo: true },
    });
  }

  let danglingSeq = 0;
  async function newDanglingUser(): Promise<{ id: string; username: string }> {
    danglingSeq += 1;
    const username = `mal-dangling-${danglingSeq}`;
    const user = await createTestUser(app, { username });
    return { id: user.id, username: user.username };
  }

  // 第三轮 review 护栏收口:构造指定 role/status 的悬空账号,验证 bind 目标校验(F&A-1/A-4)。
  async function newDanglingUserAs(
    role: Role,
    status: UserStatus = UserStatus.ACTIVE,
  ): Promise<{ id: string; username: string }> {
    danglingSeq += 1;
    const username = `mal-dangling-${danglingSeq}`;
    const user = await createTestUser(app, { username, role, status });
    return { id: user.id, username: user.username };
  }

  function grant(memberId: string, phone: unknown, auth?: string): Promise<request.Response> {
    const req = request(httpServer(app)).post(`/api/admin/v1/members/${memberId}/account`);
    if (auth !== undefined) req.set('Authorization', auth);
    return req.send({ phone });
  }

  function bind(memberId: string, userId: unknown, auth?: string): Promise<request.Response> {
    const req = request(httpServer(app)).post(`/api/admin/v1/members/${memberId}/account/bind`);
    if (auth !== undefined) req.set('Authorization', auth);
    return req.send({ userId });
  }

  function unbind(memberId: string, auth?: string): Promise<request.Response> {
    const req = request(httpServer(app)).post(`/api/admin/v1/members/${memberId}/account/unbind`);
    if (auth !== undefined) req.set('Authorization', auth);
    return req.send({});
  }

  function reopen(memberId: string, phone: unknown, auth?: string): Promise<request.Response> {
    const req = request(httpServer(app)).post(`/api/admin/v1/members/${memberId}/account/reopen`);
    if (auth !== undefined) req.set('Authorization', auth);
    return req.send({ phone });
  }

  function setStatus(memberId: string, status: unknown, auth?: string): Promise<request.Response> {
    const req = request(httpServer(app)).patch(`/api/admin/v1/members/${memberId}/account/status`);
    if (auth !== undefined) req.set('Authorization', auth);
    return req.send({ status });
  }

  function getMember(memberId: string, auth: string): Promise<request.Response> {
    return request(httpServer(app))
      .get(`/api/admin/v1/members/${memberId}`)
      .set('Authorization', auth);
  }

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    await prisma.smsSettings.create({ data: { providerType: 'DEV_STUB', enabled: true } });

    await createTestUser(app, { username: 'mal-su', role: Role.SUPER_ADMIN });
    const opsAdmin = await createTestUser(app, { username: 'mal-ops', role: Role.ADMIN });
    await createTestUser(app, { username: 'mal-user', role: Role.USER });

    superAdminAuth = (await loginAs(app, 'mal-su')).authHeader;
    opsAdminAuth = (await loginAs(app, 'mal-ops')).authHeader;
    userAuth = (await loginAs(app, 'mal-user')).authHeader;

    const rbacSeed = await seedRbacPermissionsAndOpsAdmin(app);
    opsAdminRoleId = rbacSeed.opsAdminRoleId;
    await seedMemberAccountCodesAndBind(prisma, opsAdminRoleId);
    await grantOpsAdminToUser(app, opsAdmin.id, opsAdminRoleId);
  });

  afterAll(async () => {
    await app.close();
  });

  // ============ bind:权限边界 + 校验顺序 ============

  describe('bind:权限边界 + 校验顺序', () => {
    it('未登录 → 401', async () => {
      const member = await newMember();
      const target = await newDanglingUser();
      expectBizError(await bind(member.id, target.id), BizCode.UNAUTHORIZED);
    });

    it('USER → 30100 RBAC_FORBIDDEN', async () => {
      const member = await newMember();
      const target = await newDanglingUser();
      expectBizError(await bind(member.id, target.id, userAuth), BizCode.RBAC_FORBIDDEN);
    });

    it('member 不存在 → MEMBER_NOT_FOUND', async () => {
      const target = await newDanglingUser();
      expectBizError(
        await bind('cl0000000000000000nonexist', target.id, opsAdminAuth),
        BizCode.MEMBER_NOT_FOUND,
      );
    });

    it('member 非 ACTIVE → MEMBER_INACTIVE', async () => {
      const member = await newMember(MemberStatus.INACTIVE);
      const target = await newDanglingUser();
      expectBizError(await bind(member.id, target.id, opsAdminAuth), BizCode.MEMBER_INACTIVE);
    });

    it('本队员已有 live 账号 → MEMBER_HAS_LINKED_USER', async () => {
      const member = await newMember();
      expect((await grant(member.id, '13900002001', opsAdminAuth)).status).toBe(201);
      const target = await newDanglingUser();
      expectBizError(
        await bind(member.id, target.id, opsAdminAuth),
        BizCode.MEMBER_HAS_LINKED_USER,
      );
    });

    it('目标 userId 不存在 → USER_NOT_FOUND', async () => {
      const member = await newMember();
      expectBizError(
        await bind(member.id, 'cl0000000000000000nonexist', opsAdminAuth),
        BizCode.USER_NOT_FOUND,
      );
    });

    it('目标 userId 已软删 → USER_NOT_FOUND', async () => {
      const member = await newMember();
      const target = await newDanglingUser();
      await prisma.user.update({
        where: { id: target.id },
        data: { deletedAt: new Date() },
      });
      expectBizError(await bind(member.id, target.id, opsAdminAuth), BizCode.USER_NOT_FOUND);
    });

    it('目标账号已绑定其他队员 → MEMBER_ACCOUNT_TARGET_ALREADY_LINKED', async () => {
      const otherMember = await newMember();
      const granted = await grant(otherMember.id, '13900002002', opsAdminAuth);
      expect(granted.status).toBe(201);
      const member = await newMember();
      expectBizError(
        await bind(member.id, granted.body.data.userId, opsAdminAuth),
        BizCode.MEMBER_ACCOUNT_TARGET_ALREADY_LINKED,
      );
    });

    it('普通管理员和超管都不能绑定 ADMIN 目标', async () => {
      const member = await newMember();
      const admin = await newDanglingUserAs(Role.ADMIN);
      expectBizError(
        await bind(member.id, admin.id, opsAdminAuth),
        BizCode.MEMBER_ACCOUNT_TARGET_ROLE_NOT_ALLOWED,
      );
      expectBizError(
        await bind(member.id, admin.id, superAdminAuth),
        BizCode.MEMBER_ACCOUNT_TARGET_ROLE_NOT_ALLOWED,
      );
    });

    it('普通管理员不能绑定 SUPER_ADMIN 目标', async () => {
      const member = await newMember();
      const su = await newDanglingUserAs(Role.SUPER_ADMIN);
      expectBizError(
        await bind(member.id, su.id, opsAdminAuth),
        BizCode.MEMBER_ACCOUNT_TARGET_ROLE_NOT_ALLOWED,
      );
      const untouched = await prisma.user.findUniqueOrThrow({ where: { id: su.id } });
      expect(untouched.memberId).toBeNull();
    });

    it('超管能从现有账号选择器找到并绑定自己的账号，队员端读取绑定身份', async () => {
      const member = await newMember();
      const target = await newDanglingUserAs(Role.SUPER_ADMIN);
      const { authHeader } = await loginAs(app, target.username);
      const before = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });

      const options = await request(httpServer(app))
        .get('/api/admin/v1/users/options')
        .query({ q: target.username })
        .set('Authorization', authHeader);
      expect(options.status).toBe(200);
      expect(options.body.data.items).toContainEqual(expect.objectContaining({ id: target.id }));

      const binding = await bind(member.id, target.id, authHeader);
      expect(binding.status).toBe(200);
      expect(binding.body.data).toMatchObject({
        hasAccount: true,
        userId: target.id,
        accountStatus: UserStatus.ACTIVE,
      });

      const updated = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(updated).toMatchObject({
        memberId: member.id,
        username: target.username,
        role: Role.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      });
      expect(updated.passwordHash === before.passwordHash).toBe(true);
      const me = await request(httpServer(app))
        .get('/api/app/v1/me')
        .set('Authorization', authHeader);
      expect(me.status).toBe(200);
      expect(me.body.data).toMatchObject({ memberId: member.id, canUseApp: true });
    });

    it('目标账号是 DISABLED 的 USER(悬空)→ MEMBER_ACCOUNT_TARGET_NOT_ACTIVE(A-4)', async () => {
      const member = await newMember();
      const disabled = await newDanglingUserAs(Role.USER, UserStatus.DISABLED);
      expectBizError(
        await bind(member.id, disabled.id, opsAdminAuth),
        BizCode.MEMBER_ACCOUNT_TARGET_NOT_ACTIVE,
      );
    });

    it('绑定成功:账号保留原用户名/密码登录方式,memberId 指向队员', async () => {
      const member = await newMember();
      const target = await newDanglingUser();
      const res = await bind(member.id, target.id, opsAdminAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.hasAccount).toBe(true);
      expect(res.body.data.userId).toBe(target.id);

      const updated = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(updated.memberId).toBe(member.id);
      expect(updated.username).toBe(target.username); // 未改 username
    });
  });

  // ============ unbind:权限边界 + 校验顺序 ============

  describe('unbind:权限边界 + 校验顺序', () => {
    it('未登录 → 401', async () => {
      const member = await newMember();
      expectBizError(await unbind(member.id), BizCode.UNAUTHORIZED);
    });

    it('USER → 30100 RBAC_FORBIDDEN', async () => {
      const member = await newMember();
      expectBizError(await unbind(member.id, userAuth), BizCode.RBAC_FORBIDDEN);
    });

    it('member 不存在 → MEMBER_NOT_FOUND', async () => {
      expectBizError(
        await unbind('cl0000000000000000nonexist', opsAdminAuth),
        BizCode.MEMBER_NOT_FOUND,
      );
    });

    it('member 无 live 账号 → MEMBER_HAS_NO_LINKED_USER', async () => {
      const member = await newMember();
      expectBizError(await unbind(member.id, opsAdminAuth), BizCode.MEMBER_HAS_NO_LINKED_USER);
    });

    it('解绑成功:账号回悬空 ACTIVE,不停用不软删', async () => {
      const member = await newMember();
      const granted = await grant(member.id, '13900003001', opsAdminAuth);
      expect(granted.status).toBe(201);
      const userId = granted.body.data.userId;

      const res = await unbind(member.id, opsAdminAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.hasAccount).toBe(false);
      expect(res.body.data.accountStatus).toBeNull();
      expect(res.body.data.userId).toBeNull();

      const unbound = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      expect(unbound.memberId).toBeNull();
      expect(unbound.deletedAt).toBeNull();
      expect(unbound.status).toBe(UserStatus.ACTIVE);
    });

    // 队员账号闭环 v2 收尾修复:unbind 只断链不软删,悬空账号仍占用 username=memberNo;
    // computeNextUsername 曾按 count(memberId) 推算代际,断链后 count 归零而误判"从未
    // 开过号"重取裸 memberNo,100% 撞上悬空行(USERNAME_ALREADY_EXISTS)。改探测式后
    // 直接检测 username 是否被占用,不再依赖 memberId,修复此边角。
    it('解绑后再开号(非 reopen):成功且 username 追加代际后缀,新号可用新手机号登录', async () => {
      const member = await newMember();

      const firstGrant = await grant(member.id, '13900006001', opsAdminAuth);
      expect(firstGrant.status).toBe(201);
      expect(firstGrant.body.data.username).toBe(member.memberNo); // 首次仍裸 memberNo
      const firstUserId = firstGrant.body.data.userId;

      const unbound = await unbind(member.id, opsAdminAuth);
      expect(unbound.status).toBe(200);

      // 悬空账号仍占用 username=memberNo(只断链不软删)——修复前的撞车根源。
      const dangling = await prisma.user.findUniqueOrThrow({ where: { id: firstUserId } });
      expect(dangling.memberId).toBeNull();
      expect(dangling.username).toBe(member.memberNo);

      const phone = '13900006002';
      const secondGrant = await grant(member.id, phone, opsAdminAuth);
      expect(secondGrant.status).toBe(201); // 修复前:此处会 400 USERNAME_ALREADY_EXISTS
      expect(secondGrant.body.data.username).toBe(`${member.memberNo}-2`);
      expect(secondGrant.body.data.memberId).toBe(member.id);
      const secondUserId = secondGrant.body.data.userId;
      expect(secondUserId).not.toBe(firstUserId);

      const secondUser = await prisma.user.findUniqueOrThrow({ where: { id: secondUserId } });
      expect(secondUser.deletedAt).toBeNull();
      expect(secondUser.status).toBe(UserStatus.ACTIVE);
      expect(secondUser.memberId).toBe(member.id);

      // 新账号可用新手机号走 login-sms 登录(全链验证新号确实可用,非仅 DB 状态正确)。
      const sendCode = await request(httpServer(app))
        .post('/api/auth/v1/login-sms/send-code')
        .send({ phone });
      expect(sendCode.status).toBe(200);

      const login = await request(httpServer(app))
        .post('/api/auth/v1/login-sms')
        .send({ phone, code: LOGIN_SMS_FIXED_CODE });
      expect(login.status).toBe(200);
      expect(typeof login.body.data.accessToken).toBe('string');
    });
  });

  // ============ reopen:权限边界 + 校验顺序 ============

  describe('reopen:权限边界 + 校验顺序', () => {
    it('未登录 → 401', async () => {
      const member = await newMember();
      expectBizError(await reopen(member.id, '13900004001'), BizCode.UNAUTHORIZED);
    });

    it('USER → 30100 RBAC_FORBIDDEN', async () => {
      const member = await newMember();
      expectBizError(await reopen(member.id, '13900004002', userAuth), BizCode.RBAC_FORBIDDEN);
    });

    it('member 不存在 → MEMBER_NOT_FOUND', async () => {
      expectBizError(
        await reopen('cl0000000000000000nonexist', '13900004003', opsAdminAuth),
        BizCode.MEMBER_NOT_FOUND,
      );
    });

    it('member 非 ACTIVE → MEMBER_INACTIVE', async () => {
      const member = await newMember(MemberStatus.INACTIVE);
      expectBizError(await reopen(member.id, '13900004004', opsAdminAuth), BizCode.MEMBER_INACTIVE);
    });

    it('member 无 live 账号(从未开号)→ MEMBER_HAS_NO_LINKED_USER(应走开号)', async () => {
      const member = await newMember();
      expectBizError(
        await reopen(member.id, '13900004005', opsAdminAuth),
        BizCode.MEMBER_HAS_NO_LINKED_USER,
      );
    });

    it('传入与旧号相同手机号 → PHONE_ALREADY_BOUND(结构性固化为有意行为,非缺陷)', async () => {
      const member = await newMember();
      const phone = '13900004006';
      const granted = await grant(member.id, phone, opsAdminAuth);
      expect(granted.status).toBe(201);
      expectBizError(await reopen(member.id, phone, opsAdminAuth), BizCode.PHONE_ALREADY_BOUND);
    });

    it('重开成功:旧号软删+DISABLED,新号 live 且 username 追加代际后缀(-2)', async () => {
      const member = await newMember();
      const granted = await grant(member.id, '13900004007', opsAdminAuth);
      expect(granted.status).toBe(201);
      expect(granted.body.data.username).toBe(member.memberNo); // 首次仍裸 memberNo
      const oldUserId = granted.body.data.userId;

      const reopened = await reopen(member.id, '13900004008', opsAdminAuth);
      expect(reopened.status).toBe(200);
      expect(reopened.body.data.username).toBe(`${member.memberNo}-2`);
      expect(reopened.body.data.memberId).toBe(member.id);
      expect(reopened.body.data.phone).toBe('13900004008');
      const newUserId = reopened.body.data.userId;
      expect(newUserId).not.toBe(oldUserId);

      const oldUser = await prisma.user.findUniqueOrThrow({ where: { id: oldUserId } });
      expect(oldUser.deletedAt).not.toBeNull();
      expect(oldUser.status).toBe(UserStatus.DISABLED);
      expect(oldUser.memberId).toBe(member.id); // 历史行仍留痕指回该队员

      const newUser = await prisma.user.findUniqueOrThrow({ where: { id: newUserId } });
      expect(newUser.deletedAt).toBeNull();
      expect(newUser.status).toBe(UserStatus.ACTIVE);
      expect(newUser.memberId).toBe(member.id);

      const liveCount = await prisma.user.count({
        where: { memberId: member.id, deletedAt: null },
      });
      expect(liveCount).toBe(1);

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { event: 'member.account-reopened', resourceId: member.id },
      });
      const context = audit.context as {
        extra?: { memberId?: string; oldUserId?: string; newUserId?: string; phone?: string };
      };
      expect(context.extra?.oldUserId).toBe(oldUserId);
      expect(context.extra?.newUserId).toBe(newUserId);
      expect(context.extra?.phone).toBe('139****4008');
      expect(JSON.stringify(audit.context)).not.toContain('13900004008');
    });

    it('连续重开两次:第三代 username 追加 -3', async () => {
      const member = await newMember();
      const g = await grant(member.id, '13900004010', opsAdminAuth);
      expect(g.status).toBe(201);
      const r1 = await reopen(member.id, '13900004011', opsAdminAuth);
      expect(r1.status).toBe(200);
      expect(r1.body.data.username).toBe(`${member.memberNo}-2`);
      const r2 = await reopen(member.id, '13900004012', opsAdminAuth);
      expect(r2.status).toBe(200);
      expect(r2.body.data.username).toBe(`${member.memberNo}-3`);

      const liveCount = await prisma.user.count({
        where: { memberId: member.id, deletedAt: null },
      });
      expect(liveCount).toBe(1);
    });
  });

  // ============ status:权限边界 + 校验顺序 + 副作用 ============

  describe('status:权限边界 + 校验顺序 + 副作用', () => {
    it('未登录 → 401', async () => {
      const member = await newMember();
      expectBizError(await setStatus(member.id, UserStatus.DISABLED), BizCode.UNAUTHORIZED);
    });

    it('USER → 30100 RBAC_FORBIDDEN', async () => {
      const member = await newMember();
      expectBizError(
        await setStatus(member.id, UserStatus.DISABLED, userAuth),
        BizCode.RBAC_FORBIDDEN,
      );
    });

    it('member 不存在 → MEMBER_NOT_FOUND', async () => {
      expectBizError(
        await setStatus('cl0000000000000000nonexist', UserStatus.DISABLED, opsAdminAuth),
        BizCode.MEMBER_NOT_FOUND,
      );
    });

    it('member 无 live 账号 → MEMBER_HAS_NO_LINKED_USER', async () => {
      const member = await newMember();
      expectBizError(
        await setStatus(member.id, UserStatus.DISABLED, opsAdminAuth),
        BizCode.MEMBER_HAS_NO_LINKED_USER,
      );
    });

    it('禁自我操作:currentUser 绑定的账号恰是被操作对象 → CANNOT_OPERATE_SELF', async () => {
      // 使用有 ops-admin 权限的普通账号，单独验证 CANNOT_OPERATE_SELF 护栏。
      const member = await newMember();
      const selfActor = await createTestUser(app, { username: 'mal-selfop', role: Role.USER });
      await grantOpsAdminToUser(app, selfActor.id, opsAdminRoleId);
      const selfAuth = (await loginAs(app, 'mal-selfop')).authHeader;

      const bound = await bind(member.id, selfActor.id, selfAuth);
      expect(bound.status).toBe(200);
      expectBizError(
        await setStatus(member.id, UserStatus.DISABLED, selfAuth),
        BizCode.CANNOT_OPERATE_SELF,
      );
      // 解绑清理,避免污染后续用例
      await unbind(member.id, selfAuth);
    });

    it('启停成功 + 禁用联动撤销 refresh token + 每次状态变更写一条安全 audit', async () => {
      const member = await newMember();
      const target = await newDanglingUser();
      const bound = await bind(member.id, target.id, opsAdminAuth);
      expect(bound.status).toBe(200);

      // 真实登录产生 refresh token(密码登录,target 走 createTestUser 默认密码)。
      const login = await loginAs(app, target.username);
      expect(typeof login.accessToken).toBe('string');

      const before = await prisma.refreshToken.findFirst({ where: { userId: target.id } });
      expect(before).not.toBeNull();
      expect(before?.revokedAt).toBeNull();

      const disabled = await setStatus(member.id, UserStatus.DISABLED, opsAdminAuth);
      expect(disabled.status).toBe(200);
      expect(disabled.body.data.accountStatus).toBe(UserStatus.DISABLED);

      const afterDisable = await prisma.refreshToken.findFirst({ where: { userId: target.id } });
      expect(afterDisable?.revokedAt).not.toBeNull();
      expect(afterDisable?.revokedReason).toBe('admin-disable');

      const afterDisableAudits = await prisma.auditLog.findMany({
        where: { event: 'member.account.status-change', resourceId: member.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(afterDisableAudits).toHaveLength(1);
      const disableContext = afterDisableAudits[0].context as {
        before?: { status?: string };
        after?: { status?: string };
        extra?: { linkedUserId?: string; refreshTokensRevoked?: number };
      };
      expect(disableContext.before).toEqual({ status: UserStatus.ACTIVE });
      expect(disableContext.after).toEqual({ status: UserStatus.DISABLED });
      expect(disableContext.extra).toEqual({
        linkedUserId: target.id,
        refreshTokensRevoked: 1,
      });
      expect(JSON.stringify(disableContext)).not.toMatch(
        /secret|credential|password|tokenHash|openid/i,
      );

      const enabled = await setStatus(member.id, UserStatus.ACTIVE, opsAdminAuth);
      expect(enabled.status).toBe(200);
      expect(enabled.body.data.accountStatus).toBe(UserStatus.ACTIVE);

      const afterEnableAudits = await prisma.auditLog.findMany({
        where: { event: 'member.account.status-change', resourceId: member.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(afterEnableAudits).toHaveLength(2);
      const enableContext = afterEnableAudits[1].context as {
        before?: { status?: string };
        after?: { status?: string };
        extra?: { linkedUserId?: string; refreshTokensRevoked?: number };
      };
      expect(enableContext.before).toEqual({ status: UserStatus.DISABLED });
      expect(enableContext.after).toEqual({ status: UserStatus.ACTIVE });
      expect(enableContext.extra).toEqual({
        linkedUserId: target.id,
        refreshTokensRevoked: 0,
      });
    });
  });

  // ============ 跨轴护栏:提权后队员轴不得停用/重开(第三轮 review F&A-1) ============

  describe('跨轴护栏:linked 账号经用户轴提权后,队员轴 status/reopen 拒绝', () => {
    // 报告 §F&A-1 攻击序列:bind 一个 USER 账号 → 用户轴 updateRole 提为 ADMIN → 队员轴
    // status 停用 / reopen 软删,借此绕过用户轴 assertCanManageUser / assertNotLastSuperAdmin。
    // 护栏:updateAccountStatus / reopenAccount 前置校验 linked.role===USER,非 USER 拒。
    // 这里用 prisma 直接置 role=ADMIN 复刻"用户轴 updateRole 提权后"的库态(等价前提)。

    it('提为 ADMIN 后 status 停用 → MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE(账号未被停用)', async () => {
      const member = await newMember();
      const target = await newDanglingUser();
      expect((await bind(member.id, target.id, opsAdminAuth)).status).toBe(200);
      await prisma.user.update({ where: { id: target.id }, data: { role: Role.ADMIN } });

      expectBizError(
        await setStatus(member.id, UserStatus.DISABLED, opsAdminAuth),
        BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE,
      );
      const untouched = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(untouched.status).toBe(UserStatus.ACTIVE); // 护栏在写入前挡下
    });

    it('提为 ADMIN 后 reopen → MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE(不软删特权账号)', async () => {
      const member = await newMember();
      const target = await newDanglingUser();
      expect((await bind(member.id, target.id, opsAdminAuth)).status).toBe(200);
      await prisma.user.update({ where: { id: target.id }, data: { role: Role.ADMIN } });

      expectBizError(
        await reopen(member.id, '13900007001', opsAdminAuth),
        BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE,
      );
      const untouched = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(untouched.deletedAt).toBeNull();
      expect(untouched.status).toBe(UserStatus.ACTIVE);
    });
  });

  describe('超管关联队员后的账号保护', () => {
    async function bindSuperAdmin() {
      const member = await newMember();
      const target = await newDanglingUserAs(Role.SUPER_ADMIN);
      expect((await bind(member.id, target.id, superAdminAuth)).status).toBe(200);
      return { member, target };
    }

    it('只有超管能解绑超管，解绑后队员端立即读到未关联身份', async () => {
      const { member, target } = await bindSuperAdmin();
      const { authHeader } = await loginAs(app, target.username);

      expectBizError(await unbind(member.id, opsAdminAuth), BizCode.RBAC_FORBIDDEN);
      const stillLinked = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(stillLinked.memberId).toBe(member.id);

      const response = await unbind(member.id, authHeader);
      expect(response.status).toBe(200);
      expect(response.body.data.hasAccount).toBe(false);
      const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(unchanged).toMatchObject({
        role: Role.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        memberId: null,
        deletedAt: null,
      });
      const me = await request(httpServer(app))
        .get('/api/app/v1/me')
        .set('Authorization', authHeader);
      expect(me.status).toBe(200);
      expect(me.body.data).toMatchObject({
        canUseApp: false,
        appAccessReason: 'MEMBER_NOT_LINKED',
      });
    });

    it('队员账号入口拒绝停用已关联的超管', async () => {
      const { member, target } = await bindSuperAdmin();
      expectBizError(
        await setStatus(member.id, UserStatus.DISABLED, superAdminAuth),
        BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE,
      );
      const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(unchanged).toMatchObject({
        role: Role.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        memberId: member.id,
        deletedAt: null,
      });
    });

    it('队员账号入口拒绝重开已关联的超管', async () => {
      const { member, target } = await bindSuperAdmin();
      const phone = '13900007003';
      expectBizError(
        await reopen(member.id, phone, superAdminAuth),
        BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE,
      );
      const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(unchanged).toMatchObject({
        role: Role.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        memberId: member.id,
        deletedAt: null,
      });
      expect(await prisma.user.count({ where: { phone } })).toBe(0);
    });
  });

  // ============ 完整生命周期链 ============

  describe('完整生命周期链', () => {
    it('开号 → 解绑 → 绑定回 → 退号重开 → 启停,全程两面回显正确翻转', async () => {
      const member = await newMember();

      // 1. 开号
      const granted = await grant(member.id, '13900005001', opsAdminAuth);
      expect(granted.status).toBe(201);
      const firstUserId = granted.body.data.userId;

      let detail = await getMember(member.id, superAdminAuth);
      expect(detail.body.data.hasAccount).toBe(true);
      expect(detail.body.data.accountStatus).toBe(UserStatus.ACTIVE);
      expect(detail.body.data.userId).toBe(firstUserId);

      // 2. 解绑
      const unbound = await unbind(member.id, opsAdminAuth);
      expect(unbound.status).toBe(200);
      detail = await getMember(member.id, superAdminAuth);
      expect(detail.body.data.hasAccount).toBe(false);
      expect(detail.body.data.accountStatus).toBeNull();
      expect(detail.body.data.userId).toBeNull();

      // 3. 绑定回同一账号
      const bound = await bind(member.id, firstUserId, opsAdminAuth);
      expect(bound.status).toBe(200);
      detail = await getMember(member.id, superAdminAuth);
      expect(detail.body.data.hasAccount).toBe(true);
      expect(detail.body.data.userId).toBe(firstUserId);

      // 4. 退号重开
      const reopened = await reopen(member.id, '13900005002', opsAdminAuth);
      expect(reopened.status).toBe(200);
      const secondUserId = reopened.body.data.userId;
      expect(secondUserId).not.toBe(firstUserId);

      detail = await getMember(member.id, superAdminAuth);
      expect(detail.body.data.userId).toBe(secondUserId);
      expect(detail.body.data.accountStatus).toBe(UserStatus.ACTIVE);

      // 5. 启停
      const disabled = await setStatus(member.id, UserStatus.DISABLED, opsAdminAuth);
      expect(disabled.status).toBe(200);
      detail = await getMember(member.id, superAdminAuth);
      expect(detail.body.data.accountStatus).toBe(UserStatus.DISABLED);
      expect(detail.body.data.userId).toBe(secondUserId); // 启停不影响 userId

      const enabled = await setStatus(member.id, UserStatus.ACTIVE, opsAdminAuth);
      expect(enabled.status).toBe(200);
      detail = await getMember(member.id, superAdminAuth);
      expect(detail.body.data.accountStatus).toBe(UserStatus.ACTIVE);
    });
  });
});
