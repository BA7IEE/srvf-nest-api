import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Equals, IsEnum, IsString, IsUUID, Length, Matches } from 'class-validator';
import { OmittableOnly } from '../../common/decorators/omittable-only.decorator';
import { MAINLAND_PHONE_PATTERN } from '../sms/sms.constants';

export enum PhoneChangeReason {
  NORMAL = 'NORMAL',
  LOST = 'LOST',
  SUSPECTED = 'SUSPECTED',
}

export enum PhoneIdentityCheck {
  ORIGINAL_DOCUMENT = 'ORIGINAL_DOCUMENT',
  TEAM_ID_AND_WITNESS = 'TEAM_ID_AND_WITNESS',
}

export enum PhoneChangeStatus {
  NONE = 'NONE',
  PENDING = 'PENDING',
  VERIFIED = 'VERIFIED',
  INVALID = 'INVALID',
  APPLIED = 'APPLIED',
}

export class MemberPhoneReviewDto {
  @ApiPropertyOptional({ description: '本次操作编号，提交失联时供原操作人回读', format: 'uuid' })
  @OmittableOnly()
  @IsUUID('4')
  operationKey?: string;
}

export class MemberPhoneIsolationDto {
  @ApiProperty({ description: '当面核对后手工输入的完整队员编号' })
  @IsString()
  @Matches(/^[A-Za-z0-9-]{1,32}$/)
  memberNo!: string;

  @ApiProperty({ description: '核对页返回的账号版本' })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  expectedVersion!: string;

  @ApiProperty({ description: '当前管理员专用于协助换号的密码二次验证凭据' })
  @IsString()
  @Length(1, 4096)
  stepUpToken!: string;
}

export class MemberPhoneChangeDto extends MemberPhoneIsolationDto {
  @ApiProperty({ description: '本次操作唯一编号', format: 'uuid' })
  @IsUUID('4')
  operationKey!: string;

  @ApiProperty({ description: '新登录手机号，须由队员本人在手机端核验' })
  @IsString()
  @Matches(MAINLAND_PHONE_PATTERN)
  phone!: string;

  @ApiProperty({ enum: PhoneChangeReason, description: '本人换号、原号遗失、疑似错绑' })
  @IsEnum(PhoneChangeReason)
  reason!: PhoneChangeReason;

  @ApiProperty({
    enum: PhoneIdentityCheck,
    description: '当面核验证件原件，或队员证及见证人双重核实',
  })
  @IsEnum(PhoneIdentityCheck)
  identityCheck!: PhoneIdentityCheck;

  @ApiProperty({ description: '已经核实密码风险、现有授权和全部保留的第三方登录均属于本人' })
  @Equals(true)
  accessReviewed!: boolean;
}

export class MemberPhoneReviewResponseDto {
  @ApiProperty({ description: '与队员详情核对的绑定账号标识' }) userId!: string;
  @ApiProperty() memberNo!: string;
  @ApiProperty() realName!: string;
  @ApiProperty() maskedPhone!: string;
  @ApiProperty() disabled!: boolean;
  @ApiProperty() isolated!: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: '本轮隔离版本，仅用于单独解除已核实错绑的第三方身份',
  })
  isolationVersion!: string | null;
  @ApiProperty() wechatBound!: boolean;
  @ApiProperty() wecomBound!: boolean;
  @ApiProperty({ type: String, nullable: true }) wechatMasked!: string | null;
  @ApiProperty({ type: String, nullable: true }) wecomMasked!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) wecomBoundAt!: Date | null;
  @ApiProperty({ type: [String] }) roleNames!: string[];
  @ApiProperty() expectedVersion!: string;
  @ApiProperty({ enum: PhoneChangeStatus }) verification!: PhoneChangeStatus;
}

export class MemberPhoneChallengeResponseDto {
  @ApiProperty({ description: '短信有效秒数，提交还须在本次管理员二次验证过期前完成' })
  expiresInSeconds!: number;
}
