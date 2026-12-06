import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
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
import { LoginScoped } from '../../../common/decorators/route-authz.decorator';
import type { PageResultDto } from '../../../common/dto/pagination.dto';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { BizException } from '../../../common/exceptions/biz.exception';
import { AppIdentityResolver } from '../../users/app-identity.resolver';
import { AttendancePunchReviewService } from '../attendance-punch-review.service';
import {
  AppManagedCorrectionReceiptDto,
  AppManagedCorrectionReceiptQueryDto,
  AppManagedOnsiteSessionParamsDto,
  AppManagedPunchEventDto,
  AppManagedPunchEventsQueryDto,
} from '../dto/app/app-managed-onsite-punch.dto';

@ApiTags('Mobile - Managed Activity Onsite Punches')
@ApiBearerAuth()
@Controller('app/v1/my/managed-activities/:activityId/onsite/sessions/:sessionId')
export class AppManagedPunchReviewController {
  constructor(
    private readonly identity: AppIdentityResolver,
    private readonly review: AttendancePunchReviewService,
  ) {}

  @Get('punch-events')
  @Header('Cache-Control', 'no-store')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '考勤责任人分页查看本场次可更正事件 [auth]' })
  @ApiWrappedPageResponse(AppManagedPunchEventDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
  )
  async list(
    @Param() params: AppManagedOnsiteSessionParamsDto,
    @Query() query: AppManagedPunchEventsQueryDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<PageResultDto<AppManagedPunchEventDto>> {
    await this.assertAppAccess(user);
    return this.review.list(params.activityId, params.sessionId, query, user);
  }

  @Post('correction-receipt')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '按原操作键查询本人的考勤更正回执，unknown 不表示未提交 [auth]' })
  @ApiWrappedOkResponse(AppManagedCorrectionReceiptDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
  )
  async receipt(
    @Param() params: AppManagedOnsiteSessionParamsDto,
    @Body() query: AppManagedCorrectionReceiptQueryDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<AppManagedCorrectionReceiptDto> {
    await this.assertAppAccess(user);
    return this.review.receipt(params.activityId, params.sessionId, query, user);
  }

  private async assertAppAccess(user: CurrentUserPayload): Promise<void> {
    const access = await this.identity.resolve(user);
    if (!access.canUseApp || !access.member) throw new BizException(BizCode.FORBIDDEN);
  }
}
