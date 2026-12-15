import type { Prisma } from '@prisma/client';
import { V6_DAILY_LIMITS, type V6Breakdown, type V6Limit } from '../attendances/contribution-v6';

export type V6LedgerBasis = { limit: V6Limit | null; days?: V6Breakdown['days'] };

function isLimit(value: unknown): value is V6Limit {
  return typeof value === 'string' && Object.hasOwn(V6_DAILY_LIMITS, value);
}

function isObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// 从已审核结果的快照读出分类。更正时不能再按可被修改的岗位、活动名或现配置猜分类。
export function readV6LedgerBasis(flags: Prisma.JsonValue): V6LedgerBasis | undefined {
  if (!isObject(flags) || flags.contributionV6 === undefined) return undefined;
  const source = flags.contributionV6;
  if (!isObject(source) || (source.limit !== null && !isLimit(source.limit))) {
    throw new TypeError('贡献分类快照无效，请核对结算版本');
  }
  if (source.days === undefined) return { limit: source.limit };
  if (!Array.isArray(source.days)) throw new TypeError('贡献日期快照无效');
  const seen = new Set<number>();
  const days = source.days.map((day) => {
    if (
      !isObject(day) ||
      typeof day.date !== 'number' ||
      !Number.isSafeInteger(day.date) ||
      seen.has(day.date) ||
      typeof day.milliseconds !== 'number' ||
      !Number.isSafeInteger(day.milliseconds) ||
      day.milliseconds <= 0 ||
      typeof day.hundredths !== 'number' ||
      !Number.isSafeInteger(day.hundredths) ||
      day.hundredths < 0
    )
      throw new TypeError('贡献日期或分值快照无效');
    seen.add(day.date);
    return { date: day.date, milliseconds: day.milliseconds, hundredths: day.hundredths };
  });
  return { limit: source.limit, days };
}

type Row = { memberId: string; ledgerDate: string; limit?: V6Limit | null };

// 只读取本批受分类上限约束的人员和日期。已经冲回的正负分录净额为零。
// 更正时剔除本次即将冲回的原始分录。已提交的其他活动即使同类也不能排除。
// 必须在日基线之后读取。并发入账会推进同一日的版本，提交时由现有日基线检查拒绝。
export async function readCommittedV6Credits(
  tx: Prisma.TransactionClient,
  byMemberDate: ReadonlyMap<string, readonly Row[]>,
  reversingIds: readonly string[] = [],
): Promise<Map<string, Map<V6Limit, number>>> {
  const pairs = [...byMemberDate].filter(([, rows]) => rows.some((row) => row.limit != null));
  const totals = new Map<string, Map<V6Limit, number>>();
  if (pairs.length === 0) return totals;
  const credits = await tx.$queryRaw<Array<{ key: string; category: string; hundredths: number }>>`
    SELECT p.day_key AS key, r."exceptionFlagsJson" #>> '{contributionV6,limit}' AS category,
           (SUM(e."creditedPointsDelta") * 100)::int AS hundredths
    FROM unnest(${pairs.map(([key]) => key)}::text[], ${pairs.map(([, rows]) => rows[0].memberId)}::text[],
                ${pairs.map(([, rows]) => rows[0].ledgerDate)}::text[]) AS p(day_key, member_id, ledger_date)
    JOIN "ParticipationLedgerEntry" e ON e."memberId" = p.member_id AND e."ledgerDate" = p.ledger_date::date
    JOIN "LedgerPostingBatch" b ON b.id = e."postingBatchId" AND b."statusCode" = 'committed'
    JOIN "ParticipantSettlementResultRevision" r ON r.id = e."resultRevisionId"
    WHERE e."entryTypeCode" IN ('contribution_credit','contribution_reversal')
      AND NOT (e.id = ANY(${[...reversingIds]}::text[]))
      AND r."exceptionFlagsJson" #>> '{contributionV6,limit}' IS NOT NULL
    GROUP BY p.day_key, r."exceptionFlagsJson" #>> '{contributionV6,limit}'
  `;
  for (const { key, category, hundredths } of credits) {
    if (!isLimit(category) || !Number.isSafeInteger(hundredths) || hundredths < 0)
      throw new TypeError('已入账分类合计无效，请核对贡献账本');
    const found = totals.get(key) ?? new Map<V6Limit, number>();
    found.set(category, hundredths);
    totals.set(key, found);
  }
  return totals;
}
