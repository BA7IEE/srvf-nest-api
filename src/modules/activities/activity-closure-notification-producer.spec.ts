import type { Prisma } from '@prisma/client';

import type { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { ActivityClosureNotificationProducer } from './activity-closure-notification-producer';
import { freezeResponsibility } from './activity-recipient-freeze';

// 用固定年份的 UTC 瞬间核对跨年，不依赖运行当天或进程时区。
describe.each([2027, 2100])('北京时间 %i 年元旦', (year) => {
  const midnight = Date.UTC(year - 1, 11, 31, 16);
  it.each([
    { instant: midnight - 1, day: `${year - 1}-12-31` },
    { instant: midnight, day: `${year}-01-01` },
    { instant: Date.UTC(year - 1, 11, 31, 17, 30), day: `${year}-01-01` },
  ])('关账通知将 $instant 展示为 $day，保留截止瞬间', async ({ instant, day }) => {
    const tx = {
      notificationOutboxIntent: { findMany: jest.fn().mockResolvedValue([]) },
    } as unknown as Prisma.TransactionClient;
    const enqueue = jest.fn<
      void,
      [
        { eventKey: string; destinationRef: string; payload: { body: string } },
        Prisma.TransactionClient,
      ]
    >();
    const producer = new ActivityClosureNotificationProducer({
      enqueue,
    } as unknown as NotificationOutboxService);
    const archiveWaitingUntil = new Date(instant);
    const eventKey = 'settlement-closure:act-1:2';
    const cohort = await freezeResponsibility(tx, {
      cohortKey: eventKey,
      aggregateType: 'activity',
      aggregateIds: ['act-1'],
      basisRef: ['closureRevision:2'],
      memberIds: ['owner-1'],
      at: new Date(instant - 7 * 86400_000),
    });
    await producer.enqueueClosed(tx, {
      activityId: 'act-1',
      activityTitle: '跨年活动',
      closureRevision: 2,
      settlementVersion: 3,
      personCount: 1,
      serviceHours: '2.50',
      contributionPoints: '3',
      archiveWaitingUntil,
      cohort,
    });
    expect(archiveWaitingUntil.getTime()).toBe(instant);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const [intent, transaction] = enqueue.mock.calls[0];
    expect(transaction).toBe(tx);
    expect(intent).toMatchObject({ eventKey, destinationRef: 'owner-1' });
    expect(intent.payload.body).toContain(`资料归档等待期至 ${day},`);
  });
});
