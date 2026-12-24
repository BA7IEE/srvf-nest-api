import { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { acquireSmsIssueLocks } from '../sms/sms-issue-lock';
import { MAINLAND_PHONE_PATTERN } from '../sms/sms.constants';

// 调用方已持有 User 行锁。先锁号码，再处理短信记录，避免与并发发码交错。
// 即使旧账号曾录入非大陆号码，也应能停用并撤销该账号的凭据。
export async function lockLoginPhones(tx: Prisma.TransactionClient, phones: (string | null)[]) {
  const ordered = [...new Set(phones.filter((p): p is string => p !== null))].sort();
  for (const phone of ordered) {
    if (MAINLAND_PHONE_PATTERN.test(phone)) {
      await acquireSmsIssueLocks(tx, phone, 'MEMBER_PHONE_CHANGE');
    }
  }
  return ordered;
}

// 在原账号的事务中推进 access 下限，撤销待消费及已验待提交的短信。
// 同秒内停用、恢复也严格向前。refresh 由调用方沿用各自既有原因和审计。
export async function revokeLoginCredentials(
  tx: Prisma.TransactionClient,
  userId: string,
  replacement?: { phone: string; codeId: string },
) {
  const [user] = await tx.$queryRaw<Array<{ phone: string | null }>>(Prisma.sql`
    UPDATE "User" SET "loginValidFrom" = GREATEST(
      date_trunc('second', clock_timestamp() AT TIME ZONE 'UTC') + interval '1 second',
      "loginValidFrom" + interval '1 second')
    WHERE "id" = ${userId} RETURNING "phone"`);
  if (!user) throw new BizException(BizCode.USER_NOT_FOUND);
  const phones = await lockLoginPhones(tx, [user.phone, replacement?.phone ?? null]);
  await invalidatePhoneCodes(tx, phones, userId, replacement?.codeId);
}

// 仅撤销与本次身份交接有关的在途验证。调用方已经按序锁住号码。
export async function invalidatePhoneCodes(
  tx: Prisma.TransactionClient,
  phones: string[],
  userId: string,
  exceptId?: string,
) {
  await tx.smsVerificationCode.updateMany({
    where: {
      OR: [{ userId }, { phone: { in: phones } }],
      supersededAt: null,
      expiresAt: { gt: new Date() },
      ...(exceptId && { id: { not: exceptId } }),
    },
    data: { supersededAt: new Date() },
  });
}

// 消费在独立事务（错误次数不能被业务回滚）。落库或签发时再查一次，
// 关闭验码成功后排队、在此期间已停用再启用或换号的窗口。
export async function requireConsumedCode(
  tx: Prisma.TransactionClient,
  codeId: string,
  userId: string | null,
) {
  const live = await tx.smsVerificationCode.findFirst({
    where: {
      id: codeId,
      userId,
      consumedAt: { not: null },
      supersededAt: null,
      expiresAt: { gt: new Date() },
    },
    select: { id: true },
  });
  if (!live) throw new BizException(BizCode.SMS_CODE_INVALID);
}
