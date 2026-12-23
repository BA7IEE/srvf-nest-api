import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { Readable } from 'node:stream';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import {
  ApiBizErrorResponse,
  ApiCsvResponse,
  ApiWrappedOkResponse,
  ApiWrappedPageResponse,
} from '../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import {
  BatchMarkThresholdDto,
  BatchMarkThresholdResultDto,
  BatchMarkThresholdRowResultDto,
  EvaluateRecruitmentApplicationDto,
  ExportRecruitmentApplicationsDto,
  IdCardImageUrlResponseDto,
  MarkThresholdDto,
  PromoteSingleResultDto,
  RecruitmentApplicationAdminDto,
  RecruitmentApplicationListQueryDto,
  ResolveRecruitmentApplicationDto,
  UpdateRecruitmentApplicationDto,
} from './recruitment.dto';
import { RecruitmentApplicationReviewService } from './recruitment-application-review.service';
import { RecruitmentApplicationsQueryService } from './recruitment-applications-query.service';
import { RecruitmentApplicationsService } from './recruitment-applications.service';
import { RecruitmentPromotionService } from './recruitment-promotion.service';
import { RequiresPermission } from '../../common/decorators/route-authz.decorator';

// 招新一期 T3(2026-06-18):招新报名 admin surface(评审稿 §3.2 端点 10-13)。
// 入口仅 JwtAuthGuard,判权全在 service rbac.can();读 PII fail-closed 落真实审计。
// 证件照取图走短 TTL signed-URL + L3 不入日志(配套②);人工 resolve 走 manual_review / pending_verification 闸
// (分叉④A + 核验中断卡死态恢复,FM-A;系统性审查 §1;2026-06-19 收紧:仅 verifyOutcome 已落的真卡死行可解,
// 核验在途行不可碰、mismatch 卡死行只能 reject)。

function buildAuditMeta(req: Request): AuditMeta {
  return {
    requestId: req.id as string,
    ip: req.ip ?? null,
    ua: req.headers['user-agent'] ?? null,
  };
}

@ApiTags('Admin - Recruitment Applications')
@ApiBearerAuth()
@ApiExtraModels(
  RecruitmentApplicationAdminDto,
  IdCardImageUrlResponseDto,
  BatchMarkThresholdResultDto,
  BatchMarkThresholdRowResultDto,
)
@Controller('admin/v1/recruitment/applications')
export class RecruitmentApplicationsAdminController {
  // god-service 拆分(2026-06-28):读面 → queryService、评审写动作 → reviewService、
  // 人工 resolve(共享发号 FM-C)仍在 service。端点 path/DTO/guard/契约零变,仅内部派发分流。
  constructor(
    private readonly service: RecruitmentApplicationsService,
    private readonly queryService: RecruitmentApplicationsQueryService,
    private readonly reviewService: RecruitmentApplicationReviewService,
    private readonly promotionService: RecruitmentPromotionService,
  ) {}

