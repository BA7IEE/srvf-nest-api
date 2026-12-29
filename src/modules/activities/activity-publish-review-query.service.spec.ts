import {
  ActivityPublishReviewPresenter,
  type ActivityPublishReviewViewRow,
} from './activity-publish-review-presenter';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { ActivityTypeReferenceQueryService } from '../dictionaries/activity-type-reference-query.service';
import { ActivityPublishReviewQueryService } from './activity-publish-review-query.service';

const user = { id: 'reviewer' } as CurrentUserPayload;
const query = { page: 1, pageSize: 20, includeDescendants: false };

function review(id: string, activityTypeCode?: string) {
  return {
    id,
    activityId: `activity-${id}`,
    snapshot: { activity: { organizationId: 'org', activityTypeCode } },
    activity: {
      activityTypeCode: 'current-type-not-used',
      organizationId: 'org',
      organization: { name: '承办组织' },
    },
    submittedBy: { member: null, nickname: null },
  };
}

function setup() {
  const labels = jest.fn();
  const list = jest.fn<
    Promise<unknown[]>,
    [{ where: { activity: { title?: unknown }; snapshot?: unknown } }]
  >();
  const findUnique = jest.fn();
  const scope = jest.fn().mockResolvedValue({ hasPermission: true, organizationIds: ['org'] });
  const explain = jest.fn().mockResolvedValue({ allow: true, resource: { organizationId: 'org' } });
  const participation = jest.fn().mockResolvedValue([]);
  const service = new ActivityPublishReviewQueryService(
    {
      activityPublishReview: { findMany: list, count: () => 4, findUnique },
      activityParticipationIdentity: { findMany: participation },
      $transaction: (queries: unknown[]) => Promise.all(queries),
    } as never,
    { getVisibleOrganizationScope: scope, explain } as never,
    {
      toDto: (row: ReturnType<typeof review>) => ({ id: row.id, snapshot: row.snapshot }),
    } as never,
    new ActivityTypeReferenceQueryService({ dictItem: { findMany: labels } } as never),
  );
  return { service, labels, list, findUnique, scope, explain, participation };
}

it('resolves authorized frozen types in one query and retains disabled labels without exposing other codes', async () => {
  const { service, labels, list } = setup();
  const rows = [
    review('1', 'competition_exchange'),
    review('2', 'historical_type'),
    review('3', 'not-found'),
    review('4', 'competition_exchange'),
  ];
  list.mockResolvedValue(rows);
  labels.mockResolvedValue([
    { code: 'competition_exchange', label: '赛事比武交流' },
    { code: 'historical_type', label: '停用的历史类型' },
  ]);

  const result = await service.list(query, user);

  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        activity: { organizationId: { in: ['org'] } },
        OR: [
          {
            NOT: { requestType: 'initial', status: { in: ['returned', 'withdrawn', 'cancelled'] } },
          },
          { snapshot: { path: ['activity', 'organizationId'], equals: 'org' } },
        ],
      },
    }),
  );
  expect(labels).toHaveBeenCalledTimes(1);
  expect(labels).toHaveBeenCalledWith({
    where: {
      code: { in: ['competition_exchange', 'historical_type', 'not-found'] },
      deletedAt: null,
      type: { code: 'activity_type', status: 'ACTIVE', deletedAt: null },
    },
    select: { code: true, label: true },
  });
  expect(result.items.map((item) => item.activityTypeDisplayName)).toEqual([
    '赛事比武交流',
    '停用的历史类型',
    null,
    '赛事比武交流',
  ]);
  expect(result.items.map((item) => item.snapshot)).toEqual(rows.map((row) => row.snapshot));
});

it('shows the same authorized frozen type on detail and leaves the snapshot untouched', async () => {
  const { service, labels, findUnique } = setup();
  const row = review('1', 'competition_exchange');
  findUnique.mockResolvedValue(row);
  labels.mockResolvedValue([{ code: 'competition_exchange', label: '赛事比武交流' }]);

  const result = await service.findOne('1', user);

  expect(result.activityTypeDisplayName).toBe('赛事比武交流');
  expect(result.snapshot).toBe(row.snapshot);
  expect(result.snapshot).not.toHaveProperty('activity.activityTypeDisplayName');
});

it('does not query a label if the authorized detail has no frozen activity type', async () => {
  const { service, labels, findUnique } = setup();
  findUnique.mockResolvedValue(review('1'));

  await expect(service.findOne('1', user)).resolves.toMatchObject({
    activityTypeDisplayName: null,
  });
  expect(labels).not.toHaveBeenCalled();
});

it('does not read any dictionary label for a rejected list or detail scope', async () => {
  const { service, labels, list, findUnique, scope, explain, participation } = setup();
  scope.mockResolvedValueOnce({ hasPermission: false });
  explain.mockResolvedValueOnce({ allow: false, reason: 'scope_mismatch' });

  await expect(service.list(query, user)).rejects.toThrow();
  await expect(service.findOne('unauthorized', user)).rejects.toThrow();
  expect(list).not.toHaveBeenCalled();
  expect(findUnique).not.toHaveBeenCalled();
  expect(participation).not.toHaveBeenCalled();
  expect(labels).not.toHaveBeenCalled();
});

it('searches only the submitted title after later edits', async () => {
  const { service, list, labels } = setup();
  list.mockResolvedValue([]);
  labels.mockResolvedValue([]);
  await service.list({ ...query, activityQ: '旧标题' }, user);
  const where = list.mock.calls[0][0].where;
  expect(where.activity.title).toBeUndefined();
  expect(where.snapshot).toMatchObject({ path: ['activity', 'title'], string_contains: '旧标题' });
});

it.each(['returned', 'withdrawn'])(
  'never substitutes new draft metadata for a %s initial review',
  (status) => {
    const snapshot = {
      activity: {
        title: '送审标题',
        organizationId: 'submitted-org',
        coverImageUrl: null,
        galleryImageUrls: null,
      },
    };
    const row = {
      ...review('old'),
      status,
      requestType: 'initial',
      snapshot,
      audienceTagCodes: null,
      audienceOrganizationIds: null,
      activity: {
        title: '后改标题',
        organizationId: 'later-org',
        initiatorMemberId: 'later-member',
        coverImageKey: 'private-key',
      },
    };
    const dto = new ActivityPublishReviewPresenter().toDto(
      row as unknown as ActivityPublishReviewViewRow,
    );
    expect(dto).toMatchObject({
      activityTitle: '送审标题',
      organizationId: 'submitted-org',
      initiatorMemberId: null,
      snapshot,
    });
    expect(JSON.stringify(dto)).not.toMatch(/后改标题|later-org|later-member|private-key/);
  },
);

it('rejects historical detail if only the new organization is in scope', async () => {
  const { service, findUnique, participation } = setup();
  findUnique.mockResolvedValue({
    ...review('old'),
    requestType: 'initial',
    status: 'withdrawn',
    snapshot: { activity: { organizationId: 'outside' } },
  });
  await expect(service.findOne('old', user)).rejects.toThrow();
  expect(participation).not.toHaveBeenCalled();
});
