import { CorrectionApplicationService } from '../../src/modules/activities/correction-application.service';
import { SettlementDraftService } from '../../src/modules/activities/settlement-draft.service';
import {
  closeE13Fixture,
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
import { memberIdentityData } from '../helpers/member-identity.fixture';

installE4ValidationDatabase();

describe('Reviewed contribution and immutable policy evaluation', () => {
  let f: E4Fixture;
  const previousGate = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
  beforeEach(async () => {
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    f = await createE4Fixture();
  }, 120_000);
  afterEach(async () => {
    await closeE13Fixture(f);
    if (previousGate === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = previousGate;
  });

  it.each([
    [0, ['0.00', '0.00'], ['0.00', '0.00']],
    [6.01, ['3.01', '3.00'], ['3.00', '3.00']],
  ] as const)(
    'posts the reviewed %s, leaving the original cross-day policy result intact',
    async (points, recognized, credited) => {
      const source = await createE4Source(f, {
        startsAt: new Date('2020-03-01T15:30:00Z'),
        endsAt: new Date('2020-03-01T16:30:00Z'),
        manualRecognition: { serviceHours: 1, points },
      });
      const submitted = await submitE4Time(f, source, await prepareE4Time(f, source));
      const { batchId } = await postE4Ledger(f, submitted);
      const proof = await f.db.activitySettlementContributionRevision.findFirstOrThrow({
        where: { settlementVersionId: submitted.settlementVersionId },
      });
      const reviewed = await f.db.participantSettlementResultRevision.findFirstOrThrow({
        where: { settlementVersionId: submitted.settlementVersionId },
      });
      expect(proof.recognizedPointsTotal.toFixed(2)).toBe('1.00');
      expect(reviewed.calculatedContributionPoints.toFixed(2)).toBe('1.00');
      expect(reviewed.recognizedContributionPoints.toFixed(2)).toBe(points.toFixed(2));
      const rows = await f.db.participationLedgerEntry.findMany({
        where: { postingBatchId: batchId, entryTypeCode: 'contribution_credit' },
        orderBy: { ledgerDate: 'asc' },
      });
      expect(rows.map((row) => row.ledgerDate.toISOString().slice(0, 10))).toEqual([
        '2020-03-01',
        '2020-03-02',
      ]);
      expect(rows.map((row) => row.recognizedPointsDelta.toFixed(2))).toEqual(recognized);
      expect(rows.map((row) => row.creditedPointsDelta.toFixed(2))).toEqual(credited);
      expect(rows.map((row) => row.cappedOutPointsDelta.toFixed(2))).toEqual([
        points === 0 ? '0.00' : '0.01',
        '0.00',
      ]);
      const [verified] = await f.db.$queryRaw<Array<{ ok: boolean }>>`
        SELECT e4_version_content_hash(${proof.id}) = "contentHash" AS ok
        FROM "AttendanceSettlementVersion" WHERE id=${submitted.settlementVersionId}
      `;
      expect(verified.ok).toBe(true);
    },
    120_000,
  );

  it('treats a manually confirmed training zero as distinct from no action', async () => {
    const source = await createE4Source(f, {
      manualRecognition: { serviceHours: 0, points: 0 },
      timeDefinition: {
        defaultCategory: 'training',
        roleMappings: [],
        allowSplit: true,
        specialIntervals: {
          preparation: { mode: 'exclude' },
          duty: { mode: 'exclude' },
          travel: { mode: 'exclude' },
        },
        rounding: { mode: 'floor', quantumSeconds: 60 },
        evidence: { requiredSources: [], requireManualRecognition: false },
        manualAdjustment: { enabled: true, reasonRequired: true, evidenceRequired: false },
      },
      definition: {
        defaultResult: { recognizedPoints: '1.00', explanationCode: 'training_fixed' },
        roleRules: [],
      },
    });

    const submitted = await submitE4Time(f, source, await prepareE4Time(f, source));
    const { batchId } = await postE4Ledger(f, submitted);
    const trainingResult = await f.db.participantSettlementResultRevision.findFirstOrThrow({
      where: { settlementVersionId: submitted.settlementVersionId },
    });
    expect(trainingResult.calculatedContributionPoints.toFixed(2)).toBe('1.00');
    expect(trainingResult.recognizedContributionPoints.toFixed(2)).toBe('0.00');

    const award = await f.db.participationLedgerEntry.findFirstOrThrow({
      where: { postingBatchId: batchId, entryTypeCode: 'contribution_credit' },
    });
    expect(award.creditedPointsDelta.toFixed(2)).toBe('0.00');
  }, 120_000);

  it('corrects one participant only, preserving both reviewed amounts, independent daily caps and replay', async () => {
    const other = await f.db.member.create({
      data: {
        memberNo: f.key('other'),
        ...memberIdentityData('独立核分对照'),
        gradeCode: 'level-3',
      },
    });
    const source = await createE4Source(f, {
      startsAt: new Date('2020-03-13T01:00:00Z'),
      endsAt: new Date('2020-03-13T02:00:00Z'),
      additionalSession: {
        startsAt: new Date('2020-03-13T03:00:00Z'),
        endsAt: new Date('2020-03-13T04:00:00Z'),
        memberId: other.id,
      },
      manualRecognition: { serviceHours: 1, points: 4.25 },
    });
    const identityId = source.identity.id;
    const otherId = source.additional!.identityId!;
    const owner = e4Actor(f.creator, true);
    const reviewer = e4Actor(f.finalReviewer);
    await f.app.get(SettlementDraftService).updateItem({
      activityId: source.activityId,
      participationIdentityId: otherId,
      expectedDraftVersion: source.expectation.expectedDraftVersion,
      resultCode: 'present',
      recognizedServiceHours: 1,
      recognizedContributionPoints: 1.75,
      reason: '按另一人的实际分工核定',
    });
    const submitted = await submitE4Time(f, source, await prepareE4Time(f, source));
    await postE4Ledger(f, submitted);
    const correction = f.app.get(CorrectionApplicationService);
    const request = await correction.submit(
      {
        activityId: source.activityId,
        participationIdentityId: identityId,
        requestTypeCode: 'result',
        requestedChangeJson: {
          schemaVersion: 1,
          results: [
            {
              participationIdentityId: identityId,
              resultCode: 'present',
              lateFlag: true,
              earlyLeaveFlag: false,
              recognizedServiceHours: '1.00',
              recognizedContributionPoints: '4.25',
              adjustmentReason: '只更正迟到标记',
            },
          ],
          segments: [],
        },
        reason: '个人标记更正',
        operationKey: f.key('correction'),
        requestHash: 'e'.repeat(64),
      },
      owner,
      E4_META,
    );
    const correctionRequestId = request.correctionRequestId;
    await correction.review({ correctionRequestId, actionCode: 'approve' }, reviewer, E4_META);
    const command = {
      correctionRequestId,
      operationKey: f.key('apply'),
      requestHash: 'f'.repeat(64),
    };
    const proposal = await correction.prepare(command, reviewer, E4_META);
    expect((await correction.commit(command, reviewer, E4_META)).replayed).toBe(false);
    expect((await correction.commit(command, reviewer, E4_META)).replayed).toBe(true);
    for (const [id, memberId, amount, net, late] of [
      [identityId, source.identity.memberId, '4.25', '3.00', true],
      [otherId, other.id, '1.75', '1.75', false],
    ] as const) {
      const result = await f.db.participantSettlementResultRevision.findFirstOrThrow({
        where: {
          settlementVersionId: proposal.newSettlementVersionId,
          participationIdentityId: id,
        },
      });
      expect(result.lateFlag).toBe(late);
      expect(result.calculatedContributionPoints.toFixed(2)).toBe('1.00');
      expect(result.recognizedContributionPoints.toFixed(2)).toBe(amount);
      const rows = await f.db.participationLedgerEntry.findMany({
        where: {
          postingBatchId: proposal.newPostingBatchId,
          memberId,
          entryTypeCode: { in: ['contribution_reversal', 'contribution_credit'] },
        },
        orderBy: { entryTypeCode: 'asc' },
      });
      expect(rows.map((row) => row.recognizedPointsDelta.toFixed(2))).toEqual([
        amount,
        '-' + amount,
      ]);
      expect(rows.map((row) => row.creditedPointsDelta.toFixed(2))).toEqual([net, '-' + net]);
      const day = await f.db.memberContributionDayState.findFirstOrThrow({ where: { memberId } });
      expect(day.committedCreditedPoints.toFixed(2)).toBe(net);
    }
  }, 120_000);
});
