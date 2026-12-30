import { createHash } from 'node:crypto';

import { RegistrationReconciliationService } from './registration-reconciliation.service';

describe('RegistrationReconciliationService activity-start job scan', () => {
  const now = new Date('2099-12-15T08:00:00.000Z');

  function createSubject(input: {
    activities: Array<{ id: string }>;
    createResults: Array<{ count: number } | Error>;
  }) {
    const createMany = jest.fn();
    for (const result of input.createResults) {
      if (result instanceof Error) createMany.mockRejectedValueOnce(result);
      else createMany.mockResolvedValueOnce(result);
    }
    const prisma = {
      activity: { findMany: jest.fn().mockResolvedValue(input.activities) },
      activityBatchJob: { createMany },
    };
    const service = new RegistrationReconciliationService(
      prisma as never,
      {} as never,
      {} as never,
    );
    return { service, prisma };
  }

  it('scans only due published activities with unresolved canonical work and writes deterministic jobs', async () => {
    const { service, prisma } = createSubject({
      activities: [{ id: 'activity-a' }, { id: 'activity-b' }],
      createResults: [{ count: 1 }, { count: 1 }],
    });

    await expect(service.enqueueDueActivityStartExpiryJobs(now)).resolves.toBe(2);
    expect(prisma.activity.findMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        statusCode: 'published',
        batchJobs: { none: { jobTypeCode: 'reconciliation' } },
        AND: [
          {
            OR: [
              {
                participationIdentities: {
                  some: { currentStatusCode: { in: ['pending', 'waitlisted'] } },
                },
              },
              { invitations: { some: { statusCode: 'pending' } } },
            ],
          },
        ],
        endAt: { lt: now },
        sessions: {
          none: { deletedAt: null, statusCode: { not: 'cancelled' }, endAt: { gte: now } },
        },
      },
      select: { id: true },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      take: 20,
    });
    expect(prisma.activityBatchJob.createMany).toHaveBeenNthCalledWith(1, {
      data: [
        {
          jobTypeCode: 'reconciliation',
          activityId: 'activity-a',
          statusCode: 'pending',
          operationKey: 'reconciliation:activity-start-expiry:activity-a',
          requestHash: createHash('sha256')
            .update(
              JSON.stringify({ kind: 'activity_start_expiry', activityId: 'activity-a' }),
              'utf8',
            )
            .digest('hex'),
          payloadVersion: 1,
          payload: { kind: 'activity_start_expiry', activityId: 'activity-a' },
          availableAt: now,
        },
      ],
      skipDuplicates: true,
    });
  });

  it('treats only the unique P2002 race as an already-created job and propagates other failures', async () => {
    const duplicate = createSubject({
      activities: [{ id: 'activity-a' }],
      createResults: [{ count: 0 }],
    });
    await expect(duplicate.service.enqueueDueActivityStartExpiryJobs(now)).resolves.toBe(0);
    const uniqueRace = Object.assign(new Error('unique'), { code: 'P2002' });
    const { service, prisma } = createSubject({
      activities: [{ id: 'activity-a' }, { id: 'activity-b' }],
      createResults: [{ count: 1 }, uniqueRace],
    });
    await expect(service.enqueueDueActivityStartExpiryJobs(now)).resolves.toBe(1);
    expect(prisma.activityBatchJob.createMany).toHaveBeenCalledTimes(2);

    const databaseFailure = Object.assign(new Error('db unavailable'), { code: 'P1001' });
    const broken = createSubject({
      activities: [{ id: 'activity-c' }],
      createResults: [databaseFailure],
    });
    await expect(broken.service.enqueueDueActivityStartExpiryJobs(now)).rejects.toBe(
      databaseFailure,
    );
  });
});

