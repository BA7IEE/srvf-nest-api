import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { ActivityFeedbackAggregateDto } from '../activity-feedbacks/activity-feedback.dto';

export class ActivityParticipationIdParamDto {
  @ApiProperty({
    description: '活动 id',
    example: 'cl9z3a8b00000abcd1234efgh',
  })
  @IsString()
  @Length(8, 64)
  activityId!: string;
}

export class DurationHistogramDto {
  @ApiProperty({ description: '按人汇总正式时长，落在 [0,2) 小时的人数' })
  under2Hours!: number;

  @ApiProperty({ description: '按人汇总正式时长，落在 [2,4) 小时的人数' })
  from2To4Hours!: number;

  @ApiProperty({ description: '按人汇总正式时长，落在 [4,8) 小时的人数' })
  from4To8Hours!: number;

  @ApiProperty({ description: '按人汇总正式时长，落在 [8,∞) 小时的人数' })
  atLeast8Hours!: number;
}

export class ActivityRegistrationCountsDto {
  @ApiProperty({ description: '未软删报名总数' })
  total!: number;

  @ApiProperty({ description: 'pending 报名数' })
  pending!: number;

  @ApiProperty({ description: 'pass 报名数' })
  pass!: number;

  @ApiProperty({ description: 'reject 报名数' })
  reject!: number;

  @ApiProperty({ description: 'cancelled 报名数' })
  cancelled!: number;

  @ApiProperty({ description: 'waitlisted 报名数' })
  waitlisted!: number;
}

export class ActivityParticipationSummaryDto {
  @ApiProperty({ description: '活动 id' })
  activityId!: string;

  @ApiProperty({ description: '活动状态 code' })
  activityStatusCode!: string;

  @ApiProperty({ description: '按报名状态统计', type: ActivityRegistrationCountsDto })
  registrationCounts!: ActivityRegistrationCountsDto;

  @ApiProperty({ description: '有有效或早退归零服务时段的去重人数' })
  attendeeCount!: number;

  @ApiProperty({ description: 'pass 报名且有有效或早退归零服务时段的人数' })
  registeredAttendeeCount!: number;

  @ApiProperty({ description: '无任何未软删报名但有考勤记录的临时参加人数' })
  temporaryAttendeeCount!: number;

  @ApiProperty({ description: 'completed 活动中 pass 报名且零考勤记录的人数；其他活动恒 0' })
  noShowCount!: number;

  @ApiProperty({ description: '到场率=有记录 pass 人数/pass 人数，0–1，四位小数' })
  attendanceRate!: number;

  @ApiProperty({ description: '当前正式服务时长合计（小时，含生效更正）', type: String })
  totalServiceHours!: string;

  @ApiProperty({
    description: '该活动已入账贡献净额合计',
    type: String,
  })
  totalContributionPoints!: string;

  @ApiProperty({
    description: '按每人的正式时长分四组统计人数',
    type: DurationHistogramDto,
  })
  durationHistogram!: DurationHistogramDto;

  @ApiProperty({
    description: '该活动未软删评价数与两位平均星级',
    type: ActivityFeedbackAggregateDto,
  })
  feedback!: ActivityFeedbackAggregateDto;
}

export class ActivityReconciliationRegisteredParticipantDto {
  @ApiProperty({ description: '报名 id' })
  registrationId!: string;

  @ApiProperty({ description: '队员 id' })
  memberId!: string;

  @ApiProperty({ description: '队员编号' })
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

  @ApiProperty({ description: '核对结果', enum: ['attended', 'no-show'] })
  outcome!: 'attended' | 'no-show';

  @ApiProperty({ description: '本活动有效或早退归零服务时段数，含草稿和已提交' })
  recordCount!: number;

  @ApiProperty({ description: '其中已提交的服务时段数' })
  approvedRecordCount!: number;

  @ApiProperty({ description: '当前正式服务时长（小时，含生效更正）', type: String })
  totalServiceHours!: string;
}

export class ActivityReconciliationTemporaryParticipantDto {
  @ApiProperty({ description: '队员 id' })
  memberId!: string;

  @ApiProperty({ description: '队员编号' })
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

  @ApiProperty({ description: '核对结果', enum: ['temporary'] })
  outcome!: 'temporary';

  @ApiProperty({ description: '本活动有效或早退归零服务时段数，含草稿和已提交' })
  recordCount!: number;

  @ApiProperty({ description: '其中已提交的服务时段数' })
  approvedRecordCount!: number;

  @ApiProperty({ description: '当前正式服务时长（小时，含生效更正）', type: String })
  totalServiceHours!: string;
}

export class ActivityReconciliationDto {
  @ApiProperty({ description: '活动 id' })
  activityId!: string;

  @ApiProperty({ description: '活动状态 code；本端点仅 completed 可调用', example: 'completed' })
  activityStatusCode!: string;

  @ApiProperty({ description: 'pass 报名人数' })
  passRegistrationCount!: number;

  @ApiProperty({ description: 'pass 报名且有有效或早退归零服务时段的人数' })
  attendedCount!: number;

  @ApiProperty({ description: 'pass 报名且无有效或早退归零服务时段的人数' })
  noShowCount!: number;

  @ApiProperty({
    description: 'pass 报名逐人核对结果',
    type: [ActivityReconciliationRegisteredParticipantDto],
  })
  registeredParticipants!: ActivityReconciliationRegisteredParticipantDto[];

  @ApiProperty({
    description: '无任何未软删报名但有考勤记录的临时参加名单',
    type: [ActivityReconciliationTemporaryParticipantDto],
  })
  temporaryParticipants!: ActivityReconciliationTemporaryParticipantDto[];
}
