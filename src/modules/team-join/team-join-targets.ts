import { OrganizationStatus, type Prisma } from '@prisma/client';

import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import {
  TEAM_JOIN_DEFAULT_MAX_TARGET_ORGS,
  TEAM_JOIN_MAX_TARGET_ORGS,
} from './team-join.constants';

export async function validateTargetOrgsOrThrow(
  orgIds: string[],
  cycle: { openOrganizationIds: unknown; maxTargetOrgs: number | null },
  tx: Prisma.TransactionClient,
): Promise<string[]> {
  const unique = [...new Set(orgIds)];
  // 旧轮可能存有 > 当前硬上限的历史配置;不订正存量行,所有新写校验按有效上限钳制。
  const maxTargetOrgs = Math.min(
    cycle.maxTargetOrgs ?? TEAM_JOIN_DEFAULT_MAX_TARGET_ORGS,
    TEAM_JOIN_MAX_TARGET_ORGS,
  );
  if (unique.length > maxTargetOrgs) {
    throw new BizException(BizCode.TEAM_JOIN_DEPARTMENT_NOT_ELIGIBLE);
  }
  const orgs = await tx.organization.findMany({
    where: { id: { in: unique }, deletedAt: null },
    select: { id: true, status: true },
  });
  if (orgs.length !== unique.length) {
    throw new BizException(BizCode.ORGANIZATION_NOT_FOUND);
  }
  if (orgs.some((org) => org.status !== OrganizationStatus.ACTIVE)) {
    throw new BizException(BizCode.ORGANIZATION_INACTIVE);
  }
  const openOrganizationIds = Array.isArray(cycle.openOrganizationIds)
    ? (cycle.openOrganizationIds as string[])
    : [];
  if (
    openOrganizationIds.length > 0 &&
    unique.some((orgId) => !openOrganizationIds.includes(orgId))
  ) {
    throw new BizException(BizCode.TEAM_JOIN_DEPARTMENT_NOT_ELIGIBLE);
  }
  return unique;
}
