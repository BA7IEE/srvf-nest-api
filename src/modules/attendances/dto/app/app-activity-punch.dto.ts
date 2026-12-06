import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsString, Length, Max, Min } from 'class-validator';

import { OmittableOnly } from '../../../../common/decorators/omittable-only.decorator';

export class AppActivityPunchParamsDto {
  @ApiProperty({ minLength: 8, maxLength: 64, description: '活动 ID' })
  @IsString()
  @Length(8, 64)
  activityId!: string;

  @ApiProperty({ minLength: 8, maxLength: 64, description: '场次 ID' })
  @IsString()
  @Length(8, 64)
  sessionId!: string;
}

export class AppTerminatedCheckoutParamsDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  activityId!: string;
}

export class AppTerminatedCheckoutSessionDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: Date, format: 'date-time' }) startAt!: Date;
  @ApiProperty({ type: Date, format: 'date-time' }) endAt!: Date;
  @ApiProperty() locationText!: string;
  @ApiProperty() locationRequired!: boolean;
  @ApiProperty({ type: Date, format: 'date-time' }) checkOutOpenAt!: Date;
  @ApiProperty({ type: Date, format: 'date-time' }) checkOutCloseAt!: Date;
}

export class AppTerminatedCheckoutDto {
  @ApiProperty() title!: string;
  @ApiProperty({ type: [AppTerminatedCheckoutSessionDto] })
  sessions!: AppTerminatedCheckoutSessionDto[];
}

export class AppActivityPunchDto {
  @ApiProperty({ minLength: 1, maxLength: 4096, description: '从受保护二维码读取的完整扫码 token' })
  @IsString()
  @Length(1, 4096)
  qrToken!: string;

  @ApiProperty({ minLength: 1, maxLength: 128, description: '客户端生成的全局打卡防重键' })
  @IsString()
  @Length(1, 128)
  eventKey!: string;

  @ApiPropertyOptional({ minimum: -180, maximum: 180, description: 'WGS84 经度，按策略可选' })
  @OmittableOnly()
  @IsNumber({ maxDecimalPlaces: 7, allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ApiPropertyOptional({ minimum: -90, maximum: 90, description: 'WGS84 纬度，按策略可选' })
  @OmittableOnly()
  @IsNumber({ maxDecimalPlaces: 7, allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 99_999_999.99, description: '定位精度(米)' })
  @OmittableOnly()
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(99_999_999.99)
  accuracy?: number;
}

export class AppActivityPunchReceiptDto {
  @ApiProperty({ description: '不可变现场事件 ID' })
  eventId!: string;

  @ApiProperty({ enum: ['check_in', 'check_out', 'early_departure_close', 'void', 'replace'] })
  eventTypeCode!: string;

  @ApiProperty({ type: Date, format: 'date-time', description: '服务端权威发生时间' })
  occurredAt!: Date;

  @ApiProperty({ enum: ['open', 'closed_valid', 'closed_zero'] })
  segmentStatusCode!: 'open' | 'closed_valid' | 'closed_zero';

  @ApiProperty({ type: Date, format: 'date-time', description: '本次响应的服务端时间' })
  serverTime!: Date;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '安全距离(米，Decimal 字符串)',
  })
  distanceMeters!: string | null;

  @ApiProperty({ description: '本次是否完成位置核验' })
  geoVerified!: boolean;

  @ApiProperty({ description: '定位精度为空或超过警戒值时为 true' })
  lowAccuracy!: boolean;

  @ApiProperty({ enum: ['check_in', 'check_out'] })
  nextAllowedAction!: 'check_in' | 'check_out';
}

export class AppActivityPunchActionAvailabilityDto {
  @ApiProperty({ enum: ['check_in', 'check_out'] })
  action!: 'check_in' | 'check_out';

  @ApiProperty({ enum: ['not_started', 'open', 'closed', 'unavailable'] })
  status!: 'not_started' | 'open' | 'closed' | 'unavailable';

  @ApiProperty({ type: Date, format: 'date-time' })
  opensAt!: Date;

  @ApiProperty({ type: Date, format: 'date-time' })
  closesAt!: Date;

  @ApiProperty({
    nullable: true,
    enum: [
      'workflow_unavailable',
      'activity_unavailable',
      'session_unavailable',
      'registration_ineligible',
      'no_valid_window',
      'minimum_duration',
      'before_window',
      'window_closed',
    ],
  })
  reason!:
    | 'workflow_unavailable'
    | 'activity_unavailable'
    | 'session_unavailable'
    | 'registration_ineligible'
    | 'no_valid_window'
    | 'minimum_duration'
    | 'before_window'
    | 'window_closed'
    | null;
}

export class AppActivityPunchStateDto {
  @ApiPropertyOptional({
    nullable: true,
    type: Date,
    format: 'date-time',
    description: '最新有效服务段签到时间',
  })
  lastCheckInAt!: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Date,
    format: 'date-time',
    description: '最新有效服务段正常签退时间；提前离场时为空',
  })
  lastCheckOutAt!: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Date,
    format: 'date-time',
    description: '最新有效服务段结束时间，包含正常签退或提前离场',
  })
  lastEndedAt!: Date | null;

  @ApiProperty({
    enum: ['not_checked_in', 'present', 'checked_out', 'early_departed'],
    description: '本人在该场次的当前考勤状态',
  })
  attendanceStatus!: 'not_checked_in' | 'present' | 'checked_out' | 'early_departed';

  @ApiProperty({ description: '下一次打卡当前是否需要定位；提交时服务端仍会重新核验' })
  locationRequired!: boolean;

  @ApiProperty({ description: '当前是否存在开放服务段' })
  isPresent!: boolean;

  @ApiPropertyOptional({ nullable: true, type: Date, format: 'date-time' })
  checkInAt!: Date | null;

  @ApiPropertyOptional({ nullable: true, type: Date, format: 'date-time' })
  checkOutAllowedAt!: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '安全距离(米，Decimal 字符串)',
  })
  distanceMeters!: string | null;

  @ApiProperty()
  geoVerified!: boolean;

  @ApiProperty()
  lowAccuracy!: boolean;

  @ApiProperty({ type: Date, format: 'date-time' })
  serverTime!: Date;

  @ApiProperty({ enum: ['check_in', 'check_out'] })
  nextAllowedAction!: 'check_in' | 'check_out';

  @ApiProperty({
    type: AppActivityPunchActionAvailabilityDto,
    description: '按服务端时间与已知业务条件计算；扫码凭证、定位和写入时状态仍需服务端复核',
  })
  actionAvailability!: AppActivityPunchActionAvailabilityDto;
}
