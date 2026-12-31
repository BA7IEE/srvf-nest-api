// Real apply, applyPositions, projector, budget and query service. In-memory transaction,
// with ordered eligible queue rows supplied in place of PostgreSQL joins. No route/ACL proof.
import { ActivityPublishProposalV2Service } from './activity-publish-proposal-v2.service';
import { ActivityCapacityBucketProjector } from './activity-capacity-bucket-projector';
import { reviewPlans } from '../activity-registrations/activity-registration-session-review';
import { ActivityRegistrationQueryService } from '../activity-registrations/activity-registration-query.service';

// Match the original async stubs: execute the operation now, return a promise even on error.
function asDatabaseCall<A extends unknown[], T>(operation: (...args: A) => T) {
  return (...args: A) => new Promise<T>((resolve) => resolve(operation(...args)));
}

it.each(['open', 'sealed', 'ended', 'rollback'])(
  'only the position grows 1→2: %s',
  async (mode) => {
    const at = new Date('2098-12-01T00:00:00Z');
    const activity = {
      capacity: 4,
      allocationModeCode: 'first_come',
      startAt: '2099-01-01T09:00:00Z',
      endAt: '2099-01-01T12:00:00Z',
    };
    const session = {
      sessionId: 's',
      statusCode: 'scheduled',
      capacity: 3,
      positions: [
        {
          positionId: 'p',
          name: '岗位',
          capacity: 1,
          cancelled: false,
          startAt: null,
          endAt: null,
          attendanceRoleCode: 'volunteer',
        },
      ],
    };
    const buckets = ['activity_person', 'session_participation', 'position_participation'].map(
      (scopeTypeCode, i) => ({
        id: 'bucket' + i,
        scopeTypeCode,
        scopeId: ['a', 's', 'p'][i],
        capacity: [4, 3, 1][i],
        activityId: 'a',
        occupied: 1,
        version: 0,
      }),
    );
    const queue = ['first', 'second'].map((id, i) => ({
      id,
      registrationId: 'r' + id,
      activityId: 'a',
      memberId: 'm' + id,
      statusCode: 'waitlisted',
      sessionId: 's',
      positionId: 'p',
      revision: 2,
      version: 1,
      sourceCode: 'invitation',
      preferenceSnapshot: { positionIds: ['p'] },
      submittedAt: new Date(at.getTime() - 2000 + i),
      requestKey: id,
      requestHash: (i ? 'b' : 'a').repeat(64),
    }));
    let capacity = 1;
    const intents = jest.fn<Promise<void>, [object, object]>().mockResolvedValue(undefined);
    const audit = jest.fn().mockResolvedValue(undefined);
    const revision = jest.fn<Promise<void>, [object]>().mockResolvedValue(undefined);
    const header = jest.fn().mockResolvedValue({ count: 1 });
    const order: string[] = [];
    const tx = {
      evidenceSeal: {
        findFirst: asDatabaseCall(() => (mode === 'sealed' ? { id: 'sealed' } : null)),
      },
      notificationOutboxIntent: { findMany: asDatabaseCall(() => []) },
      activityRegistration: { updateMany: header },
      activityParticipationRevision: { create: revision },
      activityParticipationIdentity: {
        findMany: asDatabaseCall(({ where }: { where: { registrationId: string } }) =>
          queue
            .filter((q) => q.registrationId === where.registrationId)
            .map((q) => ({ currentStatusCode: q.statusCode })),
        ),
        updateMany: asDatabaseCall(
          ({
            where,
            data,
          }: {
            where: {
              id: string;
              version: number;
              currentRevision: number;
              currentStatusCode: string;
            };
            data: { currentStatusCode: string; currentRevision: number };
          }) => {
            const q = queue.find(
              (r) =>
                r.id === where.id &&
                r.version === where.version &&
                r.revision === where.currentRevision &&
                r.statusCode === where.currentStatusCode,
            );
            if (!q) return { count: 0 };
            q.statusCode = data.currentStatusCode;
            q.revision = data.currentRevision;
            q.version++;
            return { count: 1 };
          },
        ),
      },
      activity: {
        update: asDatabaseCall(() => ({ workflowRevision: 2 })),
        findUniqueOrThrow: asDatabaseCall(() => ({
          ...activity,
          id: 'a',
          title: '扩容',
          statusCode: 'published',
          endAt: mode === 'ended' ? new Date(0) : new Date(activity.endAt),
        })),
      },
      activitySession: { findMany: asDatabaseCall(() => [{ id: 's', capacity: 3 }]) },
      activitySessionPosition: {
        update: asDatabaseCall(({ data }: { data: { capacity: number } }) => {
          capacity = data.capacity;
        }),
        findMany: asDatabaseCall(() => [{ id: 'p', capacity }]),
      },
      activityCapacityBucket: {
        findMany: asDatabaseCall(() => buckets),
        updateMany: asDatabaseCall(
          ({
            where,
            data,
          }: {
            where: { id: string; version: number };
            data: { capacity: number };
          }) => {
            const row = buckets.find((b) => b.id === where.id && b.version === where.version);
            if (!row || row.occupied > data.capacity) return { count: 0 };
            row.capacity = data.capacity;
            row.version++;
            return { count: 1 };
          },
        ),
      },
      capacityReservation: {
        groupBy: asDatabaseCall(() =>
          buckets.map((b) => ({ bucketId: b.id, _count: { _all: 1 } })),
        ),
        findMany: asDatabaseCall(() => [{ activityId: 'a', memberId: 'holder' }]),
      },
      $queryRaw: asDatabaseCall(({ sql }: { sql: string }) => {
        if (sql.includes('FOR UPDATE OF r,i')) {
          order.push('identity');
          return capacity > buckets[2].capacity
            ? queue.filter((q) => q.statusCode === 'waitlisted')
            : [];
        }
        if (sql.includes('FROM "Member" WHERE id=ANY')) {
          order.push('member');
          return queue.map((q) => ({ id: q.memberId }));
        }
        if (sql.includes('FROM "ActivityCapacityBucket"') && sql.includes('FOR UPDATE')) {
          order.push('bucket');
          return buckets.map((b) => ({ ...b }));
        }
        if (sql.includes('ORDER BY rr."submittedAt"')) return queue;
        if (
          sql.includes('AS "participationIdentityId"') &&
          sql.includes('i."currentStatusCode" = \'pending\'')
        ) {
          return queue
            .filter((q) => q.statusCode === 'pending')
            .map((q) => ({
              ...q,
              activeMember: true,
              hasPositions: true,
              needsCheck: false,
              participationIdentityId: q.id,
              identityRevision: q.revision,
            }));
        }
        throw new Error('unmodelled transaction read');
      }),
    };
    const service = new ActivityPublishProposalV2Service(
      {} as never,
      { applyPublishedTarget: asDatabaseCall(() => null) } as never,
      { applyPublishedTarget: asDatabaseCall(() => []) } as never,
      new ActivityCapacityBucketProjector(),
      { enqueueWaitlistPromotions: intents } as never,
      { log: audit } as never,
      {} as never,
      {} as never,
    );
    Object.assign(service, {
      applyActivity: asDatabaseCall(() => undefined),
      applySessions: asDatabaseCall(() => new Map([['s', 's']])),
      resolveNewlyCancelledSessionIds: asDatabaseCall(() => []),
      resolveRescheduledSessionIds: asDatabaseCall(() => []),
    });
    const apply = (n: number) =>
      service.apply(
        tx as never,
        'a',
        {
          schemaVersion: 5,
          registrationForm: null,
          qualificationRuleSets: [],
          activity,
          base: { activity, sessions: [session] },
          sessions: [{ ...session, positions: [{ ...session.positions[0], capacity: n }] }],
          resolvedConfig: { templateVersionId: null },
        } as never,
        {
          publish: false,
          at,
          publishedByUserId: 'owner',
          publishedByUserRole: 'SUPER_ADMIN',
          versionKey: 'review:1',
          auditMeta: { requestId: 'one', ip: null, ua: null },
        } as never,
      );
    const list = () =>
      new ActivityRegistrationQueryService(tx as never).listSessionReviewCandidates({
        activityId: 'a',
      } as never);
    const plan = async () => (await reviewPlans(tx as never, ['a'], false, at)).get('a')!;
    await apply(1);
    expect((await plan()).allowed(queue[0])).toBe(false);
    expect(await list()).toEqual([]);
    expect(order).toEqual(['bucket']);
    expect(revision).not.toHaveBeenCalled();
    order.length = 0;
    if (mode === 'rollback') {
      const error = new Error('outbox write failed');
      intents.mockRejectedValueOnce(error);
      await expect(apply(2)).rejects.toBe(error);
      expect(audit).toHaveBeenCalledTimes(1);
      expect(intents).toHaveBeenCalledTimes(1);
      expect(header).toHaveBeenCalledTimes(1);
      expect(revision).toHaveBeenCalledTimes(1);
      expect(buckets.map((b) => b.occupied)).toEqual([1, 1, 1]);
      return; // The HTTP test checks persistence after the real transaction rolls back.
    }
    await apply(2);
    if (mode === 'sealed' || mode === 'ended') {
      expect(revision).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
      expect(intents).not.toHaveBeenCalled();
      return;
    }
    expect(buckets.map((b) => [b.capacity, b.occupied, b.version])).toEqual([
      [4, 1, 0],
      [3, 1, 0],
      [2, 1, 1],
    ]);
    const after = await plan();
    expect(
      [queue[0], queue[1], { ...queue[1], id: 'invite', memberId: 'later' }].map((row) =>
        after.allowed(row),
      ),
    ).toEqual([true, false, false]);
    expect((await list()).map((t) => [t.participationIdentityId, t.hasCapacity])).toEqual([
      ['first', true],
    ]);
    expect(order).toEqual(['identity', 'member', 'bucket']);
    expect(queue.map((q) => q.statusCode)).toEqual(['pending', 'waitlisted']);
    expect(revision.mock.calls[0]).toHaveLength(1);
    expect(Object.keys(revision.mock.calls[0][0])).toEqual(['data']);
    expect(revision.mock.calls[0][0]).toMatchObject({
      data: {
        identityId: 'first',
        revision: 3,
        statusCode: 'pending',
        requestKey: 'first',
        sourceCode: 'invitation',
        requestHash: 'a'.repeat(64),
      },
    });
    expect(header).toHaveBeenCalledWith(
      expect.objectContaining({ data: { statusCode: 'pending', statusSummaryCode: 'active' } }),
    );
    expect(intents).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ promoted: [{ registrationId: 'rfirst', memberId: 'mfirst' }] }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'rfirst', event: 'registration.review', tx }),
    );
    expect(intents.mock.calls[0][1]).toMatchObject({
      cohort: {
        memberIds: ['mfirst'],
        stamp: {
          cohortKey: 'waitlist-promote:review:1',
          basisKind: 'registration-roster',
          basisRef: ['review:1'],
          cohortSize: 1,
        },
      },
    });
    // Same effective capacity, even if the same stale proposal reaches this inner function.
    await apply(2);
    expect(revision).toHaveBeenCalledTimes(1);
    expect(header).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(intents).toHaveBeenCalledTimes(1);
    expect(buckets.map((b) => b.occupied)).toEqual([1, 1, 1]);
  },
);
