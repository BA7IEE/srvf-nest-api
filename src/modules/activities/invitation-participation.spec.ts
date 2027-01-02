import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { ActivityAccessService } from './activity-access.service';
import { ActivityImageSigningService } from './activity-image-signing.service';
import { AppActivitiesService } from './app-activities.service';
import { departmentInvitationReads } from './app-activity-visibility';
import { invitedSessions, loadDepartmentInvitations } from './department-invitation-read';
import {
  continuedInvitationSession,
  type AcceptedInvitation,
  type InvitationReceipt,
  type InvitedParticipation,
} from './invitation-participation';

const at = new Date('2026-12-01T10:00:00.000Z');
const key = 'invite-accept-once';
const hash = 'a'.repeat(64);
const signed = { requestKey: key, requestHash: hash };
const invite: AcceptedInvitation = {
  activityId: 'training',
  sessionId: null,
  positionId: null,
  expiresAt: new Date(+at + 1),
  respondedAt: at,
  operationKey: key,
  requestHash: hash,
};
const receipt: InvitationReceipt = {
  registrationId: 'header',
  revision: 2,
  submittedAt: at,
  submittedByUserId: 'account',
  ...signed,
  registration: { activityId: invite.activityId, currentRevision: 4 },
};
type Revision = InvitedParticipation['revisions'][number];
function step(revision: number, statusCode: string, patch: Partial<Revision> = {}): Revision {
  return {
    revision,
    statusCode,
    sourceCode: 'invitation',
    effectiveAt: at,
    createdByUserId: 'account',
    positionId: null,
    preferenceSnapshot: { positionIds: ['p1'] },
    ...signed,
    ...patch,
  };
}
function history(...revisions: Revision[]): InvitedParticipation {
  const last = revisions[revisions.length - 1];
  return {
    sessionId: 's1',
    registrationId: receipt.registrationId,
    currentRevision: last.revision,
    currentPositionId: last.statusCode === 'pass' ? last.positionId : null,
    currentStatusCode: last.statusCode,
    revisions,
  };
}
const start = step(1, 'pending');
const wait = step(2, 'waitlisted', { positionId: 'p1' });
const pass = step(3, 'pass', {
  positionId: 'p1',
  sourceCode: 'admin',
  requestKey: null,
  requestHash: null,
});
const unrelated = { sourceCode: 'self', requestKey: 'another', requestHash: 'b'.repeat(64) };
const restoredPending = step(3, 'pending', {
  positionId: 'p1',
  createdByUserId: 'canceller',
  effectiveAt: new Date(+at + 1),
});
const restoredPass = step(4, 'pass', {
  positionId: 'p1',
  sourceCode: 'admin',
  requestKey: null,
  requestHash: null,
});

