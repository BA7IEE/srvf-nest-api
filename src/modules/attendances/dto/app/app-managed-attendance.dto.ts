import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

export class AppManagedAttendanceActivityParamsDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  activityId!: string;
}

export class AppManagedActivityCheckInsQueryDto extends PaginationQueryDto {}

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
