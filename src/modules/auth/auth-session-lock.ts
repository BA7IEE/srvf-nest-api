import { Prisma } from '@prisma/client';

type PrismaTx = Prisma.TransactionClient;

/**
 * The User row is the single cross-instance serialization point for every
 * refresh-token issuance, rotation, and revocation concerning that user.
 *
 * Callers that also own a higher-level aggregate lock must keep the repository
 * lock order (last-admin advisory / Member -> User -> refresh token rows).
 * Deleted users are deliberately included: delete/reopen flows must serialize
 * with an issuance that observed the user while it was still live.
 */
export async function lockAuthSessionUser(tx: PrismaTx, userId: string): Promise<boolean> {
  return (await lockSessionForIssuance(tx, userId)) !== null;
}

// 同一个 User 串行点。等到行锁后取数据库时钟，避免多台 API 的本地钟漂移。
// JWT 标准 iat 是整秒。遇到同一秒内刚撤销的用户，从该用户的新下限签发。
export async function lockSessionForIssuance(tx: PrismaTx, userId: string) {
  const [locked] = await tx.$queryRaw<Array<{ id: string; iat: number }>>(
    Prisma.sql`WITH locked AS MATERIALIZED (
      SELECT "id", "loginValidFrom" FROM "User" WHERE "id" = ${userId} FOR UPDATE
    )
    SELECT "id", GREATEST(floor(extract(epoch FROM clock_timestamp())),
      extract(epoch FROM "loginValidFrom"))::double precision AS "iat"
    FROM locked`,
  );
  return locked ?? null;
}
