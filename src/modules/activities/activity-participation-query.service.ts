import { draftVisibility } from './activity-draft-privacy';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import type { ResourceRef } from '../authz/authz.types';
import { ACTIVITY_REGISTRATION_STATUS } from '../activity-registrations/activity-registration-state-machine';
import { ActivityFeedbacksQueryService } from '../activity-feedbacks/activity-feedbacks-query.service';
import { LedgerQueryService } from './ledger-query.service';
import { decimalToHundredths, hundredthsToDecimal } from './ledger-day-allocation';
import { RbacService } from '../permissions/rbac.service';
import {
  ActivityParticipationSummaryDto,
  ActivityReconciliationDto,
} from './activity-participation.dto';
import {
  buildActivityAttendanceCounts,
  buildOfficialDurationHistogram,
} from './activity-participation-metrics';
import { toMemberLabelFields } from '../../common/identity/member-label.util';
import {
  ParticipationTimeTruthQueryService,
  eligibleSecondsToServiceHours,
  sumOfficialEligibleSeconds,
} from './participation-time-truth-query.service';

/**
 * 「活动 × 队员」小计 → 活动两轴总计。**整数分累加**,不用浮点 ——
 * 逐队员字符串直接 `Number` 相加会在末位漂出 `5.000000000000001`。
 */
function foldActivityTotals(
  byMember: ReadonlyMap<string, { serviceHours: string; creditedPoints: string }>,
): { totalServiceHours: string; totalContributionPoints: string } {
  let serviceHundredths = 0;
  let creditedHundredths = 0;
  for (const totals of byMember.values()) {
    serviceHundredths += decimalToHundredths(totals.serviceHours);
    creditedHundredths += decimalToHundredths(totals.creditedPoints);
  }
  return {
    totalServiceHours: hundredthsToDecimal(serviceHundredths).toString(),
    totalContributionPoints: hundredthsToDecimal(creditedHundredths).toString(),
  };
}

const PARTICIPATION_READ_ACTIONS = [
  'attendance.read.sheet',
  'activity-registration.read.record',
] as const;

