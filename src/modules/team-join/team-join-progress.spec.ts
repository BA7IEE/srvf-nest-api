import { LedgerQueryService } from '../activities/ledger-query.service';
import { Prisma } from '@prisma/client';

import {
  computeCappedContribution,
  computeCappedContributionBatch,
  computeContribution,
  computeContributionBatch,
} from './team-join-progress';
import { ActivityWorkflowGate } from '../../common/activity-workflow/activity-workflow.gate';
import type { AppConfig } from '../../config/app.config';
import { contributionCutoff } from './team-join.constants';

function actualGate(enabled: boolean, readonlyMaintenance = false) {
  return new ActivityWorkflowGate({
    activityV11Workflow: { enabled, readonlyMaintenance },
  } as AppConfig);
}

function ledgerClient(total: string | null, rows: Array<{ memberId: string; total: string }> = []) {
  const aggregate = jest.fn().mockResolvedValue({
    _sum: { creditedPointsDelta: total === null ? null : new Prisma.Decimal(total) },
  });
  const groupBy = jest.fn().mockResolvedValue(
    rows.map((row) => ({
      memberId: row.memberId,
      _sum: { creditedPointsDelta: new Prisma.Decimal(row.total) },
    })),
  );
  const findMany = jest.fn(() => {
    throw new Error('retired attendance delegate called');
  });
  const client = {
    attendanceRecord: { findMany },
    participationLedgerEntry: { aggregate, groupBy },
  } as unknown as Prisma.TransactionClient;
  return { client, aggregate, groupBy, findMany };
}

describe('R5 single contribution source', () => {
  it.each([false, true])(
    'enabled with readonly=%s uses committed credited only, without a second daily cap or legacy fallback',
    async (readonlyMaintenance) => {
      const { client, aggregate, findMany } = ledgerClient('5.25');
      const result = await computeCappedContribution(
        client,
        'member',
        null,
        actualGate(true, readonlyMaintenance),
        LedgerQueryService,
      );
      expect(result.toString()).toBe('5.25');
      expect(findMany).not.toHaveBeenCalled();
      expect(aggregate).toHaveBeenCalledTimes(1);
      expect(aggregate).toHaveBeenCalledWith({
        where: { memberId: 'member', postingBatch: { statusCode: 'committed' } },
        _sum: { creditedPointsDelta: true },
      });
    },
  );

  it('does not replace a null committed SUM with legacy points', async () => {
    const { client, findMany } = ledgerClient(null);
    expect(
      (
        await computeCappedContribution(
          client,
          'member',
          null,
          actualGate(true),
          LedgerQueryService,
        )
      ).toString(),
    ).toBe('0');
    expect(findMany).not.toHaveBeenCalled();
  });

  it('keeps correction/reversal deltas in the net total without filtering superseded result revisions', async () => {
    const { client, aggregate } = ledgerClient('4.50');
    const result = await computeContribution(
      client,
      'member',
      2026,
      actualGate(true),
      LedgerQueryService,
    );
    expect(result.points.toString()).toBe('4.5');
    expect(result.satisfied).toBe(false);
    expect(aggregate).toHaveBeenCalledWith({
      where: {
        memberId: 'member',
        postingBatch: { statusCode: 'committed' },
        ledgerDate: { lt: new Date('2026-04-01T00:00:00.000Z') },
      },
      _sum: { creditedPointsDelta: true },
    });
  });

  it('counts the Beijing March31 civil day, excluding April1 without comparing DATE to the UTC cutoff instant', async () => {
    const { client, aggregate } = ledgerClient('5');
    const result = await computeContribution(
      client,
      'member',
      2026,
      actualGate(true),
      LedgerQueryService,
    );
    expect(result.satisfied).toBe(true);
    expect(aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          memberId: 'member',
          postingBatch: { statusCode: 'committed' },
          ledgerDate: { lt: new Date('2026-04-01T00:00:00.000Z') },
        },
      }),
    );
    expect(contributionCutoff(2026).toISOString()).toBe('2026-03-31T16:00:00.000Z');
  });

  it('batch deduplicates once, preserves absent members as zero, and uses the same cutoff and threshold', async () => {
    const { client, aggregate, groupBy, findMany } = ledgerClient(null, [
      { memberId: 'one', total: '5.25' },
      { memberId: 'two', total: '4.5' },
    ]);
    const result = await computeContributionBatch(
      client,
      ['one', 'two', 'one', 'absent'],
      2026,
      actualGate(true),
      LedgerQueryService,
    );
    expect([...result.keys()]).toEqual(['one', 'two', 'absent']);
    expect([...result.values()].map((v) => [v.points.toString(), v.satisfied])).toEqual([
      ['5.25', true],
      ['4.5', false],
      ['0', false],
    ]);
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(groupBy).toHaveBeenCalledWith({
      by: ['memberId'],
      where: {
        memberId: { in: ['one', 'two', 'absent'] },
        postingBatch: { statusCode: 'committed' },
        ledgerDate: { lt: new Date('2026-04-01T00:00:00.000Z') },
      },
      _sum: { creditedPointsDelta: true },
    });
    expect(aggregate).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  it.each([false, true])('empty batch with enabled=%s performs no query', async (enabled) => {
    const { client, aggregate, groupBy, findMany } = ledgerClient(null);
    expect(
      await computeCappedContributionBatch(
        client,
        [],
        null,
        actualGate(enabled),
        LedgerQueryService,
      ),
    ).toEqual(new Map());
    expect(aggregate).not.toHaveBeenCalled();
    expect(groupBy).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });
});
