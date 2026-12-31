import { validateSync } from 'class-validator';
import {
  RegistrationSessionApproveDto,
  ListRegistrationsQueryDto,
} from './activity-registrations.dto';
import {
  AppManagedRegistrationSessionApproveDto,
  AppManagedRegistrationsQueryDto,
} from './dto/app/app-managed-registration.dto';
import {
  reviewBudget,
  sessionReviewOpen,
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
const actor = { id: 'reviewer', memberId: 'first' };
const key = sessionReviewKey(input, actor);
const row = {
  identityId: 'identity',
  revision: 3,
  ...key,
  reviewedByUserId: actor.id,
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
  expect(() => sessionDecision(input, { ...actor, id: 'other' }, [row])).toThrow(BizException);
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

it.each(['another', null])('同账号换绑为 %s 不得读取原回执或当新键执行', (memberId) => {
  const rebound = { ...actor, memberId };
  expect(sessionReviewKey(input, rebound).requestKey).toBe(key.requestKey);
  expect(() => sessionDecision(input, rebound, [row])).toThrow(BizException);
});

it('两端审核备注和查询条件允许省略，显式 null 必须被拒', () => {
  const check = (makeDto: () => object, fields: string[]) => {
    expect(validateSync(makeDto())).toEqual([]);
    for (const field of fields) {
      const invalid = Object.assign(makeDto(), { [field]: null });
      expect(validateSync(invalid).map((e) => e.property)).toEqual([field]);
    }
  };
  for (const Command of [RegistrationSessionApproveDto, AppManagedRegistrationSessionApproveDto]) {
    check(() => Object.assign(new Command(), input), ['reviewNote']);
  }
  check(() => new AppManagedRegistrationsQueryDto(), ['reviewPendingOnly']);
  check(
    () => new ListRegistrationsQueryDto(),
    [
      'reviewPendingOnly',
      'statusCode',
      'q',
      'activityQ',
      'memberQ',
      'activityId',
      'memberId',
      'organizationId',
      'includeDescendants',
      'dateFrom',
      'dateTo',
      'expand',
    ],
  );
});

it('正式身份审拒用同一锁后时刻严格比较两个结束时间，仅保护目标考勤和活动有效封场', () => {
  const at = new Date('2099-01-01T10:00:00.000Z');
  const guard = sessionReviewOpen(at);
  expect(guard.values).toEqual([at, at]);
  expect(guard.sql).toContain('a."endAt" > ?');
  expect(guard.sql).toContain('s."endAt" > ?');
  expect(guard.sql).not.toContain('CURRENT_TIMESTAMP');
  expect(guard.sql).toContain('e."statusCode"=\'active\'');
  expect(guard.sql).toContain('punch."participationIdentityId"=i.id');
  expect(guard.sql).toContain('seg."participationIdentityId"=i.id');
});
