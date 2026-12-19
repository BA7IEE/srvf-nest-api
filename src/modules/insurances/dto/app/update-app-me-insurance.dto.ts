import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { OmittableOnly } from '../../../../common/decorators/omittable-only.decorator';

// 保险模块 T2 App 入参 DTO(PATCH /api/app/v1/me/insurances/:id)。
// 全字段可选,白名单同 Create 4 字段;**不**从 CreateAppMeInsuranceDto 派生
// (PartialType 等映射工具越权,沿 AGENTS §2 D-6 + docs/reference/api-client-boundary.md,显式平铺)。
export class UpdateAppMeInsuranceDto {
  @ApiProperty({
    description:
      '客户端最后读取到的版本号(PR3 客户端契约必填；运行时由 single cutover gate 原子启用)',
    minimum: 0,
  })
  @Transform(({ value }: { value: unknown }) =>
    value === null || (typeof value === 'string' && value.trim() === '') ? undefined : value,
  )
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;

  @ApiPropertyOptional({ description: '保险公司', maxLength: 128 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  insurerName?: string;

  @ApiPropertyOptional({ description: '保单号', maxLength: 128 })
  @OmittableOnly()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  policyNumber?: string;

  @ApiPropertyOptional({ description: '起保日期(ISO 8601)' })
  @OmittableOnly()
  @IsDateString({ strict: true })
  coverageStart?: string;

  @ApiPropertyOptional({ description: '到期日期(ISO 8601;更新后须 ≥ 起保日期,否则 26010)' })
  @OmittableOnly()
  @IsDateString({ strict: true })
  coverageEnd?: string;
}
