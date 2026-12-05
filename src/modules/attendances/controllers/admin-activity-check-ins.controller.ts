import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiBizErrorResponse,
  ApiWrappedPageResponse,
} from '../../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import type { PageResultDto } from '../../../common/dto/pagination.dto';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { AdminActivityCheckInsService } from '../admin-activity-check-ins.service';
import {
  AdminActivityCheckInListItemDto,
  ListActivityCheckInsQueryDto,
} from '../activity-check-ins.dto';
import { ActivityIdParamDto } from '../attendances.dto';
import { RequiresPermission } from '../../../common/decorators/route-authz.decorator';

@ApiTags('Admin - Attendances')
@ApiBearerAuth()
@Controller('admin/v1/activities/:activityId')
export class AdminActivityCheckInsController {
  constructor(private readonly checkIns: AdminActivityCheckInsService) {}

  @Get('check-ins')
  @RequiresPermission('attendance.read.sheet', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary: '分页查看活动 GPS 打卡证据 [rbac: attendance.read.sheet]',
  })
  @ApiWrappedPageResponse(AdminActivityCheckInListItemDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  list(
    @Param() { activityId }: ActivityIdParamDto,
    @Query() query: ListActivityCheckInsQueryDto,
    @CurrentUser() currentUser: CurrentUserPayload,
  ): Promise<PageResultDto<AdminActivityCheckInListItemDto>> {
    return this.checkIns.list(activityId, query, currentUser);
  }
}
