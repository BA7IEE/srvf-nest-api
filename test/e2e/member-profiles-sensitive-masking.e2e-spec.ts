import type { INestApplication } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import type { AuditMeta } from '../../src/modules/audit-logs/audit-logs.types';
import { MemberProfilesService } from '../../src/modules/member-profiles/member-profiles.service';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// member-profiles 敏感字段分级 masking(第三轮全仓 review v0.38.0 §F&A-3)。
// service-level e2e(沿 organizations-audit-characterization 范式):app.get(Service) 直调,构造不同 actor payload。
//
// 分级:入口码 member-profile.read.record 仍是门闸;documentNumber / mobile 明文需更严的
// member-profile.read.sensitive。覆盖 3 出口(findOne / create 回显 / update 回显)× 三类 actor:
//   - SUPER_ADMIN → 明文(rbac.can 短路)
//   - 持 read.record + create/update.record 但**无** read.sensitive → 掩码
//   - 持 read.record + read.sensitive → 明文
// R13:证件号 / 手机号一律合成占位,非真实。

const PLAIN_ID = '110101199001011234'; // 18 位合成证件号
const PLAIN_MOBILE = '13800000001';
const MASKED_ID = '110101********1234'; // maskIdCard(18 位):前 6 + 8*'*' + 后 4
const MASKED_MOBILE = '138****0001'; // maskPhone(11 位)
const AUDIT_META: AuditMeta = {
  requestId: 'e2e-member-profile-read',
  ip: null,
  ua: 'jest',
};

