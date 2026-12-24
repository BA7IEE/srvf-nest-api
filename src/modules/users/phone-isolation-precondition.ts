import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { lockAuthSessionUser } from '../auth/auth-session-lock';
import type {
  IdentityStepUpService,
  StepUpCredentialSnapshotInput,
} from '../auth/identity-step-up.service';
import { lockAndReadLiveMemberLifecycle } from '../members/member-lifecycle-lock';

// 非授权凭据。仅用于已授权的管理员 DELETE，确认仍是同轮隔离、同一个人及原绑定。
export function phoneIsolationVersion(
  actorId: string,
  target: StepUpCredentialSnapshotInput & {
    memberId: string | null;
    loginSecurity: { loginValidFrom: Date | null; phoneChangeHold: boolean } | null;
    wecomIdentityVersion: number;
  },
  steps: IdentityStepUpService,
) {
  if (
    !target.loginSecurity?.phoneChangeHold ||
    !target.loginSecurity.loginValidFrom ||
    !target.memberId
  )
    return null;
  return createHash('sha256')
    .update(
      JSON.stringify([
        actorId,
        target.memberId,
        target.wecomIdentityVersion,
        steps.computeCredentialSnapshot(target),
      ]),
    )
    .digest('hex');
}

// 原用户管理页不传版本时仍走原有清除流程。换号页提交时，Member → 按序锁账号，
// 与换号共用锁顺序，避免排队中的旧解绑误删另一名管理员刚刚核实并保留的绑定。
export async function lockPhoneIsolation(
  tx: Prisma.TransactionClient,
  actorId: string,
  id: string,
  version: string,
  steps: IdentityStepUpService,
) {
  const link = await tx.user.findFirst({
    where: { id, deletedAt: null },
    select: { memberId: true },
  });
  if (
    !link?.memberId ||
    (await lockAndReadLiveMemberLifecycle(tx, link.memberId))?.status !== 'ACTIVE'
  )
    throw new BizException(BizCode.MEMBER_PHONE_CHANGE_STALE);
  for (const userId of [actorId, id].sort()) await lockAuthSessionUser(tx, userId);
  const actor = await tx.user.findFirst({
    where: { id: actorId, deletedAt: null, status: 'ACTIVE', role: 'SUPER_ADMIN' },
    select: { memberId: true },
  });
  if (
    !actor ||
    actor.memberId === link.memberId ||
    !(await tx.permission.findUnique({
      where: { code: 'member.change.login-phone' },
      select: { id: true },
    }))
  )
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  const target = await tx.user.findFirst({
    where: { id, deletedAt: null, memberId: link.memberId, status: 'DISABLED', role: 'USER' },
    select: {
      id: true,
      memberId: true,
      wecomIdentityVersion: true,
      passwordHash: true,
      phone: true,
      phoneVerifiedAt: true,
      loginSecurity: { select: { loginValidFrom: true, phoneChangeHold: true } },
      openid: true,
      status: true,
      deletedAt: true,
    },
  });
  if (!target || phoneIsolationVersion(actorId, target, steps) !== version)
    throw new BizException(BizCode.MEMBER_PHONE_CHANGE_STALE);
}
