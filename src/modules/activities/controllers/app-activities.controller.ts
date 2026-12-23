import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiBizErrorResponse,
  ApiWrappedArrayResponse,
  ApiWrappedOkResponse,
  ApiWrappedPageResponse,
} from '../../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import { IdParamDto } from '../../../common/dto/id-param.dto';
import { PageResultDto, PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { BizException } from '../../../common/exceptions/biz.exception';
import { AppIdentityResolver } from '../../users/app-identity.resolver';
import { AppActivitiesService } from '../app-activities.service';
import {
  AppActivityDetailDto,
  AppRegistrationInsuranceEligibilityDto,
} from '../dto/app/app-activity-detail.dto';
import { AppAvailableActivityListItemDto } from '../dto/app/app-available-activity-list-item.dto';
import {
  AppActivityDirectoryListItemDto,
  AppActivityDirectoryQueryDto,
} from '../dto/app/app-activity-directory.dto';
import {
  AppActivityPositionDto,
  AppActivityPositionsParamsDto,
} from '../dto/app/app-activity-position.dto';
import { LoginScoped } from '../../../common/decorators/route-authz.decorator';

// Phase 2 P2-4a/P2-4b App /api/app/v1/activities/* Mobile Controller。
// 沿 docs/archive/reviews/app-api-p2-4-activities-review.md §1 + §6.1 + §11.3:
//   - JwtAuthGuard 全局生效;未挂 @Roles(沿 §6.1 + §8.4 复用既有基础设施)
//   - canUseApp=false 统一 FORBIDDEN(40300;沿 §6.1 P2-4 不新增 BizCode)
//   - 不沿 P2-3 admin-without-member 例外:Admin 无 member 关联看"可参加活动"无意义(§6.2)
//   - scope 隐式 self-perspective(每个 member 看到的 published 活动池相同;沿 §6.5)
//   - 旧 /api/admin/v1/activities* 行为**逐字不变**(沿 §11.4 + 风险表 13.12)
@ApiTags('Mobile - Activities')
@ApiBearerAuth()
@Controller('app/v1/activities')
export class AppActivitiesController {
  constructor(
    private readonly appIdentity: AppIdentityResolver,
    private readonly appActivities: AppActivitiesService,
  ) {}

  @Get()
  @LoginScoped('app-activity-catalog', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary: 'App 队员内部活动目录(仅 published；invitation 仅本人受邀可见) [auth]',
  })
  @ApiWrappedPageResponse(AppActivityDirectoryListItemDto)
  @ApiBizErrorResponse(BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  async listDirectory(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Query() query: AppActivityDirectoryQueryDto,
  ): Promise<PageResultDto<AppActivityDirectoryListItemDto>> {
    const access = await this.appIdentity.resolve(currentUser);
    if (!access.canUseApp || access.member === null) {
      throw new BizException(BizCode.FORBIDDEN);
    }
    return this.appActivities.listDirectoryForMember(access.member.id, query, currentUser);
  }

  @Get('available')
  @LoginScoped('app-activity-catalog', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary: 'App 视角可参加活动列表(分页;仅 published + 公开报名 + 未结束 + 未软删) [auth]',
  })
  @ApiWrappedPageResponse(AppAvailableActivityListItemDto)
  @ApiBizErrorResponse(BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  async listAvailable(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Query() query: PaginationQueryDto,
  ): Promise<PageResultDto<AppAvailableActivityListItemDto>> {
    // 沿评审稿 §6.1:canUseApp=false → FORBIDDEN(覆盖 member 未关联 / INACTIVE / 软删三种 reason)。
    // 不沿 P2-3 admin-without-member 例外(沿 §6.2);Admin 无 member 同走 FORBIDDEN。
    const access = await this.appIdentity.resolve(currentUser);
    if (!access.canUseApp || access.member === null) {
      throw new BizException(BizCode.FORBIDDEN);
    }

    return this.appActivities.listAvailableForMember(access.member.id, query, currentUser);
  }

  @Get(':activityId/positions')
  @LoginScoped('app-activity-catalog', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary: 'App 视角公开报名活动岗位列表(含余量与当前队员是否可报) [auth]',
  })
  @ApiWrappedArrayResponse(AppActivityPositionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async listPositions(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: AppActivityPositionsParamsDto,
  ): Promise<AppActivityPositionDto[]> {
    const access = await this.appIdentity.resolve(currentUser);
    if (!access.canUseApp || access.member === null) {
      throw new BizException(BizCode.FORBIDDEN);
    }
    return this.appActivities.listPositionsForMember(
      params.activityId,
      access.member.id,
      currentUser,
    );
  }

  @Get(':id/registration-insurance')
  @LoginScoped('app-activity-catalog', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '查询本人针对可见已发布活动的报名保险资格 [auth]' })
  @ApiWrappedOkResponse(AppRegistrationInsuranceEligibilityDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async registrationInsurance(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
  ): Promise<AppRegistrationInsuranceEligibilityDto> {
    const access = await this.appIdentity.resolve(currentUser);
    if (!access.canUseApp || access.member === null) throw new BizException(BizCode.FORBIDDEN);
    return this.appActivities.registrationInsuranceForMember(
      params.id,
      access.member.id,
      currentUser,
    );
  }

  @Get(':id')
  @LoginScoped('app-activity-catalog', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary:
      'App 视角活动详情(仅 published；invitation 仅本人受邀；draft / cancelled / terminated / completed / 软删 / 不存在统一 → 404) [auth]',
  })
  @ApiWrappedOkResponse(AppActivityDetailDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID,
  )
  async findOne(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() { id }: IdParamDto,
  ): Promise<AppActivityDetailDto> {
    // 沿 listAvailable 同一准入(§6.1 / §6.2);不沿 P2-3 admin-without-member 例外。
    const access = await this.appIdentity.resolve(currentUser);
    if (!access.canUseApp || access.member === null) {
      throw new BizException(BizCode.FORBIDDEN);
    }

    return this.appActivities.findVisibleByIdForMember(id, access.member.id, currentUser);
  }
}
