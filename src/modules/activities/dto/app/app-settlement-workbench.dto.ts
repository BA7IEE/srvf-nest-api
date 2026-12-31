import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsObject,
  ValidateNested,
  IsIn,
  IsInt,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { OmittableOnly } from '../../../../common/decorators/omittable-only.decorator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';
import { AppManagedActivityParamsDto } from './app-managed-activity.dto';
import { AppContributionProofDto } from './app-activity-time-settlement.dto';

const APP_SETTLEMENT_RESULT_CODES = [
  'present',
  'leave',
  'absent',
  'cancelled',
  'not_selected',
  'waitlist_expired',
  'review_expired',
  'invitation_expired',
  'exempt',
  'early_departure_zero',
] as const;

const APP_SETTLEMENT_EDITABLE_RESULT_CODES = APP_SETTLEMENT_RESULT_CODES.filter(
  (code) => code !== 'early_departure_zero',
);

export class AppSettlementItemParamsDto extends AppManagedActivityParamsDto {
  @ApiProperty({ description: 'ActivityParticipationIdentity.id', minLength: 8, maxLength: 64 })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  identityId!: string;
}

export class AppSettlementVersionParamsDto extends AppManagedActivityParamsDto {
  @ApiProperty({ description: 'AttendanceSettlementVersion.id', minLength: 8, maxLength: 64 })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  versionId!: string;
}

export class AppSettlementItemsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: '按 ActivitySession.id 过滤', minLength: 8, maxLength: 64 })
  @OmittableOnly()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  session?: string;

  @ApiPropertyOptional({ enum: APP_SETTLEMENT_RESULT_CODES, description: '按已认定结果过滤' })
  @OmittableOnly()
  @IsIn(APP_SETTLEMENT_RESULT_CODES)
  result?: (typeof APP_SETTLEMENT_RESULT_CODES)[number];

  @ApiPropertyOptional({ description: '按队员编号或姓名模糊搜索', maxLength: 100 })
  @OmittableOnly()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  q?: string;
}

class SettlementDecisionDto {
  @ApiProperty({
    enum: APP_SETTLEMENT_EDITABLE_RESULT_CODES,
    description: '负责人认定的结算结果；early_departure_zero 仅由现场事实投影产生',
  })
  @IsIn(APP_SETTLEMENT_EDITABLE_RESULT_CODES)
  resultCode!: (typeof APP_SETTLEMENT_EDITABLE_RESULT_CODES)[number];

  @ApiProperty({
    minimum: 0,
    maximum: 999.99,
    description:
      '核对系统按有效到离计算的小时数，不可自行赋值。请假或缺席传零，分类时长按冻结政策核对。',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999.99)
  recognizedServiceHours!: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 999.99,
    description:
      '普通考勤可省略，由系统按有效审核记录或计分规则确定。分类结算仍必填。不可传 null。',
  })
  @OmittableOnly()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999.99)
  recognizedContributionPoints?: number;
}

export class AppSettlementUpdateDraftItemDto extends SettlementDecisionDto {
  @ApiProperty({ minimum: 1, description: '客户端读取到的 currentDraftVersion' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedDraftVersion!: number;

  // 不把空串、空白或 false 隐式转换成合法的零小时。
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value,
  )
  declare recognizedServiceHours: number;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value,
  )
  declare recognizedContributionPoints?: number;

  @ApiProperty({ minLength: 1, maxLength: 500, description: '本次负责人调整原因' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

export class AppSettlementBatchItemDto extends SettlementDecisionDto {
  @ApiProperty({ minLength: 8, maxLength: 64, description: '该场次的参与身份 ID' })
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  identityId!: string;
}

export class AppSettlementBatchUpdateDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedDraftVersion!: number;

  @ApiProperty({ type: [AppSettlementBatchItemDto], minItems: 1, maxItems: 200 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => AppSettlementBatchItemDto)
  items!: AppSettlementBatchItemDto[];

  @ApiProperty({ minLength: 1, maxLength: 500, description: '本次负责人调整原因' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

export class AppSettlementGapDto {
  @ApiProperty({ description: '可定位的结算缺口码' })
  gapCode!: string;

  @ApiProperty({ minimum: 0, description: '命中该缺口的数量' })
  count!: number;
}

export class AppSettlementRunSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  statusCode!: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  currentDraftVersion!: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  currentSubmittedVersion!: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  currentPostedVersion!: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  currentClosureRevision!: number | null;
}

export class AppSettlementSealSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ minimum: 1 })
  sealRevision!: number;

  @ApiProperty()
  statusCode!: string;

  @ApiProperty({ minimum: 0 })
  evidenceRevision!: number;

  @ApiProperty({ minimum: 0 })
  populationRevision!: number;

  @ApiProperty({ minimum: 0 })
  workflowRevision!: number;

  @ApiProperty({ minimum: 0 })
  manualReviewPendingCount!: number;
}

export class AppSettlementVersionPointerDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ minimum: 1 })
  version!: number;

  @ApiProperty()
  statusCode!: string;

  @ApiProperty()
  evidenceSealId!: string;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  submittedAt!: Date | null;
}

