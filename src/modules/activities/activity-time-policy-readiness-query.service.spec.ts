import { Prisma } from '@prisma/client';
import { ActivityTimePolicyReadinessQueryService } from './activity-time-policy-readiness-query.service';

describe('ActivityTimePolicyReadinessQueryService', () => {
  const actor = { id: 'user', memberId: 'member' } as never;
  const issue = (code: string) => ({ code });

  function setup() {
    const tx = {
      activity: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ timePolicySelectionRevision: 2 }),
      },
    };
    const prisma = {
      $transaction: jest.fn((fn: (client: typeof tx) => unknown, options?: unknown) => {
        void options;
        return Promise.resolve(fn(tx));
      }),
    };
    const access = { authorize: jest.fn().mockResolvedValue({}) };
    const readiness = {
      evaluateWithinTransaction: jest.fn().mockResolvedValue({
        blockers: [issue('TIME_POLICY_COVERAGE_INCOMPLETE'), issue('UNRELATED_PRIVATE_FACT')],
        warnings: [],
        suggestions: [],
        resolvedSummary: [],
      }),
    };
    const service = new ActivityTimePolicyReadinessQueryService(
      prisma as never,
      access as never,
      readiness as never,
    );
    return { tx, prisma, access, readiness, service };
  }

  it('只返回当前选择的时间政策问题，读取前后重验权限且使用一致快照', async () => {
    const { tx, prisma, access, service } = setup();
    const result = await service.get('activity', actor);
    expect(result.revision).toBe(2);
    expect(result.checkedAt).toBeInstanceOf(Date);
    expect(result.issueCodes).toEqual(['TIME_POLICY_COVERAGE_INCOMPLETE']);
    expect(access.authorize).toHaveBeenCalledTimes(3);
    expect(access.authorize).toHaveBeenCalledWith(
      tx,
      actor,
      'app',
      'activity',
      'activity.time-policy.read',
    );
    expect(prisma.$transaction.mock.calls[0]?.[1]).toEqual({
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  });

  it('读取期间责任或权限撤销时不返回检查结果', async () => {
    const { access, service } = setup();
    access.authorize
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('revoked'));
    await expect(service.get('activity', actor)).rejects.toThrow('revoked');
  });
});
