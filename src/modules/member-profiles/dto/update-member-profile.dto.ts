import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, Max, Min, ValidateIf } from 'class-validator';
import { CreateMemberProfileDto } from './create-member-profile.dto';

// 控制项只属于 PATCH 请求体，不是档案字段。旧版 forbidNonWhitelisted 会拒绝未知模式。
export class UpdateMemberProfileDto extends CreateMemberProfileDto {
  @ApiPropertyOptional({
    type: String,
    enum: ['fill_empty'],
    description:
      '省略为普通编辑。fill_empty 仅补空值，任一目标已有值整笔拒绝（409 / 16003），不接受清空。',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsIn(['fill_empty'])
  writeMode?: 'fill_empty';

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 0,
    maximum: 2147483647,
    description: '普通编辑必传原档案 revision，已变更时整笔拒绝（409 / 16005）。fill_empty 不传。',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  expectedRevision?: number;
}
