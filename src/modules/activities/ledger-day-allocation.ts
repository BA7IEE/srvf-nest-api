import { Prisma } from '@prisma/client';

import { beijingDateOnly, splitSpanByBeijingDay } from '../../common/datetime/date-only.util';
import { GLOBAL_DAILY_CONTRIBUTION_CAP } from '../team-join/team-join.constants';
import { V6_DAILY_LIMITS, type V6Limit } from '../attendances/contribution-v6';
import type { V6LedgerBasis } from './contribution-v6-ledger';

// ===== 活动改造 v1.1 第 2 批第五刀:北京日拆分 + 日上限分配(纯函数)=====
//
// 🔴 **这一段是账本里"谁拿到分、谁被截掉"的全部算术。** 它错了不会报错 ——
//    会安静地产出一个看起来正常的账本。所以它被抽成**没有 DB、没有时钟、没有随机**
//    的纯函数,由 `ledger-day-allocation.spec.ts` 逐条钉住。
//
// ## 三件事,分成三个函数
//
//   ① `splitRecognizedIntoDays` —— 把一个人在一个场次上的**认定值**(recognized)
//      按北京自然日拆开(§3.21 / §5.12 ③)。
//   ② `allocateDailyCredit`   —— 在一个 (member, ledgerDate) 上按稳定服务顺序
//      分配日上限,算出 credited / cappedOut(§5.12 ⑤ + §3.24)。
//   ③ `dayTotalWithinCap`     —— 生效时的最终判定(§3.24 末句「日合计必须 0..3」)。
//
// ## 为什么拆的是「认定值」而不是「实际时长」
//
// §3.20 允许负责人把**认定**值调得与**计算**值不同(`adjustmentReason` 必填)。
// 账本记的是认定值。所以本模块拿服务段只当**权重**(哪一天占多少比例),
// 被分配的总量恒是 `recognizedServiceHours` / `recognizedContributionPoints`。
// ⇒ 逐日求和**恒等于**认定总量(最大余额法保证,见下),不会因为四舍五入丢分。
//
// ## 精度:全程整数「分」(hundredths),不碰浮点
//
// 四个金额列都是 `numeric(5,2)`。若用浮点做比例分配,`0.1 + 0.2 !== 0.3` 这类误差
// 会直接变成账面上的一分钱差额,而且只在某些数据上出现 —— 正是本刀最怕的
// "看起来正常的账"。故本模块内部一律用 `Math.round(value * 100)` 换算成整数分,
// 加减比较全在整数域完成,只在出口除回 100。
//
// ## 舍入:最大余额法(largest remainder),不是逐项四舍五入
//
// 逐项四舍五入的和**不等于**总量(3 天平分 1.00 分 ⇒ 0.33×3 = 0.99,丢 1 分)。
// 最大余额法先按整数分下取整,再把剩下的余数**按小数部分从大到小**逐个补 1 分,
// 平局时按输入顺序(已经是稳定序)—— 逐日求和恒等于总量,且完全确定性。

/** §3.24「日合计必须 0..3」的上限。复用全仓既有常量,❌ 不在本模块另立第二个 3。 */
export const LEDGER_DAILY_CREDIT_CAP_HUNDREDTHS = decimalToHundredths(
  GLOBAL_DAILY_CONTRIBUTION_CAP,
);

/** 一段服务时间。`endAt === null` = 开放段 —— 本模块直接忽略(没有签退就没有时长)。 */
export interface LedgerServiceSpan {
  readonly startAt: Date;
  readonly endAt: Date | null;
  readonly contributionEligible?: boolean;
}

export interface LedgerDaySplitInput {
  readonly spans: readonly LedgerServiceSpan[];
  readonly v6?: V6LedgerBasis;
  /** 认定服务时长(小时,2 位小数)。 */
  readonly recognizedServiceHours: number;
  /** 认定贡献值(2 位小数)。 */
  readonly recognizedContributionPoints: number;
  /** §3.21 `stableOrderKey`:同起点时的确定性 tiebreaker,由调用方给出。 */
  readonly stableOrderKey: string;
}

export interface LedgerDaySplitRow {
  readonly ledgerDate: Date;
  readonly serviceHours: number;
  readonly recognizedPoints: number;
  /** 该日服务的最早起点(§3.21 `sequenceStartAt`,日内排序第一键)。 */
  readonly sequenceStartAt: Date;
  readonly stableOrderKey: string;
}

