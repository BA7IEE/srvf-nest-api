import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiBizErrorResponse,
  ApiWrappedArrayResponse,
  ApiWrappedPageResponse,
  ApiWrappedOkResponse,
} from '../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../common/decorators/current-user.decorator';
import { LoginScoped, RequiresPermission } from '../../common/decorators/route-authz.decorator';
import { IdParamDto } from '../../common/dto/id-param.dto';
import type { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import {
  GroupRosterQueryDto,
  SupervisedRosterMemberDto,
  SupervisedRosterOptionDto,
  RosterContactRequestDto,
  RosterContactResponseDto,
  GroupRosterMemberDto,
  GroupRosterOptionDto,
  AppGroupRosterQueryDto,
  AppSupervisedRosterMemberDto,
  AppSupervisedRosterOptionDto,
  AppRosterContactRequestDto,
  AppRosterContactResponseDto,
  AppGroupRosterMemberDto,
  AppGroupRosterOptionDto,
} from './group-roster.dto';
import { GroupRosterService } from './group-roster.service';

@ApiTags('Admin - Group Rosters')
@ApiBearerAuth()
@Controller('admin/v1/group-rosters')
export class GroupRosterController {
  constructor(private readonly service: GroupRosterService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @LoginScoped({ require: 'all', scopes: ['org-scope'], engine: 'authz-scoped' })
  @ApiOperation({ summary: '后台读取本人可看的小组名册选项 [auth]' })
  @ApiWrappedArrayResponse(GroupRosterOptionDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  options(@CurrentUser() actor: CurrentUserPayload): Promise<GroupRosterOptionDto[]> {
    return this.service.options(actor, 'admin');
  }

  @Get(':id/members')
  @Header('Cache-Control', 'private, no-store')
  @RequiresPermission('member.read.group-roster', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['org-scope'],
  })
  @ApiOperation({ summary: '后台分页查本人有效任职的小组成员 [rbac: member.read.group-roster]' })
  @ApiWrappedPageResponse(GroupRosterMemberDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
  )
  list(
    @CurrentUser() actor: CurrentUserPayload,
    @Param() { id }: IdParamDto,
    @Query() query: GroupRosterQueryDto,
  ): Promise<PageResultDto<GroupRosterMemberDto>> {
    return this.service.list(actor, 'admin', id, query);
  }

  @Post(':id/contact')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @RequiresPermission('member.read.group-roster', 'member.read.roster-contact', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['org-scope'],
  })
  @ApiOperation({
    summary: '后台主动查看本组一名队员的档案联系电话 [rbac: member.read.roster-contact]',
  })
  @ApiWrappedOkResponse(RosterContactResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.TOO_MANY_REQUESTS,
  )
  contact(
    @CurrentUser() actor: CurrentUserPayload,
    @Param() { id }: IdParamDto,
    @Body() dto: RosterContactRequestDto,
    @Req() req: Request,
  ): Promise<RosterContactResponseDto> {
    return this.service.contact(actor, 'admin', 'group', id, dto.memberNo, {
      requestId: req.id as string,
      ip: req.ip ?? null,
      ua: null,
    });
  }
}

@ApiTags('Mobile - Group Rosters')
@ApiBearerAuth()
@Controller('app/v1/my/group-rosters')
export class AppGroupRosterController {
  constructor(private readonly service: GroupRosterService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['org-scope'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '手机端读取本人可看的小组名册选项 [auth]' })
  @ApiWrappedArrayResponse(AppGroupRosterOptionDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  options(@CurrentUser() actor: CurrentUserPayload): Promise<AppGroupRosterOptionDto[]> {
    return this.service.options(actor, 'app');
  }

  @Get(':id/members')
  @Header('Cache-Control', 'private, no-store')
  @RequiresPermission('member.read.group-roster', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['org-scope'],
  })
  @ApiOperation({ summary: '手机端分页查本人有效任职的小组成员 [rbac: member.read.group-roster]' })
  @ApiWrappedPageResponse(AppGroupRosterMemberDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
  )
  list(
    @CurrentUser() actor: CurrentUserPayload,
    @Param() { id }: IdParamDto,
    @Query() query: AppGroupRosterQueryDto,
  ): Promise<PageResultDto<AppGroupRosterMemberDto>> {
    return this.service.list(actor, 'app', id, query);
  }

  @Post(':id/contact')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @RequiresPermission('member.read.group-roster', 'member.read.roster-contact', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['org-scope'],
  })
  @ApiOperation({
    summary: '手机端主动查看本组一名队员的档案联系电话 [rbac: member.read.roster-contact]',
  })
  @ApiWrappedOkResponse(AppRosterContactResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.TOO_MANY_REQUESTS,
  )
  contact(
    @CurrentUser() actor: CurrentUserPayload,
    @Param() { id }: IdParamDto,
    @Body() dto: AppRosterContactRequestDto,
    @Req() req: Request,
  ): Promise<AppRosterContactResponseDto> {
    return this.service.contact(actor, 'app', 'group', id, dto.memberNo, {
      requestId: req.id as string,
      ip: req.ip ?? null,
      ua: null,
    });
  }
}

