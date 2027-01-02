import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { MembershipTermStateMachine } from '../member-departments/membership-term-state-machine';
import {
  lockAndReadLiveMemberLifecycle,
  lockLiveUserLifecycle,
} from '../members/member-lifecycle-lock';
import { lockOrganizationForMembershipWrite } from '../organizations/organization-membership-lock';

// 办理或重放先锁业务对象，再与调动、撤职和换绑共用 Member → User 行锁。
// 持锁后调用方必须重读当前账号，核对队员未换绑，并按实际版本重判本级权限。
export async function lockAttendanceReviewerIdentityInTx(
  tx: Prisma.TransactionClient,
  actor: CurrentUserPayload,
): Promise<void> {
  if (!actor.memberId) throw new BizException(BizCode.RBAC_FORBIDDEN);
  const member = await lockAndReadLiveMemberLifecycle(tx, actor.memberId);
  if (member?.status !== 'ACTIVE') throw new BizException(BizCode.RBAC_FORBIDDEN);
  if (!(await lockLiveUserLifecycle(tx, actor.id))) throw new BizException(BizCode.UNAUTHORIZED);
}

// 审核部门来自服务端指定的组织主键，与业务单的受理范围、任职和直接授码分别判断。
// 同一事务内组织停用、删除与办理互斥。无配置不能退化为任意在岗人员。
export async function assertAttendanceReviewerInTx(
  tx: Prisma.TransactionClient,
  actor: CurrentUserPayload,
  reviewOrganizationId: string | null | undefined,
): Promise<void> {
  if (!actor.memberId || !reviewOrganizationId) throw new BizException(BizCode.RBAC_FORBIDDEN);
  const department = await lockOrganizationForMembershipWrite(tx, reviewOrganizationId);
  if (department?.status !== 'ACTIVE') throw new BizException(BizCode.RBAC_FORBIDDEN);
  const membership = await tx.memberOrganizationMembership.findFirst({
    where: {
      ...MembershipTermStateMachine.effectiveWhere(new Date()),
      memberId: actor.memberId,
      organizationId: reviewOrganizationId,
      membershipType: 'PRIMARY',
    },
    select: { id: true },
  });
  if (!membership) throw new BizException(BizCode.RBAC_FORBIDDEN);
}
