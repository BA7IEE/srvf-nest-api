import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  DictItemStatus,
  MemberOfficialPortraitSource,
  MemberOfficialPortraitStatus,
  MemberStatus,
  Role,
  UserStatus,
} from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsUUID,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { OmittableOnly } from '../../common/decorators/omittable-only.decorator';
import { MAINLAND_PHONE_PATTERN } from '../sms/sms.constants';

// query boolean 从 GET query string 解析:原始值是字符串 'true'/'false',@Type(() => Boolean)
// 会用 `Boolean(value)` 转换 —— 任何非空字符串(含 'false')都会变 true,是已知陷阱,
// 故显式判等而非用 @Type。
const parseQueryBoolean = ({ value }: { value: unknown }): unknown =>
  value === true || value === 'true' ? true : value === false || value === 'false' ? false : value;

// V2 第一阶段 members 模块 DTO 集合。
// 出参显式列字段(永不含 deletedAt 软删内部状态);入参严格白名单 + class-validator,
// 配合 forbidNonWhitelisted 兜底。详见 docs/archive/v2-api-contract.md §4 / docs/archive/v2-data-model.md §5。
//
// **绝对禁止任何敏感字段**:身份证 / 紧急联系人 / 医疗 / 出生日期 / 住址 / 性别 /
// 联系方式 / 第三方账号 / 凭证(全部延后到 V2.x member_profiles)。
// **绝对禁止改 memberNo**:UpdateMemberDto 不含 memberNo 字段(memberNo 是稳定身份标识)。

// ============ 出参 ============

export class MemberResponseDto {
  @ApiProperty({
    description: '主键(cuid;独立,不复用 users.id)',
    example: 'cl9z3a8b00000abcd1234efgh',
  })
  id!: string;

  @ApiProperty({
    description: '队员业务唯一编号(全局唯一,包含软删不复用;非敏感、高价值业务标识)',
    example: 'M-0001',
  })
  memberNo!: string;

  @ApiProperty({ description: '真实姓名(日常身份事实源)', example: '张三' })
  realName!: string;

  @ApiPropertyOptional({
    description: '外号 / 队内称呼(可空;**不是**身份键,重名重外号都正常并存)',
    nullable: true,
    example: '老张',
  })
  nickname!: string | null;

  @ApiProperty({
    description: '统一展示标签 `编号 · 姓名(外号)`;外号为空时不带括号。由后端拼装,前端直接渲染',
    example: 'M-0001 · 张三(老张)',
  })
  label!: string;

  @ApiProperty({
    description: '发号日(该 memberNo 生效日期;ISO 8601,已按北京日历日归一到 UTC 午夜)',
    example: '2020-01-15T00:00:00.000Z',
  })
  memberSinceDate!: Date;

  @ApiProperty({ description: '来源字典 code(字典 join_source)', example: 'recruitment' })
  memberOriginCode!: string;

  @ApiPropertyOptional({
    description: '等级字典 code(隐含 type code = member_grade)',
    nullable: true,
  })
  gradeCode!: string | null;

  @ApiProperty({ description: '在队 / 离队状态', enum: MemberStatus })
  status!: MemberStatus;

  @ApiProperty({
    description:
      '是否已开通登录账号(队员账号闭环 v1;存在关联 User 即 true,含已禁用/软删的绑定 —— 不代表当前可登录,仅表示该 memberId 槽位已被占用)',
  })
  hasAccount!: boolean;

  @ApiPropertyOptional({
    description: '关联账号状态(无关联为 null;队员账号闭环 v1)',
    enum: UserStatus,
    nullable: true,
  })
  accountStatus!: UserStatus | null;

  @ApiPropertyOptional({
    description: '关联账号 id(无关联为 null;队员账号闭环 v1)',
    nullable: true,
  })
  userId!: string | null;

  @ApiProperty({ description: '创建时间' })
  createdAt!: Date;

  @ApiProperty({ description: '更新时间' })
  updatedAt!: Date;

  @ApiProperty({
    description:
      '当前生效标准照的版本 id;无则 null。**这里不返图片 URL** —— 图走 GET :id/official-portrait(短 TTL 签名 URL)',
    nullable: true,
    type: String,
  })
  officialPortraitId!: string | null;

  @ApiProperty({ description: '是否有当前生效的标准照(等价于 officialPortraitId !== null)' })
  hasOfficialPortrait!: boolean;
}

