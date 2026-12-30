import { AppActivityQualificationRulesDto } from './app-activity-qualification-rules.dto';
import { AppManagedActivityParamsDto } from './app-managed-activity-params.dto';
import {
  AppManagedActivitySessionDto,
  AppManagedActivitySessionPositionDto,
} from './app-managed-activity-draft.dto';
import { AppManagedRegistrationFormDto } from './app-registration-form.dto';
import { RegistrationGrades } from '../registration-grades.decorator';
import {
  ACTIVITY_VISIBILITY_CODES,
  DEFAULT_ACTIVITY_VISIBILITY,
} from '../../activity-visibility-codes';
import { ACTIVITY_MARKDOWN_SCHEMA } from '../../activity-markdown';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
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
  ValidateNested,
} from 'class-validator';
import { OmittableOnly } from '../../../../common/decorators/omittable-only.decorator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

// query string 的布尔:`class-transformer` 的 @Type(() => Boolean) 会用 `Boolean(value)`,
// 任何非空字符串(含 'false')都变 true。故显式判等 —— 与 activities.dto.ts /
// members.dto.ts 的同名 helper 逐字同形(本仓约定:DTO 文件各自内联,不抽公共 util)。
const parseQueryBoolean = ({ value }: { value: unknown }): unknown =>
  value === true || value === 'true' ? true : value === false || value === 'false' ? false : value;

export { AppManagedActivityParamsDto };

export class AppManagedActivityDetailQueryDto {
  @ApiPropertyOptional({
    type: Boolean,
    description: '请求本人初次送审的同版核对资料；不可用时不返回该资料',
  })
  @OmittableOnly()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  includeInitialDraftConfirmation?: boolean;
}

// ============ P2-14 刀 A:设 / 清封面与图集(App 面)============
//
// 与 Admin 面 `SetActivityCoverDto` / `SetActivityGalleryDto` 同形,按本模块既有的
// 「Admin DTO 在 activities.dto.ts / App DTO 在 dto/app/」隔离约定各留一份
// (Create / Update 本来就是这么两份)。**校验与落库逻辑只有一份**,
// 两个 controller 都委托同一个 ActivityCoverService。
//
// 为什么封面不在 create/update 里:附件必须已归属本活动,而创建那一刻活动还不存在。
// 详见 activities.dto.ts 同名 DTO 上的注释。

export class SetAppManagedActivityCoverDto {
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

export class SetAppManagedActivityGalleryDto {
  @ApiPropertyOptional({
    format: 'date-time',
    description: '读取活动图片时的活动版本。旧客户端可省略。',
  })
  @OmittableOnly()
  @IsDateString({ strict: true })
  expectedUpdatedAt?: string;

  @ApiProperty({
    description: '图集附件 id 有序数组(每个都必须属于本活动);传 [] 清空图集',
    type: [String],
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(64, { each: true })
  attachmentIds!: string[];
}

export class AppManagedActivityPositionParamsDto extends AppManagedActivityParamsDto {
  @ApiProperty({ description: 'ActivityPosition.id', minLength: 8, maxLength: 64 })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  activityPositionId!: string;
}

export class AppManagedActivityAssignmentParamsDto extends AppManagedActivityParamsDto {
  @ApiProperty({ description: 'ActivityResponsibilityAssignment.id', minLength: 8, maxLength: 64 })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  assignmentId!: string;
}

export class AppManagedActivitiesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: '活动状态过滤',
    enum: ['draft', 'published', 'cancelled', 'completed', 'archived'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['draft', 'published', 'cancelled', 'completed', 'archived'])
  statusCode?: string;

  // 归档默认不显示(维护者 2026-08-25 拍板②:「默认不显示,可勾『显示已归档』看到」)。
  // 这个勾选框就长在本列表(App 我发起 / 我负责的活动 = AC-004 的负责人工作台)上。
  // ⚠️ 只在未传 statusCode 时生效;`statusCode=archived` 是「只看已归档」的独立视图。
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
}

export class AppActivityInitiationOrganizationOptionDto {
  @ApiProperty()
  organizationId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  pathLabel!: string;

  @ApiProperty({ enum: ['membership', 'cross-org-grant'] })
  source!: 'membership' | 'cross-org-grant';

