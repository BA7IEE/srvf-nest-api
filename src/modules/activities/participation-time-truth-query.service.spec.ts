import { Prisma, type ActivityTimeCutoverReceipt } from '@prisma/client';

import { BizCode } from '../../common/exceptions/biz-code.constant';
import {
  ACTIVITY_TIME_CUTOVER_RECEIPT_ID,
  activityTimeCutoverReceiptHash,
} from './activity-time-cutover-command';
import {
  ParticipationTimeTruthQueryService,
  allocateSecondsByDate,
  allocateSecondsByLedgerDateWeights,
  eligibleSecondsToServiceHours,
  splitIntervalByBeijingDate,
} from './participation-time-truth-query.service';

function receipt(): ActivityTimeCutoverReceipt {
  const row = {
    id: ACTIVITY_TIME_CUTOVER_RECEIPT_ID,
    operationKey: 'operation',
    requestHash: 'a'.repeat(64),
    deployedMainSha: 'b'.repeat(40),
    evidenceBundleHash: 'c'.repeat(64),
    actorUserId: 'actor',
    cutoverAt: new Date('2099-09-21T00:00:00.000Z'),
    formatVersion: 1,
    contentHash: '',
    createdAt: new Date('2099-09-21T00:00:00.000Z'),
  };
  return { ...row, contentHash: activityTimeCutoverReceiptHash(row) };
}

function classifiedRoots(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    rootEntryId: `root-entry-${index.toString().padStart(5, '0')}`,
    rootManifestId: `root-manifest-${index.toString().padStart(5, '0')}`,
    activityId: 'activity',
    participationIdentityId: `identity-${index.toString().padStart(5, '0')}`,
    memberId: `member-${index.toString().padStart(5, '0')}`,
    categoryCode: 'volunteer_service',
    recognizedSeconds: 1,
    sourceCount: 1,
  }));
}

function rootSlices(roots: ReturnType<typeof classifiedRoots>) {
  return roots.map((root) => ({
    rootEntryId: root.rootEntryId,
    proofId: null,
    participationIdentityId: root.participationIdentityId,
    sliceId: `slice-${root.rootEntryId}`,
    categoryCode: root.categoryCode,
    startAt: new Date('2099-09-20T16:00:00.000Z'),
    endAt: new Date('2099-09-20T16:00:01.000Z'),
  }));
}

function correctionManifest(
  overrides: Partial<{
    id: string;
    rootManifestId: string;
    predecessorManifestId: string | null;
    sourceProofId: string | null;
    sourceProofHash: string | null;
    contentHash: string;
    receiptContentHash: string | null;
    createdAt: Date;
  }> = {},
) {
  return {
    id: 'correction',
    rootManifestId: 'root-manifest',
    predecessorManifestId: null,
    sourceProofId: null,
    sourceProofHash: null,
    contentHash: 'a'.repeat(64),
    receiptContentHash: 'a'.repeat(64),
    createdAt: new Date('2099-09-21T00:00:00.000Z'),
    ...overrides,
  };
}

