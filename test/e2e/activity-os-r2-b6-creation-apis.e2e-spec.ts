import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { plainToInstance } from 'class-transformer';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { ActivityCreationService } from '../../src/modules/activities/activity-creation.service';
import { ActivityCreationProfessional } from '../../src/modules/activities/activity-creation-professional';
import { ActivityCreationQuick } from '../../src/modules/activities/activity-creation-quick';
import { ActivityFromTemplateService } from '../../src/modules/activities/activity-from-template.service';
import * as creationCommand from '../../src/modules/activities/activity-creation-command';
import { mapProfessionalCreation } from '../../src/modules/activities/activity-creation-command';
import { AppProfessionalActivityCreationDto } from '../../src/modules/activities/dto/app/app-managed-activity-creation-professional.dto';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { ActivityAuditRecorder } from '../../src/modules/activities/activity-audit-recorder';
import { ActivityDraftService } from '../../src/modules/activities/activity-draft.service';
import { ActivityWriteService } from '../../src/modules/activities/activity-write.service';
import { RegistrationFormVersionService } from '../../src/modules/activities/registration-form-version.service';
import { QualificationRuleSetVersionService } from '../../src/modules/activities/qualification-rule-set-version.service';
import { computeActivityTemplateDefinitionHash } from '../../src/modules/activities/activity-template-definition';
import {
  selectPlaceAudience,
  visibleLocation,
} from '../../src/modules/activities/app-activity-place-audience';
import * as placeWriter from '../../src/modules/activities/activity-place-writer';
import { createTestUser } from '../fixtures/users.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { duringCreationWait } from '../helpers/activity-creation-wait';
import {
  ACTIVITY_TIME_POLICY_PERMISSION_SEED,
  ACTIVITY_CONTRIBUTION_POLICY_PERMISSION_SEED,
} from '../../src/modules/permissions/permission-catalog';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

const ROOT = '/api/app/v1/my/managed-activities';
const START = '2099-09-01T08:00:00.000Z';
const END = '2099-09-01T12:00:00.000Z';
type CreationResponse = {
  data: {
    activity: { activityId: string; createdAt: string; createdStatusCode: string };
    mode: string;
    replayed: boolean;
  };
};

