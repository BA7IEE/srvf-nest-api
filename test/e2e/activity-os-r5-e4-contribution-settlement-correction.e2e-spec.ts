import {
  closeE5MatrixApp,
  e5ActiveMatrixOptions,
  assertE5MatrixMode,
  assertE5MatrixSettled,
  e5MatrixIt as it,
  e5MatrixBeforeEach as beforeEach,
} from '../helpers/e5-active-matrix';
import { PrismaClient, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ActivityTimeCorrectionQueryService } from '../../src/modules/activities/activity-time-correction-query.service';
import { CorrectionApplicationService } from '../../src/modules/activities/correction-application.service';
import {
  humanCorrectionTestApp,
  humanCorrectionTestService,
} from '../helpers/r5-ci-authenticated-runtime';
import { ActivityTimeAllocationService } from '../../src/modules/activities/activity-time-allocation.service';
import {
  createE4Fixture,
  createE4Source,
  e4Actor,
  E4_META,
  installE4ValidationDatabase,
  postE4Ledger,
  prepareE4Time,
  submitE4Time,
  type E4Fixture,
} from '../helpers/activity-contribution-policy.fixture';

function fixedE4RootAggregateSql(revisionId: string, sourceKindCode: string) {
  const oracleSource = readFileSync(
    resolve(__dirname, 'activity-os-r5-e4-contribution-settlement-migration.e2e-spec.ts'),
    'utf8',
  );
  const fixed = [
    ...oracleSource.matchAll(/const E4_P_ROOT_ORACLE_SQL = String\.raw`([\s\S]*?)`;/gu),
  ];
  expect(fixed).toHaveLength(1);
  const oldAggregate = fixed[0][1];
  expect(createHash('sha256').update(oldAggregate).digest('hex')).toBe(
    'be771b78933b36e6d47e8fe81aa92bb626ac6b07423f6ae878988e85ee5af4af',
  );
  const migration = readFileSync(
    resolve(
      __dirname,
      '../../prisma/migrations/20261003000000_activity_contribution_settlement/migration.sql',
    ),
    'utf8',
  );
  const current = [
    ...migration.matchAll(
      / {2}WITH documents AS MATERIALIZED \(\n[\s\S]*? {4}INTO counts,total,sources_hash,evaluations_hash FROM documents;/gu,
    ),
  ];
  expect(current).toHaveLength(1);
  const bind = (aggregate: string) => {
    const suffix = '    INTO counts,total,sources_hash,evaluations_hash FROM documents;';
    expect(aggregate.endsWith(suffix)).toBe(true);
    const parts = aggregate
      .replace(suffix, '    FROM documents')
      .split(/(root\.id|root\."sourceKindCode")/gu);
    expect(parts).toHaveLength(5);
    return Prisma.join(
      parts.map((part) =>
        part === 'root.id'
          ? Prisma.sql`${revisionId}::text`
          : part === 'root."sourceKindCode"'
            ? Prisma.sql`${sourceKindCode}::text`
            : Prisma.raw(part),
      ),
      '',
    );
  };
  return { old: bind(oldAggregate), candidate: bind(current[0][0]) };
}

// The fixed abc aggregate and the candidate both read actual stored rows, not expected rows.
async function assertFixedE4RootOracle(
  db: PrismaClient,
  revisionId: string,
  expectedCount?: number,
) {
  const root = await db.activitySettlementContributionRevision.findUniqueOrThrow({
    where: { id: revisionId },
  });
  const sql = fixedE4RootAggregateSql(revisionId, root.sourceKindCode);
  const [comparison] = await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await tx.$executeRaw`SET LOCAL statement_timeout='30s'`;
      return tx.$queryRaw<
        {
          oldCount: number;
          candidateCount: number;
          totalMatches: boolean;
          sourceMatches: boolean;
          evaluationMatches: boolean;
          storedMatches: boolean;
        }[]
      >`
      WITH old_root(counts,total,sources_hash,evaluations_hash) AS MATERIALIZED (${sql.old}),
      candidate_root(counts,total,sources_hash,evaluations_hash) AS MATERIALIZED (${sql.candidate})
      SELECT o.counts::int AS "oldCount",c.counts::int AS "candidateCount",
        o.total IS NOT DISTINCT FROM c.total AS "totalMatches",
        o.sources_hash IS NOT DISTINCT FROM c.sources_hash AS "sourceMatches",
        o.evaluations_hash IS NOT DISTINCT FROM c.evaluations_hash AS "evaluationMatches",
        (o.counts=r."evaluationCount" AND o.total=r."recognizedPointsTotal"
          AND (r."sourceKindCode"='unchanged_time' OR o.sources_hash=r."sourceSetHash")
          AND o.evaluations_hash=r."evaluationSetHash") AS "storedMatches"
      FROM old_root o CROSS JOIN candidate_root c
      CROSS JOIN "ActivitySettlementContributionRevision" r WHERE r.id=${revisionId}
    `;
    },
    { timeout: 30_000 },
  );
  expect(comparison).toEqual({
    oldCount: expectedCount ?? root.evaluationCount,
    candidateCount: expectedCount ?? root.evaluationCount,
    totalMatches: true,
    sourceMatches: true,
    evaluationMatches: true,
    storedMatches: true,
  });
}
// This file is read as data, never imported: importing an E2E spec would register its lifecycle.
async function assertFixedE4Oracle(db: PrismaClient, revisionId: string, expectedCount?: number) {
  const root = await db.activitySettlementContributionRevision.findUniqueOrThrow({
    where: { id: revisionId },
  });
  await assertFixedE4RootOracle(db, revisionId, expectedCount);
  if (root.sourceKindCode === 'unchanged_time') {
    expect(root.previousContributionRevisionId).not.toBeNull();
    const previous = await db.activitySettlementContributionRevision.findUniqueOrThrow({
      where: { id: root.previousContributionRevisionId! },
    });
    expect(root).toMatchObject({
      sourceSetHash: previous.sourceSetHash,
      evaluationSetHash: previous.evaluationSetHash,
      evaluationCount: previous.evaluationCount,
      recognizedPointsTotal: previous.recognizedPointsTotal,
    });
    const [copy] = await db.$queryRaw<{ equal: boolean }[]>`
      SELECT (
        SELECT coalesce(jsonb_agg(e4_evaluation_document(e) ORDER BY e."evaluationUnitKey" COLLATE "C"),'[]'::jsonb)
        FROM "ParticipantContributionEvaluation" e WHERE e."contributionRevisionId"=${root.id}
      ) IS NOT DISTINCT FROM (
        SELECT coalesce(jsonb_agg(e4_evaluation_document(e) ORDER BY e."evaluationUnitKey" COLLATE "C"),'[]'::jsonb)
        FROM "ParticipantContributionEvaluation" e WHERE e."contributionRevisionId"=${previous.id}
      ) AS equal
    `;
    expect(copy.equal).toBe(true);
    await assertFixedE4Oracle(db, previous.id, expectedCount);
    return;
  }
  const oracleSource = readFileSync(
    resolve(__dirname, 'activity-os-r5-e4-contribution-settlement-migration.e2e-spec.ts'),
    'utf8',
  );
  const matches = [
    ...oracleSource.matchAll(/const E4_P_CANONICAL_ORACLE_SQL = String\.raw`([\s\S]*?)`;/gu),
  ];
  expect(matches).toHaveLength(1);
  const oldSql = matches[0][1];
  expect(createHash('sha256').update(oldSql).digest('hex')).toBe(
    '1aaf91d632713dddaeb106ad4095ac5650aa65416841f8c865d2fd0020fa465b',
  );
  const parts = oldSql.split(/\brevision_id\b/u);
  expect(parts).toHaveLength(3);
  // Only the fixed old SQL is raw. Identifiers are bound values, never string interpolation.
  const oracle = Prisma.join(
    parts.flatMap((part, index) =>
      index === parts.length - 1
        ? [Prisma.raw(part)]
        : [Prisma.raw(part), Prisma.sql`${revisionId}::text`],
    ),
    '',
  );
  const [comparison] = await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await tx.$executeRaw`SET LOCAL statement_timeout='30s'`;
      return tx.$queryRaw<
        {
          oldCount: number;
          candidateCount: number;
          storedCount: number;
          candidateDifferences: number;
          storedDifferences: number;
          rootMatches: boolean;
        }[]
      >`
        WITH oracle(unit_canonical,evaluation) AS MATERIALIZED (${oracle}),
        candidate AS MATERIALIZED (SELECT * FROM e4_expected_evaluations(${revisionId})),
        stored AS MATERIALIZED (
          SELECT e4_evaluation_document(e) AS evaluation FROM "ParticipantContributionEvaluation" e
          WHERE e."contributionRevisionId"=${revisionId}
        ), summary AS (
          SELECT count(*)::int AS count,coalesce(sum((evaluation->>'recognizedPoints')::numeric),0) AS points,
            e4_envelope_hash(jsonb_build_object('domain',${root.sourceKindCode}::text,'sources',
              coalesce(jsonb_agg(jsonb_build_object('evaluationUnitKey',evaluation->>'evaluationUnitKey',
                'sourceFingerprint',evaluation->>'sourceFingerprint') ORDER BY unit_canonical COLLATE "C"),'[]'::jsonb))) AS source_hash,
            e4_envelope_hash(jsonb_build_object('evaluations',
              coalesce(jsonb_agg(evaluation->>'evaluationHash' ORDER BY unit_canonical COLLATE "C"),'[]'::jsonb))) AS evaluation_hash
          FROM oracle
        )
        SELECT (SELECT count(*)::int FROM oracle) AS "oldCount",
          (SELECT count(*)::int FROM candidate) AS "candidateCount",
          (SELECT count(*)::int FROM stored) AS "storedCount",
          (SELECT count(*)::int FROM oracle o FULL JOIN candidate c USING (unit_canonical)
            WHERE o.unit_canonical IS NULL OR c.unit_canonical IS NULL OR o.evaluation IS DISTINCT FROM c.evaluation) AS "candidateDifferences",
          (SELECT count(*)::int FROM oracle o FULL JOIN stored s
            ON o.evaluation->>'evaluationUnitKey'=s.evaluation->>'evaluationUnitKey'
            WHERE o.evaluation IS DISTINCT FROM s.evaluation) AS "storedDifferences",
          (SELECT s.count=r."evaluationCount" AND s.points=r."recognizedPointsTotal"
             AND s.source_hash=r."sourceSetHash" AND s.evaluation_hash=r."evaluationSetHash"
           FROM summary s CROSS JOIN "ActivitySettlementContributionRevision" r WHERE r.id=${revisionId}) AS "rootMatches"
      `;
    },
    { timeout: 30_000 },
  );
  expect(comparison).toEqual({
    oldCount: expectedCount ?? root.evaluationCount,
    candidateCount: expectedCount ?? root.evaluationCount,
    storedCount: expectedCount ?? root.evaluationCount,
    candidateDifferences: 0,
    storedDifferences: 0,
    rootMatches: true,
  });
}