describe('接受邀请后原场的持续依据', () => {
  it.each([
    history(start),
    history(start, wait),
    history(start, wait, pass),
    history(start, step(2, 'pending', unrelated), pass),
  ])('原场未退出，末态 $currentStatusCode 仍可见', (identity) => {
    expect(continuedInvitationSession(invite, receipt, identity)).toBe(true);
    expect(
      continuedInvitationSession(
        { ...invite, sessionId: 's1', positionId: 'p1' },
        receipt,
        identity,
      ),
    ).toBe(true);
  });
  it.each([
    history(start, wait, restoredPending),
    history(start, wait, restoredPending, restoredPass),
  ])('邀请候补恢复待审及随后批准仍保留原场可见', (identity) => {
    expect(continuedInvitationSession(invite, receipt, identity)).toBe(true);
    expect(
      continuedInvitationSession(
        { ...invite, sessionId: 's1', positionId: 'p1' },
        receipt,
        identity,
      ),
    ).toBe(true);
  });
  it.each<[string, InvitedParticipation]>([
    ['候补恢复缺操作人', history(start, wait, { ...restoredPending, createdByUserId: null })],
    [
      '候补恢复早于接邀',
      history(start, wait, { ...restoredPending, effectiveAt: new Date(+at - 1) }),
    ],
    ['候补恢复换岗', history(start, wait, { ...restoredPending, positionId: 'p2' })],
    ['候补行操作人不同', history(start, { ...wait, createdByUserId: 'other' }, restoredPending)],
    ['候补行摘要不同', history(start, { ...wait, requestHash: 'b'.repeat(64) }, restoredPending)],
    ['候补行来源不同', history(start, { ...wait, sourceCode: 'self' }, restoredPending)],
    ['恢复行来源不同', history(start, wait, { ...restoredPending, sourceCode: 'self' })],
    [
      '候补前多出待审',
      history(
        start,
        step(2, 'pending', { createdByUserId: 'other', effectiveAt: new Date(+at + 1) }),
        restoredPending,
      ),
    ],
    [
      '二次恢复',
      history(
        start,
        wait,
        restoredPending,
        { ...wait, revision: 4, effectiveAt: new Date(+at + 2) },
        { ...restoredPending, revision: 5, effectiveAt: new Date(+at + 3) },
      ),
    ],
    [
      '候补恢复后退出',
      history(
        start,
        wait,
        restoredPending,
        step(4, 'cancelled', {
          createdByUserId: 'canceller',
          effectiveAt: new Date(+at + 2),
        }),
      ),
    ],
  ])('候补恢复链条异常不续权：%s', (_, identity) => {
    expect(continuedInvitationSession(invite, receipt, identity)).toBe(false);
  });
  it.each(['cancelled', 'rejected'])('旧选择已 %s，后一次接受重新选入才是新增', (status) => {
    expect(
      continuedInvitationSession(
        invite,
        receipt,
        history(step(1, status, unrelated), step(2, 'pending')),
      ),
    ).toBe(true);
  });
  it.each(['pending', 'waitlisted', 'pass', 'not_selected', 'review_expired'])(
    '已有 %s 后又接整场，保留旧项不计新增',
    (status) => {
      expect(
        continuedInvitationSession(
          invite,
          receipt,
          history(step(1, status, unrelated), step(2, 'pending')),
        ),
      ).toBe(false);
    },
  );
  it.each([
    'cancelled',
    'rejected',
    'review_expired',
    'waitlist_expired',
    'not_selected',
    'attended',
    'settled',
    'cancellation_requested',
  ])('中间出现 %s 再报名不能借旧邀请', (status) => {
    const identity = history(start, step(2, status), step(3, 'pending', unrelated));
    expect(continuedInvitationSession(invite, receipt, identity)).toBe(false);
  });
  it.each<[string, InvitedParticipation]>([
    ['没有有效版本号', history(step(0, 'pending'))],
    ['来源无法确认', history(start, step(2, 'pass', { sourceCode: 'unknown' }))],
    ['待审却已绑定当前岗位', { ...history(start), currentPositionId: 'p1' }],
    ['未选入', history(step(1, 'cancelled'))],
    ['无前一版', history(step(3, 'pending'))],
    ['有断号', history(start, pass)],
    ['另一场来源的同单', history(step(1, 'pending', unrelated))],
    ['现场转入', history(start, step(2, 'pass', { sourceCode: 'onsite' }))],
    ['有两个起点', history(start, step(2, 'pending'))],
    ['只有待审，摘要错', history({ ...start, requestHash: 'other' })],
    ['本人记录相同，提交账号错', history({ ...start, createdByUserId: 'replacement' })],
    ['缺选择', history({ ...start, preferenceSnapshot: null })],
    ['已换报名', { ...history(start), registrationId: 'unrelated' }],
    ['当前指针越界', { ...history(start), currentRevision: 2 }],
    ['末态不符', { ...history(start), currentStatusCode: 'pass' }],
    ['录取岗位不符', { ...history(start, wait, pass), currentPositionId: 'p2' }],
  ])('%s 不推定有权', (_, identity) => {
    expect(continuedInvitationSession(invite, receipt, identity)).toBe(false);
  });
  it('限定岗位的邀请在中途改选后不能沿用，原场没有限定岗位的仍连续', () => {
    const identity = history(
      start,
      step(2, 'pending', { ...unrelated, preferenceSnapshot: { positionIds: ['p2'] } }),
    );
    expect(
      continuedInvitationSession(
        { ...invite, sessionId: 's1', positionId: 'p1' },
        receipt,
        identity,
      ),
    ).toBe(false);
    expect(continuedInvitationSession(invite, receipt, identity)).toBe(true);
  });
  it('没有可核对的正式摘要，即使三处内容相同也不推断', () => {
    const requestHash = 'missing';
    expect(
      continuedInvitationSession(
        { ...invite, requestHash },
        { ...receipt, requestHash },
        history({ ...start, requestHash }),
      ),
    ).toBe(false);
  });
  it.each<Partial<AcceptedInvitation>>([
    { operationKey: null },
    { operationKey: 'same-time' },
    { requestHash: null },
    { respondedAt: null },
    { respondedAt: new Date(+at - 1) },
    { expiresAt: at },
    { positionId: 'p1' },
    { sessionId: 's2' },
    { sessionId: 's1', positionId: 'p2' },
    { activityId: 'another' },
  ])('邀请与修订不对应 %j', (patch) => {
    expect(
      continuedInvitationSession({ ...invite, ...patch }, receipt, history(start, wait, pass)),
    ).toBe(false);
  });

  it('旧键只按已锁本人和本次接受核回执，同活动操作对应多张时不推定', async () => {
    const accepted = { ...invite, id: 'accepted', statusCode: 'accepted' };
    const findMany = jest.fn().mockResolvedValue([accepted]);
    const tx = {
      activityInvitation: { findMany },
      activityRegistrationRevision: { findMany: jest.fn().mockResolvedValue([receipt]) },
      activityParticipationIdentity: { findMany: jest.fn().mockResolvedValue([history(start)]) },
    } as unknown as Prisma.TransactionClient;
    const viewer = { id: 'account', memberId: 'member' } as CurrentUserPayload;
    const replay = () =>
      loadDepartmentInvitations(tx, viewer, at, {
        activityId: invite.activityId,
        operationKey: key,
      });
    expect((await replay()).get('training')?.slots).toMatchObject([
      { invitationId: 'accepted', sessionId: 's1' },
    ]);
    expect(findMany.mock.calls[0]).toMatchObject([
      {
        where: {
          memberId: 'member',
          member: { users: { some: { id: 'account', status: 'ACTIVE', deletedAt: null } } },
          activityId: 'training',
          operationKey: key,
          statusCode: 'accepted',
          revokedAt: null,
          activity: { statusCode: 'published', visibilityCode: 'department', deletedAt: null },
        },
      },
    ]);
    findMany.mockResolvedValue([accepted, { ...accepted, id: 'conflict' }]);
    expect(await replay()).toEqual(new Map());
  });

  it('同一页按报名和场次核对，不逐张邀请、逐个活动读历史', async () => {
    const pending = {
      ...invite,
      id: 'newer',
      statusCode: 'pending',
      operationKey: null,
      requestHash: null,
      respondedAt: null,
      sessionId: 's3',
      positionId: 'p3',
      expiresAt: new Date(+at + 30),
    };
    const accepted = { ...invite, id: 'accepted', statusCode: 'accepted' };
    const rows = [
      accepted,
      pending,
      ...Array.from({ length: 20 }, (_, i) => ({ ...pending, id: 'n' + i, activityId: 'a' + i })),
    ];
    const findMany = jest.fn().mockResolvedValue(rows);
    const receipts = jest.fn().mockResolvedValue([receipt]);
    const identities = jest
      .fn()
      .mockResolvedValue([
        history(step(1, 'pending', unrelated), step(2, 'pending')),
        { ...history(start, wait, pass), sessionId: 's2' },
        { ...history(step(1, 'cancelled')), sessionId: 's4' },
      ]);
    const tx = {
      activityInvitation: { findMany },
      activityRegistrationRevision: { findMany: receipts },
      activityParticipationIdentity: { findMany: identities },
    } as unknown as Prisma.TransactionClient;
    const viewer = { id: 'login', memberId: 'member' } as CurrentUserPayload;
    const grants = await departmentInvitationReads(tx, viewer, viewer.memberId, at);
    expect(grants.size).toBe(21);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]).toMatchObject([
      {
        where: {
          memberId: 'member',
          revokedAt: null,
          member: {
            deletedAt: null,
            status: 'ACTIVE',
            users: { some: { id: 'login', status: 'ACTIVE', deletedAt: null } },
          },
          activity: {
            deletedAt: null,
            statusCode: 'published',
            visibilityCode: 'department',
          },
        },
      },
    ]);
    expect(receipts).toHaveBeenCalledTimes(1);
    expect(identities).toHaveBeenCalledTimes(1);
    const grant = grants.get('training')!;
    expect(grant.readUntil).toBe(Infinity);
    const slots = ['s1', 's2', 's3', 's4'].map((id) => ({
      id,
      positions: [{ id: 'p3' }, { id: 'other' }],
    }));
    expect(invitedSessions(slots, grant, +at)).toEqual([
      slots[1],
      { id: 's3', positions: [{ id: 'p3' }] },
    ]);
    expect(invitedSessions(slots, grant, +at + 30)).toEqual([slots[1]]);
    expect(await departmentInvitationReads(tx, viewer, 'other', at)).toEqual(new Map());
    expect(findMany).toHaveBeenCalledTimes(1);
    findMany.mockResolvedValue([accepted, { ...accepted, activityId: 'unrelated' }]);
    expect(
      (await departmentInvitationReads(tx, viewer, 'member', at)).get('training')?.slots,
    ).toHaveLength(1);
    findMany.mockResolvedValue([accepted, { ...accepted, id: 'old-conflict' }]);
    expect(await departmentInvitationReads(tx, viewer, 'member', at)).toEqual(new Map());
  });
});

