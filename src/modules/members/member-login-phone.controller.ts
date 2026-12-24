import { Body, Controller, Header, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ApiBizErrorResponse,
  ApiWrappedNullResponse,
  ApiWrappedOkResponse,
} from '../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../common/decorators/current-user.decorator';
import { RequiresPermission } from '../../common/decorators/route-authz.decorator';
import { SmsSendThrottle } from '../../common/decorators/sms-send-throttle.decorator';
import { IdParamDto } from '../../common/dto/id-param.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import {
  MemberPhoneChangeDto,
  MemberPhoneChallengeResponseDto,
  MemberPhoneIsolationDto,
  MemberPhoneReviewDto,
  MemberPhoneReviewResponseDto,
} from './member-login-phone.dto';
import { MemberLoginPhoneService } from './member-login-phone.service';

@ApiTags('Admin - Members')
@ApiBearerAuth()
@Controller('admin/v1/members')
export class MemberLoginPhoneController {
  constructor(private readonly service: MemberLoginPhoneService) {}

  @Post(':id/account/phone-change/review')
  @RequiresPermission('member.change.login-phone', { require: 'all', engine: 'authz-scoped' })
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '读取协助换号信息与本次核验结果 [rbac: member.change.login-phone]' })
  @ApiWrappedOkResponse(MemberPhoneReviewResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.MEMBER_NOT_FOUND,
    BizCode.MEMBER_INACTIVE,
    BizCode.MEMBER_HAS_NO_LINKED_USER,
    BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE,
  )
  review(
    @Param() params: IdParamDto,
    @Body() dto: MemberPhoneReviewDto,
    @CurrentUser() actor: CurrentUserPayload,
  ): Promise<MemberPhoneReviewResponseDto> {
    return this.service.review(params.id, actor, dto.operationKey);
  }

  @Post(':id/account/phone-change/isolate')
  @RequiresPermission('member.change.login-phone', { require: 'all', engine: 'authz-scoped' })
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '疑似错绑先停用并隔离 [rbac: member.change.login-phone]' })
  @ApiWrappedNullResponse()
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.MEMBER_NOT_FOUND,
    BizCode.MEMBER_INACTIVE,
    BizCode.MEMBER_HAS_NO_LINKED_USER,
    BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE,
    BizCode.STEP_UP_PROOF_INVALID,
    BizCode.MEMBER_PHONE_CHANGE_STALE,
    BizCode.MEMBER_PHONE_HOLD,
    BizCode.PHONE_ALREADY_BOUND,
  )
  isolate(
    @Param() params: IdParamDto,
    @Body() dto: MemberPhoneIsolationDto,
    @CurrentUser() actor: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<null> {
    return this.service.isolate(params.id, actor, dto, this.buildAuditMeta(req));
  }

  @Post(':id/account/phone-change/send-code')
  @RequiresPermission('member.change.login-phone', { require: 'all', engine: 'authz-scoped' })
  @SmsSendThrottle()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: '发起协助换号，向新号码发送本人验证码 [rbac: member.change.login-phone]',
  })
  @ApiWrappedOkResponse(MemberPhoneChallengeResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.MEMBER_NOT_FOUND,
    BizCode.MEMBER_INACTIVE,
    BizCode.MEMBER_HAS_NO_LINKED_USER,
    BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE,
    BizCode.STEP_UP_PROOF_INVALID,
    BizCode.MEMBER_PHONE_CHANGE_STALE,
    BizCode.MEMBER_PHONE_HOLD,
    BizCode.PHONE_ALREADY_BOUND,
    BizCode.TOO_MANY_REQUESTS,
    BizCode.SMS_SEND_INTERVAL_LIMIT,
    BizCode.SMS_PHONE_DAILY_LIMIT,
    BizCode.SMS_CHANNEL_NOT_CONFIGURED,
    BizCode.SMS_SEND_FAILED,
  )
  requestCode(
    @Param() params: IdParamDto,
    @Body() dto: MemberPhoneChangeDto,
    @CurrentUser() actor: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<MemberPhoneChallengeResponseDto> {
    return this.service.requestCode(params.id, actor, dto, this.buildAuditMeta(req));
  }

  @Post(':id/account/phone-change/confirm')
  @RequiresPermission('member.change.login-phone', { require: 'all', engine: 'authz-scoped' })
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: '凭本人核验结果在原账号更换登录手机号 [rbac: member.change.login-phone]',
  })
  @ApiWrappedNullResponse()
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.MEMBER_NOT_FOUND,
    BizCode.MEMBER_INACTIVE,
    BizCode.MEMBER_HAS_NO_LINKED_USER,
    BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE,
    BizCode.STEP_UP_PROOF_INVALID,
    BizCode.MEMBER_PHONE_CHANGE_STALE,
    BizCode.MEMBER_PHONE_HOLD,
    BizCode.PHONE_ALREADY_BOUND,
  )
  apply(
    @Param() params: IdParamDto,
    @Body() dto: MemberPhoneChangeDto,
    @CurrentUser() actor: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<null> {
    return this.service.apply(params.id, actor, dto, this.buildAuditMeta(req));
  }

  private buildAuditMeta(req: Request): AuditMeta {
    return {
      requestId: req.id as string,
      ip: req.ip ?? null,
      ua: req.headers['user-agent'] ?? null,
    };
  }
}
