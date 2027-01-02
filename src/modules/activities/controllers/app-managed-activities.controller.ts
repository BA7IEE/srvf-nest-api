import { IdParamDto } from '../../../common/dto/id-param.dto';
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
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ApiBizErrorResponse,
  ApiWrappedArrayResponse,
  ApiWrappedCreatedResponse,
  ApiWrappedNullableResponse,
  ApiWrappedOkResponse,
  ApiWrappedPageResponse,
} from '../../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { ordinaryInitiationDescription } from '../activity-initiation-description';
import { BizException } from '../../../common/exceptions/biz.exception';
import type { AuditMeta } from '../../audit-logs/audit-logs.types';
import { AppIdentityResolver } from '../../users/app-identity.resolver';
import { AppManagedActivitiesService } from '../app-managed-activities.service';
import { ActivityCoverService } from '../activity-cover.service';
import { ActivityEndingWorkbenchQueryService } from '../activity-ending-workbench-query.service';
import { ActivityOutcomeReportQueryService } from '../activity-outcome-report-query.service';
import {
  AppActivityOutcomeReportDetailDto,
  AppActivityOutcomeReportBatchDto,
  AppActivityOutcomeReportQueryDto,
  AppActivityOutcomeReportEmptyQueryDto,
} from '../dto/app/app-activity-outcome-report.dto';
import { AppActivityEndingWorkbenchDto } from '../dto/app/app-ending-workbench.dto';
import { AppActivityOutcomeParamsDto } from '../dto/app/app-activity-outcome.dto';
import { ActivityArchiveService } from '../activity-archive.service';
import { ActivityLifecycleService } from '../activity-lifecycle.service';
import { ActivitySettlementHttpService } from '../activity-settlement-http.service';
import type { CreateActivityDto, UpdateActivityDto } from '../activities.dto';
import {
  ActivityPublishReviewResponseDto,
  ActivityTemplateResolutionResponseDto,
  ChangeReviewDto,
  SubmitAppInitialActivityPublishReviewDto,
  AppInitialActivityPublishReviewResponseDto,
} from '../activity-publish-review.dto';
import {
  AppActivityInitiationOrganizationOptionDto,
  AppManagedActivitiesQueryDto,
  AppManagedActivityDetailDto,
  AppManagedActivityDetailQueryDto,
  AppManagedActivityListItemDto,
  AppManagedActivityParamsDto,
  AppManagedActivityProjectionDto,
  AppManagedDraftCreationReceiptDto,
  AppManagedDraftCreationReceiptQueryDto,
  AppSubmitActivityChangeReviewDto,
  CreateAppManagedActivityDto,
  SetAppManagedActivityCoverDto,
  SetAppManagedActivityGalleryDto,
  PatchAppManagedActivityDto,
  UpdateAppManagedActivityDto,
} from '../dto/app/app-managed-activity.dto';
import {
  AppManagedActivitySessionDto,
  AppManagedActivitySessionPositionDto,
  AppManagedActivitySessionPositionParamsDto,
  AppManagedActivitySessionPositionsQueryDto,
  AppManagedActivitySessionParamsDto,
  AppManagedActivitySessionsQueryDto,
  CreateAppManagedActivitySessionDto,
  CreateAppManagedActivitySessionPositionDto,
  UpdateAppManagedActivitySessionDto,
  UpdateAppManagedActivitySessionPositionDto,
} from '../dto/app/app-managed-activity-draft.dto';
import {
  AppActivityArchiveResultDto,
  AppActivityCompleteResultDto,
  AppActivityLifecycleResultDto,
  AppEvidenceSealResultDto,
  AppUnlockAttendanceDto,
  AppUnlockAttendanceResultDto,
  AppManagedActivityArchiveCommandDto,
  AppManagedActivityCancelCommandDto,
  AppManagedActivityCloneCommandDto,
  AppManagedActivityCloneResultDto,
  AppManagedActivityTerminateCommandDto,
  AppManagedActivityUnarchiveCommandDto,
} from '../dto/app/app-activity-lifecycle.dto';
import {
  AppSettlementCloseCommandDto,
  AppSettlementCloseResponseDto,
  AppSettlementGenerateCommandDto,
  AppSettlementGenerateResponseDto,
  AppSettlementResubmitCommandDto,
  AppSettlementWithdrawCommandDto,
  AppSettlementWithdrawResponseDto,
  AppSettlementSubmitCommandDto,
  AppSettlementSubmitResponseDto,
} from '../dto/app/app-settlement-command.dto';
import {
  AppSettlementItemDto,
  AppSettlementBatchUpdateDto,
  AppSettlementBatchResponseDto,
  AppSettlementItemParamsDto,
  AppSettlementItemsQueryDto,
  AppSettlementUpdatedDraftItemResponseDto,
  AppSettlementVersionDetailQueryDto,
  AppSettlementVersionDetailResponseDto,
  AppSettlementVersionParamsDto,
  AppSettlementWorkbenchResponseDto,
  AppSettlementUpdateDraftItemDto,
} from '../dto/app/app-settlement-workbench.dto';
import {
  AppManagedRegistrationFormDto,
  PutAppManagedRegistrationFormDto,
} from '../dto/app/app-registration-form.dto';
import {
  AppActivityQualificationRulesDto,
  PutAppManagedActivityQualificationRulesDto,
} from '../dto/app/app-activity-qualification-rules.dto';
import { RegistrationFormVersionService } from '../registration-form-version.service';
import { QualificationRuleSetVersionService } from '../qualification-rule-set-version.service';
import { LoginScoped, RequiresPermission } from '../../../common/decorators/route-authz.decorator';

@ApiTags('Mobile - Managed Activities')
@ApiBearerAuth()
@Controller('app/v1/my/managed-activities')
export class AppManagedActivitiesController {
  constructor(
    private readonly identity: AppIdentityResolver,
    private readonly service: AppManagedActivitiesService,
    private readonly lifecycle: ActivityLifecycleService,
    private readonly archives: ActivityArchiveService,
    private readonly settlements: ActivitySettlementHttpService,
    private readonly registrationForms: RegistrationFormVersionService,
    private readonly qualificationRules: QualificationRuleSetVersionService,
    // P2-14 刀 A:与 Admin controller 委托的是同一个 service —— 校验只有一份。
    private readonly covers: ActivityCoverService,
    private readonly endingWorkbench: ActivityEndingWorkbenchQueryService,
    private readonly outcomeReports: ActivityOutcomeReportQueryService,
  ) {}

