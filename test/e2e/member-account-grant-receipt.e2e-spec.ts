import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../../src/database/prisma.service';
import { AuditLogsService } from '../../src/modules/audit-logs/audit-logs.service';
import { MemberAuditRecorder } from '../../src/modules/members/member-audit-recorder';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

const route = '/api/admin/v1/members/accounts/bulk-grant';
const event = 'member.account-grant.review';
type Item = { memberId: string; phone: string };
type Row = Item & { operationKey: string };

describe('批量开户原行回执与异常恢复', () => {
  let app: INestApplication;
  let db: PrismaService;
  let roleId: string;
  let actor: { id: string; binding: string; auth: string };
  let seq = 0;
  const number = () => '139070' + String(++seq).padStart(5, '0');

  async function operator() {
    const user = await createTestUser(app, {
      username: 'batch-operator-' + ++seq,
      role: Role.USER,
    });
    const binding = await db.roleBinding.create({
      data: { roleId, principalType: 'USER', principalId: user.id, scopeType: 'GLOBAL' },
    });
    return {
      id: user.id,
      binding: binding.id,
      auth: (await loginAs(app, user.username)).authHeader,
    };
  }
  async function row(): Promise<Row> {
    const id = ++seq;
    const member = await db.member.create({
      data: { memberNo: 'batch-' + id, ...memberIdentityData('合成-' + id) },
    });
    return { memberId: member.id, phone: number(), operationKey: randomUUID() };
  }
  function post(body: object, auth = actor.auth, review = false) {
    return request(httpServer(app))
      .post(review ? route + '/review' : route)
      .set('Authorization', auth)
      .send(body);
  }
  function item(r: Item) {
    return { memberId: r.memberId, phone: r.phone };
  }
  function start(r: Row, resume = false) {
    return post({
      operationKey: r.operationKey,
      items: [item(r)],
      ...(resume ? { resume: true } : {}),
    });
  }
  function inspect(r: Row, auth = actor.auth) {
    return post(r, auth, true);
  }
  async function granted(r: Row) {
    const response = await start(r).expect(200);
    expect(response.body.data.summary).toEqual({ ok: 1, blocked: 0, total: 1 });
    return response.body.data.items[0].userId as string;
  }
  function failGrant() {
    jest
      .spyOn(app.get(MemberAuditRecorder), 'accountGranted')
      .mockRejectedValueOnce(new Error('test grant audit interrupted'));
  }
  function users(r: Row) {
    return db.user.count({ where: { memberId: r.memberId } });
  }
  async function interrupted() {
    const r = await row();
    failGrant();
    await start(r).expect(500);
    expect(await users(r)).toBe(0);
    expect(
      await db.memberAccountGrantItem.findFirstOrThrow({ where: { memberId: r.memberId } }),
    ).toMatchObject({ stage: 'interrupted', grantedUserId: null, verifiedAt: null });
    return r;
  }
  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    db = app.get(PrismaService);
    const role = await db.rbacRole.create({ data: { code: 'batch-grant', displayName: '仅开户' } });
    roleId = role.id;
    const perm = await db.permission.create({
      data: {
        code: 'member.grant.account',
        module: 'member',
        action: 'grant',
        resourceType: 'account',
      },
    });
    await db.rolePermission.create({ data: { roleId, permissionId: perm.id } });
  });
  beforeEach(async () => {
    actor = await operator();
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await app.close();
  });

  it('省略批次时仍可按旧流程办理，不能事后认领。空批次标识、无凭据恢复与同批重复均拒绝', async () => {
    const a = await row(),
      b = await row();
    for (const extra of [
      { operationKey: null },
      { operationKey: 'invalid' },
      { resume: true },
      { operationKey: a.operationKey, resume: null },
    ]) {
      await post({ items: [item(a)], ...extra }).expect(400);
    }
    await post({
      operationKey: a.operationKey,
      items: [item(a), { ...item(b), phone: a.phone }],
    }).expect(400);
    await post({
      operationKey: a.operationKey,
      items: [item(a), { ...item(a), phone: b.phone }],
    }).expect(400);
    await post({ operationKey: a.operationKey, items: [item(a), item(b)], resume: true }).expect(
      400,
    );
    expect(await users(a)).toBe(0);
    await post({ items: [item(a)] }).expect(200);
    await inspect(a).expect(403);
    expect(await db.memberAccountGrantItem.count({ where: { memberId: a.memberId } })).toBe(0);
  });

  it('只给原经办人同一行匹配结果，身份变更、其他经办人和任意试号均拒绝并脱敏留痕', async () => {
    const a = await row(),
      b = await row(),
      other = await operator();
    await db.memberProfile.create({ data: { memberId: a.memberId, mobile: b.phone } });
    const userId = await granted(a);
    const res = await inspect(a).expect(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body.data).toEqual({
      status: 'granted',
      userId,
      matched: true,
      markedVerified: true,
      active: true,
      isolated: false,
      occupied: true,
      canResume: false,
    });
    expect(
      (await db.memberProfile.findUniqueOrThrow({ where: { memberId: a.memberId } })).mobile,
    ).toBe(b.phone);
    await request(httpServer(app))
      .get('/api/admin/v1/users')
      .set('Authorization', actor.auth)
      .expect(403);
    await inspect(a, other.auth).expect(403);
    for (const diff of [
      { operationKey: b.operationKey },
      { memberId: b.memberId },
      { phone: b.phone },
    ]) {
      const denial = await inspect({ ...a, ...diff }).expect(403);
      expect(denial.body.code).toBe(30100);
    }
    await db.user.update({ where: { id: actor.id }, data: { role: 'ADMIN' } });
    await inspect(a).expect(403);
    const logs = await db.auditLog.findMany({ where: { event, actorUserId: actor.id } });
    expect(logs.filter((l) => !l.success && l.resourceId === null).length).toBeGreaterThanOrEqual(
      3,
    );
    const progress = await db.memberAccountGrantItem.findMany({ where: { actorUserId: actor.id } });
    const serialized = JSON.stringify([logs, progress, res.body.data]);
    for (const raw of [a.phone, b.phone, a.operationKey]) expect(serialized).not.toContain(raw);
  });

  it('并行提交相同标识仅受理一次，替换整批对象也不复用；已办只能回读', async () => {
    const a = await row(),
      b = await row();
    const attempts = await Promise.all([start(a), start(a)]);
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
    const duplicate = await start({ ...b, operationKey: a.operationKey.toUpperCase() }).expect(409);
    expect(duplicate.body.code).toBe(15043);
    await start(a, true).expect(409);
    expect(await users(a)).toBe(1);
    expect(await users(b)).toBe(0);
    expect((await inspect(a).expect(200)).body.data.status).toBe('granted');
    expect(
      await db.auditLog.count({
        where: { event: 'member.account-granted', actorUserId: actor.id },
      }),
    ).toBe(1);
  });

  it('已有账号、软删历史、他人占用和软删占用均不重办、不披露占用人，同批另一行正常', async () => {
    const rows = await Promise.all([row(), row(), row(), row(), row()]);
    const existing = await Promise.all(
      rows.slice(0, 4).map(async (r, i) => {
        const u = await createTestUser(app, { username: 'existing-' + ++seq });
        return db.user.update({
          where: { id: u.id },
          data: {
            memberId: i < 2 ? r.memberId : null,
            phone: i >= 2 ? r.phone : number(),
            deletedAt: i % 2 ? new Date() : null,
          },
        });
      }),
    );
    const operationKey = randomUUID();
    const bulk = await post({ operationKey, items: rows.map(item) }).expect(200);
    expect(bulk.body.data.summary).toEqual({ total: 5, blocked: 4, ok: 1 });
    for (const [i, r] of rows.slice(0, 4).entries()) {
      const q = { ...r, operationKey };
      const data = (await inspect(q).expect(200)).body.data;
      expect(data).toEqual({
        status: i < 2 ? 'blocked' : 'occupied',
        userId: null,
        matched: false,
        occupied: null,
        active: null,
        isolated: null,
        markedVerified: null,
        canResume: false,
      });
      expect(JSON.stringify([bulk.body.data, data])).not.toContain(existing[i].id);
      await start(q, true).expect(409);
      expect(await users(q)).toBe(i < 2 ? 1 : 0);
    }
  });

  it('隔离、停用、清标和验证时间改变时不得确认；号已换且旧号再分配时不透露现任号主', async () => {
    const a = await row();
    const id = await granted(a);
    await db.userLoginSecurity.upsert({
      where: { userId: id },
      create: { userId: id, phoneChangeHold: true, loginValidFrom: new Date() },
      update: { phoneChangeHold: true, loginValidFrom: new Date() },
    });
    expect((await inspect(a).expect(200)).body.data).toMatchObject({
      status: 'changed',
      userId: null,
      isolated: true,
      canResume: false,
    });
    await db.userLoginSecurity.update({ where: { userId: id }, data: { phoneChangeHold: false } });
    await db.user.update({ where: { id }, data: { status: 'DISABLED' } });
    expect((await inspect(a).expect(200)).body.data).toMatchObject({
      status: 'changed',
      userId: null,
      active: false,
    });
    await db.user.update({ where: { id }, data: { status: 'ACTIVE', phoneVerifiedAt: null } });
    expect((await inspect(a).expect(200)).body.data).toMatchObject({
      status: 'changed',
      matched: false,
      markedVerified: false,
    });
    await db.user.update({
      where: { id },
      data: { phoneVerifiedAt: new Date('2025-01-01T00:00:00Z') },
    });
    expect((await inspect(a).expect(200)).body.data).toMatchObject({
      status: 'changed',
      matched: false,
      markedVerified: true,
    });
    await db.user.update({ where: { id }, data: { phone: number() } });
    const next = await createTestUser(app, { username: 'reassigned' });
    await db.user.update({ where: { id: next.id }, data: { phone: a.phone } });
    const data = (await inspect(a).expect(200)).body.data;
    expect(data).toMatchObject({
      status: 'changed',
      matched: false,
      userId: null,
      occupied: null,
      markedVerified: null,
      canResume: false,
    });
    expect(JSON.stringify(data)).not.toContain(next.id);
  });

  it.each(['错绑', '软删', '解绑后换人'] as const)(
    '%s 后不沿号码或新绑定推断原结果',
    async (change) => {
      const a = await row(),
        b = await row();
      const id = await granted(a);
      if (change === '软删')
        await db.user.update({ where: { id }, data: { deletedAt: new Date() } });
      else if (change === '错绑')
        await db.user.update({ where: { id }, data: { memberId: b.memberId } });
      else {
        await db.user.update({
          where: { id },
          data: { memberId: null, phone: null, phoneVerifiedAt: null },
        });
        const replacement = await createTestUser(app, { username: 'replacement' });
        await db.user.update({
          where: { id: replacement.id },
          data: { memberId: a.memberId, phone: a.phone, phoneVerifiedAt: new Date() },
        });
      }
      expect((await inspect(a).expect(200)).body.data).toEqual({
        status: 'changed',
        matched: false,
        userId: null,
        active: null,
        isolated: null,
        occupied: null,
        markedVerified: null,
        canResume: false,
      });
      await start(a, true).expect(409);
    },
  );

  it('开户审计异常整行回滚，须先复核再仅恢复一次，恢复引起的再次中断转人工', async () => {
    const a = await interrupted();
    await start(a, true).expect(409);
    await start(a).expect(409);
    expect((await inspect(a).expect(200)).body.data).toMatchObject({
      status: 'not_applied',
      userId: null,
      occupied: null,
      canResume: true,
    });
    expect((await start(a, true).expect(200)).body.data.summary.ok).toBe(1);
    await start(a, true).expect(409);
    expect(await users(a)).toBe(1);
    expect((await inspect(a).expect(200)).body.data.status).toBe('granted');
    const b = await interrupted();
    await inspect(b).expect(200);
    failGrant();
    await start(b, true).expect(500);
    expect((await inspect(b).expect(200)).body.data).toMatchObject({
      status: 'manual',
      canResume: false,
    });
    await start(b, true).expect(409);
    expect(await users(b)).toBe(0);
  });

  it('复核审计异常不能交付恢复资格，超过首次核对五分钟不续期', async () => {
    const a = await interrupted();
    jest
      .spyOn(app.get(AuditLogsService), 'log')
      .mockRejectedValueOnce(new Error('test review audit interrupted'));
    await inspect(a).expect(500);
    await start(a, true).expect(409);
    await inspect(a).expect(200);
    await db.memberAccountGrantItem.updateMany({
      where: { memberId: a.memberId },
      data: { reviewedAt: new Date(Date.now() - 301_000) },
    });
    await start(a, true).expect(409);
    expect((await inspect(a).expect(200)).body.data.canResume).toBe(false);
    expect(await users(a)).toBe(0);
  });

  it('复核后发生占用或新增账号不得覆盖，仍然由实际开户检查号码', async () => {
    const a = await interrupted(),
      b = await interrupted();
    for (const r of [a, b]) await inspect(r).expect(200);
    const incoming = await createTestUser(app, { username: 'occupied-later' });
    await db.user.update({
      where: { id: incoming.id },
      data: { phone: a.phone, memberId: b.memberId },
    });
    expect((await start(a, true).expect(200)).body.data.summary.blocked).toBe(1);
    expect((await inspect(a).expect(200)).body.data.status).toBe('occupied');
    await start(b, true).expect(409);
    expect(await users(a)).toBe(0);
    expect(await users(b)).toBe(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: incoming.id } })).phone).toBe(a.phone);
  });

  it('原处理仍在第一行时读取后续行只返回处理中，不改变该行或截断批次', async () => {
    const a = await row(),
      b = await row();
    const q = { ...b, operationKey: a.operationKey };
    const audit = app.get(MemberAuditRecorder);
    const real = audit.accountGranted.bind(audit);
    let release!: () => void, ready!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    jest.spyOn(audit, 'accountGranted').mockImplementationOnce(async (...args) => {
      ready();
      await held;
      return real(...args);
    });
    const batch = post({ operationKey: a.operationKey, items: [item(a), item(b)] }).then(
      (res) => res,
    );
    try {
      await Promise.race([
        locked,
        batch.then(() => {
          throw new Error('首行未锁定');
        }),
      ]);
      expect((await inspect(q).expect(200)).body.data).toMatchObject({
        status: 'processing',
        occupied: null,
        canResume: false,
      });
      await start(q, true).expect(409);
      expect(await users(q)).toBe(0);
      expect(
        (await db.memberAccountGrantItem.findFirstOrThrow({ where: { memberId: q.memberId } }))
          .stage,
      ).toBe('pending');
    } finally {
      release();
    }
    expect((await batch).body.data.summary).toEqual({ total: 2, ok: 2, blocked: 0 });
    expect((await inspect(q).expect(200)).body.data.status).toBe('granted');
  });

  it('进程整体中断的未结行只在原受理期结束后开放复核，两个恢复请求至多成功一个', async () => {
    const a = await interrupted();
    await db.memberAccountGrantItem.updateMany({
      where: { memberId: a.memberId },
      data: { stage: 'pending' },
    });
    expect((await inspect(a).expect(200)).body.data.status).toBe('processing');
    await db.memberAccountGrantItem.updateMany({
      where: { memberId: a.memberId },
      data: { createdAt: new Date(Date.now() - 901_000) },
    });
    expect((await inspect(a).expect(200)).body.data.canResume).toBe(true);
    const results = await Promise.all([start(a, true), start(a, true)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([409, 429]).toContain(statuses[1]);
    expect(await users(a)).toBe(1);
  });

  it('事务回执与成功审计已经写入后撤掉授权，最后一关回滚整行', async () => {
    const a = await row();
    const audit = app.get(MemberAuditRecorder);
    const real = audit.accountGranted.bind(audit);
    jest.spyOn(audit, 'accountGranted').mockImplementationOnce(async (...args) => {
      await real(...args);
      await db.roleBinding.update({
        where: { id: actor.binding },
        data: { status: 'ENDED', endedAt: new Date() },
      });
    });
    await start(a).expect(403);
    expect(await users(a)).toBe(0);
    expect(
      await db.auditLog.count({
        where: { event: 'member.account-granted', actorUserId: actor.id },
      }),
    ).toBe(0);
    await inspect(a).expect(403);
    await start(a, true).expect(403);
  });

  it('复核后撤销原授权不能恢复，未授权新经办人无法接管', async () => {
    const a = await interrupted();
    await inspect(a).expect(200);
    await db.roleBinding.update({
      where: { id: actor.binding },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    await inspect(a).expect(403);
    await start(a, true).expect(403);
    const next = await operator();
    await post({ operationKey: a.operationKey, items: [item(a)], resume: true }, next.auth).expect(
      403,
    );
    expect(await users(a)).toBe(0);
  });

  it('组织范围按当前有效主属复查，同批含越界行整体拒绝，调出后再无复核资格', async () => {
    const dept = await db.organization.create({
      data: { name: '批次甲部', nodeTypeCode: 'functional-dept' },
    });
    const outside = await db.organization.create({
      data: { name: '批次乙部', nodeTypeCode: 'functional-dept' },
    });
    await db.organizationClosure.createMany({
      data: [dept, outside].map((org) => ({ ancestorId: org.id, descendantId: org.id, depth: 0 })),
    });
    await db.roleBinding.update({
      where: { id: actor.binding },
      data: { scopeType: 'ORGANIZATION', scopeOrgId: dept.id },
    });
    const a = await row(),
      b = await row();
    const main = await db.memberOrganizationMembership.create({
      data: { memberId: a.memberId, organizationId: dept.id, membershipType: 'PRIMARY' },
    });
    await db.memberOrganizationMembership.create({
      data: { memberId: b.memberId, organizationId: outside.id, membershipType: 'PRIMARY' },
    });
    await db.memberOrganizationMembership.create({
      data: { memberId: b.memberId, organizationId: dept.id, membershipType: 'SECONDARY' },
    });
    await post({ operationKey: randomUUID(), items: [item(a), item(b)] }).expect(403);
    expect(await db.memberAccountGrantItem.count({ where: { actorUserId: actor.id } })).toBe(0);
    await granted(a);
    await inspect(a).expect(200);
    await db.memberOrganizationMembership.update({
      where: { id: main.id },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    await db.memberOrganizationMembership.create({
      data: { memberId: a.memberId, organizationId: outside.id, membershipType: 'PRIMARY' },
    });
    await inspect(a).expect(403);
    await start(b).expect(403);
    expect(await users(b)).toBe(0);
  });

  it('审计等待期间失去范围不交付回执，不保留恢复资格或成功读取审计', async () => {
    const a = await interrupted();
    const audit = app.get(AuditLogsService);
    const log = audit.log.bind(audit);
    jest.spyOn(audit, 'log').mockImplementationOnce(async (input) => {
      await log(input);
      await db.roleBinding.update({
        where: { id: actor.binding },
        data: { status: 'ENDED', endedAt: new Date() },
      });
    });
    await inspect(a).expect(403);
    expect(
      await db.auditLog.count({ where: { event, actorUserId: actor.id, success: true } }),
    ).toBe(0);
    expect(
      await db.memberAccountGrantItem.findFirstOrThrow({ where: { memberId: a.memberId } }),
    ).toMatchObject({ stage: 'interrupted', reviewedAt: null });
  });

  it('批次受理审计失败不保留部分进度，无凭据统一拒绝且不得推断可重办', async () => {
    const a = await row(),
      b = await row();
    jest
      .spyOn(app.get(AuditLogsService), 'log')
      .mockRejectedValueOnce(new Error('test begin audit interrupted'));
    await post({ operationKey: a.operationKey, items: [item(a), item(b)] }).expect(500);
    expect(await db.memberAccountGrantItem.count({ where: { actorUserId: actor.id } })).toBe(0);
    expect(await users(a)).toBe(0);
    expect(await users(b)).toBe(0);
    await inspect(a).expect(403);
  });

  it('按经办人限制核对和恢复总频次，已受理的无权请求也计数，耗尽只留一次无对象记录', async () => {
    const a = await row();
    await granted(a);
    for (let i = 0; i < 29; i++) await inspect({ ...a, operationKey: randomUUID() }).expect(403);
    await inspect(a).expect(200);
    await inspect(a).expect(429);
    await start(a, true).expect(429);
    const logs = await db.auditLog.findMany({
      where: { actorUserId: actor.id, event: 'member.account-grant.throttled' },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ success: false, resourceId: null });
    expect(await db.auditLog.count({ where: { actorUserId: actor.id, event } })).toBe(30);
  });
});
