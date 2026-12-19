import type { Prisma } from '@prisma/client';
import { readV6LedgerBasis } from '../../src/modules/activities/contribution-v6-ledger';

// 初次批量生成后，每个应结算身份必须恰有一条结果。缺行由应有人数减去已认定数检出。
// 只接纳明确的计分依据。真正的阻塞、未知字段和损坏的快照都不能被当作正常结果。
export async function countResolvedDraftItems(
  db: Pick<Prisma.TransactionClient, 'participantSettlementResultRevision'>,
  settlementVersionId: string,
): Promise<number> {
  const rows = await db.participantSettlementResultRevision.findMany({
    where: { settlementVersionId },
    select: { participationIdentityId: true, exceptionFlagsJson: true },
  });
  const identities = new Set(rows.map((row) => row.participationIdentityId));
  if (identities.size !== rows.length) throw new Error('初始草稿同一参与身份有多条结果');
  return rows.filter((row) => isResolvedDraftFlags(row.exceptionFlagsJson)).length;
}

export function isResolvedDraftFlags(flags: Prisma.JsonValue): boolean {
  if (flags === null) return true;
  if (typeof flags !== 'object' || Array.isArray(flags) || Object.keys(flags).length !== 1)
    return false;
  if (flags.contributionRuleResult === 'explicit_zero') return true;
  return readV6LedgerBasis(flags)?.days !== undefined;
}
