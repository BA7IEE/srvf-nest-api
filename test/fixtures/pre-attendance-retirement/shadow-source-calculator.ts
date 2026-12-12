// Only for the historical E3 source-tuple tests. Never register as an application provider.
import type { Prisma } from '@prisma/client';
import { ContributionCalculator } from '../../../src/modules/attendances/contribution-calculator';
type PrismaTx = Prisma.TransactionClient;
type PrefillRecordLike = {
  roleCode: string;
  serviceHours: number;
};

export type ContributionLegacySource =
  | {
      sourceKindCode: 'matched';
      legacyRuleId: string;
      durationThreshold: Prisma.Decimal | null;
      pointsBelow: Prisma.Decimal;
      pointsAbove: Prisma.Decimal | null;
    }
  | {
      sourceKindCode: 'no_match';
      legacyRuleId: null;
      durationThreshold: null;
      pointsBelow: null;
      pointsAbove: null;
    };

export class ShadowSourceFixture extends ContributionCalculator {
  async applyContributionRulePrefillWithSource<T extends PrefillRecordLike>(
    records: T[],
    activityTypeCode: string,
    tx: PrismaTx,
  ): Promise<{
    records: Array<T & { contributionPoints: number }>;
    sources: ContributionLegacySource[];
  }> {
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
              id: true,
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

    const prefilled: Array<T & { contributionPoints: number }> = [];
    const sources: ContributionLegacySource[] = [];
    for (const record of records) {
      const chosen = candidateByRole.get(record.roleCode);
      prefilled.push({
        ...record,
        contributionPoints: this.computePrefilledPoints(chosen, record.serviceHours),
      });
      sources.push(
        chosen
          ? {
              sourceKindCode: 'matched',
              legacyRuleId: chosen.id,
              durationThreshold: chosen.durationThreshold,
              pointsBelow: chosen.pointsBelow,
              pointsAbove: chosen.pointsAbove,
            }
          : {
              sourceKindCode: 'no_match',
              legacyRuleId: null,
              durationThreshold: null,
              pointsBelow: null,
              pointsAbove: null,
            },
      );
    }
    return { records: prefilled, sources };
  }
}
