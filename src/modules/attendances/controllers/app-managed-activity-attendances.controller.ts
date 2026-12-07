import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiBizErrorResponse,
  ApiWrappedOkResponse,
  ApiWrappedPageResponse,
} from '../../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import type { PageResultDto } from '../../../common/dto/pagination.dto';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { BizException } from '../../../common/exceptions/biz.exception';
import { AppIdentityResolver } from '../../users/app-identity.resolver';
import { AppManagedActivityAttendancesService } from '../app-managed-activity-attendances.service';
import {
  AppManagedActivityCheckInDto,
  AppManagedActivityCheckInsQueryDto,
  AppManagedAttendanceActivityParamsDto,
  AppManagedSessionRosterPageDto,
  AppManagedOnsiteSessionDto,
} from '../dto/app/app-managed-attendance.dto';
import { AppManagedOnsiteSessionParamsDto } from '../dto/app/app-managed-onsite-punch.dto';
import { LoginScoped } from '../../../common/decorators/route-authz.decorator';

@ApiTags('Mobile - Managed Activity Attendances')
@ApiBearerAuth()
@Controller('app/v1/my/managed-activities/:activityId')
export class AppManagedActivityAttendancesController {
  constructor(
    private readonly identity: AppIdentityResolver,
    private readonly service: AppManagedActivityAttendancesService,
  ) {}

  @Get('check-ins')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 活动考勤责任人分页查看 GPS 打卡证据 [auth]' })
  @ApiWrappedPageResponse(AppManagedActivityCheckInDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async listCheckIns(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedAttendanceActivityParamsDto,
    @Query() query: AppManagedActivityCheckInsQueryDto,
  ): Promise<PageResultDto<AppManagedActivityCheckInDto>> {
    await this.assertAppAccess(user);
    return this.service.listCheckIns(params.activityId, query, user);
  }

  @Get('onsite/sessions')
  @Header('Cache-Control', 'no-store')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '考勤责任人分页查看现场作业场次与考勤窗口 [auth]' })
  @ApiWrappedPageResponse(AppManagedOnsiteSessionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
  )
  async listOnsiteSessions(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedAttendanceActivityParamsDto,
    @Query() query: AppManagedActivityCheckInsQueryDto,
  ): Promise<PageResultDto<AppManagedOnsiteSessionDto>> {
    await this.assertAppAccess(user);
    return this.service.listOnsiteSessions(params.activityId, query, user);
  }

  @Get('sessions/:sessionId/attendance-roster')
  @Header('Cache-Control', 'no-store')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '考勤责任人分页查看本场次名单与代签可选动作 [auth]' })
  @ApiWrappedOkResponse(AppManagedSessionRosterPageDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
  )
  async listSessionRoster(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedOnsiteSessionParamsDto,
    @Query() query: AppManagedActivityCheckInsQueryDto,
  ): Promise<AppManagedSessionRosterPageDto> {
    await this.assertAppAccess(user);
    return this.service.listSessionRoster(params.activityId, params.sessionId, query, user);
  }

  private async assertAppAccess(user: CurrentUserPayload): Promise<void> {
    const access = await this.identity.resolve(user);
    if (!access.canUseApp || !access.member) throw new BizException(BizCode.FORBIDDEN);
  }
}
