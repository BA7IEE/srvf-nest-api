import { Prisma } from '@prisma/client';

// 签发与撤销共用数据库时钟。返回 SQL 表达式，执行时已进入 User 行锁内。
export function sessionClock(): Prisma.Sql {
  return Prisma.sql`clock_timestamp()`;
}