  @Post('outcome-reports/query')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('activity.outcome.read', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @ApiOperation({
    summary: '批量读取有权活动的正式成果报告，不跨活动求和 [rbac: activity.outcome.read]',
  })
  @ApiWrappedOkResponse(AppActivityOutcomeReportBatchDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE,
  )
  queryOutcomeReports(
    @Body() dto: AppActivityOutcomeReportQueryDto,
    @Query() _query: AppActivityOutcomeReportEmptyQueryDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.outcomeReports.query(dto.activityIds, user);
  }

  @Get('effective/drafts')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '查询有发布权的普通草稿 [auth]' })
  @ApiWrappedOkResponse(EffectiveTargetsDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
  )
  async listEffectiveDrafts(@CurrentUser() user: CurrentUserPayload): Promise<EffectiveTargetsDto> {
    await this.resolveMemberId(user);
    return this.service.reviews.effectiveTargets(user);
  }

  @Get('effective/:id/target')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '读取本活动直接操作范围 [auth]' })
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
    await this.resolveMemberId(user);
    return this.service.reviews.effectiveTargets(user, params.id);
  }

  @Post('effective/:id/preview')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '核对直接发布或场次变更，不生效 [auth]' })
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
    await this.resolveMemberId(user);
    return this.service.reviews.effective(params.id, dto, user);
  }

  @Post('effective/:id/confirm')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '明确确认直接生效，不处理待审申请 [auth]' })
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
    await this.resolveMemberId(user);
    return this.service.reviews.effective(params.id, dto, user, this.auditMeta(req));
  }
  @Get(':activityId/outcome-report')
  @RequiresPermission('activity.outcome.read', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @ApiOperation({ summary: '读取有权活动的正式成果报告 [rbac: activity.outcome.read]' })
  @ApiWrappedOkResponse(AppActivityOutcomeReportDetailDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE,
  )
  getOutcomeReport(
    @Param() params: AppActivityOutcomeParamsDto,
    @Query() _query: AppActivityOutcomeReportEmptyQueryDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.outcomeReports.get(params.activityId, user);
  }

  @Get(':activityId/ending-workbench')
  @RequiresPermission('activity.outcome.read', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @ApiOperation({ summary: '读取活动结束摘要，提示不代表操作权限 [rbac: activity.outcome.read]' })
  @ApiWrappedOkResponse(AppActivityEndingWorkbenchDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE,
  )
  getEndingWorkbench(
    @Param() params: AppActivityOutcomeParamsDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.endingWorkbench.get(params.activityId, user);
  }

  @Get('organization-options')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 获取当前队员可发起活动的组织 options [auth]' })
  @ApiWrappedArrayResponse(AppActivityInitiationOrganizationOptionDto)
  @ApiBizErrorResponse(
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_INITIATOR_NOT_FORMAL,
  )
  async organizationOptions(
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<AppActivityInitiationOrganizationOptionDto[]> {
    const memberId = await this.resolveMemberId(user);
    return this.service.organizationOptions(user, memberId);
  }

  @Get()
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 我发起或承担责任的活动分页 [auth]' })
  @ApiWrappedPageResponse(AppManagedActivityListItemDto)
  @ApiBizErrorResponse(BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  async list(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: AppManagedActivitiesQueryDto,
  ) {
    return this.service.list(await this.resolveMemberId(user), query);
  }

  @Post()
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @RequiresPermission('activity-responsibility.override.record', 'activity.create.cross-org')
  @ApiOperation({
    summary: 'App 正式队员创建本人作为发起人的活动草稿 [auth]',
    description: ordinaryInitiationDescription + '正式队员须在本人所属部门发起，重试时重新校验。',
  })
  @ApiWrappedCreatedResponse(AppManagedActivityDetailDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ORGANIZATION_NOT_FOUND,
    BizCode.ORGANIZATION_INACTIVE,
    BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN,
    BizCode.ACTIVITY_INITIATOR_NOT_FORMAL,
    BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN,
    BizCode.ACTIVITY_RESPONSIBILITY_WORKFLOW_NOT_ENABLED,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async create(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: CreateAppManagedActivityDto,
    @Req() req: Request,
  ): Promise<AppManagedActivityDetailDto> {
    await this.resolveMemberId(user);
    return this.service.create(this.toCreateDto(dto), user, this.auditMeta(req), dto.operationKey);
  }

  @Get('draft-creation-receipt')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '读取当前账号的普通草稿创建回执 [auth]' })
  @ApiWrappedOkResponse(AppManagedDraftCreationReceiptDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async getDraftCreationReceipt(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: AppManagedDraftCreationReceiptQueryDto,
  ): Promise<AppManagedDraftCreationReceiptDto> {
    const memberId = await this.resolveMemberId(user);
    return this.service.readDraftCreationReceipt(memberId, user, query.operationKey);
  }

  @Post(':activityId/cancel')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @RequiresPermission('activity-responsibility.override.record')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 发起人/负责人在首场开始前取消活动 [auth]' })
  @ApiWrappedOkResponse(AppActivityLifecycleResultDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_LIFECYCLE_OPERATION_KEY_CONFLICT,
  )
  async cancel(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppManagedActivityCancelCommandDto,
    @Req() req: Request,
  ): Promise<AppActivityLifecycleResultDto> {
    await this.resolveMemberId(user);
    return await this.lifecycle.cancel(params.activityId, dto, user, this.auditMeta(req));
  }

  @Post(':activityId/complete')
  @RequiresPermission('activity.complete.record', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'App 负责人完结已结束的活动，开放队员评价 [rbac: activity.complete.record]',
  })
  @ApiWrappedOkResponse(AppActivityCompleteResultDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
  )
  async complete(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Req() req: Request,
  ): Promise<AppActivityCompleteResultDto> {
    await this.resolveMemberId(user);
    return this.lifecycle.complete(params.activityId, user, this.auditMeta(req));
  }

  @Post(':activityId/terminate')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @RequiresPermission('activity-responsibility.override.record')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 负责人提前终止已开始的 published 活动 [auth]' })
  @ApiWrappedOkResponse(AppActivityLifecycleResultDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_LIFECYCLE_OPERATION_KEY_CONFLICT,
  )
  async terminate(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppManagedActivityTerminateCommandDto,
    @Req() req: Request,
  ): Promise<AppActivityLifecycleResultDto> {
    await this.resolveMemberId(user);
    return await this.lifecycle.terminate(params.activityId, dto, user, this.auditMeta(req));
  }

  // ===== 归档 / 撤销归档(§6.6 + AC-004 / AC-064;维护者 2026-08-25 拍板)=====
  //
  // 判权与 cancel / terminate 逐字同形(responsibility scope +
  // activity-responsibility.override.record)—— **零新增权限码**,seed 一个字不动。
  @Post(':activityId/archive')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @RequiresPermission('activity-responsibility.override.record')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'App 归档活动(长期无人处理的草稿 / 已关账且过等待期的活动) [auth]',
  })
  @ApiWrappedOkResponse(AppActivityArchiveResultDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_ARCHIVE_DRAFT_NOT_STALE,
    BizCode.ACTIVITY_ARCHIVE_NOT_CLOSED,
    BizCode.ACTIVITY_ARCHIVE_WAITING_PERIOD_NOT_ELAPSED,
    BizCode.ACTIVITY_LIFECYCLE_OPERATION_KEY_CONFLICT,
  )
  async archive(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppManagedActivityArchiveCommandDto,
    @Req() req: Request,
  ): Promise<AppActivityArchiveResultDto> {
    await this.resolveMemberId(user);
    return await this.archives.archive(params.activityId, dto, user, this.auditMeta(req));
  }

  @Post(':activityId/unarchive')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @RequiresPermission('activity-responsibility.override.record')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 撤销归档,活动退回归档前的状态 [auth]' })
  @ApiWrappedOkResponse(AppActivityArchiveResultDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_LIFECYCLE_OPERATION_KEY_CONFLICT,
  )
  async unarchive(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppManagedActivityUnarchiveCommandDto,
    @Req() req: Request,
  ): Promise<AppActivityArchiveResultDto> {
    await this.resolveMemberId(user);
    return await this.archives.unarchive(params.activityId, dto, user, this.auditMeta(req));
  }

  @Post(':activityId/clone')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @RequiresPermission('activity-responsibility.override.record', 'activity.create.cross-org')
  @ApiOperation({
    summary: 'App 发起人/负责人复制活动配置与正文图片为新草稿 [auth]',
    description:
      ordinaryInitiationDescription +
      '复制时须有源活动的复制资格，重试时重新核验目标部门的发起资格。',
  })
  @ApiWrappedCreatedResponse(AppManagedActivityCloneResultDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ORGANIZATION_NOT_FOUND,
    BizCode.ORGANIZATION_INACTIVE,
    BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN,
    BizCode.ACTIVITY_INITIATOR_NOT_FORMAL,
    BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN,
    BizCode.ACTIVITY_CLONE_SOURCE_CHANGED,
    BizCode.ACTIVITY_LIFECYCLE_OPERATION_KEY_CONFLICT,
    BizCode.ATTACHMENT_NOT_FOUND,
    BizCode.ATTACHMENT_OWNER_TYPE_INVALID,
    BizCode.ATTACHMENT_SIZE_EXCEEDED,
    BizCode.ATTACHMENT_MIME_NOT_ALLOWED,
    BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING,
  )
  async clone(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppManagedActivityCloneCommandDto,
    @Req() req: Request,
  ): Promise<AppManagedActivityCloneResultDto> {
    await this.resolveMemberId(user);
    return await this.lifecycle.clone(params.activityId, dto, user, this.auditMeta(req));
  }

  @Get(':activityId/registration-form')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 获取本人 managed 活动当前报名表定义 [auth]' })
  @ApiWrappedNullableResponse(AppManagedRegistrationFormDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
  )
  async getRegistrationForm(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
  ): Promise<AppManagedRegistrationFormDto | null> {
    await this.resolveMemberId(user);
    return this.registrationForms.getManaged(params.activityId, user);
  }

  @Put(':activityId/registration-form')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 直改本人 draft 活动报名表定义；已发布活动须走变更审核 [auth]' })
  @ApiWrappedNullableResponse(AppManagedRegistrationFormDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_STATUS_INVALID,
  )
  async putRegistrationForm(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: PutAppManagedRegistrationFormDto,
    @Req() req: Request,
  ): Promise<AppManagedRegistrationFormDto | null> {
    await this.resolveMemberId(user);
    return this.registrationForms.putManaged(params.activityId, dto, user, this.auditMeta(req));
  }

  // ============ P2-14 刀 A:设 / 清封面与图集(App 面)============
  //
  // 判权与同 controller 的 registration-form 等写端点一致(responsibility scope);
  // 归属锚仍是发起人字段,越权一律 404 —— 由 ActivityCoverService 内的
  // lockAndFindManagedActivityOrThrow 承担,不在此重复。
  //
  // ⚠️ 与 registration-form 不同:封面 / 图集**不**受「已发布须走变更审核」约束,
  // 因为它们改造前就在「已发布可直改的展示字段」白名单里(见 activity-cover.service.ts)。

  @Put(':activityId/cover')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary: 'App 设 / 清本人 managed 活动封面(attachmentId 须为本活动附件;null 清空) [auth]',
  })
  @ApiWrappedOkResponse(AppManagedActivityDetailDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING,
  )
  async setCover(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: SetAppManagedActivityCoverDto,
    @Req() req: Request,
  ): Promise<AppManagedActivityDetailDto> {
    const memberId = await this.resolveMemberId(user);
    await this.covers.setCoverManaged(
      params.activityId,
      dto.attachmentId,
      user,
      this.auditMeta(req),
      dto.expectedUpdatedAt,
    );
    return this.service.detail(params.activityId, memberId, user);
  }

  @Put(':activityId/gallery')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary: 'App 设 / 清本人 managed 活动图集(每个 id 须为本活动附件;[] 清空) [auth]',
  })
  @ApiWrappedOkResponse(AppManagedActivityDetailDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING,
  )
  async setGallery(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: SetAppManagedActivityGalleryDto,
    @Req() req: Request,
  ): Promise<AppManagedActivityDetailDto> {
    const memberId = await this.resolveMemberId(user);
    await this.covers.setGalleryManaged(
      params.activityId,
      dto.attachmentIds,
      user,
      this.auditMeta(req),
      dto.expectedUpdatedAt,
    );
    return this.service.detail(params.activityId, memberId, user);
  }

  @Get(':activityId/qualification-rules')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 获取本人 managed 活动当前资格规则定义 [auth]' })
  @ApiWrappedOkResponse(AppActivityQualificationRulesDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID,
  )
  async getQualificationRules(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
  ): Promise<AppActivityQualificationRulesDto> {
    await this.resolveMemberId(user);
    return this.qualificationRules.getManaged(params.activityId, user);
  }

  @Put(':activityId/qualification-rules')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 全量替换本人 draft 活动资格规则；已发布活动须走变更审核 [auth]' })
  @ApiWrappedOkResponse(AppActivityQualificationRulesDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID,
  )
  async putQualificationRules(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: PutAppManagedActivityQualificationRulesDto,
    @Req() req: Request,
  ): Promise<AppActivityQualificationRulesDto> {
    await this.resolveMemberId(user);
    return await this.qualificationRules.putManaged(
      params.activityId,
      dto,
      user,
      this.auditMeta(req),
    );
  }

  @Post(':activityId/evidence-seals/unlock')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '负责人解锁未送审或审核退回的考勤，原封场凭证失效 [auth]' })
  @ApiWrappedOkResponse(AppUnlockAttendanceResultDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.EVIDENCE_SEAL_REVISION_CHANGED,
  )
  async unlockAttendance(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppUnlockAttendanceDto,
    @Req() req: Request,
  ): Promise<AppUnlockAttendanceResultDto> {
    await this.resolveMemberId(user);
    return this.lifecycle.unlockAttendance(
      params.activityId,
      dto.expectedSealId,
      user,
      this.auditMeta(req),
    );
  }

  @Post(':activityId/evidence-seals')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @RequiresPermission('activity-responsibility.override.record')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 负责人执行机器证据封场；缺口与 seal 结果沿既有服务透传 [auth]' })
  @ApiWrappedOkResponse(AppEvidenceSealResultDto)
  @ApiBizErrorResponse(
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.EVIDENCE_SEAL_CHECKOUT_WINDOW_OPEN,
    BizCode.EVIDENCE_SEAL_OPEN_SEGMENT_EXISTS,
    BizCode.EVIDENCE_SEAL_MANUAL_REVIEW_PENDING,
    BizCode.EVIDENCE_SEAL_UNPROCESSED_EVENT_EFFECT,
    BizCode.EVIDENCE_SEAL_CHANGE_REVIEW_PENDING,
    BizCode.EVIDENCE_SEAL_REVISION_CHANGED,
    BizCode.EVIDENCE_SEAL_ALREADY_ACTIVE,
  )
  async evidenceSeal(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Req() req: Request,
  ): Promise<AppEvidenceSealResultDto> {
    await this.resolveMemberId(user);
    return await this.lifecycle.seal(params.activityId, user, this.auditMeta(req));
  }

  @Get(':activityId/sessions')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 分页查看发起或有报名管理职责的活动场次 [auth]' })
  @ApiWrappedPageResponse(AppManagedActivitySessionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async listSessions(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Query() query: AppManagedActivitySessionsQueryDto,
  ) {
    await this.resolveMemberId(user);
    return this.service.listSessions(params.activityId, query, user);
  }

  @Post(':activityId/sessions')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 为本人 draft 活动新增场次 [auth]' })
  @ApiWrappedCreatedResponse(AppManagedActivitySessionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_SESSION_CODE_ALREADY_EXISTS,
    BizCode.ACTIVITY_SESSION_NAME_ALREADY_EXISTS,
    BizCode.ACTIVITY_SESSION_CAPACITY_INVALID,
    BizCode.ACTIVITY_SESSION_TIME_RANGE_INVALID,
    BizCode.ACTIVITY_SESSION_WINDOW_INVALID,
    BizCode.ACTIVITY_SESSION_LOCATION_POLICY_INVALID,
  )
  async createSession(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: CreateAppManagedActivitySessionDto,
    @Req() req: Request,
  ): Promise<AppManagedActivitySessionDto> {
    await this.resolveMemberId(user);
    return this.service.createSession(params.activityId, dto, user, this.auditMeta(req));
  }

  @Patch(':activityId/sessions/:sessionId')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 修改本人 draft 活动场次 [auth]' })
  @ApiWrappedOkResponse(AppManagedActivitySessionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_SESSION_NAME_ALREADY_EXISTS,
    BizCode.ACTIVITY_SESSION_CAPACITY_INVALID,
    BizCode.ACTIVITY_SESSION_TIME_RANGE_INVALID,
    BizCode.ACTIVITY_SESSION_WINDOW_INVALID,
    BizCode.ACTIVITY_SESSION_LOCATION_POLICY_INVALID,
    BizCode.ACTIVITY_SESSION_POSITION_TIME_RANGE_INVALID,
  )
  async updateSession(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivitySessionParamsDto,
    @Body() dto: UpdateAppManagedActivitySessionDto,
    @Req() req: Request,
  ): Promise<AppManagedActivitySessionDto> {
    await this.resolveMemberId(user);
    return this.service.updateSession(
      params.activityId,
      params.sessionId,
      dto,
      user,
      this.auditMeta(req),
    );
  }

  @Delete(':activityId/sessions/:sessionId')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 软删本人 draft 活动场次 [auth]' })
  @ApiWrappedOkResponse(AppManagedActivitySessionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_PARTICIPATION_EXISTS_DELETE_FORBIDDEN,
  )
  async deleteSession(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivitySessionParamsDto,
    @Req() req: Request,
  ): Promise<AppManagedActivitySessionDto> {
    await this.resolveMemberId(user);
    return this.service.deleteSession(
      params.activityId,
      params.sessionId,
      user,
      this.auditMeta(req),
    );
  }

  @Get(':activityId/sessions/:sessionId/positions')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 分页查看发起或有报名管理职责的活动场次岗位 [auth]' })
  @ApiWrappedPageResponse(AppManagedActivitySessionPositionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async listSessionPositions(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivitySessionParamsDto,
    @Query() query: AppManagedActivitySessionPositionsQueryDto,
  ) {
    await this.resolveMemberId(user);
    return this.service.listSessionPositions(params.activityId, params.sessionId, query, user);
  }

  @Post(':activityId/sessions/:sessionId/positions')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 为本人 draft 场次新增岗位 [auth]' })
  @ApiWrappedCreatedResponse(AppManagedActivitySessionPositionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ATTENDANCE_ROLE_CODE_INVALID,
    BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
    BizCode.ACTIVITY_RESPONSIBILITY_TARGET_INVALID,
    BizCode.ACTIVITY_SESSION_POSITION_CODE_ALREADY_EXISTS,
    BizCode.ACTIVITY_SESSION_POSITION_NAME_ALREADY_EXISTS,
    BizCode.ACTIVITY_SESSION_POSITION_CAPACITY_INVALID,
    BizCode.ACTIVITY_SESSION_POSITION_TIME_RANGE_INVALID,
    BizCode.ACTIVITY_SESSION_POSITION_LOCATION_POLICY_INVALID,
  )
  async createSessionPosition(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivitySessionParamsDto,
    @Body() dto: CreateAppManagedActivitySessionPositionDto,
    @Req() req: Request,
  ): Promise<AppManagedActivitySessionPositionDto> {
    await this.resolveMemberId(user);
    return this.service.createSessionPosition(
      params.activityId,
      params.sessionId,
      dto,
      user,
      this.auditMeta(req),
    );
  }

  @Patch(':activityId/sessions/:sessionId/positions/:positionId')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 修改本人 draft 场次岗位 [auth]' })
  @ApiWrappedOkResponse(AppManagedActivitySessionPositionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ATTENDANCE_ROLE_CODE_INVALID,
    BizCode.ACTIVITY_GENDER_REQUIREMENT_CODE_INVALID,
    BizCode.ACTIVITY_RESPONSIBILITY_TARGET_INVALID,
    BizCode.ACTIVITY_SESSION_POSITION_NAME_ALREADY_EXISTS,
    BizCode.ACTIVITY_SESSION_POSITION_CAPACITY_INVALID,
    BizCode.ACTIVITY_SESSION_POSITION_TIME_RANGE_INVALID,
    BizCode.ACTIVITY_SESSION_POSITION_LOCATION_POLICY_INVALID,
  )
  async updateSessionPosition(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivitySessionPositionParamsDto,
    @Body() dto: UpdateAppManagedActivitySessionPositionDto,
    @Req() req: Request,
  ): Promise<AppManagedActivitySessionPositionDto> {
    await this.resolveMemberId(user);
    return this.service.updateSessionPosition(
      params.activityId,
      params.sessionId,
      params.positionId,
      dto,
      user,
      this.auditMeta(req),
    );
  }

  @Delete(':activityId/sessions/:sessionId/positions/:positionId')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 软删本人 draft 场次岗位 [auth]' })
  @ApiWrappedOkResponse(AppManagedActivitySessionPositionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_PARTICIPATION_EXISTS_DELETE_FORBIDDEN,
  )
  async deleteSessionPosition(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivitySessionPositionParamsDto,
    @Req() req: Request,
  ): Promise<AppManagedActivitySessionPositionDto> {
    await this.resolveMemberId(user);
    return this.service.deleteSessionPosition(
      params.activityId,
      params.sessionId,
      params.positionId,
      user,
      this.auditMeta(req),
    );
  }

  @Post(':activityId/settlement/generate')
  @RequiresPermission('activity.settlement-generate.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 生成或刷新结算草稿 [rbac: activity.settlement-generate.record]' })
  @ApiWrappedOkResponse(AppSettlementGenerateResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_MISSING,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_SUPERSEDED,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_STALE,
    BizCode.SETTLEMENT_DRAFT_RUN_STATUS_INVALID,
    BizCode.SETTLEMENT_DRAFT_OPERATION_KEY_CONFLICT,
    BizCode.SETTLEMENT_DRAFT_JOB_ALREADY_ACTIVE,
  )
  async generateSettlement(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppSettlementGenerateCommandDto,
    @Req() req: Request,
  ): Promise<AppSettlementGenerateResponseDto> {
    await this.resolveMemberId(user);
    return await this.settlements.generate(
      params.activityId,
      dto.operationKey,
      user,
      this.auditMeta(req),
    );
  }

  @Post(':activityId/settlement/submit')
  @RequiresPermission('activity.settlement-submit.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'App 固化当前草稿为不可变结算版本 [rbac: activity.settlement-submit.record]',
  })
  @ApiWrappedOkResponse(AppSettlementSubmitResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.SETTLEMENT_SUBMIT_RUN_STATUS_INVALID,
    BizCode.SETTLEMENT_SUBMIT_DRAFT_MISSING,
    BizCode.SETTLEMENT_SUBMIT_EVIDENCE_SEAL_INACTIVE,
    BizCode.SETTLEMENT_SUBMIT_EVIDENCE_SEAL_STALE,
    BizCode.SETTLEMENT_SUBMIT_EXPECTED_DRAFT_VERSION_MISMATCH,
    BizCode.SETTLEMENT_SUBMIT_EXPECTED_EVIDENCE_SEAL_MISMATCH,
    BizCode.SETTLEMENT_SUBMIT_PENDING_RESULT,
    BizCode.SETTLEMENT_SUBMIT_ITEM_COUNT_MISMATCH,
    BizCode.SETTLEMENT_SUBMIT_DUPLICATE_IDENTITY,
    BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT,
    BizCode.SETTLEMENT_SUBMIT_MISSING_RULE,
    BizCode.SETTLEMENT_RESULT_TOTALS_INCONSISTENT,
    BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT,
    BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN,
  )
  async submitSettlement(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppSettlementSubmitCommandDto,
    @Req() req: Request,
  ): Promise<AppSettlementSubmitResponseDto> {
    await this.resolveMemberId(user);
    return await this.settlements.submit(
      params.activityId,
      {
        operationKey: dto.operationKey,
        expectedDraftVersion: dto.expectedDraftVersion,
        evidenceSealId: dto.evidenceSealId,
        confirmation: dto.confirmation,
        ...(dto.expectedDraftHash === undefined
          ? {}
          : { expectedDraftHash: dto.expectedDraftHash }),
      },
      user,
      this.auditMeta(req),
    );
  }

  @Post(':activityId/settlement/close')
  @RequiresPermission('activity.settlement-close.record', { require: 'all', engine: 'rbac-global' })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'App 执行结算和账本检查后机器关账 [rbac: activity.settlement-close.record]',
  })
  @ApiWrappedOkResponse(AppSettlementCloseResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CLOSURE_EXPECTED_SETTLEMENT_VERSION_MISMATCH,
    BizCode.ACTIVITY_CLOSURE_EXPECTED_POSTING_BATCH_MISMATCH,
    BizCode.ACTIVITY_CLOSURE_OPERATION_KEY_CONFLICT,
    BizCode.ACTIVITY_CLOSURE_ALREADY_ACTIVE,
    BizCode.ACTIVITY_CLOSURE_SETTLEMENT_INCOMPLETE,
  )
  async closeSettlement(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppSettlementCloseCommandDto,
    @Req() req: Request,
  ): Promise<AppSettlementCloseResponseDto> {
    await this.resolveMemberId(user);
    return await this.settlements.close(
      params.activityId,
      {
        operationKey: dto.operationKey,
        expectedSettlementVersionId: dto.expectedSettlementVersionId,
        expectedPostingBatchId: dto.expectedPostingBatchId,
      },
      user,
      this.auditMeta(req),
    );
  }

  @Get(':activityId/settlement')
  @RequiresPermission('activity.settlement-generate.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @ApiOperation({
    summary: 'App 查看负责人结算工作台摘要 [rbac: activity.settlement-generate.record]',
  })
  @ApiWrappedOkResponse(AppSettlementWorkbenchResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async settlementWorkbench(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
  ): Promise<AppSettlementWorkbenchResponseDto> {
    await this.resolveMemberId(user);
    return await this.settlements.workbench(params.activityId, user);
  }

  @Get(':activityId/settlement/items')
  @RequiresPermission('activity.settlement-generate.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @ApiOperation({
    summary: 'App 分页查看负责人结算逐人结果 [rbac: activity.settlement-generate.record]',
  })
  @ApiWrappedPageResponse(AppSettlementItemDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async settlementItems(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Query() query: AppSettlementItemsQueryDto,
  ) {
    await this.resolveMemberId(user);
    return await this.settlements.items(params.activityId, query, user);
  }

  @Patch(':activityId/settlement/items')
  @RequiresPermission('activity.settlement-update-draft.record', {
    require: 'all',
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary:
      'App 负责人批量认定本次结算草稿，任一人填写有误则整批不保存 [rbac: activity.settlement-update-draft.record]',
  })
  @ApiWrappedOkResponse(AppSettlementBatchResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.SETTLEMENT_DRAFT_UPDATE_RUN_STATUS_INVALID,
    BizCode.SETTLEMENT_DRAFT_UPDATE_EXPECTED_DRAFT_VERSION_MISMATCH,
    BizCode.SETTLEMENT_SUBMIT_DRAFT_MISSING,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_MISSING,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_SUPERSEDED,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_STALE,
    BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN,
    BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT,
    BizCode.SETTLEMENT_SUBMIT_MISSING_RULE,
    BizCode.CONTRIBUTION_RULE_POINTS_INVALID,
    BizCode.SETTLEMENT_SUBMIT_PENDING_RESULT,
  )
  async updateSettlementDraftItems(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppSettlementBatchUpdateDto,
  ): Promise<AppSettlementBatchResponseDto> {
    await this.resolveMemberId(user);
    return this.settlements.updateDraftItems(
      {
        activityId: params.activityId,
        reason: dto.reason,
        expectedDraftVersion: dto.expectedDraftVersion,
        items: dto.items.map(({ identityId, ...decision }) => ({
          ...decision,
          participationIdentityId: identityId,
        })),
      },
      user,
    );
  }

  @Patch(':activityId/settlement/items/:identityId')
  @RequiresPermission('activity.settlement-update-draft.record', {
    require: 'all',
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary:
      'App 负责人编辑当前 working draft 结算项 [rbac: activity.settlement-update-draft.record]',
  })
  @ApiWrappedOkResponse(AppSettlementUpdatedDraftItemResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.SETTLEMENT_DRAFT_UPDATE_RUN_STATUS_INVALID,
    BizCode.SETTLEMENT_DRAFT_UPDATE_EXPECTED_DRAFT_VERSION_MISMATCH,
    BizCode.SETTLEMENT_SUBMIT_DRAFT_MISSING,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_MISSING,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_SUPERSEDED,
    BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_STALE,
    BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN,
    BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT,
    BizCode.SETTLEMENT_SUBMIT_MISSING_RULE,
    BizCode.CONTRIBUTION_RULE_POINTS_INVALID,
    BizCode.SETTLEMENT_SUBMIT_PENDING_RESULT,
  )
  async updateSettlementDraftItem(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppSettlementItemParamsDto,
    @Body() dto: AppSettlementUpdateDraftItemDto,
  ): Promise<AppSettlementUpdatedDraftItemResponseDto> {
    await this.resolveMemberId(user);
    return await this.settlements.updateDraftItem(
      {
        activityId: params.activityId,
        participationIdentityId: params.identityId,
        expectedDraftVersion: dto.expectedDraftVersion,
        resultCode: dto.resultCode,
        recognizedServiceHours: dto.recognizedServiceHours,
        recognizedContributionPoints: dto.recognizedContributionPoints,
        reason: dto.reason,
      },
      user,
    );
  }

  @Get(':activityId/settlement/versions/:versionId')
  @RequiresPermission('activity.settlement-generate.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @ApiOperation({
    summary:
      'App 查看结算版本、差异和封场修订，现任负责人可核对当前普通整稿 [rbac: activity.settlement-generate.record]',
  })
  @ApiWrappedOkResponse(AppSettlementVersionDetailResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async settlementVersionDetail(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppSettlementVersionParamsDto,
    @Query() query: AppSettlementVersionDetailQueryDto = {},
  ): Promise<AppSettlementVersionDetailResponseDto> {
    await this.resolveMemberId(user);
    return await this.settlements.versionDetail(
      params.activityId,
      params.versionId,
      user,
      query.includeDraftConfirmation,
    );
  }

  @Post(':activityId/settlement/versions/:versionId/withdraw')
  @RequiresPermission('activity.settlement-submit.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'App 现任负责人撤回普通待一审考勤 [rbac: activity.settlement-submit.record]',
  })
  @ApiWrappedOkResponse(AppSettlementWithdrawResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.SETTLEMENT_SUBMIT_RUN_STATUS_INVALID,
    BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT,
    BizCode.SETTLEMENT_REVIEW_EXPECTED_VERSION_MISMATCH,
    BizCode.ACTIVITY_V11_WORKFLOW_NOT_ENABLED,
    BizCode.ACTIVITY_WORKFLOW_READONLY_MAINTENANCE,
  )
  async withdrawSettlement(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppSettlementVersionParamsDto,
    @Body() dto: AppSettlementWithdrawCommandDto,
    @Req() req: Request,
  ): Promise<AppSettlementWithdrawResponseDto> {
    await this.resolveMemberId(user);
    return this.settlements.withdraw(
      params.activityId,
      params.versionId,
      dto,
      user,
      this.auditMeta(req),
    );
  }

  @Post(':activityId/settlement/versions/:versionId/resubmit')
  @RequiresPermission('activity.settlement-submit.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'App 将 returned 结算版本基于当前 working draft 重新提交 [rbac: activity.settlement-submit.record]',
  })
  @ApiWrappedOkResponse(AppSettlementSubmitResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.SETTLEMENT_RESUBMIT_VERSION_NOT_RETURNED,
    BizCode.SETTLEMENT_SUBMIT_RUN_STATUS_INVALID,
    BizCode.SETTLEMENT_SUBMIT_DRAFT_MISSING,
    BizCode.SETTLEMENT_SUBMIT_EVIDENCE_SEAL_INACTIVE,
    BizCode.SETTLEMENT_SUBMIT_EVIDENCE_SEAL_STALE,
    BizCode.SETTLEMENT_SUBMIT_EXPECTED_DRAFT_VERSION_MISMATCH,
    BizCode.SETTLEMENT_SUBMIT_EXPECTED_EVIDENCE_SEAL_MISMATCH,
    BizCode.SETTLEMENT_SUBMIT_PENDING_RESULT,
    BizCode.SETTLEMENT_SUBMIT_ITEM_COUNT_MISMATCH,
    BizCode.SETTLEMENT_SUBMIT_DUPLICATE_IDENTITY,
    BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT,
    BizCode.SETTLEMENT_SUBMIT_MISSING_RULE,
    BizCode.SETTLEMENT_RESULT_TOTALS_INCONSISTENT,
    BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT,
  )
  async resubmitSettlement(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppSettlementVersionParamsDto,
    @Body() dto: AppSettlementResubmitCommandDto,
    @Req() req: Request,
  ): Promise<AppSettlementSubmitResponseDto> {
    await this.resolveMemberId(user);
    return await this.settlements.resubmit(
      params.activityId,
      params.versionId,
      {
        operationKey: dto.operationKey,
        expectedDraftVersion: dto.expectedDraftVersion,
        evidenceSealId: dto.evidenceSealId,
        confirmation: dto.confirmation,
        ...(dto.expectedDraftHash === undefined
          ? {}
          : { expectedDraftHash: dto.expectedDraftHash }),
      },
      user,
      this.auditMeta(req),
    );
  }

  @Get(':activityId/template-resolution')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 查看模板、活动、场次和岗位的最终解析值及来源 [auth]' })
  @ApiWrappedOkResponse(ActivityTemplateResolutionResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async templateResolution(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
  ) {
    await this.resolveMemberId(user);
    return this.service.templateResolution(params.activityId, user);
  }

  @Get(':activityId')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: 'App 我管理的活动详情、责任、审核与待办摘要 [auth]' })
  @ApiWrappedOkResponse(AppManagedActivityDetailDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
  )
  async detail(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Query() query: AppManagedActivityDetailQueryDto = {},
  ): Promise<AppManagedActivityDetailDto> {
    const memberId = await this.resolveMemberId(user);
    return query.includeInitialDraftConfirmation
      ? this.service.detail(params.activityId, memberId, user, true)
      : this.service.detail(params.activityId, memberId, user);
  }

  @Patch(':activityId')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @RequiresPermission('activity.create.cross-org')
  @ApiOperation({ summary: 'App 发起人修改 draft 活动 [auth]' })
  @ApiWrappedOkResponse(AppManagedActivityDetailDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ORGANIZATION_NOT_FOUND,
    BizCode.ORGANIZATION_INACTIVE,
    BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN,
    BizCode.ACTIVITY_INITIATOR_NOT_FORMAL,
    BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN,
  )
  async update(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: PatchAppManagedActivityDto,
    @Req() req: Request,
  ): Promise<AppManagedActivityDetailDto> {
    await this.resolveMemberId(user);
    return this.service.update(
      params.activityId,
      {
        ...this.toUpdateDto(dto),
        ...(dto.gradeCodes === undefined ? {} : { gradeCodes: dto.gradeCodes }),
      },
      user,
      this.auditMeta(req),
      dto.expectedUpdatedAt,
    );
  }

  @Delete(':activityId')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 发起人删除无参与数据的 draft 活动 [auth]' })
  @ApiWrappedOkResponse(AppManagedActivityProjectionDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PARTICIPATION_EXISTS_DELETE_FORBIDDEN,
  )
  async softDelete(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Req() req: Request,
  ): Promise<AppManagedActivityProjectionDto> {
    await this.resolveMemberId(user);
    return this.service.softDelete(params.activityId, user, this.auditMeta(req));
  }

  @Post(':activityId/publish-reviews')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 发起人提交初次发布审核；服务端冻结 canonical 快照 [auth]' })
  @ApiWrappedOkResponse(AppInitialActivityPublishReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT,
    BizCode.ACTIVITY_METRIC_SELECTION_INVALID,
    BizCode.ACTIVITY_METRIC_REFERENCE_UNAVAILABLE,
    BizCode.REGISTRATION_FORM_VERSION_INVALID,
    BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH,
  )
  async createPublishReview(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: SubmitAppInitialActivityPublishReviewDto,
    @Req() req: Request,
  ): Promise<AppInitialActivityPublishReviewResponseDto> {
    await this.resolveMemberId(user);
    const review = await this.service.submitInitialProposal(
      params.activityId,
      dto,
      user,
      this.auditMeta(req),
    );
    const { operationKey, expectedRegistrationFormVersion } = dto;
    return { ...review, operationKey, expectedRegistrationFormVersion };
  }

  @Post(':activityId/change-reviews')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 提交已发布活动的完整场次/岗位变更审核 proposal [auth]' })
  @ApiWrappedOkResponse(ActivityPublishReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
    BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT,
    BizCode.ACTIVITY_METRIC_SELECTION_INVALID,
    BizCode.ACTIVITY_METRIC_SELECTION_STALE,
    BizCode.ACTIVITY_METRIC_REFERENCE_UNAVAILABLE,
    BizCode.ACTIVITY_TIME_POLICY_SELECTION_REFERENCE_UNAVAILABLE,
    BizCode.ACTIVITY_TIME_POLICY_SELECTION_STALE,
    BizCode.ACTIVITY_TIME_POLICY_SELECTION_UNCHANGED,
    BizCode.ACTIVITY_TIME_POLICY_SELECTION_POLICY_UNAVAILABLE,
  )
  async createChangeReview(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: ChangeReviewDto,
    @Req() req: Request,
  ): Promise<ActivityPublishReviewResponseDto> {
    await this.resolveMemberId(user);
    return this.service.submitChangeProposal(params.activityId, dto, user, this.auditMeta(req));
  }

  @Post(':activityId/reviews/withdraw')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 提交人撤回本人当前 pending 发布申请 [auth]' })
  @ApiWrappedOkResponse(ActivityPublishReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
  )
  async withdrawReview(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Req() req: Request,
  ): Promise<ActivityPublishReviewResponseDto> {
    await this.resolveMemberId(user);
    return this.service.withdraw(params.activityId, user, this.auditMeta(req));
  }

  @Post(':activityId/submit-publish-review')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 发起人提交初次发布审核 [auth]' })
  @ApiWrappedOkResponse(ActivityPublishReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT,
  )
  async submitPublishReview(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Req() req: Request,
  ): Promise<ActivityPublishReviewResponseDto> {
    await this.resolveMemberId(user);
    return this.service.submitInitial(params.activityId, user, this.auditMeta(req));
  }

  @Post(':activityId/direct-publish')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '旧入口仅提交发布审核 [auth]' })
  @ApiWrappedOkResponse(AppManagedActivityDetailDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT,
  )
  async directPublish(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Req() req: Request,
  ): Promise<AppManagedActivityDetailDto> {
    await this.resolveMemberId(user);
    return this.service.directPublish(params.activityId, user, this.auditMeta(req));
  }

  @Post(':activityId/submit-change-review')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 活动负责人提交已发布活动的完整变更 proposal [auth]' })
  @ApiWrappedOkResponse(ActivityPublishReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID,
    BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT,
  )
  async submitChangeReview(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppSubmitActivityChangeReviewDto,
    @Req() req: Request,
  ): Promise<ActivityPublishReviewResponseDto> {
    await this.resolveMemberId(user);
    return this.service.submitChange(
      params.activityId,
      this.toUpdateDto(dto.activity),
      dto.positions,
      user,
      this.auditMeta(req),
    );
  }

  @Post(':activityId/withdraw-publish-review')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['responsibility'],
    engine: 'authz-scoped',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'App 提交人撤回当前 pending 发布审核 [auth]' })
  @ApiWrappedOkResponse(ActivityPublishReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND,
    BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID,
  )
  async withdrawPublishReview(
    @CurrentUser() user: CurrentUserPayload,
    @Param() params: AppManagedActivityParamsDto,
    @Req() req: Request,
  ): Promise<ActivityPublishReviewResponseDto> {
    await this.resolveMemberId(user);
    return this.service.withdraw(params.activityId, user, this.auditMeta(req));
  }

  private async resolveMemberId(user: CurrentUserPayload): Promise<string> {
    const access = await this.identity.resolve(user);
    if (!access.canUseApp || !access.member) throw new BizException(BizCode.FORBIDDEN);
    return access.member.id;
  }

  private auditMeta(req: Request): AuditMeta {
    return {
      requestId: req.id as string,
      ip: req.ip ?? null,
      ua: req.headers['user-agent'] ?? null,
    };
  }

  private toCreateDto(dto: CreateAppManagedActivityDto): CreateActivityDto {
    return {
      title: dto.title,
      activityTypeCode: dto.activityTypeCode,
      allocationModeCode: dto.allocationModeCode,
      organizationId: dto.organizationId,
      registrationModeCode: dto.registrationModeCode,
      visibilityCode: dto.visibilityCode,
      defaultLocationRequired: dto.defaultLocationRequired,
      startAt: dto.startAt,
      endAt: dto.endAt,
      location: dto.location,
      isOnline: dto.isOnline,
      locationSupplement: dto.locationSupplement,
      ...(dto.description === undefined ? {} : { description: dto.description }),
      ...(dto.capacity === undefined ? {} : { capacity: dto.capacity }),
      ...(dto.gradeCodes === undefined ? {} : { gradeCodes: dto.gradeCodes }),
      ...(dto.genderRequirementCode === undefined
        ? {}
        : { genderRequirementCode: dto.genderRequirementCode }),
      ...(dto.registrationDeadline === undefined
        ? {}
        : { registrationDeadline: dto.registrationDeadline }),
      ...(dto.registrationNotes === undefined ? {} : { registrationNotes: dto.registrationNotes }),
      ...(dto.isPublicRegistration === undefined
        ? {}
        : { isPublicRegistration: dto.isPublicRegistration }),
      ...(dto.requiresInsurance === undefined ? {} : { requiresInsurance: dto.requiresInsurance }),
      ...(dto.registrationSchema === undefined
        ? {}
        : { registrationSchema: dto.registrationSchema }),
      ...(dto.content === undefined ? {} : { content: dto.content }),
      ...(dto.locationLongitude === undefined ? {} : { locationLongitude: dto.locationLongitude }),
      ...(dto.locationLatitude === undefined ? {} : { locationLatitude: dto.locationLatitude }),
      ...(dto.defaultCheckInRadiusMeters === undefined
        ? {}
        : { defaultCheckInRadiusMeters: dto.defaultCheckInRadiusMeters }),
      ...(dto.archiveWaitingDays === undefined
        ? {}
        : { archiveWaitingDays: dto.archiveWaitingDays }),
    };
  }

  private toUpdateDto(dto: UpdateAppManagedActivityDto): UpdateActivityDto {
    return {
      ...(dto.title === undefined ? {} : { title: dto.title }),
      ...(dto.activityTypeCode === undefined ? {} : { activityTypeCode: dto.activityTypeCode }),
      ...(dto.allocationModeCode === undefined
        ? {}
        : { allocationModeCode: dto.allocationModeCode }),
      ...(dto.organizationId === undefined ? {} : { organizationId: dto.organizationId }),
      ...(dto.registrationModeCode === undefined
        ? {}
        : { registrationModeCode: dto.registrationModeCode }),
      ...(dto.visibilityCode === undefined ? {} : { visibilityCode: dto.visibilityCode }),
      ...(dto.defaultLocationRequired === undefined
        ? {}
        : { defaultLocationRequired: dto.defaultLocationRequired }),
      ...(dto.defaultCheckInRadiusMeters === undefined
        ? {}
        : { defaultCheckInRadiusMeters: dto.defaultCheckInRadiusMeters }),
      ...(dto.archiveWaitingDays === undefined
        ? {}
        : { archiveWaitingDays: dto.archiveWaitingDays }),
      ...(dto.startAt === undefined ? {} : { startAt: dto.startAt }),
      ...(dto.endAt === undefined ? {} : { endAt: dto.endAt }),
      ...(dto.isOnline === undefined ? {} : { isOnline: dto.isOnline }),
      ...(dto.locationSupplement === undefined
        ? {}
        : { locationSupplement: dto.locationSupplement }),
      ...(dto.location === undefined ? {} : { location: dto.location }),
      ...(dto.description === undefined ? {} : { description: dto.description }),
      ...(dto.capacity === undefined ? {} : { capacity: dto.capacity }),
      ...(dto.genderRequirementCode === undefined
        ? {}
        : { genderRequirementCode: dto.genderRequirementCode }),
      ...(dto.registrationDeadline === undefined
        ? {}
        : { registrationDeadline: dto.registrationDeadline }),
      ...(dto.registrationNotes === undefined ? {} : { registrationNotes: dto.registrationNotes }),
      ...(dto.isPublicRegistration === undefined
        ? {}
        : { isPublicRegistration: dto.isPublicRegistration }),
      ...(dto.requiresInsurance === undefined ? {} : { requiresInsurance: dto.requiresInsurance }),
      ...(dto.registrationSchema === undefined
        ? {}
        : { registrationSchema: dto.registrationSchema }),
      ...(dto.content === undefined ? {} : { content: dto.content }),
      ...(dto.locationLongitude === undefined ? {} : { locationLongitude: dto.locationLongitude }),
      ...(dto.locationLatitude === undefined ? {} : { locationLatitude: dto.locationLatitude }),
    };
  }
}
