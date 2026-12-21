import { ApiExtraModels, ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
  IsDefined,
} from 'class-validator';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';
import { OmittableOnly } from '../../../../common/decorators/omittable-only.decorator';
import { AdminActivityMetricSelectionInputDto } from './activity-metric-selection.dto';
import {
  AdminActivityTemplateDefinitionV1Dto,
  AdminActivityTemplateDefinitionV2Dto,
  AdminActivityTemplateDefinitionV3Dto,
} from './activity-template-definition-v3.dto';
import { AdminActivityTemplateDefinitionV4Dto } from './activity-template-definition-v4.dto';
import { AdminActivityTemplateDefinitionV5Dto } from './activity-template-definition-v5.dto';

import { AdminActivityAuthoringOptionDto } from './admin-simple-activity-response.dto';

export class AdminTemplateEditorOptionsDto {
  @ApiProperty({ type: () => [AdminActivityAuthoringOptionDto] })
  types!: AdminActivityAuthoringOptionDto[];
  @ApiProperty({ type: () => [AdminActivityAuthoringOptionDto] })
  categories!: AdminActivityAuthoringOptionDto[];
  @ApiProperty({ type: () => [AdminActivityAuthoringOptionDto] })
  roles!: AdminActivityAuthoringOptionDto[];
}

