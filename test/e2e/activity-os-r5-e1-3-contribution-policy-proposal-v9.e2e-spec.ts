import request from 'supertest';

import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { expectBizError } from '../helpers/biz-code.assert';

import {
  closeE13Fixture,
  createE13ActivePolicy,
  createE13Draft,
  createE13Fixture,
  E13_ADMIN,
  explicitContributionPolicyChange,
  selectE13MetricNotRequired,
  type E13Fixture,
} from '../helpers/activity-contribution-policy.fixture';
import { httpServer } from '../helpers/http-server';

describe('E1-3 V9 publish-review contribution-policy freezing', () => {
  let fixture: E13Fixture;
  const previousResponsibilityWorkflow = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    fixture = await createE13Fixture();
  });

  afterAll(async () => {
    await closeE13Fixture(fixture);
    if (previousResponsibilityWorkflow === undefined) {
      delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
    } else {
      process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = previousResponsibilityWorkflow;
    }
  });

  function selectRoot(
    activityId: string,
    expectedRevision: number,
    pointer: Awaited<ReturnType<typeof createE13ActivePolicy>>,
  ) {
    return request(httpServer(fixture.app))
      .patch(`/api/app/v1/my/managed-activities/${activityId}/contribution-policy-selection`)
      .set('Authorization', fixture.creator.auth)
      .send({
        operationKey: fixture.key('select_contribution_policy'),
        expectedRevision,
        changes: [
          explicitContributionPolicyChange(pointer, {
            layerCode: 'activity',
            sessionId: null,
            positionId: null,
          }),
        ],
      });
  }

  function approve(reviewId: string, auth = fixture.reviewer.auth) {
    return request(httpServer(fixture.app))
      .post(`${E13_ADMIN}/activity-publish-reviews/${reviewId}/approve`)
      .set('Authorization', auth)
      .send({ requiresInsuranceConfirmed: true, operationKey: fixture.key('approve_v9') });
  }

  it('freezes the selected revision on initial approval, then atomically advances it through a V9 change review', async () => {
    const draft = await createE13Draft(fixture, { withPosition: true });
    const initialPointer = await createE13ActivePolicy(fixture);
    const changedPointer = await createE13ActivePolicy(fixture);
    await selectE13MetricNotRequired(fixture, draft.activityId);

    const selected = await selectRoot(draft.activityId, 0, initialPointer).expect(200);
    expect(selected.body.data).toMatchObject({ revision: 1, activityId: draft.activityId });

    const initial = await request(httpServer(fixture.app))
      .post(`/api/app/v1/my/managed-activities/${draft.activityId}/publish-reviews`)
      .set('Authorization', fixture.creator.auth)
      .send({ operationKey: fixture.key('initial_v9'), confirmation: true })
      .expect(200);
    expect(initial.body.data.snapshot).toMatchObject({
      schemaVersion: 9,
      contributionPolicySelectionExplicit: true,
      contributionPolicyPointers: {
        schemaVersion: 1,
        selectionRevision: 1,
        proposalSelectionHash: selected.body.data.selectionHash,
      },
      base: {
        contributionPolicyPointers: {
          schemaVersion: 1,
          selectionRevision: 1,
          proposalSelectionHash: selected.body.data.selectionHash,
        },
      },
    });
    await approve(initial.body.data.id as string).expect(200);
    const afterInitial = await fixture.db.activity.findUniqueOrThrow({
      where: { id: draft.activityId },
      select: {
        statusCode: true,
        contributionPolicySelectionRevision: true,
        currentContributionPolicySelectionRevisionId: true,
        ruleSnapshots: {
          orderBy: { workflowRevision: 'asc' },
          select: { workflowRevision: true, contributionPolicySelectionRevisionId: true },
        },
      },
    });
    expect(afterInitial.statusCode).toBe('published');
    expect(afterInitial.contributionPolicySelectionRevision).toBe(1);
    expect(afterInitial.ruleSnapshots).toEqual([
      {
        workflowRevision: 1,
        contributionPolicySelectionRevisionId: selected.body.data.selectionRevisionId,
      },
    ]);

    const changePayload = {
      operationKey: fixture.key('change_v9'),
      confirmation: true,
      activityPatch: { title: 'E1-3 V9 冻结后变更' },
      sessions: { create: [], update: [], cancel: [] },
      positions: { create: [], update: [], cancel: [] },
      expectedContributionPolicySelectionRevision: 1,
      contributionPolicySelectionChanges: [
        {
          scope: { layerCode: 'activity' },
          selection: { mode: 'explicit', pointer: changedPointer },
        },
      ],
    };
    const change = await request(httpServer(fixture.app))
      .post(`/api/app/v1/my/managed-activities/${draft.activityId}/change-reviews`)
      .set('Authorization', fixture.creator.auth)
      .send(changePayload)
      .expect(200);
    expect(change.body.data.snapshot).toMatchObject({
      schemaVersion: 9,
      contributionPolicySelectionExplicit: true,
      contributionPolicyPointers: { selectionRevision: 2 },
      base: { contributionPolicyPointers: { selectionRevision: 1 } },
    });

    const detail = await request(httpServer(fixture.app))
      .get(`${E13_ADMIN}/activity-publish-reviews/${change.body.data.id as string}`)
      .set('Authorization', fixture.reviewer.auth)
      .expect(200);
    expect(detail.body.data.changeDiff).toMatchObject({
      kind: 'proposal-v9',
      activityFields: ['title'],
    });
    const safeDiff = JSON.stringify(detail.body.data.changeDiff);
    expect(safeDiff).not.toContain(initialPointer.definitionHash);
    expect(safeDiff).not.toContain(changedPointer.definitionHash);
    expect(safeDiff).not.toContain(initialPointer.policyId);
    expect(safeDiff).not.toContain(changedPointer.policyId);

    const changeApproval = await approve(change.body.data.id as string);
    if (changeApproval.status !== 200) {
      throw new Error(
        `E1-3 change approval failed: status=${changeApproval.status} code=${String(changeApproval.body?.code)}`,
      );
    }
    const completed = await fixture.db.activity.findUniqueOrThrow({
      where: { id: draft.activityId },
      select: {
        contributionPolicySelectionRevision: true,
        currentContributionPolicySelectionRevisionId: true,
        contributionPolicySelectionRevisions: {
          orderBy: { revision: 'asc' },
          select: { id: true, revision: true, originCode: true, publishReviewId: true },
        },
        ruleSnapshots: {
          orderBy: { workflowRevision: 'asc' },
          select: { workflowRevision: true, contributionPolicySelectionRevisionId: true },
        },
      },
    });
    expect(completed.contributionPolicySelectionRevision).toBe(2);
    expect(completed.contributionPolicySelectionRevisions).toHaveLength(2);
    expect(completed.contributionPolicySelectionRevisions).toMatchObject([
      { revision: 1, originCode: 'select', publishReviewId: null },
      {
        revision: 2,
        originCode: 'publish_review',
        publishReviewId: change.body.data.id as string,
      },
    ]);
    expect(completed.currentContributionPolicySelectionRevisionId).toBe(
      completed.contributionPolicySelectionRevisions[1].id,
    );
    expect(completed.ruleSnapshots).toEqual([
      {
        workflowRevision: 1,
        contributionPolicySelectionRevisionId: selected.body.data.selectionRevisionId,
      },
      {
        workflowRevision: 2,
        contributionPolicySelectionRevisionId: completed.contributionPolicySelectionRevisions[1].id,
      },
    ]);
    expect(
      await fixture.db.auditLog.count({
        where: { resourceId: draft.activityId, event: 'activity.contribution-policy.selection' },
      }),
    ).toBe(2);
  });

  it('approves the first explicit contribution policy of a published activity with an empty frozen baseline', async () => {
    const draft = await createE13Draft(fixture, { withPosition: true });
    const policy = await createE13ActivePolicy(fixture);
    await selectE13MetricNotRequired(fixture, draft.activityId);
    const initial = await request(httpServer(fixture.app))
      .post(`/api/app/v1/my/managed-activities/${draft.activityId}/publish-reviews`)
      .set('Authorization', fixture.creator.auth)
      .send({ operationKey: fixture.key('initial_without_contribution'), confirmation: true })
      .expect(200);
    expect(initial.body.data.snapshot).toMatchObject({
      schemaVersion: 7,
      contributionPolicyPointers: null,
    });
    await approve(initial.body.data.id as string).expect(200);

    expectBizError(
      await selectRoot(draft.activityId, 0, policy),
      BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_REFERENCE_UNAVAILABLE,
    );

    const propose = (expectedContributionPolicySelectionRevision: number) =>
      request(httpServer(fixture.app))
        .post(`/api/app/v1/my/managed-activities/${draft.activityId}/change-reviews`)
        .set('Authorization', fixture.creator.auth)
        .send({
          operationKey: fixture.key('first_contribution_v9'),
          confirmation: true,
          activityPatch: {},
          sessions: { create: [], update: [], cancel: [] },
          positions: { create: [], update: [], cancel: [] },
          expectedContributionPolicySelectionRevision,
          contributionPolicySelectionChanges: [
            {
              scope: { layerCode: 'activity' },
              selection: { mode: 'explicit', pointer: policy },
            },
          ],
        });

    expectBizError(await propose(1), BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_STALE);
    const latestBefore = () =>
      fixture.db.activity.findUniqueOrThrow({
        where: { id: draft.activityId },
        select: {
          contributionPolicySelectionRevision: true,
          currentContributionPolicySelectionRevisionId: true,
        },
      });
    await expect(latestBefore()).resolves.toEqual({
      contributionPolicySelectionRevision: 0,
      currentContributionPolicySelectionRevisionId: null,
    });

    const change = await propose(0).expect(200);
    const reviewId = change.body.data.id as string;
    expect(change.body.data.snapshot).toMatchObject({
      schemaVersion: 9,
      contributionPolicySelectionExplicit: true,
      base: { contributionPolicyPointers: null },
      contributionPolicyPointers: {
        selectionRevision: 1,
        resolved: expect.arrayContaining([expect.objectContaining({ pointer: policy })]),
      },
    });
    expectBizError(
      await approve(reviewId, fixture.creator.auth),
      BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
    );
    await expect(latestBefore()).resolves.toEqual({
      contributionPolicySelectionRevision: 0,
      currentContributionPolicySelectionRevisionId: null,
    });
    const approval = await approve(reviewId);
    if (approval.status !== 200) {
      throw new Error(
        `First published contribution policy approval failed: status=${approval.status} code=${String(approval.body?.code)}`,
      );
    }
    expect(approval.body.data).toMatchObject({
      id: reviewId,
      status: 'approved',
      reviewedByUserId: fixture.reviewer.id,
    });

    const selected = await fixture.db.activityContributionPolicySelectionRevision.findFirstOrThrow({
      where: { activityId: draft.activityId, revision: 1 },
      select: { id: true, originCode: true, publishReviewId: true, selectionHash: true },
    });
    expect(selected).toMatchObject({
      originCode: 'publish_review',
      publishReviewId: reviewId,
      selectionHash: change.body.data.snapshot.contributionPolicyPointers.proposalSelectionHash,
    });
    await expect(latestBefore()).resolves.toEqual({
      contributionPolicySelectionRevision: 1,
      currentContributionPolicySelectionRevisionId: selected.id,
    });
    await expect(
      fixture.db.activityRuleSnapshot.findMany({
        where: { activityId: draft.activityId },
        orderBy: { workflowRevision: 'asc' },
        select: { workflowRevision: true, contributionPolicySelectionRevisionId: true },
      }),
    ).resolves.toEqual([
      { workflowRevision: 1, contributionPolicySelectionRevisionId: null },
      { workflowRevision: 2, contributionPolicySelectionRevisionId: selected.id },
    ]);
  });
});
