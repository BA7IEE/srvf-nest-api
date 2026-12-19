import { Body, Controller, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsInt, IsString, MaxLength, Min, MinLength } from 'class-validator';
import type { Request } from 'express';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import { LoginScoped, RequiresPermission } from '../../../common/decorators/route-authz.decorator';
import {
  ApiBizErrorResponse,
  ApiWrappedArrayResponse,
  ApiWrappedNullableResponse,
  ApiWrappedOkResponse,
} from '../../../common/decorators/api-response.decorator';
import { IdParamDto } from '../../../common/dto/id-param.dto';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { AttachmentsService } from '../../attachments/attachments.service';
import { ConfirmUploadDto, UploadUrlResponseDto } from '../../attachments/attachments.dto';
import { ActivityOutcomeAccessService } from '../activity-outcome-access.service';
import { ActivityAccessService } from '../activity-access.service';
import { AppManagedActivityParamsDto } from '../dto/app/app-managed-activity.dto';
import {
  AppManagedRegistrationFormDto,
  PutAppManagedRegistrationFormDto,
} from '../dto/app/app-registration-form.dto';
import { RegistrationFormVersionService } from '../registration-form-version.service';

class AppManagedImageUploadDto {
  @ApiProperty({
    description: '原始文件名(PII 检测;入 token claims;不进 Provider key)',
    maxLength: 255,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  originalName!: string;

  @ApiProperty({
    description: 'MIME 类型(走 attachment_mime_configs 白名单)',
    maxLength: 128,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  mime!: string;

  @ApiProperty({ description: '文件大小(字节;走 attachment_size_limit_configs 上限)' })
  @IsInt()
  @Min(0)
  sizeBytes!: number;
}

class AppManagedImageUploadReceiptDto {
  @ApiProperty()
  id!: string;
}

function auditMeta(req: Request) {
  return { requestId: req.id as string, ip: req.ip ?? null, ua: req.headers['user-agent'] ?? null };
}

@ApiTags('App - Managed Activity Images')
@ApiBearerAuth()
@Controller('app/v1/my/managed-activities')
export class AppManagedActivityImagesController {
  constructor(
    private readonly attachments: AttachmentsService,
    private readonly outcomes: ActivityOutcomeAccessService,
  ) {}

  @Post(':activityId/image-upload-url')
  @HttpCode(200)
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @ApiOperation({ summary: '申请本人活动图片上传地址 [auth]' })
  @ApiWrappedOkResponse(UploadUrlResponseDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ATTACHMENT_MIME_NOT_ALLOWED,
    BizCode.ATTACHMENT_SIZE_EXCEEDED,
  )
  uploadUrl(
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: AppManagedImageUploadDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.attachments.createManagedActivityImageUploadUrl(
      params.activityId,
      dto,
      user,
      this.outcomes,
    );
  }

  @Post(':activityId/image-confirm-upload')
  @HttpCode(200)
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @ApiOperation({ summary: '确认本人活动图片上传并返回活动附件 ID [auth]' })
  @ApiWrappedOkResponse(AppManagedImageUploadReceiptDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
    BizCode.ATTACHMENT_NOT_FOUND,
    BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING,
  )
  confirm(
    @Param() params: AppManagedActivityParamsDto,
    @Body() dto: ConfirmUploadDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ) {
    return this.attachments.confirmManagedActivityImageUpload(
      params.activityId,
      dto,
      user,
      auditMeta(req),
      this.outcomes,
    );
  }
}

@ApiTags('Admin - Activity Registration Form')
@ApiBearerAuth()
@Controller('admin/v1/activities')
export class AdminActivityRegistrationFormController {
  constructor(private readonly forms: RegistrationFormVersionService) {}

  @Get(':id/registration-form')
  @RequiresPermission('activity.update.record', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @ApiOperation({ summary: '读取有权编辑的活动报名表 [rbac: activity.update.record]' })
  @ApiWrappedNullableResponse(AppManagedRegistrationFormDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_STATUS_INVALID,
  )
  async get(@Param() params: IdParamDto, @CurrentUser() user: CurrentUserPayload) {
    return this.forms.getManaged(params.id, user, 'admin');
  }

  @Put(':id/registration-form')
  @RequiresPermission('activity.update.record', {
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @ApiOperation({ summary: '更新活动草稿的报名表版本 [rbac: activity.update.record]' })
  @ApiWrappedNullableResponse(AppManagedRegistrationFormDto)
  @ApiBizErrorResponse(
    BizCode.BAD_REQUEST,
    BizCode.UNAUTHORIZED,
    BizCode.RBAC_FORBIDDEN,
    BizCode.ACTIVITY_NOT_FOUND,
    BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED,
    BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    BizCode.ACTIVITY_STATUS_INVALID,
  )
  async put(
    @Param() params: IdParamDto,
    @Body() dto: PutAppManagedRegistrationFormDto,
    @CurrentUser() user: CurrentUserPayload,
    @Req() req: Request,
  ) {
    return this.forms.putManaged(params.id, dto, user, auditMeta(req), 'admin');
  }
}

class AppActivityTypeOptionDto {
  @ApiProperty()
  code!: string;

  @ApiProperty()
  label!: string;
}

@ApiTags('App - Activity Authoring Options')
@ApiBearerAuth()
@Controller('app/v1/my/activity-authoring')
export class AppActivityAuthoringOptionsController {
  constructor(private readonly access: ActivityAccessService) {}

  @Get('activity-types')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    engine: 'authz-scoped',
    scopes: ['responsibility'],
  })
  @ApiOperation({ summary: '活动创建可选的已启用类型 [auth]' })
  @ApiWrappedArrayResponse(AppActivityTypeOptionDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  listActivityTypes(): Promise<AppActivityTypeOptionDto[]> {
    return this.access.listAuthoringActivityTypes();
  }
}
