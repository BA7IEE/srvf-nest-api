import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Length, Matches, ValidateIf } from 'class-validator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

export class AppManagedActivityVisitorActivityParamsDto {
  @ApiProperty({ description: '活动 id', minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  activityId!: string;
}

export class AppManagedActivityVisitorsQueryDto extends PaginationQueryDto {}

export class CreateAppManagedActivityVisitorDto {
  @ApiProperty({
    description: '一次登记的操作键。重试沿用原键，另登记一人换新键',
    minLength: 1,
    maxLength: 128,
  })
  @IsString()
  @Length(1, 128)
  @Matches(/\S/u)
  operationKey!: string;

  @ApiPropertyOptional({
    description: '本场同名且单位相同时，负责人已核实为另一人。未确认返回 21042，不保存',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  confirmDuplicate?: boolean;

  @ApiProperty({ description: '所属场次 id', minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  sessionId!: string;

  @ApiProperty({ description: '访客姓名' })
  @IsString()
  @Matches(/\S/u)
  name!: string;

  @ApiPropertyOptional({ description: '访客单位', nullable: true })
  @IsOptional()
  @IsString()
  organization?: string | null;

  @ApiPropertyOptional({ description: '邀请该访客的现存队员 id；仅创建时校验', nullable: true })
  @IsOptional()
  @IsString()
  @Length(8, 64)
  invitedByMemberId?: string | null;

  @ApiPropertyOptional({ description: '访客备注', nullable: true })
  @IsOptional()
  @IsString()
  note?: string | null;
}

export class AppActivityVisitorDto {
  @ApiProperty({ description: '访客 id' })
  visitorId!: string;

  @ApiProperty({ description: '活动 id' })
  activityId!: string;

  @ApiProperty({ description: '场次 id' })
  sessionId!: string;

  @ApiProperty({ description: '访客姓名' })
  name!: string;

  @ApiPropertyOptional({ description: '访客单位', nullable: true })
  organization!: string | null;

  @ApiPropertyOptional({ description: '邀请该访客的队员 id', nullable: true })
  invitedByMemberId!: string | null;

  @ApiPropertyOptional({ description: '访客备注', nullable: true })
  note!: string | null;

  @ApiProperty({ description: '创建时间' })
  createdAt!: Date;
}
