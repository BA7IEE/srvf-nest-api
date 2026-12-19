import type { Prisma } from '@prisma/client';
import { rescheduledRecipients } from './activity-notification-reschedule';

describe('N16 变更审核通过时按本人受影响的时间筛选', () => {
  const activity = { startAt: '2026-07-08T08:00:00Z', endAt: '2026-07-10T18:00:00Z' };
  const first = {
    sessionId: 'a',
    statusCode: 'scheduled',
    startAt: activity.startAt,
    endAt: '2026-07-08T12:00:00Z',
  };
  const other = { ...first, sessionId: 'b' };
  const base = { activity, sessions: [first, other] };
  function fixture() {
    const findMany = jest
      .fn()
      .mockResolvedValue([{ memberId: 'one' }, { memberId: 'one' }, { memberId: 'two' }]);
    const tx = {
      activityParticipationIdentity: { findMany },
    } as unknown as Prisma.TransactionClient;
    return { tx, findMany };
  }

  it('活动本身改期沿用整场冻结名单', async () => {
    const { tx, findMany } = fixture();
    const proposal = { base, ...base, activity: { ...activity, endAt: '2026-07-11T12:00:00Z' } };
    expect(await rescheduledRecipients(tx, 'act', proposal)).toBe('all');
    expect(findMany).not.toHaveBeenCalled();
  });
  it('正文、地点、不同写法的同一时刻、新建及取消场次都不单独触发改期', async () => {
    const { tx, findMany } = fixture();
    const proposal = {
      base,
      activity: { ...activity, location: '新地点', content: '修改正文' },
      sessions: [
        { ...first, startAt: '2026-07-08T16:00:00+08:00' },
        { ...other, statusCode: 'cancelled', endAt: '2026-07-08T13:00:00Z' },
        { ...first, sessionId: null },
        { ...other, sessionId: 'new' },
      ],
    };
    expect(await rescheduledRecipients(tx, 'act', proposal)).toEqual(new Set());
    expect(findMany).not.toHaveBeenCalled();
  });
  it('部分场次改期，仅取改期场次仍在册的人，按人去重', async () => {
    const { tx, findMany } = fixture();
    const proposal = {
      base,
      activity,
      sessions: [other, { ...first, endAt: '2026-07-08T12:00:01Z' }],
    };
    expect(await rescheduledRecipients(tx, 'act', proposal)).toEqual(new Set(['one', 'two']));
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        activityId: 'act',
        sessionId: { in: ['a'] },
        currentStatusCode: { in: ['pending', 'waitlisted', 'pass', 'attended', 'settled'] },
      },
      select: { memberId: true },
    });
  });
});
