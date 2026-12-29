import { RegistrationGrades } from './dto/registration-grades.decorator';
import {
  ACTIVITY_VISIBILITY_CODES,
  DEFAULT_ACTIVITY_VISIBILITY,
} from './activity-visibility-codes';
import { ACTIVITY_MARKDOWN_SCHEMA } from './activity-markdown';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { OmittableOnly } from '../../common/decorators/omittable-only.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { ACTIVITY_PHASE_VALUES, type ActivityPhase } from './activity-phase';

// query boolean 从 GET query string 解析:原始值是字符串 'true'/'false',@Type(() => Boolean)
// 会用 `Boolean(value)` 转换 —— 任何非空字符串(含 'false')都会变 true,是已知陷阱,
// 故显式判等而非用 @Type(镜像 members.dto.ts 同名 helper,DTO 文件各自内联不共享)。
const parseQueryBoolean = ({ value }: { value: unknown }): unknown =>
  value === true || value === 'true' ? true : value === false || value === 'false' ? false : value;

// 活动接口 DTO，状态转换见 activity-state-machine.ts。
//
// **绝对禁止**入参字段(全部由全局 ValidationPipe + forbidNonWhitelisted 兜底):
// - id / createdAt / updatedAt / deletedAt(系统字段)
// - statusCode(状态机内部;由 publish / cancel 动作接口写入)
// - publishedBy / publishedAt / cancelledBy / cancelledAt / cancelReason(audit;
//   cancelReason 仅通过 CancelActivityDto 进入 cancel 接口)
//
// Q-A13 决议:registrationSchema 仅 @IsObject(),不做动态表单引擎(R19)。
// Q-A12 决议:cancelled Activity 拒绝修改,由 service 层抛 ACTIVITY_STATUS_INVALID。
// 活动完结由 complete 动作处理，不允许通过编辑接口指定 completed。

// ============ 出参 ============

export class ActivityResponseDto {
  @ApiProperty({ description: '主键(cuid)', example: 'cl9z3a8b00000abcd1234efgh' })
  id!: string;

  @ApiProperty({ description: '活动标题', example: '梧桐山轮值演练' })
  title!: string;

  @ApiProperty({ description: '活动类型字典 code(typeCode=activity_type;2 级树)' })
  activityTypeCode!: string;

  @ApiProperty({
    description: '活动分配方式(新活动创建时显式选择；存量活动保留已落库值)',
    enum: ['first_come', 'qualification_rank', 'lottery'],
  })
  allocationModeCode!: string;

  @ApiProperty({ description: '承办组织节点 Organization.id(NOT NULL;禁根节点)' })
  organizationId!: string;

  @ApiProperty({ description: '业务发起人 Member.id', nullable: true, type: String })
  initiatorMemberId!: string | null;

  @ApiProperty({ description: '发布/变更审核通过后的工作流修订号' })
  workflowRevision!: number;

  @ApiProperty({ description: '开始时间(ISO 8601)' })
  startAt!: Date;

  @ApiProperty({ description: '结束时间(ISO 8601)' })
  endAt!: Date;

  @ApiProperty({ description: '线下显示地图标准地址，线上显示参与说明；历史记录保留原地点' })
  location!: string;

  @ApiProperty({ description: '是否线上活动' })
  isOnline!: boolean;

  @ApiProperty({ description: '具体集合点或位置补充', type: String, nullable: true })
  locationSupplement!: string | null;

  @ApiPropertyOptional({
    description: '列表展示短说明 / 摘要(详情正文走 content;Q-D14 v1.4 可空)',
    nullable: true,
  })
  description!: string | null;

  @ApiPropertyOptional({
    description: '名额上限(NULL = 不限名额)',
    nullable: true,
  })
  capacity!: number | null;

  @ApiPropertyOptional({
    description: '性别限制字典 code(typeCode=gender_requirement;NULL = 无限制)',
    nullable: true,
  })
  genderRequirementCode!: string | null;

  @ApiPropertyOptional({
    description: '报名截止时间(ISO 8601;NULL = 不限)',
    nullable: true,
  })
  registrationDeadline!: Date | null;

