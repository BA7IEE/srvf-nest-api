import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const ACTIVITY_CHECK_IN_RAW_RESPONSE_DENIED_FIELDS = [
  'checkInLongitude',
  'checkInLatitude',
  'checkInAccuracy',
  'checkOutLongitude',
  'checkOutLatitude',
  'checkOutAccuracy',
  'deletedAt',
] as const;

// App 与 Admin 列表都不得把 ActivityCheckIn.memberId 作为顶层字段回显。Admin 只在
// member 摘要中返回 Member.id；draft 则按冻结契约显式返回 memberId。
export const ACTIVITY_CHECK_IN_RESPONSE_DENIED_FIELDS = [
  'memberId',
  ...ACTIVITY_CHECK_IN_RAW_RESPONSE_DENIED_FIELDS,
] as const;

export const ADMIN_ACTIVITY_CHECK_IN_LIST_RESPONSE_FIELDS = [
  'id',
  'activityId',
  'registrationId',
  'member',
  'checkInAt',
  'checkOutAt',
  'checkInDistance',
  'checkOutDistance',
  'geoVerified',
  'outOfRange',
  'createdAt',
  'updatedAt',
] as const;

export const ADMIN_ACTIVITY_CHECK_IN_MEMBER_RESPONSE_FIELDS = [
  'id',
  'memberNo',
  'realName',
  'nickname',
  'label',
] as const;

export interface AdminActivityCheckInListRow {
  id: string;
  activityId: string;
  registrationId: string;
  memberId: string;
  checkInAt: Date;
  checkOutAt: Date | null;
  checkInDistance: Prisma.Decimal | null;
  checkOutDistance: Prisma.Decimal | null;
  geoVerified: boolean;
  outOfRange: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export const ADMIN_ACTIVITY_CHECK_IN_MEMBER_SELECT = {
  id: true,
  memberNo: true,
  realName: true,
  nickname: true,
} as const satisfies Prisma.MemberSelect;

export type AdminActivityCheckInMemberRow = Prisma.MemberGetPayload<{
  select: typeof ADMIN_ACTIVITY_CHECK_IN_MEMBER_SELECT;
}>;

function assertRecord(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} field policy mismatch`);
  }
}

function assertExactFields(
  payload: Record<string, unknown>,
  expectedFields: readonly string[],
  label: string,
): void {
  const actual = Object.keys(payload).sort();
  const expected = [...expectedFields].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} field policy mismatch`);
  }
}

function assertDeniedFields(
  payload: Record<string, unknown>,
  deniedFields: readonly string[],
  label: string,
): void {
  for (const denied of deniedFields) {
    if (Object.prototype.hasOwnProperty.call(payload, denied)) {
      throw new Error(`${label} contains denied field:${denied}`);
    }
  }
}

// Safe select 与响应 allowlist 的单一权威。Presenter 在返回前执行精确字段断言，避免未来
// mapper 扩展时把原始坐标、accuracy 或 memberId 悄悄带入 App/Admin surface。
@Injectable()
export class ActivityCheckInFieldPolicy {
  assertAdminListItemResponse(payload: Record<string, unknown>): void {
    assertExactFields(
      payload,
      ADMIN_ACTIVITY_CHECK_IN_LIST_RESPONSE_FIELDS,
      'Admin activity check-in list item response',
    );
    assertDeniedFields(
      payload,
      ACTIVITY_CHECK_IN_RESPONSE_DENIED_FIELDS,
      'Admin activity check-in list item response',
    );
    assertRecord(payload.member, 'Admin activity check-in member response');
    assertExactFields(
      payload.member,
      ADMIN_ACTIVITY_CHECK_IN_MEMBER_RESPONSE_FIELDS,
      'Admin activity check-in member response',
    );
    assertDeniedFields(
      payload.member,
      ACTIVITY_CHECK_IN_RAW_RESPONSE_DENIED_FIELDS,
      'Admin activity check-in member response',
    );
  }
}
