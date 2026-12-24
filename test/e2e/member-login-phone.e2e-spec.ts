import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import type {
  MemberPhoneChangeDto,
  MemberPhoneReviewResponseDto,
} from '../../src/modules/members/member-login-phone.dto';
import {
  PhoneChangeReason,
  PhoneIdentityCheck,
} from '../../src/modules/members/member-login-phone.dto';
import {
  SMS_CODE_MAX_ATTEMPTS,
  SMS_DEV_STUB_FIXED_CODE,
  maskPhone,
} from '../../src/modules/sms/sms.constants';
import { loginAs } from '../fixtures/auth.fixture';
import { grantOpsAdminToUser, seedRbacPermissionsAndOpsAdmin } from '../fixtures/rbac.fixture';
import { createTestUser, TEST_PASSWORD, TEST_PASSWORD_HASH } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { freezeSystemTime, restoreSystemTime } from '../helpers/business-session-clock';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

process.env.LOGIN_THROTTLE_LIMIT = '100';
process.env.SMS_SEND_THROTTLE_LIMIT = '100';
process.env.SMS_VERIFY_THROTTLE_LIMIT = '100';
process.env.PASSWORD_CHANGE_THROTTLE_LIMIT = '100';

const auth = '/api/auth/v1/';
const account = '/api/app/v1/me/account';
const verify = auth + 'member-phone-change/verify';
const otp = SMS_DEV_STUB_FIXED_CODE;
const phone = (n: number) => '13900' + String(n).padStart(6, '0');
const path = (id: string) => '/api/admin/v1/members/' + id + '/account/';

