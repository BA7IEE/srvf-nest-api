import { Prisma, Role } from '@prisma/client';

import type { PrismaService } from '../../database/prisma.service';
import type { RbacService } from '../permissions/rbac.service';
import type { AppIdentityResolver } from '../users/app-identity.resolver';
import { NotificationReadService } from './notification-read.service';

const USER = {
  id: 'user-1',
  username: 'reader',
  role: Role.USER,
  status: 'ACTIVE',
  memberId: 'member-1',
} as never;

function p2002(target: string[]): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target },
  });
}

function makeService(options?: { transactionError?: Error }) {
  const notificationReadCreate = jest.fn().mockResolvedValue({ id: 'read-1' });
  const notificationUpdate = jest.fn().mockResolvedValue({ id: 'notification-1', readCount: 1 });
  const tx = {
    notificationRead: { create: notificationReadCreate },
    notification: { update: notificationUpdate },
  };
  const transaction = options?.transactionError
    ? jest.fn().mockRejectedValue(options.transactionError)
    : jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx));
  const intent = jest.fn().mockResolvedValue({ aggregateId: 'a1' });
  const activity = jest.fn().mockResolvedValue({ id: 'a1' });
  const notification = jest.fn().mockResolvedValue({
    id: 'notification-1',
    audienceType: 'broadcast',
    statusCode: 'published',
    visibilityCode: 'member',
    visibleOrganizationIds: [],
    deletedAt: null,
  });
  const prisma = {
    $transaction: transaction,
    notificationOutboxIntent: { findFirst: intent },
    activity: { findFirst: activity },
    memberOrganizationMembership: { findMany: jest.fn().mockResolvedValue([]) },
    notification: {
      findFirst: notification,
      // 兼容红测前的旧实现；绿测后写操作必须只命中 transaction client。
      update: notificationUpdate,
    },
    notificationRead: {
      create: notificationReadCreate,
      findUnique: jest.fn().mockResolvedValue(null),
    },
  } as unknown as PrismaService;
  const rbac = { can: jest.fn().mockResolvedValue(false) } as unknown as RbacService;
  const appIdentity = {
    resolve: jest.fn().mockResolvedValue({
      canUseApp: true,
      reason: null,
      member: { id: 'member-1', gradeCode: 'level-1' },
    }),
  } as unknown as AppIdentityResolver;
  return {
    service: new NotificationReadService(prisma, rbac, appIdentity, {
      getActivityManagementScope: jest.fn().mockResolvedValue(undefined),
    } as never),
    intent,
    activity,
    notification,
    transaction,
    notificationReadCreate,
    notificationUpdate,
  };
}

describe('NotificationReadService.markRead 原子幂等', () => {
  it('首次已读在同一 transaction client 内 create read + increment count', async () => {
    const { service, transaction, notificationReadCreate, notificationUpdate } = makeService();

    await expect(service.markRead(USER, 'notification-1')).resolves.toEqual({ read: true });

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(notificationReadCreate).toHaveBeenCalledWith({
      data: { notificationId: 'notification-1', memberId: 'member-1' },
    });
    expect(notificationUpdate).toHaveBeenCalledWith({
      where: { id: 'notification-1' },
      data: { readCount: { increment: 1 } },
    });
  });

  it('只吞 notificationId+memberId 唯一冲突，其他 P2002 原样上抛', async () => {
    const duplicate = makeService({
      transactionError: p2002(['notificationId', 'memberId']),
    });
    await expect(duplicate.service.markRead(USER, 'notification-1')).resolves.toEqual({
      read: true,
    });

    const unrelated = p2002(['otherUniqueField']);
    const other = makeService({ transactionError: unrelated });
    await expect(other.service.markRead(USER, 'notification-1')).rejects.toBe(unrelated);
  });
});

describe('app notification detail and activity visibility', () => {
  const base = {
    id: 'notification-1',
    sourceType: 'system',
    visibilityCode: 'member',
    visibleOrganizationIds: [],
    statusCode: 'published',
    deletedAt: null,
  };
  it('offers a link only from a matching system intent and a currently readable activity without marking the message', async () => {
    const { service, intent, activity, transaction, notification } = makeService();
    notification.mockResolvedValue({
      ...base,
      audienceType: 'directed',
      recipientMemberId: 'member-1',
    });
    await expect(service.appDetail(USER, base.id)).resolves.toMatchObject({
      activityId: 'a1',
      read: false,
    });
    expect(intent).toHaveBeenCalledWith({
      where: {
        id: base.id,
        aggregateType: 'activity',
        eventType: 'notification.targeted',
        destinationType: 'member',
        destinationRef: 'member-1',
      },
      select: { aggregateId: true },
    });
    expect(activity.mock.calls).toMatchObject([
      [
        {
          where: {
            id: 'a1',
            statusCode: 'published',
            deletedAt: null,
            OR: [
              { visibilityCode: null },
              { visibilityCode: 'internal' },
              {
                visibilityCode: 'department',
                OR: [
                  {
                    organization: {
                      memberOrganizationMemberships: {
                        some: {
                          memberId: 'member-1',
                          status: 'ACTIVE',
                          deletedAt: null,
                          endedAt: null,
                          member: {
                            status: 'ACTIVE',
                            deletedAt: null,
                            users: { some: { status: 'ACTIVE', deletedAt: null } },
                          },
                        },
                      },
                    },
                  },
                  { initiatorMemberId: 'member-1' },
                ],
              },
              {
                visibilityCode: 'invitation',
                invitations: {
                  some: {
                    memberId: 'member-1',
                    OR: [
                      { statusCode: 'accepted' },
                      { statusCode: 'pending', expiresAt: { gt: expect.any(Date) as Date } },
                    ],
                  },
                },
              },
            ],
          },
          select: { id: true },
        },
      ],
    ]);
    expect(transaction).not.toHaveBeenCalled();
  });
  it('requires the system broadcast destination to match its audience', async () => {
    const { service, intent, notification } = makeService();
    notification.mockResolvedValue({ ...base, audienceType: 'broadcast' });
    await expect(service.appDetail(USER, base.id)).resolves.toMatchObject({ activityId: 'a1' });
    expect(intent).toHaveBeenCalledWith({
      where: {
        id: base.id,
        aggregateType: 'activity',
        eventType: 'notification.system-broadcast',
        destinationType: 'visibility',
        destinationRef: 'member',
      },
      select: { aggregateId: true },
    });
  });
  it('retains the message without a link when the activity is no longer visible or its source is unrelated', async () => {
    const { service, activity, intent, notification } = makeService();
    notification.mockResolvedValue({
      ...base,
      audienceType: 'directed',
      recipientMemberId: 'member-1',
    });
    activity.mockResolvedValue(null);
    await expect(service.appDetail(USER, base.id)).resolves.not.toHaveProperty('activityId');
    intent.mockResolvedValue(null);
    await expect(service.appDetail(USER, base.id)).resolves.not.toHaveProperty('activityId');
    notification.mockResolvedValue({ ...base, sourceType: 'admin', audienceType: 'broadcast' });
    await expect(service.appDetail(USER, base.id)).resolves.not.toHaveProperty('activityId');
    expect(intent).toHaveBeenCalledTimes(2);
    expect(activity).toHaveBeenCalledTimes(1);
  });
  it('does not resolve links for someone else’s message', async () => {
    const { service, intent, notification } = makeService();
    notification.mockResolvedValue({
      ...base,
      audienceType: 'directed',
      recipientMemberId: 'other',
    });
    await expect(service.appDetail(USER, base.id)).rejects.toThrow();
    expect(intent).not.toHaveBeenCalled();
  });
});
