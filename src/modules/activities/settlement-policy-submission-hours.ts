import type { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { validateManualHoursEvidence } from './settlement-hours-evidence-query';
import { readPolicyHours } from './settlement-policy-hours';

// 分类凭证已在外层锁内复核。旧稿不能凭说明跳过到离复验，也不在复制时静默换稿。
export async function validatePolicySubmissionHours(
  tx: Prisma.TransactionClient,
  activityId: string,
  timeRevisionId: string | null,
  rows: Parameters<typeof validateManualHoursEvidence>[2],
) {
  if (!timeRevisionId) throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY);
  const policy = await readPolicyHours(tx, activityId);
  const training = new Map<string, bigint>();
  for (let offset = 0; offset < rows.length; offset += 1000) {
    const facts = await validateManualHoursEvidence(
      tx,
      activityId,
      rows.slice(offset, offset + 1000),
      { requireServiceDay: false, policy, policySubmit: true },
    );
    for (const [id, f] of facts)
      if (f.training)
        training.set(
          id,
          f.segments.reduce(
            (ms, s) =>
              s.resultCode === 'valid' && s.checkOutAt
                ? ms + BigInt(s.checkOutAt.getTime() - s.checkInAt.getTime())
                : ms,
            0n,
          ),
        );
  }
  if (!training.size) return;
  const buckets = await tx.participantSettlementTimeBucket.findMany({
    where: { timeRevisionId, activityId },
    select: { participationIdentityId: true, categoryCode: true, rawRecognizedMilliseconds: true },
  });
  const proven = new Set<string>();
  for (const b of buckets) {
    if (!training.has(b.participationIdentityId) || b.rawRecognizedMilliseconds === 0n) continue;
    if (
      b.categoryCode !== 'training' ||
      training.get(b.participationIdentityId) !== b.rawRecognizedMilliseconds
    )
      throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);
    proven.add(b.participationIdentityId);
  }
  if (proven.size !== training.size) throw new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_STALE);
}
