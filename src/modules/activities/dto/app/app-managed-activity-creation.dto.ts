import { RegistrationGrades } from '../registration-grades.decorator';
import {
  ACTIVITY_VISIBILITY_CODES,
  type ActivityVisibilityCode,
} from '../../activity-visibility-codes';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsDefined,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  Max,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { OmittableOnly } from '../../../../common/decorators/omittable-only.decorator';
import { AppActivityMetricSelectionInputDto } from './app-activity-metric-selection.dto';
import {
  AppActivityCreationPlaceDto,
  CREATION_PLACE_VISIBILITIES,
} from './app-managed-activity-creation-place.dto';
import { AppActivityContributionPolicySelectionValueDto } from './app-activity-contribution-policy-selection.dto';

export class AppCreationTimePolicyPointerDto {
  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  policyId!: string;

  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  versionId!: string;

  @ApiProperty({ pattern: '^[0-9a-f]{64}$' })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  definitionHash!: string;
}

export class AppCreationTimePolicySelectionValueDto {
  @ApiProperty({ enum: ['inherit', 'explicit'] })
  @IsIn(['inherit', 'explicit'])
  mode!: 'inherit' | 'explicit';

  @ApiProperty({ type: () => AppCreationTimePolicyPointerDto, nullable: true })
  @ValidateIf((_, value: unknown) => value !== null)
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AppCreationTimePolicyPointerDto)
  pointer!: AppCreationTimePolicyPointerDto | null;
}

export class AppCreationTimePolicySessionOverrideDto {
  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sessionCode!: string;

  @ApiProperty({ type: () => AppCreationTimePolicySelectionValueDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AppCreationTimePolicySelectionValueDto)
  selection!: AppCreationTimePolicySelectionValueDto;
}

export class AppCreationTimePolicyPositionOverrideDto {
  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sessionCode!: string;

  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  positionCode!: string;

