import {
  ACTIVITY_VISIBILITY_CODES,
  type ActivityVisibilityCode,
} from '../../activity-visibility-codes';
import { ACTIVITY_MARKDOWN_SCHEMA, type ActivityMarkdown } from '../../activity-markdown';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ACTIVITY_PHASE_VALUES, type ActivityPhase } from '../../activity-phase';
import { AppRegistrationFormDto } from './app-registration-form.dto';
import { AppActivityQualificationDto } from './app-activity-qualification.dto';

export class AppActivityDetailSessionPositionDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  attendanceRoleCode!: string;

  @ApiPropertyOptional({ nullable: true })
  capacity!: number | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    nullable: true,
    description: '本场次岗位当前的余量；null 表示岗位未设上限，省略表示未读到有效余量',
  })
  remainingCapacity?: number | null;

  @ApiPropertyOptional({ nullable: true })
  startAt!: Date | null;

  @ApiPropertyOptional({ nullable: true })
  endAt!: Date | null;

  @ApiPropertyOptional({ nullable: true })
  genderRequirementCode!: string | null;

  @ApiPropertyOptional({ nullable: true })
  description!: string | null;

  @ApiPropertyOptional({ nullable: true })
  equipmentNotes!: string | null;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty({ type: () => AppActivityQualificationDto })
  qualification!: AppActivityQualificationDto;
}

export class AppActivityDetailSessionDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  startAt!: Date;

  @ApiProperty()
  endAt!: Date;

  @ApiProperty()
  locationText!: string;

  @ApiProperty({ description: '具体集合点或位置补充', type: String, nullable: true })
  locationSupplement!: string | null;

  @ApiProperty({ description: '本场次签到签退是否需要队员主动提供定位' })
  locationRequired!: boolean;

  @ApiPropertyOptional({ nullable: true })
  capacity!: number | null;

  @ApiProperty({ type: () => [AppActivityDetailSessionPositionDto] })
  positions!: AppActivityDetailSessionPositionDto[];

  @ApiProperty({ type: () => AppActivityQualificationDto })
  qualification!: AppActivityQualificationDto;
}

export class AppRegistrationInsuranceEligibilityDto {
  @ApiProperty({ description: '活动是否要求保险' })
  required!: boolean;

  @ApiProperty({ description: '当前队员是否满足此活动的保险条件，提交时重新核验' })
  eligible!: boolean;
}

export class AppActivityDetailInvitationDto {
  @ApiProperty({ description: '调用者自己的邀请 id' })
  invitationId!: string;

  @ApiProperty({ description: '邀请范围', enum: ['activity', 'session', 'position'] })
  scope!: 'activity' | 'session' | 'position';

  @ApiProperty({
    type: String,
    nullable: true,
    description: '本人邀请指定的场次 id，活动级为 null',
  })
  sessionId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '本人邀请指定的岗位 id，无指定岗位为 null',
  })
  positionId!: string | null;

  @ApiProperty({
    description: '邀请状态',
    enum: ['pending', 'accepted', 'declined', 'revoked', 'expired'],
  })
  status!: string;

  @ApiProperty({ description: '过期时间' })
  expiresAt!: Date;
}

// Phase 2 P2-4b App /api/app/v1/activities/:id 详情出参。
// 原 v0.1 13 字段；2026-07-15 additive 增 phase / genderRequirementCode /
// requiresInsurance / passCount；P1-28 再纯加法追加调用者自己的 myInvitations。
// **严禁**继承 / Pick / Omit / Mapped Types Admin DTO(沿 Phase 0.7 §2.2 +
// 评审稿 §5.4)。物理隔离于 src/modules/activities/dto/app/。
//
// 排除字段(沿 §5.2 v0.1 锁定,App 详情端永不返):
//   - registrationSchema / galleryImageUrls / content
//   - locationLongitude / locationLatitude / updatedAt
//   - organizationId / isPublicRegistration
//   - deletedAt / publishedBy / publishedAt / cancelledBy / cancelledAt / cancelReason
//
// 详情 vs 列表:在原 List 11 项基础上追加 description / registrationNotes，
// 再 additive 追加上述 4 字段。
// statusCode 由 service where 子句锁定 `published`,字段保留便于前端泛化。
export class AppActivityDetailDto {
  @ApiProperty({
    description: '活动范围：全队可见、仅本部门可见、仅受邀人可见',
    enum: ACTIVITY_VISIBILITY_CODES,
  })
  visibilityCode!: ActivityVisibilityCode;
  @ApiProperty({ description: '活动主键(cuid)', example: 'cl9z3a8b00000abcd1234efgh' })
  id!: string;