export class MemberAudienceTagDto {
  @ApiProperty({ description: '受众标签字典 code' })
  code!: string;

  @ApiProperty({ description: '受众标签显示名' })
  label!: string;

  @ApiProperty({ description: '标签当前状态', enum: DictItemStatus })
  status!: DictItemStatus;

  @ApiProperty({ description: '标签排序值' })
  sortOrder!: number;
}

export class MemberAudienceTagsResponseDto {
  @ApiProperty({ description: '会员 id' })
  memberId!: string;

  @ApiProperty({ type: () => [MemberAudienceTagDto] })
  tags!: MemberAudienceTagDto[];
}

// 全量替换 live 受众标签；空数组表示撤销全部 live 标签，历史记录保留。
export class ReplaceMemberAudienceTagsDto {
  @ApiProperty({
    description: '受众标签 code 全量集合；空数组表示撤销全部标签',
    type: [String],
    maxItems: 50,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  tagCodes!: string[];
}

// 一键离队响应保持既有字段兼容；残留计数现作为锁后不变式探针，正常终态恒为 0。
export class MemberOffboardResponseDto {
  @ApiProperty({
    description: '离队后队员档案(status=INACTIVE;含账号信息)',
    type: MemberResponseDto,
  })
  member!: MemberResponseDto;

  @ApiProperty({ description: '本次是否将队员从 ACTIVE 置为 INACTIVE(已 INACTIVE 则 false)' })
  memberDeactivated!: boolean;

  @ApiProperty({ description: '本次结束(ENDED)的 active 归属条数(全类型;无 active 则 0)' })
  membershipsEnded!: number;

  @ApiProperty({ description: '本次是否停用了关联登录账号(无 linked / 已 DISABLED 则 false)' })
  accountDisabled!: boolean;

  @ApiProperty({ description: '本次撤销的未过期 refresh token 条数' })
  refreshTokensRevoked!: number;

  @ApiPropertyOptional({ description: '关联账号 id(无关联为 null)', nullable: true })
  linkedUserId!: string | null;

  @ApiProperty({
    description: '离队事务提交前残留的 active 任职数(不变式探针;正常为 0)',
  })
  residualActivePositionAssignments!: number;

  @ApiProperty({
    description: '离队事务提交前残留的 active 分管数(不变式探针;正常为 0)',
  })
  residualActiveSupervisions!: number;
}

export class MemberOffboardActivityClosureDto {
  @ApiProperty({
    description: '活动闭环状态；closed 表示历史责任已闭环',
    example: 'published',
  })
  status!: string;
}

export class MemberOffboardActivityImpactItemDto {
  @ApiProperty()
  activityId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  statusCode!: string;

  @ApiProperty({ type: MemberOffboardActivityClosureDto })
  closure!: MemberOffboardActivityClosureDto;

  @ApiProperty({ enum: ['initiator', 'owner', 'collaborator'] })
  responsibilityType!: 'initiator' | 'owner' | 'collaborator';
}

export class MemberOffboardRegistrationImpactItemDto {
  @ApiProperty()
  activityId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  statusCode!: string;

  @ApiProperty({ type: MemberOffboardActivityClosureDto })
  closure!: MemberOffboardActivityClosureDto;

  @ApiProperty()
  registrationId!: string;

  @ApiProperty({ enum: ['pending', 'waitlisted', 'pass'] })
  registrationStatus!: string;

  @ApiProperty({ description: '是否已有签到或考勤记录等真实参与证据' })
  hasParticipationEvidence!: boolean;
}

export class MemberOffboardImpactResponseDto {
  @ApiProperty({ type: [MemberOffboardActivityImpactItemDto] })
  draftInitiatedActivities!: MemberOffboardActivityImpactItemDto[];

  @ApiProperty({ type: [MemberOffboardActivityImpactItemDto] })
  activeOwnerActivities!: MemberOffboardActivityImpactItemDto[];

  @ApiProperty({ type: [MemberOffboardActivityImpactItemDto] })
  activeCollaboratorActivities!: MemberOffboardActivityImpactItemDto[];

  @ApiProperty({ type: [MemberOffboardRegistrationImpactItemDto] })
  futureRegistrations!: MemberOffboardRegistrationImpactItemDto[];

  @ApiProperty({ type: [MemberOffboardRegistrationImpactItemDto] })
  historicalRegistrationsWithEvidence!: MemberOffboardRegistrationImpactItemDto[];

  @ApiProperty()
  canOffboard!: boolean;

  @ApiProperty({
    type: [String],
    enum: [
      'draft-initiator-handoff-required',
      'active-owner-handoff-required',
      'registration-cleanup-required',
    ],
  })
  blockingReasons!: string[];
}

// ============ 入参 ============

// memberNo 校验:DTO 层 @MinLength(1) + @MaxLength(32) + 字符集 [A-Za-z0-9-];
// service 层 trim() 保留原大小写(与 v1 username 的 toLowerCase() 不同 — 编号即身份)。
export class CreateMemberDto {
  @ApiProperty({
    description:
      'memberNo 业务唯一编号(必填;trim 后保存,保留大小写;字母 / 数字 / 连字符;长度 1-32)',
    example: 'M-0001',
    minLength: 1,
    maxLength: 32,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  @Matches(/^[A-Za-z0-9-]+$/, {
    message: 'memberNo 只允许字母 / 数字 / 连字符',
  })
  memberNo!: string;

  @ApiProperty({ description: '真实姓名', maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  realName!: string;

  // 建档时「不传外号」= 没有外号;显式 null 应当 400 而不是被当成没传
  //(`@IsOptional()` 对 null 与 undefined 一视同仁 —— 见 OmittableOnly 注释)。
  @ApiPropertyOptional({ description: '外号 / 队内称呼(可选)', maxLength: 64 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  nickname?: string;

  // 刻意**必填**而不是「不传就取今天」:存量老队员要走 API 脚本一次性录入
  //(维护者 2026-08-20 拍板),那批人的发号日是历史日期。给一个「今天」的隐式默认,
  // 会让脚本漏传时把全队发号日静默盖成导入当天,而且事后无从分辨哪些是真值。
  @ApiProperty({ description: '发号日(ISO 8601;按北京日历日归一)', example: '2020-01-15' })
  @IsDateString({ strict: true })
  memberSinceDate!: string;

  // 同样刻意必填:字典 join_source 当前有 recruitment / manual / import 三条,
  // 「管理员建的」与「历史导入的」是两件不同的事,不该由后端替维护者选一个。
  @ApiProperty({ description: '来源字典 code(字典 join_source)', maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  memberOriginCode!: string;

  @ApiPropertyOptional({
    description: '等级字典 code(可选;若提供必须在 type=member_grade 字典中存在且 ACTIVE)',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  gradeCode?: string;
}

// 仅允许 realName / nickname / gradeCode;**绝对禁止**:
// - memberNo(稳定身份标识,同时是登录识别锚)
// - status(走 PATCH /:id/status)
// - memberSinceDate / memberOriginCode(建档时确定的身份事实,与 memberNo 同性质)
// - id / deletedAt
// - 任何敏感字段(由 forbidNonWhitelisted 兜底拒绝)
//
// ⚠️ 第七轮评审 R7-A-01(2026-08-21)起,上面三个身份事实**有了正式订正路径** ——
// 但它们**仍然进不了本 DTO**。录错时走本文件下方 `CorrectMemberIdentityDto` +
// `POST /api/admin/v1/members/:id/identity-corrections`:独立端点、独立权限码
// `member.correct.identity`、必填订正理由、独立审计事件 `member.identity.correct`。
// 「存在订正入口」与「可以混进日常改资料」是两件事 —— 本清单是后者的边界,
// 不因前者落地而放宽一个字段。
export class UpdateMemberDto {
  // 姓名**不可清空**(队员总得有名字),只是可省略 ⇒ OmittableOnly,显式 null 稳定 400。
  @ApiPropertyOptional({ description: '真实姓名', maxLength: 64 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  realName?: string;

  // 显式 `null` = 清空外号(沿 contribution-rules 的 ValidateIf 范式);
  // 不传 = 不动。两者必须能区分,否则外号一旦填错就再也删不掉。
  @ApiPropertyOptional({
    description: '外号 / 队内称呼;传 null 清空,不传则不改动',
    maxLength: 64,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  nickname?: string | null;

  @ApiPropertyOptional({
    description: '等级字典 code。传 null 清空为非正式级别，省略则保留原级别。',
    type: String,
    maxLength: 64,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  gradeCode?: string | null;
}

export class UpdateMemberStatusDto {
  @ApiProperty({
    description: '目标状态(ACTIVE / INACTIVE)',
    enum: MemberStatus,
    example: MemberStatus.INACTIVE,
  })
  @IsEnum(MemberStatus)
  status!: MemberStatus;
}

// ===== 第七轮评审 R7-A-01:队员身份主档订正入口 =====
//
// 这就是上方 UpdateMemberDto 注释此前预告的「独立的、带审计的更正接口」。
// 起因:存量老队员导入 / 人工建档时把 memberNo、发号日或来源录错,此前**只能直接改库**
// (实测全仓 member delegate 8 处写调用里,这三个字段只出现在 3 处 create,零订正路径)。
//
// 校验口径与建档(`CreateMemberDto`)**逐字同源** —— 一条不松,也一条不加:
// - memberNo:同一条 @MinLength(1) / @MaxLength(32) / @Matches 字符集;
//   service 侧同样 `normalizeMemberNo()` → `assertMemberNoUnique()` → P2002 兜底
// - memberSinceDate:同一个 @IsDateString({ strict: true });service 侧同样 `normalizeDateOnly()` 按北京日历日归一
// - memberOriginCode:同样只有 @IsString() + 长度,**刻意不加字典存在性校验**
//   (`common/identity/member-origin.constant.ts`:join_source 是自由串候选字典,MP-28 起就是;
//   当闭集校验会让「后台加了个码却订正不了」。维护者 2026-08-21 拍板:与建档逐字同口径)
//
// 三个身份字段一律 `@OmittableOnly()`:身份事实**不可清空**、只可省略 —— 显式 null 稳定 400。
export class CorrectMemberIdentityDto {
  @ApiPropertyOptional({
    description: 'memberNo 订正后的值(不传 = 不改;字母 / 数字 / 连字符;长度 1-32)',
    example: 'M-0001',
    minLength: 1,
    maxLength: 32,
  })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  @Matches(/^[A-Za-z0-9-]+$/, {
    message: 'memberNo 只允许字母 / 数字 / 连字符',
  })
  memberNo?: string;

  @ApiPropertyOptional({
    description: '发号日订正后的值(不传 = 不改;ISO 8601,按北京日历日归一)',
    example: '2020-01-15',
  })
  @OmittableOnly()
  @IsDateString({ strict: true })
  memberSinceDate?: string;

  @ApiPropertyOptional({
    description: '来源字典 code 订正后的值(不传 = 不改;字典 join_source)',
    example: 'import',
    maxLength: 64,
  })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  memberOriginCode?: string;

  // **必填**:订正的价值一半在「改成什么」,另一半在「为什么改」。没有理由的订正
  // 在审计里与直接改库等价 —— 事后没人能分辨那是一次订正还是一次篡改。
  @ApiProperty({
    description: '订正理由(必填;落审计 extra.reason)',
    example: '存量导入时把发号日误录成导入当天',
    minLength: 1,
    maxLength: 500,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  // memberNo 的二次确认(维护者 2026-08-21 拍板:用二次确认,不为 memberNo 单发权限码 ——
  // 单发码多出一处「可能漏发给角色」的失败形态,那正是 R7-D-01 修的那一类;
  // 二次确认是同一处代码里的显式参数,结构上不存在「码没发给人」这种形态)。
  //
  // 仅当本次**真的会改动** memberNo 时才要求为 true:传了但与现值相同不算改动,
  // 否则「把现有编号原样回传」这种什么也没改的入参会被平白拒掉。
  @ApiPropertyOptional({
    description: '订正 memberNo 时必须显式传 true(改编号会换掉该队员的登录识别锚)',
    example: true,
  })
  @OmittableOnly()
  @IsBoolean()
  confirmMemberNoChange?: boolean;
}

// 列表 query:支持 memberNo 精确查询(完整匹配,不做模糊 — 编号即身份)、
// gradeCode 过滤、status 过滤。
// F1/A1(路线图 §4;D1/D7 拍板):新增可选 q(模糊命中 memberNo + realName + nickname)/
// organizationId(经 memberOrganizationMemberships 关联过滤)/ includeDescendants
// (配合 organizationId 展开后代组织,默认 false)。旧字段/响应形状不变(additive)。
export class ListMembersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'memberNo 精确查询(完整匹配)', maxLength: 32 })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  memberNo?: string;

  @ApiPropertyOptional({ description: 'gradeCode 过滤', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  gradeCode?: string;

  @ApiPropertyOptional({ description: '按状态过滤', enum: MemberStatus })
  @IsOptional()
  @IsEnum(MemberStatus)
  status?: MemberStatus;

  @ApiPropertyOptional({
    description:
      '模糊搜索(跨字段命中 memberNo + realName + nickname;两端空白自动 trim)。' +
      '相关性排序:memberNo 完全 > realName 完全 > memberNo 前缀 > realName 部分 > nickname;重名重外号正常返回多条,不做拼音/纠错/相似度绑定',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({
    description: '按组织归属过滤(经 active membership 关联;任意 membershipType 均计入)',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizationId?: string;

  @ApiPropertyOptional({
    description: '配合 organizationId:是否展开其全部后代组织(默认 false)',
    default: false,
  })
  @IsOptional()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  includeDescendants?: boolean;

  @ApiPropertyOptional({
    description: '按是否已开通登录账号过滤(队员账号闭环 v1;不传 = 不过滤)',
  })
  @IsOptional()
  @Transform(parseQueryBoolean)
  @IsBoolean()
  hasAccount?: boolean;
}

// ============ F1/A1 选择器(路线图 §4;D2/D3 拍板)============

export class MemberOptionsQueryDto {
  @ApiPropertyOptional({
    description:
      '模糊搜索(跨字段命中 memberNo + realName + nickname;两端空白自动 trim)。' +
      '与列表同序:memberNo 完全 > realName 完全 > memberNo 前缀 > realName 部分 > nickname;重名重外号正常返回多条,不做拼音/纠错/相似度绑定',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: '按组织归属过滤(经 active membership 关联)', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizationId?: string;

  @ApiPropertyOptional({
    description: '配合 organizationId:是否展开其全部后代组织(默认 false)',
    default: false,
  })
  @IsOptional()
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
}

export class MemberOptionItemDto {
  @ApiProperty({ description: '主键(cuid)' })
  id!: string;

  @ApiProperty({
    description: '展示标签 `编号 · 姓名(外号)`;外号为空时不带括号',
    example: 'M-0001 · 张三(老张)',
  })
  label!: string;

  @ApiProperty({ description: '队员业务唯一编号' })
  memberNo!: string;

  @ApiPropertyOptional({ description: '等级字典 code', nullable: true })
  gradeCode!: string | null;
}

export class MemberOptionsResponseDto {
  @ApiProperty({ description: '结果列表(不分页,受 limit 截断)', type: () => [MemberOptionItemDto] })
  items!: MemberOptionItemDto[];
}

// ============ 队员账号闭环 v1(MVP)：POST /:id/account ============

// 开号 = 建一个绑定手机号的 User(memberId 指向该队员、role=USER、username=memberNo、
// 随机不可用 passwordHash),队员用现有 login-sms 手机验证码登录;不设密码、不接收
// role / status / password 入参(v1 范围红线)。
export class GrantMemberAccountDto {
  @ApiProperty({
    description:
      '账号级手机号(必填;写入 User.phone,供 login-sms 登录;与 Member.phonePrimary 互不相干、不合并不同步)',
    example: '13800001234',
  })
  @IsString()
  @Matches(MAINLAND_PHONE_PATTERN, { message: 'phone 必须是大陆 11 位手机号' })
  phone!: string;
}

export class GrantMemberAccountResponseDto {
  @ApiProperty({ description: '新建账号 id(cuid)' })
  userId!: string;

  @ApiProperty({ description: '登录用户名(= memberNo,不做大小写归一化)', example: 'M-0001' })
  username!: string;

  @ApiProperty({ description: '账号级手机号(login-sms 登录用)', example: '13800001234' })
  phone!: string;

  @ApiProperty({ description: '手机号验证时间(管理员背书,非用户自证短信验证)' })
  phoneVerifiedAt!: Date;

  @ApiProperty({ description: '角色(恒 USER)', enum: Role, example: Role.USER })
  role!: Role;

  @ApiProperty({ description: '关联队员 id', example: 'cl9z3a8b00000abcd1234efgh' })
  memberId!: string;
}

// ============ 队员账号闭环 v2:POST /:id/account/bind ============

// 绑定 = 认领一个已存在、live 且未被任何队员绑定(memberId=null)的悬空账号
// (如 POST admin/v1/users 建的)到本队员;账号保留其原有登录方式(密码 / openid / phone),
// 不强制手机号、不改 username/passwordHash。
export class BindMemberAccountDto {
  @ApiProperty({
    description: '待绑定的既有账号 id(必须 live 且当前 memberId 为 null)',
    example: 'cl9z3a8b00000abcd1234efgh',
    minLength: 8,
    maxLength: 64,
  })
  @IsString()
  @Length(8, 64, { message: 'userId 必须是 8-64 位字符串' })
  userId!: string;
}

// ============ 队员账号闭环 v2:PATCH /:id/account/status ============

// 队员面启停关联账号;判权复用 user.update.status(D-6),不新增权限码。
export class UpdateMemberAccountStatusDto {
  @ApiProperty({
    description: '目标账号状态(ACTIVE / DISABLED)',
    enum: UserStatus,
    example: UserStatus.DISABLED,
  })
  @IsEnum(UserStatus)
  status!: UserStatus;
}

// ============ 队员账号闭环 v2:POST members/accounts/bulk-grant ============

// 批量开号:镜像 announcement-import 批模式——逐行 skip-on-error(每行各自独立事务,
// 单行失败不影响其余行)+ 逐行结果回报,非全或无。判权复用 member.grant.account(0 新码);
// 逐行校验顺序与单条 grantAccount 完全一致(见 grantAccountCore)。

const BULK_GRANT_MAX_ITEMS = 200;

export class BulkGrantAccountItemDto {
  @ApiProperty({ description: '队员 id', example: 'cl9z3a8b00000abcd1234efgh' })
  @IsString()
  @Length(8, 64, { message: 'memberId 必须是 8-64 位字符串' })
  memberId!: string;

  @ApiProperty({
    description: '账号级手机号(必填;写入 User.phone,供 login-sms 登录)',
    example: '13800001234',
  })
  @IsString()
  @Matches(MAINLAND_PHONE_PATTERN, { message: 'phone 必须是大陆 11 位手机号' })
  phone!: string;
}

export class BulkGrantMemberAccountsDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: '新批次使用随机 UUID v4，提交前留存。省略时沿用旧模式，不提供批次复核。',
  })
  @OmittableOnly()
  @IsUUID('4')
  operationKey?: string;

  @ApiPropertyOptional({
    description: '仅在单行复核确认未执行且可恢复时显式传 true，须同一操作人、同一批次、同一行',
  })
  @OmittableOnly()
  @IsBoolean()
  resume?: boolean;

  @ApiProperty({
    description: `批量开号明细,1-${BULK_GRANT_MAX_ITEMS} 条`,
    type: () => [BulkGrantAccountItemDto],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BULK_GRANT_MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => BulkGrantAccountItemDto)
  items!: BulkGrantAccountItemDto[];
}

export class GrantAccountReviewDto extends BulkGrantAccountItemDto {
  @ApiProperty({ format: 'uuid', description: '与原始开户请求一致的批次标识，不得用新批次代替' })
  @IsUUID('4')
  operationKey!: string;
}

export const GRANT_REVIEW_STATUS = [
  'processing',
  'granted',
  'changed',
  'occupied',
  'blocked',
  'not_applied',
  'manual',
] as const;

export class GrantAccountReviewResultDto {
  @ApiProperty({
    enum: GRANT_REVIEW_STATUS,
    description:
      'processing 表示仍可能执行，稍后回读。occupied 仅指办理时占用。复核不证明实际号主身份',
  })
  status!: (typeof GRANT_REVIEW_STATUS)[number];

  @ApiProperty({
    type: String,
    nullable: true,
    description: '仅与本次成功开户的当前身份、号码及原验证时间均匹配时返回原回执账号 ID',
  })
  userId!: string | null;

  @ApiProperty({ description: '本次创建的账号仍关联原队员且登录号和开户背书时间未变' })
  matched!: boolean;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: '仅对本次创建且仍关联原队员、原号码的账号返回系统标志，不能证明现号主',
  })
  markedVerified!: boolean | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: '只在原账号仍绑定本行号码时为真，不查询其他账号的占用情况',
  })
  occupied!: boolean | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: '仅本次创建且仍关联原队员时返回是否处于换号隔离',
  })
  isolated!: boolean | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: '仅本次创建且仍关联原队员时返回队员和用户是否均有效',
  })
  active!: boolean | null;

  @ApiProperty({
    description: '未生效且首次核对后 5 分钟内可显式申请一次，办理时仍核当前权限和号码占用',
  })
  canResume!: boolean;
}

export const BULK_GRANT_ITEM_STATUS_VALUES = ['ok', 'blocked'] as const;
export type BulkGrantItemStatus = (typeof BULK_GRANT_ITEM_STATUS_VALUES)[number];

export class BulkGrantAccountResultItemDto {
  @ApiProperty({ description: '队员 id(原样回显入参)' })
  memberId!: string;

  @ApiProperty({ enum: BULK_GRANT_ITEM_STATUS_VALUES })
  status!: BulkGrantItemStatus;

  // 队员账号闭环 v2:`!:`(非 `?:`)+ 显式 null,沿本文件 MemberResponseDto.userId/accountStatus
  // 既有范式——`?: string | null` 在 @nestjs/swagger 类型推断下会退化成 `type: object`
  // (已由 contract snapshot 实测发现),故恒回显两键、不适用时为 null,而非省略键。
  @ApiPropertyOptional({ description: '新建账号 id(仅 status=ok,否则 null)', nullable: true })
  userId!: string | null;

  @ApiPropertyOptional({
    description: '失败原因(仅 status=blocked,否则 null;取自对应 BizException 的 message)',
    nullable: true,
  })
  reason!: string | null;
}

export class BulkGrantSummaryDto {
  @ApiProperty({ description: '本次请求总行数' })
  total!: number;

  @ApiProperty({ description: '成功行数' })
  ok!: number;

  @ApiProperty({ description: '失败行数(不阻断其余行)' })
  blocked!: number;
}

export class BulkGrantMemberAccountsResponseDto {
  @ApiProperty({ type: () => [BulkGrantAccountResultItemDto] })
  items!: BulkGrantAccountResultItemDto[];

  @ApiProperty({ type: () => BulkGrantSummaryDto })
  summary!: BulkGrantSummaryDto;
}

// ===== issue #1055 T4:队员标准照 =====

/**
 * 队员标准照的对外投影。
 *
 * ⚠️ **不返 raw storage key**(与 T3 的 `AccountAvatarDto` 同一条理由):裸 key 是一个
 * 永不过期、与鉴权无关的对象引用。这里给短 TTL 签名 URL;要长期引用请存 `id`
 * (正式材料引用的就是它 —— issue §10.3:定稿后不得动态读「当前标准照」)。
 *
 * `attachmentId` 可空:历史版本的二进制被合规清理后,元数据仍留存以解释「曾经有过第 N 版」。
 */
export class MemberOfficialPortraitDto {
  @ApiProperty({ description: '标准照版本 id。正式材料引用它,不要引用 accessUrl' })
  id!: string;

  @ApiProperty({ description: '所属队员 id' })
  memberId!: string;

  @ApiProperty({ description: '版本号,按队员单调递增,从 1 起;作废过的号不复用' })
  version!: number;

  @ApiProperty({
    description: '状态:ACTIVE 当前 / SUPERSEDED 被顶替 / VOIDED 照片本身被判无效',
    enum: MemberOfficialPortraitStatus,
  })
  status!: MemberOfficialPortraitStatus;

  @ApiProperty({ description: '冻结规格代码,当前恒 uniform-portrait-v1' })
  specVersion!: string;

  @ApiProperty({ description: '来源', enum: MemberOfficialPortraitSource })
  source!: MemberOfficialPortraitSource;

  @ApiProperty({
    description: '实际拍摄日期;未知为 null(不拿上传日期冒充)',
    nullable: true,
    type: Date,
  })
  capturedAt!: Date | null;

  @ApiProperty({ description: '本版生效时刻' })
  activatedAt!: Date;

  @ApiProperty({ description: '终结时刻;ACTIVE 时为 null', nullable: true, type: Date })
  endedAt!: Date | null;

  @ApiProperty({ description: '终结原因;ACTIVE 时为 null', nullable: true, type: String })
  endReason!: string | null;

  @ApiProperty({
    description: '二进制附件 id;历史版本被合规清理后为 null',
    nullable: true,
    type: String,
  })
  attachmentId!: string | null;

  @ApiProperty({
    description: '短 TTL 签名下载 URL;签不出来或已清理时为 null',
    nullable: true,
    type: String,
  })
  accessUrl!: string | null;

  @ApiProperty({ description: 'accessUrl 的失效时刻', nullable: true, type: Date })
  accessUrlExpiresAt!: Date | null;
}

/** 作废当前标准照。**reason 必填**(issue §8.3)—— 作废含「这张照片有问题」的判断,须留下依据。 */
export class VoidMemberOfficialPortraitDto {
  @ApiProperty({ description: '作废原因(必填)', maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reason!: string;
}