describe('B6 quick and professional creation: real root transactions', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: string;
  let memberId: string;
  let actor: CurrentUserPayload;
  let organizationId: string;
  let sequence = 0;
  const previousGate = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
  const previousControlMode = process.env.ACTIVITY_OS_CONTROL_PLANE_MODE;
  const unique = (label: string) => `b6-create-${label}-${++sequence}`;

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    process.env.ACTIVITY_OS_CONTROL_PLANE_MODE = 'active';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDb(app);
    const root = await prisma.organization.create({
      data: { name: unique('root'), nodeTypeCode: 'root' },
    });
    const org = await prisma.organization.create({
      data: { name: unique('team'), nodeTypeCode: 'team', parentId: root.id },
    });
    organizationId = org.id;
    const member = await prisma.member.create({
      data: {
        memberNo: unique('member'),
        ...memberIdentityData('B6 创建测试'),
        gradeCode: 'level-3',
      },
    });
    memberId = member.id;
    const user = await createTestUser(app, { username: unique('actor'), role: Role.SUPER_ADMIN });
    await prisma.user.update({ where: { id: user.id }, data: { memberId } });
    actor = {
      id: user.id,
      username: user.username,
      role: Role.SUPER_ADMIN,
      status: 'ACTIVE',
      memberId,
    };
    await prisma.memberOrganizationMembership.create({ data: { memberId, organizationId } });
    auth = (await loginAs(app, user.username)).authHeader;
    const type = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
    });
    await prisma.dictItem.create({ data: { typeId: type.id, code: 'b6-training', label: '训练' } });
    const roles = await prisma.dictType.create({
      data: { code: 'attendance_role', label: '岗位' },
    });
    await prisma.dictItem.create({ data: { typeId: roles.id, code: 'b6-support', label: '保障' } });
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    if (previousGate === undefined) delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
    else process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = previousGate;
    if (previousControlMode === undefined) delete process.env.ACTIVITY_OS_CONTROL_PLANE_MODE;
    else process.env.ACTIVITY_OS_CONTROL_PLANE_MODE = previousControlMode;
  });

  function professional() {
    return {
      operationKey: unique('operation'),
      title: 'B6 专业创建',
      organizationId,
      activityTypeCode: 'b6-training',
      allocationModeCode: 'first_come',
      initiatorMemberId: memberId,
      startAt: START,
      endAt: END,
      location: '粗略地点',
      capacity: 10,
      sessions: [
        {
          session: {
            code: 'morning',
            name: '上午场',
            startAt: START,
            endAt: END,
            locationText: '场次文字',
            checkInOpenAt: START,
            checkInCloseAt: '2099-09-01T08:30:00.000Z',
            checkOutOpenAt: '2099-09-01T11:30:00.000Z',
            checkOutCloseAt: END,
            locationRequired: false,
            capacity: 10,
          },
          positions: [
            { code: 'support', name: '保障岗位', attendanceRoleCode: 'b6-support', capacity: 10 },
          ],
        },
      ],
      places: [
        {
          roleCode: 'primary',
          visibilityCode: 'staff',
          inline: {
            name: '活动地点',
            addressText: '精确活动地址',
            checkInEligible: false,
            coordinate: { longitude: 120.1, latitude: 30.2, coordinateSystemCode: 'wgs84' },
          },
        },
        {
          sessionCode: 'morning',
          roleCode: 'primary',
          visibilityCode: 'accepted',
          inline: {
            name: '场次地点',
            addressText: '精确场次地址',
            coordinate: { longitude: 120.2, latitude: 30.3, coordinateSystemCode: 'wgs84' },
            checkInEligible: false,
          },
        },
      ],
      form: {
        fields: [
          {
            fieldCode: 'transport',
            typeCode: 'short_text',
            label: '出行说明',
            required: false,
            visibilityCode: 'self_only',
            exportable: false,
            sortOrder: 0,
            governance: {
              purposeCode: 'transport_logistics',
              dataClassCode: 'ordinary',
              retentionPolicyCode: 'activity_lifecycle',
              maskingPolicyCode: 'none',
              prefillSourceCode: null,
            },
          },
        ],
      },
      qualificationRuleSets: [
        {
          sessionCode: 'morning',
          positionCode: 'support',
          rules: [
            {
              ruleTypeCode: 'grade',
              enforcementCode: 'block',
              operator: 'in',
              codes: ['level-3'],
              sortOrder: 0,
            },
          ],
        },
      ],
    };
  }
  const post = (path: string, body: unknown) =>
    request(httpServer(app))
      .post(`${ROOT}/${path}`)
      .set('Authorization', auth)
      .send(body as object);

  async function counts() {
    return Promise.all([
      prisma.activity.count(),
      prisma.activitySession.count(),
      prisma.activitySessionPosition.count(),
      prisma.activityPlace.count(),
      prisma.registrationFormVersion.count(),
      prisma.activityQualificationRuleSet.count(),
      prisma.activityCreationCommandReceipt.count(),
      prisma.auditLog.count({ where: { event: 'activity.publish' } }),
      prisma.notificationOutboxIntent.count(),
    ]);
  }

  const inherit = { mode: 'inherit', pointer: null };
  async function template(locationText = '模板场次地点', schemaVersion: 1 | 2 | 3 | 4 | 5 = 1) {
    const definition = {
      ...(schemaVersion >= 2 ? { registrationForm: null } : {}),
      ...(schemaVersion >= 3
        ? { metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null } }
        : {}),
      ...(schemaVersion >= 4
        ? { timePolicySelection: { default: inherit, sessionOverrides: [], positionOverrides: [] } }
        : {}),
      ...(schemaVersion >= 5
        ? { contributionPolicySelection: { activityDefault: inherit, positionOverrides: [] } }
        : {}),
      activity: { allocationModeCode: 'first_come', capacity: 10 },
      sessions: [
        {
          code: 'morning',
          name: '上午场',
          startOffsetMinutes: 0,
          endOffsetMinutes: 120,
          locationText,
          capacity: 10,
          checkInOpenOffsetMinutes: 0,
          checkInCloseOffsetMinutes: 30,
          checkOutOpenOffsetMinutes: -30,
          checkOutCloseOffsetMinutes: 0,
          locationRequired: false,
          lateGraceMinutes: 10,
          earlyLeaveThresholdMinutes: 10,
          sortOrder: 0,
          positions: [
            {
              code: 'support',
              name: '保障岗位',
              attendanceRoleCode: 'b6-support',
              capacity: 10,
              sortOrder: 0,
            },
          ],
        },
      ],
    };
    const family = await prisma.activityTemplateFamily.create({
      data: {
        code: unique('family'),
        name: 'B6 模板族',
        categoryCode: 'training',
        scopeTypeCode: schemaVersion >= 3 ? 'global' : 'organization',
        statusCode: schemaVersion >= 3 ? 'active' : 'inventory',
      },
    });
    const row = await prisma.activityTemplate.create({
      data: {
        code: unique('template'),
        name: 'B6 模板',
        activityTypeCode: 'b6-training',
        version: 1,
        familyId: family.id,
        statusCode: 'draft',
        schemaVersion,
        definitionJson: definition,
        definitionHash: computeActivityTemplateDefinitionHash({ schemaVersion, definition }),
        effectiveFrom: new Date('2099-01-01T00:00:00.000Z'),
      },
    });
    await prisma.activityTemplate.update({ where: { id: row.id }, data: { statusCode: 'active' } });
    return row.id;
  }

  async function receiptCreator(grants: string[]) {
    const member = await prisma.member.create({
      data: {
        memberNo: unique('creator'),
        ...memberIdentityData('回执验证'),
        gradeCode: 'level-3',
      },
    });
    const account = await createTestUser(app, { username: unique('creator') });
    await prisma.user.update({ where: { id: account.id }, data: { memberId: member.id } });
    await prisma.memberOrganizationMembership.create({
      data: { memberId: member.id, organizationId },
    });
    async function grant(code: string) {
      const seed = [
        ...ACTIVITY_TIME_POLICY_PERMISSION_SEED,
        ...ACTIVITY_CONTRIBUTION_POLICY_PERMISSION_SEED,
      ].find((item) => item.code === code);
      const permission = await prisma.permission.upsert({
        where: { code },
        update: {},
        create: seed ?? { code, module: 'activity', action: 'create', resourceType: 'record' },
      });
      const role = await prisma.rbacRole.create({
        data: { code: unique('grant'), displayName: '回执验证' },
      });
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
      return prisma.roleBinding.create({
        data: {
          principalType: 'USER',
          principalId: account.id,
          roleId: role.id,
          scopeType: 'GLOBAL',
        },
      });
    }
    const base = await grant('activity.create.record');
    const policies = [];
    for (const code of grants) policies.push(await grant(code));
    const { authHeader } = await loginAs(app, account.username);
    return { memberId: member.id, base, policies, authHeader };
  }

  function quickInput(templateVersionId: string) {
    return {
      operationKey: unique('quick'),
      title: '快速创建',
      organizationId,
      startAt: START,
      endAt: END,
      location: '活动文字',
      isOnline: true,
      useActivityLocationForUnmappedSessions: true,
      templateVersionId,
      confirmedCapacity: 10,
      defaultPlaceVisibilityCode: 'command',
    };
  }

  it.each([1, 2, 3, 4, 5, 'professional', 'time', 'contribution'] as const)(
    'requires the original creation permission after waiting for %s, including with independent policy grants',
    async (kind) => {
      const grants: string[] = [];
      if (kind === 'time' || (typeof kind === 'number' && kind >= 4))
        grants.push('activity.time-policy.select');
      if (kind === 'contribution' || kind === 5) grants.push('activity.contribution-policy.select');
      const creator = await receiptCreator(grants);
      const route = typeof kind === 'number' ? 'from-template' : 'professional';
      const command =
        typeof kind === 'number'
          ? quickInput(await template(undefined, kind))
          : {
              ...professional(),
              initiatorMemberId: creator.memberId,
              ...(kind === 'time'
                ? {
                    timePolicySelection: {
                      activity: inherit,
                      sessionOverrides: [],
                      positionOverrides: [],
                    },
                  }
                : {}),
              ...(kind === 'contribution'
                ? { contributionPolicySelection: { activity: inherit, positionOverrides: [] } }
                : {}),
            };
      const send = () =>
        request(httpServer(app))
          .post(ROOT + '/' + route)
          .set('Authorization', creator.authHeader)
          .send(command);
      const created = ((await send().expect(201)).body as CreationResponse).data;
      const { activityId } = created.activity;
      const before = await counts();
      for (const binding of [creator.base, ...creator.policies]) {
        const denied = await duringCreationWait(prisma, { activityId }, send, async (tx) => {
          await tx.roleBinding.update({ where: { id: binding.id }, data: { status: 'SUSPENDED' } });
        });
        expectBizError(
          denied,
          binding.id === creator.base.id ? BizCode.RBAC_FORBIDDEN : BizCode.FORBIDDEN,
        );
        await prisma.roleBinding.update({ where: { id: binding.id }, data: { status: 'ACTIVE' } });
      }
      expect((await send().expect(201)).body.data).toEqual({ ...created, replayed: true });
      expect(await counts()).toEqual(before);
    },
  );

  it('rolls back a first V1 creation on loss of the grant during the template lock', async () => {
    const creator = await receiptCreator([]);
    const templateId = await template();
    const command = quickInput(templateId);
    const send = () =>
      request(httpServer(app))
        .post(ROOT + '/from-template')
        .set('Authorization', creator.authHeader)
        .send(command);
    const before = await counts();
    const denied = await duringCreationWait(prisma, { templateId }, send, async (tx) => {
      await tx.roleBinding.update({
        where: { id: creator.base.id },
        data: { status: 'SUSPENDED' },
      });
    });
    expectBizError(denied, BizCode.RBAC_FORBIDDEN);
    expect(await counts()).toEqual(before);
    await prisma.roleBinding.update({ where: { id: creator.base.id }, data: { status: 'ACTIVE' } });
    const original = (await send().expect(201)).body.data;
    expect(original.replayed).toBe(false);
    expect((await send().expect(201)).body.data).toEqual({ ...original, replayed: true });
  });

  it('professional service materializes all supported structures with the caller root transaction', async () => {
    const result = await app
      .get(ActivityCreationService)
      .createProfessional(
        mapProfessionalCreation(
          plainToInstance(AppProfessionalActivityCreationDto, professional()),
        ),
        actor,
        { requestId: 'b6-direct-positive', ip: null, ua: 'jest' },
      );
    expect(result.replayed).toBe(false);
    expect(
      await prisma.activitySession.count({ where: { activityId: result.activity.activityId } }),
    ).toBe(1);
  });

  it('professional commits activity/session/position/places/governed form/qualification/receipt/audit as one creation', async () => {
    const input = professional();
    const before = await counts();
    const response = await post('professional', input).expect(201);
    const result = (response.body as CreationResponse).data;
    expect(result.mode).toBe('professional');
    expect(result.replayed).toBe(false);
    expect(result.activity.createdStatusCode).toBe('draft');
    const after = await counts();
    expect(after.map((count, i) => count - before[i])).toEqual([1, 1, 1, 2, 1, 1, 1, 1, 0]);
    const activity = await prisma.activity.findUniqueOrThrow({
      where: { id: result.activity.activityId },
    });
    expect(activity.statusCode).toBe('draft');
    const receipt = await prisma.activityCreationCommandReceipt.findUniqueOrThrow({
      where: { activityId: activity.id },
    });
    expect(receipt.commandCode).toBe('create_professional');
    expect(activity.location).toBe('精确活动地址');
    expect(activity.locationLongitude?.toString()).toBe('120.1');
    const savedForm = await prisma.registrationFormVersion.findFirstOrThrow({
      where: { activityId: activity.id },
      include: { fields: true },
    });
    expect(savedForm.fields[0]).toMatchObject({
      fieldCode: 'transport',
      purposeCode: 'transport_logistics',
      dataClassCode: 'ordinary',
    });
    const ruleSet = await prisma.activityQualificationRuleSet.findFirstOrThrow({
      where: { activityId: activity.id },
    });
    const position = await prisma.activitySessionPosition.findFirstOrThrow({
      where: { activityId: activity.id },
    });
    expect(ruleSet.positionId).toBe(position.id);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { resourceId: activity.id } });
    expect(audit.context).toMatchObject({ extra: { operation: 'create_professional' } });
    for (const secret of [input.operationKey, '精确活动地址', '120.1', '交通说明']) {
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(JSON.stringify(audit)).not.toContain(secret);
    }
  });

  it('professional concurrent identical requests converge on one activity and stable creation identity', async () => {
    const input = professional();
    const before = await counts();
    const service = app.get(ActivityCreationProfessional);
    const original = service.create.bind(service);
    let arrivals = 0;
    let release!: () => void;
    const bothMissedReceipt = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest.spyOn(service, 'create').mockImplementation(async (...args) => {
      if (++arrivals === 2) release();
      await bothMissedReceipt;
      return original(...args);
    });
    const [a, b] = await Promise.all([post('professional', input), post('professional', input)]);
    expect(arrivals).toBe(2);
    expect([a.status, b.status]).toEqual([201, 201]);
    const results = [a, b].map((r) => (r.body as CreationResponse).data);
    expect(results[0].activity).toEqual(results[1].activity);
    expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect((await counts()).map((count, i) => count - before[i])).toEqual([
      1, 1, 1, 2, 1, 1, 1, 1, 0,
    ]);
    const changed = await post('professional', { ...input, title: '同键改意图' });
    expectBizError(changed, BizCode.BAD_REQUEST);
  });

  it.each(['professional', 'from-template'] as const)(
    'uses the current draft owner when a second %s command wins the real unique constraint',
    async (route) => {
      const input = route === 'professional' ? professional() : quickInput(await template());
      const successor = await receiptCreator([]);
      const send = () => post(route, input);
      let winner!: CreationResponse['data'];
      let committed!: number[];
      // Pause only the first materialization. The winner commits via HTTP, then the
      // first transaction does its real insert and must read back after P2002.
      const winAndTransfer = async () => {
        winner = ((await send().expect(201)).body as CreationResponse).data;
        await prisma.activity.update({
          where: { id: winner.activity.activityId },
          data: { initiatorMemberId: successor.memberId, title: '转稿后修改' },
        });
        committed = await counts();
      };
      const conflict =
        route === 'professional'
          ? jest.spyOn(creationCommand, 'isCreationReceiptConflict')
          : jest.spyOn(app.get(ActivityFromTemplateService), 'isCreationOperationKeyConflict');
      if (route === 'professional') {
        const service = app.get(ActivityCreationProfessional);
        const create = service.create.bind(service);
        jest.spyOn(service, 'create').mockImplementationOnce(async (...args) => {
          await winAndTransfer();
          return create(...args);
        });
      } else {
        const service = app.get(ActivityCreationQuick);
        const create = service.create.bind(service);
        jest.spyOn(service, 'create').mockImplementationOnce(async (...args) => {
          await winAndTransfer();
          return create(...args);
        });
      }
      const loser = await send();
      expect(conflict).toHaveBeenCalledWith(expect.objectContaining({ code: 'P2002' }));
      expect(conflict).toHaveReturnedWith(true);
      expectBizError(loser, BizCode.ACTIVITY_NOT_FOUND);
      expect(winner.replayed).toBe(false);
      expect(await counts()).toEqual(committed);
      const where = { id: winner.activity.activityId };
      await prisma.activity.update({ where, data: { initiatorMemberId: null } });
      expectBizError(await send(), BizCode.ACTIVITY_NOT_FOUND);
      await prisma.activity.update({ where, data: { initiatorMemberId: memberId } });
      expect((await send().expect(201)).body.data).toEqual({ ...winner, replayed: true });
      expect((await prisma.activity.findUniqueOrThrow({ where })).title).toBe('转稿后修改');
      await prisma.activity.update({ where, data: { deletedAt: new Date() } });
      expect((await send().expect(201)).body.data).toEqual({ ...winner, replayed: true });
      expect(await counts()).toEqual(committed);
    },
  );

  it('keeps an authorized professional delegation receipt without granting the private body', async () => {
    const target = await receiptCreator([]);
    const input = { ...professional(), initiatorMemberId: target.memberId };
    const send = () => post('professional', input);
    const first = ((await send().expect(201)).body as CreationResponse).data;
    const id = first.activity.activityId;
    const read = (token: string) =>
      request(httpServer(app))
        .get(ROOT + '/' + id)
        .set('Authorization', token);
    expect((await send().expect(201)).body.data).toEqual({ ...first, replayed: true });
    expectBizError(await read(auth), BizCode.ACTIVITY_NOT_FOUND);
    await read(target.authHeader).expect(200);
    await prisma.activity.update({
      where: { id },
      data: { statusCode: 'published', publishedAt: new Date(), initiatorMemberId: memberId },
    });
    expect((await send().expect(201)).body.data).toEqual({ ...first, replayed: true });
    expect(first.activity.createdStatusCode).toBe('draft');
    expect((await read(auth).expect(200)).body.data.activity.statusCode).toBe('published');
  });

  it.each(['activity', 'session', 'position', 'place', 'form', 'qualification', 'audit'] as const)(
    'rolls back every write if %s fails after its real write',
    async (stage) => {
      const reached: string[] = [];
      const fail = async <T>(work: Promise<T>): Promise<T> => {
        await work;
        reached.push(stage);
        throw new Error('B6 injected rollback');
      };
      if (stage === 'activity') {
        const service = app.get(ActivityWriteService),
          original = service.createDraftWithinTransaction.bind(service);
        jest
          .spyOn(service, 'createDraftWithinTransaction')
          .mockImplementationOnce((...args) => fail(original(...args)));
      } else if (stage === 'session' || stage === 'position') {
        const service = app.get(ActivityDraftService);
        if (stage === 'session') {
          const original = service.createSessionWithinTransaction.bind(service);
          jest
            .spyOn(service, 'createSessionWithinTransaction')
            .mockImplementationOnce((...args) => fail(original(...args)));
        } else {
          const original = service.createPositionWithinTransaction.bind(service);
          jest
            .spyOn(service, 'createPositionWithinTransaction')
            .mockImplementationOnce((...args) => fail(original(...args)));
        }
      } else if (stage === 'place') {
        const original = placeWriter.writeCreationPlaces;
        jest
          .spyOn(placeWriter, 'writeCreationPlaces')
          .mockImplementationOnce((...args) => fail(original(...args)));
      } else if (stage === 'form') {
        const service = app.get(RegistrationFormVersionService),
          original = service.materializeTemplateDraft.bind(service);
        jest
          .spyOn(service, 'materializeTemplateDraft')
          .mockImplementationOnce((...args) => fail(original(...args)));
      } else if (stage === 'qualification') {
        const service = app.get(QualificationRuleSetVersionService),
          original = service.materializeDraftWithinTransaction.bind(service);
        jest
          .spyOn(service, 'materializeDraftWithinTransaction')
          .mockImplementationOnce((...args) => fail(original(...args)));
      } else {
        const service = app.get(ActivityAuditRecorder),
          original = service.logCreationCommand.bind(service);
        jest
          .spyOn(service, 'logCreationCommand')
          .mockImplementationOnce((...args) => fail(original(...args)));
      }
      const before = await counts();
      await post('professional', professional()).expect(500);
      expect(reached).toEqual([stage]);
      expect(await counts()).toEqual(before);
    },
  );

  it('App single-session schedule keeps fixed template capacity and mirrors the chosen point without widening its audience', async () => {
    const templateVersionId = await template();
    const command = {
      operationKey: unique('mobile-single'),
      title: '手机套模板',
      organizationId,
      templateVersionId,
      startAt: START,
      endAt: END,
      useActivityLocationForUnmappedSessions: true,
      useActivityScheduleForSimpleTemplate: true,
      location: '活动主地址',
      defaultPlaceVisibilityCode: 'public',
      places: [
        {
          roleCode: 'primary',
          visibilityCode: 'staff',
          inline: {
            name: '活动主地址',
            addressText: '活动主地址',
            instruction: '北门集合',
            checkInEligible: false,
            coordinate: { longitude: 114.05, latitude: 22.55, coordinateSystemCode: 'wgs84' },
          },
        },
      ],
    };
    expectBizError(
      await post('from-template', { ...command, confirmedCapacity: null }),
      BizCode.BAD_REQUEST,
    );
    const response = await post('from-template', command).expect(201);
    const activityId = (response.body as CreationResponse).data.activity.activityId;
    const session = await prisma.activitySession.findFirstOrThrow({ where: { activityId } });
    expect(session).toMatchObject({
      startAt: new Date(START),
      endAt: new Date(END),
      capacity: 10,
      locationText: '活动主地址',
      locationSupplement: '北门集合',
    });
    const places = await prisma.activityPlace.findMany({ where: { activityId } });
    expect(places).toHaveLength(2);
    for (const place of places)
      expect(place).toMatchObject({ visibilityCode: 'staff', instruction: '北门集合' });
    const retry = await post('from-template', command).expect(201);
    expect(retry.body.data).toMatchObject({ replayed: true, activity: { activityId } });
  });

  it('keeps the online meeting private when a session inherits the restricted primary and the fallback is public', async () => {
    const response = await post('from-template', {
      operationKey: unique('online_scope'),
      title: '线上演练',
      organizationId,
      startAt: START,
      endAt: END,
      location: '会议说明',
      isOnline: true,
      templateVersionId: await template(),
      useActivityLocationForUnmappedSessions: true,
      defaultPlaceVisibilityCode: 'public',
      places: [
        {
          roleCode: 'primary',
          visibilityCode: 'staff',
          inline: { name: '线上', addressText: '会议说明', checkInEligible: false },
        },
      ],
    }).expect(201);
    const places = await prisma.activityPlace.findMany({
      where: { activityId: (response.body as CreationResponse).data.activity.activityId },
    });
    expect(places).toHaveLength(2);
    expect(places.filter((place) => place.sessionId !== null)).toHaveLength(1);
    for (const place of places)
      expect(place).toMatchObject({
        visibilityCode: 'staff',
        addressText: '会议说明',
        longitude: null,
        latitude: null,
      });
    const audience = await prisma.activity.findUniqueOrThrow({
      where: { id: (response.body as CreationResponse).data.activity.activityId },
      select: selectPlaceAudience(unique('ordinary')),
    });
    expect(audience.activityPlaces).toHaveLength(2);
    for (const place of audience.activityPlaces) {
      expect(visibleLocation(audience, place.addressText, place.sessionId)).toBe('');
      expect(
        visibleLocation(
          { ...audience, responsibilityAssignments: [{ id: 'staff' }] },
          place.addressText,
          place.sessionId,
        ),
      ).toBe('会议说明');
    }
  });

  it('online quick uses the exact A6 version and a meeting description, and replays after template retirement', async () => {
    const templateVersionId = await template();
    const input = {
      operationKey: unique('quick'),
      title: '快速创建',
      organizationId,
      startAt: START,
      endAt: END,
      location: '活动文字',
      isOnline: true,
      useActivityLocationForUnmappedSessions: true,
      templateVersionId,
      confirmedCapacity: 10,
      defaultPlaceVisibilityCode: 'command',
    };
    const response = await post('from-template', input).expect(201);
    const result = (response.body as CreationResponse).data;
    expect(result.mode).toBe('quick');
    const places = await prisma.activityPlace.findMany({
      where: { activityId: result.activity.activityId },
    });
    expect(places).toHaveLength(2);
    for (const place of places)
      expect(place).toMatchObject({
        visibilityCode: 'command',
        sourcePresetId: null,
        longitude: null,
        latitude: null,
        checkInEligible: false,
      });
    expect(
      await prisma.activityCreationCommandReceipt.count({
        where: { activityId: result.activity.activityId },
      }),
    ).toBe(0);
    await prisma.activityTemplate.update({
      where: { id: templateVersionId },
      data: { statusCode: 'retired' },
    });
    const replay = await post('from-template', input).expect(201);
    expect((replay.body as CreationResponse).data).toEqual({ ...result, replayed: true });
    expectBizError(
      await post('from-template', { ...input, defaultPlaceVisibilityCode: 'public' }),
      BizCode.ACTIVITY_CREATE_FROM_TEMPLATE_OPERATION_KEY_CONFLICT,
    );
  });

  it.each([
    ['同址场次', '活动集合点', undefined, [114.05, 22.55]],
    ['独立模板地址', '另一集合点', undefined, [null, null]],
    ['明确为未选点场次使用活动地点', '另一集合点', undefined, [114.05, 22.55]],
    ['显式场次地点', '活动集合点', { longitude: 114.06, latitude: 22.56 }, [114.06, 22.56]],
    ['显式无坐标场次地点', '活动集合点', null, [null, null]],
  ] as const)(
    'quick projects the selected point only for %s',
    async (label, locationText, scoped, expected) => {
      const templateVersionId = await template(locationText);
      const place = (
        addressText: string,
        coordinate?: { longitude: number; latitude: number },
      ) => ({
        roleCode: 'primary',
        visibilityCode: 'staff',
        inline: {
          name: addressText,
          addressText,
          checkInEligible: false,
          ...(coordinate === undefined
            ? {}
            : { coordinate: { ...coordinate, coordinateSystemCode: 'wgs84' } }),
        },
      });
      const inherit = label === '明确为未选点场次使用活动地点';
      const before = await counts();
      const response = await post('from-template', {
        useActivityLocationForUnmappedSessions: inherit,
        operationKey: unique('quick-point'),
        title: '带选点的快速创建',
        organizationId,
        startAt: START,
        endAt: END,
        location: '活动集合点',
        templateVersionId,
        confirmedCapacity: 10,
        defaultPlaceVisibilityCode: 'staff',
        places: [
          place('活动集合点', { longitude: 114.05, latitude: 22.55 }),
          ...(scoped === undefined
            ? []
            : [{ ...place('指定场次集合点', scoped ?? undefined), sessionCode: 'morning' }]),
        ],
      });
      if (expected[0] === null) {
        expectBizError(response, BizCode.ACTIVITY_MAP_LOCATION_INVALID);
        expect(await counts()).toEqual(before);
        return;
      }
      expect(response.status).toBe(201);
      const activityId = (response.body as CreationResponse).data.activity.activityId;
      const activity = await prisma.activity.findUniqueOrThrow({ where: { id: activityId } });
      const session = await prisma.activitySession.findFirstOrThrow({ where: { activityId } });
      const sessionPlace = await prisma.activityPlace.findFirstOrThrow({
        where: { activityId, sessionId: session.id, roleCode: 'primary' },
      });
      const point = (longitude: typeof session.longitude, latitude: typeof session.latitude) => [
        longitude?.toNumber() ?? null,
        latitude?.toNumber() ?? null,
      ];
      expect(point(activity.locationLongitude, activity.locationLatitude)).toEqual([114.05, 22.55]);
      expect(point(session.longitude, session.latitude)).toEqual(expected);
      expect(point(sessionPlace.longitude, sessionPlace.latitude)).toEqual(expected);
      expect(sessionPlace.coordinateSystemCode).toBe('wgs84');
      expect(session.locationText).toBe(scoped === undefined ? '活动集合点' : '指定场次集合点');
      expect(sessionPlace.addressText).toBe(session.locationText);
    },
  );

  it('quick rejects capacity override and a place failure rolls A6 materialization back', async () => {
    const templateVersionId = await template();
    const input = {
      operationKey: unique('quick-fail'),
      title: '快速创建',
      organizationId,
      startAt: START,
      endAt: END,
      location: '活动文字',
      templateVersionId,
      defaultPlaceVisibilityCode: 'staff',
    };
    const before = await counts();
    expectBizError(
      await post('from-template', { ...input, confirmedCapacity: 99 }),
      BizCode.BAD_REQUEST,
    );
    expect(await counts()).toEqual(before);
    expectBizError(
      await post('from-template', {
        ...input,
        places: [{ roleCode: 'primary', visibilityCode: 'staff', presetId: 'missing-preset-0001' }],
      }),
      BizCode.BAD_REQUEST,
    );
    expect(await counts()).toEqual(before);
  });
});
