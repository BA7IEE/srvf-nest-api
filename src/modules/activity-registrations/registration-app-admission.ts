import { MemberStatus, Prisma, type Role, UserStatus } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';

// 与报名命令相同的锁序。旧自助报名须等保险来源和 Member 锁就绪后再锁 User。
export async function lockRegistrationAppRole(
  tx: Prisma.TransactionClient,
  userId: string,
  memberId: string,
): Promise<Role> {
  const members = await tx.$queryRaw<
    Array<{ status: MemberStatus; deletedAt: Date | null }>
  >(Prisma.sql`
    SELECT "id", "status", "deletedAt" FROM "Member"
    WHERE "id" = ${memberId}
    FOR SHARE
  `);
  if (
    members.length !== 1 ||
    members[0].deletedAt !== null ||
    members[0].status !== MemberStatus.ACTIVE
  ) {
    throw new BizException(BizCode.FORBIDDEN);
  }
  return lockRegistrationUserBinding(tx, userId, memberId);
}

export async function lockRegistrationUserBinding(
  tx: Prisma.TransactionClient,
  userId: string,
  memberId: string,
): Promise<Role> {
  const users = await tx.$queryRaw<
    Array<{ role: Role; status: UserStatus; deletedAt: Date | null }>
  >(Prisma.sql`
    SELECT "id", "status", "role", "deletedAt" FROM "User"
    WHERE "id" = ${userId}
      AND "memberId" = ${memberId}
    FOR SHARE
  `);
  if (users.length !== 1 || users[0].deletedAt !== null || users[0].status !== UserStatus.ACTIVE) {
    throw new BizException(BizCode.FORBIDDEN);
  }
  return users[0].role;
}
