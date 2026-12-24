import { Prisma } from '@prisma/client';
import { sessionClock } from './auth-session-clock';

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
  const rows = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`,
  );
  return rows.length > 0;
}

// 仅在锁定 User 并复核身份后调用。记录账号签发过的最大秒数，供下一次撤销使用。
// 即使数据库时钟回拨，撤销下限也会越过曾签发的凭据。隔离时不签发。
export async function recordAccessIssuance(tx: PrismaTx, userId: string): Promise<number | null> {
  const [issued] = await tx.$queryRaw<Array<{ iat: number }>>(Prisma.sql`
    WITH instant AS MATERIALIZED (
      SELECT date_trunc('second', ${sessionClock()} AT TIME ZONE 'UTC') AS t
    ), marker AS (
      INSERT INTO "UserLoginSecurity" ("userId","lastIssuedAt")
      SELECT ${userId},t FROM instant WHERE true
      ON CONFLICT ("userId") DO UPDATE SET "lastIssuedAt" = GREATEST(
        "UserLoginSecurity"."lastIssuedAt",
        "UserLoginSecurity"."loginValidFrom",
        EXCLUDED."lastIssuedAt")
      WHERE NOT "UserLoginSecurity"."phoneChangeHold"
      RETURNING "loginValidFrom"
    )
    SELECT extract(epoch FROM GREATEST(instant.t,marker."loginValidFrom"))::double precision AS "iat"
      FROM instant CROSS JOIN marker`);
  return issued?.iat ?? null;
}