describe('member-profiles sensitive masking (F&A-3)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let service: MemberProfilesService;
  let saPayload: CurrentUserPayload;
  let recordOnlyPayload: CurrentUserPayload; // read/create/update.record,无 read.sensitive → 掩码
  let sensitivePayload: CurrentUserPayload; // read.record + read.sensitive → 明文

  let memberSeq = 0;
  async function newMember(): Promise<string> {
    memberSeq += 1;
    const m = await prisma.member.create({
      data: { memberNo: `mp-mask-m${memberSeq}`, ...memberIdentityData(`MPMask${memberSeq}`) },
      select: { id: true },
    });
    return m.id;
  }

  // 直连 prisma 建 profile(绕过 dict 校验;findOne 路径用),明文入库。
  async function seedProfile(memberId: string): Promise<void> {
    await prisma.memberProfile.create({
      data: {
        memberId,
        genderCode: 'male',
        birthDate: new Date('1990-01-01T00:00:00.000Z'),
        documentTypeCode: 'id-card',
        documentNumber: PLAIN_ID,
        mobile: PLAIN_MOBILE,
        email: 'mask@test.local',
        privacyConsentSigned: true,
      },
    });
  }

  // 建 role + 绑定指定 codes + GLOBAL RoleBinding 给新 USER,返回其 payload(判权读源 = GLOBAL RoleBinding)。
  async function seedActor(username: string, codes: string[]): Promise<CurrentUserPayload> {
    const user = await prisma.user.create({
      data: {
        username,
        passwordHash: '$2a$10$dummy-hash-not-used',
        role: Role.USER,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    const role = await prisma.rbacRole.create({
      data: { code: `mp-mask-role-${username}`, displayName: username },
      select: { id: true },
    });
    for (const code of codes) {
      const [module, action, resourceType] = code.split('.');
      const perm = await prisma.permission.upsert({
        where: { code },
        update: {},
        create: { code, module, action, resourceType },
        select: { id: true },
      });
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: perm.id } });
    }
    await prisma.roleBinding.create({
      data: {
        principalType: 'USER',
        principalId: user.id,
        roleId: role.id,
        scopeType: 'GLOBAL',
        status: 'ACTIVE',
      },
    });
    return {
      id: user.id,
      username,
      role: Role.USER,
      status: UserStatus.ACTIVE,
      memberId: null,
    };
  }

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    service = app.get(MemberProfilesService);

    const sa = await prisma.user.create({
      data: {
        username: 'mp-mask-sa',
        passwordHash: '$2a$10$dummy-hash-not-used',
        role: Role.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    saPayload = {
      id: sa.id,
      username: 'mp-mask-sa',
      role: Role.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      memberId: null,
    };

    recordOnlyPayload = await seedActor('mp-mask-record', [
      'member-profile.read.record',
      'member-profile.create.record',
      'member-profile.update.record',
    ]);
    sensitivePayload = await seedActor('mp-mask-sensitive', [
      'member-profile.read.record',
      'member-profile.create.record',
      'member-profile.update.record',
      'member-profile.read.sensitive',
    ]);

    // create / update 路径需 dict gender + document_type(status 默认 ACTIVE)。
    const genderType = await prisma.dictType.create({
      data: { code: 'gender', label: '性别' },
      select: { id: true },
    });
    await prisma.dictItem.create({ data: { typeId: genderType.id, code: 'male', label: '男' } });
    const docType = await prisma.dictType.create({
      data: { code: 'document_type', label: '证件类型' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: docType.id, code: 'id-card', label: '身份证' },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  // ============ A. findOne ============
  describe('A. findOne 分级', () => {
    it('A1. 无 read.sensitive → documentNumber / mobile 掩码;其余字段明文', async () => {
      const memberId = await newMember();
      await seedProfile(memberId);
      const dto = await service.findOne(memberId, recordOnlyPayload, AUDIT_META);
      expect(dto).not.toBeNull();
      expect(dto!.documentNumber).toBe(MASKED_ID);
      expect(dto!.mobile).toBe(MASKED_MOBILE);
      // issue #1048 T1:realName 已搬到 Member 主档,不再属于档案 DTO ——
      // 「非敏感字段不掩码」这条不变量改用同档次的 genderCode 承载(仍在本 DTO 内)。
      expect(dto!.genderCode).toBe('male');
      // 十项收口刀D「全收紧」:生日/座机/网络联系方式/医疗字段无 sensitive 码时一律 null
      expect(dto!.email).toBeNull();
      expect(dto!.birthDate).toBeNull();
      expect(dto!.landline).toBeNull();
      expect(dto!.medicalNotes).toBeNull();
    });

    it('A2. 持 read.sensitive → documentNumber / mobile 明文', async () => {
      const memberId = await newMember();
      await seedProfile(memberId);
      const dto = await service.findOne(memberId, sensitivePayload, AUDIT_META);
      expect(dto!.documentNumber).toBe(PLAIN_ID);
      expect(dto!.mobile).toBe(PLAIN_MOBILE);
      // 刀D:持 sensitive 者生日/邮箱等全明文
      expect(dto!.email).toBe('mask@test.local');
      expect(dto!.birthDate).toEqual(new Date('1990-01-01T00:00:00.000Z'));
    });

    it('A3. SUPER_ADMIN → 明文(rbac.can 短路)', async () => {
      const memberId = await newMember();
      await seedProfile(memberId);
      const dto = await service.findOne(memberId, saPayload, AUDIT_META);
      expect(dto!.documentNumber).toBe(PLAIN_ID);
      expect(dto!.mobile).toBe(PLAIN_MOBILE);
    });

    it('A4. member 有但无 profile → null(不因掩码报错)', async () => {
      const memberId = await newMember();
      const dto = await service.findOne(memberId, recordOnlyPayload, AUDIT_META);
      expect(dto).toBeNull();
    });
  });

  const protocol = { writeProtocol: 'profile-v2' } as const;
  const edit = { ...protocol, expectedRevision: 0 };

  // ============ B. create 回显分级 ============
  describe('B. create 回显分级', () => {
    function payload() {
      return {
        ...protocol,
        realName: 'Create Mask',
        genderCode: 'male',
        birthDate: '1992-02-02',
        documentTypeCode: 'id-card',
        documentNumber: PLAIN_ID,
        mobile: PLAIN_MOBILE,
        email: 'cmask@test.local',
        joinedDate: '2021-03-03',
        joinSourceCode: 'other',
        privacyConsentSigned: true,
      };
    }

    it('B1. 无 read.sensitive create → 回显掩码;库内仍明文', async () => {
      const memberId = await newMember();
      const dto = await service.create(memberId, payload(), recordOnlyPayload, AUDIT_META);
      expect(dto.documentNumber).toBe(MASKED_ID);
      expect(dto.mobile).toBe(MASKED_MOBILE);
      expect(dto.email).toBeNull(); // 刀D:回显同 findOne 分级
      expect(dto.birthDate).toBeNull();
      // 库内明文(掩码仅出口值变换,不改存储)
      const row = await prisma.memberProfile.findUniqueOrThrow({ where: { memberId } });
      expect(row.documentNumber).toBe(PLAIN_ID);
      expect(row.mobile).toBe(PLAIN_MOBILE);
    });

    it('B2. SUPER_ADMIN create → 回显明文', async () => {
      const memberId = await newMember();
      const dto = await service.create(memberId, payload(), saPayload, AUDIT_META);
      expect(dto.documentNumber).toBe(PLAIN_ID);
      expect(dto.mobile).toBe(PLAIN_MOBILE);
    });
  });

  // ============ C. update 回显分级 ============
  describe('C. update 回显分级', () => {
    it('C1. 无 read.sensitive update → 回显掩码', async () => {
      const memberId = await newMember();
      await seedProfile(memberId);
      const dto = await service.update(
        memberId,
        { ...edit, major: '测绘' },
        recordOnlyPayload,
        AUDIT_META,
      );
      expect(dto.major).toBe('测绘');
      expect(dto.sensitiveMasked).toBe(true);
      expect(await prisma.memberProfile.findUniqueOrThrow({ where: { memberId } })).toMatchObject({
        major: '测绘',
        documentNumber: PLAIN_ID,
        mobile: PLAIN_MOBILE,
        email: 'mask@test.local',
      });
      expect(dto.documentNumber).toBe(MASKED_ID);
      expect(dto.mobile).toBe(MASKED_MOBILE);
    });

    it.each([
      { birthDate: null },
      { email: null },
      { documentTypeCode: null },
      { documentNumber: MASKED_ID },
      { documentNumber: null },
      { mobile: '13800009990' },
      { medicalNotes: null },
    ])('无敏感权限不能覆盖、解绑或清空脱敏资料 %#', async (data) => {
      const memberId = await newMember();
      await seedProfile(memberId);
      const before = await prisma.memberProfile.findUniqueOrThrow({ where: { memberId } });
      await expect(
        service.update(
          memberId,
          { ...edit, ...data, major: '一同回滚' },
          recordOnlyPayload,
          AUDIT_META,
        ),
      ).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
      expect(await prisma.memberProfile.findUniqueOrThrow({ where: { memberId } })).toEqual(before);
    });

    it('仅补空值先验明文权限，真实空与隐藏有值均拒绝敏感字段，不泄露是否存在', async () => {
      for (const known of [false, true]) {
        const memberId = await newMember();
        if (known) await seedProfile(memberId);
        else await prisma.memberProfile.create({ data: { memberId, volunteerNo: 'SYN-V' } });
        const before = await prisma.memberProfile.findUniqueOrThrow({ where: { memberId } });
        const masked = await service.findOne(memberId, recordOnlyPayload, AUDIT_META);
        expect(masked).toMatchObject({ sensitiveMasked: true, birthDate: null });
        await expect(
          service.update(
            memberId,
            { ...protocol, writeMode: 'fill_empty', birthDate: '1999-01-01', major: '不写入' },
            recordOnlyPayload,
            AUDIT_META,
          ),
        ).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
        expect(await prisma.memberProfile.findUniqueOrThrow({ where: { memberId } })).toEqual(
          before,
        );
      }
    });

    it('只有修改码不能借 PATCH 读取档案，空提交仍按读取审计', async () => {
      const memberId = await newMember();
      await seedProfile(memberId);
      const writer = await seedActor('update-only', ['member-profile.update.record']);
      await expect(service.update(memberId, edit, writer, AUDIT_META)).rejects.toMatchObject({
        biz: BizCode.RBAC_FORBIDDEN,
      });
      const before = await prisma.memberProfile.findUniqueOrThrow({ where: { memberId } });
      await service.update(memberId, edit, recordOnlyPayload, AUDIT_META);
      expect(await prisma.memberProfile.findUniqueOrThrow({ where: { memberId } })).toEqual(before);
      expect(await prisma.auditLog.findMany({ where: { resourceId: before.id } })).toMatchObject([
        {
          event: 'profile.read.other',
          context: { extra: { operation: 'unchanged', maskLevel: 'masked' } },
        },
      ]);
    });

    it('C2. 持 read.sensitive update → 回显明文', async () => {
      const memberId = await newMember();
      await seedProfile(memberId);
      const dto = await service.update(
        memberId,
        { ...edit, major: '测绘2' },
        sensitivePayload,
        AUDIT_META,
      );
      expect(dto.documentNumber).toBe(PLAIN_ID);
      expect(dto.mobile).toBe(PLAIN_MOBILE);
    });
  });
});
