import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiBizErrorResponse,
  ApiWrappedArrayResponse,
  ApiWrappedPageResponse,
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
  GroupRosterMemberDto,
  GroupRosterOptionDto,
  AppGroupRosterQueryDto,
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
}
