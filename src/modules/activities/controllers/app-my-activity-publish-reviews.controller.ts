import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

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
import {
  AppMyActivityPublishReviewParamsDto,
  AppMyActivityPublishReviewWithdrawalDto,
  AppMyPendingActivityPublishReviewDto,
  AppWithdrawMyActivityPublishReviewDto,
  ListAppMyPendingActivityPublishReviewsQueryDto,
} from '../dto/app/app-my-activity-publish-review.dto';
import { MyActivityPublishReviewsService } from '../my-activity-publish-reviews.service';

@ApiTags('Mobile - My Activity Publish Reviews')
@ApiBearerAuth()
@Controller('app/v1/my/activity-publish-reviews')
export class AppMyActivityPublishReviewsController {
  constructor(private readonly reviews: MyActivityPublishReviewsService) {}

  @Get('pending')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '查询我提交且仍可撤回的活动发布申请 [auth]' })
  @ApiWrappedPageResponse(AppMyPendingActivityPublishReviewDto)
  @ApiBizErrorResponse(BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  pending(
    @Query() query: ListAppMyPendingActivityPublishReviewsQueryDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<PageResultDto<AppMyPendingActivityPublishReviewDto>> {
    return this.reviews.pending(query, user);
  }

  @Post(':reviewId/withdraw')
  @HttpCode(HttpStatus.OK)
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '按申请号和活动 ID 撤回我提交的待审申请 [auth]' })
  @ApiWrappedOkResponse(AppMyActivityPublishReviewWithdrawalDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
  )
  withdraw(
    @Param() params: AppMyActivityPublishReviewParamsDto,
    @Body() input: AppWithdrawMyActivityPublishReviewDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<AppMyActivityPublishReviewWithdrawalDto> {
    return this.reviews.withdraw(
      { reviewId: params.reviewId, activityId: input.activityId },
      user,
      {
        requestId: req.id as string,
        ip: req.ip ?? null,
        ua: req.headers['user-agent'] ?? null,
      },
    );
  }
}
