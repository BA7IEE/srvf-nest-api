import { Body, Controller, Get, Param, Patch, Post, Req, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ApiWrappedCreatedResponse,
  ApiWrappedNullableResponse,
  ApiBizErrorResponse,
  ApiWrappedOkResponse,
} from '../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { CreateMemberProfileDto } from './dto/create-member-profile.dto';
import { MemberProfileResponseDto } from './dto/member-profile-response.dto';
import { UpdateMemberProfileDto } from './dto/update-member-profile.dto';
import { ProfileWriteProtocolInterceptor } from './profile-write-protocol.interceptor';
import { MemberProfilesService } from './member-profiles.service';
import { RequiresPermission } from '../../common/decorators/route-authz.decorator';

function buildAuditMeta(req: Request): AuditMeta {
  return {
    requestId: req.id as string,
    ip: req.ip ?? null,
    ua: req.headers['user-agent'] ?? null,
  };
}

// 队员主档的 1:1 子资源。三个入口均在 service 按目标队员判权。
@ApiTags('Admin - Member Profiles')
@ApiBearerAuth()
@Controller('admin/v1/members/:memberId/profile')
export class MemberProfilesController {
  constructor(private readonly service: MemberProfilesService) {}

  @Get()
  @RequiresPermission('member-profile.read.record', { require: 'all', engine: 'authz-scoped' })
  @ApiOperation({
    summary:
      '查询个人档案，无档案返回 null。sensitiveMasked 表示本次按队员范围脱敏。 [rbac: member-profile.read.record]',
  })
  @ApiWrappedNullableResponse(MemberProfileResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.MEMBER_NOT_FOUND,
  )
  findOne(
    @Param('memberId') memberId: string,
    @CurrentUser() currentUser: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<MemberProfileResponseDto | null> {
    return this.service.findOne(memberId, currentUser, buildAuditMeta(req));
  }

  @Post()
  @UseInterceptors(ProfileWriteProtocolInterceptor)
  @RequiresPermission('member-profile.create.record', { require: 'all', engine: 'authz-scoped' })
  @ApiOperation({
    summary:
      '声明 writeProtocol 后按已知资料创建个人档案，至少一项，重复创建返回 16002。 [rbac: member-profile.create.record]',
  })
  @ApiWrappedCreatedResponse(MemberProfileResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.MEMBER_NOT_FOUND,
    BizCode.MEMBER_PROFILE_ALREADY_EXISTS,
    BizCode.MEMBER_PROFILE_WRITE_PROTOCOL_REQUIRED,
    BizCode.MEMBER_PROFILE_GENDER_CODE_INVALID,
    BizCode.MEMBER_PROFILE_DOCUMENT_TYPE_CODE_INVALID,
    BizCode.MEMBER_PROFILE_POLITICAL_STATUS_CODE_INVALID,
    BizCode.MEMBER_PROFILE_BLOOD_TYPE_CODE_INVALID,
    BizCode.MEMBER_PROFILE_WORK_NATURE_CODE_INVALID,
    BizCode.CONCURRENT_WRITE_LOCK_TIMEOUT,
    BizCode.CONCURRENT_WRITE_DEADLOCK,
  )
  create(
    @Param('memberId') memberId: string,
    @Body() dto: CreateMemberProfileDto,
    @CurrentUser() currentUser: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<MemberProfileResponseDto> {
    return this.service.create(memberId, dto, currentUser, buildAuditMeta(req));
  }

  @Patch()
  @UseInterceptors(ProfileWriteProtocolInterceptor)
  @RequiresPermission('member-profile.update.record', 'member-profile.read.record', {
    require: 'all',
    engine: 'authz-scoped',
  })
  @ApiOperation({
    summary:
      '修改个人档案，需同时具有该队员的档案读取权限。必传 writeProtocol。普通编辑还需原版本 expectedRevision。省略保留，null 清空。writeMode=fill_empty 仅补空值。不能提交掩码或无权查看的敏感字段。 [rbac: member-profile.update.record]',
  })
  @ApiWrappedOkResponse(MemberProfileResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.MEMBER_NOT_FOUND,
    BizCode.MEMBER_PROFILE_NOT_FOUND,
    BizCode.MEMBER_PROFILE_FILL_CONFLICT,
    BizCode.MEMBER_PROFILE_WRITE_PROTOCOL_REQUIRED,
    BizCode.MEMBER_PROFILE_REVISION_CONFLICT,
    BizCode.MEMBER_PROFILE_GENDER_CODE_INVALID,
    BizCode.MEMBER_PROFILE_DOCUMENT_TYPE_CODE_INVALID,
    BizCode.MEMBER_PROFILE_POLITICAL_STATUS_CODE_INVALID,
    BizCode.MEMBER_PROFILE_BLOOD_TYPE_CODE_INVALID,
    BizCode.MEMBER_PROFILE_WORK_NATURE_CODE_INVALID,
    BizCode.CONCURRENT_WRITE_LOCK_TIMEOUT,
    BizCode.CONCURRENT_WRITE_DEADLOCK,
  )
  update(
    @Param('memberId') memberId: string,
    @Body() dto: UpdateMemberProfileDto,
    @CurrentUser() currentUser: CurrentUserPayload,
    @Req() req: Request,
  ): Promise<MemberProfileResponseDto> {
    return this.service.update(memberId, dto, currentUser, buildAuditMeta(req));
  }
}
