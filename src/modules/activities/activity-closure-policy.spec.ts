import { ActivityClosurePolicy, type ActivityClosureInput } from './activity-closure-policy';

describe('ActivityClosurePolicy', () => {
  const now = new Date('2026-07-24T08:00:00.000Z');
  const base: ActivityClosureInput = {
    statusCode: 'published',
    endAt: new Date('2026-07-24T07:00:00.000Z'),
    currentClosureRevision: null,
    latestPublishReviewStatus: null,
  };
  const policy = new ActivityClosurePolicy();

  it.each([
    ['draft', { statusCode: 'draft' }, { status: 'draft', nextAction: '提交发布审核' }],
    [
      'publish review pending',
      { statusCode: 'draft', latestPublishReviewStatus: 'pending' },
      { status: 'publish-review-pending', nextAction: '等待发布审核' },
    ],
    [
      'an ended or completed activity is not closed without settlement',
      { statusCode: 'completed' },
      { status: 'published', nextAction: '处理活动结算' },
    ],
    [
      'early termination needs settlement before the original end, even during check-out grace',
      { statusCode: 'terminated', endAt: new Date('2026-07-24T10:00:00.000Z') },
      { status: 'published', nextAction: '处理活动结算' },
    ],
    [
      'a closed terminated activity has no outstanding settlement',
      { statusCode: 'terminated', currentClosureRevision: 1 },
      { status: 'closed', nextAction: null },
    ],
    [
      'reaching the exact end does not move the normal settlement boundary forward',
      { endAt: now },
      { status: 'published', nextAction: null },
    ],
    [
      'a future activity has no settlement action',
      { endAt: new Date('2026-07-24T10:00:00.000Z') },
      { status: 'published', nextAction: null },
    ],
    [
      'only an effective closure revision closes the activity',
      { currentClosureRevision: 1 },
      { status: 'closed', nextAction: null },
    ],
    [
      'cancelled remains terminal',
      { statusCode: 'cancelled', currentClosureRevision: 1 },
      { status: 'cancelled', nextAction: null },
    ],
    [
      'archived remains terminal',
      { statusCode: 'archived', currentClosureRevision: 1 },
      { status: 'archived', nextAction: null },
    ],
  ] as const)('%s', (_label, patch, expected) => {
    expect(policy.decide({ ...base, ...patch }, now)).toEqual(expected);
  });
});
