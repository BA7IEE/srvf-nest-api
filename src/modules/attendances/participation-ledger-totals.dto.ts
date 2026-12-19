import { ApiProperty } from '@nestjs/swagger';

/** 基础分录与在途分开统计。原始分录用于追溯，当前正式时长见汇总的 totalServiceHours。 */
export class MemberParticipationLedgerTotalsDto {
  @ApiProperty({
    description: '已入账基础时长（小时），不反映独立的时长更正;无数据恒为 "0"',
    type: 'string',
    example: '6',
  })
  committedServiceHours!: string;

  @ApiProperty({
    description: '已生效(committed 批次)贡献值小计(credited 口径,封顶后);无数据恒为 "0"',
    type: 'string',
    example: '3',
  })
  committedContributionPoints!: string;

  @ApiProperty({
    description:
      '在途(批次停在 preparing / ready,已终审待入账)服务时长小计;无数据恒为 "0",不是 null',
    type: 'string',
    example: '2',
  })
  inFlightServiceHours!: string;

  @ApiProperty({
    description: '在途(批次停在 preparing / ready,已终审待入账)贡献值小计;无数据恒为 "0"',
    type: 'string',
    example: '1',
  })
  inFlightContributionPoints!: string;
}
