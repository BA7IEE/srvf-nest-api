import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import {
  ADMIN_ACTIVITY_CHECK_IN_MEMBER_SELECT,
  type AdminActivityCheckInListRow,
  type AdminActivityCheckInMemberRow,
} from './activity-check-in-field-policy';
import { ActivityCheckInPresenter } from './activity-check-in-presenter';
import {
  AdminActivityCheckInListItemDto,
  ListActivityCheckInsQueryDto,
} from './activity-check-ins.dto';

/** Current official segments that should surface on check-in evidence lists. */
const OFFICIAL_SEGMENT_STATUS_CODES = ['draft', 'committed'] as const;
const OFFICIAL_SEGMENT_RESULT_CODES = ['valid', 'early_departure_zero'] as const;

const OFFICIAL_SEGMENT_LIST_SELECT = {
  id: true,
  createdAt: true,
  updatedAt: true,
  checkInAt: true,
  checkOutAt: true,
  sourceCheckInEvent: {
    select: { distance: true, geoVerified: true, outOfRange: true },
  },
  sourceCloseEvent: {
    select: { distance: true, geoVerified: true, outOfRange: true },
  },
  identity: {
    select: { activityId: true, registrationId: true, memberId: true },
  },
} as const satisfies Prisma.ParticipantServiceSegmentRevisionSelect;

type OfficialSegmentListRow = Prisma.ParticipantServiceSegmentRevisionGetPayload<{
  select: typeof OFFICIAL_SEGMENT_LIST_SELECT;
}>;

// Admin 打卡只读查询边界。鉴权由 Admin application service 在调用本类前完成；本类只做
// activity 存在性、分页、固定次数批量查询与内存 join，不持有 Authz/RBAC，也不写任何表。
// 只读取官方服务段及其原始打卡事件，不回退旧 GPS 表。
@Injectable()
export class ActivityCheckInQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly presenter: ActivityCheckInPresenter,
  ) {}

  async list(
    activityId: string,
    query: ListActivityCheckInsQueryDto,
  ): Promise<PageResultDto<AdminActivityCheckInListItemDto>> {
    await this.findActivityOrThrow(activityId);
    return this.listOfficialSegments(activityId, query);
  }

  private async listOfficialSegments(
    activityId: string,
    query: ListActivityCheckInsQueryDto,
  ): Promise<PageResultDto<AdminActivityCheckInListItemDto>> {
    const where = {
      statusCode: { in: [...OFFICIAL_SEGMENT_STATUS_CODES] },
      resultCode: { in: [...OFFICIAL_SEGMENT_RESULT_CODES] },
      identity: { activityId },
    } satisfies Prisma.ParticipantServiceSegmentRevisionWhereInput;
    const [segments, total] = await this.prisma.$transaction([
      this.prisma.participantServiceSegmentRevision.findMany({
        where,
        select: OFFICIAL_SEGMENT_LIST_SELECT,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.participantServiceSegmentRevision.count({ where }),
    ]);
    const rows = segments.map((segment) => this.toAdminListRow(segment));

    // 即使当前页为空也执行一次 members IN []，锁定 4 次业务查询。
    const memberIds = [...new Set(rows.map((row) => row.memberId))];
    const members = await this.prisma.member.findMany({
      where: { id: { in: memberIds } },
      select: ADMIN_ACTIVITY_CHECK_IN_MEMBER_SELECT,
    });
    const memberById = new Map(members.map((member) => [member.id, member]));

    return {
      items: rows.map((row) =>
        this.presenter.toAdminListItemDto(
          row,
          this.requireEvidenceMember(memberById, row.memberId),
        ),
      ),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private toAdminListRow(segment: OfficialSegmentListRow): AdminActivityCheckInListRow {
    return {
      id: segment.id,
      activityId: segment.identity.activityId,
      registrationId: segment.identity.registrationId,
      memberId: segment.identity.memberId,
      checkInAt: segment.checkInAt,
      checkOutAt: segment.checkOutAt,
      checkInDistance: segment.sourceCheckInEvent.distance,
      checkOutDistance: segment.sourceCloseEvent?.distance ?? null,
      geoVerified: segment.sourceCheckInEvent.geoVerified,
      outOfRange: segment.sourceCheckInEvent.outOfRange,
      createdAt: segment.createdAt,
      updatedAt: segment.updatedAt,
    };
  }

  private async findActivityOrThrow(activityId: string): Promise<void> {
    const activity = await this.prisma.activity.findFirst({
      where: { id: activityId, deletedAt: null },
      select: { id: true },
    });
    if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
  }

  private requireEvidenceMember(
    memberById: ReadonlyMap<string, AdminActivityCheckInMemberRow>,
    memberId: string,
  ): AdminActivityCheckInMemberRow {
    const member = memberById.get(memberId);
    if (!member) {
      // 证据包含软删队员。缺失成员是数据完整性错误，不应静默删掉该条证据。
      throw new Error(`Activity check-in evidence member not found:${memberId}`);
    }
    return member;
  }
}
