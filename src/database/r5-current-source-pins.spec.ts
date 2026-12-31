import { nativeLaunchBusinessFingerprint } from '../../test/helpers/native-launch-live.fixture';
import { Prisma, type PrismaClient } from '@prisma/client';
import { currentMigrationInventory } from '../../test/helpers/migration-inventory';
import {
  r5CurrentBusinessTableNames,
  r5CurrentE4SourcePins,
} from '../../test/helpers/r5-current-source-pins';

describe('Current native settlement source and generated client boundary', () => {
  it('derives the current complete-body pin from frozen source, not database metadata', () => {
    expect(r5CurrentE4SourcePins()).toEqual({
      count: currentMigrationInventory().count,
      pin: 'c4c72bdbfea98e22de65fef16c723b57',
    });
  });
  it('requires the exact physical table set including both SQL-owned enforcement tables', () => {
    const names = r5CurrentBusinessTableNames();
    expect(names).toContain('CorrectionApprovedInputItem');
    expect(names).toContain('CorrectionWritePhase');
    expect(names).toContain('TeamJoinContributionMilestone');
    expect(names).toContain('ActivityBatchJobItem');
    expect(names).toContain('HumanCorrectionJobItem');
    expect(names).toContain('UserLoginSecurity');
    expect(names).toContain('MemberAccountGrantItem');
    expect(names).toContain('AttendanceSettlementWithdrawalReceipt');
    for (const profile of ['pre155', 'current155'] as const)
      expect(r5CurrentBusinessTableNames(profile)).not.toContain(
        'AttendanceSettlementWithdrawalReceipt',
      );
    const retiredAttendance = ['AttendanceRecord', 'AttendanceSheet', 'activity_check_ins'];
    for (const table of retiredAttendance) expect(names).not.toContain(table);
    expect(r5CurrentBusinessTableNames('current155')).toEqual(
      [
        ...names.filter(
          (name) =>
            ![
              'TeamJoinContributionMilestone',
              'HumanCorrectionJobItem',
              'UserLoginSecurity',
              'MemberAccountGrantItem',
              'AttendanceSettlementWithdrawalReceipt',
            ].includes(name),
        ),
        ...retiredAttendance,
      ].sort(),
    );
    expect(names).not.toContain('_prisma_migrations');
    expect(new Set(names).size).toBe(names.length);
  });
  it.each(['missing', 'extra', 'wrong'])(
    'rejects a %s live table before hashing any rows',
    async (kind) => {
      const name = 'AttendanceSettlementWithdrawalReceipt';
      const names = r5CurrentBusinessTableNames();
      expect(names.filter((table) => table === name)).toHaveLength(1);
      const observed = names.filter((table) => kind === 'extra' || table !== name);
      if (kind !== 'missing') observed.push(name + 'Other');
      const hashRows = jest.fn();
      const db = {
        $queryRaw: jest.fn().mockResolvedValue(observed.sort().map((table) => ({ name: table }))),
        $queryRawUnsafe: hashRows,
      } as unknown as PrismaClient;
      const stage = async <T>(_label: string, work: () => Promise<T>) => work();
      await expect(nativeLaunchBusinessFingerprint(db, stage)).rejects.toMatchObject({
        code: 'ERR_ASSERTION',
      });
      expect(hashRows).not.toHaveBeenCalled();
    },
  );

  it('does not expose SQL-owned tables or revision and relation inputs to the generated client', () => {
    const models = Prisma.dmmf.datamodel.models;
    expect(models.map((model) => model.name)).not.toContain('CorrectionApprovedInputItem');
    expect(models.map((model) => model.name)).not.toContain('CorrectionWritePhase');
    expect(
      models
        .find((model) => model.name === 'AttendanceCorrectionRequest')
        ?.fields.map((field) => field.name),
    ).not.toContain('r5SourceRevision');
    expect(
      models
        .find((model) => model.name === 'CorrectionApplication')
        ?.fields.map((field) => field.name),
    ).not.toContain('writePhases');
  });
});