  @ApiPropertyOptional({
    enum: ['PRIMARY', 'SECONDARY', 'TEMPORARY', 'SUPPORT'],
    nullable: true,
  })
  membershipType!: 'PRIMARY' | 'SECONDARY' | 'TEMPORARY' | 'SUPPORT' | null;
}

export class AppManagedDraftCreationReceiptQueryDto {
  @ApiProperty({ minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  operationKey!: string;
}

export class AppManagedDraftCreationReceiptDto {
  @ApiProperty()
  activityId!: string;
}

// App 入参物理隔离；禁止从 Admin DTO 派生。薄壳再显式重组成内部 DTO。
export class CreateAppManagedActivityDto {
  @ApiPropertyOptional({
    minLength: 8,
    maxLength: 128,
    description: '普通草稿创建操作标识；同账号同键同请求返回第一次创建的活动',
  })
  @OmittableOnly()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  operationKey?: string;

  @ApiProperty({ maxLength: 100 })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title!: string;

  @ApiProperty({ maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  activityTypeCode!: string;

  @ApiProperty({
    description: '活动分配方式(必填；物理独立于 Admin DTO)',
    enum: ['first_come', 'qualification_rank', 'lottery'],
  })
  @IsString()
  @IsIn(['first_come', 'qualification_rank', 'lottery'])
  allocationModeCode!: string;

  @ApiProperty({ maxLength: 64 })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  organizationId!: string;

  @ApiPropertyOptional({
    enum: ['open_apply', 'invitation_only', 'admin_only', 'paused'],
    description: '未传时兼容既有 App 草稿调用并收敛为 open_apply',
  })
  @OmittableOnly()
  @IsString()
  @IsIn(['open_apply', 'invitation_only', 'admin_only', 'paused'])
  registrationModeCode?: string;

  @ApiPropertyOptional({
    enum: ACTIVITY_VISIBILITY_CODES,
    default: DEFAULT_ACTIVITY_VISIBILITY,
    description: '默认全队可见；department 仅本部门可见，invitation 仅受邀人可见',
  })
  @OmittableOnly()
  @IsString()
  @IsIn(ACTIVITY_VISIBILITY_CODES)
  visibilityCode?: string;

  @ApiPropertyOptional({
    description: '活动默认是否要求定位；未传时以 false 落库，兼容既有草稿调用',
  })
  @OmittableOnly()
  @IsBoolean()
  defaultLocationRequired?: boolean;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt()
  defaultCheckInRadiusMeters?: number | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 365, type: Number })
  @OmittableOnly()
  @IsInt()
  archiveWaitingDays?: number;

  @ApiProperty()
  @IsDateString()
  startAt!: string;

  @ApiProperty()
  @IsDateString()
  endAt!: string;

  @ApiProperty({ maxLength: 200 })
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

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ minimum: 1, type: Number, nullable: true })
  @ValidateIf((_, value: unknown) => value !== undefined && value !== null)
  @IsInt()
  @Min(1)
  capacity?: number | null;

  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  genderRequirementCode?: string;

  @RegistrationGrades()
  gradeCodes?: string[];

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @IsDateString()
  registrationDeadline?: string | null;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  registrationNotes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublicRegistration?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  requiresInsurance?: boolean;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  registrationSchema?: Record<string, unknown>;

  @ApiPropertyOptional(ACTIVITY_MARKDOWN_SCHEMA)
  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLongitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLatitude?: number;
}

export class UpdateAppManagedActivityDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title?: string;

  @ApiPropertyOptional({ maxLength: 64 })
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

  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  organizationId?: string;

  @ApiPropertyOptional({ enum: ['open_apply', 'invitation_only', 'admin_only', 'paused'] })
  @OmittableOnly()
  @IsString()
  @IsIn(['open_apply', 'invitation_only', 'admin_only', 'paused'])
  registrationModeCode?: string;

  @ApiPropertyOptional({ enum: ACTIVITY_VISIBILITY_CODES })
  @OmittableOnly()
  @IsString()
  @IsIn(ACTIVITY_VISIBILITY_CODES)
  visibilityCode?: string;

