import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import type { INestApplication } from '@nestjs/common';
import { AttachmentAccessLevel, Role } from '@prisma/client';
import request from 'supertest';
import appConfig from '../../src/config/app.config';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { AttachmentStorageOrchestrator } from '../../src/modules/attachments/attachment-storage-orchestrator';
import { isDerivedAttachmentKey } from '../../src/modules/attachments/attachment-key-format';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { conformingAttachmentKey } from '../helpers/attachment-key';
import { expectBizError } from '../helpers/biz-code.assert';
import { attachmentBytesForMime } from '../helpers/file-fixtures';
import { httpServer } from '../helpers/http-server';
import {
  seedCertificateStandard,
  type SeededCertificateStandard,
} from '../fixtures/certificate-standard.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// V2.x C-7 attachments 实施 PR #6b(2026-05-15):attachments 主模块 e2e。
// 沿 D7-attachments v1.0 §5.1 / §6 + 用户 PR #6b 14 项 Q 拍板。
//
// 覆盖(用户 Step 2 拍板 e2e 28+ 用例):
// - 7 端点主成功路径(POST / GET list / GET by-owner / GET me/uploaded / GET :id / PATCH :id / DELETE :id)
// - 权限边界:UNAUTHORIZED(40100;无 token)/ RBAC_FORBIDDEN(30100;无权写)/
//   ATTACHMENT_NOT_FOUND(13001;读路径无权混不存在;Q13)
// - SUPER_ADMIN 短路通过(任何 .self/.other 操作)
// - .self / .other ownership 区分(member-owned attachment;currentUser.memberId 匹配则 self,否则 other)
// - certificate ownership:Service 层先查 Certificate.memberId 再判 self/other
// - activity 粗粒度判权(无 self/other 后缀)
// - ownerType 双层校验(13010):非法字符串 / enum 不在 / 配置表不在 / 配置表 INACTIVE
// - ownerId 真实性校验(13011):cuid 不存在 / 已软删
// - mime 白名单(13012):系统级黑名单(application/zip / video/*) / 非配置白名单
// - mime 白名单 hit:typeConfig.defaultMimeWhitelist 命中 / mime_config override 命中
// - size 上限校验(13013):exceeds size_limit_config / exceeds typeConfig.defaultMaxSizeBytes
// - PII 检测(13015):身份证号在 originalName / description / tags 任一字段
// - PATCH 字段白名单(forbidNonWhitelisted 拒绝 key / ownerType / ownerId / uploadedBy / id / 时间戳)
// - PATCH 4 允许字段(description / accessLevel / tags / expireAt)成功路径
// - DELETE 物理删:删后再查 → 13001
// - List total 按可见数量返(Q12 v1.0:不泄露不可见资源数)
// - List filter:ownerType / ownerId / uploadedBy / mime / accessLevel / tags(OR 语义)
// - by-owner ownerType + ownerId 必填校验(BAD_REQUEST)
// - me/uploaded:自动按 uploadedBy = currentUser.id 筛(不走 RBAC)
// - accessUrl 占位:Q14 v1.0 Provider 接通前恒返 null

const SUPER_USERNAME = 'attach-su';
const ADMIN_USERNAME = 'attach-adm';
const SELF_USERNAME = 'attach-self'; // 绑定 memberA 的 USER
const OTHER_USERNAME = 'attach-other'; // 绑定 memberB 的 USER(member 角色)
const NO_MEMBER_USERNAME = 'attach-nomember'; // 未绑定 member 的 USER

// 沿 D7-attachments v1.0 §6.1 + Q1 v1.0:member 角色绑定 9 条权限点。
const MEMBER_ROLE_PERMISSION_CODES = [
  'attachment.upload.member.self',
  'attachment.view.member.self',
  'attachment.update.member.self',
  'attachment.delete.member.self',
  'attachment.upload.certificate.self',
  'attachment.view.certificate.self',
  'attachment.update.certificate.self',
  'attachment.delete.certificate.self',
  'attachment.view.activity',
] as const;

// 20 条 attachment.* permission code(沿 D7-attachments v1.0 §6.1)
const ATTACHMENT_PERMISSION_CODES = [
  ...MEMBER_ROLE_PERMISSION_CODES,
  'attachment.upload.member.other',
  'attachment.view.member.other',
  'attachment.update.member.other',
  'attachment.delete.member.other',
  'attachment.upload.certificate.other',
  'attachment.view.certificate.other',
  'attachment.update.certificate.other',
  'attachment.delete.certificate.other',
  'attachment.upload.activity',
  'attachment.update.activity',
  'attachment.delete.activity',
] as const;

