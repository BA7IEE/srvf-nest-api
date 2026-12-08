import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { OmittableOnly } from '../../../../common/decorators/omittable-only.decorator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

export class AppLedgerAttendanceSegmentDto {
  @ApiProperty({ format: 'date-time' })
  checkInAt!: Date;

  @ApiProperty({ format: 'date-time' })
  checkOutAt!: Date;

  @ApiProperty({ enum: ['check_out', 'early_departure_close', 'adjusted'] })
  closeKind!: 'check_out' | 'early_departure_close' | 'adjusted';
}

/** App self 账本只含本人可见的业务投影，不返回 memberId 或内部 batch 指针。 */
export class AppParticipationLedgerEntryDto {
  @ApiProperty()
  entryKey!: string;

  @ApiProperty()
  activityId!: string;

  @ApiProperty()
  sessionId!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '本人分录对应的活动名称；不可用时为 null',
  })
  activityTitle!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '本人分录对应的场次名称；不可用时为 null',
  })
  sessionName!: string | null;

  @ApiProperty()
  participationIdentityId!: string;

  @ApiProperty({ format: 'date', description: '北京自然日 YYYY-MM-DD' })
  ledgerDate!: string;

  @ApiProperty()
  entryTypeCode!: string;

  @ApiProperty()
  serviceHoursDelta!: number;

  @ApiProperty()
  recognizedPointsDelta!: number;

  @ApiProperty()
  creditedPointsDelta!: number;

  @ApiProperty()
  cappedOutPointsDelta!: number;

  @ApiPropertyOptional({
    type: [AppLedgerAttendanceSegmentDto],
    description: '仅单笔明细返回可核对的本人出勤区间。空数组表示无可关联的出勤区间。',
  })
  attendanceSegments?: AppLedgerAttendanceSegmentDto[];
}

export class ListAppMyParticipationLedgerQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: '按活动 id 过滤本人已生效分录', maxLength: 64 })
  @OmittableOnly()
  @IsString()
  @MaxLength(64)
  activityId?: string;

  @ApiPropertyOptional({ description: '查询本人单笔已生效分录及其出勤区间', maxLength: 192 })
  @OmittableOnly()
  @IsString()
  @IsNotEmpty()
  @MaxLength(192)
  entryKey?: string;
}
