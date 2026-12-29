import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ActivityPublishReviewService } from './activity-publish-review.service';
import { ConfirmEffectiveDto, EffectivePreviewDto } from './activity-effective.dto';
import { ActivityNotificationProducer } from './activity-notification-producer';
import { hashCanonical } from './activity-publish-review-idempotency';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';

const actor = { id: 'operator', role: 'USER', memberId: 'original' } as CurrentUserPayload;
const activityId = 'activity-test';
const meta = { requestId: 'test', ip: null, ua: null };
const publish = { intent: 'publish_now' };
const change = {
  intent: 'change_now',
  change: { sessionId: 'session-a', locationText: '新会议室' },
};
function fixture(published = false, time = false, contribution = false) {
  const a = {
    id: activityId,
    organizationId: 'org',
    organization: { name: '合成组织' },
    initiatorMemberId: 'original',
    title: 'test',
    workflowRevision: 3,
    updatedAt: new Date(),
    startAt: new Date('2098-01-01'),
    endAt: new Date('2098-01-03'),
    registrationDeadline: null,
    statusCode: published ? 'published' : 'draft',
    isOnline: true,
    location: '线上',
    locationLongitude: null,
    locationLatitude: null,
    visibilityCode: 'internal',
  };
  const session = {
    sessionId: 'session-a',
    name: '上午',
    statusCode: 'scheduled',
    locationText: '原会议室',
    longitude: null,
    latitude: null,
    capacity: 20,
    startAt: '2098-01-01T09:00:00.000Z',
    endAt: '2098-01-01T11:00:00.000Z',
  };
  const snapshot = {
    baseWorkflowRevision: 3,
    schemaVersion: contribution ? 9 : time ? 8 : 7,
    activity: a,
    base: { activity: a, sessions: [session] },
    sessions: [{ ...session }],
    timePolicyPointers: time
      ? { selectionRevision: 6, proposalSelectionHash: 'a'.repeat(64) }
      : null,
    contributionPolicyPointers: contribution
      ? { selectionRevision: 8, proposalSelectionHash: 'b'.repeat(64) }
      : null,
  };
  const grants = { org: true, resource: true, pending: 0, emergency: false };
  let row: Record<string, unknown> | null = null;
  const create = jest.fn(
    ({ data }: { data: { snapshot: typeof snapshot } }) => (row = { ...data, id: 'effect' }),
  );
  const tx = {
    $queryRaw: () => [a],
    user: { findFirst: () => actor },
    activity: { findMany: jest.fn(() => []), findUniqueOrThrow: () => a },
    activityResponsibilityAssignment: {
      findFirst: jest.fn<null | { id: string; memberId: string }, []>(() => null),
    },
    activityEmergencyInitiation: {
      findUnique: () => (grants.emergency ? { id: 'emergency' } : null),
    },
    activityPublishReview: {
      count: () => grants.pending,
      findUnique: () => row,
      aggregate: () => ({ _max: { requestVersion: 1 } }),
      create,
    },
    activityParticipationIdentity: {
      findMany: jest.fn(() => [
        { memberId: 'first' },
        { memberId: 'first' },
        { memberId: 'second' },
      ]),
    },
    activityRegistration: { findMany: jest.fn(() => [{ memberId: 'other' }]) },
    wecomSettings: { findFirst: () => null },
    notificationOutboxIntent: { findMany: () => [] },
  };
  const owner = jest.fn(),
    log = jest.fn(),
    apply = jest.fn<unknown, unknown[]>(() => ({ workflowRevision: 4, resolvedConfig: {} })),
    rules = jest.fn(),
    enqueue = jest.fn<void, [{ destinationRef: string; payload: { body: string } }]>();
  const svc = Object.assign(Object.create(ActivityPublishReviewService.prototype), {
    prisma: { $transaction: (work: (ctx: typeof tx) => unknown) => work(tx) },
    config: { activityResponsibilityWorkflow: { enabled: true } },
    authz: {
      getVisibleOrganizationScope: () => ({
        global: false,
        organizationIds: [grants.org ? 'org' : 'outside'],
        hasPermission: true,
      }),
      can: () => grants.resource,
    },
    proposalV2: { buildInitial: () => snapshot, buildChange: () => snapshot, apply },
    proposalValidator: { assertOrganizationUnchanged: jest.fn() },
    allocationModes: { assertLockedActivityConsistent: jest.fn() },
    responsibilities: { createOwnerForPublish: owner },
    writeRuleSnapshot: rules,
    audit: { log },
    loadPublishedEffect: () => ({ ...a, publishedAt: new Date() }),
    freezeDefaultAudience: () => ({}),
    notificationProducer: new ActivityNotificationProducer({ enqueue } as never),
  }) as ActivityPublishReviewService;
  async function command(dto: EffectivePreviewDto = publish) {
    const { snapshotHash } = await svc.effective(activityId, dto, actor);
    const input = {
      ...dto,
      confirmation: true,
      expectedSnapshotHash: snapshotHash,
      operationKey: 'operation-1',
    };
    return { input, send: () => svc.effective(activityId, input, actor, meta) };
  }
  return { a, svc, command, snapshot, grants, tx, owner, log, apply, rules, create, enqueue };
}
describe('explicit immediate effects', () => {
  it.each([undefined, activityId])(
    'limits draft discovery to the live initiator (%s)',
    async (id) => {
      const f = fixture();
      await f.svc.effectiveTargets(actor, id);
      expect(f.tx.activity.findMany.mock.calls[0]).toMatchObject([
        {
          where: {
            AND: [{ OR: [{ statusCode: 'published' }, { initiatorMemberId: actor.memberId }] }],
          },
        },
      ]);
    },
  );
  it.each(['other', null])(
    'denies preview and confirmation after identity changes to %s',
    async (memberId) => {
      const f = fixture();
      const { send } = await f.command();
      f.tx.user.findFirst = () => ({ ...actor, memberId });
      const forbidden = { biz: { code: 30100 } };
      await expect(f.command()).rejects.toMatchObject(forbidden);
      await expect(send()).rejects.toMatchObject(forbidden);
      expect(f.create).not.toHaveBeenCalled();
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.enqueue).not.toHaveBeenCalled();
    },
  );
  it.each([
    [true, false],
    [false, true],
    [true, true],
    [false, false],
  ])('anchors selection sources time=%s contribution=%s', async (t, c) => {
    const f = fixture(false, t, c);
    const { input, send } = await f.command();
    expect(f.create).not.toHaveBeenCalled();
    expect(await send()).toEqual(await send());
    expect(f.apply).toHaveBeenCalledTimes(1);
    const row = f.create.mock.calls[0][0].data;
    expect(row).toMatchObject({
      activityId,
      status: 'approved',
      directPublish: true,
      submittedByUserId: actor.id,
      reviewedByUserId: actor.id,
      reviewOperationKey: input.operationKey,
      reviewRequestHash: hashCanonical({ activityId, actor: actor.id, dto: input }),
    });
    for (const key of ['timePolicy', 'contributionPolicy'] as const) {
      const source = row.snapshot[`${key}Pointers`];
      const link = (f.apply.mock.calls[0][3] as Record<string, unknown>)[key + 'PublishReview'];
      if (source)
        expect(link).toMatchObject({
          reviewId: 'effect',
          actor,
          proposalSelectionHash: source.proposalSelectionHash,
          expectedSelectionRevision: source.selectionRevision,
        });
      else expect(link).toBeUndefined();
    }
    expect(f.owner).toHaveBeenCalledWith(
      f.tx,
      activityId,
      'original',
      actor.id,
      expect.any(Date),
      actor.role,
      meta,
    );
    expect(f.rules).toHaveBeenCalledTimes(1);
    expect(f.log).toHaveBeenCalledTimes(1);
    input.operationKey = 'same-other';
    await expect(send()).rejects.toThrow();
  });
  it.each([{ org: false }, { resource: false }, { pending: 1 }, { emergency: true }])(
    'fails closed after preview %j',
    async (patch) => {
      const f = fixture();
      const { send } = await f.command();
      Object.assign(f.grants, patch);
      await expect(send()).rejects.toThrow();
      expect(f.create).not.toHaveBeenCalled();
    },
  );
  it.each([{ org: false }, { resource: false }])(
    'refuses out-of-scope schedule previews and confirmations %j',
    async (patch) => {
      const f = fixture(true);
      f.snapshot.sessions[0].locationText = '新会议室';
      const { send } = await f.command(change);
      Object.assign(f.grants, patch);
      await expect(f.command(change)).rejects.toThrow();
      await expect(send()).rejects.toThrow();
      expect(f.create).not.toHaveBeenCalled();
      expect(f.enqueue).not.toHaveBeenCalled();
    },
  );
  it('retains a separately assigned owner and attributes publication only to the operator', async () => {
    const f = fixture();
    const seat = { id: 'seat', memberId: 'independent' };
    f.tx.activityResponsibilityAssignment.findFirst.mockReturnValue(seat);
    const { send } = await f.command();
    await send();
    expect(f.owner).not.toHaveBeenCalled();
    expect(f.a.initiatorMemberId).toBe('original');
    expect(f.apply.mock.calls[0][3]).toMatchObject({ publishedByUserId: actor.id });
    expect(f.log).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: actor.id }));
  });
  it('rejects owner changes after preview without writing a receipt', async () => {
    const f = fixture();
    const { send } = await f.command();
    f.tx.activityResponsibilityAssignment.findFirst.mockReturnValue({
      id: 'seat',
      memberId: 'independent',
    });
    await expect(send()).rejects.toThrow();
    expect(f.create).not.toHaveBeenCalled();
  });
  it('rejects confirmation if the affected roster changes', async () => {
    const f = fixture(true);
    f.snapshot.sessions[0].locationText = '新会议室';
    const { send } = await f.command(change);
    f.tx.activityParticipationIdentity.findMany.mockReturnValueOnce([{ memberId: 'different' }]);
    await expect(send()).rejects.toThrow();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.enqueue).not.toHaveBeenCalled();
  });
  it('stale confirmation and mixed requests cannot apply', async () => {
    const f = fixture();
    const { send, input } = await f.command();
    f.a.updatedAt = new Date(0);
    await expect(send()).rejects.toThrow();
    await expect(
      f.svc.effective(activityId, { ...input, change: change.change }, actor, meta),
    ).rejects.toThrow();
    for (const patch of [
      { confirmation: false },
      { activityChange: { location: null } },
      { activityChange: { locationLongitude: null } },
      { change: { sessionId: 'session-a', locationText: null } },
      { activityChange: { organizationId: 'elsewhere' } },
      { change: { sessionId: 'session-a', statusCode: 'cancelled' } },
      { operationKey: '        ' },
    ]) {
      expect(
        (
          await validate(plainToInstance(ConfirmEffectiveDto, { ...input, ...patch }), {
            whitelist: true,
            forbidNonWhitelisted: true,
          })
        ).length,
      ).toBeGreaterThan(0);
    }
    expect(f.create).not.toHaveBeenCalled();
  });
  it('notifies only active identities for the selected session and deduplicates replays', async () => {
    const f = fixture(true);
    f.snapshot.sessions[0].locationText = '新会议室';
    const { send } = await f.command(change);
    await send();
    await send();
    expect(f.tx.activityParticipationIdentity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          activityId,
          sessionId: 'session-a',
          registration: { deletedAt: null, statusCode: { in: ['pending', 'pass', 'waitlisted'] } },
          currentStatusCode: { in: ['pending', 'waitlisted', 'pass', 'attended', 'settled'] },
        },
      }),
    );
    expect(f.enqueue.mock.calls.map(([m]) => m.destinationRef)).toEqual(['first', 'second']);
    expect(f.enqueue.mock.calls[0][0].payload.body).toContain('上午');
    expect(f.owner).not.toHaveBeenCalled();
  });
  it('no change cannot apply and capacity alone never queues', async () => {
    const f = fixture(true);
    await expect(f.command(change)).rejects.toThrow();
    f.snapshot.sessions[0].capacity = 22;
    await (
      await f.command({ intent: 'change_now', change: { sessionId: 'session-a', capacity: 22 } })
    ).send();
    expect(f.enqueue).not.toHaveBeenCalled();
  });
});
