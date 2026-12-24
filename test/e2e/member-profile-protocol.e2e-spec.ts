import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request, { type Response } from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { grantBizAdminToUser, seedBizAdminPermissionsAndRole } from '../fixtures/biz-admin.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { waitFor } from '../helpers/wait-for';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

describe('档案写入协议、锁后修订条件与撤权', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let first: string;
  let second: string;
  let editorId: string;
  let roleId: string;
  let seq = 0;
  const protocol = { writeProtocol: 'profile-v2' };
  const edit = { ...protocol, expectedRevision: 0 };
  const empty = {
    isVeteran: null,
    privacyConsentSigned: null,
    hasVehicle: null,
    noCriminalRecordSigned: null,
  };
  const negative = {
    isVeteran: false,
    privacyConsentSigned: false,
    hasVehicle: false,
    noCriminalRecordSigned: false,
  };

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    const { bizAdminRoleId } = await seedBizAdminPermissionsAndRole(app);
    roleId = bizAdminRoleId;
    for (const name of ['first', 'second']) {
      const actor = await createTestUser(app, { username: 'mp-' + name, role: Role.ADMIN });
      await grantBizAdminToUser(app, actor.id, roleId, { includeLegacyActivityActions: false });
      const { authHeader } = await loginAs(app, actor.username);
      if (name === 'first') first = authHeader;
      else {
        second = authHeader;
        editorId = actor.id;
      }
    }
  });
  afterAll(async () => {
    await app.close();
  });

  async function fixture() {
    const { id } = await prisma.member.create({
      data: { memberNo: 'mp-v2-' + ++seq, ...memberIdentityData('合成档案' + seq) },
    });
    const path = '/api/admin/v1/members/' + id + '/profile';
    return {
      id,
      create: (data: object) =>
        request(httpServer(app)).post(path).set('Authorization', first).send(data),
      patch: (data: object, actor = first) =>
        request(httpServer(app)).patch(path).set('Authorization', actor).send(data),
      current: () => prisma.memberProfile.findUnique({ where: { memberId: id } }),
    };
  }

  it('旧建档和编辑即使格式也已过期仍明确提示刷新，零写入、零档案审计', async () => {
    const { create, patch, current } = await fixture();
    const old = { workArea: '原工作区', ...negative };
    const incompatible = [
      old,
      { ...old, writeProtocol: null },
      { ...old, writeProtocol: 2 },
      { ...old, writeProtocol: ['profile-v2'] },
      { ...old, writeProtocol: 'profile-v1', major: '' },
      { ...old, writeProtocol: 'profile-v3', extra: true },
      { ...old, expectedRevision: 0 },
      { writeMode: 'fill_empty', isVeteran: false },
    ];
    const audit = () => prisma.auditLog.count({ where: { resourceType: 'member_profile' } });
    for (const body of incompatible)
      expectBizError(await create(body), BizCode.MEMBER_PROFILE_WRITE_PROTOCOL_REQUIRED);
    expect(await current()).toBeNull();
    expect(await audit()).toBe(0);

    const created = await create({ ...protocol, major: '演练' }).expect(201);
    expect(created.body.data).toMatchObject({ ...empty, revision: 0 });
    const before = await current();
    for (const body of [...incompatible, { ...protocol, ...old }])
      expectBizError(await patch(body), BizCode.MEMBER_PROFILE_WRITE_PROTOCOL_REQUIRED);
    for (const revision of [true, '0', null, 1.5, -1, 2147483648])
      await patch({ ...old, ...protocol, expectedRevision: revision }).expect(400);
    await patch({ ...edit, ...old, revision: 0 }).expect(400);
    expect(await current()).toEqual(before);
    expect(await audit()).toBe(1);
  });

  it('提交只改工作区，四项未知不变；显式否、是、清空及同值无变化分别处理', async () => {
    const { create, patch, current } = await fixture();
    await create({ ...protocol, workArea: '原工作区' }).expect(201);
    await patch({ ...edit, workArea: '新工作区' }).expect(200);
    expect(await current()).toMatchObject({ workArea: '新工作区', ...empty, revision: 1 });
    const yes = Object.fromEntries(Object.keys(empty).map((k) => [k, true]));
    let revision = 1;
    for (const fields of [negative, yes, empty]) {
      const saved = await patch({ ...protocol, expectedRevision: revision, ...fields }).expect(200);
      revision++;
      expect(saved.body.data).toMatchObject({ ...fields, revision, privacyConsentSignedAt: null });
      const before = await current();
      await patch({ ...protocol, expectedRevision: revision, ...fields }).expect(200);
      expect(await current()).toEqual(before);
    }
  });

  it('两人用同一版保存，仅一笔成功。重复、冲突、补空后的过期编辑均不改动原值', async () => {
    const { create, patch, current } = await fixture();
    const created = await create({ ...protocol, major: '演练' }).expect(201);
    const writes = () =>
      prisma.auditLog.findMany({
        where: { resourceId: created.body.data.id, event: 'profile.write' },
        orderBy: { createdAt: 'asc' },
      });
    const changes = [{ workArea: '样本甲' }, { isVeteran: false }];
    const replies = await Promise.all([
      patch({ ...edit, ...changes[0] }),
      patch({ ...edit, ...changes[1] }, second),
    ]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = replies[0].status === 200 ? 0 : 1;
    expectBizError(replies[1 - winner], BizCode.MEMBER_PROFILE_REVISION_CONFLICT);
    expect(await current()).toMatchObject({
      ...empty,
      workArea: null,
      ...changes[winner],
      revision: 1,
    });
    expectBizError(
      await patch({ ...edit, ...changes[winner] }),
      BizCode.MEMBER_PROFILE_REVISION_CONFLICT,
    );
    const trace = await writes();
    expect(trace).toHaveLength(2);
    expect(trace[1].context).toMatchObject({
      extra: { changedFields: Object.keys(changes[winner]) },
    });
    expect(JSON.stringify(trace)).not.toContain('样本甲');

    await patch({ ...protocol, writeMode: 'fill_empty', volunteerNo: '000120' }).expect(200);
    const before = await current();
    expect(before).toMatchObject({ revision: 2 });
    expectBizError(
      await patch({ ...protocol, expectedRevision: 1, major: null }),
      BizCode.MEMBER_PROFILE_REVISION_CONFLICT,
    );
    expectBizError(
      await patch({
        ...protocol,
        writeMode: 'fill_empty',
        volunteerNo: '000120',
        hasVehicle: false,
      }),
      BizCode.MEMBER_PROFILE_FILL_CONFLICT,
    );
    expect(await current()).toEqual(before);
    expect(await writes()).toHaveLength(3);
  });

  it('同一毫秒的其他写入也推进版本，不能用旧快照覆盖', async () => {
    const { create, patch, current } = await fixture();
    await create({ ...protocol, workArea: '原工作区' }).expect(201);
    const before = await current();
    const changed = await prisma.memberProfile.update({
      where: { id: before!.id },
      data: { revision: 0, updatedAt: before!.updatedAt, workArea: '其他写入' },
    });
    expect(changed).toMatchObject({ revision: 1, updatedAt: before!.updatedAt });
    expectBizError(
      await patch({ ...edit, workArea: '旧快照' }),
      BizCode.MEMBER_PROFILE_REVISION_CONFLICT,
    );
    expect(await current()).toEqual(changed);
  });

  it.each(['ordinary', 'fill_empty'])('档案行锁等待期间撤权，%s 必须重新核权', async (mode) => {
    await grantBizAdminToUser(app, editorId, roleId, { includeLegacyActivityActions: false });
    const { id, create, current, patch } = await fixture();
    const saved = await create({ ...protocol, major: '锁后重读' }).expect(201);
    const before = await current();
    let pending!: Promise<Response>;
    await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM "MemberProfile" WHERE "memberId" = ${id} FOR UPDATE`;
      const options = mode === 'ordinary' ? edit : { ...protocol, writeMode: 'fill_empty' };
      pending = patch({ ...options, workArea: '不应写入' }, second).then((r) => r);
      await waitFor(
        async () => {
          const [row] = await prisma.$queryRaw<{ waiting: boolean }[]>`
          SELECT EXISTS(SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND ${locked.pid}::int = ANY(pg_blocking_pids(pid))
            AND query LIKE '%MemberProfile%' AND query LIKE '%FOR UPDATE%') AS waiting`;
          return row.waiting;
        },
        { timeoutMs: 2500 },
      );
      const result = await tx.roleBinding.updateMany({
        where: {
          principalType: 'USER',
          principalId: editorId,
          roleId,
          scopeType: 'GLOBAL',
          deletedAt: null,
        },
        data: { status: 'ENDED', endedAt: new Date(), deletedAt: new Date() },
      });
      expect(result.count).toBe(1);
    });
    expectBizError(await pending, BizCode.RBAC_FORBIDDEN);
    expect(await current()).toEqual(before);
    expect(
      await prisma.auditLog.count({
        where: { event: 'profile.write', resourceId: saved.body.data.id },
      }),
    ).toBe(1);
  });
});
