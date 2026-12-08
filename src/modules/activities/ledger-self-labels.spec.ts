import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { PrismaService } from '../../database/prisma.service';
import type { AuthzService } from '../authz/authz.service';
import type { RbacService } from '../permissions/rbac.service';
import type { AppIdentityResolver } from '../users/app-identity.resolver';
import { LedgerQueryService } from './ledger-query.service';

describe('personal ledger labels', () => {
  const user = { id: 'user-a' } as CurrentUserPayload;
  function fixture() {
    const activity = { findMany: jest.fn() };
    const activitySession = { findMany: jest.fn() };
    const identity = {
      resolve: jest.fn().mockResolvedValue({ canUseApp: true, member: { id: 'member-a' } }),
    };
    const service = new LedgerQueryService(
      { activity, activitySession } as unknown as PrismaService,
      {} as AuthzService,
      {} as RbacService,
      identity as unknown as AppIdentityResolver,
    );
    const entry = {
      entryKey: 'entry-a',
      activityId: 'activity-a',
      sessionId: 'session-a',
      participationIdentityId: 'identity-a',
      ledgerDate: '2026-12-06',
      entryTypeCode: 'credit',
      serviceHoursDelta: 1,
      recognizedPointsDelta: 0,
      creditedPointsDelta: 0,
      cappedOutPointsDelta: 0,
    };
    const list = jest
      .spyOn(service, 'listCommittedEntriesForMemberPage')
      .mockResolvedValue({ items: [entry] as never, total: 1, page: 1, pageSize: 20 });
    return { activity, activitySession, identity, service, list };
  }
  it('resolves only names tied to the current member committed rows', async () => {
    const f = fixture();
    f.activity.findMany.mockResolvedValue([{ id: 'activity-a', title: '救援演练' }]);
    f.activitySession.findMany.mockResolvedValue([
      { id: 'session-a', activityId: 'activity-a', name: '上午场' },
    ]);
    const result = await f.service.listForCurrentMember({ page: 1, pageSize: 20 }, user);
    expect(f.list).toHaveBeenCalledWith('member-a', { page: 1, pageSize: 20 });
    expect(f.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['activity-a'] }, deletedAt: null } }),
    );
    expect(result.items[0]).toMatchObject({ activityTitle: '救援演练', sessionName: '上午场' });
  });
  it('returns empty for foreign entry keys without querying names', async () => {
    const f = fixture();
    f.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const result = await f.service.listForCurrentMember(
      { page: 1, pageSize: 20, entryKey: 'foreign' },
      user,
    );
    expect(f.list).toHaveBeenCalledWith('member-a', { page: 1, pageSize: 20, entryKey: 'foreign' });
    expect(result.items).toEqual([]);
    expect(f.activity.findMany).not.toHaveBeenCalled();
    expect(f.activitySession.findMany).not.toHaveBeenCalled();
  });
  it('does not expose names for missing/deleted or mismatched session records', async () => {
    const f = fixture();
    f.activity.findMany.mockResolvedValue([]);
    f.activitySession.findMany.mockResolvedValue([
      { id: 'session-a', activityId: 'other-activity', name: '不应显示' },
    ]);
    const result = await f.service.listForCurrentMember({ page: 1, pageSize: 20 }, user);
    expect(result.items[0]).toMatchObject({ activityTitle: null, sessionName: null });
  });
});
