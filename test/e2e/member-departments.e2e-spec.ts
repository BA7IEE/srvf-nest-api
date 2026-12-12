import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

describe('组织归属唯一写入口', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let superAdminAuth: string;
  let activeOrgIdA: string;
  let activeOrgIdB: string;
  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    await createTestUser(app, { username: 'md-su', role: Role.SUPER_ADMIN });
    superAdminAuth = (await loginAs(app, 'md-su')).authHeader;
    activeOrgIdA = (
      await prisma.organization.create({ data: { name: '组织甲', nodeTypeCode: 'team' } })
    ).id;
    activeOrgIdB = (
      await prisma.organization.create({
        data: { name: '组织乙', nodeTypeCode: 'team', parentId: activeOrgIdA },
      })
    ).id;
  });
  afterAll(async () => {
    await app.close();
  });

  it.each(['get', 'put', 'delete'] as const)(
    '即使有权限也不能通过旧部门入口 %s 读取或写入',
    async (method) => {
      const m = await prisma.member.create({
        data: { memberNo: 'md-' + method, ...memberIdentityData('停用入口') },
      });
      const url = '/api/admin/v1/members/' + m.id;
      const post = await request(httpServer(app))
        .post(url + '/memberships')
        .set('Authorization', superAdminAuth)
        .send({ organizationId: activeOrgIdA, membershipType: 'PRIMARY' })
        .expect(201);
      const old = request(httpServer(app))
        [method](url + '/department')
        .set('Authorization', superAdminAuth);
      if (method === 'put') old.send({ organizationId: activeOrgIdB });
      await old.expect(404);
      const rows = await prisma.memberOrganizationMembership.findMany({
        where: { memberId: m.id },
      });
      expect(rows).toMatchObject([
        {
          id: post.body.data.id,
          organizationId: activeOrgIdA,
          status: 'ACTIVE',
          membershipType: 'PRIMARY',
          deletedAt: null,
        },
      ]);
      const list = await request(httpServer(app))
        .get(url + '/memberships')
        .set('Authorization', superAdminAuth)
        .expect(200);
      expect(list.body.data).toMatchObject([
        { id: post.body.data.id, organizationId: activeOrgIdA },
      ]);
    },
  );
  describe('单归属约束 (partial unique index)', () => {
    it('DB 层:同 member 直接创建第二条 active 归属 → P2002', async () => {
      const m = await prisma.member.create({
        data: { memberNo: 'demo-md-uq-1', ...memberIdentityData('UQ') },
      });
      await prisma.memberOrganizationMembership.create({
        data: { memberId: m.id, organizationId: activeOrgIdA },
      });
      // 第二条 active(deletedAt=null)应被 partial unique index 拒绝
      await expect(
        prisma.memberOrganizationMembership.create({
          data: { memberId: m.id, organizationId: activeOrgIdB },
        }),
      ).rejects.toThrow(/Unique constraint/i);
    });

    it('软删旧归属后,再次 POST 同 organizationId → 创建新归属(不撞 partial unique)', async () => {
      const m = await prisma.member.create({
        data: { memberNo: 'demo-md-resu-1', ...memberIdentityData('ReSU') },
      });
      // 创建 + 软删
      const old = await prisma.memberOrganizationMembership.create({
        data: { memberId: m.id, organizationId: activeOrgIdA },
      });
      await prisma.memberOrganizationMembership.update({
        where: { id: old.id },
        data: { deletedAt: new Date() },
      });

      // 再次 POST 同 org → 应创建新归属(因为 partial unique index 仅约束 active)
      const res = await request(httpServer(app))
        .post(`/api/admin/v1/members/${m.id}/memberships`)
        .set('Authorization', superAdminAuth)
        .send({ organizationId: activeOrgIdA, membershipType: 'PRIMARY' });
      expect(res.status).toBe(201);
      expect(res.body.data.id).not.toBe(old.id);
      expect(res.body.data.organizationId).toBe(activeOrgIdA);
    });
  });
});
