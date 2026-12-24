import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ApiWrappedCreatedResponse,
  ApiBizErrorResponse,
  ApiWrappedOkResponse,
  ApiWrappedPageResponse,
} from '../../common/decorators/api-response.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../common/decorators/current-user.decorator';
import { IdParamDto } from '../../common/dto/id-param.dto';
import { PageResultDto } from '../../common/dto/pagination.dto';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import {
  ClearBindingQueryDto,
  CreateUserDto,
  ListUsersQueryDto,
  ResetUserPasswordDto,
  UpdateUserDto,
  UpdateUserRoleDto,
  UpdateUserStatusDto,
  UserOptionsQueryDto,
  UserOptionsResponseDto,
  UserResponseDto,
} from './users.dto';
import { UserWecomBindingService } from './user-wecom-binding.service';
import { UsersService } from './users.service';
import { RequiresPermission } from '../../common/decorators/route-authz.decorator';

// **权限标注**(P0-F PR-3B,2026-05-18):8 个管理端点入口仅 JwtAuthGuard,**不**挂 `@Roles(...)`;
// 全部判权迁移到 Service 内 `rbac.can()`,失败抛 `RBAC_FORBIDDEN(30100)`。
// 沿评审稿 docs/archive/reviews/first-release-p0f-pr3-users-rbac-review.md §4 / §8 + D1=A / D2=B / D3=A:
//   GET    /api/admin/v1/users              → user.read.account     (绑 ops-admin)
//   POST   /api/admin/v1/users              → user.create.account   (绑 ops-admin)
//   GET    /api/admin/v1/users/:id          → user.read.account     (绑 ops-admin)
//   PATCH  /api/admin/v1/users/:id          → user.update.account   (绑 ops-admin)
//   PUT    /api/admin/v1/users/:id/password → user.reset.password   (绑 ops-admin;D2=B)
//   PATCH  /api/admin/v1/users/:id/role     → user.update.role      (**不绑 ops-admin**;D1=A,仅 SA 短路)
//   PATCH  /api/admin/v1/users/:id/status   → user.update.status    (绑 ops-admin)
//   DELETE /api/admin/v1/users/:id          → user.delete.account   (绑 ops-admin)
// service 内 6 项业务护栏全保留:canViewUser / canManageUser / canCreateRole /
// canChangeRole / assertNotSelf / LastAdminProtectionPolicy(沿评审稿 §8.3)。
//
// 本 Controller 仅承载 Admin 管理端点(`@Controller('admin/v1/users')`),class-level
// @ApiTags = 'Admin - Users'。队员自助端点(GET / PATCH /me + PUT /me/password)现位于
// AppMeController(`@Controller('app/v1/me')`,controllers/app-me.controller.ts);
// 历史过渡 UsersMeLegacyController 已于 Route B Phase 4d 删除(沿 docs/archive/api-surface-migration-plan.md §6 Phase 4)。
@ApiTags('Admin - Users')
@ApiBearerAuth()
@Controller('admin/v1/users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    // 企业微信接入 T3(2026-08-02):仅 DELETE :id/wecom 使用;
    // 身份子域独立成 service(冻结稿 §4.1 文件计划),不再往 users.service 里堆。
    private readonly userWecomBinding: UserWecomBindingService,
  ) {}

  // ===== 管理接口(P0-F PR-3B:走 rbac.can();失败 30100)=====

  @Get()
  @RequiresPermission('user.read.account', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({ summary: '用户列表(分页;ADMIN 仅能看到 USER) [rbac: user.read.account]' })
  @ApiWrappedPageResponse(UserResponseDto)
  @ApiBizErrorResponse(BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.RBAC_FORBIDDEN)
  list(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Query() query: ListUsersQueryDto,
  ): Promise<PageResultDto<UserResponseDto>> {
    return this.usersService.list(currentUser, query);
  }

  // F1/A2(路线图 §4;D2/D3 拍板):选择器投影,必须先于 /:id 定义(specific-before-dynamic)。
  @Get('options')
  @RequiresPermission('user.read.account', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary:
      '用户选择器投影(q 模糊 username+nickname+email+phone;canViewUser 可见性裁剪保留) [rbac: user.read.account]',
  })
  @ApiWrappedOkResponse(UserOptionsResponseDto)
  @ApiBizErrorResponse(BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.RBAC_FORBIDDEN)
  options(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Query() query: UserOptionsQueryDto,
  ): Promise<UserOptionsResponseDto> {
    return this.usersService.options(currentUser, query);
  }

  @Post()
  @RequiresPermission('user.create.account', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary:
      '创建用户;SUPER_ADMIN 可创建 ADMIN/USER,ADMIN 只能创建 USER [rbac: user.create.account]',
  })
  @ApiWrappedCreatedResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.USERNAME_ALREADY_EXISTS,
    BizCode.EMAIL_ALREADY_EXISTS,
  )
  create(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Body() dto: CreateUserDto,
  ): Promise<UserResponseDto> {
    return this.usersService.create(currentUser, dto);
  }

  @Get(':id')
  @RequiresPermission('user.read.account', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({ summary: '用户详情(ADMIN 仅能查看 USER) [rbac: user.read.account]' })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.USER_NOT_FOUND,
  )
  findOne(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
  ): Promise<UserResponseDto> {
    return this.usersService.findOne(currentUser, params.id);
  }

  @Patch(':id')
  @RequiresPermission('user.update.account', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary: '修改用户资料(不含 username / 密码 / 角色 / 状态) [rbac: user.update.account]',
  })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.USER_NOT_FOUND,
    BizCode.EMAIL_ALREADY_EXISTS,
  )
  update(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Body() dto: UpdateUserDto,
  ): Promise<UserResponseDto> {
    return this.usersService.update(currentUser, params.id, dto);
  }

  @Put(':id/password')
  @RequiresPermission('user.reset.password', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({ summary: '管理员重置用户密码(无需 oldPassword) [rbac: user.reset.password]' })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.USER_NOT_FOUND,
  )
  resetPassword(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Body() dto: ResetUserPasswordDto,
    @Req() req: Request,
  ): Promise<UserResponseDto> {
    return this.usersService.resetPassword(currentUser, params.id, dto, this.buildAuditMeta(req));
  }

  @Patch(':id/role')
  @RequiresPermission('user.update.role', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary:
      '修改用户角色(D1=A:仅 SUPER_ADMIN 短路;ops-admin 不绑 user.update.role) [rbac: user.update.role]',
  })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.CANNOT_OPERATE_SELF,
    BizCode.USER_NOT_FOUND,
    BizCode.LAST_SUPER_ADMIN_PROTECTED,
  )
  updateRole(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Body() dto: UpdateUserRoleDto,
    @Req() req: Request,
  ): Promise<UserResponseDto> {
    return this.usersService.updateRole(currentUser, params.id, dto, this.buildAuditMeta(req));
  }

  @Patch(':id/status')
  @RequiresPermission('user.update.status', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({ summary: '启用/禁用用户(只改 status) [rbac: user.update.status]' })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.CANNOT_OPERATE_SELF,
    BizCode.USER_NOT_FOUND,
    BizCode.LAST_SUPER_ADMIN_PROTECTED,
  )
  updateStatus(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Body() dto: UpdateUserStatusDto,
    @Req() req: Request,
  ): Promise<UserResponseDto> {
    return this.usersService.updateStatus(currentUser, params.id, dto, this.buildAuditMeta(req));
  }

  @Delete(':id')
  @RequiresPermission('user.delete.account', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary: '软删除用户(同时置 deletedAt 与 status=DISABLED) [rbac: user.delete.account]',
  })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.CANNOT_OPERATE_SELF,
    BizCode.USER_NOT_FOUND,
    BizCode.LAST_SUPER_ADMIN_PROTECTED,
  )
  softDelete(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Req() req: Request,
  ): Promise<UserResponseDto> {
    return this.usersService.softDelete(currentUser, params.id, this.buildAuditMeta(req));
  }

  // SMS 基础设施 T3(2026-06-10):管理员清除用户绑定手机号(冻结评审稿
  // docs/archive/reviews/sms-verification-infra-review.md §3.2 ⑦ / §7 / E-19)。解除绑定的唯一路径
  // (App 无自助解绑端点);**幂等**:目标无 phone → 200 不报错且不写 audit;
  // 软删用户统一 USER_NOT_FOUND(沿 docs/reference/soft-delete-transactions.md §10);
  // audit phone.clear.by-admin(号码掩码)。
  @Delete(':id/phone')
  @RequiresPermission('user.phone.clear', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary:
      '清除已绑定的登录号及验证时间，同时撤销旧会话和相关验证码（幂等，掩码审计。队员换号请走独立核验流程） [rbac: user.phone.clear]',
  })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.USER_NOT_FOUND,
  )
  clearUserPhone(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Req() req: Request,
  ): Promise<UserResponseDto> {
    return this.usersService.clearUserPhone(currentUser, params.id, this.buildAuditMeta(req));
  }

  // 微信小程序登录 T3(2026-06-12):管理员清除用户绑定微信 openid(冻结评审稿
  // docs/archive/reviews/wechat-mini-login-review.md §4.4 / E-20,逐行镜像清号端点)。解除绑定的唯一路径
  // (App 无自助解绑端点,D-W3);**幂等**:目标无 openid → 200 不报错且不写 audit;
  // 软删用户统一 USER_NOT_FOUND(沿 docs/reference/soft-delete-transactions.md §10);
  // audit wechat.clear.by-admin(openid 掩码)。
  @Delete(':id/wechat')
  @RequiresPermission('user.wechat.clear', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary: '清除用户绑定微信 openid(幂等;审计 openid 掩码) [rbac: user.wechat.clear]',
  })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.USER_NOT_FOUND,
    BizCode.MEMBER_PHONE_CHANGE_STALE,
  )
  clearUserWechat(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Req() req: Request,
    @Query() query: ClearBindingQueryDto,
  ): Promise<UserResponseDto> {
    return this.usersService.clearUserWechat(
      currentUser,
      params.id,
      this.buildAuditMeta(req),
      query.isolationVersion,
    );
  }

  // 企业微信接入 T3(2026-08-02):管理员清除用户企业微信身份(冻结稿 §6.4)。
  // **解除绑定的唯一显式路径**(App 无自助裸解绑,D-WC-9);
  // **幂等**:目标无 active 身份 → 200 不报错且不写 audit、不撤 refresh;
  // 软删用户统一 USER_NOT_FOUND;实际清除时撤销该用户全部 refresh,
  // audit wecom.clear.by-admin(before 只记掩码身份,不返回完整企业微信 UserId)。
  // 不允许通过本接口把身份转移给另一 User —— 转移只能是"清除 + 对方重新绑定"。
  @Delete(':id/wecom')
  @RequiresPermission('user.wecom.clear', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary: '清除用户企业微信身份(幂等;审计仅掩码) [rbac: user.wecom.clear]',
  })
  @ApiWrappedOkResponse(UserResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.FORBIDDEN_ROLE_OPERATION,
    BizCode.USER_NOT_FOUND,
    BizCode.MEMBER_PHONE_CHANGE_STALE,
  )
  clearUserWecom(
    @CurrentUser() currentUser: CurrentUserPayload,
    @Param() params: IdParamDto,
    @Req() req: Request,
    @Query() query: ClearBindingQueryDto,
  ): Promise<UserResponseDto> {
    return this.userWecomBinding.clearUserWecom(
      currentUser,
      params.id,
      this.buildAuditMeta(req),
      query.isolationVersion,
    );
  }

  // P0-D PR-3:从 @Req() 构造 AuditMeta 显式传给 service(D6 v1.1 §11.2 / D8 拍板;
  // 不引入 cls-rs / AsyncLocalStorage)。沿 emergency-contacts.controller.ts 范式。
  // 本 helper 服务管理员重置密码 / 改角色 / 改状态 / 软删 / 清号 / 清微信写端点。队员自助改密走 AppMeController
  // (`app/v1/me`,PUT /me/password);沿 emergency-contacts.controller.ts 范式。
  private buildAuditMeta(req: Request): AuditMeta {
    return {
      requestId: req.id as string,
      ip: req.ip ?? null,
      ua: req.headers['user-agent'] ?? null,
    };
  }
}
