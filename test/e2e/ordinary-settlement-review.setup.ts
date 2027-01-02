import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AttendanceConfig } from '../../src/config/app.config';
import { PrismaService } from '../../src/database/prisma.service';

// 六套独立应用各自指定合成部门。只写本次 Nest 实例中的配置对象，不写进程环境。
// 这些套件会把应用时钟拨回 2020 年，不能让数据库当前时间充当任期开始。
const startedAt = new Date('2019-01-01T00:00:00Z');

export async function designateReviewDepartment(app: INestApplication): Promise<string> {
  const department = await app.get(PrismaService).organization.create({
    data: { name: '合成审核部门', nodeTypeCode: 'functional-dept' },
    select: { id: true },
  });
  const attendance = app.get(ConfigService).getOrThrow<AttendanceConfig>('app.attendance');
  attendance.reviewOrganizationId = department.id;
  return department.id;
}

// 已有显式授权和撤权对照的正例只补这个前置，不另外授码。
export async function enrollReviewer(app: INestApplication, departmentId: string, userId: string) {
  const db = app.get(PrismaService);
  const { memberId } = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { memberId: true },
  });
  if (!memberId) throw new Error('合成审核人未绑定队员');
  const primary = await db.memberOrganizationMembership.findFirst({
    where: { memberId, membershipType: 'PRIMARY', status: 'ACTIVE', deletedAt: null },
    select: { organizationId: true },
  });
  if (primary) {
    if (primary.organizationId !== departmentId) throw new Error('不能覆盖原主归属');
    return;
  }
  await db.memberOrganizationMembership.create({
    data: { memberId, organizationId: departmentId, membershipType: 'PRIMARY', startedAt },
  });
}

export async function grantReview(
  app: INestApplication,
  departmentId: string,
  activityId: string,
  userId: string,
  stage: 'first' | 'final',
) {
  await enrollReviewer(app, departmentId, userId);
  const db = app.get(PrismaService);
  const action = `settlement-${stage}-review`;
  const code = `activity.${action}.record`;
  const permission = await db.permission.upsert({
    where: { code },
    create: { code, module: 'activity', action, resourceType: 'record' },
    update: {},
  });
  const roleCode = 'fixture-' + action;
  const role = await db.rbacRole.upsert({
    where: { code: roleCode },
    create: {
      code: roleCode,
      displayName: roleCode,
      rolePermissions: { create: { permissionId: permission.id } },
    },
    update: {},
  });
  await db.roleBinding.create({
    data: {
      principalType: 'USER',
      principalId: userId,
      roleId: role.id,
      scopeType: 'ACTIVITY',
      scopeActivityId: activityId,
      startedAt,
    },
  });
}