  @ApiProperty({ description: '活动标题', example: '梧桐山轮值演练' })
  title!: string;

  @ApiPropertyOptional({
    description: '活动描述 / 摘要(纯文本;富正文 content 字段不返)',
    nullable: true,
  })
  description!: string | null;

  @ApiPropertyOptional({ ...ACTIVITY_MARKDOWN_SCHEMA, nullable: true })
  content?: ActivityMarkdown | null;

  @ApiProperty({
    description: '活动类型字典 code(typeCode=activity_type)',
    example: 'training',
  })
  activityTypeCode!: string;

  @ApiProperty({
    description: '活动分配方式',
    enum: ['first_come', 'qualification_rank', 'lottery'],
  })
  allocationMode!: string;

  @ApiProperty({
    description: '活动状态字典 code(App 视角恒为 published;字段保留便于前端泛化)',
    example: 'published',
  })
  statusCode!: string;

  @ApiProperty({
    description: '按当前时间派生的阶段(upcoming / ongoing / ended)',
    enum: ACTIVITY_PHASE_VALUES,
  })
  phase!: ActivityPhase;

  @ApiProperty({ description: '开始时间(ISO 8601)' })
  startAt!: Date;

  @ApiProperty({ description: '结束时间(ISO 8601)' })
  endAt!: Date;

  @ApiProperty({
    description: '线下显示地图标准地址，线上显示参与说明；历史记录保留原地点',
    example: '梧桐山东门',
  })
  location!: string;

  @ApiProperty({ description: '是否线上活动' })
  isOnline!: boolean;

  @ApiProperty({ description: '具体集合点或位置补充', type: String, nullable: true })
  locationSupplement!: string | null;

  @ApiPropertyOptional({
    description: '名额上限(NULL = 不限名额)',
    nullable: true,
    example: 30,
  })
  capacity!: number | null;

  @ApiPropertyOptional({
    description: '报名截止时间(ISO 8601;NULL = 不限)',
    nullable: true,
  })
  registrationDeadline!: Date | null;

  @ApiPropertyOptional({
    description: '报名须知 / 注意事项(自由文本)',
    nullable: true,
  })
  registrationNotes!: string | null;

  @ApiPropertyOptional({
    description: '性别限制字典 code(typeCode=gender_requirement;NULL = 无限制)',
    nullable: true,
    type: String,
  })
  genderRequirementCode!: string | null;

  @ApiProperty({ description: '是否要求保险' })
  requiresInsurance!: boolean;

  @ApiProperty({ description: '已审核通过报名数(statusCode=pass,未软删)' })
  passCount!: number;

  @ApiPropertyOptional({
    description: '封面图片 URL(裸 URL 字符串,非 signed URL)',
    nullable: true,
  })
  coverImageUrl!: string | null;

  @ApiProperty({ description: '创建时间' })
  createdAt!: Date;

  @ApiPropertyOptional({
    description: '报名方式 code；旧活动未解析时为 NULL',
    nullable: true,
  })
  registrationMode!: string | null;

  @ApiProperty({ description: '当前活动允许公开报名；提交时仍重新校验本人资格与名额' })
  publicRegistrationOpen!: boolean;

  @ApiPropertyOptional({
    description: '当前 active 报名表版本；无自定义报名表时为 NULL',
    nullable: true,
    type: Number,
  })
  formVersion!: number | null;

  @ApiPropertyOptional({
    description: '当前 active 报名表的安全完整定义；无自定义报名表时为 NULL',
    nullable: true,
    type: () => AppRegistrationFormDto,
  })
  registrationForm!: AppRegistrationFormDto | null;

  @ApiProperty({
    description: '调用者自己的邀请安全摘要；不返回任何他人的邀请或拒绝原因',
    type: () => [AppActivityDetailInvitationDto],
  })
  myInvitations!: AppActivityDetailInvitationDto[];

  @ApiProperty({ type: () => AppActivityQualificationDto })
  qualification!: AppActivityQualificationDto;

  @ApiProperty({
    description: '活动场次与其岗位的安全投影；不返回定位坐标、负责人或资格规则内部字段',
    type: () => [AppActivityDetailSessionDto],
  })
  sessions!: AppActivityDetailSessionDto[];
}
