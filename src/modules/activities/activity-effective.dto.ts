import { OmittableOnly } from '../../common/decorators/omittable-only.decorator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Equals,
  IsInt,
  IsDateString,
  IsNumber,
  IsOptional,
  Min,
  IsBoolean,
  IsIn,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class ScheduleEditDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  sessionId!: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @OmittableOnly()
  @IsDateString()
  startAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @OmittableOnly()
  @IsDateString()
  endAt?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  locationText?: string;

  @ApiPropertyOptional({
    description: '具体集合点或位置补充，不能代替地图标准地址。空串清空。',
    maxLength: 2000,
  })
  @OmittableOnly()
  @IsString()
  @MaxLength(2000)
  locationSupplement?: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsNumber({ maxDecimalPlaces: 7 })
  longitude?: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsNumber({ maxDecimalPlaces: 7 })
  latitude?: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt()
  capacity?: number | null;
}
export class ScheduleRootEditDto {
  @ApiPropertyOptional()
  @OmittableOnly()
  @IsDateString()
  startAt?: string;

  @ApiPropertyOptional()
  @OmittableOnly()
  @IsDateString()
  endAt?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  location?: string;

  @ApiPropertyOptional({
    description: '具体集合点或位置补充，不能代替地图标准地址。空串清空。',
    maxLength: 2000,
  })
  @OmittableOnly()
  @IsString()
  @MaxLength(2000)
  locationSupplement?: string;

  @ApiPropertyOptional()
  @OmittableOnly()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLongitude?: number;

  @ApiPropertyOptional()
  @OmittableOnly()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLatitude?: number;

  @ApiPropertyOptional({ minimum: 1, nullable: true, type: Number })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity?: number | null;
}
export class EffectivePreviewDto {
  @ApiPropertyOptional({ type: ScheduleRootEditDto })
  @ValidateIf((_, v) => v !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => ScheduleRootEditDto)
  activityChange?: ScheduleRootEditDto;
  @ApiProperty({ enum: ['publish_now', 'change_now'] })
  @IsIn(['publish_now', 'change_now'])
  intent!: string;
  @ApiPropertyOptional({ type: ScheduleEditDto })
  @ValidateIf((_, v) => v !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => ScheduleEditDto)
  change?: ScheduleEditDto;
}
export class ConfirmEffectiveDto extends EffectivePreviewDto {
  @ApiProperty() @IsBoolean() @Equals(true) confirmation!: boolean;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) expectedSnapshotHash!: string;
  @ApiProperty()
  @IsString()
  @Matches(/^[a-zA-Z0-9_-]+$/)
  @MinLength(8)
  @MaxLength(128)
  operationKey!: string;
}
export class EffectiveSessionDto {
  @ApiProperty() sessionId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() startAt!: string;
  @ApiProperty() endAt!: string;
  @ApiProperty() locationText!: string;
  @ApiProperty() locationSupplement!: string;
  @ApiProperty({ type: Number, nullable: true }) capacity!: number | null;
  @ApiProperty({ type: String, nullable: true }) longitude!: string | null;
  @ApiProperty({ type: String, nullable: true }) latitude!: string | null;
}
export class EffectiveOverviewDto {
  @ApiProperty() startAt!: string;
  @ApiProperty() endAt!: string;
  @ApiProperty() location!: string;
  @ApiProperty() locationSupplement!: string;
  @ApiProperty({ type: String, nullable: true }) locationLongitude!: string | null;
  @ApiProperty({ type: String, nullable: true }) locationLatitude!: string | null;
  @ApiProperty({ type: Number, nullable: true }) capacity!: number | null;
}
export class EffectiveTargetDto {
  @ApiProperty() organizationName!: string;
  @ApiProperty() visibilityCode!: string;
  @ApiProperty() registrationModeCode!: string;
  @ApiProperty() isOnline!: boolean;
  @ApiProperty({ type: EffectiveOverviewDto }) overview!: EffectiveOverviewDto;
  @ApiProperty() activityId!: string;
  @ApiProperty() title!: string;
  @ApiProperty() organizationId!: string;
  @ApiProperty() statusCode!: string;
  @ApiProperty() requiresInsurance!: boolean;
  @ApiProperty() isPublicRegistration!: boolean;
  @ApiProperty({ type: [EffectiveSessionDto] }) sessions!: EffectiveSessionDto[];
}
export class EffectiveTargetsDto {
  @ApiProperty({ type: [EffectiveTargetDto] }) items!: EffectiveTargetDto[];
}
export class EffectiveComparisonDto extends EffectiveTargetDto {
  @ApiProperty({ type: EffectiveOverviewDto }) previousOverview!: EffectiveOverviewDto;
  @ApiProperty({ type: [EffectiveSessionDto] }) before!: EffectiveSessionDto[];
  @ApiProperty() recipientCount!: number;
  @ApiProperty() snapshotHash!: string;
}
export class EffectiveReceiptDto {
  @ApiProperty() receiptId!: string;
  @ApiProperty() activityId!: string;
}
