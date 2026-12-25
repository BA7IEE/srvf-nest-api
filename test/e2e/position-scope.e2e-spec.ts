import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

describe('专属职务的组织范围、真实兼属与批量预览', () => {
  let app: INestApplication;
  let db: PrismaService;
  let auth: string;
  let sec: string;
  let apd: string;
  let root: string;
  const type = 'functional-dept';
  const deputy = {
    code: 'deputy-secretary-general',
    name: '副秘书长',
    categoryCode: 'DEPUTY',
    isLeadership: true,
    allowMultiple: true,
  };
  const startedAt = '2026-07-01T00:00:00Z';
  const post = (url: string, data: object) =>
    request(httpServer(app))
      .post('/api/admin/v1/' + url)
      .set('Authorization', auth)
      .send(data);
  const update = (id: string, data: object) =>
    request(httpServer(app))
      .patch('/api/admin/v1/positions/' + id)
      .set('Authorization', auth)
      .send(data);
  const options = (organizationId: string) =>
    request(httpServer(app))
      .get('/api/admin/v1/positions/options')
      .set('Authorization', auth)
      .query({ organizationId });
  const member = (memberNo: string) =>
    db.member.create({ data: { memberNo, ...memberIdentityData('合成-' + memberNo) } });
  const createPosition = async (dto: object) => {
    const res = await post('positions', dto);
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    db = app.get(PrismaService);
    await createTestUser(app, { username: 'scope-admin', role: Role.SUPER_ADMIN });
    auth = (await loginAs(app, 'scope-admin')).authHeader;
    const dict = await db.dictType.create({ data: { code: 'node_type', label: '类别' } });
    await db.dictItem.create({ data: { typeId: dict.id, code: type, label: '职能部门' } });
    const org = async (code: string, parentId?: string) => {
      const result = await post('organizations', {
        code,
        name: '合成-' + code,
        nodeTypeCode: type,
        parentId,
      });
      expect(result.status).toBe(201);
      return result.body.data.id as string;
    };
    root = await org('HQ');
    sec = await org('SEC', root);
    apd = await org('APD', root);
  });

  afterAll(async () => app.close());

  it('按具体 ID 限定，更新要核对原值，旧客户端省略范围时不覆盖', async () => {
    const title = { code: 'technical-test', name: '合成技术岗', categoryCode: 'TECHNICAL' };
    expectBizError(
      await post('positions', { ...title, applicableOrganizationId: 'unknown-target' }),
      BizCode.POSITION_SCOPE_INVALID,
    );
    const rejected = await post('positions', { ...title, applicableOrganizationId: null });
    expectBizError(rejected, BizCode.BAD_REQUEST, { strictMessage: false });
    expect(rejected.body.message).toBe('填写的内容不能为空');
    const id = await createPosition(title);
    expectBizError(await update(id, { applicableOrganizationId: sec }), BizCode.BAD_REQUEST);
    const applied = await update(id, {
      applicableOrganizationId: sec,
      expectedApplicableOrganizationId: null,
    });
    expect(applied.body.data).toMatchObject({
      id,
      categoryCode: 'TECHNICAL',
      applicableOrganizationId: sec,
    });
    const legacy = await update(id, { rank: 7 });
    expect(legacy.body.data).toMatchObject({ rank: 7, applicableOrganizationId: sec });
    expectBizError(
      await update(id, { applicableOrganizationId: apd, expectedApplicableOrganizationId: null }),
      BizCode.POSITION_SCOPE_CONFLICT,
    );
    expect((await options(sec)).body.data.items).toContainEqual(
      expect.objectContaining({ id, applicableOrganizationId: sec }),
    );
    expect((await options(apd)).body.data.items).not.toContainEqual(
      expect.objectContaining({ id }),
    );
    expect(
      (await update(id, { applicableOrganizationId: null, expectedApplicableOrganizationId: sec }))
        .body.data.applicableOrganizationId,
    ).toBeNull();
    expect((await options(apd)).body.data.items).toContainEqual(expect.objectContaining({ id }));
  });

  it('秘书处不容错配，教练员须为专业技术职务，主管不得改为领导职务', async () => {
    for (const dto of [
      deputy,
      { ...deputy, applicableOrganizationId: apd },
      { ...deputy, code: 'another-position', applicableOrganizationId: apd },
      {
        ...deputy,
        code: 'secretariat-supervisor',
        name: '秘书处主管',
        categoryCode: 'STAFF',
        applicableOrganizationId: sec,
      },
      {
        code: 'senior-coach',
        name: '高级教练员',
        categoryCode: 'STAFF',
        applicableOrganizationId: sec,
      },
    ])
      expectBizError(await post('positions', dto), BizCode.POSITION_SCOPE_INVALID);
  });

  it('直接 API 和批量同判，真实 SECONDARY 保留原主归属，任命后不能悄悄扩大范围', async () => {
    const id = await createPosition({ ...deputy, applicableOrganizationId: sec });
    expectBizError(
      await update(id, { applicableOrganizationId: null, expectedApplicableOrganizationId: sec }),
      BizCode.POSITION_SCOPE_INVALID,
    );
    // 即使类型规则允许免归属也不能绕过专属职务的直接关系。
    const rule = await post('position-rules', {
      nodeTypeCode: type,
      positionId: id,
      requireMembership: false,
      maxCount: 2,
    });
    expect(rule.status).toBe(201);
    const m = await member('POS-SEC');
    await db.memberOrganizationMembership.createMany({
      data: [
        { memberId: m.id, organizationId: apd, membershipType: 'PRIMARY' },
        { memberId: m.id, organizationId: root, membershipType: 'SECONDARY' },
        { memberId: m.id, organizationId: sec, membershipType: 'SUPPORT' },
      ],
    });
    const item = { memberId: m.id, positionId: id, startedAt, isConcurrent: true };
    const assign = (organizationId: string) =>
      post('organizations/' + organizationId + '/position-assignments', item);
    const preview = (organizationId: string) =>
      post('position-assignments/preview', { ...item, organizationId });
    const batch = (phase: string) =>
      post('announcement-import/' + phase, {
        positions: ['APD', 'SEC'].map((orgCode) => ({
          memberNo: m.memberNo,
          orgCode,
          positionCode: deputy.code,
          startedAt,
          isConcurrent: true,
        })),
      });
    const blocked = (bizCode: number) =>
      expect.objectContaining({
        status: 'blocked',
        reasons: [expect.objectContaining({ bizCode })],
      });
    expect((await preview(apd)).body.data).toMatchObject({
      valid: false,
      violations: [{ bizCode: 32028 }],
    });
    expectBizError(await assign(apd), BizCode.POSITION_ASSIGNMENT_SCOPE_MISMATCH);
    expect((await preview(sec)).body.data).toMatchObject({
      valid: false,
      violations: [{ bizCode: 32025 }],
    });
    expectBizError(await assign(sec), BizCode.POSITION_ASSIGNMENT_MEMBERSHIP_REQUIRED);
    for (const phase of ['preview', 'execute']) {
      expect((await batch(phase)).body.data.positions).toEqual([blocked(32028), blocked(32025)]);
    }
    await db.memberOrganizationMembership.updateMany({
      where: { memberId: m.id, organizationId: sec },
      data: { membershipType: 'SECONDARY' },
    });
    expect((await preview(sec)).body.data.valid).toBe(true);
    expect((await batch('preview')).body.data.positions).toEqual([
      blocked(32028),
      expect.objectContaining({ status: 'ok' }),
    ]);
    expect(await db.organizationPositionAssignment.count({ where: { positionId: id } })).toBe(0);
    expect((await batch('execute')).body.data.positions).toEqual([
      blocked(32028),
      expect.objectContaining({ status: 'ok' }),
    ]);
    expect(
      await db.organizationPositionAssignment.findMany({ where: { positionId: id } }),
    ).toMatchObject([{ organizationId: sec, memberId: m.id, isConcurrent: true }]);
    expect(
      await db.memberOrganizationMembership.findFirstOrThrow({
        where: { memberId: m.id, membershipType: 'PRIMARY' },
      }),
    ).toMatchObject({ organizationId: apd });
    const openId = await createPosition({
      code: 'other-role',
      name: '其他岗',
      categoryCode: 'STAFF',
    });
    await post('position-rules', { nodeTypeCode: type, positionId: openId });
    const other = await post('organizations/' + apd + '/position-assignments', {
      ...item,
      positionId: openId,
    });
    expect(other.status).toBe(201);
    expectBizError(
      await update(openId, {
        applicableOrganizationId: sec,
        expectedApplicableOrganizationId: null,
      }),
      BizCode.POSITION_SCOPE_CONFLICT,
    );
  });
});
