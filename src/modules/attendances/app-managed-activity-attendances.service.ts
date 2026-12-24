import {
  manualAttendanceKind,
  attendanceWriteBarrier,
} from '../../common/activity-workflow/attendance-cutoff';
import { activityPunchPeriod } from './activity-punch-period';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { formatMemberLabel, toMemberLabelFields } from '../../common/identity/member-label.util';
import { ActivityWorkflowGate } from '../../common/activity-workflow/activity-workflow.gate';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import { AdminActivityCheckInsService } from './admin-activity-check-ins.service';
import {
  AppManagedActivityCheckInDto,
  AppManagedActivityCheckInsQueryDto,
  AppManagedSessionRosterItemDto,
  AppManagedSessionRosterPageDto,
  AppManagedOnsiteSessionDto,
} from './dto/app/app-managed-attendance.dto';
import {
  MIN_ATTENDANCE_DURATION_MS,
  OFFICIAL_ATTENDANCE_SEGMENT_WHERE,
} from './official-attendance-segment';

import {
  canReadOnsiteEvidence,
  hasAttendanceResponsibility,
  onsiteRosterEligibility,
} from './onsite-roster-scope';

@Injectable()
export class AppManagedActivityAttendancesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly checkIns: AdminActivityCheckInsService,
    private readonly authz: AuthzService,
    private readonly workflow: ActivityWorkflowGate,
  ) {}

  private async assertCanReadOnsiteEvidence(
    tx: Prisma.TransactionClient,
    activityId: string,
    user: CurrentUserPayload,
  ) {
    if (!(await canReadOnsiteEvidence(tx, this.authz, activityId, user))) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
  }

  async listOnsiteSessions(
    activityId: string,
    { page, pageSize }: AppManagedActivityCheckInsQueryDto,
    user: CurrentUserPayload,
  ): Promise<PageResultDto<AppManagedOnsiteSessionDto>> {
    return this.prisma.$transaction(
      async (tx) => {
        await this.assertCanReadOnsiteEvidence(tx, activityId, user);
        const where = { activityId, deletedAt: null, activity: { deletedAt: null } };
        const rows = await tx.activitySession.findMany({
          where,
          select: {
            id: true,
            code: true,
            name: true,
            startAt: true,
            endAt: true,
            terminationCheckOutDeadline: true,
            activity: { select: { statusCode: true, startAt: true, endAt: true } },
            locationRequired: true,
            radiusMeters: true,
            lateGraceMinutes: true,
            earlyLeaveThresholdMinutes: true,
          },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        });
        return {
          items: rows.map((row) => {
            const { id, activity, ...session } = row;
            const checkIn = activityPunchPeriod(row, 'check_in');
            const checkOut = activityPunchPeriod(row, 'check_out');
            return {
              sessionId: id,
              activityStatusCode: activity.statusCode,
              ...session,
              checkInOpenAt: checkIn.opensAt,
              checkInCloseAt: checkIn.closesAt,
              checkOutOpenAt: checkOut.opensAt,
              checkOutCloseAt: checkOut.closesAt,
            };
          }),
          total: await tx.activitySession.count({ where }),
          page,
          pageSize,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async listSessionRoster(
    activityId: string,
    sessionId: string,
    { page, pageSize }: AppManagedActivityCheckInsQueryDto,
    user: CurrentUserPayload,
  ): Promise<AppManagedSessionRosterPageDto> {
    return this.prisma.$transaction(
      async (tx) => {
        await this.assertCanReadOnsiteEvidence(tx, activityId, user);
        const session = await tx.activitySession.findFirst({
          where: { id: sessionId, activityId, deletedAt: null, activity: { deletedAt: null } },
          select: {
            statusCode: true,
            activity: {
              select: { statusCode: true, startAt: true, endAt: true, terminatedAt: true },
            },
            startAt: true,
            endAt: true,
            terminationCheckOutDeadline: true,
            locationRequired: true,
          },
        });
        if (!session) throw new BizException(BizCode.BAD_REQUEST);

        const where = {
          activityId,
          sessionId,
          ...onsiteRosterEligibility,
        } satisfies Prisma.ActivityParticipationIdentityWhereInput;
        const rows = await tx.activityParticipationIdentity.findMany({
          where,
          orderBy: { id: 'asc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: {
            id: true,
            member: { select: { memberNo: true, realName: true, nickname: true } },
            position: { select: { name: true, locationRequired: true } },
            serviceSegmentRevisions: {
              where: OFFICIAL_ATTENDANCE_SEGMENT_WHERE,
              orderBy: [
                { checkOutAt: { sort: 'desc', nulls: 'first' } },
                { checkInAt: 'desc' },
                { id: 'desc' },
              ],
              take: 1,
              select: {
                checkInAt: true,
                checkOutAt: true,
                sourceCheckInEventId: true,
                sourceCloseEvent: {
                  select: {
                    eventKey: true,
                    eventTypeCode: true,
                    sourceCode: true,
                    receivedAt: true,
                    occurredAt: true,
                    reason: true,
                  },
                },
                sourceCheckInEvent: {
                  select: {
                    eventKey: true,
                    eventTypeCode: true,
                    sourceCode: true,
                    receivedAt: true,
                    occurredAt: true,
                    reason: true,
                    position: { select: { name: true, locationRequired: true } },
                  },
                },
              },
            },
          },
        });
        const total = await tx.activityParticipationIdentity.count({ where });
        const now = new Date();
        const activityStatus = session.activity.statusCode;
        const writable =
          session.statusCode === 'scheduled' &&
          this.workflow.isV11Enabled() &&
          !this.workflow.isReadonlyMaintenance();
        const checkIn = activityPunchPeriod(session, 'check_in');
        const checkOut = activityPunchPeriod(session, 'check_out');
        const checkOutDeadline = checkOut.closesAt;
        const inWindow =
          writable &&
          activityStatus === 'published' &&
          now >= checkIn.opensAt &&
          now <= checkIn.closesAt;
        const outWindow =
          writable &&
          (activityStatus === 'published' || activityStatus === 'terminated') &&
          now >= checkOut.opensAt &&
          now <= checkOutDeadline;
        const canPostEndCheckout =
          writable &&
          (activityStatus === 'published' || activityStatus === 'terminated') &&
          now > checkOutDeadline &&
          !(await attendanceWriteBarrier(tx, activityId));

        return {
          page,
          pageSize,
          total,
          checkOutDeadline,
          canPostEndCheckout,
          attendanceStartAt: checkIn.opensAt,
          paperCheckInDeadline:
            session.activity.terminatedAt && session.activity.terminatedAt < checkOutDeadline
              ? session.activity.terminatedAt
              : checkOutDeadline,
          items: rows.map((row): AppManagedSessionRosterItemDto => {
            const segment = row.serviceSegmentRevisions[0];
            const open = segment?.checkOutAt === null;
            const position = open ? segment.sourceCheckInEvent.position : row.position;
            let allowedAction: AppManagedSessionRosterItemDto['allowedAction'] = null;
            if (
              open &&
              outWindow &&
              now.getTime() - segment.checkInAt.getTime() >= MIN_ATTENDANCE_DURATION_MS
            ) {
              allowedAction = 'check_out';
            } else if (!open && inWindow) {
              allowedAction = 'check_in';
            }
            return {
              participationIdentityId: row.id,
              memberLabel: formatMemberLabel(row.member),
              positionName: position?.name ?? null,
              state: open ? 'present' : segment ? 'checked_out' : 'not_checked_in',
              openCheckInAt: open ? segment.checkInAt : null,
              openCheckInEventId: open ? segment.sourceCheckInEventId : null,
              manualAttendance:
                (segment?.sourceCheckInEvent
                  ? manualAttendanceKind(segment.sourceCheckInEvent)
                  : null) ??
                (segment?.sourceCloseEvent ? manualAttendanceKind(segment.sourceCloseEvent) : null),
              allowedAction,
              locationRequired: position?.locationRequired ?? session.locationRequired,
            };
          }),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async listCheckIns(
    activityId: string,
    query: AppManagedActivityCheckInsQueryDto,
    user: CurrentUserPayload,
  ): Promise<PageResultDto<AppManagedActivityCheckInDto>> {
    if (!(await hasAttendanceResponsibility(this.prisma, activityId, user))) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
    const page = await this.checkIns.list(activityId, query, user, true);
    return {
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
      items: page.items.map((item) => ({
        id: item.id,
        activityId: item.activityId,
        registrationId: item.registrationId,
        member: { id: item.member.id, ...toMemberLabelFields(item.member) },
        checkInAt: item.checkInAt,
        checkOutAt: item.checkOutAt,
        ...(item.earlyDeparture === true ? { earlyDeparture: true } : {}),
        checkInDistance: item.checkInDistance,
        checkOutDistance: item.checkOutDistance,
        geoVerified: item.geoVerified,
        outOfRange: item.outOfRange,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })),
    };
  }
}
