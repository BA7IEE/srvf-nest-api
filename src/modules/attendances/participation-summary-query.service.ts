import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import type { MemberLedgerTotalsBreakdown } from '../activities/ledger-query.service';
import { LedgerQueryService } from '../activities/ledger-query.service';
import {
  ParticipationTimeTruthQueryService,
  eligibleSecondsToServiceHours,
  sumOfficialEligibleSeconds,
} from '../activities/participation-time-truth-query.service';
import { RbacService } from '../permissions/rbac.service';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import { AppMyParticipationSummaryDto } from './dto/app/app-my-participation-summary.dto';
import type { MemberContributionSummaryDto } from './attendances.dto';
import { MemberParticipationSummaryDto } from './participation-summary.dto';

interface PositiveParticipationSummary {
  totalServiceHours: string;
  activityCount: number;
  recordCount: number;
  contributionPoints: string;
  /** 账本轴；贡献值取 committed credited 净额。 */
  ledgerTotals: MemberLedgerTotalsBreakdown;
}

@Injectable()
export class ParticipationSummaryQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly rbac: RbacService,
    private readonly appIdentity: AppIdentityResolver,
    private readonly ledgerQuery: LedgerQueryService,
    private readonly participationTimeTruth: ParticipationTimeTruthQueryService,
  ) {}

  private async assertCanReadMember(
    memberId: string,
    currentUser: CurrentUserPayload,
  ): Promise<void> {
    const action = 'attendance.read.sheet';
    const decision = await this.authz.explain(currentUser, action, {
      type: 'member',
      id: memberId,
    });
    if (decision.allow) return;
    if (decision.reason === 'resource_not_found' && (await this.rbac.can(currentUser, action))) {
      return;
    }
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }

  private async loadPositiveSummary(memberId: string): Promise<PositiveParticipationSummary> {
    const [ledgerTotals, counts, officialTime] = await Promise.all([
      this.ledgerQuery.loadMemberLedgerTotals(memberId),
      this.ledgerQuery.countCommittedParticipationForMember(memberId),
      this.prisma.$transaction(
        (tx) => this.participationTimeTruth.readOfficialTotalsInTx(tx, { memberIds: [memberId] }),
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      ),
    ]);
    return {
      totalServiceHours:
        officialTime === null
          ? ledgerTotals.committedServiceHours
          : eligibleSecondsToServiceHours(
              sumOfficialEligibleSeconds(officialTime.totals),
            ).toString(),
      activityCount: counts.activityCount,
      recordCount: counts.recordCount,
      contributionPoints: ledgerTotals.committedContributionPoints,
      ledgerTotals,
    };
  }

  async contributionForMemberAdmin(
    memberId: string,
    currentUser: CurrentUserPayload,
  ): Promise<MemberContributionSummaryDto> {
    await this.assertReadableMember(memberId, currentUser);
    const ledgerTotals = await this.ledgerQuery.loadMemberLedgerTotals(memberId);
    return { memberId, contributionPoints: ledgerTotals.committedContributionPoints, ledgerTotals };
  }

  private async assertReadableMember(
    memberId: string,
    currentUser: CurrentUserPayload,
  ): Promise<void> {
    await this.assertCanReadMember(memberId, currentUser);
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, deletedAt: null },
      select: { id: true },
    });
    if (!member) throw new BizException(BizCode.MEMBER_NOT_FOUND);
  }

  async forMemberAdmin(
    memberId: string,
    currentUser: CurrentUserPayload,
  ): Promise<MemberParticipationSummaryDto> {
    await this.assertReadableMember(memberId, currentUser);
    return { memberId, ...(await this.loadPositiveSummary(memberId)) };
  }

  async forCurrentMember(currentUser: CurrentUserPayload): Promise<AppMyParticipationSummaryDto> {
    const access = await this.appIdentity.resolve(currentUser);
    if (!access.canUseApp || access.member === null) {
      throw new BizException(BizCode.FORBIDDEN);
    }
    // self-scope 锁在 resolver 返回的本人 member.id，不接收任何 memberId 入参。
    return this.loadPositiveSummary(access.member.id);
  }
}