export class AdminCreateActivityTemplateVersionDto {
  @ApiProperty({ description: '客户端幂等键；首尾不得空白', minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  @Matches(/^\S(?:[\s\S]*\S)?$/)
  operationKey!: string;
  @ApiPropertyOptional({
    description: '已有全局 Family ID；与新建 Family 的 code/name/categoryCode 互斥',
    minLength: 1,
    maxLength: 64,
  })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  familyId?: string;
  @ApiPropertyOptional({
    description: '新建 Family code，版本沿用；提供 familyId 时禁止',
    minLength: 1,
    maxLength: 64,
  })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  code?: string;
  @ApiPropertyOptional({ description: '新建 Family 名称', minLength: 1, maxLength: 100 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;
  @ApiPropertyOptional({ description: '新建 Family 的分类字典码', minLength: 1, maxLength: 64 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  categoryCode?: string;
  @ApiProperty({ description: '活动类型字典码', minLength: 1, maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  activityTypeCode!: string;
  @ApiProperty({ description: '显式新版本号，不自动递增', minimum: 1, maximum: 2147483647 })
  @IsInt()
  @Min(1)
  @Max(2147483647)
  version!: number;
  @ApiProperty({ description: '有效期元数据起点，不作为本机时间 Gate', format: 'date-time' })
  @IsDateString()
  effectiveFrom!: string;
  @ApiPropertyOptional({
    description: '有效期元数据终点；非空时必须晚于起点',
    nullable: true,
    type: String,
    format: 'date-time',
  })
  @ValidateIf((_, value: unknown) => value !== undefined && value !== null)
  @IsDateString()
  effectiveTo?: string | null;
  @ApiPropertyOptional({
    description: 'V4/V5 显式传对应版本；省略保持历史 V3 创建合同',
    enum: [4, 5],
  })
  @OmittableOnly()
  @Type(() => Number)
  @IsIn([4, 5])
  schemaVersion?: 4 | 5;
  @ApiPropertyOptional({
    description: '完整定义；省略 schemaVersion 为 V3，显式 4/5 对应 V4/V5；与复制来源形状互斥',
    oneOf: [
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV3Dto) },
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV4Dto) },
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV5Dto) },
    ],
  })
  @OmittableOnly()
  @IsObject()
  @ValidateNested()
  @Type((options) =>
    (options?.object as { schemaVersion?: number } | undefined)?.schemaVersion === 5
      ? AdminActivityTemplateDefinitionV5Dto
      : (options?.object as { schemaVersion?: number } | undefined)?.schemaVersion === 4
        ? AdminActivityTemplateDefinitionV4Dto
        : AdminActivityTemplateDefinitionV3Dto,
  )
  definition?:
    | AdminActivityTemplateDefinitionV3Dto
    | AdminActivityTemplateDefinitionV4Dto
    | AdminActivityTemplateDefinitionV5Dto;
  @ApiPropertyOptional({
    description: '复制来源的精确 V1/V2/V3 版本；仅全局可见 Family',
    minLength: 1,
    maxLength: 64,
  })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  copyFromVersionId?: string;
  @ApiPropertyOptional({ description: '复制来源的当前 hash', pattern: '^[0-9a-f]{64}$' })
  @OmittableOnly()
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  expectedSourceDefinitionHash?: string;
  @ApiPropertyOptional({
    description: '复制形状必须显式提供的新指标选择',
    type: () => AdminActivityMetricSelectionInputDto,
  })
  @OmittableOnly()
  @IsObject()
  @ValidateNested()
  @Type(() => AdminActivityMetricSelectionInputDto)
  metricSelection?: AdminActivityMetricSelectionInputDto;
}
export class AdminActivityTemplateVersionCommandDto {
  @ApiProperty({ description: '客户端幂等键', minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  @Matches(/^\S(?:[\s\S]*\S)?$/)
  operationKey!: string;
  @ApiProperty({ description: '读取到的目标当前 hash', pattern: '^[0-9a-f]{64}$' })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  expectedDefinitionHash!: string;

  @ApiPropertyOptional({
    description: 'V4/V5 生命周期命令必须显式传对应版本；V3 省略保持历史重放合同',
    enum: [4, 5],
  })
  @OmittableOnly()
  @Type(() => Number)
  @IsIn([4, 5])
  schemaVersion?: 4 | 5;
}
export class AdminUpdateActivityTemplateVersionDto extends AdminActivityTemplateVersionCommandDto {
  @ApiProperty({
    description: '整份替换的目标同版本定义，仅 draft 可写',
    oneOf: [
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV3Dto) },
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV4Dto) },
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV5Dto) },
    ],
  })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type((options) =>
    (options?.object as { schemaVersion?: number } | undefined)?.schemaVersion === 5
      ? AdminActivityTemplateDefinitionV5Dto
      : (options?.object as { schemaVersion?: number } | undefined)?.schemaVersion === 4
        ? AdminActivityTemplateDefinitionV4Dto
        : AdminActivityTemplateDefinitionV3Dto,
  )
  definition!:
    | AdminActivityTemplateDefinitionV3Dto
    | AdminActivityTemplateDefinitionV4Dto
    | AdminActivityTemplateDefinitionV5Dto;
}
export class AdminListActivityTemplateVersionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Family ID 过滤', minLength: 1, maxLength: 64 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  familyId?: string;
  @ApiPropertyOptional({ description: '版本状态过滤', enum: ['draft', 'active', 'retired'] })
  @OmittableOnly()
  @IsIn(['draft', 'active', 'retired'])
  statusCode?: 'draft' | 'active' | 'retired';
  @ApiPropertyOptional({ description: 'schema 版本过滤', enum: [1, 2, 3, 4, 5] })
  @OmittableOnly()
  @Type(() => Number)
  @IsIn([1, 2, 3, 4, 5])
  schemaVersion?: number;
}
export class AdminActivityTemplateVersionCommandResultDto {
  @ApiProperty({ description: '精确模板 Version ID' }) id!: string;
  @ApiProperty({ description: '稳定模板 code' }) code!: string;
  @ApiProperty({ description: '显式 Version', minimum: 1, maximum: 2147483647 }) version!: number;
  @ApiProperty({ description: '新命令写入的版本', enum: [3, 4, 5] })
  schemaVersion!: 3 | 4 | 5;
  @ApiProperty({ description: '命令记录的状态', enum: ['draft', 'active', 'retired'] })
  statusCode!: string;
  @ApiProperty({ description: '命令记录的定义 hash', pattern: '^[0-9a-f]{64}$' })
  definitionHash!: string;
}
export class AdminActivityTemplateFamilySummaryDto {
  @ApiProperty({ description: 'Family ID' }) id!: string;
  @ApiProperty({ description: 'Family 稳定 code' }) code!: string;
  @ApiProperty({ description: 'Family 名称' }) name!: string;
  @ApiProperty({ description: 'Family 分类字典码' }) categoryCode!: string;
}
export class AdminActivityTemplateVersionSummaryDto {
  @ApiProperty({ description: 'Version ID' }) id!: string;
  @ApiProperty({ description: 'Version code' }) code!: string;
  @ApiProperty({ description: '版本名称' }) name!: string;
  @ApiProperty({ description: '显式版本号' }) version!: number;
  @ApiProperty({ description: '解释版本', enum: [1, 2, 3, 4, 5] }) schemaVersion!: number;
  @ApiProperty({ description: '定义 hash', pattern: '^[0-9a-f]{64}$' }) definitionHash!: string;
  @ApiProperty({ description: '版本状态', enum: ['draft', 'active', 'retired'] })
  statusCode!: string;
  @ApiProperty({ description: '活动类型字典码' }) activityTypeCode!: string;
  @ApiProperty({
    description: '可见全局 Family 摘要',
    type: () => AdminActivityTemplateFamilySummaryDto,
  })
  family!: AdminActivityTemplateFamilySummaryDto;
  @ApiProperty({ description: '有效期元数据起点', type: String, format: 'date-time' })
  effectiveFrom!: Date;
  @ApiProperty({
    description: '有效期元数据终点',
    type: String,
    format: 'date-time',
    nullable: true,
  })
  effectiveTo!: Date | null;
  @ApiProperty({ description: '创建时间', type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ description: '更新时间', type: String, format: 'date-time' }) updatedAt!: Date;
}
@ApiExtraModels(
  AdminActivityTemplateDefinitionV1Dto,
  AdminActivityTemplateDefinitionV2Dto,
  AdminActivityTemplateDefinitionV3Dto,
  AdminActivityTemplateDefinitionV4Dto,
  AdminActivityTemplateDefinitionV5Dto,
)
export class AdminActivityTemplateVersionResponseDto extends AdminActivityTemplateVersionSummaryDto {
  @ApiProperty({
    description: '按 schemaVersion 解释；V1/V2 仅只读',
    oneOf: [
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV1Dto) },
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV2Dto) },
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV3Dto) },
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV4Dto) },
      { $ref: getSchemaPath(AdminActivityTemplateDefinitionV5Dto) },
    ],
  })
  definition!:
    | AdminActivityTemplateDefinitionV1Dto
    | AdminActivityTemplateDefinitionV2Dto
    | AdminActivityTemplateDefinitionV3Dto
    | AdminActivityTemplateDefinitionV4Dto
    | AdminActivityTemplateDefinitionV5Dto;
}
