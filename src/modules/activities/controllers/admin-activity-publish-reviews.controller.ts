import {
  EffectivePreviewDto,
  ConfirmEffectiveDto,
  EffectiveComparisonDto,
  EffectiveTargetsDto,
  EffectiveReceiptDto,
} from '../activity-effective.dto';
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
import { IdParamDto } from '../../../common/dto/id-param.dto';
import { PageResultDto } from '../../../common/dto/pagination.dto';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import type { AuditMeta } from '../../audit-logs/audit-logs.types';
import {
  AdminActivityPublishReviewReadResponseDto,
  ApproveActivityPublishReviewDto,
  ActivityPublishReviewResponseDto,
  ListActivityPublishReviewsQueryDto,
  ReturnActivityPublishReviewDto,
} from '../activity-publish-review.dto';
import { ActivityPublishReviewQueryService } from '../activity-publish-review-query.service';
import { ActivityPublishReviewService } from '../activity-publish-review.service';
import { ActivityPublishReviewPolicyQueryService } from '../activity-publish-review-policy-query.service';
import {
  ActivityPublishReviewReferencedPoliciesQueryDto,
  ActivityPublishReviewReferencedPoliciesResponseDto,
} from '../activity-publish-review-policy.dto';
import { RequiresPermission } from '../../../common/decorators/route-authz.decorator';

@ApiTags('Admin - Activity Publish Reviews')
@ApiBearerAuth()
@Controller('admin/v1/activity-publish-reviews')
export class AdminActivityPublishReviewsController {
  constructor(
    private readonly queryService: ActivityPublishReviewQueryService,
    private readonly reviewService: ActivityPublishReviewService,
    private readonly policyQueryService: ActivityPublishReviewPolicyQueryService,
  ) {}

  private auditMeta(req: Request): AuditMeta {
    return {
      requestId: req.id as string,
      ip: req.ip ?? null,
      ua: req.headers['user-agent'] ?? null,
    };
  }

  @Get('effective/drafts')
  @RequiresPermission('activity.publish.record', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '查询有发布权的普通草稿 [rbac: activity.publish.record]' })
  @ApiWrappedOkResponse(EffectiveTargetsDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
  )
  async listEffectiveDrafts(@CurrentUser() user: CurrentUserPayload): Promise<EffectiveTargetsDto> {
    return this.reviewService.effectiveTargets(user);
  }

  @Get('effective/:id/target')
  @RequiresPermission('activity.publish.record', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '读取本活动直接操作范围 [rbac: activity.publish.record]' })
  @ApiWrappedOkResponse(EffectiveTargetsDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
  )
  async getEffectiveTarget(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: IdParamDto,
  ): Promise<EffectiveTargetsDto> {
    return this.reviewService.effectiveTargets(user, params.id);
  }

  @Post('effective/:id/preview')
  @RequiresPermission('activity.publish.record', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '核对直接发布或场次变更，不生效 [rbac: activity.publish.record]' })
  @ApiWrappedOkResponse(EffectiveComparisonDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
  )
  async previewEffective(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Body() dto: EffectivePreviewDto,
  ): Promise<EffectiveComparisonDto> {
    return this.reviewService.effective(params.id, dto, user);
  }

  @Post('effective/:id/confirm')
  @RequiresPermission('activity.publish.record', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '明确确认直接生效，不处理待审申请 [rbac: activity.publish.record]' })
  @ApiWrappedOkResponse(EffectiveReceiptDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
  )
  async confirmEffective(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Body() dto: ConfirmEffectiveDto,
    @Req() req: Request,
  ): Promise<EffectiveReceiptDto> {
    return this.reviewService.effective(params.id, dto, user, this.auditMeta(req));
  }
  @Get()
  @RequiresPermission('activity-review.read.request', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary:
      '发布审核工作台(按显式 reviewer RoleBinding 的组织范围过滤) [rbac: activity-review.read.request]',
  })
  @ApiWrappedPageResponse(AdminActivityPublishReviewReadResponseDto)
  @ApiBizErrorResponse(BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.RBAC_FORBIDDEN)
  list(
    @Query() query: ListActivityPublishReviewsQueryDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<PageResultDto<AdminActivityPublishReviewReadResponseDto>> {
    return this.queryService.list(query, user);
  }

  @Get(':id')
  @RequiresPermission('activity-review.read.request', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary: '发布审核详情 [rbac: activity-review.read.request]',
  })
  @ApiWrappedOkResponse(AdminActivityPublishReviewReadResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
  )
  findOne(
    @Param() params: IdParamDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<AdminActivityPublishReviewReadResponseDto> {
    return this.queryService.findOne(params.id, user);
  }

  @Get(':id/referenced-policies')
  @RequiresPermission('activity-review.read.request', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary:
      '仅读取本审核冻结base和target实际引用的完整政策版本；不授予政策目录读取权 [rbac: activity-review.read.request]',
  })
  @ApiWrappedOkResponse(ActivityPublishReviewReferencedPoliciesResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
  )
  referencedPolicies(
    @Param() params: IdParamDto,
    @Query() _query: ActivityPublishReviewReferencedPoliciesQueryDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<ActivityPublishReviewReferencedPoliciesResponseDto> {
    return this.policyQueryService.findOne(params.id, user);
  }

  @Post(':id/approve')
  @RequiresPermission('activity.publish.record', { require: 'all', engine: 'rbac-global' })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '通过待处理发布审核并发布活动 [rbac: activity.publish.record]',
  })
  @ApiWrappedOkResponse(ActivityPublishReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
    BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
    BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
    BizCode.ACTIVITY_PUBLISH_REVIEW_LIVE_SESSION_REQUIRED,
    BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
    BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED,
    BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT,
    BizCode.ACTIVITY_METRIC_REFERENCE_UNAVAILABLE,
    BizCode.ACTIVITY_TIME_POLICY_SELECTION_REFERENCE_UNAVAILABLE,
    BizCode.ACTIVITY_TIME_POLICY_SELECTION_STALE,
    BizCode.ACTIVITY_TIME_POLICY_SELECTION_POLICY_UNAVAILABLE,
    BizCode.SERVICE_UNAVAILABLE,
  )
  approve(
    @Param() params: IdParamDto,
    @Body() dto: ApproveActivityPublishReviewDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<ActivityPublishReviewResponseDto> {
    return this.reviewService.approve(params.id, dto, user, this.auditMeta(req));
  }

  @Post(':id/return')
  @RequiresPermission('activity-review.return.request', { require: 'all', engine: 'rbac-global' })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '退回待处理发布审核 [rbac: activity-review.return.request]',
  })
  @ApiWrappedOkResponse(ActivityPublishReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_NOTE_REQUIRED,
    BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
    BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
  )
  returnReview(
    @Param() params: IdParamDto,
    @Body() dto: ReturnActivityPublishReviewDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<ActivityPublishReviewResponseDto> {
    return this.reviewService.returnReview(params.id, dto, user, this.auditMeta(req));
  }
}
