import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  AppSettlementUpdateDraftItemDto,
  AppSettlementBatchUpdateDto,
} from './dto/app/app-settlement-workbench.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { SettlementDraftService } from './settlement-draft.service';

const base = { activityId: 'activity', expectedDraftVersion: 1, reason: '复核现场记录' };
const item = {
  participationIdentityId: 'identity-1',
  resultCode: 'present',
  recognizedServiceHours: 5,
  recognizedContributionPoints: 9,
};
const at = (hour: number) => new Date(Date.UTC(2026, 11, 30, hour - 8));
function setup(start: number, award?: number, regime = 'legacy', hasEffectiveRule = true) {
  const punches = [21, 26].map((hour, i) => ({
    id: String(i),
    eventTypeCode: i ? 'check_out' : 'check_in',
    sourceCode: 'qr',
    receivedAt: at(hour),
    occurredAt: at(hour),
    supersedesEventId: null as string | null,
  }));
  if (start !== 21)
    punches.push({
      id: 'correction',
      eventTypeCode: 'replace',
      sourceCode: 'manual',
      receivedAt: at(27),
      occurredAt: at(start),
      supersedesEventId: '0',
    });
  const identity = {
    id: item.participationIdentityId,
    memberId: 'member',
    punchEvents: punches,
    session: { startAt: at(19), endAt: at(26), lateGraceMinutes: 0, earlyLeaveThresholdMinutes: 0 },
  };
  const calculated = {
    calculatedServiceHours: new Prisma.Decimal(26 - start),
    calculatedContributionPoints: new Prisma.Decimal(2),
  };
  const flags: Prisma.JsonObject = {};
  const update = jest.fn(
    ({
      data,
    }: {
      data: { recognizedServiceHours: number; recognizedContributionPoints: number };
    }) => ({
      ...calculated,
      ...data,
      recognizedServiceHours: new Prisma.Decimal(data.recognizedServiceHours),
      recognizedContributionPoints: new Prisma.Decimal(data.recognizedContributionPoints),
    }),
  );
  const tx = {
    activityRuleSnapshot: { findMany: () => [] },
    timePolicyVersion: { findMany: () => [] },
    activityParticipationIdentity: {
      findFirst: () => identity,
      findMany: () => [identity],
    },
    attendanceSettlementVersion: {
      findFirst: () => ({
        id: 'draft',
        version: 1,
        contributionRegimeCode: regime,
        evidenceSealId: 'seal',
      }),
    },
    participantSettlementResultRevision: {
      findUnique: () => ({ id: 'row', ...calculated, exceptionFlagsJson: flags }),
      update,
    },
    $queryRaw: () =>
      award === undefined
        ? []
        : [
            {
              participationIdentityId: identity.id,
              points: new Prisma.Decimal(award),
              reason: '一审',
              revisionId: 'approved',
            },
          ],
  };
  const service = new SettlementDraftService(
    ...([
      { $transaction: (command: (t: typeof tx) => Promise<unknown>) => command(tx) },
      {
        applyContributionRulePrefill: () => [
          { hasEffectiveRule, contributionPoints: hasEffectiveRule ? 2 : 0 },
        ],
      },
      {},
      { assertV11WriteAllowed() {} },
    ] as unknown as ConstructorParameters<typeof SettlementDraftService>),
  );
  Object.assign(service, {
    lockActivity: () => ({ activityTypeCode: 'training' }),
    lockRunForDraftUpdate: () => ({
      id: 'run',
      currentDraftVersion: 1,
      currentSubmittedVersion: award === undefined ? null : 3,
      statusCode: 'drafting',
    }),
    requireActiveSeal: () => ({ id: 'seal' }),
  });
  return { service, update, punches, flags };
}

