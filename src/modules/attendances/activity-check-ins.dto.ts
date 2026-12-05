import { ApiProperty } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';

// Admin 打卡证据列表只使用统一 page/pageSize 分页，不扩展任何筛选字段。
export class ListActivityCheckInsQueryDto extends PaginationQueryDto {}

export class AdminActivityCheckInMemberDto {
  @ApiProperty({ description: '队员 Member.id' })
  id!: string;

  @ApiProperty({ description: '队员业务编号' })
  memberNo!: string;

  @ApiProperty({ description: '队员真实姓名', example: '张三' })
  realName!: string;

  @ApiProperty({ description: '队员外号(队内称呼)', nullable: true, type: String })
  nickname!: string | null;

  @ApiProperty({
    description: '统一展示标签 `编号 · 姓名(外号)`;外号为空时不带括号',
    example: 'M-0001 · 张三(老张)',
  })
  label!: string;
}

// Admin 证据复核安全视图。原始坐标、定位精度与顶层 memberId 永不返回。
export class AdminActivityCheckInListItemDto {
  @ApiProperty({ description: '打卡证据主键(cuid)' })
  id!: string;

  @ApiProperty({ description: '活动 Activity.id' })
  activityId!: string;

  @ApiProperty({ description: '打卡所属 ActivityRegistration.id' })
  registrationId!: string;

  @ApiProperty({ description: '队员最小摘要', type: () => AdminActivityCheckInMemberDto })
  member!: AdminActivityCheckInMemberDto;

  @ApiProperty({ description: '服务端签到时间(ISO 8601)' })
  checkInAt!: Date;

  @ApiProperty({ description: '服务端首次签退时间(ISO 8601)', nullable: true, type: Date })
  checkOutAt!: Date | null;

  @ApiProperty({
    description: '签到点到活动坐标距离(米；Decimal 字符串)',
    nullable: true,
    type: String,
  })
  checkInDistance!: string | null;

  @ApiProperty({
    description: '签退点到活动坐标距离(米；Decimal 字符串)',
    nullable: true,
    type: String,
  })
  checkOutDistance!: string | null;

  @ApiProperty({ description: '签到时活动坐标是否完整有效并完成 geofence 计算' })
  geoVerified!: boolean;

  @ApiProperty({ description: '签到时未舍入距离是否严格大于配置半径' })
  outOfRange!: boolean;

  @ApiProperty({ description: '证据创建时间(ISO 8601)' })
  createdAt!: Date;

  @ApiProperty({ description: '证据最近更新时间(ISO 8601)' })
  updatedAt!: Date;
}

// 与既有 AttendanceRecordInputDto 运行时同形的独立 Admin 草稿 DTO；刻意不返回
// contributionPoints，让既有 Sheet submit 继续执行 ContributionRule 预填。