  @ApiPropertyOptional({
    description: '报名补充说明',
    nullable: true,
  })
  registrationNotes!: string | null;

  @ApiProperty({
    description: '活动状态字典 code(activity_status:draft / published / cancelled / completed)',
  })
  statusCode!: string;

  @ApiProperty({
    description: '按当前时间派生的阶段(upcoming / ongoing / ended)',
    enum: ACTIVITY_PHASE_VALUES,
  })
  phase!: ActivityPhase;

  @ApiPropertyOptional({
    description: '发布人 User.id(发布前为 null)',
    nullable: true,
  })
  publishedBy!: string | null;

  @ApiPropertyOptional({ description: '发布时间', nullable: true })
  publishedAt!: Date | null;

  @ApiPropertyOptional({
    description: '取消人 User.id(取消前为 null)',
    nullable: true,
  })
  cancelledBy!: string | null;

  @ApiPropertyOptional({ description: '取消时间', nullable: true })
  cancelledAt!: Date | null;

  @ApiPropertyOptional({ description: '取消原因', nullable: true })
  cancelReason!: string | null;

  @ApiProperty({ description: '是否公开报名(默认 true)' })
  isPublicRegistration!: boolean;

  @ApiProperty({
    description:
      '是否要求保险(默认 false;true 时报名校验队员有覆盖活动日期的有效保险,否则 26030;保险 T3,评审稿 insurance-module-review.md §4)',
  })
  requiresInsurance!: boolean;

  @ApiPropertyOptional({
    description: '报名方式',
    nullable: true,
    enum: ['open_apply', 'invitation_only', 'admin_only', 'paused'],
  })
  registrationModeCode!: string | null;

  @ApiPropertyOptional({
    description: '可见范围',
    nullable: true,
    enum: ACTIVITY_VISIBILITY_CODES,
  })
  visibilityCode!: string | null;

  @ApiPropertyOptional({ description: '默认签到半径(米)', nullable: true, type: Number })
  defaultCheckInRadiusMeters!: number | null;

  @ApiPropertyOptional({ description: '默认是否要求定位', nullable: true, type: Boolean })
  defaultLocationRequired!: boolean | null;

  @ApiProperty({ description: '归档等待天数(0..365)' })
  archiveWaitingDays!: number;