@ApiTags('Admin - Supervised Rosters')
@ApiBearerAuth()
@Controller('admin/v1/supervised-rosters')
export class SupervisedRosterController {
  constructor(private readonly service: GroupRosterService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @LoginScoped({ require: 'all', scopes: ['org-scope'], engine: 'authz-scoped' })
  @ApiOperation({ summary: '后台读取本人有效的分管选项 [auth]' })
  @ApiWrappedArrayResponse(SupervisedRosterOptionDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  options(@CurrentUser() actor: CurrentUserPayload): Promise<SupervisedRosterOptionDto[]> {
    return this.service.supervisedOptions(actor, 'admin');
  }

  @Get(':id/members')
  @Header('Cache-Control', 'private, no-store')
  @RequiresPermission('member.read.record', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['org-scope'],
  })
  @ApiOperation({ summary: '后台只读分管范围内的主归属成员 [rbac: member.read.record]' })
  @ApiWrappedPageResponse(SupervisedRosterMemberDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
  )
  list(
    @CurrentUser() actor: CurrentUserPayload,
    @Param() { id }: IdParamDto,
    @Query() query: GroupRosterQueryDto,
  ): Promise<PageResultDto<SupervisedRosterMemberDto>> {
    return this.service.listSupervised(actor, 'admin', id, query);
  }

  @Post(':id/contact')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @RequiresPermission('member.read.record', 'member.read.roster-contact', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['org-scope'],
  })
  @ApiOperation({
    summary: '后台主动查看分管范围内一名队员的档案联系电话 [rbac: member.read.roster-contact]',
  })
  @ApiWrappedOkResponse(RosterContactResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.TOO_MANY_REQUESTS,
  )
  contact(
    @CurrentUser() actor: CurrentUserPayload,
    @Param() { id }: IdParamDto,
    @Body() dto: RosterContactRequestDto,
    @Req() req: Request,
  ): Promise<RosterContactResponseDto> {
    return this.service.contact(actor, 'admin', 'supervision', id, dto.memberNo, {
      requestId: req.id as string,
      ip: req.ip ?? null,
      ua: null,
    });
  }
}

@ApiTags('Mobile - Supervised Rosters')
@ApiBearerAuth()
@Controller('app/v1/my/supervised-rosters')
export class AppSupervisedRosterController {
  constructor(private readonly service: GroupRosterService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['org-scope'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '手机端读取本人有效的分管选项 [auth]' })
  @ApiWrappedArrayResponse(AppSupervisedRosterOptionDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  options(@CurrentUser() actor: CurrentUserPayload): Promise<AppSupervisedRosterOptionDto[]> {
    return this.service.supervisedOptions(actor, 'app');
  }

  @Get(':id/members')
  @Header('Cache-Control', 'private, no-store')
  @RequiresPermission('member.read.record', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['org-scope'],
  })
  @ApiOperation({ summary: '手机端只读分管范围内的主归属成员 [rbac: member.read.record]' })
  @ApiWrappedPageResponse(AppSupervisedRosterMemberDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
  )
  list(
    @CurrentUser() actor: CurrentUserPayload,
    @Param() { id }: IdParamDto,
    @Query() query: AppGroupRosterQueryDto,
  ): Promise<PageResultDto<AppSupervisedRosterMemberDto>> {
    return this.service.listSupervised(actor, 'app', id, query);
  }

  @Post(':id/contact')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @RequiresPermission('member.read.record', 'member.read.roster-contact', {
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['org-scope'],
  })
  @ApiOperation({
    summary: '手机端主动查看分管范围内一名队员的档案联系电话 [rbac: member.read.roster-contact]',
  })
  @ApiWrappedOkResponse(AppRosterContactResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.RBAC_FORBIDDEN,
    BizCode.TOO_MANY_REQUESTS,
  )
  contact(
    @CurrentUser() actor: CurrentUserPayload,
    @Param() { id }: IdParamDto,
    @Body() dto: AppRosterContactRequestDto,
    @Req() req: Request,
  ): Promise<AppRosterContactResponseDto> {
    return this.service.contact(actor, 'app', 'supervision', id, dto.memberNo, {
      requestId: req.id as string,
      ip: req.ip ?? null,
      ua: null,
    });
  }
}