  @Get()
  @RequiresPermission('recruitment-application.read.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @ApiOperation({
    summary:
      '招新报名分页列表(可按 cycleId / statusCode / riskLevel〔S4b 人工队列三栏 normal/high/system〕过滤;身份证号/手机列表掩码) [rbac: recruitment-application.read.record]',
  })
  @ApiWrappedPageResponse(RecruitmentApplicationAdminDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.RBAC_FORBIDDEN)
  list(
    @Query() query: RecruitmentApplicationListQueryDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ) {
    // 过滤参 cycleId/statusCode/riskLevel 改由 query DTO 白名单承载(去掉旧 loose @Query('x') 旁路:
    // 它绕开 DTO,触发全局 forbidNonWhitelisted 误拒文档化过滤参);过滤语义不变,仍由 queryService 接收 filters。
    return this.queryService.listForAdmin(
      query,
      { cycleId: query.cycleId, statusCode: query.statusCode, riskLevel: query.riskLevel },
      user,
      buildAuditMeta(req),
    );
  }

  // 招新闭环优化 S6:批量标门槛 / 批量导出。字面段 export / batch-mark-threshold 在 :id 路由**之前**声明
  // (沿 activity-registrations export 路由顺序铁律;防 Nest 把字面段解析为 :id 参数)。
  @Post('batch-mark-threshold')
  @RequiresPermission('recruitment-application.mark.threshold', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '批量标门槛(匹配键 临时编号/手机/姓名+手机,签到记录导入由前端解析为数组;逐行复用单行 markThreshold = 逐行幂等 + 逐行容错〔某行匹配不上/状态非法不整批回滚〕+ 自动推进;返回 per-row 结果 + 批次汇总) [rbac: recruitment-application.mark.threshold]',
  })
  @ApiWrappedOkResponse(BatchMarkThresholdResultDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    // PR-4a-2:批量入口同样拒派生门槛 —— 它逐行内部直调 markThreshold,
    // 不过 ValidationPipe,靠 service 层那道 28063 兜住。
    BizCode.RECRUITMENT_THRESHOLD_DERIVED_READONLY,
  )
  batchMarkThreshold(
    @Body() dto: BatchMarkThresholdDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<BatchMarkThresholdResultDto> {
    return this.reviewService.batchMarkThreshold(dto, user, buildAuditMeta(req), new Date());
  }

  @Post('export')
  @RequiresPermission('recruitment-application.read.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '批量导出 CSV(按筛选 全部/待人工/已初审/门槛未完成/待评定/公示/发号/淘汰;持 read.sensitive → 明文证件号/手机列 / 仅 read.record → 脱敏列〔S3 分级,脱敏复用 toAdminDto〕;读操作记审计) [rbac: recruitment-application.read.record]',
  })
  @ApiProduces('text/csv')
  @ApiCsvResponse()
  @ApiBizErrorResponse(BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.RBAC_FORBIDDEN)
  async export(
    @Body() dto: ExportRecruitmentApplicationsDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const csv = await this.queryService.exportApplicationsCsv(dto, user, buildAuditMeta(req));
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="recruitment-applications.csv"',
    });
    return new StreamableFile(Readable.from(csv));
  }

  @Get(':id')
  @RequiresPermission('recruitment-application.read.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @ApiOperation({
    summary:
      '招新报名详情(敏感分级 S3:持 read.sensitive 看明文身份证号/手机,仅 read.record 看脱敏;字段集不变;读 PII 记审计) [rbac: recruitment-application.read.record]',
  })
  @ApiWrappedOkResponse(RecruitmentApplicationAdminDto)
  @ApiBizErrorResponse(
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.RECRUITMENT_APPLICATION_NOT_FOUND,
  )
  detail(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<RecruitmentApplicationAdminDto> {
    return this.queryService.detailForAdmin(id, user, buildAuditMeta(req));
  }

  // 招新可用性收口 F2(评审稿 docs/archive/reviews/recruitment-usability-closeout-review.md §3 R1):admin 改报名资料。
  @Patch(':id')
  @RequiresPermission('recruitment-application.update.record', {
    require: 'all',
    engine: 'rbac-global',
  })
  @ApiOperation({
    summary:
      'admin 改报名资料(R1 白名单:非身份字段恒可改;身份字段 realName/idCardNumber/birthDate/genderCode 仅 manual_review 或非大陆证件记录,verified 大陆 → 28045;大陆 birthDate/genderCode 恒由证件号派生不可直改;大陆改证件号 → 校验位/年龄复检 + 重派生 + 同轮去重;promoted/已脱敏行 → 28041;不含 phone/openid〔走自助换绑〕;必落 audit) [rbac: recruitment-application.update.record]',
  })
  @ApiWrappedOkResponse(RecruitmentApplicationAdminDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.RECRUITMENT_APPLICATION_NOT_FOUND,
    BizCode.RECRUITMENT_IDENTITY_FIELDS_LOCKED,
    BizCode.RECRUITMENT_APPLICATION_WRONG_STATE,
    BizCode.RECRUITMENT_DUPLICATE_APPLICATION,
    BizCode.RECRUITMENT_AGE_OUT_OF_RANGE,
    BizCode.EMERGENCY_CONTACT_RELATION_CODE_INVALID,
  )
  update(
    @Param('id') id: string,
    @Body() dto: UpdateRecruitmentApplicationDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<RecruitmentApplicationAdminDto> {
    return this.reviewService.updateApplication(id, dto, user, buildAuditMeta(req), new Date());
  }

  @Get(':id/id-card-image-url')
  @RequiresPermission('recruitment-application.read.sensitive', {
    require: 'all',
    engine: 'rbac-global',
  })
  @ApiOperation({
    summary:
      '取证件照短 TTL signed-URL(L3;不入日志/snapshot;读图记审计;敏感分级 S3) [rbac: recruitment-application.read.sensitive]',
  })
  @ApiWrappedOkResponse(IdCardImageUrlResponseDto)
  @ApiBizErrorResponse(
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.RECRUITMENT_APPLICATION_NOT_FOUND,
  )
  idCardImageUrl(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<IdCardImageUrlResponseDto> {
    return this.queryService.getIdCardImageUrl(id, user, buildAuditMeta(req));
  }

  // 证书标准库 PR-4a-2(冻结稿 §13.4):`GET :id/certificate-image-urls` 与
  // `POST :id/certificates/:category/review` 两个旧端点**本刀删除**,不留兼容窗口
  // (§21 约束 3)。替代品是一证一行的
  // `GET /admin/v1/recruitment/certificate-claims/:id/image-urls` 与 `.../review` ——
  // 旧端点把 category 当资源 id,做不到同类别多张证书、单证重传与单证审核。

  @Post(':id/resolve')
  @RequiresPermission('recruitment-application.resolve.manual', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '人工 resolve(manual_review 或 pending_verification 真卡死态〔verifyOutcome 已落库;核验在途态不可碰〕;approved→verified 发临时编号〔受容量限;mismatch 卡死态只能 reject〕/ 否→rejected;不可解或在途→28040) [rbac: recruitment-application.resolve.manual]',
  })
  @ApiWrappedOkResponse(RecruitmentApplicationAdminDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.RECRUITMENT_APPLICATION_NOT_FOUND,
    BizCode.RECRUITMENT_APPLICATION_NOT_PENDING_MANUAL,
  )
  resolve(
    @Param('id') id: string,
    @Body() dto: ResolveRecruitmentApplicationDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<RecruitmentApplicationAdminDto> {
    return this.service.resolveManual(id, dto, user, buildAuditMeta(req), new Date());
  }

  // 证书标准库 PR-4a-2(§8.4):枚举从 5 项收窄到 3 项人工门槛。
  // redCross / bsafe 已改为证书申报审核结论的派生投影 —— 传它们返 28063,
  // 且**无论 completed 真假**都拒(允许人工清除就等于允许绕过审核结论)。
  // 原先的两条前置条件(该类别有图 + 已 approved)随之退役:它们现在由
  // Claim 状态机本身保证,不再是本端点的入参校验。
  @Patch(':id/thresholds')
  @RequiresPermission('recruitment-application.mark.threshold', {
    require: 'all',
    engine: 'rbac-global',
  })
  @ApiOperation({
    summary:
      '标/清门槛(仅巡山×2/培训三项人工门槛;⚠️ 契约收紧:急救资质 redCross 与 BSAFE 已改为证书申报审核结论的派生投影,传这两个 code 无论 completed 真假一律 28063;清标不受闸;幂等;仅 verified/pending_evaluation 态;末次完成自动→待综合评定) [rbac: recruitment-application.mark.threshold]',
  })
  @ApiWrappedOkResponse(RecruitmentApplicationAdminDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.RECRUITMENT_APPLICATION_NOT_FOUND,
    BizCode.RECRUITMENT_APPLICATION_WRONG_STATE,
    BizCode.RECRUITMENT_THRESHOLD_DERIVED_READONLY,
  )
  markThreshold(
    @Param('id') id: string,
    @Body() dto: MarkThresholdDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<RecruitmentApplicationAdminDto> {
    return this.reviewService.markThreshold(id, dto, user, buildAuditMeta(req), new Date());
  }

  // 招新可用性收口 F3(评审稿 §3 R3 / §6.1 E-U-3/E-U-4):单人手动建档(批量 skip 项收尾通道)。
  @Post(':id/promote-single')
  @RequiresPermission('recruitment-application.promote.single', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '单人手动建档(publicity 报名逐条发号建 User+Member;与批量共用同一建档内核/原子号段/通知派发;非大陆证件须先补齐 birthDate/genderCode,缺 → 28047;锚点择优 openid 未占用→微信 / openid 缺·占用且 phone 未占用→手机 / 双缺双占→28046;非 publicity〔含已 promoted 重跑〕→ 28041 幂等零重复) [rbac: recruitment-application.promote.single]',
  })
  @ApiWrappedOkResponse(PromoteSingleResultDto)
  @ApiBizErrorResponse(
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.RECRUITMENT_APPLICATION_NOT_FOUND,
    BizCode.RECRUITMENT_CYCLE_NOT_FOUND,
    BizCode.RECRUITMENT_APPLICATION_WRONG_STATE,
    BizCode.RECRUITMENT_PROFILE_INCOMPLETE_FOR_PROMOTE,
    BizCode.RECRUITMENT_LOGIN_ANCHOR_UNAVAILABLE,
    BizCode.RECRUITMENT_APPLICATION_NOT_PROMOTABLE,
    BizCode.RECRUITMENT_MEMBER_NO_EXHAUSTED,
    BizCode.RECRUITMENT_VOLUNTEER_ORG_UNAVAILABLE,
    BizCode.EMERGENCY_CONTACT_RELATION_CODE_INVALID,
  )
  promoteSingle(
    @Param('id') id: string,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<PromoteSingleResultDto> {
    return this.promotionService.promoteSingle(id, user, buildAuditMeta(req), new Date());
  }

  @Post(':id/evaluate')
  @RequiresPermission('recruitment-application.evaluate.assessment', {
    require: 'all',
    engine: 'rbac-global',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '综合评定/淘汰(单一人工闸;pending_evaluation 通过→公示·不通过→未通过;verified approved=false→门槛超期淘汰;他态或门槛未齐 approve→28041) [rbac: recruitment-application.evaluate.assessment]',
  })
  @ApiWrappedOkResponse(RecruitmentApplicationAdminDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.RECRUITMENT_APPLICATION_NOT_FOUND,
    BizCode.RECRUITMENT_APPLICATION_WRONG_STATE,
  )
  evaluate(
    @Param('id') id: string,
    @Body() dto: EvaluateRecruitmentApplicationDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<RecruitmentApplicationAdminDto> {
    return this.reviewService.evaluate(id, dto, user, buildAuditMeta(req), new Date());
  }
}
