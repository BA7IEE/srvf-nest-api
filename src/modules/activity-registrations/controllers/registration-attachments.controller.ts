import { Controller, Get, Header, Param, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  ApiBizErrorResponse,
  ApiWrappedArrayResponse,
} from '../../../common/decorators/api-response.decorator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import { LoginScoped, RequiresPermission } from '../../../common/decorators/route-authz.decorator';
import { IdParamDto } from '../../../common/dto/id-param.dto';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { ActivityRegistrationIdParamDto } from '../activity-registrations.dto';
import {
  MyRegistrationAttachmentParamDto,
  RegistrationAttachmentDto,
  ReviewRegistrationAttachmentParamDto,
} from '../dto/registration-attachment.dto';
import { RegistrationAttachmentService } from '../registration-attachment.service';

const SELF = { type: 'self' } as const;
const NO_STORE = 'private, no-store';
const DOWNLOAD_RESPONSE = {
  description: '原始报名附件',
  content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
};

@ApiTags('Mobile - My Registrations')
@ApiBearerAuth()
@Controller('app/v1/my/registrations/:id/attachments')
export class MyRegistrationAttachmentsController {
  constructor(private readonly attachments: RegistrationAttachmentService) {}

  @Get()
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @Header('Cache-Control', NO_STORE)
  @ApiOperation({ summary: '查看本人当前报名附件清单 [auth]' })
  @ApiWrappedArrayResponse(RegistrationAttachmentDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.ACTIVITY_REGISTRATION_NOT_FOUND)
  list(@Param() params: IdParamDto, @CurrentUser() user: CurrentUserPayload) {
    return this.attachments.list(params.id, user, SELF);
  }

  @Get(':answerId/download')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @Header('Cache-Control', NO_STORE)
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({ summary: '下载本人当前报名附件 [auth]' })
  @ApiProduces('application/octet-stream')
  @ApiResponse({ status: 200, ...DOWNLOAD_RESPONSE })
  @ApiBizErrorResponse(
    BizCode.UNAUTHORIZED,
    BizCode.ACTIVITY_REGISTRATION_NOT_FOUND,
    BizCode.ATTACHMENT_NOT_FOUND,
    BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING,
  )
  download(
    @Param() params: MyRegistrationAttachmentParamDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<StreamableFile> {
    return this.attachments.download(params.id, params.answerId, user, SELF);
  }
}

@ApiTags('Admin - Registrations')
@ApiBearerAuth()
@Controller('admin/v1/activities/:activityId/registrations/:id/attachments')
export class ReviewRegistrationAttachmentsController {
  constructor(private readonly attachments: RegistrationAttachmentService) {}

  @Get()
  @RequiresPermission('activity-registration.approve.record', {
    require: 'all',
    engine: 'authz-scoped',
  })
  @Header('Cache-Control', NO_STORE)
  @ApiOperation({
    summary: '查看审批权限范围内的报名附件清单 [rbac: activity-registration.approve.record]',
  })
  @ApiWrappedArrayResponse(RegistrationAttachmentDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.ACTIVITY_REGISTRATION_NOT_FOUND)
  list(@Param() params: ActivityRegistrationIdParamDto, @CurrentUser() user: CurrentUserPayload) {
    return this.attachments.list(params.id, user, {
      type: 'reviewer',
      activityId: params.activityId,
    });
  }

  @Get(':answerId/download')
  @RequiresPermission('activity-registration.approve.record', {
    require: 'all',
    engine: 'authz-scoped',
  })
  @Header('Cache-Control', NO_STORE)
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary: '下载审批权限范围内的报名附件 [rbac: activity-registration.approve.record]',
  })
  @ApiProduces('application/octet-stream')
  @ApiResponse({ status: 200, ...DOWNLOAD_RESPONSE })
  @ApiBizErrorResponse(
    BizCode.UNAUTHORIZED,
    BizCode.ACTIVITY_REGISTRATION_NOT_FOUND,
    BizCode.ATTACHMENT_NOT_FOUND,
    BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING,
  )
  download(
    @Param() params: ReviewRegistrationAttachmentParamDto,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<StreamableFile> {
    return this.attachments.download(params.id, params.answerId, user, {
      type: 'reviewer',
      activityId: params.activityId,
    });
  }
}