installE4ValidationDatabase(e5ActiveMatrixOptions());
describe('E4 current correction contribution proof: actual predecessor and actual D7 source', () => {
  let f: E4Fixture;
  const previousGate = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
  beforeEach(async () => {
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    f = await createE4Fixture();
    assertE5MatrixMode(f.app);
  }, 120_000);
  afterEach(async () => {
    assertE5MatrixSettled();
    await f?.humanApp?.close();
    await closeE5MatrixApp(f?.app);
    if (previousGate === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = previousGate;
  });

  async function base(points?: number, interval?: { startsAt: Date; endsAt: Date }) {
    const source = await createE4Source(
      f,
      points === undefined
        ? {}
        : {
            ...interval,
            manualRecognition: { serviceHours: 1, points },
          },
    );
    const submitted = await submitE4Time(f, source, await prepareE4Time(f, source));
    const { batchId } = await postE4Ledger(f, submitted);
    const result = await f.db.participantSettlementResultRevision.findFirstOrThrow({
      where: { settlementVersionId: submitted.settlementVersionId },
    });
    const proof = await f.db.activitySettlementContributionRevision.findFirstOrThrow({
      where: { settlementVersionId: submitted.settlementVersionId },
    });
    await assertFixedE4Oracle(f.db, proof.id, 1);
    return { source, submitted, result, proof, batchId };
  }

  async function applyFlag(
    b: Awaited<ReturnType<typeof base>>,
    versionId: string,
    lateFlag: boolean,
  ) {
    const previous = await f.db.activitySettlementContributionRevision.findFirstOrThrow({
      where: { settlementVersionId: versionId, kindCode: { in: ['submitted', 'correction'] } },
    });
    const result = await f.db.participantSettlementResultRevision.findFirstOrThrow({
      where: { settlementVersionId: versionId, participationIdentityId: b.source.identity.id },
    });
    const correction = f.app.get(CorrectionApplicationService);
    const requested = await correction.submit(
      {
        activityId: b.source.activityId,
        participationIdentityId: b.source.identity.id,
        requestTypeCode: 'result',
        requestedChangeJson: {
          schemaVersion: 1,
          results: [
            {
              participationIdentityId: b.source.identity.id,
              resultCode: result.resultCode,
              lateFlag,
              earlyLeaveFlag: result.earlyLeaveFlag,
              recognizedServiceHours: result.recognizedServiceHours.toFixed(2),
              recognizedContributionPoints: result.recognizedContributionPoints.toFixed(2),
              adjustmentReason: '仅更正标记，不改变时间依据',
            },
          ],
          segments: [],
        },
        reason: '核实标记',
        operationKey: f.key('flag_request'),
        requestHash: 'e'.repeat(64),
      },
      e4Actor(f.creator, true),
      E4_META,
    );
    await correction.review(
      { correctionRequestId: requested.correctionRequestId, actionCode: 'approve' },
      e4Actor(f.finalReviewer),
      E4_META,
    );
    const input = {
      correctionRequestId: requested.correctionRequestId,
      operationKey: f.key('flag_apply'),
      requestHash: 'f'.repeat(64),
    };
    const prepared = await correction.prepare(input, e4Actor(f.finalReviewer), E4_META);
    const own = await f.db.activitySettlementContributionRevision.findFirstOrThrow({
      where: { settlementVersionId: prepared.newSettlementVersionId },
    });
    expect(own.effectiveTimeSettlementVersionId).toBe(previous.effectiveTimeSettlementVersionId);
    expect(own.previousContributionRevisionId).toBe(previous.id);
    expect(own.evaluationSetHash).toBe(previous.evaluationSetHash);
    expect(own.sourceKindCode).toBe('unchanged_time');
    expect(own.timeRevisionId).toBeNull();
    expect(own.correctionTimeSourceProofId).toBeNull();
    await correction.commit(input, e4Actor(f.finalReviewer), E4_META);
    expect((await correction.commit(input, e4Actor(f.finalReviewer), E4_META)).replayed).toBe(true);
    const [timeBasis] = await f.db.$queryRaw<
      { effectiveVersionId: string; contributionRevisionId: string }[]
    >`
      SELECT * FROM e4_effective_time_base(${own.settlementVersionId}, ${b.source.activityId}, ${own.settlementRunId})
    `;
    expect(timeBasis).toEqual({
      effectiveVersionId: previous.effectiveTimeSettlementVersionId,
      contributionRevisionId: own.id,
    });
    await assertFixedE4Oracle(f.db, own.id, 1);
    return own;
  }

  async function applyTime(
    b: Awaited<ReturnType<typeof base>>,
    versionId: string,
    seconds: number,
    usePostedSource = false,
  ) {
    const previous = await f.db.activitySettlementContributionRevision.findFirstOrThrow({
      where: { settlementVersionId: versionId, kindCode: { in: ['submitted', 'correction'] } },
    });
    const segment = await f.db.participantServiceSegmentRevision.findFirstOrThrow({
      where: {
        participationIdentityId: b.source.identity.id,
        statusCode: 'committed',
        resultCode: 'valid',
      },
      orderBy: { revision: 'desc' },
    });
    const latestAllocation = await f.db.participantTimeAllocationRevision.findFirstOrThrow({
      where: { sourceSegmentId: segment.id },
      orderBy: { revision: 'desc' },
    });
    const exactPostedAllocation = async () => {
      const reader = humanCorrectionTestApp(f).get(ActivityTimeCorrectionQueryService);
      const page = await reader.sources(
        b.source.activityId,
        {
          baseSettlementVersionId: versionId,
          participationIdentityId: b.source.identity.id,
          page: 1,
          pageSize: 20,
        },
        e4Actor(f.creator, true),
      );
      expect(page.total).toBe(1);
      expect(page.items[0]).toMatchObject({
        segmentKey: segment.segmentKey,
        checkInAt: segment.checkInAt.toISOString(),
        checkOutAt: segment.checkOutAt!.toISOString(),
        allocation: {
          allocationRevisionId: latestAllocation.id,
          sourceSegmentId: segment.id,
          recognitionModeCode: 'automatic',
        },
      });
      expect(latestAllocation.settlementDraftVersionId).not.toBeNull();
      return page.items[0].allocation;
    };
    const allocation = usePostedSource
      ? await exactPostedAllocation()
      : await f.app.get(ActivityTimeAllocationService).recognize(
          b.source.activityId,
          {
            operationKey: f.key('current_allocation'),
            sourceSegmentId: segment.id,
            expectedRevision: latestAllocation.revision,
            recognitionModeCode: 'automatic',
            evidenceAttachmentIds: [],
          },
          e4Actor(f.creator, true),
          E4_META,
        );
    const original = await f.db.participationTimeLedgerManifest.findFirstOrThrow({
      where: { settlementVersionId: b.submitted.settlementVersionId },
    });
    const timePredecessor = await f.db.participationTimeCorrectionManifest.findFirst({
      where: { settlementVersionId: previous.effectiveTimeSettlementVersionId },
    });
    const roots = await f.db.participationTimeLedgerEntry.findMany({
      where: { manifestId: original.id },
    });
    const correction = humanCorrectionTestService(f, CorrectionApplicationService);
    const requested = await correction.submit(
      {
        activityId: b.source.activityId,
        participationIdentityId: b.source.identity.id,
        requestTypeCode: 'time',
        requestedChangeJson: {
          schemaVersion: 3,
          results: [],
          segments: [
            {
              participationIdentityId: b.source.identity.id,
              segmentKey: segment.segmentKey,
              checkInAt: b.source.startsAt.toISOString(),
              checkOutAt: new Date(b.source.startsAt.getTime() + seconds * 1000).toISOString(),
              resultCode: 'valid',
              serviceHours: (seconds / 3600).toFixed(2),
            },
          ],
          timeCorrection: {
            baseSettlementVersionId: versionId,
            baseTimeLedgerHash: timePredecessor?.contentHash ?? original.contentHash,
            reason: '核实时长',
            items: roots.map((root) => ({
              rootEntryId: root.id,
              recognizedSeconds:
                root.categoryCode === 'volunteer_service' ? seconds : root.recognizedSeconds,
            })),
          },
          allocations: [
            {
              participationIdentityId: b.source.identity.id,
              segmentKey: segment.segmentKey,
              baseSegmentRevisionId: segment.id,
              baseAllocationRevisionId: allocation.allocationRevisionId,
              recognitionModeCode: 'automatic',
              manualReason: null,
              slices: [],
              evidenceAttachmentIds: [],
            },
          ],
        },
        reason: '实际服务段时间更正',
        operationKey: f.key('time_request'),
        requestHash: 'e'.repeat(64),
      },
      e4Actor(f.creator, true),
      E4_META,
      { human: true },
    );
    await correction.review(
      { correctionRequestId: requested.correctionRequestId, actionCode: 'approve' },
      e4Actor(f.finalReviewer),
      E4_META,
    );
    const input = {
      correctionRequestId: requested.correctionRequestId,
      operationKey: f.key('time_apply'),
      requestHash: 'f'.repeat(64),
    };
    const prepared = await correction.prepare(input, e4Actor(f.finalReviewer), E4_META);
    const own = await f.db.activitySettlementContributionRevision.findFirstOrThrow({
      where: { settlementVersionId: prepared.newSettlementVersionId },
    });
    expect(own.effectiveTimeSettlementVersionId).toBe(own.settlementVersionId);
    expect(own.sourceKindCode).toBe('correction_time_proof');
    expect(own.previousContributionRevisionId).toBe(previous.id);
    const manifest = await f.db.participationTimeCorrectionManifest.findUniqueOrThrow({
      where: { id: own.correctionManifestId! },
    });
    expect(manifest.baseSettlementVersionId).toBe(versionId);
    expect(manifest.predecessorManifestId).toBe(timePredecessor?.id ?? null);
    expect(manifest.rootManifestId).toBe(original.id);
    await correction.commit(input, e4Actor(f.finalReviewer), E4_META);
    expect((await correction.commit(input, e4Actor(f.finalReviewer), E4_META)).replayed).toBe(true);
    expect(
      (
        await f.db.participantContributionEvaluation.findFirstOrThrow({
          where: { contributionRevisionId: own.id },
        })
      ).durationSeconds,
    ).toBe(seconds);
    await assertFixedE4Oracle(f.db, own.id, 1);
    return own;
  }

  it('makes a current own proof when time is unchanged and reverses/reposts without a second fixed award', async () => {
    const b = await base();
    const correction = f.app.get(CorrectionApplicationService);
    const requested = await correction.submit(
      {
        activityId: b.source.activityId,
        participationIdentityId: b.source.identity.id,
        requestTypeCode: 'result',
        requestedChangeJson: {
          schemaVersion: 1,
          results: [
            {
              participationIdentityId: b.source.identity.id,
              resultCode: 'present',
              lateFlag: true,
              earlyLeaveFlag: false,
              recognizedServiceHours: b.result.recognizedServiceHours.toFixed(2),
              recognizedContributionPoints: b.result.recognizedContributionPoints.toFixed(2),
              adjustmentReason: '核实迟到标记；时间和贡献评价未变',
            },
          ],
          segments: [],
        },
        reason: '修正迟到标记',
        operationKey: f.key('correction_submit'),
        requestHash: 'e'.repeat(64),
      },
      e4Actor(f.creator, true),
      E4_META,
    );
    await correction.review(
      { correctionRequestId: requested.correctionRequestId, actionCode: 'approve' },
      e4Actor(f.finalReviewer),
      E4_META,
    );
    const input = {
      correctionRequestId: requested.correctionRequestId,
      operationKey: f.key('apply'),
      requestHash: 'f'.repeat(64),
    };
    const prepared = await correction.prepare(input, e4Actor(f.finalReviewer), E4_META);
    const own = await f.db.activitySettlementContributionRevision.findFirstOrThrow({
      where: { settlementVersionId: prepared.newSettlementVersionId },
    });
    expect(own).toMatchObject({
      kindCode: 'correction',
      sourceKindCode: 'unchanged_time',
      previousContributionRevisionId: b.proof.id,
      timeRevisionId: null,
      correctionTimeSourceProofId: null,
    });
    expect(own.id).not.toBe(b.proof.id);
    expect(own.evaluationSetHash).toBe(b.proof.evaluationSetHash);
    await assertFixedE4Oracle(f.db, own.id, 1);
    const committed = await correction.commit(input, e4Actor(f.finalReviewer), E4_META);
    expect(committed.replayed).toBe(false);
    expect((await correction.commit(input, e4Actor(f.finalReviewer), E4_META)).replayed).toBe(true);
    const entries = await f.db.participationLedgerEntry.findMany({
      where: {
        postingBatchId: prepared.newPostingBatchId,
        entryTypeCode: { in: ['contribution_credit', 'contribution_reversal'] },
      },
    });
    expect(
      entries.reduce((sum, row) => sum + Number(row.recognizedPointsDelta.toString()), 0),
    ).toBe(0);
    expect(entries.map((row) => row.entryTypeCode).sort()).toEqual([
      'contribution_credit',
      'contribution_reversal',
    ]);
    expect(
      (
        await f.db.memberContributionDayState.findFirstOrThrow({
          where: { memberId: b.source.identity.memberId },
        })
      ).committedCreditedPoints.toFixed(2),
    ).toBe('1.00');
    expect(
      await f.db.activitySettlementContributionRevision.count({
        where: { settlementVersionId: b.submitted.settlementVersionId },
      }),
    ).toBe(1);
  }, 120_000);

  it('corrects from the original posted time source with no extra allocation and refuses the outdated base', async () => {
    const b = await base(4.25);
    const oldVersion = b.submitted.settlementVersionId;
    const next = await applyTime(b, oldVersion, 3540, true);
    const query = humanCorrectionTestApp(f).get(ActivityTimeCorrectionQueryService);
    const input = {
      baseSettlementVersionId: oldVersion,
      participationIdentityId: b.source.identity.id,
      page: 1,
      pageSize: 20,
    };
    await expect(
      query.sources(b.source.activityId, input, e4Actor(f.creator, true)),
    ).rejects.toThrow();
    const after = await query.sources(
      b.source.activityId,
      { ...input, baseSettlementVersionId: next.settlementVersionId },
      e4Actor(f.creator, true),
    );
    expect(after.total).toBe(1);
    expect(after.items[0].checkOutAt).toBe(
      new Date(b.source.startsAt.getTime() + 3540_000).toISOString(),
    );
    const state = await f.db.memberContributionDayState.findFirstOrThrow({
      where: { memberId: b.source.identity.memberId },
    });
    expect(state.committedCreditedPoints.toFixed(2)).toBe('3.00');
  }, 120_000);

  for (const points of [0, 1, 2.25, 4.25]) {
    it(`keeps reviewed ${points} through a shorter V3 source, including a zero or a value equal to the suggestion`, async () => {
      const b = await base(points);
      expect(b.result.calculatedContributionPoints.toFixed(2)).toBe('1.00');
      expect(b.result.recognizedContributionPoints.toFixed(2)).toBe(points.toFixed(2));
      const proof = await applyTime(b, b.submitted.settlementVersionId, 3540);
      const corrected = await f.db.participantSettlementResultRevision.findFirstOrThrow({
        where: { settlementVersionId: proof.settlementVersionId },
      });
      expect(proof.recognizedPointsTotal.toFixed(2)).toBe('0.50');
      expect(corrected.calculatedContributionPoints.toFixed(2)).toBe('0.50');
      expect(corrected.recognizedContributionPoints.toFixed(2)).toBe(points.toFixed(2));
      const posted = await f.db.participationLedgerEntry.findMany({
        where: {
          postingBatchId: proof.correctionPostingBatchId!,
          entryTypeCode: { in: ['contribution_credit', 'contribution_reversal'] },
        },
        orderBy: { entryTypeCode: 'asc' },
      });
      expect(posted.map((row) => row.entryTypeCode)).toEqual([
        'contribution_credit',
        'contribution_reversal',
      ]);
      const awarded = Math.min(points, 3);
      expect(posted.map((row) => row.recognizedPointsDelta.toFixed(2))).toEqual([
        points.toFixed(2),
        (-points).toFixed(2),
      ]);
      expect(posted.map((row) => row.creditedPointsDelta.toFixed(2))).toEqual([
        awarded.toFixed(2),
        (-awarded).toFixed(2),
      ]);
      const state = await f.db.memberContributionDayState.findFirstOrThrow({
        where: { memberId: b.source.identity.memberId },
      });
      expect(state.committedCreditedPoints.toFixed(2)).toBe(awarded.toFixed(2));
    }, 120_000);
  }

  it('reallocates one reviewed total after consecutive cross-midnight V3 corrections and reverses only the last posting', async () => {
    const b = await base(6.01, {
      startsAt: new Date('2020-03-01T15:30:00Z'),
      endsAt: new Date('2020-03-01T16:30:00Z'),
    });
    const identity = b.source.identity;
    const dates = ['2020-03-01', '2020-03-02'];
    const credits = (postingBatchId: string) =>
      f.db.participationLedgerEntry.findMany({
        where: { postingBatchId, entryTypeCode: 'contribution_credit' },
        orderBy: { ledgerDate: 'asc' },
      });
    const initial = await credits(b.batchId);
    expect(b.result.recognizedContributionPoints.toFixed(2)).toBe('6.01');
    expect(initial.map((row) => row.recognizedPointsDelta.toFixed(2))).toEqual(['3.01', '3.00']);
    expect(initial.map((row) => row.creditedPointsDelta.toFixed(2))).toEqual(['3.00', '3.00']);
    let lastCredits = initial;
    let versionId = b.submitted.settlementVersionId;
    // Beijing midnight. 601 hundredths split by 30:29, then 30:28.
    // The daily cap applies after each split, never to the total before the split.
    for (const [seconds, expected, credited, capped] of [
      [3540, ['3.06', '2.95'], ['3.00', '2.95'], ['0.06', '0.00']],
      [3480, ['3.11', '2.90'], ['3.00', '2.90'], ['0.11', '0.00']],
    ] as const) {
      const own = await applyTime(b, versionId, seconds);
      const current = await f.db.participantSettlementResultRevision.findFirstOrThrow({
        where: {
          settlementVersionId: own.settlementVersionId,
          participationIdentityId: identity.id,
        },
      });
      expect(current.calculatedContributionPoints.toFixed(2)).toBe('0.50');
      expect(current.recognizedContributionPoints.toFixed(2)).toBe('6.01');
      const batchId = own.correctionPostingBatchId!;
      const reversed = await f.db.participationLedgerEntry.findMany({
        where: { postingBatchId: batchId, entryTypeCode: 'contribution_reversal' },
        orderBy: { ledgerDate: 'asc' },
      });
      expect(reversed.map((r) => r.reversesEntryId)).toEqual(lastCredits.map((r) => r.id));
      for (const [i, entry] of reversed.entries()) {
        const original = lastCredits[i];
        expect(entry.ledgerDate).toEqual(original.ledgerDate);
        for (const key of [
          'recognizedPointsDelta',
          'creditedPointsDelta',
          'cappedOutPointsDelta',
        ] as const) {
          expect(entry[key].plus(original[key]).isZero()).toBe(true);
        }
      }
      lastCredits = await credits(batchId);
      expect(lastCredits.map((row) => row.ledgerDate.toISOString().slice(0, 10))).toEqual(dates);
      expect(lastCredits.map((row) => row.recognizedPointsDelta.toFixed(2))).toEqual(expected);
      expect(lastCredits.map((row) => row.creditedPointsDelta.toFixed(2))).toEqual(credited);
      expect(lastCredits.map((row) => row.cappedOutPointsDelta.toFixed(2))).toEqual(capped);
      const states = await f.db.memberContributionDayState.findMany({
        where: { memberId: identity.memberId },
        orderBy: { ledgerDate: 'asc' },
      });
      expect(states.map((day) => day.ledgerDate.toISOString().slice(0, 10))).toEqual(dates);
      expect(states.map((day) => day.committedCreditedPoints.toFixed(2))).toEqual(credited);
      versionId = own.settlementVersionId;
    }
    expect(await credits(b.batchId)).toEqual(initial);
  }, 120_000);

  it('reevaluates a shortened actual V3 service source and binds the new proof to that exact application', async () => {
    const b = await base();
    const committedSegment = await f.db.participantServiceSegmentRevision.findFirstOrThrow({
      where: { participationIdentityId: b.source.identity.id, statusCode: 'committed' },
      orderBy: { revision: 'desc' },
    });
    const draftAllocation = await f.db.participantTimeAllocationRevision.findFirstOrThrow({
      where: { sourceSegmentId: committedSegment.id },
      orderBy: { revision: 'desc' },
    });
    const allocation = await f.app.get(ActivityTimeAllocationService).recognize(
      b.source.activityId,
      {
        operationKey: f.key('committed_allocation'),
        sourceSegmentId: committedSegment.id,
        expectedRevision: draftAllocation.revision,
        recognitionModeCode: 'automatic',
        evidenceAttachmentIds: [],
      },
      e4Actor(f.creator, true),
      E4_META,
    );
    const root = await f.db.participationTimeLedgerManifest.findFirstOrThrow({
      where: { settlementVersionId: b.submitted.settlementVersionId },
    });
    const roots = await f.db.participationTimeLedgerEntry.findMany({
      where: { manifestId: root.id },
    });
    const correctedEnd = new Date(b.source.endsAt.getTime() - 60_000);
    const correction = humanCorrectionTestService(f, CorrectionApplicationService);
    const requested = await correction.submit(
      {
        activityId: b.source.activityId,
        participationIdentityId: b.source.identity.id,
        requestTypeCode: 'time',
        requestedChangeJson: {
          schemaVersion: 3,
          results: [],
          segments: [
            {
              participationIdentityId: b.source.identity.id,
              segmentKey: committedSegment.segmentKey,
              checkInAt: b.source.startsAt.toISOString(),
              checkOutAt: correctedEnd.toISOString(),
              resultCode: 'valid',
              serviceHours: '0.98',
            },
          ],
          timeCorrection: {
            baseSettlementVersionId: b.submitted.settlementVersionId,
            baseTimeLedgerHash: root.contentHash,
            reason: '核实结束时刻',
            items: roots.map((row) => ({
              rootEntryId: row.id,
              recognizedSeconds:
                row.categoryCode === 'volunteer_service' ? 3540 : row.recognizedSeconds,
            })),
          },
          allocations: [
            {
              participationIdentityId: b.source.identity.id,
              segmentKey: committedSegment.segmentKey,
              baseSegmentRevisionId: committedSegment.id,
              baseAllocationRevisionId: allocation.allocationRevisionId,
              recognitionModeCode: 'automatic',
              manualReason: null,
              slices: [],
              evidenceAttachmentIds: [],
            },
          ],
        },
        reason: '服务段时刻更正',
        operationKey: f.key('correction_submit'),
        requestHash: 'e'.repeat(64),
      },
      e4Actor(f.creator, true),
      E4_META,
      { human: true },
    );
    await correction.review(
      { correctionRequestId: requested.correctionRequestId, actionCode: 'approve' },
      e4Actor(f.finalReviewer),
      E4_META,
    );
    const input = {
      correctionRequestId: requested.correctionRequestId,
      operationKey: f.key('apply'),
      requestHash: 'f'.repeat(64),
    };
    const prepared = await correction.prepare(input, e4Actor(f.finalReviewer), E4_META);
    const own = await f.db.activitySettlementContributionRevision.findFirstOrThrow({
      where: { settlementVersionId: prepared.newSettlementVersionId },
    });
    expect(own).toMatchObject({
      sourceKindCode: 'correction_time_proof',
      correctionApplicationId: prepared.correctionApplicationId,
      correctionPostingBatchId: prepared.newPostingBatchId,
      baseSettlementVersionId: b.submitted.settlementVersionId,
      timeRevisionId: null,
    });
    expect(own.correctionTimeSourceProofId).not.toBeNull();
    expect(own.recognizedPointsTotal.toFixed(2)).toBe('0.50');
    const evaluation = await f.db.participantContributionEvaluation.findFirstOrThrow({
      where: { contributionRevisionId: own.id },
    });
    expect(evaluation.durationSeconds).toBe(3540);
    expect(evaluation.explanationCode).toBe('service_under_hour');
    await assertFixedE4Oracle(f.db, own.id, 1);
    await correction.commit(input, e4Actor(f.finalReviewer), E4_META);
    expect(
      (
        await f.db.memberContributionDayState.findFirstOrThrow({
          where: { memberId: b.source.identity.memberId },
        })
      ).committedCreditedPoints.toFixed(2),
    ).toBe('0.50');
  }, 120_000);
  it('keeps the actual initial time root through two unchanged versions and then a real V3 correction', async () => {
    const b = await base();
    const first = await applyFlag(b, b.submitted.settlementVersionId, true);
    const second = await applyFlag(b, first.settlementVersionId, false);
    expect(second.effectiveTimeSettlementVersionId).toBe(b.submitted.settlementVersionId);
    const changed = await applyTime(b, second.settlementVersionId, 3540);
    expect(changed.recognizedPointsTotal.toFixed(2)).toBe('0.50');
    expect(
      (
        await f.db.memberContributionDayState.findFirstOrThrow({
          where: { memberId: b.source.identity.memberId },
        })
      ).committedCreditedPoints.toFixed(2),
    ).toBe('0.50');
  }, 120_000);

  it('retains the latest real D7 predecessor after an unchanged version, without reversing the initial time root twice', async () => {
    const b = await base();
    const first = await applyTime(b, b.submitted.settlementVersionId, 3540);
    const flag = await applyFlag(b, first.settlementVersionId, true);
    expect(flag.effectiveTimeSettlementVersionId).toBe(first.settlementVersionId);
    const second = await applyTime(b, flag.settlementVersionId, 3480);
    expect(second.recognizedPointsTotal.toFixed(2)).toBe('0.50');
    const deltas = await f.db.participationTimeCorrectionEntry.findMany({
      where: { manifestId: second.correctionManifestId!, categoryCode: 'volunteer_service' },
      orderBy: { entryTypeCode: 'asc' },
    });
    expect(deltas.map((entry) => entry.secondsDelta)).toEqual([3480, -3540]);
    expect(
      deltas.find((entry) => entry.entryTypeCode === 'reversal')!.reversesCorrectionEntryId,
    ).not.toBeNull();
    expect(
      (
        await f.db.memberContributionDayState.findFirstOrThrow({
          where: { memberId: b.source.identity.memberId },
        })
      ).committedCreditedPoints.toFixed(2),
    ).toBe('0.50');
  }, 120_000);
});