  @ApiPropertyOptional({ type: Boolean })
  @OmittableOnly()
  @IsBoolean()
  defaultLocationRequired?: boolean;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsInt()
  defaultCheckInRadiusMeters?: number | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 365, type: Number })
  @OmittableOnly()
  @IsInt()
  archiveWaitingDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endAt?: string;

  @ApiPropertyOptional({ maxLength: 200 })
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

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ minimum: 1, nullable: true, type: Number })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity?: number | null;

  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  genderRequirementCode?: string;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @IsDateString()
  registrationDeadline?: string | null;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  registrationNotes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublicRegistration?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  requiresInsurance?: boolean;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  registrationSchema?: Record<string, unknown>;

  @ApiPropertyOptional(ACTIVITY_MARKDOWN_SCHEMA)
  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLongitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 7 })
  locationLatitude?: number;
}

export class PatchAppManagedActivityDto extends UpdateAppManagedActivityDto {
  @RegistrationGrades()
  gradeCodes?: string[];

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: '编辑草稿时读取的活动 updatedAt；旧客户端可以省略',
  })
  @OmittableOnly()
  @IsDateString({ strict: true })
  expectedUpdatedAt?: string;
}

export class AppManagedMemberSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  memberNo!: string;

  @ApiProperty({ description: '队员真实姓名', example: '张三' })
  realName!: string;

  @ApiProperty({ description: '队员外号(队内称呼)', nullable: true, type: String })
  nickname!: string | null;

  @ApiProperty({
    description: '统一展示标签 `编号 · 姓名(外号)`;外号为空时不带括号',
    example: 'M-0001 · 张三(老张)',
  })
  label!: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  gradeCode!: string | null;
}

export class AppManagedMyResponsibilityDto {
  @ApiProperty({ enum: ['owner', 'collaborator'] })
  responsibilityType!: string;

  @ApiProperty()
  canManageRegistrations!: boolean;

  @ApiProperty()
  canManageAttendance!: boolean;
}

export class AppManagedPublishReviewSummaryDto {
  @ApiPropertyOptional({ description: '应急草稿仅用于补充呼叫记录，不能提交发布审核。' })
  emergencyDraft?: boolean;

  @ApiPropertyOptional({ nullable: true, type: String })
  latestRequestId!: string | null;

  @ApiPropertyOptional({ enum: ['initial', 'change'], nullable: true })
  requestType!: 'initial' | 'change' | null;

  @ApiPropertyOptional({
    enum: ['pending', 'approved', 'returned', 'withdrawn', 'cancelled'],
    nullable: true,
  })
  status!: 'pending' | 'approved' | 'returned' | 'withdrawn' | 'cancelled' | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  reviewNote!: string | null;

  @ApiProperty()
  canDirectPublish!: boolean;
}

export class AppManagedActivityCountsDto {
  @ApiPropertyOptional({ description: '未删除场次数' })
  sessions?: number;

  @ApiProperty()
  pendingRegistrations!: number;

  @ApiProperty()
  waitlistedRegistrations!: number;
}

export class AppManagedActivityProjectionDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  activityTypeCode!: string;

  @ApiProperty({ enum: ['first_come', 'qualification_rank', 'lottery'] })
  allocationModeCode!: string;

  @ApiProperty()
  organizationId!: string;

  @ApiProperty()
  startAt!: Date;

  @ApiProperty()
  endAt!: Date;

  @ApiProperty()
  location!: string;

  @ApiProperty({ description: '是否线上活动' })
  isOnline!: boolean;

  @ApiProperty({ description: '具体集合点或位置补充', type: String, nullable: true })
  locationSupplement!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  description!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  registrationNotes?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  registrationDeadline?: Date | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  genderRequirementCode?: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  locationLongitude?: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  locationLatitude?: number | null;

  @ApiPropertyOptional({ ...ACTIVITY_MARKDOWN_SCHEMA, nullable: true })
  content?: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  contentImageUrls?: Record<string, string>;

  @ApiPropertyOptional({ nullable: true, type: Number })
  capacity!: number | null;

  @ApiProperty()
  statusCode!: string;

  @ApiProperty()
  workflowRevision!: number;

  @ApiProperty()
  requiresInsurance!: boolean;

  @ApiProperty()
  isPublicRegistration!: boolean;

  @ApiPropertyOptional({
    nullable: true,
    enum: ['open_apply', 'invitation_only', 'admin_only', 'paused'],
  })
  registrationModeCode!: string | null;

  @ApiPropertyOptional({ nullable: true, enum: ACTIVITY_VISIBILITY_CODES })
  visibilityCode!: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  defaultCheckInRadiusMeters!: number | null;

  @ApiPropertyOptional({ nullable: true, type: Boolean })
  defaultLocationRequired!: boolean | null;

  @ApiProperty()
  archiveWaitingDays!: number;

  // ============ P2-14 刀 A(纯加法)============
  // 改造前 managed 面**能写封面却读不回来**(可写 DTO 有 coverImageUrl,详情投影没有)。
  // 既然设封面 / 设图集端点返回本 DTO,不补上这两个只读字段,调用方看不到自己刚设的东西。
  // 值是**现签的短时效 URL**,不是存储 key。
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '封面签名 URL(由 coverImageKey 现签;未设或附件已过期 / 已删则为 null)',
  })
  coverImageUrl!: string | null;

  @ApiProperty({
    type: [String],
    description: '图集签名 URL 有序数组(签不出来的项已剔除;未设为空数组)',
  })
  galleryImageUrls!: string[];

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}

