import request from 'supertest';

import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { expectBizError } from '../helpers/biz-code.assert';
import {
  closeE13Fixture,
  createE13ActivePolicy,
  createE13Draft,
  createE13Fixture,
  E13_APP,
  explicitContributionPolicyChange,
  selectE13MetricNotRequired,
  type E13Fixture,
} from '../helpers/activity-contribution-policy.fixture';
import { httpServer } from '../helpers/http-server';

describe('E1-3 three-level contribution-policy selection HTTP', () => {
  let fixture: E13Fixture;
  const workflow = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    fixture = await createE13Fixture();
  });

  afterAll(async () => {
    try {
      await closeE13Fixture(fixture);
    } finally {
      if (workflow === undefined) delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
      else process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = workflow;
    }
  });

  it.each([false, true])(
    'publishes directly after draft position deletion (recreate the same code: %s)',
    async (recreate) => {
      const draft = await createE13Draft(fixture, { withPosition: true });
      if (!draft.positionId) throw new Error('the draft needs an explicit policy position');
      const oldPosition = await fixture.db.activitySessionPosition.findUniqueOrThrow({
        where: { id: draft.positionId },
      });
      const rootPolicy = await createE13ActivePolicy(fixture);
      const removedPolicy = await createE13ActivePolicy(fixture);
      const draftPath = `${E13_APP}/${draft.activityId}`;
      const positionsPath = `${draftPath}/sessions/${draft.sessionId}/positions`;
      await selectE13MetricNotRequired(fixture, draft.activityId);
      await request(httpServer(fixture.app))
        .patch(`${draftPath}/contribution-policy-selection`)
        .set('Authorization', fixture.creator.auth)
        .send({
          operationKey: fixture.key('deleted_position_selection'),
          expectedRevision: 0,
          changes: [
            explicitContributionPolicyChange(rootPolicy, {
              layerCode: 'activity',
              sessionId: null,
              positionId: null,
            }),
            explicitContributionPolicyChange(removedPolicy, {
              layerCode: 'position',
              sessionId: draft.sessionId,
              positionId: oldPosition.id,
            }),
          ],
        })
        .expect(200);
      const version = await fixture.db.activityContributionPolicySelectionRevision.findFirstOrThrow(
        {
          where: { activityId: draft.activityId },
        },
      );
      await request(httpServer(fixture.app))
        .delete(`${positionsPath}/${oldPosition.id}`)
        .set('Authorization', fixture.creator.auth)
        .expect(200);
      let positionId: string | null = null;
      if (recreate) {
        const created = await request(httpServer(fixture.app))
          .post(positionsPath)
          .set('Authorization', fixture.creator.auth)
          .send({
            code: oldPosition.code,
            name: oldPosition.name,
            attendanceRoleCode: oldPosition.attendanceRoleCode,
            capacity: oldPosition.capacity,
          })
          .expect(201);
        positionId = (created.body.data as { positionId: string }).positionId;
        expect(positionId).not.toBe(oldPosition.id);
      }

      const submitted = await request(httpServer(fixture.app))
        .post(`${draftPath}/publish-reviews`)
        .set('Authorization', fixture.creator.auth)
        .send({ operationKey: fixture.key('deleted_position_submit'), confirmation: true });
      expect(submitted.body).toMatchObject({ code: 0 });
      expect(submitted.status).toBe(200);
      const reviewId = (submitted.body.data as { id: string }).id;
      const review = await fixture.db.activityPublishReview.findUniqueOrThrow({
        where: { id: reviewId },
      });
      expect(review.snapshot).toMatchObject({
        schemaVersion: 9,
        contributionPolicyPointers: {
          proposalSelectionHash: version.selectionHash,
          selectionRevision: version.revision,
          resolved: expect.arrayContaining([
            expect.objectContaining({
              scope: expect.objectContaining({ layerCode: 'activity' }),
              pointer: rootPolicy,
              sourceLayerCode: 'activity',
            }),
            ...(positionId === null
              ? []
              : [
                  expect.objectContaining({
                    scope: expect.objectContaining({ positionId }),
                    pointer: rootPolicy,
                    sourceLayerCode: 'activity',
                  }),
                ]),
          ]),
        },
      });
      const references = await request(httpServer(fixture.app))
        .get(`/api/admin/v1/activity-publish-reviews/${reviewId}/referenced-policies`)
        .set('Authorization', fixture.reviewer.auth)
        .expect(200);
      const policies = (
        references.body.data as {
          contributionPolicies: { versionId: string }[];
        }
      ).contributionPolicies;
      expect(policies.map(({ versionId }) => versionId).sort()).toEqual(
        [rootPolicy.versionId, removedPolicy.versionId].sort(),
      );
      const approval = await request(httpServer(fixture.app))
        .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/approve`)
        .set('Authorization', fixture.reviewer.auth)
        .send({
          operationKey: fixture.key('deleted_position_approve'),
          reviewNote: '复核现有活动岗位与有效策略',
          requiresInsuranceConfirmed: true,
        });
      expect(approval.body).toMatchObject({ code: 0 });
      expect(approval.status).toBe(200);
      await expect(
        fixture.db.activity.findUniqueOrThrow({
          where: { id: draft.activityId },
        }),
      ).resolves.toMatchObject({
        statusCode: 'published',
        currentContributionPolicySelectionRevisionId: version.id,
        contributionPolicySelectionRevision: version.revision,
      });
      await expect(
        fixture.db.activityContributionPolicySelectionRevision.findUniqueOrThrow({
          where: { id: version.id },
        }),
      ).resolves.toEqual(version);
      const snapshot = await fixture.db.activityRuleSnapshot.findFirstOrThrow({
        where: { activityId: draft.activityId },
      });
      expect(snapshot.contributionPolicySelectionRevisionId).toBe(version.id);
      const resolution = (
        snapshot.resolvedConfig as {
          contributionPolicyPointers: { resolved: { scope: { positionId: string | null } }[] };
        }
      ).contributionPolicyPointers.resolved;
      expect(resolution.map((item) => item.scope.positionId).sort()).toEqual(
        (positionId === null ? [null] : [null, positionId]).sort(),
      );
    },
  );

  it('requires the manual grant, writes one immutable complete revision, and replays its safe receipt', async () => {
    const draft = await createE13Draft(fixture, { withPosition: true });
    const pointer = await createE13ActivePolicy(fixture);
    if (!draft.positionId) throw new Error('E1-3 fixture did not create a session position');

    const options = await request(httpServer(fixture.app))
      .get(
        `${E13_APP}/contribution-policy-options?organizationId=${fixture.organizationId}&plannedFrom=2099-09-01T08%3A00%3A00.000Z&plannedUntil=2099-09-01T10%3A00%3A00.000Z`,
      )
      .set('Authorization', fixture.creator.auth)
      .expect(200);
    expect(options.body.data.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          policyId: pointer.policyId,
          versionId: pointer.versionId,
          definitionHash: pointer.definitionHash,
        }),
      ]),
    );

    const payload = {
      operationKey: fixture.key('selection_write'),
      expectedRevision: 0,
      changes: [
        explicitContributionPolicyChange(pointer, {
          layerCode: 'activity',
          sessionId: null,
          positionId: null,
        }),
        explicitContributionPolicyChange(pointer, {
          layerCode: 'position',
          sessionId: draft.sessionId,
          positionId: draft.positionId,
        }),
      ],
    };
    const written = await request(httpServer(fixture.app))
      .patch(`${E13_APP}/${draft.activityId}/contribution-policy-selection`)
      .set('Authorization', fixture.creator.auth)
      .send(payload)
      .expect(200);
    expect(written.body.data).toMatchObject({ activityId: draft.activityId, revision: 1 });
    expect(written.body.data).not.toHaveProperty('operationKey');
    expect(written.body.data).not.toHaveProperty('requestHash');

    const replay = await request(httpServer(fixture.app))
      .patch(`${E13_APP}/${draft.activityId}/contribution-policy-selection`)
      .set('Authorization', fixture.creator.auth)
      .send(payload)
      .expect(200);
    expect(replay.body.data).toEqual(written.body.data);

    const read = await request(httpServer(fixture.app))
      .get(`${E13_APP}/${draft.activityId}/contribution-policy-selection?pageSize=10`)
      .set('Authorization', fixture.creator.auth)
      .expect(200);
    expect(read.body.data).toMatchObject({
      activityId: draft.activityId,
      selectionRevisionId: written.body.data.selectionRevisionId,
      revision: 1,
      total: 2,
      resolutionSummary: {
        targetCount: 2,
        resolvedTargetCount: 2,
        unresolvedTargetCount: 0,
      },
    });
    expect(read.body.data.items).toHaveLength(2);
    expect(JSON.stringify(read.body.data)).not.toContain(payload.operationKey);

    const stored = await fixture.db.activity.findUniqueOrThrow({
      where: { id: draft.activityId },
      select: {
        contributionPolicySelectionRevision: true,
        currentContributionPolicySelectionRevisionId: true,
        contributionPolicySelectionRevisions: {
          select: { id: true, revision: true, itemCount: true, selectionHash: true, items: true },
        },
      },
    });
    expect(stored.contributionPolicySelectionRevision).toBe(1);
    expect(stored.currentContributionPolicySelectionRevisionId).toBe(
      written.body.data.selectionRevisionId,
    );
    expect(stored.contributionPolicySelectionRevisions).toHaveLength(1);
    expect(stored.contributionPolicySelectionRevisions[0]).toMatchObject({
      revision: 1,
      itemCount: 2,
    });
    expect(stored.contributionPolicySelectionRevisions[0].items).toHaveLength(2);
    expect(
      await fixture.db.activityContributionPolicySelectionCommandReceipt.count({
        where: { activityId: draft.activityId },
      }),
    ).toBe(1);
    expect(
      await fixture.db.auditLog.count({
        where: { resourceId: draft.activityId, event: 'activity.contribution-policy.selection' },
      }),
    ).toBe(1);

    expectBizError(
      await request(httpServer(fixture.app))
        .patch(`${E13_APP}/${draft.activityId}/contribution-policy-selection`)
        .set('Authorization', fixture.reviewer.auth)
        .send({ ...payload, operationKey: fixture.key('ungranted') }),
      BizCode.FORBIDDEN,
    );
    expectBizError(
      await request(httpServer(fixture.app))
        .patch(`${E13_APP}/${draft.activityId}/contribution-policy-selection`)
        .set('Authorization', fixture.creator.auth)
        .send({ ...payload, expectedRevision: 1 }),
      BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_COMMAND_CONFLICT,
    );
    expectBizError(
      await request(httpServer(fixture.app))
        .patch(`${E13_APP}/${draft.activityId}/contribution-policy-selection`)
        .set('Authorization', fixture.creator.auth)
        .send({ ...payload, operationKey: fixture.key('stale'), expectedRevision: 0 }),
      BizCode.ACTIVITY_CONTRIBUTION_POLICY_SELECTION_STALE,
    );
  });
});