export class AppSettlementClosureSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ minimum: 1 })
  revision!: number;

  @ApiProperty()
  statusCode!: string;

  @ApiProperty()
  settlementVersionId!: string;

  @ApiProperty()
  postingBatchId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  closedAt!: Date;
}

export class AppSettlementDraftGenerationJobDto {
  @ApiProperty({ description: '当前封场凭证的异步草稿任务标识' })
  jobId!: string;

  @ApiProperty({ description: '草稿任务的当前状态' })
  statusCode!: string;

  @ApiProperty({ nullable: true, type: String, description: '任务生成的草稿版本' })
  settlementVersionId!: string | null;
}

export class AppSettlementPostedVersionPointerDto extends AppSettlementVersionPointerDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: '已入账版本对应的正式账本批次，供关账校验',
  })
  postingBatchId!: string | null;
}

export class AppSettlementPreparationDto {
  @ApiProperty({ description: '本人的现场考勤职责和考勤名单读取权限均有效' })
  canReadRoster!: boolean;
  @ApiProperty({ description: '本人的报名管理职责、队员选择和补录权限均有效' })
  canAddOnsiteParticipation!: boolean;
}

export class AppSettlementWorkbenchResponseDto {
  @ApiPropertyOptional({
    description: '当前有权负责人可申请撤回的普通待一审版本，仅匹配 submitted.id。办理时重新核验。',
  })
  withdrawableVersionId?: string;

  @ApiPropertyOptional({
    description:
      '当前工作稿对应的已撤回原提交版本，仅匹配有撤回回执的 submitted.id，不代表本次操作号成功。',
  })
  withdrawnVersionId?: string;

  @ApiProperty({ description: '活动当前状态，用于关账后判断是否仍需完结' })
  activityStatusCode!: string;
  @ApiProperty({ description: '当前负责人可明确解锁本次封场，修改后需要重新封场' })
  canUnlockAttendance!: boolean;

  @ApiPropertyOptional({
    type: AppSettlementPreparationDto,
    description: '活动结束或提前终止后、封场前的可用操作；按场次读回实际签退截止时间',
  })
  attendancePreparation?: AppSettlementPreparationDto;
  @ApiPropertyOptional({ description: '本人是否可认定这份草稿的结算项' })
  canEditDraftItems?: boolean;
  @ApiPropertyOptional({ type: () => AppSettlementDraftGenerationJobDto })
  draftGenerationJob?: AppSettlementDraftGenerationJobDto;

  @ApiPropertyOptional({
    description: 'native草稿贡献准备状态；历史legacy省略',
    type: () => AppContributionProofDto,
  })
  contributionProof?: AppContributionProofDto;
  @ApiProperty()
  activityId!: string;

  @ApiPropertyOptional({ nullable: true, type: AppSettlementRunSummaryDto })
  run!: AppSettlementRunSummaryDto | null;

  @ApiPropertyOptional({ nullable: true, type: AppSettlementSealSummaryDto })
  seal!: AppSettlementSealSummaryDto | null;

  @ApiPropertyOptional({ nullable: true, type: AppSettlementVersionPointerDto })
  draft!: AppSettlementVersionPointerDto | null;

  @ApiPropertyOptional({ nullable: true, type: AppSettlementVersionPointerDto })
  submitted!: AppSettlementVersionPointerDto | null;

  @ApiPropertyOptional({ nullable: true, type: AppSettlementPostedVersionPointerDto })
  posted!: AppSettlementPostedVersionPointerDto | null;

  @ApiPropertyOptional({ nullable: true, type: AppSettlementClosureSummaryDto })
  closure!: AppSettlementClosureSummaryDto | null;

  @ApiProperty({ type: () => [AppSettlementGapDto] })
  gaps!: AppSettlementGapDto[];
}

export class AppSettlementItemSessionDto {
  @ApiPropertyOptional({ type: Date, description: '本场次计划开始时间' })
  startAt?: Date;

  @ApiPropertyOptional({ type: Date, description: '本场次计划结束时间' })
  endAt?: Date;

  @ApiProperty()
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;
}

export class AppSettlementItemMemberDto {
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
}

export class AppSettlementItemDto {
  @ApiProperty()
  identityId!: string;

  @ApiProperty({ enum: ['pending', 'determined'] })
  decisionCode!: 'pending' | 'determined';

