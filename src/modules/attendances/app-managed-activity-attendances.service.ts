import { Injectable } from '@nestjs/common';
import { toMemberLabelFields } from '../../common/identity/member-label.util';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AdminActivityCheckInsService } from './admin-activity-check-ins.service';
import {
  AppManagedActivityCheckInDto,
  AppManagedActivityCheckInsQueryDto,
} from './dto/app/app-managed-attendance.dto';

@Injectable()
export class AppManagedActivityAttendancesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly checkIns: AdminActivityCheckInsService,
  ) {}

  private async assertAttendanceResponsibility(
    activityId: string,
    currentUser: CurrentUserPayload,
  ): Promise<void> {
    if (!currentUser.memberId) throw new BizException(BizCode.RBAC_FORBIDDEN);
    const assignment = await this.prisma.activityResponsibilityAssignment.findFirst({
      where: {
        activityId,
        memberId: currentUser.memberId,
        status: 'active',
        canManageAttendance: true,
      },
      select: { id: true },
    });
    if (!assignment) throw new BizException(BizCode.RBAC_FORBIDDEN);
  }

  async listCheckIns(
    activityId: string,
    query: AppManagedActivityCheckInsQueryDto,
    user: CurrentUserPayload,
  ): Promise<PageResultDto<AppManagedActivityCheckInDto>> {
    await this.assertAttendanceResponsibility(activityId, user);
    const page = await this.checkIns.list(activityId, query, user);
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