describe('attachments 主模块', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let certStd: SeededCertificateStandard;
  let localRoot: string;
  let envPrefix: string;

  let superAuth: string;
  let adminAuth: string;
  let selfAuth: string;
  let otherAuth: string;
  let noMemberAuth: string;

  let memberA: { id: string };
  let memberB: { id: string };
  let activity: { id: string };
  let certificateA: { id: string }; // memberA 持有
  let contentA: { id: string }; // review #484 G29:content-image/content-file F2 矩阵复跑用 owner
  let typeConfigMember: { id: string };
  let typeConfigCertificate: { id: string };

  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    certStd = await seedCertificateStandard(prisma);

    // ============ 1. 创建 User ============
    await createTestUser(app, {
      username: SUPER_USERNAME,
      role: Role.SUPER_ADMIN,
    });
    await createTestUser(app, { username: ADMIN_USERNAME, role: Role.ADMIN });
    const selfUser = await createTestUser(app, { username: SELF_USERNAME });
    const otherUser = await createTestUser(app, { username: OTHER_USERNAME });
    await createTestUser(app, { username: NO_MEMBER_USERNAME });

    // ============ 2. 创建 Organization / Member / 绑定 user / Activity / Certificate ============
    const org = await prisma.organization.create({
      data: { name: 'TestOrg', nodeTypeCode: 'team', sortOrder: 0 },
      select: { id: true },
    });
    memberA = await prisma.member.create({
      data: { memberNo: 'M-A001', ...memberIdentityData('MemberA') },
      select: { id: true },
    });
    memberB = await prisma.member.create({
      data: { memberNo: 'M-B001', ...memberIdentityData('MemberB') },
      select: { id: true },
    });
    // 绑定 User.memberId
    await prisma.user.update({ where: { id: selfUser.id }, data: { memberId: memberA.id } });
    await prisma.user.update({ where: { id: otherUser.id }, data: { memberId: memberB.id } });

    activity = await prisma.activity.create({
      data: {
        title: 'TestActivity',
        activityTypeCode: 'training',
        organizationId: org.id,
        startAt: new Date('2026-06-01T09:00:00Z'),
        endAt: new Date('2026-06-01T18:00:00Z'),
        location: 'TestLocation',
        statusCode: 'published',
      },
      select: { id: true },
    });

    certificateA = await prisma.certificate.create({
      data: {
        memberId: memberA.id,
        // PR-4b:直插证书须给齐 standardId / recognitionPolicyId / sourceCode(NOT NULL)。
        ...certStd.certificateColumns,
        issuingOrg: 'TestOrg',
        issuedAt: new Date('2026-01-01'),
        certStatusCode: 'pending',
      },
      select: { id: true },
    });

    // review #484 G29:F2 矩阵复跑覆盖 content-image/content-file 需要一个真实 Content owner
    // (assertOwnerExists 对这两个 ownerType 查 contents 表)。直建 Prisma 行,不经 service DTO 校验。
    contentA = await prisma.content.create({
      data: {
        title: 'TestContent',
        body: 'test body',
        contentTypeCode: 'announcement',
        statusCode: 'draft',
        visibilityCode: 'public',
      },
      select: { id: true },
    });

    // ============ 3. 创建 type config(member / certificate / activity)+ mime + size ============
    typeConfigMember = await prisma.attachmentTypeConfig.create({
      data: {
        code: 'member',
        displayName: '队员证件照',
        ownerTable: 'member',
        defaultMaxSizeBytes: 5_242_880,
        defaultMimeWhitelist: ['image/jpeg', 'image/png'],
      },
      select: { id: true },
    });
    typeConfigCertificate = await prisma.attachmentTypeConfig.create({
      data: {
        code: 'certificate',
        displayName: '队员资质证件',
        ownerTable: 'certificate',
        defaultMaxSizeBytes: 5_242_880,
        defaultMimeWhitelist: ['image/jpeg', 'application/pdf'],
      },
      select: { id: true },
    });
    await prisma.attachmentTypeConfig.create({
      data: {
        code: 'activity',
        displayName: '活动现场照',
        ownerTable: 'activity',
        defaultMaxSizeBytes: 10_485_760,
        defaultMimeWhitelist: ['image/jpeg'],
      },
    });
    // review #484 G29:content-image/content-file 两 type config(镜像 content-admin.e2e-spec.ts
    // seedContentPrereqs 写法),供下方 F2 矩阵复跑使用。
    await prisma.attachmentTypeConfig.create({
      data: {
        code: 'content-image',
        displayName: '内容图片',
        ownerTable: 'contents',
        defaultMaxSizeBytes: 10_485_760,
        defaultMimeWhitelist: ['image/jpeg', 'image/png'],
      },
    });
    await prisma.attachmentTypeConfig.create({
      data: {
        code: 'content-file',
        displayName: '内容文件附件',
        ownerTable: 'contents',
        defaultMaxSizeBytes: 20_971_520,
        defaultMimeWhitelist: ['application/pdf'],
      },
    });

    // ============ 4. 注入 RBAC seed(20 条 permission + member 角色 + 9 条 RolePermission) ============
    for (const code of ATTACHMENT_PERMISSION_CODES) {
      const [m, a, r, scope] = code.split('.');
      await prisma.permission.upsert({
        where: { code },
        update: {},
        create: {
          code,
          module: m,
          action: a,
          resourceType: r,
          description: scope ? `${a} ${r}.${scope}` : `${a} ${r}`,
        },
      });
    }
    const memberRole = await prisma.rbacRole.upsert({
      where: { code: 'member' },
      update: {},
      create: {
        code: 'member',
        displayName: '队员',
        description: 'USER 内置角色 placeholder',
      },
      select: { id: true },
    });
    const memberRolePerms = await prisma.permission.findMany({
      where: { code: { in: [...MEMBER_ROLE_PERMISSION_CODES] } },
      select: { id: true, code: true },
    });
    for (const perm of memberRolePerms) {
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: memberRole.id, permissionId: perm.id } },
        update: {},
        create: { roleId: memberRole.id, permissionId: perm.id },
      });
    }
    // 给 selfUser / otherUser 绑定 member 角色;noMemberUser 不绑
    for (const u of [selfUser, otherUser]) {
      // 终态 scoped-authz PR6:判权读源 = global RoleBinding,故授予角色写 RoleBinding(USER, GLOBAL, ACTIVE)。
      await prisma.roleBinding.create({
        data: {
          principalType: 'USER',
          principalId: u.id,
          roleId: memberRole.id,
          scopeType: 'GLOBAL',
          status: 'ACTIVE',
        },
      });
    }

    // ============ 5. 登录拿 token ============
    superAuth = (await loginAs(app, SUPER_USERNAME)).authHeader;
    adminAuth = (await loginAs(app, ADMIN_USERNAME)).authHeader;
    selfAuth = (await loginAs(app, SELF_USERNAME)).authHeader;
    otherAuth = (await loginAs(app, OTHER_USERNAME)).authHeader;
    noMemberAuth = (await loginAs(app, NO_MEMBER_USERNAME)).authHeader;
    const cfg = app.get<{ env: string; storage: { localRoot: string } }>(appConfig.KEY);
    localRoot = cfg.storage.localRoot;
    envPrefix = cfg.env;
  });

  afterAll(async () => {
    await app.close();
  });

  // 每个 describe 块前清空 attachments 表(保留 type config / member / activity / cert fixtures)
  const truncateAttachments = async () => {
    // ⚠️ **不能用 `TRUNCATE ... CASCADE`**(issue #1055 T1 起)。
    // `User.avatarAttachmentId` 是指向 attachments 的外键 ⇒ `TRUNCATE "attachments" CASCADE`
    // 会**把 "User" 表一起清空**(TRUNCATE 的 CASCADE 按引用关系连坐,**不看 ON DELETE 规则**,
    // 所以 SetNull 在这里救不了)。后果是 beforeAll 里登录拿到的 token 全部失效,
    // 整个 spec 变成一片 401 —— 且错在"清表"这一步,读起来完全不像清表的锅。
    // `DELETE` 走 ON DELETE 规则:头像指针与标准照指针各自置空,User 行留存。
    await prisma.$executeRawUnsafe('DELETE FROM "attachments"');
  };

  // 帮助函数:构造一个合法的 POST body
  const buildBody = (overrides: Record<string, unknown> = {}): Record<string, unknown> => {
    const body = {
      key: conformingAttachmentKey(), // F2:服务端派生格式合规 key(原任意 key 已被 13014 校验拒)
      originalName: 'test.jpg',
      mime: 'image/jpeg',
      size: 100_000,
      ownerType: 'member',
      ownerId: memberA.id,
      ...overrides,
    };
    if (
      typeof body.key === 'string' &&
      typeof body.mime === 'string' &&
      typeof body.size === 'number' &&
      body.size >= 0 &&
      body.size <= 20_000_000 &&
      isDerivedAttachmentKey(body.key, envPrefix)
    ) {
      const filePath = resolve(localRoot, body.key);
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, attachmentBytesForMime(body.mime, body.size));
    }
    return body;
  };

  const createAvailableAttachmentViaApi = async (
    overrides: Record<string, unknown> = {},
  ): Promise<{ id: string; key: string }> => {
    const res = await request(httpServer(app))
      .post('/api/admin/v1/attachments')
      .set('Authorization', superAuth)
      .send(buildBody(overrides));
    expect(res.status).toBe(201);
    const created = res.body.data as { id: string; key: string };
    await expect(
      prisma.storageObject.findUnique({ where: { key: created.key } }),
    ).resolves.toMatchObject({
      state: 'available',
      resourceType: 'attachment',
      resourceId: created.id,
    });
    return created;
  };

  it('keeps a private activity attachment inaccessible to a different super admin', async () => {
    const owner = await createTestUser(app, {
      username: 'attach-draft-owner',
      role: Role.SUPER_ADMIN,
    });
    const member = await prisma.member.create({
      data: { memberNo: 'M-DRAFT01', ...memberIdentityData('DraftOwner') },
    });
    await prisma.user.update({ where: { id: owner.id }, data: { memberId: member.id } });
    const auth = (await loginAs(app, owner.username)).authHeader;
    const source = await prisma.activity.findUniqueOrThrow({
      where: { id: activity.id },
      select: { organizationId: true, startAt: true, endAt: true },
    });
    const draft = await prisma.activity.create({
      data: {
        ...source,
        title: 'Private',
        location: 'TestLocation',
        activityTypeCode: 'training',
        statusCode: 'draft',
        initiatorMemberId: member.id,
      },
    });
    const path = '/api/admin/v1/attachments';
    const ref = { ownerType: 'activity', ownerId: draft.id };
    const created = await request(httpServer(app))
      .post(path)
      .set('Authorization', auth)
      .send(buildBody(ref))
      .expect(201);
    const id = created.body.data.id as string;
    const detail = `${path}/${id}`;
    await request(httpServer(app)).get(detail).set('Authorization', auth).expect(200);
    for (const call of [
      request(httpServer(app)).get(detail),
      request(httpServer(app))
        .get(path + '/by-owner')
        .query(ref),
      request(httpServer(app)).patch(detail).send({ description: 'forbidden' }),
      request(httpServer(app)).delete(detail),
      request(httpServer(app)).post(path).send(buildBody(ref)),
    ])
      expectBizError(await call.set('Authorization', superAuth), BizCode.ATTACHMENT_NOT_FOUND);
    await expect(
      prisma.attachment.findMany({ where: ref, select: { id: true, description: true } }),
    ).resolves.toEqual([{ id, description: null }]);
    for (const statusCode of ['archived', 'cancelled']) {
      for (const wasPublished of [false, true]) {
        await prisma.activity.update({
          where: { id: draft.id },
          data: {
            statusCode,
            archivedFromStatusCode:
              statusCode === 'archived' ? (wasPublished ? 'published' : 'draft') : null,
            publishedAt: wasPublished ? source.startAt : null,
          },
        });
        const result = await request(httpServer(app)).get(detail).set('Authorization', superAuth);
        if (wasPublished) expect(result.body.data.id).toBe(id);
        else expectBizError(result, BizCode.ATTACHMENT_NOT_FOUND);
      }
    }
  });

  describe('activity media after a change of audience', () => {
    const path = '/api/admin/v1/attachments';
    const get = (url: string, auth: string) =>
      request(httpServer(app)).get(url).set('Authorization', auth);

    async function published(title: string) {
      const base = await prisma.activity.findUniqueOrThrow({
        where: { id: activity.id },
        select: { organizationId: true, startAt: true, endAt: true },
      });
      return prisma.activity.create({
        data: {
          ...base,
          title,
          activityTypeCode: 'training',
          statusCode: 'published',
          visibilityCode: 'internal',
          publishedAt: new Date(),
          location: 'Old place',
        },
      });
    }

    function observeSigning() {
      return jest
        .spyOn(app.get(AttachmentStorageOrchestrator), 'resolveDownloadUrl')
        .mockResolvedValue('synthetic-image');
    }

    it('filters different owners before count and offset, including an ended department membership', async () => {
      const restricted = await published('Department media');
      const accessible = await published('Team media');
      const ref = { ownerType: 'activity', ownerId: restricted.id };
      const tags = ['media-scope'];
      const attach = (ownerId: string) =>
        createAvailableAttachmentViaApi({
          ownerType: 'activity',
          ownerId,
          tags,
        });
      const membership = await prisma.memberOrganizationMembership.create({
        data: { memberId: memberA.id, organizationId: restricted.organizationId },
      });
      await prisma.memberOrganizationMembership.create({
        data: { memberId: memberB.id, organizationId: restricted.organizationId },
      });
      const sign = observeSigning();
      try {
        await prisma.activity.update({
          where: { id: restricted.id },
          data: { visibilityCode: 'department' },
        });
        const first = await attach(accessible.id);
        const cover = await attach(restricted.id);
        const second = await attach(accessible.id);
        await get(path + '/' + cover.id, selfAuth).expect(200);
        await prisma.memberOrganizationMembership.update({
          where: { id: membership.id },
          data: { status: 'ENDED', endedAt: new Date() },
        });
        const gallery = await attach(restricted.id);
        const body = await attach(restricted.id);
        await prisma.activity.update({
          where: { id: restricted.id },
          data: {
            coverAttachmentId: cover.id,
            coverImageKey: cover.key,
            galleryAttachmentIds: [gallery.id],
            galleryImageKeys: [gallery.key],
            content: { format: 'markdown', body: '![image](attachment:' + body.id + ')' },
          },
        });

        sign.mockClear();
        for (const item of [cover, gallery, body]) {
          expectBizError(await get(path + '/' + item.id, selfAuth), BizCode.ATTACHMENT_NOT_FOUND);
        }
        expectBizError(
          await get(path + '/by-owner', selfAuth).query(ref),
          BizCode.ATTACHMENT_NOT_FOUND,
        );
        const filtered = await get(path, selfAuth).query(ref).expect(200);
        expect(filtered.body.data).toMatchObject({ total: 0, items: [] });
        expect(sign).not.toHaveBeenCalled();

        for (const [index, expected] of [second, first, null].entries()) {
          sign.mockClear();
          const list = await get(path, selfAuth)
            .query({ tags: tags[0], page: index + 1, pageSize: 1 })
            .expect(200);
          expect(list.body.data).toMatchObject({
            total: 2,
            items: expected ? [{ id: expected.id, accessUrl: 'synthetic-image' }] : [],
          });
          expect(sign.mock.calls.map(([key]) => key)).toEqual(expected ? [expected.key] : []);
        }

        for (const reader of [otherAuth, superAuth]) {
          sign.mockClear();
          const list = await get(path + '/by-owner', reader)
            .query(ref)
            .expect(200);
          expect(list.body.data.total).toBe(3);
          expect(sign.mock.calls.map(([key]) => key).sort()).toEqual(
            [cover.key, gallery.key, body.key].sort(),
          );
        }
        await prisma.activity.update({
          where: { id: restricted.id },
          data: { visibilityCode: 'internal' },
        });
        sign.mockClear();
        await get(path + '/' + gallery.id, selfAuth).expect(200);
        expect(sign.mock.calls.map(([key]) => key)).toEqual([gallery.key]);
        sign.mockClear();
        expectBizError(await get(path + '/' + gallery.id, adminAuth), BizCode.ATTACHMENT_NOT_FOUND);
        expect(sign).not.toHaveBeenCalled();
      } finally {
        sign.mockRestore();
      }
    });

    it('keeps a scoped handler, an uploader and a file reader distinct across requests', async () => {
      const activity = await published('Scoped handling');
      const owner = { ownerType: 'activity', ownerId: activity.id };
      const actor = await createTestUser(app, { username: 'attach-scope' });
      const member = await prisma.member.create({
        data: { memberNo: 'M-SCOPE01', ...memberIdentityData('FileHandler') },
      });
      await prisma.user.update({ where: { id: actor.id }, data: { memberId: member.id } });
      const { authHeader } = await loginAs(app, actor.username);
      const principal = { principalId: actor.id, principalType: 'USER' } as const;
      const writer = await prisma.rbacRole.create({
        data: {
          code: 'media-writer',
          displayName: 'Media writer',
          rolePermissions: {
            create: [
              { permission: { connect: { code: 'attachment.upload.activity' } } },
              { permission: { connect: { code: 'attachment.update.activity' } } },
            ],
          },
        },
      });
      await prisma.roleBinding.create({
        data: { ...principal, roleId: writer.id, scopeType: 'GLOBAL' },
      });
      const sign = observeSigning();
      try {
        const upload = await request(httpServer(app))
          .post(path)
          .set('Authorization', authHeader)
          .send(buildBody(owner))
          .expect(201);
        const { id, key } = upload.body.data as { id: string; key: string };
        expect(upload.body.data.accessUrl).toBeNull();
        const details = path + '/' + id;
        const update = await request(httpServer(app))
          .patch(details)
          .set('Authorization', authHeader)
          .send({ description: 'metadata' })
          .expect(200);
        expect(update.body.data).toMatchObject({ description: 'metadata', accessUrl: null });
        expectBizError(await get(details, authHeader), BizCode.ATTACHMENT_NOT_FOUND);
        const denied = await get(path + '/by-owner', authHeader)
          .query(owner)
          .expect(200);
        expect(denied.body.data).toMatchObject({ total: 0, items: [] });
        expect(sign).not.toHaveBeenCalled();

        await prisma.activity.update({
          where: { id: activity.id },
          data: { coverImageKey: key, coverAttachmentId: id },
        });
        await prisma.activityRegistration.create({
          data: {
            activityId: activity.id,
            memberId: member.id,
            statusCode: 'pass',
            reviewedAt: new Date(),
          },
        });
        const mine = async (visible: boolean) => {
          sign.mockClear();
          const list = await get('/api/app/v1/my/activities', authHeader).expect(200);
          const history = await get('/api/app/v1/my/registrations', authHeader).expect(200);
          const url = visible ? 'synthetic-image' : null;
          expect(list.body.data).toMatchObject({
            total: 1,
            items: [{ activityId: activity.id, coverImageUrl: url }],
          });
          expect(history.body.data).toMatchObject({
            total: 1,
            items: [{ activityId: activity.id, activityCoverImageUrl: url }],
          });
          expect(sign.mock.calls.map(([k]) => k)).toEqual(visible ? [key, key] : []);
        };
        await mine(true);
        const reader = await prisma.rbacRole.findUniqueOrThrow({ where: { code: 'member' } });
        await prisma.roleBinding.create({
          data: { ...principal, roleId: reader.id, scopeType: 'GLOBAL' },
        });
        await get(details, authHeader).expect(200);
        await prisma.activity.update({
          where: { id: activity.id },
          data: { visibilityCode: 'department' },
        });
        await mine(false);
        expectBizError(await get(details, authHeader), BizCode.ATTACHMENT_NOT_FOUND);
        expect(sign).not.toHaveBeenCalled();

        // 部门外本人可凭仍有效的邀请取图。原先已录取的报名不能顶替缺少依据的接受。
        const pending = await prisma.activityInvitation.create({
          data: {
            activityId: activity.id,
            memberId: member.id,
            statusCode: 'pending',
            expiresAt: new Date('2099-01-01'),
          },
        });
        await mine(true);
        sign.mockClear();
        await get(details, authHeader).expect(200);
        expect(sign.mock.calls.map(([k]) => k)).toEqual([key]);
        sign.mockClear();
        const byOwner = await get(path + '/by-owner', authHeader)
          .query(owner)
          .expect(200);
        expect(byOwner.body.data).toMatchObject({
          total: 1,
          items: [{ id, accessUrl: 'synthetic-image' }],
        });
        expect(sign.mock.calls.map(([k]) => k)).toEqual([key]);
        await prisma.activityInvitation.update({
          where: { id: pending.id },
          data: { statusCode: 'accepted', respondedAt: new Date() },
        });
        await mine(false);
        expectBizError(await get(details, authHeader), BizCode.ATTACHMENT_NOT_FOUND);
        expectBizError(
          await get(path + '/by-owner', authHeader).query(owner),
          BizCode.ATTACHMENT_NOT_FOUND,
        );
        const filtered = await get(path, authHeader).query(owner).expect(200);
        expect(filtered.body.data).toMatchObject({ total: 0, items: [] });
        const emptyActivity = await published('Visible without attachments');
        const empty = await get(path + '/by-owner', authHeader)
          .query({ ownerType: 'activity', ownerId: emptyActivity.id })
          .expect(200);
        expect(empty.body.data).toMatchObject({ total: 0, items: [] });
        expect(sign).not.toHaveBeenCalled();

        const handler = await prisma.rbacRole.create({
          data: {
            code: 'media-activity-handler',
            displayName: 'Activity handler',
            rolePermissions: {
              create: {
                permission: {
                  connectOrCreate: {
                    where: { code: 'activity.update.record' },
                    create: {
                      code: 'activity.update.record',
                      module: 'activity',
                      action: 'update',
                      resourceType: 'record',
                    },
                  },
                },
              },
            },
          },
        });
        const grant = await prisma.roleBinding.create({
          data: {
            ...principal,
            roleId: handler.id,
            scopeType: 'ACTIVITY',
            scopeActivityId: activity.id,
          },
        });
        await mine(true);
        await get(details, authHeader).expect(200);
        await prisma.roleBinding.update({
          where: { id: grant.id },
          data: { status: 'ENDED', endedAt: new Date() },
        });
        await mine(false);
        expectBizError(await get(details, authHeader), BizCode.ATTACHMENT_NOT_FOUND);
        const result = await get(path, authHeader).query(owner).expect(200);
        expect(result.body.data).toMatchObject({ total: 0, items: [] });
        expect(sign).not.toHaveBeenCalled();
      } finally {
        sign.mockRestore();
      }
    });

    it('keeps pass records but checks each person’s current invitation before signing or showing a place', async () => {
      const event = await published('Invitation media');
      const activityId = event.id;
      const ref = { ownerType: 'activity', ownerId: activityId };
      const registrations = await Promise.all(
        [memberA, memberB].map(({ id }) =>
          prisma.activityRegistration.create({
            data: { memberId: id, activityId, statusCode: 'pass', reviewedAt: new Date() },
          }),
        ),
      );
      const sign = observeSigning();
      try {
        const original = await createAvailableAttachmentViaApi(ref);
        const images = [original];
        const currentPlace = 'New meeting place';
        const read = async (i: number, visible: boolean, place: string) => {
          const image = images[images.length - 1];
          const details = path + '/' + image.id;
          const auth = i === 0 ? selfAuth : otherAuth;
          const reg = registrations[i];
          sign.mockClear();
          const mine = await get('/api/app/v1/my/activities', auth)
            .query({ registrationStatusCode: 'pass' })
            .expect(200);
          expect(mine.body.data).toMatchObject({
            total: 1,
            items: [
              {
                activityId,
                myRegistrationId: reg.id,
                myRegistrationStatusCode: 'pass',
                myRegisteredAt: reg.registeredAt.toISOString(),
                coverImageUrl: visible ? 'synthetic-image' : null,
                location: place,
              },
            ],
          });
          const history = await get('/api/app/v1/my/registrations', auth)
            .query({ statusCode: 'pass' })
            .expect(200);
          expect(history.body.data).toMatchObject({
            total: 1,
            items: [
              {
                activityId,
                id: reg.id,
                statusCode: 'pass',
                registeredAt: reg.registeredAt.toISOString(),
                activityCoverImageUrl: visible ? 'synthetic-image' : null,
              },
            ],
          });
          expect(JSON.stringify([mine.body.data, history.body.data])).not.toContain(
            'Private supplement',
          );
          expect(sign.mock.calls.map(([key]) => key)).toEqual(
            visible ? [image.key, image.key] : [],
          );
          sign.mockClear();
          const item = await get(details, auth);
          const byOwner = await get(path + '/by-owner', auth).query(ref);
          const all = await get(path, auth).query(ref).expect(200);
          expect(all.body.data.total).toBe(visible ? images.length : 0);
          if (visible) {
            expect(item.body.data).toMatchObject({ id: image.id, accessUrl: 'synthetic-image' });
            expect(byOwner.body.data.total).toBe(images.length);
            expect(byOwner.body.data.items.map((row: { id: string }) => row.id).sort()).toEqual(
              images.map((row) => row.id).sort(),
            );
          } else {
            expectBizError(item, BizCode.ATTACHMENT_NOT_FOUND);
            expectBizError(byOwner, BizCode.ATTACHMENT_NOT_FOUND);
          }
          const expected = [image.key, ...images.flatMap(({ key }) => [key, key])];
          expect(sign.mock.calls.map(([key]) => key).sort()).toEqual(
            visible ? expected.sort() : [],
          );
        };

        await prisma.activity.update({
          where: { id: activityId },
          data: { coverImageKey: original.key, coverAttachmentId: original.id },
        });
        await read(0, true, event.location);
        const replacement = await createAvailableAttachmentViaApi(ref);
        images.push(replacement);
        await prisma.activity.update({
          where: { id: activityId },
          data: {
            visibilityCode: 'invitation',
            isPublicRegistration: false,
            coverImageKey: replacement.key,
            coverAttachmentId: replacement.id,
            location: currentPlace,
            locationSupplement: 'Private supplement',
          },
        });
        const invite = await prisma.activityInvitation.create({
          data: {
            activityId,
            memberId: memberB.id,
            statusCode: 'pending',
            expiresAt: new Date('2099-01-01'),
          },
        });
        await read(0, false, '');
        await read(1, true, currentPlace);
        await prisma.activityInvitation.update({
          where: { id: invite.id },
          data: { expiresAt: new Date('2020-01-01') },
        });
        await read(1, false, '');
        await prisma.activityInvitation.create({
          data: {
            activityId,
            memberId: memberA.id,
            statusCode: 'accepted',
            respondedAt: new Date(),
            expiresAt: new Date('2099-01-01'),
          },
        });
        await prisma.activityPlace.create({
          data: {
            activityId,
            roleCode: 'primary',
            name: 'Meeting place',
            addressText: currentPlace,
            visibilityCode: 'staff',
            checkInEligible: false,
          },
        });
        await read(0, true, '');
        for (const row of registrations) {
          await expect(
            prisma.activityRegistration.findUniqueOrThrow({ where: { id: row.id } }),
          ).resolves.toEqual(row);
        }
      } finally {
        sign.mockRestore();
      }
    });
  });

  // ============ 权限边界 ============

  describe('权限边界', () => {
    beforeAll(truncateAttachments);

    it('未登录 → 40100 UNAUTHORIZED', async () => {
      const res = await request(httpServer(app)).get('/api/admin/v1/attachments');
      expectBizError(res, BizCode.UNAUTHORIZED);
    });

    it('SUPER_ADMIN 短路:可创建 member 类附件(无须 RBAC 权限点)', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody());
      expect(res.status).toBe(201);
      expect(res.body.data.ownerType).toBe('member');
      // PR #90:accessUrl 由 storage Provider 生成;e2e 走 LocalProvider(storage_settings DB 空 → Router fallback)
      // → 返 `/uploads/<key>?expires=<ts>` 字符串(沿 PR #88 LocalProvider.generateDownloadUrl)
      expect(typeof res.body.data.accessUrl).toBe('string');
      expect(res.body.data.accessUrl).toMatch(/^\/uploads\//);
    });

    it('ADMIN 无 attachment.upload.*:被拒 30100 RBAC_FORBIDDEN', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', adminAuth)
        .send(buildBody());
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('member 角色用户上传本人(memberA)附件:.self 命中 → 成功', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', selfAuth)
        .send(buildBody());
      expect(res.status).toBe(201);
    });

    it('member 角色用户上传他人(memberB)附件:无 .other 权限 → 30100', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', selfAuth)
        .send(buildBody({ ownerId: memberB.id }));
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('无 memberId 绑定的 USER 上传本人附件:user.memberId=null,scope 退化为 other → 30100', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', noMemberAuth)
        .send(buildBody({ ownerId: memberA.id }));
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });
  });

  // ============ POST create ============

  describe('POST /api/admin/v1/attachments', () => {
    beforeEach(truncateAttachments);

    it('member 上传 certificate 类附件:Service 层先查 cert.memberId → .self 命中', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', selfAuth)
        .send(
          buildBody({
            ownerType: 'certificate',
            ownerId: certificateA.id,
            mime: 'application/pdf',
          }),
        );
      expect(res.status).toBe(201);
      expect(res.body.data.ownerType).toBe('certificate');
    });

    it('other(memberB)上传 certificateA(memberA)附件:Service 层 cert.memberId=memberA ≠ user.memberId=B → other → 30100', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', otherAuth)
        .send(
          buildBody({
            ownerType: 'certificate',
            ownerId: certificateA.id,
            mime: 'application/pdf',
          }),
        );
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('activity 类附件:member 角色持 attachment.view.activity 但**无 upload** → 30100', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', selfAuth)
        .send(buildBody({ ownerType: 'activity', ownerId: activity.id }));
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('SUPER_ADMIN 上传 activity 附件:短路通过', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ ownerType: 'activity', ownerId: activity.id }));
      expect(res.status).toBe(201);
    });

    it('ownerType 非法字符串 → 13010 ATTACHMENT_OWNER_TYPE_INVALID', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ ownerType: 'nonexistent' }));
      expectBizError(res, BizCode.ATTACHMENT_OWNER_TYPE_INVALID);
    });

    it('ownerType 配置表已软删 → 13010', async () => {
      // 先软删 certificate type config
      await prisma.attachmentTypeConfig.update({
        where: { id: typeConfigCertificate.id },
        data: { deletedAt: new Date() },
      });
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ ownerType: 'certificate', ownerId: certificateA.id }));
      expectBizError(res, BizCode.ATTACHMENT_OWNER_TYPE_INVALID);
      // 还原
      await prisma.attachmentTypeConfig.update({
        where: { id: typeConfigCertificate.id },
        data: { deletedAt: null },
      });
    });

    it('ownerId 不存在的 cuid → 13011 ATTACHMENT_OWNER_NOT_FOUND', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ ownerId: 'cl9z3a8b00000abcd1234efgh' }));
      expectBizError(res, BizCode.ATTACHMENT_OWNER_NOT_FOUND);
    });

    it('mime 系统级黑名单 application/zip → 13033', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ mime: 'application/zip' }));
      expectBizError(res, BizCode.ATTACHMENT_SYSTEM_MIME_BLOCKED);
    });

    it('mime 系统级黑名单通配 video/mp4 → 13033', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ mime: 'video/mp4' }));
      expectBizError(res, BizCode.ATTACHMENT_SYSTEM_MIME_BLOCKED);
    });

    it('mime 不在 typeConfig.defaultMimeWhitelist → 13012', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ mime: 'image/gif' }));
      expectBizError(res, BizCode.ATTACHMENT_MIME_NOT_ALLOWED);
    });

    it('mime 命中 attachment_mime_config override(ACTIVE) → 成功', async () => {
      const mimeConfig = await prisma.attachmentMimeConfig.create({
        data: { typeConfigId: typeConfigMember.id, mime: 'image/webp' },
      });
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ mime: 'image/webp' }));
      expect(res.status).toBe(201);
      await prisma.attachmentMimeConfig.delete({ where: { id: mimeConfig.id } });
    });

    it('size 超过 typeConfig.defaultMaxSizeBytes(5MB) → 13013', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ size: 10_000_000 }));
      expectBizError(res, BizCode.ATTACHMENT_SIZE_EXCEEDED);
    });

    it('size 超过 size_limit_config override → 13013', async () => {
      const sizeConfig = await prisma.attachmentSizeLimitConfig.create({
        data: { typeConfigId: typeConfigMember.id, maxSizeBytes: 1_000_000 },
      });
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ size: 2_000_000 }));
      expectBizError(res, BizCode.ATTACHMENT_SIZE_EXCEEDED);
      await prisma.attachmentSizeLimitConfig.delete({ where: { id: sizeConfig.id } });
    });

    it('PII 在 originalName(身份证号 18 位)→ 13015', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ originalName: '110101199001011234.jpg' }));
      expectBizError(res, BizCode.ATTACHMENT_PII_DETECTED);
    });

    it('PII 在 description → 13015', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ description: '身份证 11010119900101123X 已校对' }));
      expectBizError(res, BizCode.ATTACHMENT_PII_DETECTED);
    });

    it('PII 在 tags[*] → 13015', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ tags: ['ok', '110101199001011234'] }));
      expectBizError(res, BizCode.ATTACHMENT_PII_DETECTED);
    });

    it('DTO forbidNonWhitelisted 拒绝 uploadedBy / id → 40000', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send({ ...buildBody(), uploadedBy: 'fake', id: 'fake' });
      expectBizError(res, BizCode.BAD_REQUEST, { strictMessage: false });
    });

    it('成功路径返完整 DTO(含 accessUrl: string 走 LocalProvider;不含 checksum / etag)', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(
          buildBody({
            description: 'desc',
            tags: ['t1', 't2'],
            accessLevel: AttachmentAccessLevel.INTERNAL,
          }),
        );
      expect(res.status).toBe(201);
      const d = res.body.data;
      expect(d).toMatchObject({
        ownerType: 'member',
        ownerId: memberA.id,
        mime: 'image/jpeg',
        accessLevel: AttachmentAccessLevel.INTERNAL,
        tags: ['t1', 't2'],
        description: 'desc',
      });
      // PR #90:accessUrl 由 storage Provider 生成;e2e 走 LocalProvider → `/uploads/<key>?expires=<ts>`
      expect(typeof d.accessUrl).toBe('string');
      expect(d.accessUrl).toMatch(/^\/uploads\//);
      expect(d.checksum).toBeUndefined();
      expect(d.etag).toBeUndefined();
      expect(d.uploadedBy).toBeTruthy();
      expect(d.originalUploaderName).toBe(SUPER_USERNAME);
    });

    it('finding #9:旧 create 声明 image/jpeg 但对象字节为文本 → 13016,且不落库', async () => {
      const body = buildBody();
      const filePath = resolve(localRoot, body.key as string);
      writeFileSync(filePath, Buffer.alloc(body.size as number, 0x61));

      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(body);

      expectBizError(res, BizCode.ATTACHMENT_CONTENT_TYPE_MISMATCH);
      expect(await prisma.attachment.findUnique({ where: { key: body.key as string } })).toBeNull();
    });
  });

  describe('finding #11:expireAt 下载出口', () => {
    beforeEach(truncateAttachments);

    it('getById/list:过去时间不发 accessUrl；未来 / 未设置正常发', async () => {
      const expired = await createAvailableAttachmentViaApi({
        originalName: 'expired.jpg',
        size: 100,
        expireAt: '2000-01-01T00:00:00.000Z',
      });
      const future = await createAvailableAttachmentViaApi({
        originalName: 'future.jpg',
        size: 100,
        expireAt: '2286-01-01T00:00:00.000Z',
      });
      const unset = await createAvailableAttachmentViaApi({
        originalName: 'unset.jpg',
        size: 100,
        expireAt: null,
      });

      const detail = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/${expired.id}`)
        .set('Authorization', superAuth);
      expect(detail.status).toBe(200);
      expect(detail.body.data.accessUrl).toBeNull();

      const list = await request(httpServer(app))
        .get('/api/admin/v1/attachments?pageSize=100')
        .set('Authorization', superAuth);
      expect(list.status).toBe(200);
      const byId = new Map(
        (list.body.data.items as Array<{ id: string; accessUrl: string | null }>).map((item) => [
          item.id,
          item.accessUrl,
        ]),
      );
      expect(byId.get(expired.id)).toBeNull();
      expect(byId.get(future.id)).toMatch(/^\/uploads\//);
      expect(byId.get(unset.id)).toMatch(/^\/uploads\//);
    });
  });

  // ============ F2(#399):create key 派生格式校验(13014)============
  // 模式 A create() 此前直收客户端 raw key → `resolveAccessUrl(key)` 可对命名空间外任意
  // COS 对象签 signed URL(IDOR)。走 B:key 必须匹配
  // attachments/<envPrefix>/yyyy/mm/dd/<base64url≥16>.<ext>(envPrefix=test),否则 13014。
  describe('POST /api/admin/v1/attachments — F2 key 派生格式校验', () => {
    it('合规派生 key → 201', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ key: conformingAttachmentKey() }));
      expect(res.status).toBe(201);
    });

    it.each([
      ['短任意 key(旧 "k1" 式)', 'k1'],
      ['命名空间外(非 attachments/)', 'other/test/2026/05/15/Ab1_cD2-eF3gH4iJ.jpg'],
      ['envPrefix 不符(prod)', 'attachments/prod/2026/05/15/Ab1_cD2-eF3gH4iJ.jpg'],
      ['缺 day 段', 'attachments/test/2026/05/Ab1_cD2-eF3gH4iJ.jpg'],
      ['随机段 <16 字符', 'attachments/test/2026/05/15/short.jpg'],
      ['路径穿越', 'attachments/test/2026/05/15/../../../etc/passwd.jpg'],
    ])('非法 key(%s)→ 13014,且不落库', async (_label, badKey) => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments')
        .set('Authorization', superAuth)
        .send(buildBody({ key: badKey }));
      expectBizError(res, BizCode.ATTACHMENT_KEY_INVALID);
      // 校验早于 tx → 不落库
      const row = await prisma.attachment.findFirst({ where: { key: badKey } });
      expect(row).toBeNull();
    });

    // review #484 G29:此前 F2 六坏 key 矩阵只曾用 ownerType='member' 跑过;content-image/content-file
    // 走同一条 create() 校验链(F2 key 检查不区分 ownerType),此处复用同一矩阵 + ownerType 维度扩展,
    // 复核 content-* 未被特殊放行绕过 F2。mime 按各 ownerType 的 type config 白名单取值,避免在到达
    // key 校验前先被 mime 校验(step 5,早于 step 7.5 F2)拦截。
    it.each([
      ['content-image', '短任意 key(旧 "k1" 式)', 'k1'],
      [
        'content-image',
        '命名空间外(非 attachments/)',
        'other/test/2026/05/15/Ab1_cD2-eF3gH4iJ.jpg',
      ],
      ['content-image', 'envPrefix 不符(prod)', 'attachments/prod/2026/05/15/Ab1_cD2-eF3gH4iJ.jpg'],
      ['content-image', '缺 day 段', 'attachments/test/2026/05/Ab1_cD2-eF3gH4iJ.jpg'],
      ['content-image', '随机段 <16 字符', 'attachments/test/2026/05/15/short.jpg'],
      ['content-image', '路径穿越', 'attachments/test/2026/05/15/../../../etc/passwd.jpg'],
      ['content-file', '短任意 key(旧 "k1" 式)', 'k1'],
      ['content-file', '命名空间外(非 attachments/)', 'other/test/2026/05/15/Ab1_cD2-eF3gH4iJ.jpg'],
      ['content-file', 'envPrefix 不符(prod)', 'attachments/prod/2026/05/15/Ab1_cD2-eF3gH4iJ.jpg'],
      ['content-file', '缺 day 段', 'attachments/test/2026/05/Ab1_cD2-eF3gH4iJ.jpg'],
      ['content-file', '随机段 <16 字符', 'attachments/test/2026/05/15/short.jpg'],
      ['content-file', '路径穿越', 'attachments/test/2026/05/15/../../../etc/passwd.jpg'],
    ])(
      'content-* ownerType 同样受 F2 约束:非法 key(%s / %s)→ 13014,且不落库',
      async (ownerType, _label, badKey) => {
        const res = await request(httpServer(app))
          .post('/api/admin/v1/attachments')
          .set('Authorization', superAuth)
          .send(
            buildBody({
              ownerType,
              ownerId: contentA.id,
              key: badKey,
              mime: ownerType === 'content-file' ? 'application/pdf' : 'image/jpeg',
            }),
          );
        expectBizError(res, BizCode.ATTACHMENT_KEY_INVALID);
        const row = await prisma.attachment.findFirst({ where: { key: badKey, ownerType } });
        expect(row).toBeNull();
      },
    );

    it('模式 B 不受影响:upload-url 返回的服务端派生 key 通过 F2 校验(生成器↔校验器一致)', async () => {
      const res = await request(httpServer(app))
        .post('/api/admin/v1/attachments/upload-url')
        .set('Authorization', superAuth)
        .send({
          ownerType: 'member',
          ownerId: memberA.id,
          originalName: 'photo.jpg',
          mime: 'image/jpeg',
          sizeBytes: 1024,
        });
      expect(res.status).toBe(200);
      expect(isDerivedAttachmentKey(res.body.data.key as string, 'test')).toBe(true);
    });
  });

  // ============ GET list ============

  describe('GET /api/admin/v1/attachments', () => {
    let memberAtt: { id: string }; // memberA 附件
    let memberBAtt: { id: string }; // memberB 附件
    let certAtt: { id: string }; // memberA 的 certificate 附件
    let activityAtt: { id: string }; // activity 附件

    beforeAll(async () => {
      await truncateAttachments();
      memberAtt = await prisma.attachment.create({
        data: {
          key: conformingAttachmentKey(),
          originalName: 'a.jpg',
          mime: 'image/jpeg',
          size: 100,
          uploadedBy: (await prisma.user.findFirst({ where: { username: SUPER_USERNAME } }))!.id,
          ownerType: 'member',
          ownerId: memberA.id,
          tags: ['a', 'shared'],
        },
        select: { id: true },
      });
      memberBAtt = await prisma.attachment.create({
        data: {
          key: conformingAttachmentKey(),
          originalName: 'b.jpg',
          mime: 'image/jpeg',
          size: 100,
          uploadedBy: (await prisma.user.findFirst({ where: { username: SUPER_USERNAME } }))!.id,
          ownerType: 'member',
          ownerId: memberB.id,
          tags: ['b'],
        },
        select: { id: true },
      });
      certAtt = await prisma.attachment.create({
        data: {
          key: conformingAttachmentKey(),
          originalName: 'cert.pdf',
          mime: 'application/pdf',
          size: 100,
          uploadedBy: (await prisma.user.findFirst({ where: { username: SUPER_USERNAME } }))!.id,
          ownerType: 'certificate',
          ownerId: certificateA.id,
        },
        select: { id: true },
      });
      activityAtt = await prisma.attachment.create({
        data: {
          key: conformingAttachmentKey(),
          originalName: 'act.jpg',
          mime: 'image/jpeg',
          size: 100,
          uploadedBy: (await prisma.user.findFirst({ where: { username: SUPER_USERNAME } }))!.id,
          ownerType: 'activity',
          ownerId: activity.id,
        },
        select: { id: true },
      });
    });

    it('SUPER_ADMIN 看到全部 4 条', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attachments')
        .set('Authorization', superAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(4);
    });

    it('selfUser(memberA)只看到 .self 命中条 + activity.view 命中 = memberAtt + certAtt + activityAtt(3 条;Q12 v1.0 total 按可见数量)', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attachments')
        .set('Authorization', selfAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(3);
      const ids = (res.body.data.items as Array<{ id: string }>).map((i) => i.id);
      expect(ids).toContain(memberAtt.id);
      expect(ids).toContain(certAtt.id);
      expect(ids).toContain(activityAtt.id);
      expect(ids).not.toContain(memberBAtt.id);
    });

    it('list filter ownerType=activity:SUPER_ADMIN 仅看到 activityAtt', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attachments?ownerType=activity')
        .set('Authorization', superAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      expect(res.body.data.items[0].id).toBe(activityAtt.id);
    });

    it('list filter mime=application/pdf:SUPER_ADMIN 仅看到 certAtt', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attachments?mime=application/pdf')
        .set('Authorization', superAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
      expect(res.body.data.items[0].id).toBe(certAtt.id);
    });

    it('list filter tags=shared:OR 语义命中 memberAtt', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attachments?tags=shared')
        .set('Authorization', superAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(1);
    });

    it('list 分页 page=1&pageSize=2', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attachments?page=1&pageSize=2')
        .set('Authorization', superAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.items.length).toBe(2);
      expect(res.body.data.total).toBe(4);
    });
  });

  // ============ GET by-owner ============

  describe('GET /api/admin/v1/attachments/by-owner', () => {
    beforeAll(async () => {
      await truncateAttachments();
      // 给 memberA 创 2 条;memberB 创 1 条
      const superId = (await prisma.user.findFirst({ where: { username: SUPER_USERNAME } }))!.id;
      await prisma.attachment.createMany({
        data: [
          {
            key: conformingAttachmentKey(),
            originalName: 'a.jpg',
            mime: 'image/jpeg',
            size: 100,
            uploadedBy: superId,
            ownerType: 'member',
            ownerId: memberA.id,
          },
          {
            key: conformingAttachmentKey(),
            originalName: 'a2.jpg',
            mime: 'image/jpeg',
            size: 100,
            uploadedBy: superId,
            ownerType: 'member',
            ownerId: memberA.id,
          },
          {
            key: conformingAttachmentKey(),
            originalName: 'b.jpg',
            mime: 'image/jpeg',
            size: 100,
            uploadedBy: superId,
            ownerType: 'member',
            ownerId: memberB.id,
          },
        ],
      });
    });

    it('SUPER_ADMIN 查 memberA → 2 条', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/by-owner?ownerType=member&ownerId=${memberA.id}`)
        .set('Authorization', superAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(2);
    });

    it('selfUser 查 memberA → .self 命中 → 2 条', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/by-owner?ownerType=member&ownerId=${memberA.id}`)
        .set('Authorization', selfAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(2);
    });

    it('selfUser 查 memberB → .other 缺失 → total=0(Q12 v1.0)', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/by-owner?ownerType=member&ownerId=${memberB.id}`)
        .set('Authorization', selfAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(0);
    });

    it('缺 ownerType → BAD_REQUEST', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/by-owner?ownerId=${memberA.id}`)
        .set('Authorization', superAuth);
      expectBizError(res, BizCode.BAD_REQUEST, { strictMessage: false });
    });

    it('ownerId 不存在 → 13011', async () => {
      const res = await request(httpServer(app))
        .get(
          '/api/admin/v1/attachments/by-owner?ownerType=member&ownerId=cl9z3a8b00000abcd1234efgh',
        )
        .set('Authorization', superAuth);
      expectBizError(res, BizCode.ATTACHMENT_OWNER_NOT_FOUND);
    });

    it('ownerType 非法 → 13010', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/by-owner?ownerType=invalid&ownerId=${memberA.id}`)
        .set('Authorization', superAuth);
      expectBizError(res, BizCode.ATTACHMENT_OWNER_TYPE_INVALID);
    });
  });

  // Route B Phase 4e(2026-06-01):legacy GET /api/admin/v1/attachments/me/uploaded(orphan)已删除
  // (无生产消费者,未建 app/v1 替代;`listMyUploaded` service 保留为未来 app/v1/my/attachments
  // building block)。沿 docs/api-surface-migration-plan.md §3.3。

  // ============ GET /:id ============

  describe('GET /api/admin/v1/attachments/:id', () => {
    let memberAtt: { id: string };
    let memberBAtt: { id: string };

    beforeAll(async () => {
      await truncateAttachments();
      const superId = (await prisma.user.findFirst({ where: { username: SUPER_USERNAME } }))!.id;
      memberAtt = await prisma.attachment.create({
        data: {
          key: conformingAttachmentKey(),
          originalName: 'a.jpg',
          mime: 'image/jpeg',
          size: 100,
          uploadedBy: superId,
          ownerType: 'member',
          ownerId: memberA.id,
        },
        select: { id: true },
      });
      memberBAtt = await prisma.attachment.create({
        data: {
          key: conformingAttachmentKey(),
          originalName: 'b.jpg',
          mime: 'image/jpeg',
          size: 100,
          uploadedBy: superId,
          ownerType: 'member',
          ownerId: memberB.id,
        },
        select: { id: true },
      });
    });

    it('SUPER_ADMIN 查任意附件 → 成功', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/${memberAtt.id}`)
        .set('Authorization', superAuth);
      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(memberAtt.id);
    });

    it('selfUser 查本人附件 → 成功', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/${memberAtt.id}`)
        .set('Authorization', selfAuth);
      expect(res.status).toBe(200);
    });

    it('selfUser 查他人附件 → Q13 信息泄漏防御:返 13001', async () => {
      const res = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/${memberBAtt.id}`)
        .set('Authorization', selfAuth);
      expectBizError(res, BizCode.ATTACHMENT_NOT_FOUND);
    });

    it('id 不存在 → 13001', async () => {
      const res = await request(httpServer(app))
        .get('/api/admin/v1/attachments/cl9z3a8b00000abcd1234efgh')
        .set('Authorization', superAuth);
      expectBizError(res, BizCode.ATTACHMENT_NOT_FOUND);
    });
  });

  // ============ PATCH /:id ============

  describe('PATCH /api/admin/v1/attachments/:id', () => {
    let memberAtt: { id: string };
    let memberBAtt: { id: string };

    beforeEach(async () => {
      await truncateAttachments();
      memberAtt = await createAvailableAttachmentViaApi({
        originalName: 'a.jpg',
        size: 100,
        ownerType: 'member',
        ownerId: memberA.id,
      });
      memberBAtt = await createAvailableAttachmentViaApi({
        originalName: 'b.jpg',
        size: 100,
        ownerType: 'member',
        ownerId: memberB.id,
      });
    });

    it('selfUser 更新本人附件(description / tags / accessLevel / expireAt)→ 成功', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/attachments/${memberAtt.id}`)
        .set('Authorization', selfAuth)
        .send({
          description: 'updated',
          tags: ['t1'],
          accessLevel: AttachmentAccessLevel.PUBLIC,
          expireAt: '2099-01-01T00:00:00.000Z',
        });
      expect(res.status).toBe(200);
      expect(res.body.data.description).toBe('updated');
      expect(res.body.data.tags).toEqual(['t1']);
      expect(res.body.data.accessLevel).toBe(AttachmentAccessLevel.PUBLIC);
    });

    it('selfUser 更新他人附件 → 30100 RBAC_FORBIDDEN(写路径)', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/attachments/${memberBAtt.id}`)
        .set('Authorization', selfAuth)
        .send({ description: 'hack' });
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('id 不存在 → 13001', async () => {
      const res = await request(httpServer(app))
        .patch('/api/admin/v1/attachments/cl9z3a8b00000abcd1234efgh')
        .set('Authorization', superAuth)
        .send({ description: 'x' });
      expectBizError(res, BizCode.ATTACHMENT_NOT_FOUND);
    });

    it('PATCH 拒绝 key / ownerType / ownerId / uploadedBy → 40000', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/attachments/${memberAtt.id}`)
        .set('Authorization', superAuth)
        .send({ key: conformingAttachmentKey(), ownerType: 'activity' });
      expectBizError(res, BizCode.BAD_REQUEST, { strictMessage: false });
    });

    it('PATCH description 命中身份证号 → 13015', async () => {
      const res = await request(httpServer(app))
        .patch(`/api/admin/v1/attachments/${memberAtt.id}`)
        .set('Authorization', superAuth)
        .send({ description: '110101199001011234' });
      expectBizError(res, BizCode.ATTACHMENT_PII_DETECTED);
    });
  });

  // ============ DELETE /:id ============

  describe('DELETE /api/admin/v1/attachments/:id', () => {
    let memberAtt: { id: string };
    let memberBAtt: { id: string };

    beforeEach(async () => {
      await truncateAttachments();
      memberAtt = await createAvailableAttachmentViaApi({
        originalName: 'a.jpg',
        size: 100,
        ownerType: 'member',
        ownerId: memberA.id,
      });
      memberBAtt = await createAvailableAttachmentViaApi({
        originalName: 'b.jpg',
        size: 100,
        ownerType: 'member',
        ownerId: memberB.id,
      });
    });

    it('selfUser 删本人附件 → 成功(物理删;Q11 v1.0)', async () => {
      const res = await request(httpServer(app))
        .delete(`/api/admin/v1/attachments/${memberAtt.id}`)
        .set('Authorization', selfAuth);
      expect(res.status).toBe(200);
      // 物理删:再次 GET 返 13001
      const get = await request(httpServer(app))
        .get(`/api/admin/v1/attachments/${memberAtt.id}`)
        .set('Authorization', superAuth);
      expectBizError(get, BizCode.ATTACHMENT_NOT_FOUND);
    });

    it('selfUser 删他人附件 → 30100', async () => {
      const res = await request(httpServer(app))
        .delete(`/api/admin/v1/attachments/${memberBAtt.id}`)
        .set('Authorization', selfAuth);
      expectBizError(res, BizCode.RBAC_FORBIDDEN);
    });

    it('id 不存在 → 13001', async () => {
      const res = await request(httpServer(app))
        .delete('/api/admin/v1/attachments/cl9z3a8b00000abcd1234efgh')
        .set('Authorization', superAuth);
      expectBizError(res, BizCode.ATTACHMENT_NOT_FOUND);
    });

    it('未登录 → 40100', async () => {
      const res = await request(httpServer(app)).delete(
        `/api/admin/v1/attachments/${memberAtt.id}`,
      );
      expectBizError(res, BizCode.UNAUTHORIZED);
    });
  });
});
