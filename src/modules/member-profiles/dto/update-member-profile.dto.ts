import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';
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
}
