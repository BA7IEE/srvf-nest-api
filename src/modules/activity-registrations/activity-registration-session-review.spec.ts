import {
  reviewBudget,
  sessionReviewKey,
  sessionDecision,
  registrationStatusAfterReview,
  type SessionReviewCommand,
} from './activity-registration-session-review';
import { BizException } from '../../common/exceptions/biz.exception';

const input: SessionReviewCommand = {
  activityId: 'activity',
  registrationId: 'head',
  sessionId: 'pm',
  participationIdentityId: 'identity',
  expectedIdentityRevision: 2,
  operationKey: 'original-key',
  action: 'approve',
};
const actor = 'reviewer';
const key = sessionReviewKey(input, actor);
const row = {
  identityId: 'identity',
  revision: 3,
  ...key,
  reviewedByUserId: actor,
  reviewedAt: new Date(1234),
  statusCode: 'pass',
  sourceCode: 'admin',
  allocationBatchId: null,
  identity: { registrationId: 'head', sessionId: 'pm' },
};

it('逐场审核不占用原键，回放只读决定修订，不拼接当前头或其他场次', () => {
  expect(key.requestKey.length).toBeGreaterThan(128);
  expect(key.requestKey).not.toContain(input.operationKey);
  expect(sessionDecision(input, actor, [])).toBeNull();
  expect(sessionDecision(input, actor, [row])).toEqual({
    registrationId: 'head',
    sessionId: 'pm',
    participationIdentityId: 'identity',
    identityRevision: 3,
    statusCode: 'pass',
    reviewedAt: row.reviewedAt,
  });
  expect(() => sessionDecision(input, actor, [row, row])).toThrow(BizException);
  expect(() => sessionDecision(input, 'other', [row])).toThrow(BizException);
});
it.each([
  { action: 'reject' as const },
  { sessionId: 'evening' },
  { expectedIdentityRevision: 4 },
  { reviewNote: '改变' },
  { registrationId: 'another' },
  { participationIdentityId: 'other' },
])('同键不可改目标或审核内容 %j', (change) => {
  expect(sessionReviewKey({ ...input, ...change }, actor).requestKey).toBe(key.requestKey);
  expect(() => sessionDecision({ ...input, ...change }, actor, [row])).toThrow(BizException);
});
it.each(['pass', 'attended', 'settled'])('前场 %s 不被其他场次覆盖', (prior) => {
  expect(registrationStatusAfterReview([prior, 'pending', 'rejected'])).toBe('pass');
});

it('先保护有位的原队，活动人数跨场去重，无位者不挡可用岗位', () => {
  const one = { id: 'one', memberId: 'a', sessionId: 'am', positionId: 'x' };
  const two = { ...one, id: 'two', sessionId: 'pm', positionId: null };
  const buckets = [
    { scopeTypeCode: 'activity_person', scopeId: 'a', capacity: 1, occupied: 0 },
    { scopeTypeCode: 'session_participation', scopeId: 'am', capacity: 2, occupied: 0 },
    { scopeTypeCode: 'session_participation', scopeId: 'pm', capacity: 1, occupied: 0 },
    { scopeTypeCode: 'position_participation', scopeId: 'x', capacity: 1, occupied: 0 },
  ];
  const allowed = reviewBudget(
    'a',
    [{ ...one, id: 'missing', positionId: 'gone', memberId: 'b' }, one, two],
    buckets,
    [],
  );
  expect(allowed(one)).toBe(true);
  expect(allowed(two)).toBe(true);
  expect(allowed({ ...one, id: 'later', memberId: 'b', positionId: null })).toBe(false);
  expect(allowed({ ...one, id: 'other', positionId: 'x' })).toBe(false);
  expect(buckets.every((b) => b.occupied === 0)).toBe(true);
});
