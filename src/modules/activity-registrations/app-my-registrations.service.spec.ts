import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { AppMyRegistrationsService } from './app-my-registrations.service';

describe('AppMyRegistrationsService: own session results', () => {
  const caller = { id: 'user' } as CurrentUserPayload;
  const findMy = jest.fn();
  const findMany = jest.fn();
  const findActivity = jest.fn();
  const service = new AppMyRegistrationsService(
    { resolve: () => Promise.resolve({ canUseApp: true, member: { id: 'owner' } }) } as never,
    { findMy } as never,
    {} as never,
    {
      activity: { findUniqueOrThrow: findActivity },
      activityParticipationIdentity: { findMany },
    } as never,
    { getPosition: () => Promise.resolve(null) } as never,
    {} as never,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    findMy.mockResolvedValue({
      id: 'reg',
      activityId: 'activity',
      memberId: 'owner',
      statusCode: 'pass',
    });
    findActivity.mockResolvedValue({ title: '社区服务' });
  });

  it('reads only formal current identities scoped to the owned registration, and projects only allocated positions', async () => {
    findMany.mockResolvedValue([
      {
        sessionId: '1',
        session: { name: '早场' },
        currentStatusCode: 'pass',
        position: { name: '引导', deletedAt: null },
      },
      { sessionId: '2', session: { name: '午场' }, currentStatusCode: 'settled', position: null },
      {
        sessionId: '3',
        session: { name: '晚场' },
        currentStatusCode: 'waitlisted',
        position: { name: '候补岗位', deletedAt: null },
      },
      {
        sessionId: '4',
        session: { name: '加场' },
        currentStatusCode: 'not_selected',
        position: null,
      },
      {
        sessionId: '5',
        session: { name: '收尾' },
        currentStatusCode: 'attended',
        position: { name: '旧岗位', deletedAt: new Date() },
      },
    ]);

    await expect(service.findMyForApp('reg', caller)).resolves.toMatchObject({
      activityTitle: '社区服务',
      sessionResults: [
        { sessionId: '1', sessionName: '早场', statusCode: 'allocated', positionName: '引导' },
        { sessionId: '2', sessionName: '午场', statusCode: 'allocated', positionName: null },
        { sessionId: '3', sessionName: '晚场', statusCode: 'waitlisted', positionName: null },
        { sessionId: '4', sessionName: '加场', statusCode: 'unallocated', positionName: null },
        { sessionId: '5', sessionName: '收尾', statusCode: 'allocated', positionName: null },
      ],
    });
    expect(findMy).toHaveBeenCalledWith('reg', caller);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          registrationId: 'reg',
          activityId: 'activity',
          memberId: 'owner',
          session: { deletedAt: null },
          currentStatusCode: {
            in: [
              'pass',
              'attended',
              'settled',
              'waitlisted',
              'not_selected',
              'rejected',
              'waitlist_expired',
            ],
          },
        },
      }),
    );
  });

  it('does not manufacture results from the pass header on a historical registration', async () => {
    findMany.mockResolvedValue([]);
    await expect(service.findMyForApp('reg', caller)).resolves.toMatchObject({
      statusCode: 'pass',
      sessionResults: [],
    });
  });

  it('propagates the ownership rejection before reading any activity or session data', async () => {
    const denied = new BizException(BizCode.ACTIVITY_REGISTRATION_NOT_FOUND);
    findMy.mockRejectedValue(denied);
    await expect(service.findMyForApp('someone-elses-reg', caller)).rejects.toBe(denied);
    expect(findActivity).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });
});
