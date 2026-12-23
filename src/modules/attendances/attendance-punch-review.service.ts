import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  attendanceWriteBarrier,
  isPostEndPunch,
} from '../../common/activity-workflow/attendance-cutoff';
import { ActivityWorkflowGate } from '../../common/activity-workflow/activity-workflow.gate';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { formatMemberLabel } from '../../common/identity/member-label.util';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import { AttendancePunchAccessService } from './attendance-punch-access.service';
import type {
  AppManagedCorrectionReceiptDto,
  AppManagedCorrectionReceiptQueryDto,
  AppManagedPunchEventDto,
  AppManagedPunchEventsQueryDto,
} from './dto/app/app-managed-onsite-punch.dto';

@Injectable()
export class AttendancePunchReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AttendancePunchAccessService,
    private readonly authz: AuthzService,
    private readonly workflow: ActivityWorkflowGate,
  ) {}

  private async assertScope(
    tx: Prisma.TransactionClient,
    activityId: string,
    sessionId: string,
    user: CurrentUserPayload,
  ) {
    // Check responsibility before resolving the activity or session, to prevent enumeration.
    await this.access.assertManagedAttendance(tx, activityId, user);
    if (
      !(await this.authz.can(
        user,
        'attendance.read.sheet',
        { type: 'activity', id: activityId },
        tx,
      ))
    ) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
    const session = await tx.activitySession.findFirst({
      where: { id: sessionId, activityId, deletedAt: null, activity: { deletedAt: null } },
      select: { statusCode: true, activity: { select: { statusCode: true } } },
    });
    if (!session) throw new BizException(BizCode.BAD_REQUEST);
    return session;
  }

  async list(
    activityId: string,
    sessionId: string,
    query: AppManagedPunchEventsQueryDto,
    user: CurrentUserPayload,
  ): Promise<PageResultDto<AppManagedPunchEventDto>> {
    return this.prisma.$transaction(
      async (tx) => {
        const session = await this.assertScope(tx, activityId, sessionId, user);
        const committed = await tx.ledgerPostingBatch.findFirst({
          where: { statusCode: 'committed', settlementRun: { activityId } },
          select: { id: true },
        });
        const where = {
          activityId,
          sessionId,
          eventTypeCode: { in: ['check_in', 'check_out', 'early_departure_close'] },
        } satisfies Prisma.AttendancePunchEventWhereInput;
        const liveClosedSegment = {
          statusCode: { not: 'superseded' },
          sourceCloseEventId: { not: null },
          resultCode: { notIn: ['voided', 'replaced'] },
        } satisfies Prisma.ParticipantServiceSegmentRevisionWhereInput;
        const rows = await tx.attendancePunchEvent.findMany({
          where,
          orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: {
            id: true,
            participationIdentityId: true,
            eventTypeCode: true,
            occurredAt: true,
            sourceCode: true,
            receivedAt: true,
            eventKey: true,
            serviceSegmentCloses: {
              where: { ...liveClosedSegment, sourceCheckInEvent: { sourceCode: 'import' } },
              select: { sourceCheckInEventId: true },
              take: 1,
            },
            serviceSegmentCheckIns: {
              where: liveClosedSegment,
              select: {
                sourceCloseEvent: {
                  select: { sourceCode: true, occurredAt: true, receivedAt: true, eventKey: true },
                },
              },
            },
            member: { select: { memberNo: true, realName: true, nickname: true } },
            supersededBy: { select: { eventTypeCode: true }, take: 1, orderBy: { id: 'asc' } },
          },
        });
        const total = await tx.attendancePunchEvent.count({ where });
        const writable =
          !committed &&
          session.activity.statusCode === 'published' &&
          session.statusCode === 'scheduled' &&
          this.workflow.isV11Enabled() &&
          !this.workflow.isReadonlyMaintenance();
        const usesImport = (row: (typeof rows)[number]) =>
          row.sourceCode === 'import' ||
          row.serviceSegmentCloses.length > 0 ||
          row.serviceSegmentCheckIns.some(
            ({ sourceCloseEvent }) => sourceCloseEvent?.sourceCode === 'import',
          );
        // The other endpoint may not be in the page being returned.
        const protectedFactsFrozen =
          writable &&
          rows.some((row) => usesImport(row) || isPostEndPunch(row)) &&
          !!(await attendanceWriteBarrier(tx, activityId));
        return {
          total,
          page: query.page,
          pageSize: query.pageSize,
          items: rows.map((row) => {
            const correction = row.supersededBy[0];
            const postEnd = isPostEndPunch(row);
            const linked = row.serviceSegmentCheckIns.some(
              ({ sourceCloseEvent }) =>
                sourceCloseEvent && (postEnd || isPostEndPunch(sourceCloseEvent)),
            );
            const state = correction
              ? correction.eventTypeCode === 'void'
                ? 'voided'
                : 'replaced'
              : 'active';
            return {
              eventId: row.id,
              participationIdentityId: row.participationIdentityId,
              memberLabel: formatMemberLabel(row.member),
              eventType: row.eventTypeCode,
              occurredAt: row.occurredAt,
              state,
              canCorrect:
                writable &&
                !correction &&
                !linked &&
                !(protectedFactsFrozen && (postEnd || usesImport(row))),
            };
          }),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async receipt(
    activityId: string,
    sessionId: string,
    query: AppManagedCorrectionReceiptQueryDto,
    user: CurrentUserPayload,
  ): Promise<AppManagedCorrectionReceiptDto> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertScope(tx, activityId, sessionId, user);
      const event = await tx.attendancePunchEvent.findFirst({
        where: {
          activityId,
          sessionId,
          eventKey: query.operationKey,
          supersedesEventId: query.targetEventId,
          eventTypeCode: query.actionCode,
          sourceCode: 'correction',
          operatorUserId: user.id,
          operatorMemberId: user.memberId,
        },
        select: { id: true, participationIdentityId: true, occurredAt: true },
      });
      // Missing includes in-flight and never proves a retry is safe.
      return event
        ? {
            status: 'committed',
            eventId: event.id,
            targetEventId: query.targetEventId,
            participationIdentityId: event.participationIdentityId,
            actionCode: query.actionCode,
            occurredAt: event.occurredAt,
          }
        : { status: 'unknown' };
    });
  }
}