export class AppManagedActivityClosureDto {
  @ApiProperty({
    description: '活动阶段。封场、认定与审核进度以结算工作台为准。',
    enum: ['draft', 'publish-review-pending', 'published', 'cancelled', 'closed', 'archived'],
  })
  status!: 'draft' | 'publish-review-pending' | 'published' | 'cancelled' | 'closed' | 'archived';

  @ApiPropertyOptional({ nullable: true, type: String })
  nextAction!: string | null;
}

export class ActivityTemplateResolutionResponseDto {
  @ApiProperty({ nullable: true, type: String })
  templateVersionId!: string | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: '活动级最终解析值及 template/activity/system-default 来源',
  })
  activity!: Record<string, unknown>;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description:
      '场次及岗位的最终解析值与来源；每个 resolution.source 仅为 template、activity 或 system-default',
  })
  sessions!: Array<Record<string, unknown>>;
}

export class AppInitialDraftConfirmationDto {
  @ApiProperty({ type: ActivityTemplateResolutionResponseDto })
  templateResolution!: ActivityTemplateResolutionResponseDto;
  @ApiProperty({ type: AppActivityQualificationRulesDto })
  qualificationRules!: AppActivityQualificationRulesDto;
  @ApiProperty({
    description: '与本次响应配对，送审时作为 expectedInitialDraftHash 原样传入',
    pattern: '^[0-9a-f]{64}$',
  })
  hash!: string;
  @ApiProperty({ type: [AppManagedActivitySessionDto] })
  sessions!: AppManagedActivitySessionDto[];
  @ApiProperty({ type: [AppManagedActivitySessionPositionDto] })
  positions!: AppManagedActivitySessionPositionDto[];
  @ApiProperty({ type: AppManagedRegistrationFormDto, nullable: true })
  registrationForm!: AppManagedRegistrationFormDto | null;
}