  @ApiProperty({ type: () => AppCreationTimePolicySelectionValueDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AppCreationTimePolicySelectionValueDto)
  selection!: AppCreationTimePolicySelectionValueDto;
}

/** Stable codes are resolved only after the root transaction creates this Activity's targets. */
export class AppCreationTimePolicySelectionInputDto {
  @ApiProperty({ type: () => AppCreationTimePolicySelectionValueDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AppCreationTimePolicySelectionValueDto)
  activity!: AppCreationTimePolicySelectionValueDto;

  @ApiProperty({ type: () => [AppCreationTimePolicySessionOverrideDto], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AppCreationTimePolicySessionOverrideDto)
  sessionOverrides!: AppCreationTimePolicySessionOverrideDto[];

  @ApiProperty({ type: () => [AppCreationTimePolicyPositionOverrideDto], maxItems: 10000 })
  @IsArray()
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => AppCreationTimePolicyPositionOverrideDto)
  positionOverrides!: AppCreationTimePolicyPositionOverrideDto[];
}

/** Emergency creation has no Session rows yet, so it can only establish the Activity root. */
export class AppEmergencyTimePolicySelectionInputDto {
  @ApiProperty({ type: () => AppCreationTimePolicySelectionValueDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AppCreationTimePolicySelectionValueDto)
  activity!: AppCreationTimePolicySelectionValueDto;
}

export class AppCreationContributionPolicyPositionOverrideDto {
  @ApiProperty({ pattern: '^[a-z][a-z0-9_]*$', minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Matches(/^[a-z][a-z0-9_]*$/)
  sessionCode!: string;

  @ApiProperty({ pattern: '^[a-z][a-z0-9_]*$', minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Matches(/^[a-z][a-z0-9_]*$/)
  positionCode!: string;

  @ApiProperty({ type: () => AppActivityContributionPolicySelectionValueDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AppActivityContributionPolicySelectionValueDto)
  selection!: AppActivityContributionPolicySelectionValueDto;
}

/** Stable position codes are resolved only after the root transaction creates the targets. */
export class AppCreationContributionPolicySelectionInputDto {
  @ApiProperty({ type: () => AppActivityContributionPolicySelectionValueDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AppActivityContributionPolicySelectionValueDto)
  activity!: AppActivityContributionPolicySelectionValueDto;

  @ApiProperty({
    type: () => [AppCreationContributionPolicyPositionOverrideDto],
    maxItems: 10000,
  })
  @IsArray()
  @ArrayMaxSize(10000)
  @ArrayUnique(
    (value: AppCreationContributionPolicyPositionOverrideDto) =>
      `${value.sessionCode}\u0000${value.positionCode}`,
  )
  @ValidateNested({ each: true })
  @Type(() => AppCreationContributionPolicyPositionOverrideDto)
  positionOverrides!: AppCreationContributionPolicyPositionOverrideDto[];
}

export class AppEmergencyContributionPolicySelectionInputDto {
  @ApiProperty({ type: () => AppActivityContributionPolicySelectionValueDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AppActivityContributionPolicySelectionValueDto)
  activity!: AppActivityContributionPolicySelectionValueDto;
}

/** App-only request value; never derived from an Admin DTO. */
export class AppActivityCreationRequestDto {
  @ApiProperty({ description: '客户端操作键；同一命令重试必须复用', minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  operationKey!: string;

  @ApiProperty({ description: '活动标题；紧急模式只填写简短任务名', minLength: 1, maxLength: 100 })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title!: string;

  @ApiProperty({ description: '目标组织 ID，必须有效且不是根组织', minLength: 8, maxLength: 64 })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  organizationId!: string;

  @ApiProperty({ description: '开始时间，紧急模式可填写估计时间', format: 'date-time' })
  @IsDateString()
  startAt!: string;

  @ApiProperty({ description: '结束时间，必须晚于开始时间', format: 'date-time' })
  @IsDateString()
  endAt!: string;

  @ApiProperty({
    description: '地图标准地址或线上参与说明。紧急通知只发送单独的粗略地点。',
    minLength: 1,
    maxLength: 200,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  location!: string;

  @ApiPropertyOptional({
    description: '活动形式，默认线下。线上填写参与说明，不使用地图和定位签到。',
    default: false,
  })
  @OmittableOnly()
  @IsBoolean()
  isOnline?: boolean;
}

export class AppQuickActivityCreationDto extends AppActivityCreationRequestDto {
  @RegistrationGrades()
  gradeCodes?: string[];

  @ApiPropertyOptional({
    enum: ACTIVITY_VISIBILITY_CODES,
    description: '仅覆盖这次活动的可见范围，省略时沿用所选模板。',
  })
  @OmittableOnly()
  @IsIn(ACTIVITY_VISIBILITY_CODES)
  visibilityCode?: ActivityVisibilityCode;

  @ApiPropertyOptional({
    description:
      '常规单场单岗模板按本次活动起止时间和主地点创建。多场次、独立场次选点和专业模板保留原编排。',
  })
  @OmittableOnly()
  @IsBoolean()
  useActivityScheduleForSimpleTemplate?: boolean;

  @ApiPropertyOptional({
    description: '明确将本次活动地点用于没有独立选点的模板场次，保留各场次已选位置',
  })
  @OmittableOnly()
  @IsBoolean()
  useActivityLocationForUnmappedSessions?: boolean;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @ValidateIf((_, value: unknown) => value !== undefined && value !== null)
  @IsDateString()
  registrationDeadline?: string | null;

  @ApiProperty({
    description: '精确 Template Version ID，不接受 Family ID',
    minLength: 8,
    maxLength: 64,
  })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  templateVersionId!: string;

  @ApiPropertyOptional({
    description: '发起人；省略为本人，代设仍校验既有权限',
    minLength: 8,
    maxLength: 64,
  })
  @OmittableOnly()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  initiatorMemberId?: string;

  @ApiPropertyOptional({
    description: '确认模板容量，仅允许等值；null 表示模板不设容量',
    nullable: true,
    minimum: 1,
    type: Number,
  })
  @ValidateIf((_, value: unknown) => value !== undefined && value !== null)
  @IsInt()
  @Min(1)
  confirmedCapacity?: number | null;

  @ApiPropertyOptional({
    description: '地点范围，新建时默认公开；沿用原有受限地点时保留原范围',
    enum: CREATION_PLACE_VISIBILITIES,
    default: 'public',
  })
  @OmittableOnly()
  @IsIn(CREATION_PLACE_VISIBILITIES)
  defaultPlaceVisibilityCode?: (typeof CREATION_PLACE_VISIBILITIES)[number];

  @ApiPropertyOptional({
    description: '按活动/场次 scope 指定地点；未指定 scope 复制模板文字地点',
    type: () => [AppActivityCreationPlaceDto],
    minItems: 1,
    maxItems: 200,
  })
  @OmittableOnly()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => AppActivityCreationPlaceDto)
  places?: AppActivityCreationPlaceDto[];
}

export class AppEmergencyActivityCreationDto extends AppActivityCreationRequestDto {
  @ApiProperty({
    description: '仅用于呼叫通知的粗略地点，不包含精确地址或集合点',
    minLength: 1,
    maxLength: 200,
  })
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  coarseLocation!: string;

  @ApiPropertyOptional({ minimum: -180, maximum: 180 })
  @OmittableOnly()
  @IsNumber({ maxDecimalPlaces: 7 })
  @Min(-180)
  @Max(180)
  locationLongitude?: number;

  @ApiPropertyOptional({ minimum: -90, maximum: 90 })
  @OmittableOnly()
  @IsNumber({ maxDecimalPlaces: 7 })
  @Min(-90)
  @Max(90)
  locationLatitude?: number;

  @ApiPropertyOptional({
    description: '具体集合点或位置补充，不能代替地图标准地址。空串清空。',
    maxLength: 2000,
  })
  @OmittableOnly()
  @IsString()
  @MaxLength(2000)
  locationSupplement?: string;

  @ApiPropertyOptional({
    description: '显式指标选择；省略保留 unconfigured，不改变旧请求 hash',
    type: () => AppActivityMetricSelectionInputDto,
  })
  @OmittableOnly()
  @IsObject()
  @ValidateNested()
  @Type(() => AppActivityMetricSelectionInputDto)
  metricSelection?: AppActivityMetricSelectionInputDto;

  @ApiPropertyOptional({
    description: '可选活动级时长政策选择；紧急创建不接受尚不存在的场次或岗位覆盖',
    type: () => AppEmergencyTimePolicySelectionInputDto,
  })
  @OmittableOnly()
  @IsObject()
  @ValidateNested()
  @Type(() => AppEmergencyTimePolicySelectionInputDto)
  timePolicySelection?: AppEmergencyTimePolicySelectionInputDto;

  @ApiPropertyOptional({
    description: '可选活动级贡献政策选择；紧急创建不接受尚不存在的岗位覆盖',
    type: () => AppEmergencyContributionPolicySelectionInputDto,
  })
  @OmittableOnly()
  @IsObject()
  @ValidateNested()
  @Type(() => AppEmergencyContributionPolicySelectionInputDto)
  contributionPolicySelection?: AppEmergencyContributionPolicySelectionInputDto;

  @ApiProperty({
    description: '明确发起人 ID；仍校验本人/代设与目标组织资格',
    minLength: 8,
    maxLength: 64,
  })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  initiatorMemberId!: string;

  @ApiProperty({ description: '既有活动类型字典码，不从任务名猜测', maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  activityTypeCode!: string;

  @ApiProperty({
    description: '明确的既有分配方式',
    enum: ['first_come', 'qualification_rank', 'lottery'],
  })
  @IsIn(['first_come', 'qualification_rank', 'lottery'])
  allocationModeCode!: string;

  @ApiPropertyOptional({
    description: '呼叫组织（包含其子树）；与 memberIds 恰选一个非空集合',
    type: [String],
    minItems: 1,
    maxItems: 100,
  })
  @OmittableOnly()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(8, { each: true })
  @MaxLength(64, { each: true })
  organizationIds?: string[];

  @ApiPropertyOptional({
    description: '呼叫成员；必须有效且处于调用者获准组织范围，不回显名单',
    type: [String],
    minItems: 1,
    maxItems: 1000,
  })
  @OmittableOnly()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(8, { each: true })
  @MaxLength(64, { each: true })
  memberIds?: string[];
}

export class AppActivityCreationDetailDto {
  @ApiProperty({ description: '首次创建的 Activity ID' })
  activityId!: string;

  @ApiProperty({ description: '首次创建时间，不随重放改变', format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ description: '本命令创建时的状态，不代表后续实时状态', enum: ['draft'] })
  createdStatusCode!: 'draft';
}

export class AppEmergencyCreationFollowUpDto {
  @ApiProperty({
    description: '固定补齐事项',
    enum: [
      'session',
      'position',
      'detailed_location',
      'equipment',
      'attendance',
      'outcome',
      'incident_relation',
    ],
  })
  itemCode!: string;

  @ApiProperty({
    description: '由现有权威事实计算；不提供任意完成开关',
    enum: ['pending', 'verified', 'unrepresentable'],
  })
  statusCode!: string;
}

export class AppActivityCreationResultDto {
  @ApiProperty({
    description: '首次安全创建结果；不包含精确地点、名单或签名 URL',
    type: () => AppActivityCreationDetailDto,
  })
  activity!: AppActivityCreationDetailDto;

  @ApiProperty({ description: '创建方式', enum: ['quick', 'professional', 'emergency'] })
  mode!: 'quick' | 'professional' | 'emergency';

  @ApiProperty({ description: '是否重放同一成功命令' })
  @IsBoolean()
  replayed!: boolean;

  @ApiProperty({
    description: '当前可证明的紧急补齐状态，非紧急为空数组',
    type: () => [AppEmergencyCreationFollowUpDto],
  })
  followUpItems!: AppEmergencyCreationFollowUpDto[];
}
