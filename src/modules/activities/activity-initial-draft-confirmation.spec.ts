import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { ActivityPublishProposalV2Service } from './activity-publish-proposal-v2.service';
import { SubmitAppInitialActivityPublishReviewDto } from './activity-publish-review.dto';
import { hasCompleteDraftImages } from './activity-initial-draft-confirmation.service';
import type { AppManagedActivityProjectionDto } from './dto/app/app-managed-activity.dto';

const actor = { id: 'user', memberId: 'member' } as CurrentUserPayload;

function fixture() {
  const service = Object.create(
    ActivityPublishProposalV2Service.prototype,
  ) as ActivityPublishProposalV2Service;
  const common = {
    activity: { title: '原稿', organizationId: 'dept', content: { body: '正文' } },
    sessions: [
      { sessionId: 's', name: '第一场', positions: [{ positionId: 'p', name: '第一岗' }] },
    ],
    selectedTemplateVersionId: 'selected',
    templateVersionId: 'template',
    resolvedConfig: { capacity: 10 },
    registrationForm: { definition: { fields: [{ title: '原题' }] }, schemaHash: 'schema' },
    qualificationRuleSets: { ruleSets: [{ codes: ['grade'] }] },
    activityPlaces: [{ roleCode: 'primary' }],
  };
  const metric = {
    metricRequirementCode: 'not_required',
    metricSetPointer: null,
    metricSelectionRevision: 1,
  };
  const state = {
    ...common,
    workflowRevision: 1,
    metricSelection: metric,
    timePolicySelection: null,
    contributionPolicySelection: null,
  };
  const frozen = {
    ...common,
    ...metric,
    schemaVersion: 7,
    baseWorkflowRevision: 1,
    timePolicyPointers: null,
    contributionPolicyPointers: null,
  };
  const extra = {
    coverAttachmentId: 'cover',
    galleryAttachmentIds: ['first', 'second'],
    coverImageKey: 'key',
    galleryImageKeys: ['k1', 'k2'],
    qualificationRuleSets: [{ id: 'rule', version: 1 }],
    registrationFormVersions: [{ version: 1, id: 'form' }],
    publishReviews: [],
  };
  const tx = {
    activity: { findUniqueOrThrow: jest.fn().mockImplementation(() => Promise.resolve(extra)) },
  } as unknown as Prisma.TransactionClient;
  Object.assign(service, { currentState: jest.fn().mockResolvedValue(state) });
  return {
    state,
    extra,
    frozen,
    read: async () => (await service.initialDraftForConfirmation(tx, 'activity', actor)).hash,
    submit: (snapshot: unknown = frozen, who = actor) =>
      service.initialDraftHash(tx, 'activity', who, snapshot as never),
  };
}

it('binds the final proposal and stable image references, independent of signed URLs', async () => {
  const { read, submit, extra, frozen } = fixture();
  const original = await read();
  expect(await submit()).toBe(original);
  for (const change of [
    { activity: { ...frozen.activity, title: '另端' } },
    { activity: { ...frozen.activity, organizationId: 'other' } },
    { sessions: [] },
    { sessions: [{ ...frozen.sessions[0], positions: [{ positionId: 'p', name: '另岗' }] }] },
    { registrationForm: null },
    {
      registrationForm: { ...frozen.registrationForm, definition: { fields: [{ title: '另题' }] } },
    },
    { qualificationRuleSets: { ruleSets: [] } },
    { metricSelectionRevision: 2 },
    { templateVersionId: 'other' },
    { selectedTemplateVersionId: null },
    { resolvedConfig: { capacity: 11 } },
    { activityPlaces: [] },
  ])
    expect(await submit({ ...frozen, ...change })).not.toBe(original);
  expect(await submit(frozen, { ...actor, memberId: 'other' })).not.toBe(original);
  expect(await submit(frozen, { ...actor, id: 'other' })).not.toBe(original);
  Object.assign(extra, {
    coverImageUrl: 'signed-new',
    galleryImageUrls: ['a', 'b'],
    updatedAt: new Date(),
  });
  expect(await submit()).toBe(original);
  extra.galleryAttachmentIds.reverse();
  expect(await submit()).not.toBe(original);
  extra.galleryAttachmentIds.reverse();
  extra.coverAttachmentId = 'another';
  expect(await submit()).not.toBe(original);
  extra.coverAttachmentId = 'cover';
  extra.qualificationRuleSets[0].version++;
  expect(await submit()).not.toBe(original);
  extra.qualificationRuleSets[0].version--;
  extra.registrationFormVersions[0].version++;
  expect(await submit()).not.toBe(original);
});

it.each([8, 9])(
  'V%i matches the selected revision and detects a changed policy',
  async (version) => {
    const { read, submit, state, frozen } = fixture();
    const selection = { items: [{ id: 'source' }] };
    const stored = { revision: 2, selectionJson: selection };
    const pointers = { selectionRevision: 2, selection };
    Object.assign(state, {
      timePolicySelection: stored,
      contributionPolicySelection: version === 9 ? stored : null,
    });
    const proposal = {
      ...frozen,
      schemaVersion: version,
      timePolicyPointers: pointers,
      contributionPolicyPointers: version === 9 ? pointers : null,
    };
    expect(await submit(proposal)).toBe(await read());
    const field = version === 9 ? 'contributionPolicyPointers' : 'timePolicyPointers';
    expect(await submit({ ...proposal, [field]: { ...pointers, selectionRevision: 3 } })).not.toBe(
      await read(),
    );
  },
);

it('never pairs a partial signed gallery or missing markdown image with a condition', () => {
  const { extra } = fixture();
  const displayed = {
    coverImageUrl: 'signed',
    galleryImageUrls: ['one', 'two'],
    content: { body: '![图](attachment:abc123)' },
    contentImageUrls: { abc123: 'image' },
  } as unknown as AppManagedActivityProjectionDto;
  expect(hasCompleteDraftImages(extra, displayed)).toBe(true);
  expect(hasCompleteDraftImages(extra, { ...displayed, coverImageUrl: null })).toBe(false);
  expect(hasCompleteDraftImages(extra, { ...displayed, galleryImageUrls: ['one'] })).toBe(false);
  expect(hasCompleteDraftImages(extra, { ...displayed, contentImageUrls: {} })).toBe(false);
});

it.each([null, '', 'abc', 'F'.repeat(64), 42])(
  'rejects malformed explicit condition %p without downgrading',
  async (value) => {
    const request = { operationKey: 'op-checked', confirmation: true };
    const errors = (input: unknown) =>
      validate(plainToInstance(SubmitAppInitialActivityPublishReviewDto, input));
    expect(await errors(request)).toHaveLength(0);
    expect(await errors({ ...request, expectedInitialDraftHash: 'f'.repeat(64) })).toHaveLength(0);
    expect(await errors({ ...request, expectedInitialDraftHash: value })).toHaveLength(1);
  },
);
