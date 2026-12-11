import { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { ADMIN_ACTIVITY_CHECK_IN_MEMBER_SELECT } from './activity-check-in-field-policy';
import { ActivityCheckInQueryService } from './activity-check-in-query.service';
import { memberIdentityData } from '../../../test/helpers/member-identity.fixture';

type PrismaMock = ReturnType<typeof makePrismaMock>;

function makePrismaMock() {
  const prisma = {
    activity: { findFirst: jest.fn() },
    activityCheckIn: { findMany: jest.fn(), count: jest.fn() },
    participantServiceSegmentRevision: { findMany: jest.fn(), count: jest.fn() },
    activityRegistration: { findMany: jest.fn() },
    member: { findMany: jest.fn() },
    $transaction: jest.fn((operations: Array<Promise<unknown>>) => Promise.all(operations)),
  };
  return prisma;
}

function makePresenterMock() {
  return {
    toAdminListItemDto: jest.fn(
      (row: Record<string, unknown>, member: Record<string, unknown>) => ({
        id: row.id,
        activityId: row.activityId,
        registrationId: row.registrationId,
        member,
        checkInAt: row.checkInAt,
        checkOutAt: row.checkOutAt,
        checkInDistance: (row.checkInDistance as Prisma.Decimal | null)?.toString() ?? null,
        checkOutDistance: (row.checkOutDistance as Prisma.Decimal | null)?.toString() ?? null,
        geoVerified: row.geoVerified,
        outOfRange: row.outOfRange,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }),
    ),
    toAttendanceSheetDraftRecordDto: jest.fn(
      (row: Record<string, unknown>, endAt: Date, roleCode: string) => {
        const checkOutAt = (row.checkOutAt as Date | null) ?? endAt;
        return {
          record: {
            memberId: row.memberId,
            roleCode,
            checkInAt: row.checkInAt,
            checkOutAt,
            serviceHours: 1,
            attendanceStatusCode: 'present' as const,
            registrationId: row.registrationId,
          },
          flag: {
            registrationId: row.registrationId,
            memberId: row.memberId,
            noCheckOut: row.checkOutAt === null,
            outOfRange: row.outOfRange,
            unverified: row.geoVerified === false,
          },
        };
      },
    ),
    toAttendanceSheetDraftAbsentRegistrationDto: jest.fn(
      (registration: Record<string, unknown>, member: Record<string, unknown>) => ({
        registrationId: registration.id,
        memberId: member.id,
        memberNo: member.memberNo,
        realName: member.realName,
        nickname: member.nickname ?? null,
        label: `${String(member.memberNo)} · ${String(member.realName)}`,
      }),
    ),
    toAttendanceSheetDraftDto: jest.fn(
      (
        activityId: string,
        mapped: Array<{ record: unknown; flag: unknown }>,
        absentRegistrations: unknown[],
      ) => ({
        activityId,
        records: mapped.map(({ record }) => record),
        flags: mapped.map(({ flag }) => flag),
        absentRegistrations,
      }),
    ),
  };
}

function makeService(prisma: PrismaMock, presenter = makePresenterMock()) {
  return {
    service: new ActivityCheckInQueryService(prisma as never, presenter as never),
    presenter,
  };
}

const ACTIVITY = { id: 'activity-1', endAt: new Date('2026-07-15T12:00:00.000Z') };
const MEMBER_A = { id: 'member-a', memberNo: 'M-A', ...memberIdentityData('Member A') };
const MEMBER_B = { id: 'member-b', memberNo: 'M-B', ...memberIdentityData('Member B') };

describe('ActivityCheckInQueryService', () => {
  describe('v1.1 official segment reads', () => {
    function officialSegment(params: {
      id: string;
      memberId: string;
      registrationId: string;
      createdAt: Date;
      checkOutAt?: Date | null;
      outOfRange?: boolean;
    }) {
      return {
        id: params.id,
        createdAt: params.createdAt,
        updatedAt: params.createdAt,
        checkInAt: new Date('2026-07-15T08:00:00.000Z'),
        checkOutAt:
          params.checkOutAt === undefined
            ? new Date('2026-07-15T10:00:00.000Z')
            : params.checkOutAt,
        sourceCheckInEvent: {
          distance: new Prisma.Decimal('3.21'),
          geoVerified: true,
          outOfRange: params.outOfRange ?? false,
        },
        sourceCloseEvent:
          params.checkOutAt === null
            ? null
            : { distance: null, geoVerified: true, outOfRange: false },
        identity: {
          activityId: ACTIVITY.id,
          registrationId: params.registrationId,
          memberId: params.memberId,
        },
      };
    }

    it('list 改读当前官方段，不再查询 ActivityCheckIn', async () => {
      const prisma = makePrismaMock();
      const { service } = makeService(prisma);
      const newer = officialSegment({
        id: 'seg-new',
        memberId: MEMBER_A.id,
        registrationId: 'reg-a',
        createdAt: new Date('2026-07-15T09:00:00.000Z'),
      });
      const older = officialSegment({
        id: 'seg-old',
        memberId: MEMBER_B.id,
        registrationId: 'reg-b',
        createdAt: new Date('2026-07-15T08:00:00.000Z'),
      });
      prisma.activity.findFirst.mockResolvedValue(ACTIVITY);
      prisma.participantServiceSegmentRevision.findMany.mockResolvedValue([newer, older]);
      prisma.participantServiceSegmentRevision.count.mockResolvedValue(2);
      prisma.member.findMany.mockResolvedValue([MEMBER_A, MEMBER_B]);

      const page = await service.list(ACTIVITY.id, { page: 1, pageSize: 20 });

      expect(prisma.activityCheckIn.findMany).not.toHaveBeenCalled();
      expect(prisma.participantServiceSegmentRevision.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.participantServiceSegmentRevision.count).toHaveBeenCalledTimes(1);
      expect(page.total).toBe(2);
      expect(page.items).toHaveLength(2);
      expect(page.items[0]).toMatchObject({
        id: 'seg-new',
        registrationId: 'reg-a',
        checkInDistance: '3.21',
      });
    });

    it('only opted-in reads label an official zero-hour early departure with a closing event', async () => {
      const prisma = makePrismaMock();
      const { service } = makeService(prisma);
      const segment = officialSegment({
        id: 'early',
        memberId: MEMBER_A.id,
        registrationId: 'reg-a',
        createdAt: new Date('2026-07-15T08:00:00.000Z'),
        checkOutAt: new Date('2026-07-15T08:05:00.000Z'),
      });
      prisma.activity.findFirst.mockResolvedValue(ACTIVITY);
      prisma.participantServiceSegmentRevision.findMany.mockResolvedValue([
        { ...segment, resultCode: 'early_departure_zero' },
        { ...segment, id: 'ordinary', resultCode: 'valid' },
        { ...segment, id: 'old-unclassified' },
        {
          ...segment,
          id: 'incomplete',
          resultCode: 'early_departure_zero',
          sourceCloseEvent: null,
        },
      ]);
      prisma.participantServiceSegmentRevision.count.mockResolvedValue(4);
      prisma.member.findMany.mockResolvedValue([MEMBER_A]);

      const query = { page: 1, pageSize: 20 };
      const defaultPage = await service.list(ACTIVITY.id, query);
      expect(defaultPage.items.every((item) => !Object.hasOwn(item, 'earlyDeparture'))).toBe(true);

      const appPage = await service.list(ACTIVITY.id, query, true);
      expect(appPage.items.filter((item) => item.earlyDeparture).map((item) => item.id)).toEqual([
        'early',
      ]);
      expect(appPage.items[0].checkOutAt).toEqual(segment.checkOutAt);
    });

    it('list 空分页在 v11 下仍执行 members IN []，且不碰 ActivityCheckIn', async () => {
      const prisma = makePrismaMock();
      const { service } = makeService(prisma);
      prisma.activity.findFirst.mockResolvedValue(ACTIVITY);
      prisma.participantServiceSegmentRevision.findMany.mockResolvedValue([]);
      prisma.participantServiceSegmentRevision.count.mockResolvedValue(0);
      prisma.member.findMany.mockResolvedValue([]);

      const page = await service.list(ACTIVITY.id, { page: 1, pageSize: 20 });

      expect(page.total).toBe(0);
      expect(page.items).toEqual([]);
      expect(prisma.member.findMany).toHaveBeenCalledWith({
        where: { id: { in: [] } },
        select: ADMIN_ACTIVITY_CHECK_IN_MEMBER_SELECT,
      });
      expect(prisma.activityCheckIn.findMany).not.toHaveBeenCalled();
    });

    it('activity 不存在先抛 ACTIVITY_NOT_FOUND，不查 page/count/member', async () => {
      const prisma = makePrismaMock();
      prisma.activity.findFirst.mockResolvedValue(null);
      const { service } = makeService(prisma);

      await expect(service.list('activity-missing', { page: 1, pageSize: 20 })).rejects.toEqual(
        new BizException(BizCode.ACTIVITY_NOT_FOUND),
      );
      expect(prisma.activityCheckIn.findMany).not.toHaveBeenCalled();
      expect(prisma.activityCheckIn.count).not.toHaveBeenCalled();
      expect(prisma.member.findMany).not.toHaveBeenCalled();
    });
  });
});