/**
 * 拆分结果。
 *
 * `no_service_day` = **有非零认定值却一天都归不上**(一条闭合服务段都没有)。
 * 这时**不许**猜一个日期:随手挂到活动日/场次日等于发明一个从未发生过的服务事实,
 * 而且会直接改变该队员当日的上限分配。调用方必须拒绝(20078)。
 */
export type LedgerDaySplitOutcome =
  | { readonly kind: 'split'; readonly rows: readonly LedgerDaySplitRow[] }
  | { readonly kind: 'no_service_day' };

export interface NativeContributionDay {
  readonly ledgerDate: Date;
  readonly recognizedPoints: string;
  readonly sequenceStartAt: Date;
}

/** E4 contribution dates are already frozen from classified coverage, independent of service hours. */
export function splitNativeRecognizedIntoDays(
  input: LedgerDaySplitInput & { readonly contributionDays: readonly NativeContributionDay[] },
): LedgerDaySplitOutcome {
  const service = splitRecognizedIntoDays({ ...input, recognizedContributionPoints: 0 });
  if (service.kind === 'no_service_day') return service;
  const rows = new Map(service.rows.map((row) => [row.ledgerDate.getTime(), row]));
  const seen = new Set<number>();
  let contributionHundredths = 0;
  for (const day of input.contributionDays) {
    const date = day.ledgerDate.getTime();
    if (
      !Number.isFinite(date) ||
      day.ledgerDate.toISOString().slice(11) !== '00:00:00.000Z' ||
      !Number.isFinite(day.sequenceStartAt.getTime()) ||
      beijingDateOnly(day.sequenceStartAt).getTime() !== date ||
      seen.has(date) ||
      !/^(?:0|[1-9][0-9]{0,2})\.[0-9]{2}$/u.test(day.recognizedPoints)
    )
      throw new TypeError('native contribution day proof is not canonical');
    seen.add(date);
    const hundredths = decimalToHundredths(day.recognizedPoints);
    contributionHundredths += hundredths;
    rows.set(date, {
      ledgerDate: day.ledgerDate,
      serviceHours: rows.get(date)?.serviceHours ?? 0,
      recognizedPoints: fromHundredths(hundredths),
      sequenceStartAt: day.sequenceStartAt,
      stableOrderKey: input.stableOrderKey,
    });
  }
  if (contributionHundredths !== toHundredths(input.recognizedContributionPoints))
    throw new TypeError('native contribution days do not conserve the recognized result');
  return {
    kind: 'split',
    rows: [...rows.values()].sort(
      (left, right) => left.ledgerDate.getTime() - right.ledgerDate.getTime(),
    ),
  };
}

export function splitRecognizedIntoDays(input: LedgerDaySplitInput): LedgerDaySplitOutcome {
  const hoursHundredths = toHundredths(input.recognizedServiceHours);
  const pointsHundredths = toHundredths(input.recognizedContributionPoints);

  // 权重 = 每个北京自然日实际占用的毫秒数(开放段没有时长,不参与)。
  const millisecondsByDate = new Map<number, number>();
  const eligibleByDate = new Map<number, number>();
  const earliestStartByDate = new Map<number, number>();
  for (const span of input.spans) {
    if (span.endAt === null) continue;
    for (const slice of splitSpanByBeijingDay(span.startAt, span.endAt)) {
      const key = slice.ledgerDate.getTime();
      millisecondsByDate.set(key, (millisecondsByDate.get(key) ?? 0) + slice.milliseconds);
      if (input.v6 && span.contributionEligible !== false)
        eligibleByDate.set(key, (eligibleByDate.get(key) ?? 0) + slice.milliseconds);
      const previousStart = earliestStartByDate.get(key);
      const sliceStart = slice.startAt.getTime();
      if (previousStart === undefined || sliceStart < previousStart) {
        earliestStartByDate.set(key, sliceStart);
      }
    }
  }

  if (millisecondsByDate.size === 0) {
    // 零认定值 + 零服务日是**合法**形态(缺勤 / 请假 / early_departure_zero):
    // 它就是"这个人这一场没有账可入",不写任何分录。
    if (hoursHundredths === 0 && pointsHundredths === 0) return { kind: 'split', rows: [] };
    return { kind: 'no_service_day' };
  }

  // 稳定序:按 ledgerDate 升序。分配顺序必须确定性,否则最大余额法的平局处置会漂。
  const dates = [...millisecondsByDate.keys()].sort((a, b) => a - b);
  const weights = dates.map((key) => millisecondsByDate.get(key) ?? 0);

  const hoursByDay = distributeByWeight(hoursHundredths, weights);
  // 逐日建议未经改动且仍对应原服务日时保留分档结果。人工修改总分或更正
  // 有效区间后，仅重新分摊核定总分。工时始终由上面的原有算法分配。
  const frozen = input.v6?.days;
  const unchanged =
    frozen &&
    frozen.length === eligibleByDate.size &&
    frozen.every((day) => eligibleByDate.get(day.date) === day.milliseconds) &&
    frozen.reduce((sum, day) => sum + day.hundredths, 0) === pointsHundredths;
  const contributionWeights = input.v6
    ? dates.map((date) => eligibleByDate.get(date) ?? 0)
    : weights;
  if (pointsHundredths > 0 && !contributionWeights.some((value) => value > 0))
    return { kind: 'no_service_day' };
  const initialByDay = unchanged
    ? new Map(frozen.map((day) => [day.date, day.hundredths]))
    : undefined;
  const pointsByDay = initialByDay
    ? dates.map((date) => initialByDay.get(date) ?? 0)
    : distributeByWeight(pointsHundredths, contributionWeights);

  return {
    kind: 'split',
    rows: dates.map((key, index) => ({
      ledgerDate: new Date(key),
      serviceHours: fromHundredths(hoursByDay[index]),
      recognizedPoints: fromHundredths(pointsByDay[index]),
      // 权重非零 ⇒ earliestStartByDate 必有值(两个 Map 同时写入)。
      sequenceStartAt: new Date(earliestStartByDate.get(key) as number),
      stableOrderKey: input.stableOrderKey,
    })),
  };
}

