import type { Prisma } from '@prisma/client';
import type { ActivityCoverKeySource } from './activity-image-signing.service';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { AppMyRegistrationsService } from '../activity-registrations/app-my-registrations.service';
import { AppMyActivitiesService } from './app-my-activities.service';
import { memberActivityVisibilityWhere } from './app-activity-visibility';

const viewer = { id: 'login', memberId: 'viewer', role: 'USER' } as CurrentUserPayload;
const page = { page: 1, pageSize: 12 };
const now = new Date('2026-12-15T10:15:00Z');

function personalLists() {
  const rows = ['allowed', 'restricted', 'staff'].map((id) => ({
    id,
    title: 'title-' + id,
    startAt: new Date('2026-12-01T00:00:00Z'),
    endAt: new Date('2026-12-01T01:00:00Z'),
    statusCode: 'published',
    coverImageKey: 'cover-' + id,
    location: 'address-' + id,
    activityPlaces: [
      {
        sessionId: null,
        visibilityCode: id === 'staff' ? 'staff' : 'public',
        addressText: 'address-' + id,
      },
    ],
    responsibilityAssignments: [],
    registrations: [{ id: 'pass-' + id }],
    participationIdentities: [],
  }));
  const registrations = rows.map(({ id, startAt }) => ({
    id: 'pass-' + id,
    activityId: id,
    registeredAt: startAt,
    createdAt: startAt,
    statusCode: 'pass',
  }));
  const scope = {
    global: false,
    hasPermission: true,
    organizationIds: [],
    activityIds: ['managed'],
  };
  const authz = { getActivityManagementScope: jest.fn().mockResolvedValue(scope) };
  const hidden = new Set(['restricted']);
  const findMany = jest.fn(({ where }: { where: Prisma.ActivityWhereInput }) => {
    if (where.statusCode === undefined) return Promise.resolve(rows);
    expect(where).toEqual({
      id: { in: rows.map(({ id }) => id) },
      deletedAt: null,
      statusCode: 'published',
      ...memberActivityVisibilityWhere('viewer', now, scope),
    });
    return Promise.resolve(rows.filter(({ id }) => !hidden.has(id)));
  });
  const invitations = jest.fn().mockResolvedValue([]);
  const tx = { activity: { findMany }, activityInvitation: { findMany: invitations } };
  const prisma = {
    $transaction: jest.fn((read: (db: typeof tx) => unknown) => read(tx)),
    activityRegistration: {
      groupBy: jest.fn().mockResolvedValue(registrations.map(({ activityId }) => ({ activityId }))),
      findMany: jest.fn().mockResolvedValue(registrations),
    },
    activity: { findMany },
  };
  const images = {
    signCover: jest.fn(({ coverImageKey }: ActivityCoverKeySource) =>
      Promise.resolve({ coverImageUrl: coverImageKey }),
    ),
  };
  const activities = new AppMyActivitiesService(prisma as never, images as never, authz as never);
  const service = new AppMyRegistrationsService(
    {
      resolve: () => Promise.resolve({ canUseApp: true, member: { id: viewer.memberId } }),
    } as never,
    {
      listMy: () => Promise.resolve({ ...page, items: registrations, total: registrations.length }),
    } as never,
    activities,
    prisma as never,
    {} as never,
    images as never,
  );
  return { service, hidden, images, authz, findMany, rows, invitations };
}

