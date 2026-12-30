import type { Prisma } from '@prisma/client';

import type { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { ActivityNotificationProducer } from './activity-notification-producer';
import {
  freezeAudienceTags,
  freezeRegistrationRoster,
  isFrozenCohort,
  type FrozenBroadcastAudience,
  type FrozenRecipientCohort,
} from './activity-recipient-freeze';

/**
 * ⚠️ 冻结批次**只能由真的冻结服务造**(品牌类型挡住手搓对象)。所以这里不写假的
 * cohort,而是拿真服务 + 空 outbox 的假 tx 现算一个 —— 单测同时钉住「producer 的
 * 入参形状」与「冻结入口真的能产出它」两件事。
 */
const emptyOutboxTx = {
  notificationOutboxIntent: { findMany: jest.fn().mockResolvedValue([]) },
} as unknown as Prisma.TransactionClient;

async function frozenRoster(
  cohortKey: string,
  memberIds: string[],
  at: Date,
): Promise<FrozenRecipientCohort> {
  return freezeRegistrationRoster(emptyOutboxTx, {
    cohortKey,
    aggregateType: 'activity',
    aggregateIds: ['act-1'],
    basisRef: ['spec'],
    memberIds,
    at,
  });
}

async function frozenBroadcast(at: Date): Promise<FrozenBroadcastAudience> {
  const audience = await freezeAudienceTags(emptyOutboxTx, {
    publication: { visibilityCode: 'internal', organizationId: 'org-1' },
    activityId: 'act-1',
    audienceTagCodes: null,
    at,
  });
  if (isFrozenCohort(audience)) throw new Error('broadcast expected');
  return audience;
}

function stampOf(cohortKey: string, at: Date, cohortSize: number, basisKind: string) {
  return {
    cohortKey,
    algorithmVersion: 1,
    basisKind,
    basisRef: basisKind === 'broadcast-visibility' ? [] : ['spec'],
    computedAt: at.toISOString(),
    cohortSize,
  };
}

function makeFixture() {
  const tx = {
    wecomSettings: { findFirst: jest.fn().mockResolvedValue(null) },
    activityRegistration: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'reg-1',
          updatedAt: new Date('2026-07-27T00:00:04.000Z'),
        },
      ]),
    },
  };
  const outbox = {
    enqueue: jest
      .fn<Promise<{ id: string }>, [Record<string, unknown>, unknown]>()
      .mockResolvedValue({ id: 'intent-1' }),
    enqueueMany: jest
      .fn<Promise<Array<{ id: string }>>, [Array<Record<string, unknown>>, unknown]>()
      .mockResolvedValue([{ id: 'intent-1' }]),
  };
  const producer = new ActivityNotificationProducer(outbox as unknown as NotificationOutboxService);
  return { tx, outbox, producer };
}