describe.each([false, true])('普通考勤草稿批量=%s', (batch) => {
  const save = (service: SettlementDraftService, hours: number) => {
    const input = { ...item, recognizedServiceHours: hours };
    return batch
      ? service.updateItems({ ...base, items: [input] }).then((rows) => rows[0])
      : service.updateItem({ ...base, ...input });
  };
  it.each([
    [21, 0],
    [21, 4],
    [21, 8],
    [20, 5],
    [22, 5],
  ])('签到 %i 时不能写入 %i 小时', async (start, hours) => {
    const { service, update } = setup(start);
    await expect(save(service, hours)).rejects.toThrow('刷新');
    expect(update).not.toHaveBeenCalled();
  });
  it.each([
    [21, undefined],
    [20, 0],
    [22, 3],
    [21, 2],
  ] as const)('签到 %i 时保留按人核定的 %s 分或机算值', async (start, award) => {
    const { service, update, punches } = setup(start, award);
    const before = JSON.stringify(punches);
    await expect(save(service, 26 - start)).resolves.toMatchObject({
      recognizedServiceHours: 26 - start,
      recognizedContributionPoints: award ?? 2,
      adjustmentReason: base.reason,
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(punches)).toEqual(before);
  });
  it('同人当日另一场已有建议分，不从本场重领一次', async () => {
    const { service, flags } = setup(21);
    flags.contributionV6 = {
      role: 'member',
      limit: 'trainee',
      days: [
        { date: at(0).getTime(), milliseconds: 10800000, hundredths: 0 },
        { date: at(24).getTime(), milliseconds: 7200000, hundredths: 0 },
      ],
    };
    await expect(save(service, 5)).resolves.toMatchObject({ recognizedContributionPoints: 0 });
  });
  it('两段各四十分钟，按当前逐段两位精度核对草稿显示值', async () => {
    const { service, punches, update } = setup(21);
    const [arrival, departure] = punches;
    punches.splice(
      0,
      2,
      ...[0, 40, 60, 100].map((minute, index) => ({
        ...(index % 2 ? departure : arrival),
        id: String(index),
        occurredAt: new Date(at(19).getTime() + minute * 60000),
      })),
    );
    await expect(save(service, 1.33)).rejects.toThrow('刷新');
    expect(update).not.toHaveBeenCalled();
    await expect(save(service, 1.34)).resolves.toMatchObject({ recognizedServiceHours: 1.34 });
  });
  it.each(['leave', 'absent', 'exempt'])('未更正有效段，不得用 %s 清零', async (resultCode) => {
    const { service, update } = setup(21);
    for (const recognizedServiceHours of [0, 5]) {
      const decision = {
        ...item,
        resultCode,
        recognizedServiceHours,
        recognizedContributionPoints: 0,
      };
      await expect(
        batch
          ? service.updateItems({ ...base, items: [decision] })
          : service.updateItem({ ...base, ...decision }),
      ).rejects.toThrow('更正打卡');
    }
    expect(update).not.toHaveBeenCalled();
  });
  it('缺签退不能自动当作缺席，也不能手工消掉开放段', async () => {
    const { service, update, punches } = setup(21);
    punches.pop();
    const decision = {
      ...item,
      resultCode: 'absent',
      recognizedServiceHours: 0,
      recognizedContributionPoints: 0,
    };
    await expect(
      batch
        ? service.updateItems({ ...base, items: [decision] })
        : service.updateItem({ ...base, ...decision }),
    ).rejects.toMatchObject({ biz: BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT });
    expect(update).not.toHaveBeenCalled();
  });
  it('政策草稿仍沿用原开关和准备要求', async () => {
    const { service, update } = setup(21, undefined, 'policy_v1');
    await expect(save(service, 5)).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY,
    });
    expect(update).not.toHaveBeenCalled();
  });
  const omitted = {
    participationIdentityId: item.participationIdentityId,
    resultCode: 'present',
    recognizedServiceHours: 5,
  };
  const saveWithoutPoints = (service: SettlementDraftService, decision = omitted) =>
    batch
      ? service.updateItems({ ...base, items: [decision] }).then((rows) => rows[0])
      : service.updateItem({ ...base, ...decision });
  it.each([undefined, 0, 3])('省略分数，按有效核分 %s 或规则保存', async (award) => {
    const { service, update } = setup(21, award);
    await expect(saveWithoutPoints(service)).resolves.toMatchObject({
      recognizedServiceHours: 5,
      recognizedContributionPoints: award ?? 2,
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].data.recognizedContributionPoints).toBe(award ?? 2);
  });
  it('分类结算缺少分数时不能沿用普通稿省略规则，即使存在核零记录', async () => {
    const { service, update } = setup(21, 0, 'policy_v1');
    Object.assign(service, { contributions: { assertNativeWriteAllowed: jest.fn() } });
    await expect(saveWithoutPoints(service)).rejects.toMatchObject({
      biz: BizCode.CONTRIBUTION_RULE_POINTS_INVALID,
    });
    expect(update).not.toHaveBeenCalled();
  });
  it('未核且缺少有效规则时不凭省略写零', async () => {
    const { service, update } = setup(21, undefined, 'legacy', false);
    await expect(saveWithoutPoints(service)).rejects.toThrow('有效贡献规则');
    expect(update).not.toHaveBeenCalled();
  });
  it('省略分数仍须锁内复权', async () => {
    const { service, update } = setup(21);
    const denied = jest.fn(() => Promise.reject(new Error('已撤权')));
    await expect(
      batch
        ? service.updateItems({ ...base, items: [omitted] }, denied)
        : service.updateItem({ ...base, ...omitted }, denied),
    ).rejects.toThrow('已撤权');
    expect(denied).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
  });
  it.each(['leave', 'absent'])('省略分数，%s 必须没有有效段和开放段', async (resultCode) => {
    const { service, update, punches } = setup(21);
    const decision = { ...omitted, resultCode, recognizedServiceHours: 0 };
    await expect(saveWithoutPoints(service, decision)).rejects.toThrow('更正打卡');
    punches.pop();
    await expect(saveWithoutPoints(service, decision)).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT,
    });
    expect(update).not.toHaveBeenCalled();
    punches.pop();
    await expect(saveWithoutPoints(service, decision)).resolves.toMatchObject({
      resultCode,
      recognizedServiceHours: 0,
      recognizedContributionPoints: 0,
    });
  });
  it.each([undefined, null, '', ' ', false, 0, 9, -1, 1.234, 1000, '3'])(
    '贡献值输入 %p 区分省略和数值',
    (value) => {
      const fields = {
        ...omitted,
        ...(value === undefined ? {} : { recognizedContributionPoints: value }),
      };
      const dto = batch
        ? plainToInstance(AppSettlementBatchUpdateDto, {
            ...base,
            items: [{ ...fields, identityId: item.participationIdentityId }],
          })
        : plainToInstance(AppSettlementUpdateDraftItemDto, { ...base, ...fields });
      expect(validateSync(dto).length === 0).toBe(
        value === undefined || value === 0 || value === 9 || (!batch && value === '3'),
      );
    },
  );
  it.each(['', ' ', null, false, 0])('仅数值零可作零时长传入，收到 %p', (value) => {
    const fields = {
      resultCode: 'leave',
      recognizedServiceHours: value,
      recognizedContributionPoints: 0,
    };
    const dto = batch
      ? plainToInstance(AppSettlementBatchUpdateDto, {
          ...base,
          items: [{ ...fields, identityId: item.participationIdentityId }],
        })
      : plainToInstance(AppSettlementUpdateDraftItemDto, { ...base, ...fields });
    expect(validateSync(dto).length === 0).toBe(value === 0);
  });
});
