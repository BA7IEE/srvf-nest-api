import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  Equals,
  IsIn,
  IsISO8601,
  IsObject,
  IsString,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import { OmittableOnly } from '../../../../common/decorators/omittable-only.decorator';

export class PostEndCheckoutItemDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  participationIdentityId!: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: '实际离开时间，带时区。省略时使用该场次的签退截止时间。',
  })
  @OmittableOnly()
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  checkOutAt?: string;

  @ApiPropertyOptional({ description: '名单中的原签到记录。指定时必须仍是该人的有效签到。' })
  @OmittableOnly()
  @IsString()
  @Length(8, 128)
  sourceCheckInEventId?: string;
}

class AttendanceOperationDto {
  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString()
  @Length(1, 128)
  @Matches(/\S/)
  operationKey!: string;

  @ApiProperty({ minLength: 1, maxLength: 500, description: '核对实际离开时间的依据' })
  @IsString()
  @Length(1, 500)
  @Matches(/\S/)
  reason!: string;
}

export class PostEndCheckoutsDto extends AttendanceOperationDto {
  @ApiProperty({ type: [PostEndCheckoutItemDto], minItems: 1, maxItems: 200 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => PostEndCheckoutItemDto)
  items!: PostEndCheckoutItemDto[];
}

export class ManualAttendanceItemDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  participationIdentityId!: string;

  @ApiProperty({
    format: 'date-time',
    description: '纸质表上的到场时间。转手工认定时必须与原签到时间完全相同。',
  })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  checkInAt!: string;

  @ApiProperty({ format: 'date-time', description: '本人核实的实际离开时间，必须带时区。' })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  checkOutAt!: string;

  @ApiPropertyOptional({ description: '仅转手工认定时必填，来自当前场次名单。' })
  @OmittableOnly()
  @IsString()
  @Length(8, 64)
  sourceCheckInEventId?: string;
}

export class ManualAttendanceDto extends AttendanceOperationDto {
  @ApiProperty({
    enum: ['paper', 'short'],
    description: '纸质表录入，或单人不足 30 分钟独立确认转手工认定。',
  })
  @IsIn(['paper', 'short'])
  mode!: 'paper' | 'short';

  @ApiProperty({
    type: Boolean,
    description:
      '已核实真实到离时间并确认依据。转手工认定保留原签到及其更正轨迹，以确认后的实际时间进行人工认定。',
  })
  @Equals(true)
  confirmed!: boolean;

  @ApiProperty({ type: [ManualAttendanceItemDto], minItems: 1, maxItems: 200 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ManualAttendanceItemDto)
  items!: ManualAttendanceItemDto[];
}

export class PostEndCheckoutReceiptItemDto {
  @ApiProperty() participationIdentityId!: string;
  @ApiProperty() eventId!: string;
  @ApiProperty({ type: Date }) occurredAt!: Date;
  @ApiProperty({ type: Date }) receivedAt!: Date;
}

export class PostEndCheckoutsReceiptDto {
  @ApiProperty({ type: [PostEndCheckoutReceiptItemDto] }) items!: PostEndCheckoutReceiptItemDto[];
}