/** 参与日上限分配的一行(同一 member 同一 ledgerDate 内的一条服务日记录)。 */
export interface LedgerDayCapCandidate {
  readonly limit?: V6Limit | null;
  readonly recognizedPoints: number;
  readonly sequenceStartAt: Date;
  readonly stableOrderKey: string;
}

export interface LedgerDayCapAllocation {
  readonly creditedPoints: number;
  readonly cappedOutPoints: number;
}

/**
 * §5.12 ⑤ + §3.24:在一个 (member, ledgerDate) 上按**稳定服务顺序**分配日上限。
 *
 * `priorCreditedPoints` = 该 member 该日**已 committed**的贡献值合计(基线)。
 * 先到的服务先拿额度,额度用完之后的认定值全部进 `cappedOutPoints`。
 *
 * 🔴 恒等式 `recognized = credited + cappedOut` 对每一行成立 ——
 *    这正是 DB 上 `participation_ledger_entry_balance_check` 的那条 CHECK,
 *    应用层与数据库两处同一口径(见 `ledger-day-allocation.spec.ts` ③)。
 *
 * ⚠️ 返回顺序**与入参顺序一致**(不是分配顺序):调用方按索引取回自己那一行。
 *    分配顺序在函数内部按 (sequenceStartAt, stableOrderKey) 排定,与入参书写顺序无关
 *    —— 否则同一批数据换个读取顺序就会换一份账。
 */
export function allocateDailyCredit(
  candidates: readonly LedgerDayCapCandidate[],
  priorCreditedPoints: number,
  priorByLimitHundredths?: ReadonlyMap<V6Limit, number>,
): LedgerDayCapAllocation[] {
  const usedByLimit = new Map(priorByLimitHundredths);
  const priorHundredths = toHundredths(priorCreditedPoints);
  // 基线本身可能已经等于(甚至因历史数据超过)上限 ⇒ 余额钳到 0,不出现负额度。
  let remaining = Math.max(0, LEDGER_DAILY_CREDIT_CAP_HUNDREDTHS - priorHundredths);

  const order = candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => {
      const byStart = a.candidate.sequenceStartAt.getTime() - b.candidate.sequenceStartAt.getTime();
      if (byStart !== 0) return byStart;
      const byKey = a.candidate.stableOrderKey.localeCompare(b.candidate.stableOrderKey);
      if (byKey !== 0) return byKey;
      return a.index - b.index;
    });

  const result: LedgerDayCapAllocation[] = new Array<LedgerDayCapAllocation>(candidates.length);
  for (const { candidate, index } of order) {
    const recognized = toHundredths(candidate.recognizedPoints);
    // 认定值为负在 §3.20 的 CHECK 下不可能出现;真出现时不许它"回吐额度"。
    const limit = candidate.limit;
    const used = limit ? (usedByLimit.get(limit) ?? 0) : 0;
    const available = limit ? Math.max(0, V6_DAILY_LIMITS[limit] - used) : remaining;
    const credited = Math.max(0, Math.min(recognized, remaining, available));
    if (limit) usedByLimit.set(limit, used + credited);
    remaining -= credited;
    result[index] = {
      creditedPoints: fromHundredths(credited),
      cappedOutPoints: fromHundredths(recognized - credited),
    };
  }
  return result;
}

