import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  ApiBizErrorResponse,
  ApiWrappedArrayResponse,
  ApiWrappedOkResponse,
} from '../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import {
  UpsertWechatSubscribeTemplateDto,
  WechatSubscribeTemplateDto,
  WechatSubscribeTemplateListItemDto,
} from './notification.dto';
import { WechatSubscribeTemplateService } from './wechat-subscribe-template.service';
import { RequiresPermission } from '../../common/decorators/route-authz.decorator';

// 统一通知 S2:微信订阅模板配置 admin 面(D-N3 运营可配;notificationTypeCode → templateId)。
// 路由及服务分别校验 notification.read.record / notification.update.template。
@ApiTags('Admin - Notifications')
@ApiBearerAuth()
@ApiExtraModels(WechatSubscribeTemplateDto, WechatSubscribeTemplateListItemDto)
@Controller('admin/v1/notification-wechat-templates')
export class NotificationWechatTemplateAdminController {
  constructor(private readonly service: WechatSubscribeTemplateService) {}

  @Get()
  @RequiresPermission('notification.read.record', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary:
      '列出启用的通知类型及订阅模板状态，保留已失效类型的现存配置 [rbac: notification.read.record]',
  })
  @ApiWrappedArrayResponse(WechatSubscribeTemplateListItemDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.RBAC_FORBIDDEN)
  list(@CurrentUser() user: CurrentUserPayload): Promise<WechatSubscribeTemplateListItemDto[]> {
    return this.service.listForAdmin(user);
  }

  @Put(':typeCode')
  @RequiresPermission('notification.update.template', { require: 'all', engine: 'rbac-global' })
  @ApiOperation({
    summary:
      '配置某通知类型的微信模板 ID + 启用态(upsert;运营改不重部署;类型须 ∈ notification_type 字典) [rbac: notification.update.template]',
  })
  @ApiWrappedOkResponse(WechatSubscribeTemplateDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.NOTIFICATION_TYPE_INVALID,
  )
  upsert(
    @Param('typeCode') typeCode: string,
    @Body() dto: UpsertWechatSubscribeTemplateDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<WechatSubscribeTemplateDto> {
    return this.service.upsertForAdmin(typeCode, dto, user);
  }
}