describe('already queued reconciliation jobs', () => {
  const at = (hour: number, ms = 0) => new Date(Date.UTC(2099, 8, 1, hour - 8, 0, 0, ms));
  const input = {
    activityId: 'A',
    jobId: 'job',
    fence: { leaseOwner: 'worker', leaseGeneration: 4 },
  };
  function fixture(
    now: Date,
    endAt: Date,
    sessionEnd: Date | null,
    terminatedAt: Date | null = null,
  ) {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'A',
            deletedAt: null,
            statusCode: terminatedAt ? 'terminated' : 'published',
            terminatedAt,
            startAt: at(9),
            endAt,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'job',
            activityId: 'A',
            jobTypeCode: 'reconciliation',
            statusCode: 'processing',
            ...input.fence,
            leaseExpiresAt: new Date(now.getTime() + 30000),
          },
        ])
        .mockResolvedValueOnce([{ authoritativeNow: now }])
        .mockResolvedValue([]),
      activitySession: {
        findFirst: jest
          .fn()
          .mockResolvedValue(sessionEnd ? { startAt: at(9), endAt: sessionEnd } : null),
      },
      activityBatchJob: { updateMany },
    };
    const service = new RegistrationReconciliationService(
      { $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) } as never,
      {} as never,
      {} as never,
    );
    return { tx, service };
  }
  it.each([
    ['first start', at(9), at(17), at(17), at(17, 1)],
    ['no sessions', at(10), at(17), null, at(17, 1)],
    ['activity extended', at(17, 1), at(18), at(17), at(18, 1)],
    ['later live session', at(17, 1), at(17), at(18), at(18, 1)],
    ['inclusive end', at(17), at(17), at(17), at(17, 1)],
  ] as const)(
    'reschedules %s without touching participation or invitation rows',
    async (_label, now, endAt, sessionEnd, availableAt) => {
      const { tx, service } = fixture(now, endAt, sessionEnd);
      await expect(service.expireAtActivityStart(input)).resolves.toEqual({ kind: 'rescheduled' });
      expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
      expect(tx.activitySession.findFirst).toHaveBeenCalledWith({
        where: { activityId: 'A', deletedAt: null, statusCode: { not: 'cancelled' } },
        orderBy: [{ endAt: 'desc' }, { id: 'asc' }],
        select: { endAt: true },
      });
      expect(tx.activityBatchJob.updateMany).toHaveBeenCalledWith({
        where: { id: 'job', statusCode: 'processing', ...input.fence },
        data: {
          completedAt: null,
          lastErrorCode: null,
          statusCode: 'pending',
          leaseOwner: null,
          leaseExpiresAt: null,
          attempts: { decrement: 1 },
          availableAt,
        },
      });
    },
  );
  it('reaches unresolved work after formal termination before the planned end', async () => {
    const { tx, service } = fixture(at(15), at(17), at(17), at(15));
    await expect(service.expireAtActivityStart(input)).resolves.toEqual({
      kind: 'succeeded',
      expiredIdentityCount: 0,
      expiredInvitationCount: 0,
    });
    expect(tx.activitySession.findFirst).not.toHaveBeenCalled();
    expect(tx.$queryRaw.mock.calls.length).toBeGreaterThan(3);
  });
  it.each([false, true])(
    'uses one wall clock after both locks when termination commits during the wait (lease expired %s)',
    async (expired) => {
      const { tx, service } = fixture(at(15, -1), at(17), null);
      const order: string[] = [];
      tx.$queryRaw.mockReset().mockImplementation((arg: { sql: string } | string[]) => {
        const q = Array.isArray(arg) ? { sql: arg.join('?') } : arg;
        if (q.sql.includes('FROM "Activity"')) {
          order.push('activity');
          return [
            {
              id: 'A',
              deletedAt: null,
              statusCode: 'terminated',
              terminatedAt: at(15),
              endAt: at(17),
            },
          ];
        }
        if (q.sql.includes('FROM "ActivityBatchJob"')) {
          order.push('job');
          return [
            {
              id: 'job',
              activityId: 'A',
              jobTypeCode: 'reconciliation',
              statusCode: 'processing',
              ...input.fence,
              leaseExpiresAt: expired ? at(15, 1) : at(16),
            },
          ];
        }
        if (q.sql.includes('authoritativeNow')) {
          order.push('time');
          return [
            { authoritativeNow: q.sql.includes('clock_timestamp()') ? at(15, 1) : at(15, -1) },
          ];
        }
        return [];
      });
      if (expired) {
        await expect(service.expireAtActivityStart(input)).rejects.toThrow('lease lost');
        expect(tx.activityBatchJob.updateMany).not.toHaveBeenCalled();
      } else {
        await expect(service.expireAtActivityStart(input)).resolves.toMatchObject({
          kind: 'succeeded',
        });
      }
      expect(order).toEqual(['activity', 'job', 'time']);
    },
  );
  it('finishes once past the inclusive end and verifies its lease first', async () => {
    const { tx, service } = fixture(at(17, 1), at(17), at(17));
    await expect(service.expireAtActivityStart(input)).resolves.toEqual({
      kind: 'succeeded',
      expiredIdentityCount: 0,
      expiredInvitationCount: 0,
    });
    expect(tx.activityBatchJob.updateMany).toHaveBeenCalledWith({
      where: { id: 'job', statusCode: 'processing', ...input.fence },
      data: {
        statusCode: 'succeeded',
        leaseOwner: null,
        leaseExpiresAt: null,
        completedAt: at(17, 1),
        lastErrorCode: null,
      },
    });
    const stale = fixture(at(9), at(17), at(17));
    await expect(
      stale.service.expireAtActivityStart({
        ...input,
        fence: { ...input.fence, leaseGeneration: 3 },
      }),
    ).rejects.toThrow();
    expect(stale.tx.activityBatchJob.updateMany).not.toHaveBeenCalled();
  });
});
