import { ApiProperty, PickType } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

import { AppManagedActivitySessionDto } from '../../../activities/dto/app/app-managed-activity-draft.dto';

export class AppManagedOnsiteSessionDto extends PickType(AppManagedActivitySessionDto, [
  'sessionId',
  'code',
  'name',
  'startAt',
  'endAt',
  'checkInOpenAt',
  'checkInCloseAt',
  'checkOutOpenAt',
  'checkOutCloseAt',
  'locationRequired',
  'radiusMeters',
  'lateGraceMinutes',
  'earlyLeaveThresholdMinutes',
] as const) {}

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
  @ApiProperty() locationRequired!: boolean;
}

export class AppManagedSessionRosterPageDto {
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
  @ApiProperty({ nullable: true, type: String }) checkInDistance!: string | null;
  @ApiProperty({ nullable: true, type: String }) checkOutDistance!: string | null;
  @ApiProperty() geoVerified!: boolean;
  @ApiProperty() outOfRange!: boolean;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}
