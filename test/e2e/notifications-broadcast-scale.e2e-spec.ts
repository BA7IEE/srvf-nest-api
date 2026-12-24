import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { PrismaService } from '../../src/database/prisma.service';
import { AuditLogsService } from '../../src/modules/audit-logs/audit-logs.service';
import {
  OUTBOX_EVENT_ADMIN_SMS,
  OUTBOX_EVENT_WECHAT_DELIVERY,
  OUTBOX_EVENT_WECOM_DELIVERY,
} from '../../src/modules/notifications/notification.constants';
import { NotificationOutboxHandlers } from '../../src/modules/notifications/notification-outbox.handlers';
import { NotificationOutboxService } from '../../src/modules/notifications/notification-outbox.service';
import { NotificationOutboxWorker } from '../../src/modules/notifications/notification-outbox.worker';
import { NotificationService } from '../../src/modules/notifications/notification.service';
import { createTestUser } from '../fixtures/users.fixture';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

// 保留尾批。只执行确认和广播展开，不消费逐人任务，不调用外部渠道。
const memberIds = Array.from({ length: 2003 }, (_, i) => `cm${String(i).padStart(23, '0')}`);
const templateId = 'scale-broadcast-template';
const notificationTypeCode = 'scale-broadcast';
const corpId = 'ww-scale-test';
const meta = { requestId: 'broadcast-scale', ip: null, ua: null };
const channels = [
  ['wechat', OUTBOX_EVENT_WECHAT_DELIVERY],
  ['wecom', OUTBOX_EVENT_WECOM_DELIVERY],
] as const;

