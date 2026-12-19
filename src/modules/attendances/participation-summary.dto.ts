import { ApiProperty } from '@nestjs/swagger';

import { MemberParticipationLedgerTotalsDto } from './participation-ledger-totals.dto';

// Admin member-axis DTO。App DTO 物理独立，不通过继承/Pick/Omit 复用。
export class MemberParticipationSummaryDto {
  @ApiProperty({ description: '队员 Member.id' })
  memberId!: string;

  @ApiProperty({
    description: '当前正式服务时长（小时）。启用正式认定后按有效秒合计，含已生效更正。',
    type: String,
  })
  totalServiceHours!: string;

  @ApiProperty({ description: '有已入账分录的活动数，按活动去重' })
  activityCount!: number;

  @ApiProperty({ description: '已入账记录数，按认定版本和账本日期去重' })
  recordCount!: number;

  @ApiProperty({
    description: '生涯累计贡献值（合计已入账贡献净额，含冲正）',
    type: String,
  })
  contributionPoints!: string;

  @ApiProperty({
    description: '基础分录和在途小计，当前正式时长见 totalServiceHours。无数据均为 "0"',
    type: () => MemberParticipationLedgerTotalsDto,
  })
  ledgerTotals!: MemberParticipationLedgerTotalsDto;
}
