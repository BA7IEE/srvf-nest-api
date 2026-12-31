import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { ActivityRegistrationLifecycleService } from './activity-registration-lifecycle.service';
import type { CapacityReservationService } from './capacity-reservation.service';

describe('ActivityRegistrationLifecycleService', () => {
  const cancelledAt = new Date('2026-08-09T12:00:00.000Z');

  function setup(options?: {
    pointer?: string | null;
    populationIncluded?: boolean;
    statusCode?: string;
    activeSessionReservation?: boolean;
    currentPositionId?: string | null;
    reservationScopeId?: string;
    reservationScopeTypeCode?: string;
    revisionPresent?: boolean;
    revisionStatusCode?: string;
    revisionPositionId?: string | null;
    lockApprovalMember?: boolean;
  }) {
    const pointer = options?.pointer === undefined ? 'session-reservation-1' : options.pointer;
    const populationIncluded = options?.populationIncluded ?? true;
    const statusCode = options?.statusCode ?? 'pass';
    const activeSessionReservation = options?.activeSessionReservation ?? true;
    const currentPositionId =
      options?.currentPositionId === undefined ? 'position-1' : options.currentPositionId;
    const revisionStatusCode = options?.revisionStatusCode ?? statusCode;
    const activeReservations = activeSessionReservation
      ? [
          {
            id: 'activity-reservation-1',
            identityId: 'identity-1',
            reservationType: 'activity_person',
            memberId: 'member-1',
            activityId: 'activity-1',
            bucketActivityId: 'activity-1',
            bucketScopeTypeCode: 'activity_person',
            scopeId: 'activity-1',
            bucketOccupied: 1,
            bucketActiveCount: 1,
            identityActivityId: 'activity-1',
            identityMemberId: 'member-1',
            identitySessionId: 'session-1',
            positionActivityId: null,
            positionSessionId: null,
          },
          {
            id: 'session-reservation-1',
            identityId: 'identity-1',
            reservationType: 'session_participation',
            memberId: null,
            activityId: null,
            bucketActivityId: 'activity-1',
            bucketScopeTypeCode: options?.reservationScopeTypeCode ?? 'session_participation',
            scopeId: options?.reservationScopeId ?? 'session-1',
            bucketOccupied: 1,
            bucketActiveCount: 1,
            identityActivityId: 'activity-1',
            identityMemberId: 'member-1',
            identitySessionId: 'session-1',
            positionActivityId: null,
            positionSessionId: null,
          },
          ...(currentPositionId === null
            ? []
            : [
                {
                  id: 'position-reservation-1',
                  identityId: 'identity-1',
                  reservationType: 'position_participation',
                  memberId: null,
                  activityId: null,
                  bucketActivityId: 'activity-1',
                  bucketScopeTypeCode: 'position_participation',
                  scopeId: currentPositionId,
                  bucketOccupied: 1,
                  bucketActiveCount: 1,
                  identityActivityId: 'activity-1',
                  identityMemberId: 'member-1',
                  identitySessionId: 'session-1',
                  positionActivityId: 'activity-1',
                  positionSessionId: 'session-1',
                },
              ]),
        ]
      : [];
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 'registration-1',
          activityId: 'activity-1',
          memberId: 'member-1',
          currentRevision: 1,
          currentFormVersionId: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'identity-1',
          activityId: 'activity-1',
          memberId: 'member-1',
          sessionId: 'session-1',
          currentRevision: 1,
          currentStatusCode: statusCode,
          currentPositionId,
          capacityReservationId: pointer,
          populationIncluded,
          version: 4,
        },
      ]);
    if (options?.lockApprovalMember) queryRaw.mockResolvedValueOnce([{ id: 'member-1' }]);
    queryRaw.mockResolvedValueOnce(activeReservations);
    if (options?.lockApprovalMember) queryRaw.mockResolvedValueOnce([]);
    const tx = {
      $queryRaw: queryRaw.mockResolvedValueOnce([{ id: 'population-state-1', version: 8 }]),
      activityParticipationIdentity: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      activity: { findFirst: jest.fn().mockResolvedValue({ allocationModeCode: 'first_come' }) },
      activityRegistrationRevision: {
        findFirst: jest.fn().mockResolvedValue({ id: 'registration-revision-1' }),
        create: jest.fn().mockResolvedValue({ id: 'registration-revision-2' }),
      },
      activitySessionPosition: { findFirst: jest.fn().mockResolvedValue(null) },
      capacityReservation: { findMany: jest.fn() },
      member: { findFirst: jest.fn().mockResolvedValue({ id: 'member-1', status: 'ACTIVE' }) },
      activityParticipationRevision: {
        findMany: jest.fn().mockResolvedValue(
          options?.revisionPresent === false
            ? []
            : [
                {
                  identityId: 'identity-1',
                  revision: 1,
                  statusCode: revisionStatusCode,
                  positionId:
                    options?.revisionPositionId === undefined
                      ? currentPositionId
                      : options.revisionPositionId,
                },
              ],
        ),
        create: jest.fn().mockResolvedValue({ id: 'participation-revision-2' }),
      },
      activityRegistration: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      activityEvidenceState: {
        create: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const capacity = {
      reserveInTransactionTrusted: jest.fn(),
      releaseInTransactionTrusted: jest.fn().mockResolvedValue({
        outcome: 'released',
        releasedReservationIds: ['activity-reservation-1', 'session-reservation-1'],
      }),
    };
    const service = new ActivityRegistrationLifecycleService(
      capacity as unknown as CapacityReservationService,
    );
    return { service, tx, capacity };
  }

  describe('approve', () => {
    const assertLegacyCapacity = () => Promise.resolve();
    const input = {
      authorization: 'authz' as const,
      activityId: 'activity-1',
      registrationId: 'registration-1',
      memberId: 'member-1',
      currentRevision: 1,
      actorUserId: 'admin-1',
      reviewNote: '通过',
      reviewedAt: cancelledAt,
    };

    async function setupApproval(positionIds: string[], revisionPositionId: string | null = null) {
      const { service, tx, capacity } = setup({
        pointer: null,
        populationIncluded: false,
        statusCode: 'pending',
        activeSessionReservation: false,
        currentPositionId: null,
        revisionPositionId,
        lockApprovalMember: true,
      });
      tx.activityRegistrationRevision.findFirst.mockResolvedValue({
        requestKey: 'submission-key',
        positionPreferences: positionIds.map((positionId) => ({
          sessionId: 'session-1',
          positionId,
        })),
      });
      // The first row set belongs to the caller's registration claim.
      await tx.$queryRaw();
      const identities = await service.lockRegistrationIdentitiesInTransactionTrusted(
        tx as never,
        input,
      );
      const checkLegacyCapacity = jest.fn(assertLegacyCapacity);
      return {
        approve: (
          authorization: 'authz' | 'managed' = 'authz',
          approvalFlow: 'standard' | 'deferred-review' = 'standard',
        ) =>
          service.approveInTransactionTrusted(
            tx as never,
            { ...input, authorization, approvalFlow },
            identities,
            checkLegacyCapacity,
          ),
        tx,
        capacity,
        checkLegacyCapacity,
      };
    }

    it.each([
      { preferences: ['position-first', 'position-1'], revisionPositionId: null },
      { preferences: [], revisionPositionId: 'position-1' },
    ])(
      'reserves the approved position and projects the session anchor ($revisionPositionId)',
      async ({ preferences, revisionPositionId }) => {
        const { approve, tx, capacity } = await setupApproval(preferences, revisionPositionId);
        if (preferences.length > 1) {
          capacity.reserveInTransactionTrusted.mockResolvedValueOnce({
            outcome: 'capacity_unavailable',
          });
        }
        capacity.reserveInTransactionTrusted.mockResolvedValue({
          outcome: 'reserved',
          activityPersonReservationId: 'activity-reservation-1',
          identities: [
            {
              identityId: 'identity-1',
              sessionReservationId: 'session-reservation-1',
              positionReservationId: 'position-reservation-1',
            },
          ],
        });
        tx.capacityReservation.findMany.mockResolvedValue([
          {
            id: 'activity-reservation-1',
            identityId: 'identity-1',
            reservationType: 'activity_person',
          },
          {
            id: 'session-reservation-1',
            identityId: 'identity-1',
            reservationType: 'session_participation',
          },
          {
            id: 'position-reservation-1',
            identityId: 'identity-1',
            reservationType: 'position_participation',
          },
        ]);

        await approve();

        expect(capacity.reserveInTransactionTrusted.mock.calls).toEqual(
          (preferences.length > 1 ? preferences : ['position-1']).map((positionId) => [
            tx,
            {
              activityId: 'activity-1',
              memberId: 'member-1',
              selections: [{ identityId: 'identity-1', positionId }],
            },
          ]),
        );
        expect(tx.activityParticipationRevision.create).toHaveBeenCalledWith({
          data: {
            identityId: 'identity-1',
            revision: 2,
            statusCode: 'pass',
            positionId: 'position-1',
            preferenceSnapshot: { positionIds: preferences },
            reviewedByUserId: 'admin-1',
            reviewedAt: cancelledAt,
            reviewNote: '通过',
            effectiveAt: cancelledAt,
            createdByUserId: 'admin-1',
            sourceCode: 'admin',
          },
        });
        expect(tx.activityParticipationIdentity.updateMany).toHaveBeenCalledWith({
          where: { id: 'identity-1', currentRevision: 1, version: 4 },
          data: {
            currentRevision: 2,
            currentStatusCode: 'pass',
            currentPositionId: 'position-1',
            capacityReservationId: 'session-reservation-1',
            populationIncluded: true,
            version: { increment: 1 },
          },
        });
        expect(tx.activityEvidenceState.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.activityEvidenceState.updateMany).toHaveBeenCalledWith({
          where: { id: 'population-state-1', version: 8 },
          data: {
            populationRevision: { increment: 1 },
            version: { increment: 1 },
            lastPopulationAt: cancelledAt,
          },
        });
      },
    );

    it.each(['qualification_rank', 'lottery'])(
      'routes admin approval with pending identities to the %s batch',
      async (allocationModeCode) => {
        const { approve, tx, capacity } = await setupApproval(['position-1']);
        tx.activity.findFirst.mockResolvedValue({ allocationModeCode });
        await expect(approve()).rejects.toEqual(
          new BizException(BizCode.ACTIVITY_REGISTRATION_V11_FLOW_REQUIRED),
        );
        expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
        expect(tx.activityParticipationIdentity.updateMany).not.toHaveBeenCalled();
      },
    );

    it.each(['qualification_rank', 'lottery'])(
      'admin formal review leaves %s allocation and capacity untouched',
      async (allocationModeCode) => {
        const { approve, tx, capacity, checkLegacyCapacity } = await setupApproval(['position-1']);
        tx.activity.findFirst.mockResolvedValue({ allocationModeCode });

        await expect(approve('authz', 'deferred-review')).resolves.toBeUndefined();

        expect(checkLegacyCapacity).not.toHaveBeenCalled();
        expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
        expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
        expect(tx.activityParticipationIdentity.updateMany).not.toHaveBeenCalled();
      },
    );

    it.each(['qualification_rank', 'lottery'])(
      'admin formal review fails closed if the canonical registration revision is missing (%s)',
      async (allocationModeCode) => {
        const { approve, tx, capacity, checkLegacyCapacity } = await setupApproval(['position-1']);
        tx.activity.findFirst.mockResolvedValue({ allocationModeCode });
        tx.activityRegistrationRevision.findFirst.mockResolvedValue(null);

        await expect(approve('authz', 'deferred-review')).rejects.toEqual(
          new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED),
        );
        expect(checkLegacyCapacity).not.toHaveBeenCalled();
        expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
        expect(tx.activityParticipationIdentity.updateMany).not.toHaveBeenCalled();
      },
    );

    it.each(['qualification_rank', 'lottery'])(
      'keeps the identity pending for %s allocation after approval',
      async (allocationModeCode) => {
        const { approve, tx, capacity, checkLegacyCapacity } = await setupApproval(['position-1']);
        tx.activity.findFirst.mockResolvedValue({ allocationModeCode });
        checkLegacyCapacity.mockRejectedValue(new BizException(BizCode.ACTIVITY_CAPACITY_EXCEEDED));
        capacity.reserveInTransactionTrusted.mockResolvedValue({ outcome: 'capacity_unavailable' });

        await expect(approve('managed')).resolves.toBeUndefined();
        expect(checkLegacyCapacity).not.toHaveBeenCalled();

        expect(tx.activityParticipationRevision.findMany).toHaveBeenCalledTimes(1);
        expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
        expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
        expect(tx.activityParticipationIdentity.updateMany).not.toHaveBeenCalled();
        expect(tx.activityEvidenceState.create).not.toHaveBeenCalled();
        expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
      },
    );

    it('still blocks managed first-come approval when the activity is full', async () => {
      const { approve, tx, capacity, checkLegacyCapacity } = await setupApproval(['position-1']);
      checkLegacyCapacity.mockRejectedValue(new BizException(BizCode.ACTIVITY_CAPACITY_EXCEEDED));

      await expect(approve('managed')).rejects.toEqual(
        new BizException(BizCode.ACTIVITY_CAPACITY_EXCEEDED),
      );
      expect(checkLegacyCapacity).toHaveBeenCalledTimes(1);
      expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
      expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
      expect(tx.activityParticipationIdentity.updateMany).not.toHaveBeenCalled();
    });

    it('rejects an unknown allocation mode even when the registration has no identities', async () => {
      const { service, tx, capacity } = setup();
      tx.activity.findFirst.mockResolvedValue({ allocationModeCode: 'unknown' });
      tx.$queryRaw.mockReset().mockResolvedValue([]);
      tx.activityRegistrationRevision.findFirst.mockResolvedValue({ positionPreferences: [] });

      await expect(
        service.approveInTransactionTrusted(tx as never, input, [], assertLegacyCapacity),
      ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));

      expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
    });

    it('fails before reserving when the selected session requires an unresolved position', async () => {
      const { approve, tx, capacity } = await setupApproval([]);
      tx.activitySessionPosition.findFirst.mockResolvedValue({ id: 'position-1' });

      await expect(approve()).rejects.toEqual(new BizException(BizCode.ACTIVITY_POSITION_REQUIRED));

      expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
      expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
      expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
    });

    it('returns the existing capacity error without projecting pass when capacity is exhausted', async () => {
      const { approve, tx, capacity } = await setupApproval(['position-1']);
      capacity.reserveInTransactionTrusted.mockResolvedValue({ outcome: 'capacity_unavailable' });

      await expect(approve()).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_EXCEEDED));

      expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
      expect(tx.activityParticipationIdentity.updateMany).not.toHaveBeenCalled();
      expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
    });

    it('rechecks the member under lock before reserving', async () => {
      const { approve, tx, capacity } = await setupApproval(['position-1']);
      tx.member.findFirst.mockResolvedValue({ id: 'member-1', status: 'INACTIVE' });

      await expect(approve()).rejects.toEqual(new BizException(BizCode.MEMBER_INACTIVE));

      expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
      expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
    });

    it.each([null, 'submission-key'])(
      'allows approval without preferences or identities (request key: %s)',
      async (requestKey) => {
        const { service, tx, capacity } = setup();
        tx.$queryRaw.mockReset().mockResolvedValue([]);
        tx.activityRegistrationRevision.findFirst.mockResolvedValue({
          requestKey,
          positionPreferences: [],
        });

        await expect(
          service.approveInTransactionTrusted(tx as never, input, [], assertLegacyCapacity),
        ).resolves.toBeUndefined();

        expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
        expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
        expect(tx.activityParticipationIdentity.updateMany).not.toHaveBeenCalled();
        expect(tx.activityEvidenceState.create).not.toHaveBeenCalled();
        expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
      },
    );

    it('fails reconciliation when the registration revision has preferences but no identities', async () => {
      const { service, tx, capacity } = setup();
      tx.$queryRaw.mockReset().mockResolvedValue([]);
      tx.activityRegistrationRevision.findFirst.mockResolvedValue({
        requestKey: 'submission-key',
        positionPreferences: [{ sessionId: 'session-1', positionId: 'position-1' }],
      });

      await expect(
        service.approveInTransactionTrusted(tx as never, input, [], assertLegacyCapacity),
      ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));

      expect(capacity.reserveInTransactionTrusted).not.toHaveBeenCalled();
    });
  });

  it('releases capacity, appends both immutable revisions and advances all current projections', async () => {
    const { service, tx, capacity } = setup();

    await service.cancelInTransactionTrusted(tx as never, {
      activityId: 'activity-1',
      registrationId: 'registration-1',
      memberId: 'member-1',
      actorUserId: 'user-1',
      sourceCode: 'admin',
      cancelReason: 'cannot attend',
      cancelledAt,
    });

    expect(capacity.releaseInTransactionTrusted).toHaveBeenCalledWith(tx, {
      activityId: 'activity-1',
      memberId: 'member-1',
      identityIds: ['identity-1'],
      releaseReason: 'registration_cancelled',
    });
    expect(tx.activityRegistrationRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        registrationId: 'registration-1',
        revision: 2,
        priorRevisionId: 'registration-revision-1',
        sourceCode: 'admin',
      }) as unknown,
    });
    expect(tx.activityParticipationRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        identityId: 'identity-1',
        revision: 2,
        statusCode: 'cancelled',
        positionId: 'position-1',
      }) as unknown,
    });
    expect(tx.activityParticipationIdentity.updateMany).toHaveBeenCalledWith({
      where: { id: 'identity-1', currentRevision: 1, version: 4 },
      data: expect.objectContaining({
        currentRevision: 2,
        currentStatusCode: 'cancelled',
        currentPositionId: null,
        capacityReservationId: null,
        populationIncluded: false,
      }) as unknown,
    });
    expect(tx.activityRegistration.updateMany).toHaveBeenCalledWith({
      where: { id: 'registration-1', currentRevision: 1 },
      data: expect.objectContaining({
        statusCode: 'cancelled',
        currentRevision: 2,
        statusSummaryCode: 'cancelled',
      }) as unknown,
    });
    expect(tx.activityEvidenceState.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rejects an occupied pass identity by releasing capacity and advancing only participation state', async () => {
    const { service, tx, capacity } = setup();

    await service.rejectInTransactionTrusted(tx as never, {
      activityId: 'activity-1',
      registrationId: 'registration-1',
      memberId: 'member-1',
      actorUserId: 'reviewer-1',
      reviewNote: 'not eligible',
      reviewedAt: cancelledAt,
    });

    expect(capacity.releaseInTransactionTrusted).toHaveBeenCalledWith(tx, {
      activityId: 'activity-1',
      memberId: 'member-1',
      identityIds: ['identity-1'],
      releaseReason: 'registration_rejected',
    });
    expect(tx.activityParticipationRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        identityId: 'identity-1',
        revision: 2,
        statusCode: 'rejected',
        positionId: 'position-1',
        reviewedByUserId: 'reviewer-1',
        reviewNote: 'not eligible',
      }) as unknown,
    });
    expect(tx.activityParticipationIdentity.updateMany).toHaveBeenCalledWith({
      where: { id: 'identity-1', currentRevision: 1, version: 4 },
      data: expect.objectContaining({
        currentRevision: 2,
        currentStatusCode: 'rejected',
        currentPositionId: null,
        capacityReservationId: null,
        populationIncluded: false,
      }) as unknown,
    });
    expect(tx.activityEvidenceState.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
    expect(tx.activityRegistration.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a coherent pending identity without capacity release or population change', async () => {
    const { service, tx, capacity } = setup({
      statusCode: 'pending',
      pointer: null,
      populationIncluded: false,
      activeSessionReservation: false,
      currentPositionId: null,
    });

    await service.rejectInTransactionTrusted(tx as never, {
      activityId: 'activity-1',
      registrationId: 'registration-1',
      memberId: 'member-1',
      actorUserId: 'reviewer-1',
      reviewNote: 'not eligible',
      reviewedAt: cancelledAt,
    });

    expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
    expect(tx.activityParticipationRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ statusCode: 'rejected', positionId: null }) as unknown,
    });
    expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
  });

  it('reopens a coherent rejected identity by appending pending without registration revision or evidence writes', async () => {
    const { service, tx, capacity } = setup({
      statusCode: 'rejected',
      pointer: null,
      populationIncluded: false,
      activeSessionReservation: false,
      currentPositionId: null,
    });

    await service.reopenInTransactionTrusted(tx as never, {
      activityId: 'activity-1',
      registrationId: 'registration-1',
      memberId: 'member-1',
      actorUserId: 'reviewer-1',
      reopenedAt: cancelledAt,
    });

    expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
    expect(tx.activityParticipationRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        identityId: 'identity-1',
        revision: 2,
        statusCode: 'pending',
        positionId: null,
      }) as unknown,
    });
    expect(tx.activityParticipationIdentity.updateMany).toHaveBeenCalledWith({
      where: { id: 'identity-1', currentRevision: 1, version: 4 },
      data: expect.objectContaining({
        currentRevision: 2,
        currentStatusCode: 'pending',
        currentPositionId: null,
        capacityReservationId: null,
        populationIncluded: false,
      }) as unknown,
    });
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
    expect(tx.activityRegistration.updateMany).not.toHaveBeenCalled();
    expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
  });

  it('fails closed before release when the shortcut pointer does not match session truth', async () => {
    const { service, tx, capacity } = setup({ pointer: null });

    await expect(
      service.cancelInTransactionTrusted(tx as never, {
        activityId: 'activity-1',
        registrationId: 'registration-1',
        memberId: 'member-1',
        actorUserId: 'user-1',
        sourceCode: 'self',
        cancelReason: null,
        cancelledAt,
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
    expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
  });

  it('fails closed before release when the session reservation points at another session bucket', async () => {
    const { service, tx, capacity } = setup({ reservationScopeId: 'session-2' });

    await expect(
      service.cancelInTransactionTrusted(tx as never, {
        activityId: 'activity-1',
        registrationId: 'registration-1',
        memberId: 'member-1',
        actorUserId: 'user-1',
        sourceCode: 'self',
        cancelReason: null,
        cancelledAt,
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
    expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
  });

  it('fails closed when a session reservation is attached to a non-session bucket type', async () => {
    const { service, tx, capacity } = setup({
      reservationScopeTypeCode: 'position_participation',
    });

    await expect(
      service.cancelInTransactionTrusted(tx as never, {
        activityId: 'activity-1',
        registrationId: 'registration-1',
        memberId: 'member-1',
        actorUserId: 'user-1',
        sourceCode: 'self',
        cancelReason: null,
        cancelledAt,
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
    expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
  });

  it.each(['activity_person', 'position_participation'])(
    'fails closed on an orphan active %s reservation without a session projection',
    async (reservationType) => {
      const service = new ActivityRegistrationLifecycleService({} as CapacityReservationService);
      const isActivityPerson = reservationType === 'activity_person';
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([
          {
            id: 'orphan-reservation',
            identityId: 'identity-1',
            reservationType,
            memberId: isActivityPerson ? 'member-1' : null,
            activityId: isActivityPerson ? 'activity-1' : null,
            bucketActivityId: 'activity-1',
            bucketScopeTypeCode: reservationType,
            scopeId: isActivityPerson ? 'activity-1' : 'position-1',
            bucketOccupied: 1,
            bucketActiveCount: 1,
            identityActivityId: 'activity-1',
            identityMemberId: 'member-1',
            identitySessionId: 'session-1',
            positionActivityId: isActivityPerson ? null : 'activity-1',
            positionSessionId: isActivityPerson ? null : 'session-1',
          },
        ]),
      };

      await expect(
        service.assertCapacityPointersReconciledInTransactionTrusted(
          tx as never,
          [
            {
              id: 'identity-1',
              activityId: 'activity-1',
              memberId: 'member-1',
              sessionId: 'session-1',
              currentStatusCode: 'rejected',
              currentPositionId: null,
              capacityReservationId: null,
              populationIncluded: false,
            },
          ],
          { activityId: 'activity-1', memberId: 'member-1' },
        ),
      ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
    },
  );

  it('fails closed on a direct activity-person anchor when the permanent head has no identity', async () => {
    const service = new ActivityRegistrationLifecycleService({} as CapacityReservationService);
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: 'foreign-anchor-reservation',
          identityId: 'foreign-identity',
          reservationType: 'activity_person',
          memberId: 'member-1',
          activityId: 'activity-1',
          bucketActivityId: 'activity-1',
          bucketScopeTypeCode: 'activity_person',
          scopeId: 'activity-1',
          bucketOccupied: 1,
          bucketActiveCount: 1,
          identityActivityId: 'activity-1',
          identityMemberId: 'foreign-member',
          identitySessionId: 'session-1',
          positionActivityId: null,
          positionSessionId: null,
        },
      ]),
    };

    await expect(
      service.assertCapacityPointersReconciledInTransactionTrusted(tx as never, [], {
        activityId: 'activity-1',
        memberId: 'member-1',
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
  });

  it.each(['attended', 'settled'])(
    'fails closed when a participating %s identity falls out of the population',
    async (currentStatusCode) => {
      const service = new ActivityRegistrationLifecycleService({} as CapacityReservationService);
      const tx = { $queryRaw: jest.fn().mockResolvedValue([]) };

      await expect(
        service.assertCapacityPointersReconciledInTransactionTrusted(
          tx as never,
          [
            {
              id: 'identity-1',
              activityId: 'activity-1',
              memberId: 'member-1',
              sessionId: 'session-1',
              currentStatusCode,
              currentPositionId: null,
              capacityReservationId: null,
              populationIncluded: false,
            },
          ],
          { activityId: 'activity-1', memberId: 'member-1' },
        ),
      ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    },
  );

  it('accepts the member activity-person anchor on a released identity while another session stays active', async () => {
    const service = new ActivityRegistrationLifecycleService({} as CapacityReservationService);
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: 'activity-reservation-1',
          identityId: 'identity-1',
          reservationType: 'activity_person',
          memberId: 'member-1',
          activityId: 'activity-1',
          bucketActivityId: 'activity-1',
          bucketScopeTypeCode: 'activity_person',
          scopeId: 'activity-1',
          bucketOccupied: 1,
          bucketActiveCount: 1,
          identityActivityId: 'activity-1',
          identityMemberId: 'member-1',
          identitySessionId: 'session-1',
          positionActivityId: null,
          positionSessionId: null,
        },
        {
          id: 'session-reservation-2',
          identityId: 'identity-2',
          reservationType: 'session_participation',
          memberId: null,
          activityId: null,
          bucketActivityId: 'activity-1',
          bucketScopeTypeCode: 'session_participation',
          scopeId: 'session-2',
          bucketOccupied: 1,
          bucketActiveCount: 1,
          identityActivityId: 'activity-1',
          identityMemberId: 'member-1',
          identitySessionId: 'session-2',
          positionActivityId: null,
          positionSessionId: null,
        },
      ]),
    };

    await expect(
      service.assertCapacityPointersReconciledInTransactionTrusted(
        tx as never,
        [
          {
            id: 'identity-1',
            activityId: 'activity-1',
            memberId: 'member-1',
            sessionId: 'session-1',
            currentStatusCode: 'rejected',
            currentPositionId: null,
            capacityReservationId: null,
            populationIncluded: false,
          },
          {
            id: 'identity-2',
            activityId: 'activity-1',
            memberId: 'member-1',
            sessionId: 'session-2',
            currentStatusCode: 'pass',
            currentPositionId: null,
            capacityReservationId: 'session-reservation-2',
            populationIncluded: true,
          },
        ],
        { activityId: 'activity-1', memberId: 'member-1' },
      ),
    ).resolves.toBeUndefined();
  });

  it('fails closed before release when the projected current participation revision is missing', async () => {
    const { service, tx, capacity } = setup({ revisionPresent: false });

    await expect(
      service.cancelInTransactionTrusted(tx as never, {
        activityId: 'activity-1',
        registrationId: 'registration-1',
        memberId: 'member-1',
        actorUserId: 'user-1',
        sourceCode: 'self',
        cancelReason: null,
        cancelledAt,
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
    expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
  });

  it('cancels a waitlisted identity whose current revision records a target position while the occupancy pointer stays null', async () => {
    const { service, tx, capacity } = setup({
      statusCode: 'waitlisted',
      pointer: null,
      populationIncluded: false,
      activeSessionReservation: false,
      currentPositionId: null,
      revisionPositionId: 'position-1',
    });

    await service.cancelInTransactionTrusted(tx as never, {
      activityId: 'activity-1',
      registrationId: 'registration-1',
      memberId: 'member-1',
      actorUserId: 'user-1',
      sourceCode: 'self',
      cancelReason: null,
      cancelledAt,
    });

    expect(capacity.releaseInTransactionTrusted).toHaveBeenCalledTimes(1);
    expect(tx.activityParticipationRevision.create).toHaveBeenCalledTimes(1);
    expect(tx.activityRegistrationRevision.create).toHaveBeenCalledTimes(1);
    expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
  });

  it('does not advance population when cancellation changes no included identity', async () => {
    const { service, tx } = setup({
      statusCode: 'pending',
      pointer: null,
      populationIncluded: false,
      activeSessionReservation: false,
      currentPositionId: null,
    });

    await service.cancelInTransactionTrusted(tx as never, {
      activityId: 'activity-1',
      registrationId: 'registration-1',
      memberId: 'member-1',
      actorUserId: 'user-1',
      sourceCode: 'self',
      cancelReason: null,
      cancelledAt,
    });

    expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
  });

  it('fails closed when a pass identity loses its population projection', async () => {
    const { service, tx, capacity } = setup({ populationIncluded: false });

    await expect(
      service.cancelInTransactionTrusted(tx as never, {
        activityId: 'activity-1',
        registrationId: 'registration-1',
        memberId: 'member-1',
        actorUserId: 'user-1',
        sourceCode: 'self',
        cancelReason: null,
        cancelledAt,
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
    expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
    expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'rejected', 'not_selected'])(
    'keeps the terminal %s identity immutable while cancelling only the header',
    async (statusCode) => {
      const { service, tx, capacity } = setup({
        statusCode,
        pointer: null,
        populationIncluded: false,
        activeSessionReservation: false,
        currentPositionId: null,
      });

      await service.cancelInTransactionTrusted(tx as never, {
        activityId: 'activity-1',
        registrationId: 'registration-1',
        memberId: 'member-1',
        actorUserId: 'user-1',
        sourceCode: 'admin',
        cancelReason: null,
        cancelledAt,
      });

      expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
      expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
      expect(tx.activityParticipationIdentity.updateMany).not.toHaveBeenCalled();
      expect(tx.activityRegistrationRevision.create).toHaveBeenCalledTimes(1);
      expect(tx.activityRegistration.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.activityEvidenceState.updateMany).not.toHaveBeenCalled();
    },
  );

  it('fails closed instead of releasing capacity behind a terminal noop identity', async () => {
    const { service, tx, capacity } = setup({ statusCode: 'rejected' });

    await expect(
      service.cancelInTransactionTrusted(tx as never, {
        activityId: 'activity-1',
        registrationId: 'registration-1',
        memberId: 'member-1',
        actorUserId: 'user-1',
        sourceCode: 'admin',
        cancelReason: null,
        cancelledAt,
      }),
    ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
    expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
    expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
    expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
  });

  it.each(['attended', 'settled', 'cancellation_requested', 'invitation_expired'])(
    'fails closed before release for the non-cancellable %s identity state',
    async (statusCode) => {
      const { service, tx, capacity } = setup({
        statusCode,
        pointer: null,
        populationIncluded: false,
        activeSessionReservation: false,
        currentPositionId: null,
      });

      await expect(
        service.cancelInTransactionTrusted(tx as never, {
          activityId: 'activity-1',
          registrationId: 'registration-1',
          memberId: 'member-1',
          actorUserId: 'user-1',
          sourceCode: 'admin',
          cancelReason: null,
          cancelledAt,
        }),
      ).rejects.toEqual(new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED));
      expect(capacity.releaseInTransactionTrusted).not.toHaveBeenCalled();
      expect(tx.activityRegistrationRevision.create).not.toHaveBeenCalled();
      expect(tx.activityParticipationRevision.create).not.toHaveBeenCalled();
    },
  );
});