  @ApiProperty({ type: AppSettlementItemSessionDto })
  session!: AppSettlementItemSessionDto;

  @ApiProperty({ type: AppSettlementItemMemberDto })
  member!: AppSettlementItemMemberDto;

  @ApiPropertyOptional({ nullable: true, type: String, enum: APP_SETTLEMENT_RESULT_CODES })
  resultCode!: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  recognizedServiceHours!: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  recognizedContributionPoints!: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  calculatedServiceHours!: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: '已闭合有效段可认定的最大小时数；没有有效段时为 null。',
  })
  evidenceHoursLimit?: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  calculatedContributionPoints!: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  adjustmentReason!: string | null;

  @ApiPropertyOptional({ nullable: true, type: Boolean })
  lateFlag!: boolean | null;

  @ApiPropertyOptional({ nullable: true, type: Boolean })
  earlyLeaveFlag!: boolean | null;
}

export class AppSettlementUpdatedDraftItemResponseDto {
  @ApiProperty()
  settlementVersionId!: string;

  @ApiProperty({ minimum: 1 })
  settlementVersion!: number;

  @ApiProperty()
  identityId!: string;

  @ApiProperty({ enum: APP_SETTLEMENT_RESULT_CODES })
  resultCode!: string;

  @ApiProperty()
  recognizedServiceHours!: number;

  @ApiProperty()
  recognizedContributionPoints!: number;

  @ApiProperty()
  calculatedServiceHours!: number;

  @ApiProperty()
  calculatedContributionPoints!: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  adjustmentReason!: string | null;

  @ApiProperty()
  lateFlag!: boolean;

  @ApiProperty()
  earlyLeaveFlag!: boolean;
}

export class AppSettlementBatchResponseDto {
  @ApiProperty({ type: [AppSettlementUpdatedDraftItemResponseDto] })
  items!: AppSettlementUpdatedDraftItemResponseDto[];
}

export class AppSettlementVersionDetailHeaderDto extends AppSettlementVersionPointerDto {
  @ApiProperty()
  contentHash!: string;

  @ApiProperty({ minimum: 0 })
  evidenceRevision!: number;

  @ApiProperty({ minimum: 0 })
  populationRevision!: number;

  @ApiProperty({ minimum: 0 })
  workflowRevision!: number;

  @ApiProperty({ minimum: 0 })
  personCount!: number;

  @ApiProperty({ minimum: 0 })
  sessionParticipationCount!: number;

  @ApiProperty({ minimum: 0 })
  serviceSegmentCount!: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  priorVersionId!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  returnFromStage!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  returnReason!: string | null;
}

export class AppSettlementVersionDiffDto {
  @ApiPropertyOptional({ nullable: true, type: String })
  priorVersionId!: string | null;

  @ApiProperty({ minimum: 0 })
  addedItemCount!: number;

  @ApiProperty({ minimum: 0 })
  removedItemCount!: number;

  @ApiProperty({ minimum: 0 })
  changedItemCount!: number;
}

export class AppSettlementSealRevisionDto extends AppSettlementSealSummaryDto {
  @ApiProperty({ type: String, format: 'date-time' })
  sealedAt!: Date;
}

export class AppSettlementVersionDetailQueryDto {
  @ApiPropertyOptional({
    type: Boolean,
    description: '一次读取当前普通工作稿的完整核对名单和确认条件',
  })
  @OmittableOnly()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  includeDraftConfirmation?: boolean;
}

export class AppSettlementDraftConfirmationDto {
  @ApiProperty({ pattern: '^[a-f0-9]{64}$' })
  hash!: string;
  @ApiProperty({ type: () => [AppSettlementItemDto] })
  items!: AppSettlementItemDto[];
  @ApiProperty({ type: String, nullable: true })
  returnedVersionId!: string | null;
  @ApiProperty({ type: String, nullable: true })
  returnReason!: string | null;
}

export class AppSettlementVersionDetailResponseDto {
  @ApiPropertyOptional({
    type: () => AppSettlementDraftConfirmationDto,
    description: '仅当前普通草稿全员已有认定时返回，须用本次明细核对。',
  })
  draftConfirmation?: AppSettlementDraftConfirmationDto;
  @ApiPropertyOptional({
    description: '指定native版本的冻结贡献证明；历史legacy省略',
    type: () => AppContributionProofDto,
  })
  contributionProof?: AppContributionProofDto;
  @ApiProperty({ type: AppSettlementVersionDetailHeaderDto })
  version!: AppSettlementVersionDetailHeaderDto;

  @ApiProperty({ type: AppSettlementVersionDiffDto })
  diff!: AppSettlementVersionDiffDto;

  @ApiProperty({ type: () => [AppSettlementSealRevisionDto] })
  sealRevisions!: AppSettlementSealRevisionDto[];
}
