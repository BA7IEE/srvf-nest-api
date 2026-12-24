import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsObject,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { MedicalNoteItemDto, PHONE_PATTERN } from './member-profile.shared.dto';

// 两个入口共用字段白名单。省略表示不写，清空必须明确传 null，避免空白文本误删原值。
// 姓名、发号日和来源由队员主档维护。招新申请的必填项仍由招新模块独立校验。
function TrimText() {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
}

export const PROFILE_WRITE_PROTOCOL = 'profile-v2';

export class CreateMemberProfileDto {
  @ApiProperty({
    type: String,
    enum: [PROFILE_WRITE_PROTOCOL],
    description: '建档、编辑与条件补空均须声明。省略或不支持的写入方式拒绝保存（409 / 16004）。',
  })
  @IsIn([PROFILE_WRITE_PROTOCOL])
  writeProtocol!: typeof PROFILE_WRITE_PROTOCOL;

  // ===== 基础信息 =====

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '性别字典 code(字典 gender)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  genderCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '出生日期(ISO 8601;业务层规范化为 00:00:00.000Z)',
  })
  @IsOptional()
  @TrimText()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}(?:T.+)?$/u)
  birthDate?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '证件类型字典 code(字典 document_type)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  documentTypeCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '证件号，填写时须有证件类型，禁止提交掩码',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Matches(/^[^*＊]+$/u, { message: '请填写真实证件号码，不能提交掩码' })
  documentNumber?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '联系手机号，与登录账号独立',
    maxLength: 32,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @Matches(PHONE_PATTERN, { message: 'mobile 格式非法(仅允许数字 / + / - / () / 空格,长度 6-32)' })
  mobile?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, description: '邮箱', maxLength: 256 })
  @IsOptional()
  @TrimText()
  @IsEmail()
  @MaxLength(256)
  email?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Boolean,
    description: '隐私授权。null 未确认，true 已授权，false 未授权',
  })
  @IsOptional()
  @IsBoolean()
  privacyConsentSigned?: boolean | null;

  // ===== 报名表选填 / 内部档案补充(可空) =====

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '民族字典 code(候选字典 ethnicity)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  ethnicityCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '政治面貌字典 code(字典 political_status)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  politicalStatusCode?: string | null;

  @ApiPropertyOptional({ nullable: true, type: Boolean, description: '是否退伍军人' })
  @IsOptional()
  @IsBoolean()
  isVeteran?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '婚姻状况字典 code(候选字典 marital_status)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  maritalStatusCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '学历字典 code(候选字典 education)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  educationCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '所学专业(自由文本)',
    maxLength: 128,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  major?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '工作性质字典 code(字典 work_nature;只存性质,不存单位)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  workNatureCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '居住区行政区粒度',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  residenceArea?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '工作区行政区粒度',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  workArea?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '座机(选填;弱校验)',
    maxLength: 32,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @Matches(PHONE_PATTERN, { message: 'landline 格式非法' })
  landline?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, description: 'QQ', maxLength: 32 })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  qq?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, description: '微信', maxLength: 64 })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  wechat?: string | null;

  // ===== 医疗类 =====

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: '身高 cm(高敏感医疗;弱合理性兜底)',
    minimum: 0,
    maximum: 999,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  heightCm?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: '体重 kg(高敏感医疗;弱合理性兜底)',
    minimum: 0,
    maximum: 500,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  weightKg?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '血型字典 code(字典 blood_type)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  bloodTypeCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '视力(自由文本)',
    maxLength: 32,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  eyesight?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: '过往病史，整体替换，null 清空',
    type: [MedicalNoteItemDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => MedicalNoteItemDto)
  medicalNotes?: MedicalNoteItemDto[] | null;

  // ===== 能力特长(可空 schema) =====

  @ApiPropertyOptional({ nullable: true, type: Boolean, description: '是否拥有车辆' })
  @IsOptional()
  @IsBoolean()
  hasVehicle?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '车辆类型(hasVehicle=true 时填)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  vehicleType?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '运动频率字典 code(候选字典 exercise_frequency)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  exerciseFrequencyCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '主运动项目字典 code(候选字典 exercise_sport)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  exerciseSportCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: '运动方式 codes(字典 exercise_method;每元素 1-64 字符;数组上限 20，null 清空)',
    type: [String],
    maxLength: 64,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(/\S/u, { each: true })
  @MinLength(1, { each: true })
  @MaxLength(64, { each: true })
  exerciseMethods?: string[] | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '急救知识等级字典 code(候选字典 first_aid_knowledge)',
    maxLength: 64,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  firstAidKnowledgeCode?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: '急救技能 codes(字典 first_aid_skill，null 清空)',
    type: [String],
    maxLength: 64,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(/\S/u, { each: true })
  @MinLength(1, { each: true })
  @MaxLength(64, { each: true })
  firstAidSkills?: string[] | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '其他特长(长文本)',
    maxLength: 2000,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  otherSkills?: string | null;

  // ===== 内部档案补充(可空) =====

  @ApiPropertyOptional({ nullable: true, type: Boolean, description: '是否签署无违法犯罪声明' })
  @IsOptional()
  @IsBoolean()
  noCriminalRecordSigned?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '授权日（按北京日期），仅已授权时可填，不自动填写',
  })
  @IsOptional()
  @TrimText()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}(?:T.+)?$/u)
  privacyConsentSignedAt?: string | null;

  // ===== 外部记录字段 =====

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '义工号(不参与登录 / 权限 / 身份识别)',
    maxLength: 32,
  })
  @IsOptional()
  @TrimText()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  volunteerNo?: string | null;
}