describe('全队通知在默认事务超时内完整入队', () => {
  let app: INestApplication;
  let db: PrismaService;
  let notificationId: string;
  let admin: CurrentUserPayload;
  let service: NotificationService;
  let outbox: NotificationOutboxService;

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(PrismaService);
    service = app.get(NotificationService);
    outbox = app.get(NotificationOutboxService);
  });

  beforeAll(async () => {
    await resetDb(app);
  });

  beforeAll(async () => {
    const { id, username, role, status, memberId } = await createTestUser(app, {
      username: 'broadcast_admin',
      role: Role.SUPER_ADMIN,
    });
    admin = { id, username, role, status, memberId };
    await db.member.createMany({
      data: memberIds.map((id, i) => ({
        id,
        memberNo: `SCALE${i}`,
        ...memberIdentityData(`合成队员${i}`),
      })),
    });
    await db.user.createMany({
      data: memberIds.map((memberId, i) => ({
        id: `user-${i}`,
        username: `broadcast_${i}`,
        passwordHash: 'disabled',
        memberId,
        phone: `139${String(i).padStart(8, '0')}`,
      })),
    });
    await db.smsSettings.create({
      data: { providerType: 'DEV_STUB', enabled: true, templateIdNotification: templateId },
    });
    await db.wechatSubscribeTemplate.create({ data: { notificationTypeCode, templateId } });
    await db.wechatSubscriptionQuota.createMany({
      data: memberIds.map((memberId) => ({ memberId, templateId, availableCount: 1 })),
    });
    await db.wecomSettings.create({
      data: {
        providerType: 'DEV_STUB',
        enabled: true,
        messageEnabled: true,
        corpId,
        webBaseUrl: 'https://scale.example.org',
      },
    });
    await db.wecomIdentity.createMany({
      data: memberIds.map((_, i) => ({
        userId: `user-${i}`,
        corpId,
        wecomUserId: `scale-${i}`,
        bindingSource: 'me',
      })),
    });
    notificationId = await publish(['sms', 'wechat', 'wecom']);
  });

  afterAll(async () => {
    await app.close();
  });

  async function publish(selected: string[]) {
    const notification = await db.notification.create({
      data: {
        title: '全队通知',
        body: '仅供测试',
        notificationTypeCode,
        statusCode: 'draft',
        visibilityCode: 'member',
        channels: ['in-app', ...selected],
      },
    });
    await service.publish(notification.id, admin, meta);
    return notification.id;
  }

  async function expectFullAudience(eventType: string) {
    const rows = await db.notificationOutboxIntent.findMany({
      where: { aggregateId: notificationId, eventType },
      select: { destinationRef: true, status: true, attempts: true },
    });
    expect(rows.map((row) => row.destinationRef).sort()).toEqual(memberIds);
    expect(rows.every((row) => row.status === 'pending' && row.attempts === 0)).toBe(true);
  }

  it('短信确认后立即返回，重复确认时同一收件人仍只有一个在途任务', async () => {
    const send = () => service.sendSms(notificationId, { confirmed: true }, admin, meta);
    const start = performance.now();
    const receipt = await send();
    console.info(
      'BROADCAST_SCALE',
      'sms',
      memberIds.length,
      Math.round(performance.now() - start),
      'ms',
    );
    expect(receipt).toEqual({
      confirmed: true,
      recipientCount: memberIds.length,
      sent: 0,
      failed: 0,
      skipped: 0,
    });
    await expectFullAudience(OUTBOX_EVENT_ADMIN_SMS);
    expect(await send()).toEqual({ ...receipt, failed: memberIds.length });
    await expectFullAudience(OUTBOX_EVENT_ADMIN_SMS);
    expect(await db.smsSendLog.count()).toBe(0);
  });

  it('短信写完后审计失败，所有批次一起回滚', async () => {
    const id = await publish(['sms']);
    const failure = new Error('audit unavailable');
    const audit = jest.spyOn(app.get(AuditLogsService), 'log').mockRejectedValueOnce(failure);
    try {
      await expect(service.sendSms(id, { confirmed: true }, admin, meta)).rejects.toBe(failure);
    } finally {
      audit.mockRestore();
    }
    expect(await db.notificationOutboxIntent.count({ where: { aggregateId: id } })).toBe(0);
  });

  it.each(channels)('%s 展开后、确认完成前重跑同一个广播，不增不漏', async (channel, eventType) => {
    const [root] = await outbox.claim('broadcast-scale', {
      eventKey: `${channel}-broadcast:${notificationId}:1`,
    });
    const guard = { beforeEffect: jest.fn() };
    const handlers = app.get(NotificationOutboxHandlers);
    for (const phase of ['first', 'replay']) {
      const start = performance.now();
      const result = await handlers.execute(root, guard);
      console.info(
        'BROADCAST_SCALE',
        channel,
        phase,
        memberIds.length,
        Math.round(performance.now() - start),
        'ms',
      );
      expect(result).toMatchObject({
        effectPerformed: false,
        value: { expanded: memberIds.length },
      });
      await expectFullAudience(eventType);
    }
    await outbox.ack(root, false);
    expect(guard.beforeEffect).not.toHaveBeenCalled();
    expect(await db.notificationDelivery.count({ where: { notificationId } })).toBe(0);
  });

  it.each(channels)(
    '%s 尾批撞到旧发布的在途任务，整笔回滚并延期，释放后可完整重跑',
    async (channel, eventType) => {
      const id = await publish([channel]);
      const [first] = await outbox.claim('old-root', { eventKey: `${channel}-broadcast:${id}:1` });
      const last = memberIds[memberIds.length - 1];
      await outbox.enqueueBroadcastDeliveries(first, { notificationId: id, publishGeneration: 1 }, [
        last,
      ]);
      await outbox.ack(first, false);
      await service.unpublish(id, admin, meta);
      await service.publish(id, admin, meta);
      const eventKey = `${channel}-broadcast:${id}:2`;
      const worker = app.get(NotificationOutboxWorker);
      await expect(worker.drainEventKey(eventKey)).resolves.toMatchObject({
        claimed: 1,
        succeeded: 0,
        failed: 0,
        dead: 0,
      });
      const deferred = await db.notificationOutboxIntent.findUniqueOrThrow({ where: { eventKey } });
      expect(deferred).toMatchObject({ status: 'pending', attempts: 0, leaseOwner: null });
      const where = { aggregateId: id, eventType, status: 'pending' };
      expect(await db.notificationOutboxIntent.count({ where })).toBe(1);

      const [oldChild] = await outbox.claim('old-child', {
        eventKey: `${channel}-delivery:${id}:${first.id}:${last}`,
      });
      await outbox.ack(oldChild, false);
      const [retry] = await outbox.claim('retry-root', { eventKey, now: deferred.availableAt });
      await expect(worker.executeReserved(retry)).resolves.toMatchObject({
        expanded: memberIds.length,
      });
      const children = await db.notificationOutboxIntent.findMany({
        where,
        select: { destinationRef: true },
      });
      expect(children.map((row) => row.destinationRef).sort()).toEqual(memberIds);
    },
  );
});
