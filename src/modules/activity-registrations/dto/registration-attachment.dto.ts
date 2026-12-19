import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { IdParamDto } from '../../../common/dto/id-param.dto';
import { ActivityRegistrationIdParamDto } from '../activity-registrations.dto';

export class RegistrationAttachmentDto {
  @ApiProperty({ description: '当前报名修订的答案编号' })
  id!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty()
  originalName!: string;

  @ApiProperty()
  sizeBytes!: number;
}

export class MyRegistrationAttachmentParamDto extends IdParamDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  answerId!: string;
}

export class ReviewRegistrationAttachmentParamDto extends ActivityRegistrationIdParamDto {
  @ApiProperty({ minLength: 8, maxLength: 64 })
  @IsString()
  @Length(8, 64)
  answerId!: string;
}

export class ManagedRegistrationAnswerDto {
  @ApiProperty()
  label!: string;

  @ApiProperty()
  displayValue!: string;
}
