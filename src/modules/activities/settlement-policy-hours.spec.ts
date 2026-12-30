import { Prisma } from '@prisma/client';
import { ATTENDANCE_MESSAGES, BizCode } from '../../common/exceptions/biz-code.constant';
import { fingerprintTimePolicyVersion } from './activity-time-policy-definition';
import {
  activityTimePolicySelectionHash,
  createActivityTimePolicySelectionDocument,
} from './activity-time-policy-selection';
import { validatePolicySubmissionHours } from './settlement-policy-submission-hours';
import { readPolicyHours } from './settlement-policy-hours';
import { validateManualHoursEvidence } from './settlement-hours-evidence-query';

const at = (h: number) => new Date(Date.UTC(2026, 11, 30, h - 8));
function person(id: string, positionId = 'ordinary') {
  return {
    id,
    memberId: id,
    sessionId: 'session',
    session: { startAt: at(19), endAt: at(26), lateGraceMinutes: 0, earlyLeaveThresholdMinutes: 0 },
    punchEvents: [21, 26].map((h, i) => ({
      id: id + i,
      sessionId: 'session',
      positionId,
      memberId: id,
      occurredAt: at(h),
      receivedAt: at(h),
      sourceCode: 'proxy',
      eventTypeCode: i ? 'check_out' : 'check_in',
      supersedesEventId: null,
      eventKey: id + i,
      reason: '现场',
    })),
  };
}
function row(id: string, hours = 5, resultCode = 'present') {
  return {
    participationIdentityId: id,
    resultCode,
    recognizedServiceHours: hours,
    recognizedContributionPoints: 0,
  };
}
function setup(people: ReturnType<typeof person>[], manual = false) {
  const spec = {
    schemaVersion: 1,
    evaluatorVersion: 1,
    effectiveFrom: '2020-01-01T00:00:00.000Z',
    effectiveUntil: null,
    definition: {
      defaultCategory: 'volunteer_service',
      roleMappings: [{ attendanceRoleCode: 'coach', category: 'training' }],
      allowSplit: true,
      specialIntervals: {
        preparation: { mode: 'exclude' },
        duty: { mode: 'exclude' },
        travel: { mode: 'exclude' },
      },
      rounding: { mode: 'floor', quantumSeconds: 60 },
      evidence: { requiredSources: [], requireManualRecognition: manual },
      manualAdjustment: { enabled: true, reasonRequired: true, evidenceRequired: false },
    },
  };
  const { definitionHash } = fingerprintTimePolicyVersion(spec);
  const pointer = { policyId: 'policy', versionId: 'version', definitionHash };
  const selectionJson = createActivityTimePolicySelectionDocument([
    {
      scope: { layerCode: 'activity', sessionId: null, positionId: null },
      selection: { mode: 'explicit', pointer },
    },
  ]);
  const snapshot = {
    createdAt: at(10),
    resolvedConfig: {
      sessions: [
        {
          sessionId: 'session',
          positions: [
            { positionId: 'ordinary', attendanceRoleCode: 'member' },
            { positionId: 'course', attendanceRoleCode: 'coach' },
          ],
        },
      ],
    },
    timePolicySelectionRevision: {
      selectionJson,
      selectionHash: activityTimePolicySelectionHash(selectionJson),
    },
  };
  const snapshots = jest.fn().mockResolvedValue([snapshot]);
  const versions = jest.fn().mockResolvedValue([
    {
      ...spec,
      id: 'version',
      policyId: 'policy',
      statusCode: 'active',
      definitionHash,
      definitionJson: spec.definition,
      effectiveFrom: new Date(spec.effectiveFrom),
    },
  ]);
  const identities = jest.fn().mockResolvedValue(people);
  const buckets = jest.fn().mockResolvedValue([
    {
      participationIdentityId: 'a',
      categoryCode: 'training',
      rawRecognizedMilliseconds: 18000000n,
    },
  ]);
  const tx = {
    activityRuleSnapshot: { findMany: snapshots },
    timePolicyVersion: { findMany: versions },
    activityParticipationIdentity: { findMany: identities },
    participantSettlementTimeBucket: { findMany: buckets },
  } as unknown as Prisma.TransactionClient;
  const submit = (...rows: ReturnType<typeof row>[]) =>
    validatePolicySubmissionHours(tx, 'activity', 'prepared', rows);
  return { snapshots, versions, identities, buckets, submit, tx, snapshot };
}
describe('分类核对签到时的岗位和到离', () => {
  it.each([0, 4, 8])('跨夜 5 小时，第二人旧稿报 %s 拒绝', async (h) => {
    const { submit } = setup([person('a'), person('b')]);
    await expect(submit(row('a'), row('b', h))).rejects.toMatchObject({
      biz: { code: BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN.code },
    });
  });
  it.each(['leave', 'absent'])('有效段不可改成 %s，未签退也不算缺席', async (result) => {
    const p = person('a'),
      { submit } = setup([p]);
    await expect(submit(row('a', 0, result))).rejects.toMatchObject({
      biz: ATTENDANCE_MESSAGES.correctPunch,
    });
    p.punchEvents.pop();
    await expect(submit(row('a', 0, result))).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_SUBMIT_OPEN_SEGMENT,
    });
  });
  it('纯训练可回传实到或志愿值，保存一致，送审只收志愿零且全段须有凭证', async () => {
    const { tx, submit, buckets } = setup([person('a', 'course')]);
    const policy = await readPolicyHours(tx, 'activity');
    for (const h of [0, 5]) {
      const facts = await validateManualHoursEvidence(tx, 'activity', [row('a', h)], {
        policy,
        requireServiceDay: true,
      });
      expect(facts.get('a')?.effectiveHours.toNumber()).toBe(0);
      expect(facts.get('a')?.segments[0].serviceHours).toBe(5);
    }
    await submit(row('a', 0));
    await expect(submit(row('a'))).rejects.toMatchObject({ biz: ATTENDANCE_MESSAGES.refreshHours });
    buckets.mockResolvedValueOnce([
      { participationIdentityId: 'a', categoryCode: 'training', rawRecognizedMilliseconds: 1n },
    ]);
    await expect(submit(row('a', 0))).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_TIME_SETTLEMENT_STALE,
    });
  });
  it('来自其他成员、过期、或失效的后版不能用旧版证实训练', async () => {
    const p = person('a', 'course'),
      { submit, snapshots, snapshot } = setup([p]);
    p.punchEvents[0].memberId = 'b';
    await expect(submit(row('a', 0))).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY,
    });
    p.punchEvents[0].memberId = 'a';
    snapshots
      .mockResolvedValueOnce([{ ...snapshot, createdAt: at(22) }])
      .mockResolvedValueOnce([{ ...snapshot, timePolicySelectionRevision: null }, snapshot]);
    for (let i = 0; i < 2; i++)
      await expect(submit(row('a', 0))).rejects.toMatchObject({
        biz: BizCode.ACTIVITY_TIME_SETTLEMENT_SOURCE_NOT_READY,
      });
  });
  it('人工划分或混合岗不提前推定整段训练', async () => {
    const p = person('a', 'course');
    const manual = setup([p], true);
    await manual.submit(row('a'));
    await expect(manual.submit(row('a', 0))).rejects.toMatchObject({
      biz: ATTENDANCE_MESSAGES.refreshHours,
    });
    const { tx } = setup([p]);
    const resolve = await readPolicyHours(tx, 'activity');
    const other = person('b').punchEvents[0];
    const facts = await validateManualHoursEvidence(tx, 'activity', [row('a')]);
    const [first] = facts.get('a')!.segments;
    expect(
      resolve(
        p,
        [...p.punchEvents, { ...other, memberId: p.id }],
        [
          { ...first, checkOutAt: at(23) },
          { ...first, checkInAt: at(24), sourceCheckInEventId: other.id },
        ],
      ),
    ).toBe(false);
  });
  it('千人共享同一套快照和计时规则，不逐人查库', async () => {
    const people = Array.from({ length: 1000 }, (_, i) => person(String(i)));
    const { submit, identities, snapshots, versions } = setup(people);
    await submit(...people.map((p) => row(p.id)));
    for (const read of [identities, snapshots, versions]) expect(read).toHaveBeenCalledTimes(1);
  });
});
