import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { OmittableOnly } from '../../common/decorators/omittable-only.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';

// 两个端分别定义输入及输出白名单，App 不继承管理端或队员档案。

export class GroupRosterQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: '姓名片段或完整队员编号，保留前导零', maxLength: 64 })
  @OmittableOnly()
  @IsString()
  @MaxLength(64)
  keyword?: string;
}

export class GroupRosterOptionDto {
  @ApiProperty() groupId!: string;
  @ApiProperty() groupName!: string;
  @ApiProperty({ description: '小组所属部门，供区分同名小组' }) departmentName!: string;
}

export class GroupRosterMemberDto {
  @ApiProperty() memberNo!: string;
  @ApiProperty() realName!: string;
  @ApiProperty({ type: String, nullable: true }) gradeLabel!: string | null;
  @ApiProperty({ type: String, nullable: true, description: '队员当前有效主归属部门' })
  departmentName!: string | null;
  @ApiProperty({ description: '本次查询的小组，不含其他兼属' }) groupName!: string;
}

export class AppGroupRosterQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: '姓名片段或完整队员编号，保留前导零', maxLength: 64 })
  @OmittableOnly()
  @IsString()
  @MaxLength(64)
  keyword?: string;
}

export class AppGroupRosterOptionDto {
  @ApiProperty() groupId!: string;
  @ApiProperty() groupName!: string;
  @ApiProperty({ description: '小组所属部门，供区分同名小组' }) departmentName!: string;
}

export class AppGroupRosterMemberDto {
  @ApiProperty() memberNo!: string;
  @ApiProperty() realName!: string;
  @ApiProperty({ type: String, nullable: true }) gradeLabel!: string | null;
  @ApiProperty({ type: String, nullable: true, description: '队员当前有效主归属部门' })
  departmentName!: string | null;
  @ApiProperty({ description: '本次查询的小组，不含其他兼属' }) groupName!: string;
}
