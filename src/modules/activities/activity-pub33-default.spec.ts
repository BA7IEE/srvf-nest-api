import type { Prisma } from '@prisma/client';
import type { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { ActivityNotificationProducer } from './activity-notification-producer';
import { freezeAudienceTags, isFrozenCohort } from './activity-recipient-freeze';

describe('发布 33 · 开放报名不代表选择招募', () => {
  const at = new Date('2099-08-01T00:00:00Z');
  const notice = {
    activityId: 'pub33',
    activityTitle: '合成培训',
    publishedAt: at,
    startAt: at,
    requiresInsurance: false,
  };

  function fixture() {
    const tx = {
      notificationOutboxIntent: { findMany: jest.fn().mockResolvedValue([]) },
      member: { findMany: jest.fn().mockResolvedValue([{ id: 'host-member' }]) },
    } as unknown as Prisma.TransactionClient;
    const outbox = { enqueue: jest.fn(), enqueueMany: jest.fn() };
    const service = outbox as unknown as NotificationOutboxService;
    const producer = new ActivityNotificationProducer(service);
    return { tx, outbox, producer };
  }

  it.each(['internal', 'department'])('%s 默认不招募', async (visibilityCode) => {
    const { tx, outbox, producer } = fixture();
    const audience = await freezeAudienceTags(tx, {
      activityId: notice.activityId,
      publication: { visibilityCode, organizationId: 'host' },
      audienceTagCodes: null,
      at,
    });
    await producer.enqueuePublished(tx, { ...notice, audience, isPublicRegistration: true });
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(outbox.enqueueMany).not.toHaveBeenCalled();
  });

  it('明确选全队时仍由承办部门限定名单，使用原事务', async () => {
    const { tx, outbox, producer } = fixture();
    const cohort = await freezeAudienceTags(tx, {
      activityId: notice.activityId,
      publication: { visibilityCode: 'department', organizationId: 'host' },
      audienceTagCodes: [],
      at,
    });
    if (!isFrozenCohort(cohort)) throw new Error('expected a directed cohort');
    await producer.enqueuePublishedWithAudienceTags(tx, { ...notice, cohort });
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(outbox.enqueueMany).toHaveBeenCalledWith(
      [expect.objectContaining({ destinationRef: 'host-member' })],
      tx,
    );
  });
});