describe('D8-1 truth selector', () => {
  it('converts exact eligible seconds to the existing two-decimal service-hours shape', () => {
    expect(eligibleSecondsToServiceHours(5_400).toString()).toBe('1.5');
    expect(eligibleSecondsToServiceHours(18).toString()).toBe('0.01');
    expect(eligibleSecondsToServiceHours(17).toString()).toBe('0');
  });

  it('splits at Beijing midnight and uses deterministic largest remainder', () => {
    const startAt = new Date('2099-09-20T15:59:30.000Z');
    const endAt = new Date('2099-09-20T16:00:30.000Z');
    expect(splitIntervalByBeijingDate(startAt, endAt)).toEqual([
      { ledgerDate: '2099-09-20', milliseconds: 30_000n },
      { ledgerDate: '2099-09-21', milliseconds: 30_000n },
    ]);
    expect(allocateSecondsByDate(61, [{ sliceId: 'slice', startAt, endAt }])).toEqual([
      { ledgerDate: '2099-09-20', recognizedSeconds: 31 },
      { ledgerDate: '2099-09-21', recognizedSeconds: 30 },
    ]);
  });

  it('converts legacy hundredth-hours to exact integer seconds', async () => {
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            ledgerDate: '2099-09-20',
            activityId: 'activity',
            rootManifestId: null,
            participationIdentityId: 'identity',
            sourceEntryId: 'entry',
            recognizedSeconds: 5400n,
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }]),
    };
    const service = new ParticipationTimeTruthQueryService();
    await expect(
      service.readMemberTruthInTx(tx as never, {
        memberId: 'member',
        dateFrom: '2099-01-01',
        dateTo: '2099-12-31',
      }),
    ).resolves.toMatchObject({
      items: [
        {
          sourceCategoryCode: 'legacy_recognized_service',
          recognizedSeconds: 5400,
          sourceMode: 'legacy_ledger',
        },
      ],
    });
  });

  it('fails closed before cutover instead of exposing shadow data', async () => {
    const service = new ParticipationTimeTruthQueryService();
    await expect(
      service.readMemberTruthInTx(
        {
          activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(null) },
        } as never,
        { memberId: 'member', dateFrom: '2099-01-01', dateTo: '2099-12-31' },
      ),
    ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_TIME_PROOF_UNAVAILABLE });
  });

  it('materializes an uncorrected classified root without treating its null latest manifest as proof-backed', async () => {
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            rootEntryId: 'root-entry',
            rootManifestId: 'root-manifest',
            activityId: 'activity',
            participationIdentityId: 'identity',
            categoryCode: 'volunteer_service',
            recognizedSeconds: 3600,
            sourceCount: 1,
          },
        ])
        .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            rootEntryId: 'root-entry',
            proofId: null,
            participationIdentityId: 'identity',
            sliceId: 'slice',
            categoryCode: 'volunteer_service',
            startAt: new Date('2099-09-20T16:00:00.000Z'),
            endAt: new Date('2099-09-20T17:00:00.000Z'),
          },
        ]),
    };
    await expect(
      new ParticipationTimeTruthQueryService().readMemberTruthInTx(tx as never, {
        memberId: 'member',
        dateFrom: '2099-01-01',
        dateTo: '2099-12-31',
      }),
    ).resolves.toMatchObject({
      items: [
        {
          ledgerDate: '2099-09-21',
          sourceCategoryCode: 'volunteer_service',
          recognizedSeconds: 3600,
          latestCorrectionManifestId: null,
        },
      ],
    });
  });

  it('validates a legacy-regime D7-1 chain and exposes its latest committed manifest', async () => {
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            ledgerDate: '2099-09-20',
            activityId: 'activity',
            rootManifestId: 'root-manifest',
            participationIdentityId: 'identity',
            sourceEntryId: 'entry',
            recognizedSeconds: 5400n,
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
        .mockResolvedValueOnce([correctionManifest()]),
    };

    await expect(
      new ParticipationTimeTruthQueryService().readMemberTruthInTx(tx as never, {
        memberId: 'member',
        dateFrom: '2099-01-01',
        dateTo: '2099-12-31',
      }),
    ).resolves.toMatchObject({
      items: [
        {
          sourceMode: 'legacy_ledger',
          rootManifestId: 'root-manifest',
          latestCorrectionManifestId: 'correction',
          recognizedSeconds: 5400,
        },
      ],
    });
  });

  it.each(['missing receipt', 'mismatched receipt', 'forked predecessor chain'])(
    'fails closed for a legacy-regime correction with %s',
    async (failure) => {
      const manifests =
        failure === 'forked predecessor chain'
          ? [
              correctionManifest({ id: 'correction-1' }),
              correctionManifest({
                id: 'correction-2',
                createdAt: new Date('2099-09-21T00:01:00.000Z'),
              }),
            ]
          : [
              correctionManifest({
                receiptContentHash: failure === 'missing receipt' ? null : 'b'.repeat(64),
              }),
            ];
      const tx = {
        activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            {
              ledgerDate: '2099-09-20',
              activityId: 'activity',
              rootManifestId: 'root-manifest',
              participationIdentityId: 'identity',
              sourceEntryId: 'entry',
              recognizedSeconds: 3600n,
            },
          ])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
          .mockResolvedValueOnce(manifests),
      };

      await expect(
        new ParticipationTimeTruthQueryService().readMemberTruthInTx(tx as never, {
          memberId: 'member',
          dateFrom: '2099-01-01',
          dateTo: '2099-12-31',
        }),
      ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_TIME_PROOF_INVALID });
    },
  );

  it('materializes D7-1 from root slices and D7-2 only from its frozen proof slices', async () => {
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            rootEntryId: 'root-entry-1',
            rootManifestId: 'root-manifest-1',
            activityId: 'activity-1',
            participationIdentityId: 'identity-1',
            categoryCode: 'volunteer_service',
            recognizedSeconds: 3600,
            sourceCount: 1,
          },
          {
            rootEntryId: 'root-entry-2',
            rootManifestId: 'root-manifest-2',
            activityId: 'activity-2',
            participationIdentityId: 'identity-2',
            categoryCode: 'training',
            recognizedSeconds: 1800,
            sourceCount: 1,
          },
        ])
        .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
        .mockResolvedValueOnce([
          correctionManifest({ id: 'correction-1', rootManifestId: 'root-manifest-1' }),
          correctionManifest({
            id: 'correction-2',
            rootManifestId: 'root-manifest-2',
            sourceProofId: 'proof-2',
            sourceProofHash: 'b'.repeat(64),
          }),
        ])
        .mockResolvedValueOnce([
          {
            manifestId: 'correction-1',
            rootEntryId: 'root-entry-1',
            participationIdentityId: 'identity-1',
            categoryCode: 'volunteer_service',
            secondsDelta: -3600,
          },
          {
            manifestId: 'correction-1',
            rootEntryId: 'root-entry-1',
            participationIdentityId: 'identity-1',
            categoryCode: 'volunteer_service',
            secondsDelta: 5400,
          },
          {
            manifestId: 'correction-2',
            rootEntryId: 'root-entry-2',
            participationIdentityId: 'identity-2',
            categoryCode: 'training',
            secondsDelta: -1800,
          },
          {
            manifestId: 'correction-2',
            rootEntryId: 'root-entry-2',
            participationIdentityId: 'identity-2',
            categoryCode: 'training',
            secondsDelta: 2400,
          },
        ])
        .mockResolvedValueOnce([
          {
            rootEntryId: 'root-entry-1',
            proofId: null,
            participationIdentityId: 'identity-1',
            sliceId: 'root-slice-1',
            categoryCode: 'volunteer_service',
            startAt: new Date('2099-09-20T16:00:00.000Z'),
            endAt: new Date('2099-09-20T17:00:00.000Z'),
          },
          {
            rootEntryId: 'root-entry-2',
            proofId: null,
            participationIdentityId: 'identity-2',
            sliceId: 'stale-root-slice-2',
            categoryCode: 'training',
            startAt: new Date('2099-09-20T17:00:00.000Z'),
            endAt: new Date('2099-09-20T18:00:00.000Z'),
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'proof-2',
            rootManifestId: 'root-manifest-2',
            sourceSetHash: 'b'.repeat(64),
            expectedBindingCount: 1,
            actualBindingCount: 1n,
          },
        ])
        .mockResolvedValueOnce([
          {
            rootEntryId: null,
            proofId: 'proof-2',
            participationIdentityId: 'identity-2',
            sliceId: 'proof-slice-2',
            categoryCode: 'training',
            startAt: new Date('2099-09-20T15:59:30.000Z'),
            endAt: new Date('2099-09-20T16:00:30.000Z'),
          },
        ]),
    };

    const result = await new ParticipationTimeTruthQueryService().readMemberTruthInTx(tx as never, {
      memberId: 'member',
      dateFrom: '2099-01-01',
      dateTo: '2099-12-31',
    });
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ledgerDate: '2099-09-21',
          rootManifestId: 'root-manifest-1',
          latestCorrectionManifestId: 'correction-1',
          sourceCategoryCode: 'volunteer_service',
          recognizedSeconds: 5400,
        }),
        expect.objectContaining({
          ledgerDate: '2099-09-20',
          rootManifestId: 'root-manifest-2',
          latestCorrectionManifestId: 'correction-2',
          sourceCategoryCode: 'training',
          recognizedSeconds: 1200,
        }),
        expect.objectContaining({
          ledgerDate: '2099-09-21',
          rootManifestId: 'root-manifest-2',
          latestCorrectionManifestId: 'correction-2',
          sourceCategoryCode: 'training',
          recognizedSeconds: 1200,
        }),
      ]),
    );
  });

  it('fails closed when a D7-2 proof has no frozen slice instead of falling back to root slices', async () => {
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            rootEntryId: 'root-entry',
            rootManifestId: 'root-manifest',
            activityId: 'activity',
            participationIdentityId: 'identity',
            categoryCode: 'volunteer_service',
            recognizedSeconds: 3600,
            sourceCount: 0,
          },
        ])
        .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
        .mockResolvedValueOnce([
          correctionManifest({
            sourceProofId: 'proof',
            sourceProofHash: 'b'.repeat(64),
          }),
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            rootEntryId: 'root-entry',
            proofId: null,
            participationIdentityId: 'identity',
            sliceId: 'root-slice',
            categoryCode: 'volunteer_service',
            startAt: new Date('2099-09-20T16:00:00.000Z'),
            endAt: new Date('2099-09-20T17:00:00.000Z'),
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'proof',
            rootManifestId: 'root-manifest',
            sourceSetHash: 'b'.repeat(64),
            expectedBindingCount: 1,
            actualBindingCount: 1n,
          },
        ])
        .mockResolvedValueOnce([]),
    };

    await expect(
      new ParticipationTimeTruthQueryService().readMemberTruthInTx(tx as never, {
        memberId: 'member',
        dateFrom: '2099-01-01',
        dateTo: '2099-12-31',
      }),
    ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_TIME_PROOF_INVALID });
  });

  it.each([1, 100, 2_000])(
    'keeps the classified truth query budget constant for %i identities',
    async (count) => {
      const roots = classifiedRoots(count);
      const tx = {
        activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(roots)
          .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(rootSlices(roots)),
      };

      const result = await new ParticipationTimeTruthQueryService().readMemberTruthInTx(
        tx as never,
        { memberId: 'member', dateFrom: '2099-01-01', dateTo: '2099-12-31' },
      );

      expect(result.items).toHaveLength(count);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(5);
    },
  );

  it('accepts an exact 10,000-row proof set with the same fixed query budget', async () => {
    const roots = classifiedRoots(10_000);
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(rootSlices(roots)),
    };

    const result = await new ParticipationTimeTruthQueryService().readMemberTruthInTx(tx as never, {
      memberId: 'member',
      dateFrom: '2099-01-01',
      dateTo: '2099-12-31',
    });

    expect(result.items).toHaveLength(10_000);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(5);
  });

  it('rejects 10,001 combined legacy and classified rows instead of truncating either regime', async () => {
    const roots = classifiedRoots(10_000);
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            ledgerDate: '2099-09-20',
            activityId: 'legacy-activity',
            rootManifestId: null,
            participationIdentityId: 'legacy-identity',
            sourceEntryId: 'legacy-entry',
            recognizedSeconds: 3600n,
          },
        ])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(rootSlices(roots)),
    };

    await expect(
      new ParticipationTimeTruthQueryService().readMemberTruthInTx(tx as never, {
        memberId: 'member',
        dateFrom: '2099-01-01',
        dateTo: '2099-12-31',
      }),
    ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_TIME_PROOF_SCALE_LIMIT });
  });

  it('rejects an unsafe correction delta accumulation', async () => {
    const roots = classifiedRoots(1).map((root) => ({
      ...root,
      rootEntryId: 'root-entry',
      rootManifestId: 'root-manifest',
      participationIdentityId: 'identity',
      recognizedSeconds: 1,
      sourceCount: 1,
    }));
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([{ asOf: new Date('2099-09-21T01:00:00.000Z') }])
        .mockResolvedValueOnce([correctionManifest()])
        .mockResolvedValueOnce([
          {
            manifestId: 'correction',
            rootEntryId: 'root-entry',
            participationIdentityId: 'identity',
            categoryCode: 'volunteer_service',
            secondsDelta: Number.MAX_SAFE_INTEGER,
          },
          {
            manifestId: 'correction',
            rootEntryId: 'root-entry',
            participationIdentityId: 'identity',
            categoryCode: 'volunteer_service',
            secondsDelta: 1,
          },
        ])
        .mockResolvedValueOnce(rootSlices(roots)),
    };

    await expect(
      new ParticipationTimeTruthQueryService().readMemberTruthInTx(tx as never, {
        memberId: 'member',
        dateFrom: '2099-01-01',
        dateTo: '2099-12-31',
      }),
    ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_TIME_PROOF_INVALID });
  });

  it('keeps legacy eligible time, counts classified non-eligible-only pairs as zero, and folds by activity/member', async () => {
    const roots = [
      {
        rootEntryId: 'root-volunteer',
        rootManifestId: 'manifest-volunteer',
        activityId: 'activity-1',
        participationIdentityId: 'identity-1',
        memberId: 'member-1',
        categoryCode: 'volunteer_service',
        recognizedSeconds: 7_200,
        sourceCount: 1,
      },
      {
        rootEntryId: 'root-training',
        rootManifestId: 'manifest-training',
        activityId: 'activity-2',
        participationIdentityId: 'identity-2',
        memberId: 'member-2',
        categoryCode: 'training',
        recognizedSeconds: 3_600,
        sourceCount: 1,
      },
    ];
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            ledgerDate: '2099-09-20',
            activityId: 'activity-1',
            memberId: 'member-1',
            rootManifestId: null,
            participationIdentityId: 'identity-1',
            sourceEntryId: 'legacy-entry',
            recognizedSeconds: 3_600n,
          },
        ])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(rootSlices(roots)),
    };

    await expect(
      new ParticipationTimeTruthQueryService().readOfficialTotalsInTx(tx as never),
    ).resolves.toMatchObject({
      totals: [
        { activityId: 'activity-1', memberId: 'member-1', eligibleSeconds: 10_800 },
        { activityId: 'activity-2', memberId: 'member-2', eligibleSeconds: 0 },
      ],
    });
  });

  it('splits current seconds by session identity and counts only service, with no base-ledger substitution', async () => {
    const shared = {
      rootManifestId: 'manifest',
      activityId: 'activity',
      memberId: 'member',
      sourceCount: 1,
    };
    const roots = [
      {
        ...shared,
        rootEntryId: 'root-1',
        participationIdentityId: 'one',
        categoryCode: 'volunteer_service',
        recognizedSeconds: 3540,
      },
      {
        ...shared,
        rootEntryId: 'root-2',
        participationIdentityId: 'two',
        categoryCode: 'volunteer_service',
        recognizedSeconds: 2640,
      },
      {
        ...shared,
        rootEntryId: 'root-3',
        participationIdentityId: 'two',
        categoryCode: 'training',
        recognizedSeconds: 460,
      },
    ];
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(rootSlices(roots)),
    };
    const rows = ['one', 'two'].map((id) => ({ id, member: { id: 'member' } }));
    await expect(
      new ParticipationTimeTruthQueryService().readOfficialSecondsByIdentityInTx(
        tx as never,
        'activity',
        rows,
      ),
    ).resolves.toEqual(
      new Map([
        ['one', 3540],
        ['two', 2640],
      ]),
    );
  });

  it('without a cutover receipt only reads committed net seconds for the requested activity and identities', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValue([
        { participationIdentityId: 'a', _sum: { serviceHoursDelta: new Prisma.Decimal('0.75') } },
      ]);
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(null) },
      participationLedgerEntry: { groupBy },
    };
    const service = new ParticipationTimeTruthQueryService();
    await expect(
      service.readOfficialSecondsByIdentityInTx(tx as never, 'act', []),
    ).resolves.toEqual(new Map());
    expect(groupBy).not.toHaveBeenCalled();
    await expect(
      service.readOfficialSecondsByIdentityInTx(tx as never, 'act', [
        { id: 'a', member: { id: 'one' } },
      ]),
    ).resolves.toEqual(new Map([['a', 2700]]));
    expect(groupBy).toHaveBeenCalledWith({
      by: ['participationIdentityId'],
      where: {
        activityId: 'act',
        participationIdentityId: { in: ['a'] },
        postingBatch: { statusCode: 'committed' },
      },
      _sum: { serviceHoursDelta: true },
    });
  });

  it('keeps official aggregate query count constant for 1, 100, and 2,000 identities', async () => {
    for (const count of [1, 100, 2_000]) {
      const roots = classifiedRoots(count);
      const tx = {
        activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(roots)
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(rootSlices(roots)),
      };
      const result = await new ParticipationTimeTruthQueryService().readOfficialTotalsInTx(
        tx as never,
        { activityIds: ['activity'] },
      );
      expect(result?.totals).toHaveLength(count);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
    }
  });

  it('returns null before cutover without touching either ledger regime', async () => {
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn(),
    };
    await expect(
      new ParticipationTimeTruthQueryService().readOfficialTotalsInTx(tx as never, {
        memberIds: ['member'],
      }),
    ).resolves.toBeNull();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('dates an ordinary-root official total from closed service segments when sourceCount is 0', async () => {
    const roots = [
      {
        rootEntryId: 'root-ordinary',
        rootManifestId: 'manifest-ordinary',
        activityId: 'activity',
        participationIdentityId: 'identity',
        memberId: 'member',
        categoryCode: 'volunteer_service',
        recognizedSeconds: 3600,
        sourceCount: 0,
      },
    ];
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            participationIdentityId: 'identity',
            sliceId: 'segment',
            startAt: new Date('2099-09-20T16:00:00.000Z'),
            endAt: new Date('2099-09-20T17:00:00.000Z'),
          },
        ]),
    };
    await expect(
      new ParticipationTimeTruthQueryService().readOfficialTotalsInTx(tx as never, {
        activityIds: ['activity'],
      }),
    ).resolves.toMatchObject({
      totals: [{ activityId: 'activity', memberId: 'member', eligibleSeconds: 3600 }],
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(5);
  });

  it('dates an ordinary-root official total from committed ledger dates when segments are absent', async () => {
    const roots = [
      {
        rootEntryId: 'root-ordinary',
        rootManifestId: 'manifest-ordinary',
        activityId: 'activity',
        participationIdentityId: 'identity',
        memberId: 'member',
        categoryCode: 'volunteer_service',
        recognizedSeconds: 4176,
        sourceCount: 0,
      },
    ];
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { participationIdentityId: 'identity', ledgerDate: '2099-09-21', weight: 4176 },
        ]),
    };
    await expect(
      new ParticipationTimeTruthQueryService().readOfficialTotalsInTx(tx as never, {
        activityIds: ['activity'],
      }),
    ).resolves.toMatchObject({
      totals: [{ activityId: 'activity', memberId: 'member', eligibleSeconds: 4176 }],
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(6);
  });

  it('still fails closed when an ordinary-root has no official segment or ledger date', async () => {
    const roots = [
      {
        rootEntryId: 'root-ordinary',
        rootManifestId: 'manifest-ordinary',
        activityId: 'activity',
        participationIdentityId: 'identity',
        memberId: 'member',
        categoryCode: 'volunteer_service',
        recognizedSeconds: 3600,
        sourceCount: 0,
      },
    ];
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
    };
    await expect(
      new ParticipationTimeTruthQueryService().readOfficialTotalsInTx(tx as never, {
        activityIds: ['activity'],
      }),
    ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_TIME_PROOF_INVALID });
  });

  it('does not invent dates for a source-backed classified root that is missing slices', async () => {
    const roots = [
      {
        rootEntryId: 'root-policy',
        rootManifestId: 'manifest-policy',
        activityId: 'activity',
        participationIdentityId: 'identity',
        memberId: 'member',
        categoryCode: 'volunteer_service',
        recognizedSeconds: 3600,
        sourceCount: 1,
      },
    ];
    const tx = {
      activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(receipt()) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(roots)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
    };
    await expect(
      new ParticipationTimeTruthQueryService().readOfficialTotalsInTx(tx as never, {
        activityIds: ['activity'],
      }),
    ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_TIME_PROOF_INVALID });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });
});

it('allocates ordinary-root seconds onto a single ledger date without remainder drift', () => {
  expect(
    allocateSecondsByLedgerDateWeights(4176, [{ ledgerDate: '2026-11-28', weight: 1.16 }]),
  ).toEqual([{ ledgerDate: '2026-11-28', recognizedSeconds: 4176 }]);
});

it('splits ordinary-root seconds across ledger dates with a stable largest remainder', () => {
  expect(
    allocateSecondsByLedgerDateWeights(100, [
      { ledgerDate: '2026-11-28', weight: 0.6 },
      { ledgerDate: '2026-11-29', weight: 0.4 },
    ]),
  ).toEqual([
    { ledgerDate: '2026-11-28', recognizedSeconds: 60 },
    { ledgerDate: '2026-11-29', recognizedSeconds: 40 },
  ]);
});
