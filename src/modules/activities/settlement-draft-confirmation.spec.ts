import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  AppSettlementSubmitCommandDto,
  AppSettlementResubmitCommandDto,
} from './dto/app/app-settlement-command.dto';
import { AppSettlementVersionDetailQueryDto } from './dto/app/app-settlement-workbench.dto';
import { readSettlementConfirmation } from './settlement-draft-confirmation';

describe('普通工作稿同次核对', () => {
  it.each([AppSettlementSubmitCommandDto, AppSettlementResubmitCommandDto])(
    '只兼容旧端省略，不把非法条件降级为省略',
    (Type) => {
      const dto = {
        operationKey: 'once',
        confirmation: true,
        expectedDraftVersion: 1,
        evidenceSealId: 'seal-000001',
      };
      expect(validateSync(plainToInstance(Type, dto))).toEqual([]);
      for (const expectedDraftHash of [
        null,
        false,
        '',
        'A'.repeat(64),
        ['a'.repeat(64)],
        0,
        'a'.repeat(63),
        'x'.repeat(64),
        'b'.repeat(65),
      ]) {
        expect(validateSync(plainToInstance(Type, { ...dto, expectedDraftHash }))).toHaveLength(1);
      }
      expect(
        validateSync(plainToInstance(Type, { ...dto, expectedDraftHash: 'c'.repeat(64) })),
      ).toEqual([]);
    },
  );
  it('仅显式 true 申请名单', () => {
    const parse = (includeDraftConfirmation: unknown) =>
      plainToInstance(AppSettlementVersionDetailQueryDto, { includeDraftConfirmation });
    expect(parse('false').includeDraftConfirmation).toBe(false);
    expect(parse('true').includeDraftConfirmation).toBe(true);
    for (const invalid of [null, '1', '', ['true']])
      expect(validateSync(parse(invalid))).toHaveLength(1);
  });
  it('整稿一次取齐，末行说明、同人数换人、退回轮次均改变条件，漏人不发条件', async () => {
    const zero = new Prisma.Decimal(0);
    const rows = Array.from({ length: 1000 }, (_, index) => ({
      id: String(index),
      member: { id: 'm' + index, memberNo: 'M' + index, realName: '同名', nickname: null },
      session: {
        id: 's',
        code: 'session',
        name: '本场',
        startAt: new Date(0),
        endAt: new Date(3600000),
      },
      settlementResultRevisions: [
        {
          revision: 1,
          resultCode: 'leave',
          recognizedServiceHours: zero,
          recognizedContributionPoints: zero,
          calculatedServiceHours: zero,
          calculatedContributionPoints: zero,
          adjustmentReason: '核对请假',
          earlyLeaveFlag: false,
          lateFlag: false,
        },
      ],
    }));
    const draft = {
      version: 1,
      contributionRegimeCode: 'legacy',
      evidenceSealId: 'seal',
      sessionParticipationCount: 1000,
      settlementRun: {
        id: 'run',
        statusCode: 'drafting',
        currentDraftVersion: 1,
        currentSubmittedVersion: 2,
      },
    };
    const returned = { id: 'ret2', returnReason: '复核' };
    const findMany = jest.fn().mockResolvedValue(rows);
    const tx = {
      attendanceSettlementVersion: {
        findFirst: jest.fn(({ where }: { where: { statusCode: string } }) =>
          where.statusCode === 'draft' ? draft : returned,
        ),
      },
      activityParticipationIdentity: { findMany },
    } as unknown as Prisma.TransactionClient;
    const read = () => readSettlementConfirmation(tx, 'a', 'v');
    const first = await read();
    expect(first?.items).toHaveLength(1000);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { activityId: 'a', populationIncluded: true } }),
    );
    expect((await read())?.hash).toEqual(first?.hash);
    const last = rows[999],
      row = last.settlementResultRevisions[0];
    Object.assign(last.member, { phone: 'private-phone', idCardNo: 'private-id' });
    expect(await read()).toEqual(first);
    expect(JSON.stringify(first)).not.toContain('private-');
    row.revision += 1;
    const resaved = await read();
    expect(resaved?.items).toEqual(first?.items);
    expect(resaved?.hash).not.toEqual(first?.hash);
    row.adjustmentReason = '另附说明';
    const changed = await read();
    expect(changed?.hash).not.toEqual(first?.hash);
    expect(changed?.hash).not.toEqual(resaved?.hash);
    row.adjustmentReason = '核对请假';
    row.revision += 1;
    const restored = await read();
    expect(restored?.items).toEqual(first?.items);
    expect(restored?.hash).not.toEqual(first?.hash);
    row.resultCode = 'absent';
    const absent = await read();
    expect(absent?.items[999].resultCode).toBe('absent');
    expect(absent?.hash).not.toEqual(restored?.hash);
    draft.evidenceSealId = 'replacement-seal';
    const resealed = await read();
    expect(resealed?.items).toEqual(absent?.items);
    expect(resealed?.hash).not.toEqual(absent?.hash);
    last.id = 'replacement';
    const replaced = await read();
    expect(replaced?.hash).not.toEqual(resealed?.hash);
    returned.id = 'ret3';
    expect((await read())?.hash).not.toEqual(replaced?.hash);
    last.settlementResultRevisions.push({ ...row });
    expect(await read()).toBeUndefined();
    last.settlementResultRevisions = [];
    expect(await read()).toBeUndefined();
    rows.pop();
    expect(await read()).toBeUndefined();
  });
  it('普通撤回保留核零整稿，不沿用旧退回原因，不把其他作废识别成撤回', async () => {
    const zero = new Prisma.Decimal(0);
    const rows = Array.from({ length: 1 }, (_, index) => ({
      id: String(index),
      member: { id: 'm' + index, memberNo: 'M' + index, realName: '同名', nickname: null },
      session: {
        id: 's',
        code: 'session',
        name: '本场',
        startAt: new Date(0),
        endAt: new Date(3600000),
      },
      settlementResultRevisions: [
        {
          revision: 1,
          resultCode: 'present',
          recognizedServiceHours: zero,
          recognizedContributionPoints: zero,
          calculatedServiceHours: zero,
          calculatedContributionPoints: zero,
          adjustmentReason: '一审核零',
          earlyLeaveFlag: false,
          lateFlag: false,
        },
      ],
    }));
    const draft = {
      version: 1,
      contributionRegimeCode: 'legacy',
      evidenceSealId: 'seal',
      sessionParticipationCount: 1,
      settlementRun: {
        id: 'run',
        statusCode: 'drafting',
        currentDraftVersion: 1,
        currentSubmittedVersion: 2,
      },
    };
    const receipt = jest
      .fn<Promise<{ settlementVersionId: string } | null>, [unknown]>()
      .mockResolvedValue(null);
    const tx = {
      attendanceSettlementVersion: {
        findFirst: jest.fn(({ where }: { where: { statusCode: string } }) =>
          where.statusCode === 'draft' ? draft : null,
        ),
      },
      attendanceSettlementWithdrawalReceipt: { findFirst: receipt },
      activityParticipationIdentity: { findMany: jest.fn().mockResolvedValue(rows) },
    } as unknown as Prisma.TransactionClient;
    const read = () => readSettlementConfirmation(tx, 'a', 'v');
    expect(await read()).toBeUndefined();
    receipt.mockResolvedValue({ settlementVersionId: 'withdrawn-2' });
    const first = await read();
    expect(first).toMatchObject({
      returnedVersionId: null,
      returnReason: null,
      items: [{ recognizedContributionPoints: 0, adjustmentReason: '一审核零' }],
    });
    expect(receipt.mock.calls.at(-1)?.[0]).toMatchObject({
      where: {
        activityId: 'a',
        settlementRunId: 'run',
        settlementVersion: { version: 2, statusCode: 'voided' },
      },
    });
    draft.settlementRun.currentSubmittedVersion = 3;
    receipt.mockResolvedValue({ settlementVersionId: 'withdrawn-3' });
    const next = await read();
    expect(next?.items).toEqual(first?.items);
    expect(next?.hash).not.toBe(first?.hash);
    rows[0].settlementResultRevisions[0].revision += 1;
    expect((await read())?.hash).not.toBe(next?.hash);
    draft.settlementRun.statusCode = 'pending_first_review';
    expect(await read()).toBeUndefined();
  });
});
