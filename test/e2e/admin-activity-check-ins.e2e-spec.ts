import type { INestApplication } from '@nestjs/common';
import { BindingScopeType, PrincipalType, Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { grantBizAdminToUser, seedBizAdminPermissionsAndRole } from '../fixtures/biz-admin.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

const pastIso = (suffix: string): string => `${new Date().getUTCFullYear() - 1}-08-${suffix}`;

describe('Admin official service segment evidence', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let globalAuth: string;
  let scopedAuth: string;
  let bareAuth: string;

  let activityId: string;
  let outsideActivityId: string;
  let activityEndAt: Date;

  const collectionPath = (id = activityId): string => `/api/admin/v1/activities/${id}/check-ins`;

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);

    const globalUser = await createTestUser(app, {
      username: 'acf3-global',
      role: Role.ADMIN,
    });
    const scopedUser = await createTestUser(app, {
      username: 'acf3-scoped',
      role: Role.USER,
    });
    await createTestUser(app, { username: 'acf3-bare', role: Role.USER });

    const { bizAdminRoleId } = await seedBizAdminPermissionsAndRole(app);
    await grantBizAdminToUser(app, globalUser.id, bizAdminRoleId);

    const organization = await prisma.organization.create({
      data: { name: 'ACF3 组织', nodeTypeCode: 'team' },
      select: { id: true },
    });
    activityEndAt = new Date(pastIso('01T12:00:00.000Z'));
    const activity = await prisma.activity.create({
      data: {
        title: 'ACF3 主活动',
        activityTypeCode: 'acf3-type',
        organizationId: organization.id,
        startAt: new Date(pastIso('01T08:00:00.000Z')),
        endAt: activityEndAt,
        location: 'ACF3 场地',
        statusCode: 'published',
        isPublicRegistration: true,
      },
      select: { id: true },
    });
    activityId = activity.id;
    outsideActivityId = (
      await prisma.activity.create({
        data: {
          title: 'ACF3 范围外活动',
          activityTypeCode: 'acf3-type',
          organizationId: organization.id,
          startAt: new Date(pastIso('02T08:00:00.000Z')),
          endAt: new Date(pastIso('02T12:00:00.000Z')),
          location: 'ACF3 范围外场地',
          statusCode: 'published',
          isPublicRegistration: true,
        },
        select: { id: true },
      })
    ).id;

    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.USER,
        principalId: scopedUser.id,
        roleId: bizAdminRoleId,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activityId,
      },
    });

    globalAuth = (await loginAs(app, 'acf3-global')).authHeader;
    scopedAuth = (await loginAs(app, 'acf3-scoped')).authHeader;
    bareAuth = (await loginAs(app, 'acf3-bare')).authHeader;
  });

  afterAll(async () => {
    await app.close();
  });

  it('鉴权矩阵：未登录 401、无码 30100、ACTIVITY scoped 仅活动内可读、GLOBAL 保留真实 404', async () => {
    expectBizError(await request(httpServer(app)).get(collectionPath()), BizCode.UNAUTHORIZED);
    expectBizError(
      await request(httpServer(app)).get(collectionPath()).set('Authorization', bareAuth),
      BizCode.RBAC_FORBIDDEN,
    );

    expectBizError(
      await request(httpServer(app))
        .get(collectionPath(outsideActivityId))
        .set('Authorization', scopedAuth),
      BizCode.RBAC_FORBIDDEN,
    );

    const missingId = 'cl000000000000000000missing';
    expectBizError(
      await request(httpServer(app))
        .get(collectionPath(missingId))
        .set('Authorization', globalAuth),
      BizCode.ACTIVITY_NOT_FOUND,
    );
  });
});
