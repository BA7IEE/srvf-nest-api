import type { Prisma } from '@prisma/client';
import { BizCode, REGISTRATION_MESSAGES } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { readRegistrationGender } from '../member-profiles/member-qualification-facts.service';

export function genderRestrictionError(
  requirement: string | null | undefined,
  gender: string | null | undefined,
) {
  if (requirement == null || requirement === 'any' || gender === requirement) return null;
  return gender
    ? BizCode.ACTIVITY_REGISTRATION_GENDER_MISMATCH
    : REGISTRATION_MESSAGES.missingGender;
}

// 沿用原先的预检顺序，不让缺失资料被后续表单或名额错误掩盖。
export async function assertRegistrationGender(
  tx: Prisma.TransactionClient,
  memberId: string,
  requirement: string | null,
) {
  if (requirement == null || requirement === 'any') return;
  const error = genderRestrictionError(requirement, await readRegistrationGender(tx, memberId));
  if (error) throw new BizException(error);
}

// 历史岗位不在场次志愿中。活动级空志愿无法证明选了哪个有条件的岗位。
export async function assertNoUnselectedRestrictedPosition(
  tx: Prisma.TransactionClient,
  activityId: string,
) {
  const restricted = await tx.activityPosition.findFirst({
    where: { activityId, deletedAt: null, genderRequirementCode: { not: 'any' } },
    select: { id: true },
  });
  if (restricted) throw new BizException(BizCode.ACTIVITY_POSITION_REQUIRED);
}
