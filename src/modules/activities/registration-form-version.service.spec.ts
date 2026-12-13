import { Role, UserStatus } from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import {
  canonicalizeRegistrationFormDefinition,
  registrationFormDefinitionFromStoredFields,
} from './registration-form-definition';
import { RegistrationFormVersionService } from './registration-form-version.service';

const USER: CurrentUserPayload = {
  id: 'user-form-1',
  username: 'form-owner',
  role: Role.USER,
  status: UserStatus.ACTIVE,
  memberId: 'member-form-1',
};
const META: AuditMeta = { requestId: 'form-unit', ip: null, ua: null };

function storedVersion(overrides: Record<string, unknown> = {}) {
  return {
    id: 'form-version-1',
    activityId: 'activity-form-1',
    version: 1,
    statusCode: 'draft',
    workflowRevision: 7,
    schemaHash: null,
    fields: [
      {
        fieldCode: 'name',
        typeCode: 'short_text',
        label: '姓名',
        helpText: null,
        required: true,
        visibilityCode: 'self_only',
        exportable: false,
        sortOrder: 1,
        minValue: null,
        maxValue: null,
        minLength: 1,
        maxLength: 20,
        maxSelections: null,
        optionsJson: null,
        purposeCode: null,
        dataClassCode: null,
        retentionPolicyCode: null,
        maskingPolicyCode: null,
        prefillSourceCode: null,
      },
    ],
    ...overrides,
  };
}

function input(label = '姓名') {
  return {
    form: {
      fields: [
        {
          fieldCode: 'name',
          typeCode: 'short_text' as const,
          label,
          required: true,
          visibilityCode: 'self_only' as const,
          exportable: false,
          sortOrder: 1,
          minLength: 1,
          maxLength: 20,
        },
      ],
    },
  };
}

function governedInput(dataClassCode: 'ordinary' | 'sensitive' = 'ordinary', label = '出行说明') {
  return {
    form: {
      fields: [
        {
          fieldCode: 'transport_note',
          typeCode: 'short_text' as const,
          label,
          required: false,
          visibilityCode: 'self_only' as const,
          exportable: false,
          sortOrder: 0,
          governance: {
            purposeCode: 'transport_logistics' as const,
            dataClassCode,
            retentionPolicyCode: 'activity_lifecycle' as const,
            maskingPolicyCode: 'none' as const,
            prefillSourceCode: null,
          },
        },
      ],
    },
  };
}

function governedStoredVersion(overrides: Record<string, unknown> = {}) {
  const base = storedVersion();
  return {
    ...base,
    fields: base.fields.map((field) => ({
      ...field,
      purposeCode: 'transport_logistics',
      dataClassCode: 'ordinary',
      retentionPolicyCode: 'activity_lifecycle',
      maskingPolicyCode: 'none',
      prefillSourceCode: null,
    })),
    ...overrides,
  };
}

function objectContaining(value: object): unknown {
  return expect.objectContaining(value) as unknown;
}