/**
 * §3.24 末句的最终判定:生效后的日合计必须落在 0..3。
 *
 * 🔴 这是**跨行**不变量,第 1 批已实测「表级 CHECK 只看单行、trigger 求和在并发下骗人」
 *    ⇒ 刻意零 DB 执行位。调用方必须在 **member advisory lock 内、day-state `FOR UPDATE`
 *    之后**调用本函数(否则读到的 prior 是别人未提交的世界,判了等于没判)。
 */
export function dayTotalWithinCap(
  priorCreditedPoints: number,
  batchCreditedPoints: number,
): boolean {
  const total = toHundredths(priorCreditedPoints) + toHundredths(batchCreditedPoints);
  return total >= 0 && total <= LEDGER_DAILY_CREDIT_CAP_HUNDREDTHS;
}

/** 两位小数的金额 → 整数分。入口统一,免得比较时一半浮点一半整数。 */
export function toHundredths(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`账本金额必须是有限数,收到 ${String(value)}`);
  }
  return Math.round(value * 100);
}

export function fromHundredths(hundredths: number): number {
  return hundredths / 100;
}

/** `Prisma.Decimal` → 整数分。Decimal(5,2) 的取值范围内 `Number()` 无精度损失。 */
export function decimalToHundredths(value: Prisma.Decimal | number | string): number {
  return toHundredths(Number(value.toString()));
}

/** 整数分 → `Prisma.Decimal`,给写库用(避免把浮点直接交给驱动)。 */
export function hundredthsToDecimal(hundredths: number): Prisma.Decimal {
  return new Prisma.Decimal(hundredths).dividedBy(100);
}

/**
 * 将已给定的权重换算到同一整数单位。普通服务段是整数毫秒，分类贡献跨日也可能传入
 * 小数秒，因此以数值的十进制表示对齐小数位，避免再叠加一次浮点乘除误差。
 */
function integerWeights(weights: readonly number[]): bigint[] {
  if (weights.every(Number.isSafeInteger)) return weights.map((weight) => BigInt(weight));

  const decimals = weights.map((weight) => {
    const [significand, exponent = '0'] = String(weight).split('e');
    const [whole, fraction = ''] = significand.split('.');
    return { digits: BigInt(whole + fraction), power: Number(exponent) - fraction.length };
  });
  const commonPower = decimals.reduce((minimum, { power }) => Math.min(minimum, power), 0);
  return decimals.map(({ digits, power }) => digits * 10n ** BigInt(power - commonPower));
}

/**
 * 最大余额法把安全整数总量按有限非负权重分配，分配之和恒等于总量。
 * 先按比例向下取整，再将剩余单位按精确余数从大到小补齐。平局按输入顺序。
 */
export function distributeByWeight(total: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(total)) throw new RangeError('账本分摊总量必须是安全整数');
  if (weights.length === 0) return [];
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0)) {
    throw new RangeError('账本分摊权重必须是有限非负数');
  }
  const scaledWeights = integerWeights(weights);
  const weightSum = scaledWeights.reduce((sum, weight) => sum + weight, 0n);
  if (weightSum === 0n) {
    // 权重全零时保留原规则，全部归到输入第一项。
    const fallback = new Array<number>(weights.length).fill(0);
    fallback[0] = total;
    return fallback;
  }

  const units = BigInt(total);
  const shares = scaledWeights.map((weight, index) => {
    const numerator = units * weight;
    let remainder = numerator % weightSum;
    // BigInt 的商向零截断。把余数转成非负后，才能保留原来对负总量向下取整的规则。
    if (remainder < 0n) remainder += weightSum;
    return { index, floor: (numerator - remainder) / weightSum, remainder };
  });
  const remaining = units - shares.reduce((sum, share) => sum + share.floor, 0n);
  const result = shares.map(({ floor }) => Number(floor));
  // 剩余单位少于权重项数，每项至多补一单位。
  shares.sort((left, right) => {
    if (left.remainder !== right.remainder) return left.remainder > right.remainder ? -1 : 1;
    return left.index - right.index;
  });
  for (let index = 0; index < Number(remaining); index += 1) {
    result[shares[index].index] += 1;
  }
  return result;
}
