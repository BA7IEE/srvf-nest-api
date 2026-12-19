import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { suggestV6, v6Scope, type V6Breakdown, type V6Participation } from './contribution-v6';

// 新活动冻结 legacy 制度时，SettlementDraftService 在生成结算草稿的事务内调用。
// 这里只预填规则分。入账准备按北京时间分日并计算可记分值，不能在这里重复封顶。
type PrismaTx = Prisma.TransactionClient;

type PrefillRecordLike = {
  roleCode: string;
  serviceHours: number;
  participation?: V6Participation;
};

@Injectable()
export class ContributionCalculator {
  // 有效的零分与没有匹配规则须分别处理，只有缺规则才阻塞送审。
  async applyContributionRulePrefill<T extends PrefillRecordLike>(
    records: T[],
    activityTypeCode: string,
    tx: PrismaTx,
  ): Promise<
    Array<T & { contributionPoints: number; hasEffectiveRule: boolean; breakdown?: V6Breakdown }>
  > {
    const rolesNeedingPrefill = [...new Set(records.map((record) => record.roleCode))];
    const candidates =
      rolesNeedingPrefill.length === 0
        ? []
        : await tx.contributionRule.findMany({
            where: {
              activityTypeCode,
              attendanceRoleCode: { in: rolesNeedingPrefill },
              status: 'ACTIVE',
              deletedAt: null,
            },
            select: {
              attendanceRoleCode: true,
              durationThreshold: true,
              pointsBelow: true,
              pointsAbove: true,
            },
          });
    const candidateByRole = new Map<string, (typeof candidates)[number]>();
    for (const candidate of candidates) {
      if (candidateByRole.has(candidate.attendanceRoleCode)) {
        throw new Error(
          `ContributionRule ACTIVE pair invariant violated: ${activityTypeCode} × ${candidate.attendanceRoleCode}`,
        );
      }
      candidateByRole.set(candidate.attendanceRoleCode, candidate);
    }

    const suggestions = suggestV6(
      records.flatMap(({ roleCode, participation }) => {
        const rule = candidateByRole.get(roleCode);
        if (!participation || !rule) return [];
        const scope = v6Scope(activityTypeCode, roleCode, rule.durationThreshold === null);
        return scope
          ? [
              {
                participation,
                role: roleCode,
                scope,
                suggest: (hours: number) => this.computePrefilledPoints(rule, hours),
              },
            ]
          : [];
      }),
    );
    return records.map((record) => {
      const rule = candidateByRole.get(record.roleCode);
      const breakdown = record.participation && suggestions.get(record.participation.identityId);
      return {
        ...record,
        breakdown,
        contributionPoints: breakdown
          ? breakdown.days.reduce((sum, day) => sum + day.hundredths, 0) / 100
          : this.computePrefilledPoints(rule, record.serviceHours),
        hasEffectiveRule: rule !== undefined,
      };
    });
  }

  protected computePrefilledPoints(
    chosen:
      | {
          durationThreshold: Prisma.Decimal | null;
          pointsBelow: Prisma.Decimal;
          pointsAbove: Prisma.Decimal | null;
        }
      | undefined,
    serviceHours: number,
  ): number {
    if (!chosen) {
      return 0;
    }
    const threshold = chosen.durationThreshold;
    let candidatePoints: number;
    if (threshold === null) {
      candidatePoints = Number(chosen.pointsBelow);
    } else if (serviceHours <= Number(threshold)) {
      candidatePoints = Number(chosen.pointsBelow);
    } else {
      candidatePoints =
        chosen.pointsAbove !== null ? Number(chosen.pointsAbove) : Number(chosen.pointsBelow);
    }
    // 保留 2 位小数(对齐 Decimal(5,2))。
    return Math.round(candidatePoints * 100) / 100;
  }
}
