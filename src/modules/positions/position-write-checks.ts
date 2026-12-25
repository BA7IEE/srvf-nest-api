import { Prisma, type OrganizationStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { RbacService } from '../permissions/rbac.service';

// 等待职务、规则或组织锁期间操作人可能停用、降级或撤权。包括原超级管理员在内均重读。
export async function requirePositionWriter(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  user: CurrentUserPayload,
  action: string,
  changingScope = false,
): Promise<CurrentUserPayload> {
  const actor = await tx.user.findFirst({
    where: { id: user.id, deletedAt: null, status: 'ACTIVE' },
    select: { id: true, username: true, status: true, memberId: true, role: true },
  });
  if (
    !actor ||
    !(await rbac.can(actor, action, undefined, tx)) ||
    (changingScope && !(await rbac.can(actor, 'org.read.node', undefined, tx)))
  ) {
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }
  return actor;
}

type Target = { code: string | null; nodeTypeCode: string; status: OrganizationStatus };

// 只在指定具体组织时调用。防止等待配置锁期间组织已被软删、停用或改为其他类型、编码。
export async function loadPositionTarget(
  tx: Prisma.TransactionClient,
  id: string,
  lock: boolean,
): Promise<Target | null> {
  if (!lock) {
    return tx.organization.findFirst({
      where: { id, deletedAt: null },
      select: { code: true, nodeTypeCode: true, status: true },
    });
  }
  const [row] = await tx.$queryRaw<Target[]>(Prisma.sql`
    SELECT "code", "nodeTypeCode", "status"
    FROM "Organization" WHERE "id" = ${id} AND "deletedAt" IS NULL FOR SHARE
  `);
  return row ?? null;
}
