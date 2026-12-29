import { type Prisma, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { lockUserMemberIdentityInTx } from '../users/user-active-identity.query';

type Tx = Prisma.TransactionClient;

/** One command, including its unique-conflict retry. Only the revocation marker spans reads. */
export class ActivityCreationLogin {
  private validFrom?: number | null;

  constructor(private readonly request: CurrentUserPayload) {}

  async current(tx: Tx) {
    const row = await tx.user.findFirst({
      where: notDeletedWhere({ id: this.request.id, status: UserStatus.ACTIVE }),
      select: {
        id: true,
        username: true,
        role: true,
        status: true,
        memberId: true,
        member: { select: { status: true, deletedAt: true } },
        loginSecurity: { select: { loginValidFrom: true, phoneChangeHold: true } },
      },
    });
    if (!row || row.loginSecurity?.phoneChangeHold) throw new BizException(BizCode.UNAUTHORIZED);
    const stamp = row.loginSecurity?.loginValidFrom?.getTime() ?? null;
    if (this.validFrom !== undefined && this.validFrom !== stamp)
      throw new BizException(BizCode.UNAUTHORIZED);
    this.validFrom = stamp;
    if (
      !row.memberId ||
      row.memberId !== this.request.memberId ||
      row.member?.status !== 'ACTIVE' ||
      row.member.deletedAt !== null
    )
      throw new BizException(BizCode.FORBIDDEN);
    // Reevaluate permission with the database role, including a still-authorized role change.
    const { id, username, role, status, memberId } = row;
    return { id, username, role, status, memberId };
  }

  /** Existing receipts always lock their activity before the account/member pair. */
  async lock(tx: Tx) {
    if (!this.request.memberId) throw new BizException(BizCode.FORBIDDEN);
    await lockUserMemberIdentityInTx(tx, {
      actorUserId: this.request.id,
      actorMemberId: this.request.memberId,
    });
    return this.current(tx);
  }
}

/** Lock by id first. The subsequent ordinary read still excludes deleted rows. */
export async function lockManagedDraftReceipt(tx: Tx, activityId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Activity" WHERE id = ${activityId} FOR SHARE
  `;
  if (!rows.length) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
}