describe('管理员协助换登录手机号', () => {
  let app: INestApplication;
  let db: PrismaService;
  let sa: string;
  let ops: string;
  let opsRole: string;
  let standardRole: string;

  const http = () => request(httpServer(app));
  const post = (id: string, action: string, body: object, header = sa) =>
    http()
      .post(path(id) + 'phone-change/' + action)
      .set('Authorization', header)
      .send(body);
  const changeStatus = (id: string, status: 'DISABLED' | 'ACTIVE') =>
    http()
      .patch(path(id) + 'status')
      .set('Authorization', sa)
      .send({ status });
  async function review(id: string, operationKey?: string): Promise<MemberPhoneReviewResponseDto> {
    const res = await post(id, 'review', { operationKey }).expect(200);
    return res.body.data as MemberPhoneReviewResponseDto;
  }
  async function step(header = sa, action = 'MEMBER_PHONE_CHANGE'): Promise<string> {
    const r = await http()
      .post(auth + 'step-up/password')
      .set('Authorization', header)
      .send({ action, password: TEST_PASSWORD })
      .expect(200);
    return r.body.data.stepUpToken as string;
  }
  async function prepare(id: string, n: number): Promise<MemberPhoneChangeDto> {
    const info = await review(id);
    return {
      memberNo: info.memberNo,
      phone: phone(n),
      expectedVersion: info.expectedVersion,
      operationKey: randomUUID(),
      stepUpToken: await step(),
      reason: info.isolated ? PhoneChangeReason.SUSPECTED : PhoneChangeReason.NORMAL,
      identityCheck: PhoneIdentityCheck.ORIGINAL_DOCUMENT,
      accessReviewed: true,
    };
  }
  async function prove(id: string, body: MemberPhoneChangeDto) {
    await post(id, 'send-code', body).expect(200);
    const v = await http()
      .post(verify)
      .send({ phone: body.phone, memberNo: body.memberNo, code: otp })
      .expect(200);
    expect(v.body.data).toBeNull();
  }
  async function make(n: number) {
    const member = await db.member.create({
      data: { memberNo: 'QA-' + String(n), ...memberIdentityData('换号演练' + String(n)) },
    });
    const user = await db.user.create({
      data: {
        memberId: member.id,
        username: 'qa_change_' + String(n),
        passwordHash: TEST_PASSWORD_HASH,
        phone: phone(n),
        phoneVerifiedAt: new Date(),
      },
    });
    return { user, id: member.id };
  }

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(PrismaService);
    await resetDb(app);
    await db.smsSettings.create({ data: { providerType: 'DEV_STUB', enabled: true } });
    opsRole = (await seedRbacPermissionsAndOpsAdmin(app)).opsAdminRoleId;
    standardRole = (
      await db.rbacRole.create({ data: { code: 'phone-observer', displayName: '观察员' } })
    ).id;
    await db.permission.create({
      data: {
        code: 'member.change.login-phone',
        module: 'member',
        action: 'change',
        resourceType: 'login-phone',
      },
    });
    await createTestUser(app, { username: 'change_sa', role: 'SUPER_ADMIN' });
    const admin = await createTestUser(app, { username: 'change_ops', role: 'ADMIN' });
    await grantOpsAdminToUser(app, admin.id, opsRole);
    sa = (await loginAs(app, 'change_sa')).authHeader;
    ops = (await loginAs(app, admin.username)).authHeader;
  });
  afterAll(async () => {
    await app.close();
  });

  it('运营管理员和超管都不能把协助换号授权给角色，预览和提交一致', async () => {
    const url = '/api/system/v1/roles/' + standardRole + '/permissions';
    const input = { permissionCodes: ['member.change.login-phone'], expectedRevision: 0 };
    for (const [actor, expected] of [
      [ops, BizCode.PERMISSION_RESERVED_SUPER_ADMIN_ONLY],
      [sa, BizCode.RESERVED_PERMISSION_NOT_ROLE_GRANTABLE],
    ] as const) {
      const preview = await http()
        .post(url + '/preview')
        .set('Authorization', actor)
        .send(input)
        .expect(200);
      expect(preview.body.data).toMatchObject({
        valid: false,
        blockingIssues: [{ bizCode: expected.code }],
      });
      expectBizError(await http().put(url).set('Authorization', actor).send(input), expected);
    }
    expect(await db.rolePermission.count({ where: { roleId: standardRole } })).toBe(0);
  });

  it('受限身份读者只能查撤销条件，不能读签发时间、写入或转授', async () => {
    const rows = await db.$queryRaw<Array<{ name: string; identity: boolean; excess: boolean }>>`
      SELECT rolname::text AS name,
        (has_column_privilege(oid,'public."UserLoginSecurity"','userId','SELECT') AND
         has_column_privilege(oid,'public."UserLoginSecurity"','phoneChangeHold','SELECT') AND
         has_column_privilege(oid,'public."UserLoginSecurity"','loginValidFrom','SELECT')) AS identity,
        (has_table_privilege(oid,'public."UserLoginSecurity"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
         has_any_column_privilege(oid,'public."UserLoginSecurity"','INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION') OR
         has_column_privilege(oid,'public."UserLoginSecurity"','lastIssuedAt','SELECT')) AS excess
      FROM pg_roles WHERE rolname IN (
        'r5_boundary_caller_h7c6','r5_human_queue_login_20261030_q1',
        'r5_untrusted_caller_login_20261030_q1','r5_mat_writer_20261029_q1','r5_boundary_owner_h7c6'
      )`;
    expect(rows).toHaveLength(5);
    expect(rows.filter((row) => row.excess)).toEqual([]);
    expect(
      rows
        .filter((row) => row.identity)
        .map((row) => row.name)
        .sort(),
    ).toEqual(['r5_boundary_caller_h7c6', 'r5_human_queue_login_20261030_q1']);
  });

  it('管理员、本人不得操作，不能用其它动作的二次核验或绕过停用锁', async () => {
    const { id, user } = await make(1);
    const self = (await loginAs(app, user.username)).authHeader;
    for (const h of [self, ops])
      expectBizError(await post(id, 'review', {}, h), BizCode.RBAC_FORBIDDEN);
    const dto = await prepare(id, 101);
    expectBizError(
      await post(id, 'send-code', { ...dto, stepUpToken: await step(sa, 'PHONE_BIND') }),
      BizCode.STEP_UP_PROOF_INVALID,
    );
    expectBizError(
      await post(id, 'send-code', { ...dto, reason: 'SUSPECTED' }),
      BizCode.MEMBER_PHONE_HOLD,
    );
    expectBizError(
      await post(id, 'send-code', { ...dto, accessReviewed: false }),
      BizCode.BAD_REQUEST,
      { strictMessage: false },
    );
    await grantOpsAdminToUser(app, user.id, opsRole);
    expectBizError(await post(id, 'review', {}), BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE);
    expect(await db.smsVerificationCode.count({ where: { phone: dto.phone } })).toBe(0);
  });

  it('审核对象与归属核验绑定，软删占号拒绝，并发只写一次，旧访问、续登和本人换绑证明失效', async () => {
    const { id, user } = await make(2);
    const other = await make(3);
    const grant = await db.roleBinding.create({
      data: {
        principalType: 'USER',
        principalId: user.id,
        roleId: standardRole,
        scopeType: 'GLOBAL',
        startedAt: new Date(),
      },
    });
    const old = await http()
      .post(auth + 'login')
      .send({ username: user.username, password: TEST_PASSWORD })
      .expect(200);
    const h = 'Bearer ' + String(old.body.data.accessToken);
    const proof = await step(h, 'PHONE_BIND');
    const dto = await prepare(id, 102);
    expect((await review(id)).maskedPhone).toBe(maskPhone(phone(2)));
    for (const deletedAt of [null, new Date()]) {
      await db.user.update({ where: { id: other.user.id }, data: { deletedAt } });
      expectBizError(
        await post(id, 'send-code', { ...dto, phone: phone(3) }),
        BizCode.PHONE_ALREADY_BOUND,
      );
    }
    await post(id, 'send-code', dto).expect(200);
    expectBizError(await post(id, 'send-code', dto), BizCode.MEMBER_PHONE_CHANGE_STALE);
    expectBizError(await post(id, 'confirm', dto), BizCode.MEMBER_PHONE_CHANGE_STALE);
    expect((await review(id, dto.operationKey)).verification).toBe('PENDING');
    // 队员发码后再登录进入「我的账号」，lastLoginAt 不使核验失效。
    const secondSession = await loginAs(app, user.username);
    expect(await db.userLoginSecurity.findUnique({ where: { userId: user.id } })).toMatchObject({
      loginValidFrom: null,
      lastIssuedAt: expect.any(Date),
      phoneChangeHold: false,
    });
    await http().get(account).set('Authorization', h).expect(200);
    const owner = { phone: dto.phone, memberNo: dto.memberNo, code: otp };
    expectBizError(
      await http()
        .post(verify)
        .send({ ...owner, memberNo: 'QA-1' }),
      BizCode.SMS_CODE_INVALID,
    );
    await http().post(verify).send(owner).expect(200);
    expectBizError(await http().post(verify).send(owner), BizCode.SMS_CODE_INVALID);
    expect((await review(id, dto.operationKey)).verification).toBe('VERIFIED');
    for (const change of [
      { phone: phone(103) },
      { reason: 'LOST' },
      { operationKey: randomUUID() },
    ]) {
      expectBizError(
        await post(id, 'confirm', { ...dto, ...change }),
        BizCode.MEMBER_PHONE_CHANGE_STALE,
      );
    }
    const won = await Promise.all([post(id, 'confirm', dto), post(id, 'confirm', dto)]);
    expect(won.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await review(id, dto.operationKey)).verification).toBe('APPLIED');
    expect(await db.userLoginSecurity.findUnique({ where: { userId: user.id } })).toMatchObject({
      loginValidFrom: expect.any(Date),
      phoneChangeHold: false,
    });
    await http().get(account).set('Authorization', h).expect(401);
    await http().get(account).set('Authorization', secondSession.authHeader).expect(401);
    const refreshed = await http()
      .post(auth + 'refresh')
      .send({ refreshToken: old.body.data.refreshToken });
    expect(refreshed.body.code).toBe(10007);
    const next = await loginAs(app, user.username);
    await http().get(account).set('Authorization', next.authHeader).expect(200);
    expectBizError(
      await http()
        .put('/api/app/v1/me/phone')
        .set('Authorization', next.authHeader)
        .send({
          phone: phone(104),
          code: otp,
          stepUpToken: proof,
        }),
      BizCode.STEP_UP_PROOF_INVALID,
    );
    expect(await db.roleBinding.findUnique({ where: { id: grant.id } })).toEqual(grant);
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect([
      after.memberId === id,
      after.phone === dto.phone,
      after.passwordHash === user.passwordHash,
    ]).toEqual([true, true, true]);
    const rows = await db.auditLog.findMany({
      where: { resourceId: user.id, event: 'phone.change.by-admin' },
    });
    expect(rows).toHaveLength(1);
    const ctx = JSON.stringify(rows[0].context);
    expect(ctx).toContain(maskPhone(dto.phone));
    expect(
      [phone(2), dto.phone, dto.stepUpToken, TEST_PASSWORD, otp].some((s) => ctx.includes(s)),
    ).toBe(false);
    const nextHolder = await make(4);
    const reuse = await prepare(nextHolder.id, 2);
    await prove(nextHolder.id, reuse);
    await post(nextHolder.id, 'confirm', reuse).expect(200);
    expect((await db.user.findUniqueOrThrow({ where: { phone: phone(2) } })).id).toBe(
      nextHolder.user.id,
    );
  });

  it('先隔离，不能提前启用。完成后保持停用，旧密码和旧访问凭据不能因启用恢复', async () => {
    const { id, user } = await make(5);
    const entry = await loginAs(app, user.username);
    const { memberNo, stepUpToken, expectedVersion } = await prepare(id, 105);
    await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await post(id, 'isolate', { memberNo, stepUpToken, expectedVersion }).expect(200);
    expectBizError(await changeStatus(id, 'ACTIVE'), BizCode.MEMBER_PHONE_HOLD);
    await http().get(account).set('Authorization', entry.authHeader).expect(401);
    const security = await db.userLoginSecurity.findUniqueOrThrow({ where: { userId: user.id } });
    expect(security.phoneChangeHold).toBe(true);
    // 模拟旧程序写坏状态。独立隔离标记也要阻断签发与访问，不能只依赖 status。
    await db.user.update({ where: { id: user.id }, data: { status: 'ACTIVE' } });
    expectBizError(
      await http()
        .post(auth + 'login')
        .send({ username: user.username, password: TEST_PASSWORD }),
      BizCode.LOGIN_FAILED,
    );
    await http().get(account).set('Authorization', entry.authHeader).expect(401);
    await db.user.update({ where: { id: user.id }, data: { status: 'DISABLED' } });
    const risk = await prepare(id, 105);
    await prove(id, risk);
    await post(id, 'confirm', risk).expect(200);
    expect(await review(id)).toMatchObject({ disabled: true, isolated: false });
    const rotated = await db.userLoginSecurity.findUniqueOrThrow({ where: { userId: user.id } });
    expect(rotated.phoneChangeHold).toBe(false);
    if (!security.loginValidFrom || !rotated.loginValidFrom) {
      throw new Error('隔离与换号均应记录有效的撤销下限');
    }
    expect(rotated.loginValidFrom.getTime()).toBeGreaterThan(security.loginValidFrom.getTime());
    await changeStatus(id, 'ACTIVE').expect(200);
    await http().get(account).set('Authorization', entry.authHeader).expect(401);
    expectBizError(
      await http()
        .post(auth + 'login')
        .send({ username: user.username, password: TEST_PASSWORD }),
      BizCode.LOGIN_FAILED,
    );
  });

  it('停用再启用不会恢复旧访问凭据或旧短信，待提交的换号同时失效', async () => {
    const { id, user } = await make(6);
    const entry = await loginAs(app, user.username);
    await http()
      .post(auth + 'login-sms/send-code')
      .send({ phone: user.phone })
      .expect(200);
    const dto = await prepare(id, 106);
    await prove(id, dto);
    await changeStatus(id, 'DISABLED').expect(200);
    await changeStatus(id, 'ACTIVE').expect(200);
    await http().get(account).set('Authorization', entry.authHeader).expect(401);
    expectBizError(
      await http()
        .post(auth + 'login-sms')
        .send({ phone: user.phone, code: otp }),
      BizCode.SMS_CODE_INVALID,
    );
    expectBizError(await post(id, 'confirm', dto), BizCode.MEMBER_PHONE_CHANGE_STALE);
    const fresh = await loginAs(app, user.username);
    await http().get(account).set('Authorization', fresh.authHeader).expect(200);
  });

  it('签发后时钟回拨，后续登录不降低记录，停用再启用后两次旧访问都失效', async () => {
    const { id, user } = await make(13);
    const ahead = new Date(Date.now() + 90_000);
    freezeSystemTime(ahead);
    let futureHeader: string;
    try {
      futureHeader = (await loginAs(app, user.username)).authHeader;
    } finally {
      restoreSystemTime();
    }
    const earlier = await loginAs(app, user.username);
    const marker = () => db.userLoginSecurity.findUniqueOrThrow({ where: { userId: user.id } });
    const high = Math.floor(ahead.getTime() / 1000) * 1000;
    expect(await marker()).toMatchObject({ loginValidFrom: null, lastIssuedAt: new Date(high) });
    await http().get(account).set('Authorization', futureHeader).expect(200);
    await changeStatus(id, 'DISABLED').expect(200);
    await changeStatus(id, 'ACTIVE').expect(200);
    expect((await marker()).loginValidFrom?.getTime()).toBeGreaterThan(high);
    for (const header of [futureHeader, earlier.authHeader]) {
      await http().get(account).set('Authorization', header).expect(401);
    }
    const fresh = await loginAs(app, user.username);
    await http().get(account).set('Authorization', fresh.authHeader).expect(200);
  });

  it('续登也记录最大签发时间，快钟节点启停不能漏撤临界到期的续登凭据和短信', async () => {
    const { id, user } = await make(14);
    const first = await http()
      .post(auth + 'login')
      .send({ username: user.username, password: TEST_PASSWORD })
      .expect(200);
    const ahead = new Date(Date.now() + 90_000);
    freezeSystemTime(ahead);
    let rotated: { accessToken: string; refreshToken: string };
    try {
      const response = await http()
        .post(auth + 'refresh')
        .send({ refreshToken: first.body.data.refreshToken })
        .expect(200);
      rotated = response.body.data as typeof rotated;
    } finally {
      restoreSystemTime();
    }
    const marker = await db.userLoginSecurity.findUniqueOrThrow({ where: { userId: user.id } });
    expect(marker.lastIssuedAt?.getTime()).toBe(Math.floor(ahead.getTime() / 1000) * 1000);
    await http()
      .post(auth + 'login-sms/send-code')
      .send({ phone: user.phone })
      .expect(200);
    const expiresAt = new Date(Date.now() + 45_000);
    const active = { userId: user.id, revokedAt: null };
    const code = { phone: phone(14), supersededAt: null };
    expect(await db.refreshToken.updateMany({ where: active, data: { expiresAt } })).toEqual({
      count: 1,
    });
    expect(await db.smsVerificationCode.updateMany({ where: code, data: { expiresAt } })).toEqual({
      count: 1,
    });
    freezeSystemTime(ahead);
    try {
      await changeStatus(id, 'DISABLED').expect(200);
      await changeStatus(id, 'ACTIVE').expect(200);
    } finally {
      restoreSystemTime();
    }
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(await db.refreshToken.count({ where: active })).toBe(0);
    expect(await db.smsVerificationCode.count({ where: code })).toBe(0);
    await http()
      .get(account)
      .set('Authorization', 'Bearer ' + rotated.accessToken)
      .expect(401);
    expectBizError(
      await http()
        .post(auth + 'refresh')
        .send({ refreshToken: rotated.refreshToken }),
      BizCode.REFRESH_TOKEN_INVALID,
    );
    expectBizError(
      await http()
        .post(auth + 'login-sms')
        .send({ phone: user.phone, code: otp }),
      BizCode.SMS_CODE_INVALID,
    );
  });

  it('错码达到上限时可回读失效，后续正确码也不能确认', async () => {
    const { id } = await make(7);
    const dto = await prepare(id, 107);
    await post(id, 'send-code', dto).expect(200);
    for (let i = 0; i < SMS_CODE_MAX_ATTEMPTS; i++) {
      expectBizError(
        await http()
          .post(verify)
          .send({ memberNo: dto.memberNo, phone: dto.phone, code: '0'.repeat(6) }),
        BizCode.SMS_CODE_INVALID,
      );
    }
    expect((await review(id, dto.operationKey)).verification).toBe('INVALID');
    expectBizError(
      await http().post(verify).send({ memberNo: dto.memberNo, phone: dto.phone, code: otp }),
      BizCode.SMS_CODE_INVALID,
    );
    expectBizError(await post(id, 'confirm', dto), BizCode.MEMBER_PHONE_CHANGE_STALE);
  });

  it('同一角色的范围或版本变化后须重新核实', async () => {
    const { id, user } = await make(8);
    const grant = await db.roleBinding.create({
      data: {
        principalType: 'USER',
        principalId: user.id,
        roleId: standardRole,
        scopeType: 'GLOBAL',
        startedAt: new Date(),
      },
    });
    const initial = await prepare(id, 108);
    await prove(id, initial);
    await db.roleBinding.update({ where: { id: grant.id }, data: { scopeType: 'SELF' } });
    expectBizError(await post(id, 'confirm', initial), BizCode.MEMBER_PHONE_CHANGE_STALE);
    const sameRole = await prepare(id, 109);
    await prove(id, sameRole);
    await db.rbacRole.update({
      where: { id: standardRole },
      data: { permissionRevision: { increment: 1 } },
    });
    expectBizError(await post(id, 'confirm', sameRole), BizCode.MEMBER_PHONE_CHANGE_STALE);
  });

  it('单独解绑须仍是原隔离版本，换号后迟到的请求不能删除已确认保留的身份', async () => {
    const { id, user } = await make(12);
    await db.user.update({ where: { id: user.id }, data: { openid: 'qa-original-openid' } });
    await db.wecomIdentity.create({
      data: { userId: user.id, corpId: 'qa-corp', wecomUserId: 'qa-identity', bindingSource: 'me' },
    });
    const clear = (channel: string, isolationVersion?: string) =>
      http()
        .delete('/api/admin/v1/users/' + user.id + '/' + channel)
        .set('Authorization', sa)
        .query({ isolationVersion });
    expect((await review(id)).isolationVersion).toBeNull();
    const { memberNo, stepUpToken, expectedVersion } = await prepare(id, 112);
    await post(id, 'isolate', { memberNo, stepUpToken, expectedVersion }).expect(200);
    const first = (await review(id)).isolationVersion!;
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    await clear('wechat', 'bad').expect(400);
    expectBizError(await clear('wechat', 'a'.repeat(64)), BizCode.MEMBER_PHONE_CHANGE_STALE);
    await clear('wechat', first).expect(200);
    expectBizError(await clear('wecom', first), BizCode.MEMBER_PHONE_CHANGE_STALE);
    const second = (await review(id)).isolationVersion!;
    expect(second).not.toEqual(first);
    const change = await prepare(id, 112);
    await prove(id, change);
    await post(id, 'confirm', change).expect(200);
    expectBizError(await clear('wecom', second), BizCode.MEMBER_PHONE_CHANGE_STALE);
    expect(await review(id)).toMatchObject({
      disabled: true,
      isolated: false,
      isolationVersion: null,
      wechatBound: false,
      wecomBound: true,
    });
    // 普通用户管理入口仍可独立按原权限显式清除，空转不多记审计。
    const url = '/api/admin/v1/users/' + user.id + '/wecom';
    for (let i = 0; i < 2; i++) await http().delete(url).set('Authorization', sa).expect(200);
    expect(
      await db.auditLog.count({ where: { event: 'wecom.clear.by-admin', resourceId: user.id } }),
    ).toBe(1);
  });

  it('另一账号本人换入再释放该号码时，早先通过的协助请求不能接走号码', async () => {
    const { id } = await make(9);
    const dto = await prepare(id, 110);
    await prove(id, dto);
    const other = await make(10);
    const self = (await loginAs(app, other.user.username)).authHeader;
    await db.smsVerificationCode.updateMany({
      where: { phone: dto.phone },
      data: { createdAt: new Date(Date.now() - 61_000) },
    });
    for (const destination of [dto.phone, phone(111)]) {
      await http()
        .post('/api/app/v1/me/phone/send-code')
        .set('Authorization', self)
        .send({ phone: destination })
        .expect(200);
      await http()
        .put('/api/app/v1/me/phone')
        .set('Authorization', self)
        .send({
          phone: destination,
          code: otp,
          stepUpToken: await step(self, 'PHONE_BIND'),
        })
        .expect(200);
    }
    expect((await review(id, dto.operationKey)).verification).toBe('INVALID');
    expectBizError(await post(id, 'confirm', dto), BizCode.MEMBER_PHONE_CHANGE_STALE);
  });
});
