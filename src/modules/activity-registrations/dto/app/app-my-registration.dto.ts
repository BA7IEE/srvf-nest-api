import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

// Phase 2 P2-5a App /api/app/v1/my/registrations/:id 详情出参。
// 沿 docs/archive/reviews/app-api-p2-5-registrations-review.md §8.2.2 v0.1 基线字段集，memberId 仍不返，
// additive 增加 waitlistPosition；P2-5b POST / PATCH cancel 共用本 DTO 作出参。
//
// **严禁**继承 / Pick / Omit / IntersectionType / PartialType / OmitType / Mapped Types
// admin DTO(沿 docs/archive/reviews/code-architecture-boundary-review.md §2.2 + 评审稿 §8.1)。
// 物理隔离于 src/modules/activity-registrations/dto/app/。
//
// 允许返:reviewNote(本人 reject 解释,L1 对本人;沿 §8.1 #5)/ cancelReason(取消原因)/
// extras(用户自定义 JSON;沿 v2 Q-A13 不嵌套校验)。
//
// 明确不返:memberId(§16.B.2)/ reviewedBy(L1 admin 内部)/ cancelledByUserId(同上)/
// deletedAt(永不返)/ activity join 字段(前端拿 activityId 走 P2-4 GET /activities/:id)。
export class AppMyRegistrationDto {
  @ApiProperty({ description: '报名记录主键(cuid)', example: 'cl9z3a8b00000abcd1234efgh' })
  id!: string;

  @ApiProperty({ description: '活动外键(Activity.id;前端可拿此 id 走 P2-4 详情)' })
  activityId!: string;

  @ApiProperty({
    description:
      '报名状态字典 code(registration_status:pending / pass / reject / cancelled / waitlisted)',
    example: 'pending',
  })
  statusCode!: string;

  @ApiProperty({
    description: '候补排位(statusCode=waitlisted 时从 1 开始；其他状态为 null)',
    nullable: true,
    type: Number,
  })
  waitlistPosition!: number | null;

  @ApiProperty({ description: '报名时间' })
  registeredAt!: Date;

  @ApiPropertyOptional({ description: '审核时间', nullable: true })
  reviewedAt!: Date | null;

  @ApiPropertyOptional({
    description: '审核备注 / 拒绝理由(L1 对本人;本人 reject 解释)',
    nullable: true,
  })
  reviewNote!: string | null;

  @ApiPropertyOptional({
    description: '扩展字段(用户自定义 JSON;沿 v2 Q-A13 不嵌套校验)',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  extras!: Record<string, unknown> | null;

  @ApiPropertyOptional({ description: '取消时间', nullable: true })
  cancelledAt!: Date | null;

  @ApiPropertyOptional({ description: '取消原因(L1 对本人)', nullable: true })
  cancelReason!: string | null;

  @ApiProperty({ description: '创建时间' })
  createdAt!: Date;

  @ApiProperty({ description: '更新时间' })
  updatedAt!: Date;
}

const sessionResultStatuses = ['allocated', 'waitlisted', 'unallocated'] as const;

export class AppMyRegistrationSessionResultDto {
  @ApiProperty({ description: '本人参与身份对应的活动场次 ID' })
  sessionId!: string;

  @ApiProperty({ description: '场次名称' })
  sessionName!: string;

  @ApiProperty({
    description: '实际分配的岗位名称；没有有效岗位时为 null',
    type: String,
    nullable: true,
  })
  positionName!: string | null;

  @ApiProperty({ enum: sessionResultStatuses })
  statusCode!: (typeof sessionResultStatuses)[number];
}

export class AppMyRegistrationDetailDto extends AppMyRegistrationDto {
  @ApiProperty({ description: '所属活动名称；活动不可公开查看时仍供本人核对' })
  activityTitle!: string;

  @ApiProperty({
    type: [AppMyRegistrationSessionResultDto],
    description: '本人逐场的当前正式分配结果；不包含未报名、尚无结果或已取消的场次。',
  })
  sessionResults!: AppMyRegistrationSessionResultDto[];
}