describe('ActivityNotificationProducer', () => {
  describe('N16 只向受影响的原收件人追加企微', () => {
    const at = new Date('2026-07-27T01:00:00Z');
    const enabled = { enabled: true, messageEnabled: true, corpId: 'corp-sample' };
    const roster = () => frozenRoster('cohort:one', ['member-1', 'member-2'], at);
    const startAt = new Date('2026-08-01T08:00:00Z');
    const endAt = new Date('2026-08-01T12:00:00Z');
    const before = { startAt, endAt, location: '集合点' };
    const context = { activityId: 'act-1', activityTitle: '演练', versionKey: 'review:one' };
    it.each(['取消', '终止', '取消单场'])('%s 共用冻结名单且不逐人查开关', async (kind) => {
      const { producer, tx, outbox } = makeFixture();
      tx.wecomSettings.findFirst.mockResolvedValue(enabled);
      const client = tx as unknown as Prisma.TransactionClient;
      const input = { ...context, cohort: await roster() };
      if (kind === '取消')
        await producer.enqueueCancellation(client, {
          ...input,
          cancelledAt: at,
          cancelReason: null,
        });
      else if (kind === '终止')
        await producer.enqueueTermination(client, {
          ...input,
          terminatedAt: at,
          reason: '因雨',
          checkoutDeadline: null,
        });
      else await producer.enqueueSessionCancellation(client, { ...input, sessionNames: ['甲场'] });
      const events =
        kind === '取消'
          ? outbox.enqueue.mock.calls.map(([entry]) => entry)
          : outbox.enqueueMany.mock.calls[0][0];
      expect(events.map((item) => item.destinationRef)).toEqual(['member-1', 'member-2']);
      for (const item of events)
        expect(item.payload).toMatchObject({
          recipientMemberId: item.destinationRef,
          channels: ['in-app', 'wecom'],
        });
      expect(tx.wecomSettings.findFirst).toHaveBeenCalledTimes(1);
    });
    it.each([
      { after: { ...before, location: '新地址' }, channels: ['in-app'] },
      {
        after: { ...before, startAt: new Date(startAt.getTime() + 60000) },
        channels: ['in-app', 'wecom'],
      },
      {
        after: { ...before, endAt: new Date(endAt.getTime() + 60000) },
        channels: ['in-app', 'wecom'],
      },
    ])('直接修改，只有时间发生变化才发企微 %j', async ({ after, channels }) => {
      const { producer, tx, outbox } = makeFixture();
      tx.wecomSettings.findFirst.mockResolvedValue(enabled);
      await producer.enqueueScheduleChange(tx as unknown as Prisma.TransactionClient, {
        ...context,
        cohort: await roster(),
        before,
        after,
        requiresInsurance: false,
      });
      expect(outbox.enqueue).toHaveBeenCalledTimes(2);
      for (const [entry] of outbox.enqueue.mock.calls)
        expect(entry.payload).toMatchObject({ channels });
    });
    it('逐场改期的企微名单必须与冻结名单取交集，其余人仍有原站内提醒', async () => {
      const { producer, tx, outbox } = makeFixture();
      tx.wecomSettings.findFirst.mockResolvedValue(enabled);
      await producer.enqueueScheduleChange(tx as unknown as Prisma.TransactionClient, {
        ...context,
        cohort: await roster(),
        before: null,
        after: null,
        rescheduled: new Set(['member-2', 'member-3']),
        requiresInsurance: false,
      });
      expect(outbox.enqueue.mock.calls.map(([item]) => item.payload)).toMatchObject([
        { recipientMemberId: 'member-1', channels: ['in-app'] },
        { recipientMemberId: 'member-2', channels: ['in-app', 'wecom'] },
      ]);
    });
    it('整场改期和仅编辑正文分开，不能把普通变更审核推送到企微', async () => {
      for (const changed of [true, false]) {
        const { producer, tx, outbox } = makeFixture();
        tx.wecomSettings.findFirst.mockResolvedValue(enabled);
        await producer.enqueueScheduleChange(tx as unknown as Prisma.TransactionClient, {
          ...context,
          cohort: await roster(),
          before: null,
          after: null,
          rescheduled: changed ? 'all' : new Set<string>(),
          requiresInsurance: false,
        });
        expect(outbox.enqueue).toHaveBeenCalledTimes(2);
        for (const [entry] of outbox.enqueue.mock.calls)
          expect(entry.payload).toMatchObject({
            channels: changed ? ['in-app', 'wecom'] : ['in-app'],
          });
      }
    });
    it('扩容递补只发给冻结名单中的递补本人', async () => {
      const { producer, tx, outbox } = makeFixture();
      tx.wecomSettings.findFirst.mockResolvedValue(enabled);
      await producer.enqueueWaitlistPromotions(tx as unknown as Prisma.TransactionClient, {
        activityTitle: '演练',
        cohort: await roster(),
        promoted: [
          { registrationId: 'reg-1', memberId: 'member-1' },
          { registrationId: 'reg-2', memberId: 'member-3' },
        ],
      });
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
      expect(outbox.enqueue.mock.calls[0][0]).toMatchObject({
        destinationRef: 'member-1',
        payload: { channels: ['in-app', 'wecom'] },
      });
    });
  });

  it('提前终止只给冻结名单各写一份站内信，使用真实签退截止，没有剩余场次时不承诺还能签退', async () => {
    const { tx, outbox, producer } = makeFixture();
    const terminatedAt = new Date('2026-08-01T15:31:03.001Z');
    const input = {
      activityId: 'act-1',
      activityTitle: '晚间训练',
      reason: '场馆闭馆',
      terminatedAt,
      cohort: await frozenRoster(
        'activity-terminate:act-1:' + terminatedAt.toISOString(),
        ['m1', 'm1'],
        terminatedAt,
      ),
    };
    await producer.enqueueTermination(tx as unknown as Prisma.TransactionClient, {
      ...input,
      checkoutDeadline: new Date('2026-08-01T16:01:03.001Z'),
    });
    expect(outbox.enqueueMany).toHaveBeenCalledTimes(1);
    const [requests, transaction] = outbox.enqueueMany.mock.calls[0];
    expect(transaction).toBe(tx);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      destinationRef: 'm1',
      eventKey: 'activity-terminate:act-1:2026-08-01T15:31:03.001Z:m1',
    });
    const delivery = requests[0]?.payload;
    expect(delivery).toHaveProperty('channels', ['in-app']);
    expect(delivery).toHaveProperty(
      'body',
      expect.stringContaining('2026-08-02 00:01:03（北京时间）前签退'),
    );
    await producer.enqueueTermination(tx as unknown as Prisma.TransactionClient, {
      ...input,
      checkoutDeadline: null,
    });
    expect(outbox.enqueueMany.mock.calls[1]?.[0][0]?.payload).toEqual(
      expect.objectContaining({
        body: '「晚间训练」已提前终止。原因：场馆闭馆。',
      }),
    );
  });

  it('应急通知按北京时间跨日，零点不写24点，保留非零秒，投递键不变', async () => {
    const { tx, outbox, producer } = makeFixture();
    const startAt = new Date('2026-12-12T15:59:59Z');
    tx.wecomSettings.findFirst.mockResolvedValue({
      enabled: true,
      messageEnabled: true,
      corpId: 'corp-sample',
    });
    await producer.enqueueEmergencyCall(tx as unknown as Prisma.TransactionClient, {
      activityId: 'act-1',
      initiationId: 'emergency-1',
      title: '演练',
      startAt,
      endAt: new Date('2026-12-12T16:00:00Z'),
      coarseLocation: '训练场',
      cohort: await frozenRoster('activity-emergency:emergency-1', ['member-1'], startAt),
    });
    expect(outbox.enqueueMany.mock.calls[0]?.[0]).toMatchObject([
      {
        eventKey: 'activity-emergency:emergency-1:member-1',
        payload: {
          body: '「演练」紧急呼叫，预计时间 2026-12-12 23:59:59 至 2026-12-13 00:00（北京时间），粗略地点 训练场。',
          channels: ['in-app'],
        },
      },
    ]);
  });

  it('公开发布:publishedAt 组成稳定 broadcast eventKey；非公开不入队', async () => {
    const { tx, outbox, producer } = makeFixture();
    const base = {
      activityId: 'act-1',
      activityTitle: '公开演练',
      publishedAt: new Date('2026-07-27T00:00:01.000Z'),
      startAt: new Date('2026-08-01T08:00:00.000Z'),
      location: '合成集合点丙',
      requiresInsurance: true,
    };
    const audience = await frozenBroadcast(base.publishedAt);
    await producer.enqueuePublished(tx as unknown as Prisma.TransactionClient, {
      ...base,
      isPublicRegistration: true,
      audience,
    });
    await producer.enqueuePublished(tx as unknown as Prisma.TransactionClient, {
      ...base,
      activityId: 'act-private',
      isPublicRegistration: false,
      audience,
    });

    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(outbox.enqueue).toHaveBeenCalledWith(
      {
        eventKey: 'activity-publish:act-1:2026-07-27T00:00:01.000Z',
        eventType: 'notification.system-broadcast',
        payloadVersion: 1,
        payload: {
          notificationTypeCode: 'activity-published',
          title: '新活动已发布',
          body: '「公开演练」已发布，开始时间 2026-08-01 16:00（北京时间），地点请在活动详情中查看。 本活动要求有效保险，请在报名前确认覆盖期。',
          visibilityCode: 'member',
          recipientFreeze: stampOf(
            'activity-publish-audience:act-1:2026-07-27T00:00:01.000Z',
            base.publishedAt,
            0,
            'broadcast-visibility',
          ),
        },
        aggregateType: 'activity',
        aggregateId: 'act-1',
        destinationType: 'visibility',
        destinationRef: 'member',
      },
      tx,
    );
  });

  it('取消:同一 cancelledAt 按 member 生成互异 intent', async () => {
    const { tx, outbox, producer } = makeFixture();
    await producer.enqueueCancellation(tx as unknown as Prisma.TransactionClient, {
      activityId: 'act-1',
      activityTitle: '夜训',
      cancelledAt: new Date('2026-07-27T00:00:02.000Z'),
      cancelReason: '暴雨',
      cohort: await frozenRoster(
        'activity-cancel:act-1:2026-07-27T00:00:02.000Z',
        ['member-1', 'member-2'],
        new Date('2026-07-27T00:00:02.000Z'),
      ),
    });

    expect(outbox.enqueue).toHaveBeenCalledTimes(2);
    expect(outbox.enqueue.mock.calls.map(([input]) => String(input.eventKey))).toEqual([
      'activity-cancel:act-1:2026-07-27T00:00:02.000Z:member-1',
      'activity-cancel:act-1:2026-07-27T00:00:02.000Z:member-2',
    ]);
  });

  it('B7 定向发布:一次 enqueueMany 写入去重后的逐会员 intent，绝不回退广播', async () => {
    const { tx, outbox, producer } = makeFixture();
    tx.wecomSettings.findFirst.mockResolvedValue({
      enabled: true,
      messageEnabled: true,
      corpId: 'corp-sample',
    });
    const notice = {
      activityId: 'act-1',
      activityTitle: '受众标签演练',
      publishedAt: new Date('2026-07-27T00:00:02.000Z'),
      startAt: new Date('2026-08-01T08:00:00.000Z'),
      location: '合成集合点丙',
      requiresInsurance: false,
      cohort: await frozenRoster(
        'activity-publish-audience:act-1:2026-07-27T00:00:02.000Z',
        ['member-1', 'member-2'],
        new Date('2026-07-27T00:00:02.000Z'),
      ),
    };
    await producer.enqueuePublishedWithAudienceTags(
      tx as unknown as Prisma.TransactionClient,
      notice,
    );

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(outbox.enqueueMany).toHaveBeenCalledWith(
      [
        {
          eventKey: 'activity-publish-audience:act-1:2026-07-27T00:00:02.000Z:member-1',
          eventType: 'notification.targeted',
          payloadVersion: 1,
          payload: {
            recipientMemberId: 'member-1',
            notificationTypeCode: 'activity-published',
            title: '新活动已发布',
            body: '「受众标签演练」已发布，开始时间 2026-08-01 16:00（北京时间），地点请在活动详情中查看。',
            channels: ['in-app'],
            recipientFreeze: stampOf(
              'activity-publish-audience:act-1:2026-07-27T00:00:02.000Z',
              new Date('2026-07-27T00:00:02.000Z'),
              2,
              'registration-roster',
            ),
          },
          aggregateType: 'activity',
          aggregateId: 'act-1',
          destinationType: 'member',
          destinationRef: 'member-1',
        },
        {
          eventKey: 'activity-publish-audience:act-1:2026-07-27T00:00:02.000Z:member-2',
          eventType: 'notification.targeted',
          payloadVersion: 1,
          payload: {
            recipientMemberId: 'member-2',
            notificationTypeCode: 'activity-published',
            title: '新活动已发布',
            body: '「受众标签演练」已发布，开始时间 2026-08-01 16:00（北京时间），地点请在活动详情中查看。',
            channels: ['in-app'],
            recipientFreeze: stampOf(
              'activity-publish-audience:act-1:2026-07-27T00:00:02.000Z',
              new Date('2026-07-27T00:00:02.000Z'),
              2,
              'registration-roster',
            ),
          },
          aggregateType: 'activity',
          aggregateId: 'act-1',
          destinationType: 'member',
          destinationRef: 'member-2',
        },
      ],
      tx,
    );
  });

  it.each([true, false])('空标签按全员定向，开放报名为 %s 时也不保存加入方式', async (open) => {
    const { outbox, producer } = makeFixture();
    const tx = {
      ...emptyOutboxTx,
      member: {
        findMany: jest.fn().mockResolvedValue([{ id: 'm2' }, { id: 'm1' }, { id: 'm2' }]),
      },
    } as unknown as Prisma.TransactionClient;
    const at = new Date('2026-07-27T00:00:01.000Z');
    const audience = await freezeAudienceTags(tx, {
      publication: { visibilityCode: 'internal', organizationId: 'org-1' },
      activityId: 'act-1',
      audienceTagCodes: [],
      at,
    });
    // 模拟带额外字段的旧调用者。只保留原题、时间和保险提示。
    const input = {
      activityId: 'act-1',
      activityTitle: '线上集合地点说明会',
      publishedAt: at,
      startAt: new Date('2026-08-01T08:00:12.000Z'),
      location: '合成线上房间甲',
      locationSupplement: '合成加入说明乙',
      requiresInsurance: true,
      isPublicRegistration: open,
      audience,
    };
    await producer.enqueuePublished(tx, input);
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(outbox.enqueueMany).toHaveBeenCalledTimes(open ? 1 : 0);
    if (!open) return;

    const intents = outbox.enqueueMany.mock.calls[0][0];
    expect(intents.map((row) => row.destinationRef)).toEqual(['m1', 'm2']);
    for (const intent of intents) {
      expect(intent.payload).toEqual({
        recipientMemberId: intent.destinationRef,
        notificationTypeCode: 'activity-published',
        title: '新活动已发布',
        body: '「线上集合地点说明会」已发布，开始时间 2026-08-01 16:00:12（北京时间），地点请在活动详情中查看。 本活动要求有效保险，请在报名前确认覆盖期。',
        channels: ['in-app'],
        recipientFreeze: audience.stamp,
      });
    }
    expect(JSON.stringify(intents)).not.toMatch(/合成线上房间甲|合成加入说明乙/);
  });

  it('直接改期:payload 保留新旧安排与保险提示', async () => {
    const { tx, outbox, producer } = makeFixture();
    await producer.enqueueScheduleChange(tx as unknown as Prisma.TransactionClient, {
      activityId: 'act-1',
      activityTitle: '改期演练',
      versionKey: '2026-07-27T00:00:03.000Z',
      before: {
        startAt: new Date('2026-08-01T08:00:00.000Z'),
        endAt: new Date('2026-08-01T12:00:00.000Z'),
        location: '梧桐山',
      },
      after: {
        startAt: new Date('2026-08-02T08:00:00.000Z'),
        endAt: new Date('2026-08-02T12:00:00.000Z'),
        location: '莲花山',
      },
      requiresInsurance: true,
      cohort: await frozenRoster(
        'activity-change:act-1:2026-07-27T00:00:03.000Z',
        ['member-1'],
        new Date('2026-07-27T00:00:03.000Z'),
      ),
    });

    expect(outbox.enqueue).toHaveBeenCalledWith(
      {
        eventKey: 'activity-change:act-1:2026-07-27T00:00:03.000Z:member-1',
        eventType: 'notification.targeted',
        payloadVersion: 1,
        payload: {
          recipientMemberId: 'member-1',
          notificationTypeCode: 'activity-changed',
          title: '活动安排已变更',
          body: '您报名的「改期演练」安排有变更：开始时间：2026-08-01 16:00 → 2026-08-02 16:00（北京时间）；结束时间：2026-08-01 20:00 → 2026-08-02 20:00（北京时间）；地点：梧桐山 → 莲花山。 保险覆盖按原日期核验，请按调整后的活动时段重新确认。',
          channels: ['in-app'],
          recipientFreeze: stampOf(
            'activity-change:act-1:2026-07-27T00:00:03.000Z',
            new Date('2026-07-27T00:00:03.000Z'),
            1,
            'registration-roster',
          ),
        },
        aggregateType: 'activity',
        aggregateId: 'act-1',
        destinationType: 'member',
        destinationRef: 'member-1',
      },
      tx,
    );
  });

  it('候补递补:registration.updatedAt 组成与 L1 一致的 eventKey', async () => {
    const { tx, outbox, producer } = makeFixture();
    await producer.enqueueWaitlistPromotions(tx as unknown as Prisma.TransactionClient, {
      activityTitle: '扩容活动',
      promoted: [{ registrationId: 'reg-1', memberId: 'member-1' }],
      cohort: await frozenRoster(
        'waitlist-promote:act-1',
        ['member-1'],
        new Date('2026-07-27T00:00:04.000Z'),
      ),
    });

    expect(outbox.enqueue).toHaveBeenCalledWith(
      {
        eventKey: 'waitlist-promote:reg-1:2026-07-27T00:00:04.000Z',
        eventType: 'notification.targeted',
        payloadVersion: 1,
        payload: {
          recipientMemberId: 'member-1',
          notificationTypeCode: 'registration-result',
          title: '候补已递补',
          body: '您报名的「扩容活动」已从候补递补，现已进入待审核。',
          channels: ['in-app'],
          recipientFreeze: stampOf(
            'waitlist-promote:act-1',
            new Date('2026-07-27T00:00:04.000Z'),
            1,
            'registration-roster',
          ),
        },
        aggregateType: 'activity_registration',
        aggregateId: 'reg-1',
        destinationType: 'member',
        destinationRef: 'member-1',
      },
      tx,
    );
  });

  it('审核结果:reviewId + reviewedAt 稳定指向事务内解析的收件人', async () => {
    const { tx, outbox, producer } = makeFixture();
    tx.wecomSettings.findFirst.mockResolvedValue({
      enabled: true,
      messageEnabled: true,
      corpId: 'corp-sample',
    });
    await producer.enqueueReviewOutcome(tx as unknown as Prisma.TransactionClient, {
      reviewId: 'review-1',
      activityId: 'act-1',
      activityTitle: '审核活动',
      reviewedAt: new Date('2026-07-27T00:00:05.000Z'),
      cohort: await frozenRoster(
        'activity-review-outcome:review-1:2026-07-27T00:00:05.000Z',
        ['member-owner'],
        new Date('2026-07-27T00:00:05.000Z'),
      ),
      approved: false,
      reviewNote: '调整时间',
    });

    expect(outbox.enqueue).toHaveBeenCalledWith(
      {
        eventKey: 'activity-review-outcome:review-1:2026-07-27T00:00:05.000Z',
        eventType: 'notification.targeted',
        payloadVersion: 1,
        payload: {
          recipientMemberId: 'member-owner',
          notificationTypeCode: 'general',
          title: '活动发布审核已退回',
          body: '「审核活动」发布审核已退回。原因：调整时间',
          channels: ['in-app'],
          recipientFreeze: stampOf(
            'activity-review-outcome:review-1:2026-07-27T00:00:05.000Z',
            new Date('2026-07-27T00:00:05.000Z'),
            1,
            'registration-roster',
          ),
        },
        aggregateType: 'activity_publish_review',
        aggregateId: 'review-1',
        destinationType: 'member',
        destinationRef: 'member-owner',
      },
      tx,
    );
  });
});