@Injectable()
export class ActivityParticipationQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly rbac: RbacService,
    private readonly feedbacks: ActivityFeedbacksQueryService,
    private readonly ledgerQuery: LedgerQueryService,
    private readonly participationTimeTruth: ParticipationTimeTruthQueryService,
  ) {}

  private async readOfficialTime(activityId: string) {
    return this.prisma.$transaction(
      (tx) => this.participationTimeTruth.readOfficialTotalsInTx(tx, { activityIds: [activityId] }),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async assertCanReadActivity(
    currentUser: CurrentUserPayload,
    activityId: string,
  ): Promise<void> {
    const ref: ResourceRef = { type: 'activity', id: activityId };
    for (const action of PARTICIPATION_READ_ACTIONS) {
      const decision = await this.authz.explain(currentUser, action, ref);
      if (decision.allow) continue;
      if (decision.reason === 'resource_not_found' && (await this.rbac.can(currentUser, action))) {
        continue;
      }
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
  }

  private async findActivityOrThrow(
    activityId: string,
    currentUser: CurrentUserPayload,
  ): Promise<{ id: string; statusCode: string }> {
    const activity = await this.prisma.activity.findFirst({
      where: { id: activityId, deletedAt: null, AND: draftVisibility(currentUser.memberId) },
      select: { id: true, statusCode: true },
    });
    if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    return activity;
  }

  /** Read committed service hours and credited points, grouped by member. */
  private async loadCommittedTotalsByMember(
    activityId: string,
  ): Promise<Map<string, { serviceHours: string; creditedPoints: string }>> {
    const rows = await this.ledgerQuery.sumCommittedByMemberForActivities([activityId]);
    return new Map(
      rows.map((row) => [
        row.memberId,
        { serviceHours: row.serviceHours, creditedPoints: row.creditedPoints },
      ]),
    );
  }

  async reconciliation(
    activityId: string,
    currentUser: CurrentUserPayload,
  ): Promise<ActivityReconciliationDto> {
    await this.assertCanReadActivity(currentUser, activityId);
    const activity = await this.findActivityOrThrow(activityId, currentUser);
    if (activity.statusCode !== 'completed') {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }

    // Join the live registration roster to official service segments without per-member queries.
    const [allRegistrations, segments, officialTime, committedByMember] = await Promise.all([
      this.prisma.activityRegistration.findMany({
        where: {
          activityId,
          deletedAt: null,
        },
        select: {
          id: true,
          memberId: true,
          statusCode: true,
          member: { select: { memberNo: true, realName: true, nickname: true } },
        },
        orderBy: [{ registeredAt: 'asc' }, { id: 'asc' }],
      }),
      this.readActivitySegments(activityId),
      this.readOfficialTime(activityId),
      this.loadCommittedTotalsByMember(activityId),
    ]);
    const registrations = allRegistrations.filter(
      (registration) => registration.statusCode === ACTIVITY_REGISTRATION_STATUS.PASS,
    );

    const segmentsByMember = new Map<string, typeof segments>();
    for (const segment of segments) {
      const memberId = segment.identity.memberId;
      const rows = segmentsByMember.get(memberId) ?? [];
      rows.push(segment);
      segmentsByMember.set(memberId, rows);
    }
    const registeredMemberIds = new Set(
      allRegistrations.map((registration) => registration.memberId),
    );

    const officialByMember =
      officialTime === null
        ? null
        : new Map(
            officialTime.totals.map((row) => [
              row.memberId,
              eligibleSecondsToServiceHours(row.eligibleSeconds).toString(),
            ]),
          );

    const summarizeRecords = (memberId: string, memberSegments: typeof segments) => ({
      recordCount: memberSegments.length,
      approvedRecordCount: memberSegments.filter((segment) => segment.statusCode === 'committed')
        .length,
      totalServiceHours:
        officialByMember !== null
          ? (officialByMember.get(memberId) ?? '0')
          : (committedByMember.get(memberId)?.serviceHours ?? '0'),
    });

    const registeredParticipants = registrations.map((registration) => {
      const memberRecords = segmentsByMember.get(registration.memberId) ?? [];
      return {
        registrationId: registration.id,
        memberId: registration.memberId,
        ...toMemberLabelFields(registration.member),
        outcome: memberRecords.length > 0 ? ('attended' as const) : ('no-show' as const),
        ...summarizeRecords(registration.memberId, memberRecords),
      };
    });

    const temporaryParticipants = [...segmentsByMember.entries()]
      .filter(([memberId]) => !registeredMemberIds.has(memberId))
      .map(([memberId, memberRecords]) => ({
        memberId,
        ...toMemberLabelFields(memberRecords[0].identity.member),
        outcome: 'temporary' as const,
        ...summarizeRecords(memberId, memberRecords),
      }));

    return {
      activityId,
      activityStatusCode: activity.statusCode,
      passRegistrationCount: registrations.length,
      attendedCount: registeredParticipants.filter((item) => item.outcome === 'attended').length,
      noShowCount: registeredParticipants.filter((item) => item.outcome === 'no-show').length,
      registeredParticipants,
      temporaryParticipants,
    };
  }

  async participationSummary(
    activityId: string,
    currentUser: CurrentUserPayload,
  ): Promise<ActivityParticipationSummaryDto> {
    await this.assertCanReadActivity(currentUser, activityId);
    const activity = await this.findActivityOrThrow(activityId, currentUser);

    // Read evidence, feedback and committed totals in batches; the exact-time selector is independent.
    const [registrations, segments, feedback, officialTime, committedByMember] = await Promise.all([
      this.prisma.activityRegistration.findMany({
        where: { activityId, deletedAt: null },
        select: { id: true, memberId: true, statusCode: true },
      }),
      this.readActivitySegments(activityId),
      this.feedbacks.aggregateForActivity(activityId),
      this.readOfficialTime(activityId),
      this.loadCommittedTotalsByMember(activityId),
    ]);
    const attendanceCounts = buildActivityAttendanceCounts(
      activity.statusCode,
      registrations,
      segments.map((segment) => segment.identity.memberId),
    );
    const preCutoverSettlement = foldActivityTotals(committedByMember);
    const settlement =
      officialTime === null
        ? preCutoverSettlement
        : {
            ...preCutoverSettlement,
            totalServiceHours: eligibleSecondsToServiceHours(
              sumOfficialEligibleSeconds(officialTime.totals),
            ).toString(),
          };

    return {
      activityId,
      activityStatusCode: activity.statusCode,
      ...attendanceCounts,
      ...settlement,
      durationHistogram:
        officialTime === null
          ? buildOfficialDurationHistogram(
              [...committedByMember.values()].map(({ serviceHours }) => ({
                eligibleSeconds: decimalToHundredths(serviceHours) * 36,
              })),
            )
          : buildOfficialDurationHistogram(officialTime.totals),
      feedback,
    };
  }

  private readActivitySegments(activityId: string) {
    return this.prisma.participantServiceSegmentRevision.findMany({
      where: {
        statusCode: { in: ['draft', 'committed'] },
        resultCode: { in: ['valid', 'early_departure_zero'] },
        identity: { activityId },
      },
      select: {
        statusCode: true,
        identity: {
          select: {
            memberId: true,
            member: { select: { memberNo: true, realName: true, nickname: true } },
          },
        },
      },
      orderBy: [{ identity: { memberId: 'asc' } }, { id: 'asc' }],
    });
  }
}
