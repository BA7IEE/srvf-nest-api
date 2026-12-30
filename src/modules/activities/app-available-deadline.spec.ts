import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { AppActivitiesService } from './app-activities.service';
import { ActivityParticipationPolicy } from './activity-participation-policy';
import { memberActivityVisibilityWhere } from './app-activity-visibility';

describe('开放报名列表与提交边界', () => {
  const now = new Date('2026-12-28T15:30:00Z');
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('按成员范围、截止和结束时间过滤后才分页，计数与列表共用条件', async () => {
    const findMany = jest
      .fn<Promise<never[]>, [Prisma.ActivityFindManyArgs]>()
      .mockResolvedValue([]);
    const count = jest.fn<Promise<number>, [Prisma.ActivityCountArgs]>().mockResolvedValue(2);
    const scope = {
      global: false,
      hasPermission: true,
      organizationIds: ['unit'],
      activityIds: [],
    };
    const service = new AppActivitiesService(
      {
        activity: { findMany, count },
        $transaction: (items: Promise<unknown>[]) => Promise.all(items),
      } as never,
      {} as never,
      new ActivityParticipationPolicy(),
      {} as never,
      {} as never,
      { getActivityManagementScope: () => Promise.resolve(scope) } as never,
    );
    const result = await service.listAvailableForMember('member', { page: 3, pageSize: 1 }, {
      memberId: 'member',
    } as CurrentUserPayload);
    const args = findMany.mock.calls[0][0];
    expect(args).toMatchObject({
      skip: 2,
      take: 1,
      where: {
        statusCode: 'published',
        isPublicRegistration: true,
        OR: [{ registrationModeCode: null }, { registrationModeCode: 'open_apply' }],
        endAt: { gte: now },
        AND: [
          memberActivityVisibilityWhere('member', now, scope),
          { OR: [{ visibilityCode: null }, { visibilityCode: { not: 'invitation' } }] },
          { OR: [{ registrationDeadline: null }, { registrationDeadline: { gte: now } }] },
        ],
      },
    });
    expect(count.mock.calls[0][0].where).toBe(args.where);
    expect(result).toEqual({ items: [], page: 3, pageSize: 1, total: 2 });
  });

  it.each([
    [null, true],
    [-1, false],
    [0, true],
    [1, true],
  ] as const)('截止偏移 %s 毫秒', (offset, allowed) => {
    const input = {
      statusCode: 'published',
      isPublicRegistration: true,
      registrationModeCode: null,
      visibilityCode: null,
      endAt: now,
      registrationDeadline: offset === null ? null : new Date(+now + offset),
    };
    expect(new ActivityParticipationPolicy().canRegisterSelf(input, now).allowed).toBe(allowed);
  });
});