describe('部门邀请的读取期限与范围', () => {
  const viewer = { id: 'login', memberId: 'member', role: 'USER' } as CurrentUserPayload;
  const scope = { global: false, organizationIds: [], activityIds: [], hasPermission: false };
  const until = +at + 25;
  const pending = {
    id: 'invite',
    activityId: 'training',
    sessionId: null,
    positionId: null,
    statusCode: 'pending',
    expiresAt: new Date(until),
  };
  const event = {
    id: 'training',
    title: 'training',
    coverImageKey: 'cover',
    galleryImageKeys: ['gallery'],
    statusCode: 'published',
    visibilityCode: 'department',
    initiatorMemberId: null,
    organizationId: 'org',
    location: 'private',
    locationSupplement: 'private-note',
    startAt: at,
    endAt: new Date(+at + 60000),
    capacity: null,
    activityPositions: [],
    activityPlaces: [{ sessionId: null, addressText: 'private', visibilityCode: 'staff' }],
    responsibilityAssignments: [],
    registrations: [],
    participationIdentities: [],
  };
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(at);
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  it('目录签图时到期，重读原条件计数和分页，不把后面的活动漏掉', async () => {
    const findMany = jest
      .fn<Promise<(typeof event)[]>, [Prisma.ActivityFindManyArgs]>()
      .mockResolvedValueOnce([event])
      .mockResolvedValueOnce([{ ...event, id: 'second', visibilityCode: 'internal' }]);
    const count = jest
      .fn<Promise<number>, [Prisma.ActivityCountArgs]>()
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1);
    const invitations = jest.fn().mockResolvedValueOnce([pending]).mockResolvedValueOnce([]);
    const tx = { activity: { findMany, count }, activityInvitation: { findMany: invitations } };
    const signCover = jest.fn((row: typeof event, deadline?: number) => {
      if (row.id === 'training') {
        expect(deadline).toBe(until);
        jest.setSystemTime(until);
      }
      return Promise.resolve({ coverImageUrl: row.id });
    });
    const service = new AppActivitiesService(
      { $transaction: (run: (tx: unknown) => unknown) => run(tx) } as never,
      { signCover } as never,
      {} as never,
      {} as never,
      {} as never,
      { getActivityManagementScope: jest.fn().mockResolvedValue(scope) } as never,
    );
    const page = await service.listDirectoryForMember(
      'member',
      { page: 1, pageSize: 1, q: 'training' },
      viewer,
    );
    expect(page).toMatchObject({ total: 1, items: [{ id: 'second', coverImageUrl: 'second' }] });
    expect(invitations).toHaveBeenCalledTimes(2);
    for (const i of [0, 1]) {
      const args = findMany.mock.calls[i][0];
      expect(args.where).toBe(count.mock.calls[i][0].where);
      expect(args).toMatchObject({ skip: 0, take: 1 });
      expect(args.where?.AND).toContainEqual({
        title: { contains: 'training', mode: 'insensitive' },
      });
    }
  });
  it.each([false, true])('PC 详情与地址同一快照，无办理权，签发中到期=%s', async (expires) => {
    const findFirst = jest
      .fn()
      .mockResolvedValueOnce({ ...event })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(event);
    const tx = {
      activity: { findFirst },
      activityInvitation: { findMany: jest.fn().mockResolvedValue([pending]) },
    };
    const resolveSignedUrlTrusted = jest.fn((key: string, deadline: number) => {
      expect(deadline).toBe(until);
      if (expires) jest.setSystemTime(until);
      return Promise.resolve(key + '-signed');
    });
    const images = new ActivityImageSigningService({ resolveSignedUrlTrusted } as never);
    const can = jest.fn();
    const service = new ActivityAccessService(
      { $transaction: (run: (tx: unknown) => unknown) => run(tx) } as never,
      {} as never,
      { getActivityManagementScope: jest.fn().mockResolvedValue(scope), can } as never,
      images,
      { findDisplayLabels: jest.fn().mockResolvedValue(new Map()) } as never,
    );
    const result = service.findOne(event.id, viewer);
    if (expires) await expect(result).rejects.toMatchObject({ biz: BizCode.ACTIVITY_NOT_FOUND });
    else {
      const item = await result;
      expect(item).toMatchObject({
        location: '',
        locationSupplement: null,
        locationLongitude: null,
        locationLatitude: null,
        coverImageUrl: 'cover-signed',
        galleryImageUrls: ['gallery-signed'],
      });
      expect(item).not.toHaveProperty('editableCoverAttachmentId');
    }
    expect(findFirst).toHaveBeenCalledTimes(3);
    expect(can).not.toHaveBeenCalled();
    expect(resolveSignedUrlTrusted.mock.calls).toEqual([
      ['cover', until],
      ['gallery', until],
    ]);
  });
  it('封面和正文图片转交同一份邀请时限，正文仍按活动去重', async () => {
    const single = jest.fn().mockResolvedValue('covered');
    const markdown = jest.fn().mockResolvedValue(new Map([['image1', 'signed']]));
    const images = new ActivityImageSigningService({
      resolveSignedUrlTrusted: single,
      resolveActivityMarkdownImageUrlsTrusted: markdown,
    } as never);
    await images.signCover(event, until);
    const result = await images.signMarkdown(
      event.id,
      { format: 'markdown', body: '![a](attachment:image1) ![b](attachment:image1)' },
      until,
    );
    expect(single).toHaveBeenCalledWith('cover', until);
    expect(markdown).toHaveBeenCalledWith(event.id, ['image1'], until);
    expect(result.body).toBe('![a](signed) ![b](signed)');
  });
});
