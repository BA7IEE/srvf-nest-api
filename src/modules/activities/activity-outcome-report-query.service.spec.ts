import { Test } from '@nestjs/testing';
import { Prisma, Role, UserStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import {
  ActivityOutcomeAccessService,
  type ActivityOutcomePermission,
} from './activity-outcome-access.service';
import * as metricSelection from './activity-metric-selection';
import * as confirmedQuery from './activity-outcome-confirmed-query.service';
import * as reportPresenter from './activity-outcome-report-presenter';
import { ActivityOutcomeReportQueryService } from './activity-outcome-report-query.service';

describe('C5 bounded report transaction', () => {
  afterEach(() => jest.restoreAllMocks());

  async function fixture(statusCode = 'draft') {
    const order: string[] = [];
    const authorize = jest.fn(
      (_tx: unknown, _user: unknown, id: string, permission: ActivityOutcomePermission) => {
        order.push(
          permission === 'activity.outcome.read' ? `auth:${id}` : `auth:${id}:${permission}`,
        );
        return Promise.resolve({
          activity: {
            id,
            statusCode,
            metricRequirementCode: null,
            selectedMetricSetVersionId: null,
            selectedMetricSetDefinitionHash: null,
            metricSelectionRevision: 0,
          },
        });
      },
    );
    const findMany = jest.fn((args: { where: { activityId: string } }) => {
      order.push(`read:${args.where.activityId}`);
      return Promise.resolve([]);
    });
    const lock = jest.fn((_strings: TemplateStringsArray, id: string) => {
      order.push(`lock:${id}`);
      return Promise.resolve([{ id }]);
    });
    const tx = { $queryRaw: lock, activityOutcomeRevision: { findMany } };
    const transaction = jest.fn(
      (
        fn: (client: typeof tx) => unknown,
        options: { isolationLevel: Prisma.TransactionIsolationLevel; timeout: number },
      ) => {
        expect(options.timeout).toBe(30000);
        return Promise.resolve(fn(tx));
      },
    );
    const module = await Test.createTestingModule({
      providers: [
        ActivityOutcomeReportQueryService,
        { provide: PrismaService, useValue: { $transaction: transaction } },
        { provide: ActivityOutcomeAccessService, useValue: { authorize } },
      ],
    }).compile();
    const service = module.get(ActivityOutcomeReportQueryService);
    return { service, module, authorize, lock, findMany, transaction, order };
  }
  const user = {
    id: 'user',
    username: 'user',
    role: Role.USER,
    status: UserStatus.ACTIVE,
    memberId: 'member',
  };

  it('authorizes all, locks stable IDs and rechecks each wait plus the final response', async () => {
    const f = await fixture();
    try {
      const result = await f.service.query(['b', 'a'], user);
      expect(result.items.map((row) => row.activityId)).toEqual(['a', 'b']);
      expect(
        result.items.every(
          (row) => row.currentConfirmed === null && row.formalStatus === 'not_confirmed',
        ),
      ).toBe(true);
      expect(f.order).toEqual([
        'auth:a',
        'auth:b',
        'lock:a',
        'auth:a',
        'lock:b',
        'auth:b',
        'auth:a',
        'read:a',
        'auth:b',
        'read:b',
        'auth:a',
        'auth:b',
      ]);
      expect(f.transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'ReadCommitted',
        timeout: 30000,
      });
      expect(f.findMany).toHaveBeenCalledWith({
        where: { activityId: 'a', statusCode: 'confirmed' },
        take: 2,
        include: {
          metricSetVersion: {
            include: { items: { take: 101, include: { metricDefinition: true } } },
          },
          values: { take: 101, include: { evidence: { take: 21, orderBy: { sortOrder: 'asc' } } } },
        },
      });
    } finally {
      await f.module.close();
    }
  });
  it.each([
    ['terminated', true, true, true],
    ['completed', false, true, false],
    ['completed', true, false, false],
  ])(
    'derives single-activity correction and confirmation independently (%s, correct=%s, confirm=%s)',
    async (status, correct, confirm, bothAllowed) => {
      const f = await fixture(status);
      const authorizeRead = f.authorize.getMockImplementation()!;
      f.authorize.mockImplementation((tx, actor, id, permission) => {
        if (
          (permission === 'activity.outcome.correct' && !correct) ||
          (permission === 'activity.outcome.confirm' && !confirm)
        )
          return Promise.reject(new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE));
        return authorizeRead(tx, actor, id, permission);
      });
      jest.spyOn(metricSelection, 'readActivityMetricSelection').mockReturnValue({
        metricRequirementCode: 'required',
        metricSetPointer: {
          id: 'set',
          code: 'current',
          version: 1,
          schemaVersion: 1,
          definitionHash: 'a'.repeat(64),
        },
      });
      // Stored snapshot projection is exercised by the separate presenter suite.
      const outcome = { id: 'outcome' } as NonNullable<
        Awaited<ReturnType<typeof confirmedQuery.readCurrentConfirmedOutcomeInTx>>
      >;
      const published = { outcomeRevisionId: outcome.id, revision: 2 };
      jest.spyOn(confirmedQuery, 'readCurrentConfirmedOutcomeInTx').mockResolvedValue(outcome);
      jest.spyOn(reportPresenter, 'presentActivityOutcomeReport').mockImplementation((context) => ({
        ...context,
        currentConfirmed: published as NonNullable<
          ReturnType<typeof reportPresenter.presentActivityOutcomeReport>['currentConfirmed']
        >,
        formalStatus: 'confirmed',
      }));
      try {
        const report = await f.service.get('a', user);
        expect(report.currentConfirmed).toEqual(published);
        expect(report.actions).toEqual({ canCorrect: correct, canConfirm: confirm });
        expect(report.actions?.canCorrect && report.actions?.canConfirm).toBe(bothAllowed);
        expect(f.authorize.mock.calls.map(([, , id, permission]) => [id, permission])).toEqual([
          ['a', 'activity.outcome.read'],
          ['a', 'activity.outcome.read'],
          ['a', 'activity.outcome.read'],
          ['a', 'activity.outcome.correct'],
          ['a', 'activity.outcome.confirm'],
          ['a', 'activity.outcome.read'],
        ]);
      } finally {
        await f.module.close();
      }
    },
  );

  it('retains read access without exposing actions in the batch response', async () => {
    const f = await fixture();
    try {
      const report = await f.service.get('a', user);
      expect(report).toMatchObject({
        currentConfirmed: null,
        actions: { canCorrect: false, canConfirm: false },
      });
      const batch = await f.service.query(['a'], user);
      expect(batch.items[0]).not.toHaveProperty('actions');
      expect(
        f.authorize.mock.calls.every(
          ([, , , permission]) => permission === 'activity.outcome.read',
        ),
      ).toBe(true);
    } finally {
      await f.module.close();
    }
  });

  it.each([[], ['a', 'a'], Array.from({ length: 21 }, (_, i) => `a${i}`), [''], ['a'.repeat(65)]])(
    'rejects invalid explicit sets before starting a transaction (%j)',
    async (...ids) => {
      const f = await fixture();
      try {
        await expect(f.service.query(ids, user)).rejects.toThrow(BizException);
        expect(f.transaction).not.toHaveBeenCalled();
      } finally {
        await f.module.close();
      }
    },
  );
  it('refuses the whole batch before reading facts when one activity is inaccessible', async () => {
    const f = await fixture();
    f.authorize.mockRejectedValueOnce(
      new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE),
    );
    try {
      await expect(f.service.query(['a', 'b'], user)).rejects.toThrow(BizException);
      expect(f.lock).not.toHaveBeenCalled();
      expect(f.findMany).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });
  it('checks access after the real lock call before any formal query', async () => {
    const f = await fixture();
    f.lock.mockImplementationOnce(() => {
      f.authorize.mockRejectedValueOnce(
        new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE),
      );
      return Promise.resolve([]);
    });
    try {
      await expect(f.service.get('a', user)).rejects.toThrow(BizException);
      expect(f.findMany).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });
});
