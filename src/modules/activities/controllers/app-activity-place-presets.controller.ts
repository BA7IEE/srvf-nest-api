import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiTags,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
} from '@nestjs/swagger';
import { IsNumber, IsString, Length, MaxLength, Min, Max } from 'class-validator';
import {
  CurrentUser,
  type CurrentUserPayload,
} from '../../../common/decorators/current-user.decorator';
import { LoginScoped } from '../../../common/decorators/route-authz.decorator';
import {
  ApiBizErrorResponse,
  ApiWrappedArrayResponse,
  ApiWrappedOkResponse,
} from '../../../common/decorators/api-response.decorator';
import { OmittableOnly } from '../../../common/decorators/omittable-only.decorator';
import { IdParamDto } from '../../../common/dto/id-param.dto';
import { BizCode } from '../../../common/exceptions/biz-code.constant';
import { ActivityPlacePresetsService } from '../activity-place-presets.service';

export class AppSaveActivityPlaceDto {
  @ApiProperty({ description: '地图标准地址', minLength: 1, maxLength: 200 })
  @IsString()
  @Length(1, 200)
  addressText!: string;
  @ApiProperty({ description: '地图选点经度 WGS84', minimum: -180, maximum: 180 })
  @IsNumber({ maxDecimalPlaces: 7 })
  @Min(-180)
  @Max(180)
  longitude!: number;
  @ApiProperty({ description: '地图选点纬度 WGS84', minimum: -90, maximum: 90 })
  @IsNumber({ maxDecimalPlaces: 7 })
  @Min(-90)
  @Max(90)
  latitude!: number;
  @ApiPropertyOptional({ description: '具体集合点或位置补充', maxLength: 2000 })
  @OmittableOnly()
  @IsString()
  @MaxLength(2000)
  instruction?: string;
}
export class AppSavedActivityPlaceDto {
  @ApiProperty() id!: string;
  @ApiProperty() addressText!: string;
  @ApiProperty() longitude!: number;
  @ApiProperty() latitude!: number;
  @ApiProperty({ type: String, nullable: true }) instruction!: string | null;
}

@ApiTags('App - My Activity Places')
@ApiBearerAuth()
@Controller('app/v1/my/activity-place-presets')
export class AppActivityPlacePresetsController {
  constructor(private readonly presets: ActivityPlacePresetsService) {}

  @Get()
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '我的常用活动地点 [auth]' })
  @ApiWrappedArrayResponse(AppSavedActivityPlaceDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.FORBIDDEN)
  list(@CurrentUser() user: CurrentUserPayload) {
    return this.presets.list(user, 'app');
  }

  @Post()
  @HttpCode(200)
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '保存本人选中的地图地点，同一坐标更新说明 [auth]' })
  @ApiWrappedOkResponse(AppSavedActivityPlaceDto)
  @ApiBizErrorResponse(
    BizCode.UNAUTHORIZED,
    BizCode.FORBIDDEN,
    BizCode.BAD_REQUEST,
    BizCode.ACTIVITY_MAP_LOCATION_INVALID,
  )
  save(@Body() dto: AppSaveActivityPlaceDto, @CurrentUser() user: CurrentUserPayload) {
    return this.presets.save(user, 'app', dto);
  }

  @Delete(':id')
  @LoginScoped({
    admission: 'app-member',
    require: 'all',
    scopes: ['self'],
    engine: 'authz-scoped',
  })
  @ApiOperation({ summary: '移除本人的常用地点，保留活动中已使用的地点 [auth]' })
  @ApiWrappedOkResponse(IdParamDto)
  @ApiBizErrorResponse(BizCode.UNAUTHORIZED, BizCode.FORBIDDEN, BizCode.BAD_REQUEST)
  remove(@Param() params: IdParamDto, @CurrentUser() user: CurrentUserPayload) {
    return this.presets.remove(user, 'app', params.id);
  }
}
