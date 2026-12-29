import { adminDraftScope } from '../activities/activity-draft-access-query';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { beijingDateOnly } from '../../common/datetime/date-only.util';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import {
  buildActivityAttendanceCounts,
  buildOfficialDurationHistogram,
  type DurationHistogramMetric,
} from '../activities/activity-participation-metrics';
import {
  LedgerQueryService,
  eligibleSecondsToServiceHours,
  sumOfficialEligibleSeconds,
  type OfficialParticipationTimeTotal,
} from '../activities/ledger-query.service';
import { AuthzService } from '../authz/authz.service';
import { OrganizationsService } from '../organizations/organizations.service';
import {
  ParticipationOverviewQueryDto,
  ParticipationOverviewResponseDto,
} from './participation-overview.dto';

interface MonthAccumulator {
  activityCount: number;
  completedActivityCount: number;
  participationCount: number;
  totalServiceHours: Prisma.Decimal;
  officialEligibleSeconds: number;
  completedPassCount: number;
  completedAttendeeCount: number;
  completedNoShowCount: number;
  durationHistogram: DurationHistogramMetric;
}

@Injectable()
export class ParticipationOverviewQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly organizations: OrganizationsService,
    private readonly ledgerQuery: LedgerQueryService,
  ) {}

  private async readOfficialTime(activityIds: readonly string[]) {
    return this.prisma.$transaction(
      (tx) => this.ledgerQuery.readOfficialParticipationTimeTotalsInTx(tx, { activityIds }),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async resolveVisibleOrganizationIds(
    currentUser: CurrentUserPayload,
    query: ParticipationOverviewQueryDto,
  ): Promise<string[] | undefined> {
    const [attendanceScope, registrationScope] = await Promise.all([
      this.authz.getVisibleOrganizationScope(currentUser, 'attendance.read.sheet'),
      this.authz.getVisibleOrganizationScope(currentUser, 'activity-registration.read.record'),
    ]);
    if (!attendanceScope.hasPermission || !registrationScope.hasPermission) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }

    let authorizedIds: string[] | undefined;
    if (attendanceScope.global && registrationScope.global) {
      authorizedIds = undefined;
    } else if (attendanceScope.global) {
      authorizedIds = registrationScope.organizationIds;
    } else if (registrationScope.global) {
      authorizedIds = attendanceScope.organizationIds;
    } else {
      const registrationIds = new Set(registrationScope.organizationIds);
      authorizedIds = attendanceScope.organizationIds.filter((id) => registrationIds.has(id));
    }

    const requestedIds =
      query.organizationId === undefined
        ? undefined
        : query.includeDescendants
          ? await this.organizations.queryDescendantOrgIds(query.organizationId)
          : [query.organizationId];
    if (requestedIds === undefined) return authorizedIds;
    if (authorizedIds === undefined) return requestedIds;

    const requestedSet = new Set(requestedIds);
    return authorizedIds.filter((id) => requestedSet.has(id));
  }

  private async loadCommittedServiceHoursByActivity(
    activityIds: readonly string[],
  ): Promise<Map<string, Prisma.Decimal[]>> {
    const rows = await this.ledgerQuery.sumCommittedByMemberForActivities(activityIds);
    const byActivity = new Map<string, Prisma.Decimal[]>();
    for (const row of rows) {
      const totals = byActivity.get(row.activityId) ?? [];
      totals.push(new Prisma.Decimal(row.serviceHours));
      byActivity.set(row.activityId, totals);
    }
    return byActivity;
  }

  async getOverview(
    query: ParticipationOverviewQueryDto,
    currentUser: CurrentUserPayload,
  ): Promise<ParticipationOverviewResponseDto> {
    const organizationIds = await this.resolveVisibleOrganizationIds(currentUser, query);
    if (organizationIds?.length === 0) return { months: [] };

    const activities = await this.prisma.activity.findMany({
      where: {
        deletedAt: null,
        AND: await adminDraftScope(this.prisma, currentUser),
        ...(organizationIds ? { organizationId: { in: organizationIds } } : {}),
        ...(query.activityTypeCode ? { activityTypeCode: query.activityTypeCode } : {}),
        ...(query.dateFrom || query.dateTo
          ? {
              startAt: {
                ...(query.dateFrom ? { gte: new Date(query.dateFrom) } : {}),
                ...(query.dateTo ? { lte: new Date(query.dateTo) } : {}),
              },
            }
          : {}),
      },
      select: { id: true, statusCode: true, startAt: true },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    });
    if (activities.length === 0) return { months: [] };

    const activityIds = activities.map((activity) => activity.id);
    const [registrations, segments, officialTime] = await Promise.all([
      this.prisma.activityRegistration.findMany({
        where: { activityId: { in: activityIds }, deletedAt: null },
        select: { id: true, activityId: true, memberId: true, statusCode: true },
      }),
      this.prisma.participantServiceSegmentRevision.findMany({
        where: {
          statusCode: { in: ['draft', 'committed'] },
          resultCode: { in: ['valid', 'early_departure_zero'] },
          identity: { activityId: { in: activityIds } },
        },
        select: { identity: { select: { activityId: true, memberId: true } } },
      }),
      this.readOfficialTime(activityIds),
    ]);

    const registrationsByActivity = new Map<string, typeof registrations>();
    for (const registration of registrations) {
      const rows = registrationsByActivity.get(registration.activityId) ?? [];
      rows.push(registration);
      registrationsByActivity.set(registration.activityId, rows);
    }
    const attendeesByActivity = new Map<string, string[]>();
    for (const { identity } of segments) {
      const members = attendeesByActivity.get(identity.activityId) ?? [];
      members.push(identity.memberId);
      attendeesByActivity.set(identity.activityId, members);
    }

    const committedByActivity =
      officialTime === null ? await this.loadCommittedServiceHoursByActivity(activityIds) : null;
    const officialByActivity = new Map<string, OfficialParticipationTimeTotal[]>();
    for (const row of officialTime?.totals ?? []) {
      const rows = officialByActivity.get(row.activityId) ?? [];
      rows.push(row);
      officialByActivity.set(row.activityId, rows);
    }

    const months = new Map<string, MonthAccumulator>();
    for (const activity of activities) {
      const metrics = buildActivityAttendanceCounts(
        activity.statusCode,
        registrationsByActivity.get(activity.id) ?? [],
        attendeesByActivity.get(activity.id) ?? [],
      );
      const month = beijingDateOnly(activity.startAt).toISOString().slice(0, 7);
      const accumulator = months.get(month) ?? {
        activityCount: 0,
        completedActivityCount: 0,
        participationCount: 0,
        totalServiceHours: new Prisma.Decimal(0),
        officialEligibleSeconds: 0,
        completedPassCount: 0,
        completedAttendeeCount: 0,
        completedNoShowCount: 0,
        durationHistogram: {
          under2Hours: 0,
          from2To4Hours: 0,
          from4To8Hours: 0,
          atLeast8Hours: 0,
        },
      };
      accumulator.activityCount += 1;
      accumulator.participationCount += metrics.attendeeCount;
      const officialRows = officialByActivity.get(activity.id) ?? [];
      const committedHours = committedByActivity?.get(activity.id) ?? [];
      if (officialTime === null) {
        for (const hours of committedHours) {
          accumulator.totalServiceHours = accumulator.totalServiceHours.add(hours);
        }
      } else {
        accumulator.officialEligibleSeconds = sumOfficialEligibleSeconds([
          { eligibleSeconds: accumulator.officialEligibleSeconds },
          ...officialRows,
        ]);
      }
      const histogram =
        officialTime === null
          ? buildOfficialDurationHistogram(
              committedHours.map((hours) => ({ eligibleSeconds: hours.mul(3600).toNumber() })),
            )
          : buildOfficialDurationHistogram(officialRows);
      accumulator.durationHistogram.under2Hours += histogram.under2Hours;
      accumulator.durationHistogram.from2To4Hours += histogram.from2To4Hours;
      accumulator.durationHistogram.from4To8Hours += histogram.from4To8Hours;
      accumulator.durationHistogram.atLeast8Hours += histogram.atLeast8Hours;
      if (activity.statusCode === 'completed') {
        accumulator.completedActivityCount += 1;
        accumulator.completedPassCount += metrics.registrationCounts.pass;
        accumulator.completedAttendeeCount += metrics.registeredAttendeeCount;
        accumulator.completedNoShowCount += metrics.noShowCount;
      }
      months.set(month, accumulator);
    }

    return {
      months: [...months.entries()].map(([month, value]) => ({
        month,
        activityCount: value.activityCount,
        completedActivityCount: value.completedActivityCount,
        participationCount: value.participationCount,
        totalServiceHours:
          officialTime === null
            ? value.totalServiceHours.toString()
            : eligibleSecondsToServiceHours(value.officialEligibleSeconds).toString(),
        averageAttendanceRate:
          value.completedPassCount === 0
            ? 0
            : Number((value.completedAttendeeCount / value.completedPassCount).toFixed(4)),
        noShowRate:
          value.completedPassCount === 0
            ? 0
            : Number((value.completedNoShowCount / value.completedPassCount).toFixed(4)),
        durationHistogram: value.durationHistogram,
      })),
    };
  }
}
