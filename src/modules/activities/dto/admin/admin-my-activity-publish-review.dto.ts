import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

export class ListAdminMyPendingActivityPublishReviewsQueryDto extends PaginationQueryDto {}

export class AdminMyActivityPublishReviewParamsDto {
  @ApiProperty({ description: '本次确认的发布申请号', minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  reviewId!: string;
}

export class AdminWithdrawMyActivityPublishReviewDto {
  @ApiProperty({ description: '与申请号对应的活动 ID', minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  activityId!: string;
}

export class AdminMyPendingActivityPublishReviewDto {
  @ApiProperty({ description: '发布申请号' })
  id!: string;

  @ApiProperty()
  activityId!: string;

  @ApiProperty({ enum: ['initial', 'change'] })
  requestType!: 'initial' | 'change';

  @ApiProperty()
  requestVersion!: number;

  @ApiProperty()
  submittedAt!: Date;

  @ApiProperty({ type: String, nullable: true, description: '送审时的标题，快照中缺失时为 null' })
  title!: string | null;
}

export class AdminMyActivityPublishReviewWithdrawalDto {
  @ApiProperty({ description: '已撤回的发布申请号' })
  id!: string;

  @ApiProperty()
  activityId!: string;

  @ApiProperty({ enum: ['initial', 'change'] })
  requestType!: 'initial' | 'change';

  @ApiProperty()
  requestVersion!: number;

  @ApiProperty({ enum: ['withdrawn'] })
  status!: 'withdrawn';
}
