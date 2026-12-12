import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

// 新活动冻结 legacy 制度时，SettlementDraftService 在生成结算草稿的事务内调用。
// 这里只预填规则分。入账准备按北京时间分日并计算可记分值，不能在这里重复封顶。
type PrismaTx = Prisma.TransactionClient;

type PrefillRecordLike = {
  roleCode: string;
  serviceHours: number;
};

@Injectable()
export class ContributionCalculator {
  // 一个活动类型与角色只接受一条生效规则。无匹配返回 0，由草稿按业务条件列出阻塞项。
  async applyContributionRulePrefill<T extends PrefillRecordLike>(
    records: T[],
    activityTypeCode: string,
    tx: PrismaTx,
  ): Promise<Array<T & { contributionPoints: number }>> {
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

    const result: Array<T & { contributionPoints: number }> = [];
    for (const r of records) {
      const points = this.computePrefilledPoints(candidateByRole.get(r.roleCode), r.serviceHours);
      result.push({ ...r, contributionPoints: points });
    }
    return result;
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
