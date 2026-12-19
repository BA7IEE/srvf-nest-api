import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { ActivityRegistrationQueryService } from './activity-registration-query.service';
import { AppManagedActivityRegistrationsService } from './app-managed-activity-registrations.service';

const actor = { id: 'responsible-user' } as CurrentUserPayload;
const query = { page: 2, pageSize: 10 };
const historicalPosition = { activityPositionId: 'old-1', name: '历史岗位' };

function registration(id: string) {
  return { id, activityId: 'activity', activityPosition: historicalPosition, statusCode: 'pass' };
}

function identity(registrationId: string, sessionId: string, status: string, position: string) {
  return {
    registrationId,
    sessionId,
    currentStatusCode: status,
    session: { name: sessionId, deletedAt: null as Date | null },
    position: { name: position, deletedAt: null as Date | null },
  };
}

function setup() {
  const list = jest.fn();
  const findMany = jest.fn();
  const service = new AppManagedActivityRegistrationsService(
    { list } as never,
    {} as never,
    new ActivityRegistrationQueryService({ activityParticipationIdentity: { findMany } } as never),
  );
  return { service, list, findMany };
}

it('reads actual positions for only the authorized registration page and keeps legacy data', async () => {
  const { service, list, findMany } = setup();
  const records = [registration('multi'), registration('historical'), registration('pending')];
  list.mockResolvedValue({ items: records, total: 21, ...query });
  const deleted = identity('multi', '删除场次', 'pass', '已删除场次岗位');
  deleted.session.deletedAt = new Date();
  const deletedPosition = identity('multi', '晚场', 'settled', '已删除岗位');
  deletedPosition.position.deletedAt = new Date();
  findMany.mockResolvedValue([
    identity('multi', '早场', 'pass', '引导'),
    identity('multi', '中场', 'attended', '秩序'),
    identity('multi', '晚场候补', 'waitlisted', '志愿岗位'),
    identity('multi', '另场未录取', 'not_selected', '志愿岗位'),
    deleted,
    deletedPosition,
    identity('pending', '另一场', 'pending', '不能推测已录取'),
  ]);

  const result = await service.list('activity', query, actor);

  expect(list).toHaveBeenCalledWith('activity', query, actor, 'managed');
  expect(findMany).toHaveBeenCalledTimes(1);
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { activityId: 'activity', registrationId: { in: ['multi', 'historical', 'pending'] } },
      orderBy: [{ session: { sortOrder: 'asc' } }, { sessionId: 'asc' }],
    }),
  );
  expect(result).toMatchObject({ total: 21, ...query });
  expect(result.items[0].sessionResults).toEqual([
    { sessionId: '早场', sessionName: '早场', statusCode: 'allocated', positionName: '引导' },
    { sessionId: '中场', sessionName: '中场', statusCode: 'allocated', positionName: '秩序' },
    {
      sessionId: '晚场候补',
      sessionName: '晚场候补',
      statusCode: 'waitlisted',
      positionName: null,
    },
    {
      sessionId: '另场未录取',
      sessionName: '另场未录取',
      statusCode: 'unallocated',
      positionName: null,
    },
    { sessionId: '晚场', sessionName: '晚场', statusCode: 'allocated', positionName: null },
  ]);
  expect(result.items[1].activityPosition).toEqual(historicalPosition);
  expect(result.items[1]).not.toHaveProperty('sessionResults');
  expect(result.items[2].sessionResults).toEqual([]);
});

it('skips the canonical lookup when authorization fails', async () => {
  const { service, list, findMany } = setup();
  const denied = new Error('managed scope denied');
  list.mockRejectedValue(denied);

  await expect(service.list('activity', query, actor)).rejects.toBe(denied);
  expect(findMany).not.toHaveBeenCalled();
});

it('does not query identities for an empty page', async () => {
  const { service, list, findMany } = setup();
  list.mockResolvedValue({ items: [], total: 0, ...query });

  await expect(service.list('activity', query, actor)).resolves.toEqual({
    items: [],
    total: 0,
    ...query,
  });
  expect(findMany).not.toHaveBeenCalled();
});