  @ApiPropertyOptional({
    description: '报名表自定义字段 schema(Json;Q-A13 不做嵌套校验)',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  registrationSchema!: Record<string, unknown> | null;

  @ApiPropertyOptional({ description: '封面图片 URL(预留)', nullable: true })
  coverImageUrl!: string | null;

  @ApiPropertyOptional({
    description: '相册图片 URL 数组(Json)',
    nullable: true,
    type: 'array',
    items: { type: 'string' },
  })
  galleryImageUrls!: string[] | null;

  @ApiPropertyOptional({
    description: '正文内容(Json;前端约定结构,后端不解析)',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  content!: Record<string, unknown> | null;

  @ApiPropertyOptional({
    description: '经度(WGS84;Decimal(10,7);序列化为 string)',
    nullable: true,
    type: 'string',
  })
  locationLongitude!: string | null;

  @ApiPropertyOptional({
    description: '纬度(WGS84;Decimal(10,7);序列化为 string)',
    nullable: true,
    type: 'string',
  })
  locationLatitude!: string | null;

  @ApiProperty({ description: '创建时间' })
  createdAt!: Date;

  @ApiProperty({ description: '更新时间' })
  updatedAt!: Date;
}

// 列表精简版:不返 content / galleryImageUrls / registrationSchema(评审稿 §5.1)。
export class ActivityDetailResponseDto extends ActivityResponseDto {
  @ApiPropertyOptional({
    type: [String],
    description: '有图片编辑权时提供，须与签名图集等长才能编辑',
  })
  editableGalleryAttachmentIds?: string[];
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '有图片编辑权时提供，空值表示未设封面',
  })
  editableCoverAttachmentId?: string | null;

  @ApiPropertyOptional({
    type: () => [String],
    description: '可编辑的活动级队员等级限制。空数组为不限，未返回时请勿覆盖已有资格条件。',
  })
  gradeCodes?: string[];

  @ApiPropertyOptional({
    description: '当前已获授权活动的类型显示名称；找不到时为空',
    nullable: true,
    type: String,
  })
  activityTypeDisplayName!: string | null;
}

export class ActivityListItemDto {
  @ApiProperty({ description: '主键(cuid)' })
  id!: string;

  @ApiProperty({ description: '活动标题' })
  title!: string;

  @ApiProperty({ description: '活动类型字典 code' })
  activityTypeCode!: string;

  @ApiProperty({ description: '承办组织节点 id' })
  organizationId!: string;

  @ApiProperty({ description: '开始时间' })
  startAt!: Date;

  @ApiProperty({ description: '结束时间' })
  endAt!: Date;

  @ApiProperty({ description: '活动地点' })
  location!: string;

  @ApiProperty({ description: '是否线上活动' })
  isOnline!: boolean;

  @ApiPropertyOptional({ description: '短说明', nullable: true })
  description!: string | null;

  @ApiPropertyOptional({ description: '名额上限', nullable: true })
  capacity!: number | null;

  @ApiPropertyOptional({ description: '性别限制字典 code', nullable: true })
  genderRequirementCode!: string | null;

  @ApiPropertyOptional({ description: '报名截止时间', nullable: true })
  registrationDeadline!: Date | null;

  @ApiProperty({ description: '活动状态字典 code' })
  statusCode!: string;

  @ApiProperty({
    description: '按当前时间派生的阶段(upcoming / ongoing / ended)',
    enum: ACTIVITY_PHASE_VALUES,
  })
  phase!: ActivityPhase;

  @ApiProperty({ description: '是否公开报名' })
  isPublicRegistration!: boolean;

  @ApiProperty({
    description: '活动可见范围，旧记录为空时按全队可见',
    nullable: true,
    enum: ACTIVITY_VISIBILITY_CODES,
  })
  visibilityCode!: string | null;

  @ApiProperty({ description: '是否要求保险(保险 T3)' })
  requiresInsurance!: boolean;

  @ApiPropertyOptional({ description: '封面图片 URL', nullable: true })
  coverImageUrl!: string | null;

  @ApiPropertyOptional({
    description: '经度(序列化为 string)',
    nullable: true,
    type: 'string',
  })
  locationLongitude!: string | null;

  @ApiPropertyOptional({
    description: '纬度(序列化为 string)',
    nullable: true,
    type: 'string',
  })
  locationLatitude!: string | null;

  @ApiProperty({ description: '创建时间' })
  createdAt!: Date;

  @ApiProperty({ description: '更新时间' })
  updatedAt!: Date;

  // F1/A6(路线图 §4;additive):仅 query.includeStats=true 时附带,批量聚合禁 N+1。
  @ApiPropertyOptional({ description: '报名人数(仅 includeStats=true 时返回)' })
  registrationCount?: number;
}

// ============ 入参:Create ============

// 活动形式默认为线下，地图标准地址和经纬度由活动写入服务联合校验。
// description 可空(Q-D14 v1.4)。capacity 可空(NULL = 不限名额)。
// isPublicRegistration 不传走 Prisma default=true。
export class CreateActivityDto {
  @ApiProperty({ description: '活动标题(必填)', maxLength: 100 })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title!: string;

  @ApiProperty({
    description: '活动类型字典 code(必填;typeCode=activity_type)',
    maxLength: 64,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  activityTypeCode!: string;

  @ApiProperty({
    description: '活动分配方式(必填；first_come / qualification_rank / lottery)',
    enum: ['first_come', 'qualification_rank', 'lottery'],
  })
  @IsString()
  @IsIn(['first_come', 'qualification_rank', 'lottery'])
  allocationModeCode!: string;

  @ApiProperty({
    description: '承办组织节点 Organization.id(必填;不允许根节点)',
    maxLength: 64,
  })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  organizationId!: string;

  @ApiPropertyOptional({
    description: '代建时指定业务发起人 Member.id(仅 SUPER_ADMIN 或 override 权限)',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  initiatorMemberId?: string;

  @ApiProperty({ description: '开始时间(ISO 8601;必填)' })
  @IsDateString()
  startAt!: string;

  @ApiProperty({ description: '结束时间(ISO 8601;必填;必须晚于 startAt)' })
  @IsDateString()
  endAt!: string;

  @ApiProperty({
    description: '线下须提交地图标准地址和完整坐标；线上填写参与说明',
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

  @ApiPropertyOptional({
    description: '具体集合点或位置补充，不能代替地图标准地址。空串清空。',
    maxLength: 2000,
  })
  @OmittableOnly()
  @IsString()
  @MaxLength(2000)
  locationSupplement?: string;

  @ApiPropertyOptional({ description: '短说明', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({
    description: '名额上限(NULL = 不限名额;>= 1)',
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity?: number | null;

  @ApiPropertyOptional({
    description: '性别限制字典 code(typeCode=gender_requirement)',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  genderRequirementCode?: string;

  @RegistrationGrades()
  gradeCodes?: string[];

  @ApiPropertyOptional({
    description: '报名截止时间(ISO 8601)',
    nullable: true,
    type: String,
    format: 'date-time',
  })
  @IsOptional()
  @IsDateString()
  registrationDeadline?: string | null;

  @ApiPropertyOptional({ description: '报名补充说明', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  registrationNotes?: string;

  @ApiPropertyOptional({ description: '是否公开报名(默认 true)' })
  @IsOptional()
  @IsBoolean()
  isPublicRegistration?: boolean;

  @ApiPropertyOptional({
    description: '是否要求保险(默认 false = 不校验,迁移安全;发布时可设;保险 T3)',
  })
  @IsOptional()
  @IsBoolean()
  requiresInsurance?: boolean;

  @ApiPropertyOptional({
    description: '报名方式；App 草稿创建时由 App DTO 设为必填',
    enum: ['open_apply', 'invitation_only', 'admin_only', 'paused'],
  })
  @OmittableOnly()
  @IsString()
  @IsIn(['open_apply', 'invitation_only', 'admin_only', 'paused'])
  registrationModeCode?: string;

  @ApiPropertyOptional({
    default: DEFAULT_ACTIVITY_VISIBILITY,
    description: '活动范围，默认全队可见；与报名资格、地点可见范围相互独立',
    enum: ACTIVITY_VISIBILITY_CODES,
  })
  @OmittableOnly()
  @IsString()
  @IsIn(ACTIVITY_VISIBILITY_CODES)
  visibilityCode?: string;

  @ApiPropertyOptional({ description: '默认签到半径(米)', nullable: true, type: Number })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt()
  defaultCheckInRadiusMeters?: number | null;

  @ApiPropertyOptional({ description: '默认是否要求定位', nullable: true, type: Boolean })
  @IsOptional()
  @IsBoolean()
  defaultLocationRequired?: boolean | null;

  @ApiPropertyOptional({ description: '归档等待天数(0..365)', type: Number })
  @OmittableOnly()
  @IsInt()
  archiveWaitingDays?: number;

  @ApiPropertyOptional({
    description: '报名表自定义字段 schema(Json;Q-A13 不做嵌套校验)',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  registrationSchema?: Record<string, unknown>;

  @ApiPropertyOptional(ACTIVITY_MARKDOWN_SCHEMA)
  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: '经度(WGS84;Decimal(10,7);数字入参,后端规范化)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLongitude?: number;

  @ApiPropertyOptional({
    description: '纬度(WGS84;Decimal(10,7);数字入参,后端规范化)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLatitude?: number;
}

// ============ 入参:Update ============

// PATCH 语义:全字段 optional;**绝对禁止** statusCode / publishedBy / publishedAt /
//   cancelledBy / cancelledAt / cancelReason(forbidNonWhitelisted 兜底)。
// Q-A12:cancelled Activity 由 service 层拒绝修改。
// ============ P2-14 刀 A:设 / 清封面与图集(Admin 面)============
//
// 为什么是**独立端点**而不是 create/update 上的一个字段:附件必须已经属于本活动
// (`ownerType='activity'` 且 `ownerId=<本活动 id>`),而**创建活动那一刻活动还不存在**,
// 附件不可能已归属它 —— create 上的封面字段在结构上不可能被正确校验。
// 对照组 `Content` 同理:CreateContentDto / UpdateContentDto 一个 cover 字段都没有,
// 封面只走 `SetContentCoverDto` 的专用端点。本刀照抄这个形状。
//
// 顺序因此是:建活动(draft)→ 用通用附件接口以 ownerType='activity' 上传 → 设封面。

export class SetActivityCoverDto {
  @ApiPropertyOptional({
    format: 'date-time',
    description: '读取活动图片时的活动版本。旧客户端可省略。',
  })
  @OmittableOnly()
  @IsDateString({ strict: true })
  expectedUpdatedAt?: string;

  @ApiProperty({
    description: '封面对应的 activity 附件 id(必须属于本活动);传 null 清空封面',
    nullable: true,
    type: String,
  })
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MinLength(1)
  attachmentId!: string | null;
}

export class SetActivityGalleryDto {
  @ApiPropertyOptional({
    format: 'date-time',
    description: '读取活动图片时的活动版本。旧客户端可省略。',
  })
  @OmittableOnly()
  @IsDateString({ strict: true })
  expectedUpdatedAt?: string;

  @ApiProperty({
    description:
      '图集附件 id 有序数组(每个都必须属于本活动);传 [] 清空图集。顺序即展示顺序,不去重之外不重排',
    type: [String],
  })
  @IsArray()
  // ⚠️ 上限是**新加的**:旧的 galleryImageUrls 既无 ArrayMaxSize 也无每项 MaxLength,
  // 即无界数组 + 无界字符串。20 张是展示用图集的合理上限,超出应当走正文富文本。
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(64, { each: true })
  attachmentIds!: string[];
}

export class UpdateActivityDto {
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: '草稿编辑时读取到的 updatedAt，旧客户端可以省略',
  })
  @OmittableOnly()
  @IsDateString({ strict: true })
  expectedUpdatedAt?: string;

  @ApiPropertyOptional({ description: '活动标题', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title?: string;

  @ApiPropertyOptional({ description: '活动类型字典 code', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  activityTypeCode?: string;

  @ApiPropertyOptional({
    description: '活动分配方式；draft 可直改，published 须经变更审核',
    enum: ['first_come', 'qualification_rank', 'lottery'],
  })
  @OmittableOnly()
  @IsString()
  @IsIn(['first_come', 'qualification_rank', 'lottery'])
  allocationModeCode?: string;

  @ApiPropertyOptional({
    description: '承办组织节点 id(不允许根节点)',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  organizationId?: string;

  @ApiPropertyOptional({ description: '开始时间(ISO 8601)' })
  @IsOptional()
  @IsDateString()
  startAt?: string;

  @ApiPropertyOptional({ description: '结束时间(ISO 8601)' })
  @IsOptional()
  @IsDateString()
  endAt?: string;

  @ApiPropertyOptional({
    description: '更换线下地址须重新选点并完整提交坐标；线上填写参与说明',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  location?: string;

  @ApiPropertyOptional({
    description: '活动形式，默认线下。线上填写参与说明，不使用地图和定位签到。',
    default: false,
  })
  @OmittableOnly()
  @IsBoolean()
  isOnline?: boolean;

  @ApiPropertyOptional({
    description: '具体集合点或位置补充，不能代替地图标准地址。空串清空。',
    maxLength: 2000,
  })
  @OmittableOnly()
  @IsString()
  @MaxLength(2000)
  locationSupplement?: string;

  @ApiPropertyOptional({ description: '短说明', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({
    description: '名额上限(NULL = 不限名额)',
    minimum: 1,
    nullable: true,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity?: number | null;

  @ApiPropertyOptional({ description: '性别限制字典 code', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  genderRequirementCode?: string;

  @RegistrationGrades()
  gradeCodes?: string[];

  @ApiPropertyOptional({
    description: '报名截止时间',
    nullable: true,
    type: String,
    format: 'date-time',
  })
  @IsOptional()
  @IsDateString()
  registrationDeadline?: string | null;

  @ApiPropertyOptional({ description: '报名补充说明', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  registrationNotes?: string;

  @ApiPropertyOptional({ description: '是否公开报名' })
  @IsOptional()
  @IsBoolean()
  isPublicRegistration?: boolean;

  @ApiPropertyOptional({
    description: '是否要求保险(改 true 仅影响其后新报名,快照语义不回溯;保险 T3 E-12)',
  })
  @IsOptional()
  @IsBoolean()
  requiresInsurance?: boolean;

  @ApiPropertyOptional({
    description: '报名方式',
    enum: ['open_apply', 'invitation_only', 'admin_only', 'paused'],
  })
  @OmittableOnly()
  @IsString()
  @IsIn(['open_apply', 'invitation_only', 'admin_only', 'paused'])
  registrationModeCode?: string;

  @ApiPropertyOptional({ description: '可见范围', enum: ACTIVITY_VISIBILITY_CODES })
  @OmittableOnly()
  @IsString()
  @IsIn(ACTIVITY_VISIBILITY_CODES)
  visibilityCode?: string;

  @ApiPropertyOptional({ description: '默认签到半径(米)', nullable: true, type: Number })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt()
  defaultCheckInRadiusMeters?: number | null;

  @ApiPropertyOptional({ description: '默认是否要求定位', nullable: true, type: Boolean })
  @IsOptional()
  @IsBoolean()
  defaultLocationRequired?: boolean | null;

  @ApiPropertyOptional({ description: '归档等待天数(0..365)', type: Number })
  @OmittableOnly()
  @IsInt()
  archiveWaitingDays?: number;

  @ApiPropertyOptional({
    description: '报名表自定义字段 schema',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  registrationSchema?: Record<string, unknown>;

  @ApiPropertyOptional(ACTIVITY_MARKDOWN_SCHEMA)
  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;

  @ApiPropertyOptional({ description: '经度' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLongitude?: number;

  @ApiPropertyOptional({ description: '纬度' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLatitude?: number;
}

// ============ 入参:Cancel ============

// 取消接口 body:仅 cancelReason 可空(运营记录用)。
export class CancelActivityDto {
  @ApiPropertyOptional({ description: '取消原因(可选)', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelReason?: string;
}

// 保留旧客户端字段；发布与保险复核不再依赖它。
export class PublishActivityDto {
  @ApiPropertyOptional({ description: '旧版兼容字段，服务端忽略', deprecated: true })
  @OmittableOnly()
  @IsBoolean()
  requiresInsuranceConfirmed?: boolean;
}

// B7 定向发布沿既有发布确认字段，额外接收不可重复、最多 50 个会员受众标签 code；空数组表示全体有效会员。
// 组织定向(维护者 2026-08-25 拍板)沿同一形状追加 audienceOrganizationIds：省略 / 空数组 = 不按组织收窄；
// 非空 = 该组织**及其全部下级**；两个维度取**交集**（都满足才收到）。
export class PublishActivityWithAudienceTagsDto {
  @ApiPropertyOptional({ description: '旧版兼容字段，服务端忽略', deprecated: true })
  @OmittableOnly()
  @IsBoolean()
  requiresInsuranceConfirmed?: boolean;

  @ApiProperty({
    description: '会员受众标签 code 集合；空数组表示全部有效会员',
    type: [String],
    maxItems: 50,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(64, { each: true })
  audienceTagCodes!: string[];

  @ApiPropertyOptional({
    description:
      '组织定向：目标组织 id 集合，**自动包含其全部下级组织**；省略或空数组表示不按组织收窄。' +
      '与 audienceTagCodes 取交集：两个条件都满足的会员才收到通知',
    type: [String],
    maxItems: 50,
    uniqueItems: true,
  })
  @OmittableOnly()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(8, { each: true })
  @MaxLength(64, { each: true })
  audienceOrganizationIds?: string[];
}

// ============ 列表 query ============

// 分页 + 多字段过滤;USER 角色 service 层强制忽略 statusCode(Q-A7)。
export class ListActivitiesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: '按活动状态过滤(USER 角色 service 层忽略)', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  statusCode?: string;

  @ApiPropertyOptional({ description: '按活动类型字典 code 过滤', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  activityTypeCode?: string;

  @ApiPropertyOptional({ description: '按承办组织节点 id 过滤', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizationId?: string;

  @ApiPropertyOptional({ description: '按是否公开报名过滤' })
  @IsOptional()
  @IsBoolean()
  isPublicRegistration?: boolean;

  // F1/A6(路线图 §4;D1/D6/D7 拍板):新增可选 q(模糊命中 title)/ dateFrom+dateTo
  // (按 startAt 区间)/ includeDescendants(配合 organizationId 展开后代)/ includeStats
  // (默认 false;true 时附带 registrationCount,批量聚合禁 N+1)。
  @ApiPropertyOptional({
    description: '模糊搜索(命中 title;contains + insensitive)',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ description: '按 startAt 区间过滤(起,ISO8601,含边界)' })
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional({ description: '按 startAt 区间过滤(止,ISO8601,含边界)' })
  @IsOptional()
  @IsDateString()
  dateTo?: string;

  @ApiPropertyOptional({
    description: '配合 organizationId:是否展开其全部后代组织(默认 false)',
    default: false,
  })
  @IsOptional()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  includeDescendants?: boolean;

  @ApiPropertyOptional({
    description: '是否附带每行统计(registrationCount;默认 false)',
    default: false,
  })
  @IsOptional()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  includeStats?: boolean;

  // 归档默认不显示(维护者 2026-08-25 拍板②:「默认不显示,可勾『显示已归档』看到」)。
  // ⚠️ 只在**不传 statusCode** 时起作用:显式 `statusCode=archived` 是「我就要看已归档」,
  //    不需要再勾一次;USER 角色恒被 Q-A7 白名单挡住,与本参数无关。
  @ApiPropertyOptional({
    description: '是否把已归档活动一并列出(默认 false;仅在未传 statusCode 时生效)',
    default: false,
  })
  // @OmittableOnly 而非 @IsOptional:本字段**只是可省略**,不接受显式 null
  // (显式 null 会跳过 @IsBoolean 直穿契约层;规则 srvf/no-nullable-is-optional)。
  @OmittableOnly()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  includeArchived?: boolean;

  @ApiPropertyOptional({ description: '仅列出当前登录队员发起的活动', default: false })
  @OmittableOnly()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  initiatedByMe?: boolean;
}

// ============ F1/A6 选择器(路线图 §4;D2/D3 拍板)============

export class ActivityOptionsQueryDto {
  @ApiPropertyOptional({ description: '模糊搜索(命中 title)', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ description: '按活动状态过滤', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  statusCode?: string;

  @ApiPropertyOptional({ description: '按承办组织节点 id 过滤', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizationId?: string;

  @ApiPropertyOptional({
    description: '配合 organizationId:是否展开其全部后代组织(默认 false)',
    default: false,
  })
  @OmittableOnly()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  includeDescendants?: boolean;

  @ApiPropertyOptional({ description: '结果条数上限(默认 20,上限 100)', minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  // 与 ListActivitiesQueryDto.includeArchived 同语义(选择器同样默认不列已归档)。
  @ApiPropertyOptional({
    description: '是否把已归档活动一并列出(默认 false;仅在未传 statusCode 时生效)',
    default: false,
  })
  // @OmittableOnly 而非 @IsOptional:本字段**只是可省略**,不接受显式 null
  // (显式 null 会跳过 @IsBoolean 直穿契约层;规则 srvf/no-nullable-is-optional)。
  @OmittableOnly()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  includeArchived?: boolean;

  @ApiPropertyOptional({ description: '仅列出当前登录队员发起的活动', default: false })
  @OmittableOnly()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  initiatedByMe?: boolean;
}

export class ActivityOptionItemDto {
  @ApiProperty({ description: '主键(cuid)' })
  id!: string;

  @ApiProperty({ description: '展示标签(= title)' })
  label!: string;

  @ApiProperty({ description: '开始时间' })
  startAt!: Date;

  @ApiProperty({ description: '活动状态字典 code' })
  statusCode!: string;
}

export class ActivityOptionsResponseDto {
  @ApiProperty({
    description: '结果列表(不分页,受 limit 截断)',
    type: () => [ActivityOptionItemDto],
  })
  items!: ActivityOptionItemDto[];
}