export class AppManagedActivityDetailDto {
  @ApiPropertyOptional({
    type: AppInitialDraftConfirmationDto,
    description:
      '仅本人可核对的初发草稿。使用本次活动详情和这里的全部场次、岗位、报名表、资格规则及模板解析结果，不与其他分页或缓存拼接。',
  })
  initialDraftConfirmation?: AppInitialDraftConfirmationDto;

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
    description:
      '仅本人发起的草稿返回。模板、直接单场、自主编排分别进入对应编辑页，不授予编辑权限。',
    enum: ['template', 'direct', 'managed'],
  })
  draftCreationMode?: 'template' | 'direct' | 'managed';

  @ApiProperty({ type: AppManagedActivityProjectionDto })
  activity!: AppManagedActivityProjectionDto;

  @ApiProperty({ description: '当前用户能否读取该活动的报名列表，仅供页面决定是否请求' })
  canReadRegistrations!: boolean;
  @ApiPropertyOptional({ description: '可选择队员并现场补录。结束后仍可补录，封场和送审后关闭。' })
  canAddOnsiteParticipation?: boolean;

  @ApiProperty({ description: '当前用户能否读取该活动的收尾工作台，仅供页面决定是否请求' })
  canReadEndingWorkbench!: boolean;

  @ApiPropertyOptional({ description: '该草稿是否已达长期未编辑归档条件' })
  staleDraft?: boolean;

  @ApiPropertyOptional({
    description: '本活动负责人可见的结算归档条件，按当前生效关账及服务端时间判断',
    enum: ['ready', 'waiting', 'not_closed'],
  })
  settledArchiveReadiness?: 'ready' | 'waiting' | 'not_closed';

  @ApiPropertyOptional({ type: AppManagedMemberSummaryDto, nullable: true })
  initiator!: AppManagedMemberSummaryDto | null;

  @ApiPropertyOptional({ type: AppManagedMemberSummaryDto, nullable: true })
  owner!: AppManagedMemberSummaryDto | null;

  @ApiPropertyOptional({ type: AppManagedMyResponsibilityDto, nullable: true })
  myResponsibility!: AppManagedMyResponsibilityDto | null;

  @ApiProperty({ type: AppManagedPublishReviewSummaryDto })
  publishReview!: AppManagedPublishReviewSummaryDto;

  @ApiProperty({ type: AppManagedActivityCountsDto })
  counts!: AppManagedActivityCountsDto;

  @ApiProperty({ type: AppManagedActivityClosureDto })
  closure!: AppManagedActivityClosureDto;
}

export class AppManagedActivityListItemDto {
  @ApiProperty()
  activityId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  statusCode!: string;

  @ApiProperty()
  startAt!: Date;

  @ApiProperty()
  endAt!: Date;

  @ApiProperty({ enum: ['initiator', 'owner', 'collaborator'] })
  relationship!: 'initiator' | 'owner' | 'collaborator';

  @ApiProperty()
  pendingRegistrations!: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  nextAction!: string | null;

  // AC-004「长期未处理草稿在工作台提示」。后端只给事实位,徽标怎么画是前端的事。
  // 非 draft 恒 false —— 「陈旧」这个概念只对草稿成立。
  @ApiProperty({ description: '是否为长期无人处理的草稿(可归档提示;非草稿恒 false)' })
  staleDraft!: boolean;
}

export class AppCollaboratorOptionDto extends AppManagedMemberSummaryDto {
  @ApiProperty({ enum: ['participant', 'organization-member'] })
  eligibilitySource!: 'participant' | 'organization-member';
}

// AC-030(合同追踪矩阵 E07「本期实现:协作候选人搜索＋page/pageSize分页,取消200人截断」):
// 改造前本端点无搜索、无分页、`take: 200` 硬截 ⇒ 第 201 个候选人在任何入参下都不可达。
//
// ⚠️ `pageSize` 默认 200 / 上限 200 是**刻意偏离** docs/reference/response-pagination-errors.md §4
// 「默认 20 / 上限 100」这两个数值,且只偏离这两个数值:字段名(`page` / `pageSize`)、禁用
// `limit` / `offset` / `cursor`、出参四件套(`items` / `total` / `page` / `pageSize`)全部照守。
// 理由是纯加法约束 —— 改造前不传参恒返回**前 200 条**,若改吃铁律默认值 20,所有不传参的
// 既有调用方会从 200 条掉到 20 条,那是破坏性变更而不是扩面。偏离方向只会「不缩小既有页」。
export class AppCollaboratorOptionsQueryDto {
  @ApiPropertyOptional({
    description: '模糊搜索(跨字段命中 realName + memberNo;trim + contains + case-insensitive)',
    maxLength: 100,
  })
  @OmittableOnly()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: '页码', default: 1, minimum: 1, example: 1 })
  @OmittableOnly()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({
    description: '每页数量(默认 200 = 改造前的硬截条数,保证不传参时行为不变)',
    default: 200,
    minimum: 1,
    maximum: 200,
    example: 200,
  })
  @OmittableOnly()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize: number = 200;
}

export class AppCollaboratorOptionsResponseDto {
  @ApiProperty({ type: [AppCollaboratorOptionDto] })
  items!: AppCollaboratorOptionDto[];

  @ApiProperty({ description: '当前 q 过滤下的候选总数(不受 page / pageSize 影响)', example: 0 })
  total!: number;

  @ApiProperty({ description: '当前页码', example: 1 })
  page!: number;

