import { Prisma } from '@prisma/client';
import {
  ACTIVITY_CHECK_IN_RESPONSE_DENIED_FIELDS,
  ADMIN_ACTIVITY_CHECK_IN_LIST_RESPONSE_FIELDS,
  ADMIN_ACTIVITY_CHECK_IN_MEMBER_RESPONSE_FIELDS,
  ActivityCheckInFieldPolicy,
  type AdminActivityCheckInListRow,
  type AdminActivityCheckInMemberRow,
} from './activity-check-in-field-policy';
import { ActivityCheckInPresenter } from './activity-check-in-presenter';
import { memberIdentityData } from '../../../test/helpers/member-identity.fixture';

describe('ActivityCheckInFieldPolicy + Presenter', () => {
  const fieldPolicy = new ActivityCheckInFieldPolicy();
  const presenter = new ActivityCheckInPresenter(fieldPolicy);
  const t0 = new Date('2026-07-15T08:00:00.000Z');
  const t1 = new Date('2026-07-15T09:00:00.000Z');
  const appRow: Omit<AdminActivityCheckInListRow, 'memberId'> = {
    id: 'checkin-1',
    activityId: 'activity-1',
    registrationId: 'registration-1',
    checkInAt: t0,
    checkOutAt: t1,
    checkInDistance: new Prisma.Decimal('12.30'),
    checkOutDistance: new Prisma.Decimal('45.67'),
    geoVerified: true,
    outOfRange: false,
    createdAt: t0,
    updatedAt: t1,
  };
  const member: AdminActivityCheckInMemberRow = {
    id: 'member-1',
    memberNo: 'M0001',
    ...memberIdentityData('测试队员'),
    nickname: null,
  };
  const adminRow: AdminActivityCheckInListRow = {
    ...appRow,
    memberId: member.id,
  };

  it('Admin 列表项精确返回 member 摘要与 12 个顶层字段，distance 转 string', () => {
    const dto = presenter.toAdminListItemDto(adminRow, member);

    expect(Object.keys(dto).sort()).toEqual(
      [...ADMIN_ACTIVITY_CHECK_IN_LIST_RESPONSE_FIELDS].sort(),
    );
    expect(Object.keys(dto.member).sort()).toEqual(
      [...ADMIN_ACTIVITY_CHECK_IN_MEMBER_RESPONSE_FIELDS].sort(),
    );
    expect(dto.member).toEqual({
      id: member.id,
      memberNo: member.memberNo,
      realName: member.realName,
      nickname: member.nickname,
      label: `${member.memberNo} · ${member.realName}`,
    });
    expect(dto.checkInDistance).toBe('12.3');
    expect(dto.checkOutDistance).toBe('45.67');
    expect(dto.checkInAt).toBe(t0);
    expect(dto.checkOutAt).toBe(t1);
    for (const denied of ACTIVITY_CHECK_IN_RESPONSE_DENIED_FIELDS) {
      expect(dto).not.toHaveProperty(denied);
    }
  });

  it('Admin 列表 nullable distance/checkOut 映射为 null', () => {
    expect(
      presenter.toAdminListItemDto(
        {
          ...adminRow,
          checkOutAt: null,
          checkInDistance: null,
          checkOutDistance: null,
        },
        member,
      ),
    ).toMatchObject({ checkOutAt: null, checkInDistance: null, checkOutDistance: null });
  });

  it('Admin 列表 FieldPolicy 对顶层 raw/accuracy 与 member 摘要扩字段 fail closed', () => {
    const dto = presenter.toAdminListItemDto(adminRow, member);
    expect(() =>
      fieldPolicy.assertAdminListItemResponse({
        ...dto,
        checkInAccuracy: '3.00',
      }),
    ).toThrow('Admin activity check-in list item response field policy mismatch');
    expect(() =>
      fieldPolicy.assertAdminListItemResponse({
        ...dto,
        member: { ...dto.member, phone: '13800000000' },
      }),
    ).toThrow('Admin activity check-in member response field policy mismatch');
  });

  it('Admin 列表 member 批量 join 错配时 fail closed', () => {
    expect(() => presenter.toAdminListItemDto(adminRow, { ...member, id: 'member-2' })).toThrow(
      'Activity check-in member join mismatch',
    );
  });
});
