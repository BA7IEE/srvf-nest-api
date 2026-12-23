import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

export class AppManagedOnsiteSessionDto {
  @ApiProperty()
  sessionId!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ format: 'date-time' })
  startAt!: Date;

  @ApiProperty({ format: 'date-time' })
  endAt!: Date;

  @ApiProperty({ format: 'date-time' })
  checkInOpenAt!: Date;

  @ApiProperty({ format: 'date-time' })
  checkInCloseAt!: Date;

  @ApiProperty({ format: 'date-time' })
  checkOutOpenAt!: Date;

  @ApiProperty({ format: 'date-time' })
  checkOutCloseAt!: Date;

  @ApiPropertyOptional()
  activityStatusCode?: string;

  @ApiPropertyOptional({ format: 'date-time', type: String, nullable: true })
  terminationCheckOutDeadline?: Date | null;

  @ApiProperty()
  locationRequired!: boolean;

  @ApiPropertyOptional({ nullable: true, type: Number })
  radiusMeters!: number | null;

  @ApiProperty()
  lateGraceMinutes!: number;

  @ApiProperty()
  earlyLeaveThresholdMinutes!: number;
}

export class AppManagedAttendanceActivityParamsDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  activityId!: string;
}

export class AppManagedActivityCheckInsQueryDto extends PaginationQueryDto {}

export class AppManagedSessionRosterItemDto {
  @ApiProperty() participationIdentityId!: string;
  @ApiProperty() memberLabel!: string;
  @ApiProperty({ type: String, nullable: true }) positionName!: string | null;
  @ApiProperty({ enum: ['not_checked_in', 'present', 'checked_out'] })
  state!: 'not_checked_in' | 'present' | 'checked_out';
  @ApiProperty({ enum: ['check_in', 'check_out'], nullable: true })
  allowedAction!: 'check_in' | 'check_out' | null;
  @ApiPropertyOptional({ type: Date, nullable: true, description: '未签退的服务段签到时间' })
  openCheckInAt?: Date | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '未签退的签到记录，转手工认定时核对',
  })
  openCheckInEventId?: string | null;
  @ApiPropertyOptional({
    enum: ['paper', 'short'],
    nullable: true,
    description: '最近一次纸质表录入或转手工认定',
  })
  manualAttendance?: 'paper' | 'short' | null;
  @ApiProperty() locationRequired!: boolean;
}

export class AppManagedSessionRosterPageDto {
  @ApiPropertyOptional({ type: Date, description: '正常结束时间或提前终止的签退截止时间' })
  checkOutDeadline?: Date;
  @ApiPropertyOptional({ type: Date, description: '允许登记的最早到场时间' })
  attendanceStartAt?: Date;
  @ApiPropertyOptional({
    type: Date,
    description: '纸质表最晚实际到场时间。提前终止后的宽限期只能签退。',
  })
  paperCheckInDeadline?: Date;
  @ApiPropertyOptional({ description: '当前允许在此场次补签退，提交时会重新核对' })
  canPostEndCheckout?: boolean;
  @ApiProperty({ type: [AppManagedSessionRosterItemDto] }) items!: AppManagedSessionRosterItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}

export class AppManagedAttendanceMemberDto {
  @ApiProperty() id!: string;
  @ApiProperty() memberNo!: string;
  @ApiProperty() realName!: string;
  @ApiProperty({ nullable: true, type: String }) nickname!: string | null;
  @ApiProperty() label!: string;
}

export class AppManagedActivityCheckInDto {
  @ApiProperty() id!: string;
  @ApiProperty() activityId!: string;
  @ApiProperty() registrationId!: string;
  @ApiProperty({ type: () => AppManagedAttendanceMemberDto })
  member!: AppManagedAttendanceMemberDto;
  @ApiProperty() checkInAt!: Date;
  @ApiProperty({ nullable: true, type: Date }) checkOutAt!: Date | null;
  @ApiPropertyOptional({ type: Boolean, description: '当前服务段按提前离场闭合，时长和贡献均为 0' })
  earlyDeparture?: boolean;
  @ApiProperty({ nullable: true, type: String }) checkInDistance!: string | null;
  @ApiProperty({ nullable: true, type: String }) checkOutDistance!: string | null;
  @ApiProperty() geoVerified!: boolean;
  @ApiProperty() outOfRange!: boolean;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}
