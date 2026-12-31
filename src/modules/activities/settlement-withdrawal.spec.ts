import { Role, UserStatus } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { SettlementSubmitService } from './settlement-submit.service';

describe('普通撤回事务边界', () => {
  const command = {
    activityId: 'a',
    settlementVersionId: 'v',
    operationKey: 'key',
    requestHash: 'hash',
    contentHash: 'content',
    evidenceSealId: 's',
    evidenceRevision: 2,
    populationRevision: 3,
    workflowRevision: 4,
  };
  const receipt = {
    ...command,
    actorUserId: 'user',
    settlementRunId: 'run',
    createdAt: new Date(123),
  };
  const stale = { biz: BizCode.SETTLEMENT_REVIEW_EXPECTED_VERSION_MISMATCH };
  const conflict = { biz: BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT };
  function setup() {
    const run = {
      id: 'run',
      statusCode: 'pending_first_review',
      version: 4,
      currentSubmittedVersion: 2,
    };
    const target = { ...command, id: 'v', version: 2 };
    const read = jest
      .fn()
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([run])
      .mockResolvedValueOnce([target])
      .mockResolvedValue([{ id: 'v' }]);
    const key = jest.fn();
    const create = jest.fn().mockResolvedValue(receipt);
    const previous = jest.fn().mockResolvedValue(null);
    const submitted = jest.fn().mockResolvedValue(null);
    const reviewed = jest.fn().mockResolvedValue(null);
    const versionWrite = jest.fn().mockResolvedValue({ count: 1 });
    const runWrite = jest.fn().mockResolvedValue({ count: 1 });
    const audit = jest.fn();
    const tx = {
      $queryRaw: read,
      $executeRaw: key,
      attendanceSettlementWithdrawalReceipt: { findUnique: previous, create },
      attendanceSettlementVersion: { findFirst: submitted, updateMany: versionWrite },
      attendanceSettlementRun: { updateMany: runWrite },
      settlementReviewAction: { findUnique: reviewed },
    };
    const service = new SettlementSubmitService(
      ...([
        { $transaction: (work: (t: unknown) => Promise<unknown>) => work(tx) },
        { withdrawal: audit },
        {},
        { assertV11WriteAllowed: jest.fn() },
      ] as unknown as ConstructorParameters<typeof SettlementSubmitService>),
    );
    const authorize = jest
      .fn()
      .mockResolvedValue({ id: 'user', role: Role.USER, memberId: 'm', status: UserStatus.ACTIVE });
    const invoke = () =>
      service.withdraw(command, { requestId: 'req', ip: null, ua: null }, authorize);
    const unchanged = () => {
      for (const fn of [create, versionWrite, runWrite, audit]) expect(fn).not.toHaveBeenCalled();
    };
    return {
      invoke,
      run,
      target,
      read,
      key,
      create,
      previous,
      submitted,
      reviewed,
      versionWrite,
      runWrite,
      audit,
      authorize,
      unchanged,
    };
  }
  it('先锁活动、结算、版本和操作号，复权后写回执并保留版本指针', async () => {
    const f = setup();
    await expect(f.invoke()).resolves.toMatchObject({
      replayed: false,
      withdrawnAt: receipt.createdAt,
    });
    expect(f.read.mock.invocationCallOrder[2]).toBeLessThan(f.key.mock.invocationCallOrder[0]);
    expect(f.key.mock.invocationCallOrder[0]).toBeLessThan(f.authorize.mock.invocationCallOrder[0]);
    expect(f.authorize.mock.invocationCallOrder[0]).toBeLessThan(
      f.previous.mock.invocationCallOrder[0],
    );
    expect(f.runWrite).toHaveBeenCalledWith({
      where: {
        id: 'run',
        version: 4,
        statusCode: 'pending_first_review',
        currentSubmittedVersion: 2,
      },
      data: { statusCode: 'drafting', version: { increment: 1 } },
    });
    expect(f.versionWrite).toHaveBeenCalledWith({
      where: { id: 'v', settlementRunId: 'run', statusCode: 'submitted' },
      data: { statusCode: 'voided' },
    });
    expect(f.audit).toHaveBeenCalledTimes(1);
  });
  it('重提后原号原请求只读原回执', async () => {
    const f = setup();
    f.run.currentSubmittedVersion = 5;
    f.previous.mockResolvedValue(receipt);
    await expect(f.invoke()).resolves.toMatchObject({
      replayed: true,
      withdrawnAt: receipt.createdAt,
    });
    f.unchanged();
  });
  it.each(['actorUserId', 'requestHash', 'activityId', 'settlementRunId', 'settlementVersionId'])(
    '同号不同 %s 不回放',
    async (field) => {
      const f = setup();
      f.previous.mockResolvedValue({ ...receipt, [field]: 'other' });
      await expect(f.invoke()).rejects.toMatchObject(conflict);
      f.unchanged();
    },
  );
  it.each(['submitted', 'reviewed'] as const)('拒绝占用 %s 的操作号', async (field) => {
    const f = setup();
    f[field].mockResolvedValue({ id: 'other' });
    await expect(f.invoke()).rejects.toMatchObject(conflict);
    f.unchanged();
  });
  it.each(['pending_final_review', 'returned', 'drafting', 'posted', 'closed'])(
    '状态 %s 拒绝',
    async (status) => {
      const f = setup();
      f.run.statusCode = status;
      await expect(f.invoke()).rejects.toMatchObject(stale);
      f.unchanged();
    },
  );
  it.each([
    'version',
    'contentHash',
    'evidenceSealId',
    'evidenceRevision',
    'populationRevision',
    'workflowRevision',
    'source',
  ])('%s 不符拒绝', async (field) => {
    const f = setup();
    if (field === 'source') f.read.mockResolvedValue([]);
    else Object.assign(f.target, { [field]: -1 });
    await expect(f.invoke()).rejects.toMatchObject(stale);
    f.unchanged();
  });
  it.each(['versionWrite', 'runWrite'] as const)('%s 更新落空抛错，中止事务', async (field) => {
    const f = setup();
    f[field].mockResolvedValue({ count: 0 });
    await expect(f.invoke()).rejects.toMatchObject(stale);
    expect(f.audit).not.toHaveBeenCalled();
  });
  it('审计失败向事务传播', async () => {
    const f = setup();
    f.audit.mockRejectedValue(new Error('audit failed'));
    await expect(f.invoke()).rejects.toThrow('audit failed');
  });
});