function harness(options: { existing?: Record<string, unknown> | null } = {}) {
  const existing = options.existing === undefined ? storedVersion() : options.existing;
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'activity-form-1' }]),
    activity: {
      update: jest.fn(),
      findFirst: jest.fn().mockResolvedValue({ statusCode: 'draft', workflowRevision: 7 }),
    },
    activityPublishReview: { findFirst: jest.fn().mockResolvedValue(null) },
    registrationFormVersion: {
      findFirst: jest.fn().mockResolvedValue(existing),
      update: jest.fn().mockResolvedValue(storedVersion()),
      aggregate: jest.fn().mockResolvedValue({ _max: { version: 1 } }),
      create: jest.fn().mockResolvedValue(storedVersion({ id: 'form-version-2', version: 2 })),
    },
    registrationUploadSession: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma = {
    $transaction: jest.fn((callback: (value: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const access = { assertCanOrThrow: jest.fn().mockResolvedValue(undefined) };
  return {
    service: new RegistrationFormVersionService(prisma as never, audit as never, access as never),
    access,
    tx,
    audit,
    prisma,
  };
}

describe('currentTarget confirmation', () => {
  it('matches the canonical target to the exact displayed version', async () => {
    const { service, tx } = harness({ existing: storedVersion({ version: 2 }) });
    await expect(
      service.currentTarget(tx as never, 'activity-form-1', 'draft', 1),
    ).rejects.toMatchObject({ biz: BizCode.REGISTRATION_FORM_VERSION_INVALID });
    await expect(
      service.currentTarget(tx as never, 'activity-form-1', 'draft', null),
    ).rejects.toMatchObject({ biz: BizCode.REGISTRATION_FORM_VERSION_INVALID });
    expect(await service.currentTarget(tx as never, 'activity-form-1', 'draft', 2)).toEqual(
      await service.currentTarget(tx as never, 'activity-form-1', 'draft'),
    );
  });

  it('matches explicit null only when no current form exists', async () => {
    const { service, tx } = harness({ existing: null });
    await expect(
      service.currentTarget(tx as never, 'activity-form-1', 'draft', null),
    ).resolves.toBeNull();
    await expect(
      service.currentTarget(tx as never, 'activity-form-1', 'draft', 1),
    ).rejects.toMatchObject({ biz: BizCode.REGISTRATION_FORM_VERSION_INVALID });
  });
});

describe('RegistrationFormVersionService', () => {
  it('rechecks administrator access under the activity lock before changing the form', async () => {
    const { service, tx, access } = harness();
    access.assertCanOrThrow.mockRejectedValueOnce(new BizException(BizCode.RBAC_FORBIDDEN));

    await expect(
      service.putManaged('activity-form-1', input(), USER, META, 'admin'),
    ).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });

    expect(access.assertCanOrThrow).toHaveBeenCalledWith(
      USER,
      'activity.update.record',
      { type: 'activity', id: 'activity-form-1' },
      tx,
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      access.assertCanOrThrow.mock.invocationCallOrder[0],
    );
    expect(tx.registrationFormVersion.update).not.toHaveBeenCalled();
    expect(tx.registrationFormVersion.create).not.toHaveBeenCalled();
  });

  it.each(['managed', 'admin'] as const)(
    'keeps the pending review snapshot stable when the %s surface edits the form',
    async (surface) => {
      const { service, tx } = harness();
      tx.activityPublishReview.findFirst.mockResolvedValueOnce({ id: 'pending-review' });

      await expect(
        service.putManaged('activity-form-1', input(), USER, META, surface),
      ).rejects.toMatchObject({ biz: BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING });

      expect(tx.registrationFormVersion.update).not.toHaveBeenCalled();
      expect(tx.registrationFormVersion.create).not.toHaveBeenCalled();
    },
  );

  it('materializes a governed template definition only as an Activity-local draft v1', async () => {
    const { service, tx } = harness({ existing: null });
    const definition = canonicalizeRegistrationFormDefinition(governedInput().form).definition;

    await service.materializeTemplateDraft(tx as never, 'template-target-activity', definition);

    expect(tx.registrationFormVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: objectContaining({
          activityId: 'template-target-activity',
          version: 1,
          statusCode: 'draft',
          workflowRevision: 0,
          schemaHash: null,
          fields: objectContaining({
            create: [
              objectContaining({
                purposeCode: 'transport_logistics',
                dataClassCode: 'ordinary',
                retentionPolicyCode: 'activity_lifecycle',
                maskingPolicyCode: 'none',
                prefillSourceCode: null,
              }),
            ],
          }),
        }),
      }),
    );
  });

  it('rejects sensitive template or managed writer input before it can create a Form version', async () => {
    const { service, tx, prisma } = harness({ existing: null });
    const sensitive = canonicalizeRegistrationFormDefinition(
      governedInput('sensitive').form,
    ).definition;

    await expect(
      service.materializeTemplateDraft(tx as never, 'template-target-activity', sensitive),
    ).rejects.toEqual(new BizException(BizCode.BAD_REQUEST));
    expect(tx.registrationFormVersion.create).not.toHaveBeenCalled();

    await expect(
      service.putManaged('activity-form-1', governedInput('sensitive'), USER, META),
    ).rejects.toEqual(new BizException(BizCode.BAD_REQUEST));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a legacy non-null PUT before it can overwrite a governed draft Form', async () => {
    const { service, tx, audit } = harness({ existing: governedStoredVersion() });

    await expect(service.putManaged('activity-form-1', input(), USER, META)).rejects.toEqual(
      new BizException(BizCode.BAD_REQUEST),
    );
    expect(tx.registrationFormVersion.update).not.toHaveBeenCalled();
    expect(tx.registrationFormVersion.create).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('makes a same canonical draft PUT a true no-op: no version write and no audit', async () => {
    const { service, tx, audit } = harness();

    const result = await service.putManaged('activity-form-1', input(), USER, META);
    expect(tx.activity.update).not.toHaveBeenCalled();
    expect(result).not.toBeNull();
    if (result === null) throw new Error('Expected a stored draft form');
    expect(result).toEqual(expect.objectContaining({ version: 1 }));
    expect(result.fields).toEqual(expect.any(Array));
    expect(result.fields[0]).not.toHaveProperty('governance');

    expect(tx.registrationFormVersion.update).not.toHaveBeenCalled();
    expect(tx.registrationFormVersion.create).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('retires a prior draft, allocates max(version)+1 under the root lock, and audits the real change', async () => {
    const { service, tx, audit } = harness();

    await service.putManaged('activity-form-1', input('新的题目'), USER, META);
    expect(tx.activity.update).toHaveBeenCalledTimes(1);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.registrationFormVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'form-version-1' },
        data: objectContaining({ statusCode: 'retired' }),
      }),
    );
    expect(tx.registrationFormVersion.aggregate).toHaveBeenCalledWith({
      where: { activityId: 'activity-form-1' },
      _max: { version: true },
    });
    expect(tx.registrationFormVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: objectContaining({ version: 2, statusCode: 'draft', schemaHash: null }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'draft-registration-form-update',
        formVersionId: 'form-version-2',
        tx,
      }),
    );
  });

  it('on a replacement approval, revokes old active sessions before retiring the old form and creating the next active version', async () => {
    const active = storedVersion({
      id: 'form-active-1',
      statusCode: 'active',
      schemaHash: 'a'.repeat(64),
      version: 4,
    });
    const { service, tx } = harness({ existing: active });
    tx.registrationFormVersion.findFirst.mockResolvedValue(active);
    tx.registrationFormVersion.aggregate.mockResolvedValue({ _max: { version: 4 } });
    tx.registrationFormVersion.create.mockResolvedValue(
      storedVersion({
        id: 'form-active-2',
        statusCode: 'active',
        schemaHash: 'b'.repeat(64),
        version: 5,
      }),
    );

    const result = await service.applyPublishedTarget(tx as never, {
      activityId: 'activity-form-1',
      requestType: 'change',
      target: {
        definition: {
          fields: [
            {
              ...storedVersion().fields[0],
              label: '审批替换',
              minValue: null,
              maxValue: null,
              options: null,
            },
          ],
        } as never,
        schemaHash: 'b'.repeat(64),
      },
      nextWorkflowRevision: 8,
      at: new Date('2099-01-01T00:00:00.000Z'),
    });

    expect(tx.registrationUploadSession.updateMany).toHaveBeenCalledWith({
      where: { formVersionId: 'form-active-1', statusCode: 'active' },
      data: { statusCode: 'revoked' },
    });
    expect(tx.registrationFormVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'form-active-1' },
        data: objectContaining({ statusCode: 'retired' }),
      }),
    );
    expect(tx.registrationFormVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: objectContaining({
          version: 5,
          statusCode: 'active',
          workflowRevision: 8,
          schemaHash: 'b'.repeat(64),
        }),
      }),
    );
    expect(result).toEqual({
      formVersionId: 'form-active-2',
      version: 5,
      schemaHash: 'b'.repeat(64),
    });
  });

  it('activates the matching latest draft on initial approval with that approval workflow revision', async () => {
    const draft = storedVersion({ id: 'form-draft-1', version: 3, statusCode: 'draft' });
    const target = registrationFormDefinitionFromStoredFields(draft.fields);
    const { service, tx } = harness({ existing: null });
    tx.registrationFormVersion.findFirst.mockImplementation(
      ({ where }: { where: { statusCode: string } }) =>
        where.statusCode === 'active' ? null : draft,
    );
    tx.registrationFormVersion.update.mockResolvedValue({
      id: draft.id,
      version: draft.version,
      schemaHash: target.schemaHash,
    });

    await expect(
      service.applyPublishedTarget(tx as never, {
        activityId: 'activity-form-1',
        requestType: 'initial',
        target: { definition: target.definition, schemaHash: target.schemaHash },
        nextWorkflowRevision: 8,
        at: new Date('2099-01-01T00:00:00.000Z'),
      }),
    ).resolves.toEqual({
      formVersionId: 'form-draft-1',
      version: 3,
      schemaHash: target.schemaHash,
    });

    expect(tx.registrationFormVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'form-draft-1' },
        data: objectContaining({
          statusCode: 'active',
          workflowRevision: 8,
          schemaHash: target.schemaHash,
        }),
      }),
    );
    expect(tx.registrationFormVersion.create).not.toHaveBeenCalled();
    expect(tx.registrationUploadSession.updateMany).not.toHaveBeenCalled();
  });

  it('keeps a same canonical active Form version and retires/revokes an explicit null target', async () => {
    const base = storedVersion({ id: 'form-active-1', version: 4, statusCode: 'active' });
    const target = registrationFormDefinitionFromStoredFields(base.fields);
    const active = { ...base, schemaHash: target.schemaHash };
    const { service, tx } = harness({ existing: active });
    tx.registrationFormVersion.findFirst.mockResolvedValue(active);

    await expect(
      service.applyPublishedTarget(tx as never, {
        activityId: 'activity-form-1',
        requestType: 'change',
        target: { definition: target.definition, schemaHash: target.schemaHash },
        nextWorkflowRevision: 8,
        at: new Date('2099-01-01T00:00:00.000Z'),
      }),
    ).resolves.toEqual({
      formVersionId: 'form-active-1',
      version: 4,
      schemaHash: target.schemaHash,
    });
    expect(tx.registrationFormVersion.create).not.toHaveBeenCalled();
    expect(tx.registrationUploadSession.updateMany).not.toHaveBeenCalled();

    await expect(
      service.applyPublishedTarget(tx as never, {
        activityId: 'activity-form-1',
        requestType: 'change',
        target: null,
        nextWorkflowRevision: 9,
        at: new Date('2099-01-02T00:00:00.000Z'),
      }),
    ).resolves.toBeNull();
    expect(tx.registrationUploadSession.updateMany).toHaveBeenCalledWith({
      where: { formVersionId: 'form-active-1', statusCode: 'active' },
      data: { statusCode: 'revoked' },
    });
    expect(tx.registrationFormVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'form-active-1' },
        data: objectContaining({ statusCode: 'retired' }),
      }),
    );
  });

  it('clones a governed source definition into target draft v1 with no active hash or source upload-session identity', async () => {
    const source = governedStoredVersion({
      activityId: 'source-activity',
      version: 8,
      statusCode: 'active',
    });
    const { service, tx } = harness({ existing: source });
    tx.registrationFormVersion.findFirst.mockResolvedValue(source);

    await service.cloneFromSource(tx as never, 'source-activity', 'published', 'target-activity');

    expect(tx.registrationFormVersion.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { activityId: 'source-activity', statusCode: 'active' },
      }),
    );
    expect(tx.registrationFormVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: objectContaining({
          activityId: 'target-activity',
          version: 1,
          statusCode: 'draft',
          workflowRevision: 0,
          schemaHash: null,
          fields: objectContaining({
            create: [
              objectContaining({
                purposeCode: 'transport_logistics',
                dataClassCode: 'ordinary',
                retentionPolicyCode: 'activity_lifecycle',
                maskingPolicyCode: 'none',
                prefillSourceCode: null,
              }),
            ],
          }),
        }),
      }),
    );
    expect(tx.registrationUploadSession.updateMany).not.toHaveBeenCalled();
  });
});
