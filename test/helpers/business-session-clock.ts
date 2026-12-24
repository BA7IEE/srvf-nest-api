import { Prisma } from '@prisma/client';
import * as session from '../../src/modules/auth/auth-session-clock';

let clock: jest.SpyInstance<Prisma.Sql, []> | undefined;

// 活动与招新用例会前进或回拨数年，显式冻结业务日期时也同步签发与撤销使用的时间。
// SQL 仍由 PostgreSQL 在行锁内计算，保留截止时间和 JWT 签名、过期校验。
// HTTP、Prisma 及 Node 调度保持真实，不影响未调用本夹具的认证用例。
export function freezeSystemTime(now: Date): void {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
  clock = jest
    .spyOn(session, 'sessionClock')
    .mockReturnValue(Prisma.sql`to_timestamp(${now.getTime()}::double precision / 1000)`);
}

export function restoreSystemTime(): void {
  clock?.mockRestore();
  clock = undefined;
  jest.useRealTimers();
}