  @ApiProperty({ description: '每页数量', example: 200 })
  pageSize!: number;
}

export class CreateAppManagedActivityPositionDto {
  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  name!: string;

  @ApiProperty({ minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  attendanceRoleCode!: string;

  @ApiPropertyOptional({ nullable: true, minimum: 1, type: 'integer' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsDateString()
  startAt?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsDateString()
  endAt?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 64, type: String })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  genderRequirementCode?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500, type: String })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({ type: 'integer', default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sortOrder?: number;
}

export class AppActivityChangePositionDto extends CreateAppManagedActivityPositionDto {
  @ApiPropertyOptional({
    description: '现有岗位 ID；与 clientRef 二选一',
    minLength: 8,
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  activityPositionId?: string;

  @ApiPropertyOptional({
    description: '新岗位的请求内稳定引用；与 activityPositionId 二选一',
    minLength: 1,
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  clientRef?: string;
}

export class AppSubmitActivityChangeReviewDto {
  @ApiProperty({ type: UpdateAppManagedActivityDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateAppManagedActivityDto)
  activity!: UpdateAppManagedActivityDto;

  @ApiPropertyOptional({
    description: '完整岗位 proposal；省略表示保持现有岗位不变，缺失现有 ID 表示软删除',
    type: [AppActivityChangePositionDto],
  })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => AppActivityChangePositionDto)
  positions?: AppActivityChangePositionDto[];
}

export class UpdateAppManagedActivityPositionDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  name?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  attendanceRoleCode?: string;

  @ApiPropertyOptional({ nullable: true, minimum: 1, type: 'integer' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsDateString()
  startAt?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsDateString()
  endAt?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 64, type: String })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  genderRequirementCode?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500, type: String })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({ type: 'integer' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sortOrder?: number;
}

export class AppManagedActivityPositionDto {
  @ApiProperty()
  activityPositionId!: string;

  @ApiProperty()
  activityId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  attendanceRoleCode!: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  capacity!: number | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  startAt!: Date | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  endAt!: Date | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  genderRequirementCode!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  description!: string | null;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}

export class CreateAppManagedCollaboratorDto {
  @ApiProperty()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  memberId!: string;

  @ApiProperty()
  @IsBoolean()
  canManageRegistrations!: boolean;

  @ApiProperty()
  @IsBoolean()
  canManageAttendance!: boolean;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class TransferAppManagedActivityOwnerDto {
  @ApiProperty()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  newOwnerMemberId!: string;

  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @ApiProperty()
  @IsBoolean()
  retainPreviousOwnerAsCollaborator!: boolean;
}

// App 入参独立定义，不从 Admin DTO 派生。
export class TransferAppManagedActivityInitiatorDto {
  @ApiProperty()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  newInitiatorMemberId!: string;

  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

export class AppManagedResponsibilityAssignmentDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  activityId!: string;

  @ApiProperty()
  memberId!: string;

  @ApiProperty({ enum: ['owner', 'collaborator'] })
  responsibilityType!: string;

  @ApiProperty()
  canManageRegistrations!: boolean;

  @ApiProperty()
  canManageAttendance!: boolean;

  @ApiProperty({ enum: ['active', 'ended', 'revoked'] })
  status!: string;

  @ApiProperty()
  startedAt!: Date;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  endedAt!: Date | null;

  @ApiProperty()
  assignedByUserId!: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  endedByUserId!: string | null;

  @ApiProperty()
  source!: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  reason!: string | null;

  @ApiProperty({ type: AppManagedMemberSummaryDto })
  member!: AppManagedMemberSummaryDto;
}

export class AppManagedResponsibilitiesDto {
  @ApiProperty()
  activityId!: string;

  @ApiPropertyOptional({ type: AppManagedMemberSummaryDto, nullable: true })
  initiator!: AppManagedMemberSummaryDto | null;

  @ApiPropertyOptional({ type: AppManagedResponsibilityAssignmentDto, nullable: true })
  owner!: AppManagedResponsibilityAssignmentDto | null;

  @ApiProperty({ type: [AppManagedResponsibilityAssignmentDto] })
  collaborators!: AppManagedResponsibilityAssignmentDto[];

  @ApiProperty()
  legacyUnassigned!: boolean;
}
