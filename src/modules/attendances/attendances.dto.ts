import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { MemberParticipationLedgerTotalsDto } from './participation-ledger-totals.dto';

export class ActivityIdParamDto {
  @ApiProperty({
    description: '父资源 Activity.id',
    minLength: 8,
    maxLength: 64,
  })
  @IsString()
  @Length(8, 64)
  activityId!: string;
}

export class MemberContributionSummaryDto {
  @ApiProperty({ description: '队员 Member.id' })
  memberId!: string;

  @ApiProperty({
    description: '生涯累计贡献值（Decimal string；仅已生效账本记分，不二次封顶）',
    type: 'string',
  })
  contributionPoints!: string;

  @ApiProperty({
    description: '账本口径两轴小计(已生效 / 在途);恒存在,无数据时四个值均为 "0"',
    type: () => MemberParticipationLedgerTotalsDto,
  })
  ledgerTotals!: MemberParticipationLedgerTotalsDto;
}