describe('Current media on personal history', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each(['activities', 'registrations'])(
    'preserves %s history but clears an invitation that expired during the read',
    async (route) => {
      const { service, images, findMany, rows } = personalLists();
      const pending = { statusCode: 'pending', expiresAt: new Date(now.getTime() + 10) };
      const media = rows.map((row, index) => ({
        ...row,
        visibilityCode: 'invitation',
        invitations: index === 0 ? [pending] : [pending, { ...pending, statusCode: 'accepted' }],
      }));
      findMany.mockImplementation(({ where }) => {
        if (where.statusCode === undefined) return Promise.resolve(rows);
        jest.setSystemTime(pending.expiresAt);
        return Promise.resolve(media);
      });
      if (route === 'activities') {
        const result = await service.listMyActivitiesForApp(page, viewer);
        expect(result.total).toBe(3);
        expect(
          result.items.map(({ coverImageUrl, location }) => [coverImageUrl, location]),
        ).toEqual([
          [null, ''],
          ['cover-restricted', 'address-restricted'],
          ['cover-staff', ''],
        ]);
        expect(result.items[0]).toMatchObject({
          myRegistrationId: 'pass-allowed',
          myRegistrationStatusCode: 'pass',
        });
      } else {
        const result = await service.listMyForApp(page, viewer);
        expect(result.total).toBe(3);
        expect(result.items.map((item) => item.activityCoverImageUrl)).toEqual([
          null,
          'cover-restricted',
          'cover-staff',
        ]);
        expect(result.items[0]).toMatchObject({ id: 'pass-allowed', statusCode: 'pass' });
      }
      expect(images.signCover.mock.calls.map(([row]) => row.coverImageKey)).toEqual([
        'cover-restricted',
        'cover-staff',
      ]);
      expect(findMany).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['activities', 'registrations'])(
    '批量查询 %s 时本人最后一份跨部门邀请刚好到期，保留记录和独立资格',
    async (route) => {
      const { service, images, invitations, findMany, rows } = personalLists();
      const expiresAt = new Date(+now + 17);
      const pending = {
        activityId: 'allowed',
        statusCode: 'pending',
        id: 'inv',
        sessionId: null,
        positionId: null,
        expiresAt,
      };
      invitations.mockResolvedValue([
        { ...pending, id: 'first', expiresAt: new Date(+now + 1) },
        pending,
      ]);
      findMany.mockImplementation(({ where }) => {
        if (where.statusCode === undefined) return Promise.resolve(rows);
        expect(where.OR).toContainEqual({
          visibilityCode: 'department',
          statusCode: 'published',
          id: { in: ['allowed'] },
        });
        jest.setSystemTime(expiresAt);
        return Promise.resolve(
          rows.map((row) => ({ ...row, visibilityCode: 'department', invitations: [] })),
        );
      });
      if (route === 'activities') {
        const result = await service.listMyActivitiesForApp(page, viewer);
        expect(result.total).toBe(3);
        expect(result.items[0]).toMatchObject({
          coverImageUrl: null,
          location: '',
          myRegistrationStatusCode: 'pass',
        });
      } else {
        const result = await service.listMyForApp(page, viewer);
        expect(result.total).toBe(3);
        expect(result.items[0]).toMatchObject({ activityCoverImageUrl: null, statusCode: 'pass' });
      }
      expect(invitations).toHaveBeenCalledTimes(1);
      expect(images.signCover.mock.calls.map(([row]) => row.coverImageKey)).toEqual([
        'cover-restricted',
        'cover-staff',
      ]);
    },
  );

  it('never borrows another linked member’s scope after an identity mismatch', async () => {
    const { service, images, authz } = personalLists();
    const mismatch = { ...viewer, memberId: 'different' };
    const mine = await service.listMyActivitiesForApp(page, mismatch);
    const registrations = await service.listMyForApp(page, mismatch);
    expect(mine.items.map((row) => [row.coverImageUrl, row.location])).toEqual(
      Array(3).fill([null, '']),
    );
    expect(registrations.items.map((row) => row.activityCoverImageUrl)).toEqual([null, null, null]);
    expect(authz.getActivityManagementScope).not.toHaveBeenCalled();
    expect(images.signCover).not.toHaveBeenCalled();
  });

  it.each(['activities', 'registrations'])(
    'keeps the whole %s page but signs only readable activities',
    async (route) => {
      const { service, hidden, images, authz, findMany } = personalLists();
      const read = () =>
        route === 'activities'
          ? service.listMyActivitiesForApp(page, viewer)
          : service.listMyForApp(page, viewer);
      const before = await read();
      expect(before.total).toBe(3);
      expect(before.items.map((row) => row.activityId)).toEqual(['allowed', 'restricted', 'staff']);
      expect(before.items[1]).toMatchObject(
        route === 'activities'
          ? {
              coverImageUrl: null,
              location: '',
              myRegistrationId: 'pass-restricted',
              myRegistrationStatusCode: 'pass',
              title: 'title-restricted',
            }
          : {
              activityCoverImageUrl: null,
              id: 'pass-restricted',
              statusCode: 'pass',
              activityTitle: 'title-restricted',
            },
      );
      if (route === 'activities') {
        expect(before.items[0]).toMatchObject({ location: 'address-allowed' });
        expect(before.items[2]).toMatchObject({ location: '', coverImageUrl: 'cover-staff' });
      }
      expect(images.signCover.mock.calls.map(([row]) => row.coverImageKey)).toEqual([
        'cover-allowed',
        'cover-staff',
      ]);
      expect(authz.getActivityManagementScope).toHaveBeenCalledTimes(1);
      expect(findMany).toHaveBeenCalledTimes(2);

      hidden.delete('restricted');
      hidden.add('allowed');
      images.signCover.mockClear();
      const after = await read();
      expect(after.total).toBe(3);
      expect(after.items[1]).toMatchObject(
        route === 'activities'
          ? { location: 'address-restricted', coverImageUrl: 'cover-restricted' }
          : { activityCoverImageUrl: 'cover-restricted' },
      );
      expect(images.signCover.mock.calls.map(([row]) => row.coverImageKey)).toEqual([
        'cover-restricted',
        'cover-staff',
      ]);
      expect(authz.getActivityManagementScope).toHaveBeenCalledTimes(2);
      expect(findMany).toHaveBeenCalledTimes(4);
    },
  );
});
