import { Injectable } from '@nestjs/common';
import { DictItemStatus, DictTypeStatus, Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { maskIdCard, maskPhone } from '../../common/audit/mask-pii.util';
import {
  lockMembersForWrite,
  runMemberLinearizedTransaction,
} from '../../common/prisma/member-advisory-lock.util';
import { lockMemberLifecycle } from '../members/member-lifecycle-lock';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { buildProfileChanges } from './member-profile-write';
import { BizCode, type BizCodeEntry } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { PrismaService } from '../../database/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AuthzService } from '../authz/authz.service';
import { RbacService } from '../permissions/rbac.service';
import { CreateMemberProfileDto, PROFILE_WRITE_PROTOCOL } from './dto/create-member-profile.dto';
import { MemberProfileResponseDto } from './dto/member-profile-response.dto';
import { UpdateMemberProfileDto } from './dto/update-member-profile.dto';

// 集中定义对外 select。永不包含 deletedAt(软删除内部状态)。
// 必须与 MemberProfileResponseDto 同步维护。
const memberProfileSafeSelect = {
  id: true,
  memberId: true,
  revision: true,
  genderCode: true,
  birthDate: true,
  documentTypeCode: true,
  documentNumber: true,
  ethnicityCode: true,
  politicalStatusCode: true,
  isVeteran: true,
  maritalStatusCode: true,
  educationCode: true,
  major: true,
  workNatureCode: true,
  residenceArea: true,
  workArea: true,
  mobile: true,
  landline: true,
  email: true,
  qq: true,
  wechat: true,
  heightCm: true,
  weightKg: true,
  bloodTypeCode: true,
  eyesight: true,
  medicalNotes: true,
  hasVehicle: true,
  vehicleType: true,
  exerciseFrequencyCode: true,
  exerciseSportCode: true,
  exerciseMethods: true,
  firstAidKnowledgeCode: true,
  firstAidSkills: true,
  otherSkills: true,
  noCriminalRecordSigned: true,
  privacyConsentSigned: true,
  privacyConsentSignedAt: true,
  volunteerNo: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.MemberProfileSelect;

type PrismaTx = Prisma.TransactionClient;

type ProfileRow = Prisma.MemberProfileGetPayload<{ select: typeof memberProfileSafeSelect }>;

// 所有读写出口采用同一口径。sensitiveMasked 来自当前队员的授权，不能由全局权限并集推断。
function presentMemberProfile(row: ProfileRow, masked: boolean): MemberProfileResponseDto {
  const profile = {
    ...row,
    sensitiveMasked: masked,
    medicalNotes: row.medicalNotes as MemberProfileResponseDto['medicalNotes'],
  };
  if (!masked) return profile;
  return {
    ...profile,
    documentNumber: maskIdCard(row.documentNumber),
    mobile: maskPhone(row.mobile),
    birthDate: null,
    landline: null,
    email: null,
    qq: null,
    wechat: null,
    heightCm: null,
    weightKg: null,
    bloodTypeCode: null,
    eyesight: null,
    medicalNotes: null,
  };
}

// 字典 type code 常量(对应 prisma/seed.ts V2_DICT_SEED 必开 6 个 + 草案 §12.1)。
const DICT_TYPE_GENDER = 'gender';
const DICT_TYPE_DOCUMENT_TYPE = 'document_type';
const DICT_TYPE_POLITICAL_STATUS = 'political_status';
const DICT_TYPE_BLOOD_TYPE = 'blood_type';
const DICT_TYPE_WORK_NATURE = 'work_nature';

@Injectable()
export class MemberProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
    private readonly rbac: RbacService,
    private readonly authz: AuthzService,
  ) {}

  // ============ helpers ============

  // v0.49:档案管理统一按 member 的 active PRIMARY 组织归属做 point auth；不存在资源仅对
  // 原 GLOBAL 持码者保留既有 MEMBER_NOT_FOUND。
  private async assertCanOrThrow(
    user: CurrentUserPayload,
    action: string,
    memberId: string,
    tx?: PrismaTx,
  ): Promise<void> {
    const decision = await this.authz.explain(user, action, { type: 'member', id: memberId }, tx);
    if (decision.allow) return;
    if (
      decision.reason === 'resource_not_found' &&
      (await this.rbac.can(user, action, undefined, tx))
    )
      return;
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }

  // 校验 member 存在且未软删(沿用 member-departments / members 模式)。
  private async findMemberOrThrow(memberId: string, tx?: PrismaTx): Promise<{ id: string }> {
    const client = tx ?? this.prisma;
    const m = await client.member.findFirst({
      where: notDeletedWhere({ id: memberId }),
      select: { id: true },
    });
    if (!m) throw new BizException(BizCode.MEMBER_NOT_FOUND);
    return m;
  }

  // 通用字典 code 校验(对齐 members.assertGradeCodeValid 模式):
  //   dict_type.code = typeCode + ACTIVE + deletedAt=null
  //   dict_item.code = code + ACTIVE + deletedAt=null
  private async assertDictItemValid(
    typeCode: string,
    code: string,
    biz: BizCodeEntry,
    tx?: PrismaTx,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    const item = await client.dictItem.findFirst({
      where: {
        code,
        status: DictItemStatus.ACTIVE,
        deletedAt: null,
        type: {
          code: typeCode,
          status: DictTypeStatus.ACTIVE,
          deletedAt: null,
        },
      },
      select: { id: true },
    });
    if (!item) throw new BizException(biz);
  }

  // P2002 兜底:并发场景下预检查通过但 create 撞 1:1 唯一约束。
  // member-departments 模式:Prisma 6.x P2002 meta.target 不可靠,直接转 ALREADY_EXISTS。
  private async runWithUniqueConstraintGuard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new BizException(BizCode.MEMBER_PROFILE_ALREADY_EXISTS);
      }
      throw err;
    }
  }

  // 校验所有提供了的字典 code(create / update 共用)。
  private async assertAllDictCodes(
    dto: Pick<
      CreateMemberProfileDto,
      'genderCode' | 'documentTypeCode' | 'politicalStatusCode' | 'bloodTypeCode' | 'workNatureCode'
    >,
    tx: PrismaTx,
  ): Promise<void> {
    if (dto.genderCode != null) {
      await this.assertDictItemValid(
        DICT_TYPE_GENDER,
        dto.genderCode,
        BizCode.MEMBER_PROFILE_GENDER_CODE_INVALID,
        tx,
      );
    }
    if (dto.documentTypeCode != null) {
      await this.assertDictItemValid(
        DICT_TYPE_DOCUMENT_TYPE,
        dto.documentTypeCode,
        BizCode.MEMBER_PROFILE_DOCUMENT_TYPE_CODE_INVALID,
        tx,
      );
    }
    if (dto.politicalStatusCode != null) {
      await this.assertDictItemValid(
        DICT_TYPE_POLITICAL_STATUS,
        dto.politicalStatusCode,
        BizCode.MEMBER_PROFILE_POLITICAL_STATUS_CODE_INVALID,
        tx,
      );
    }
    if (dto.bloodTypeCode != null) {
      await this.assertDictItemValid(
        DICT_TYPE_BLOOD_TYPE,
        dto.bloodTypeCode,
        BizCode.MEMBER_PROFILE_BLOOD_TYPE_CODE_INVALID,
        tx,
      );
    }
    if (dto.workNatureCode != null) {
      await this.assertDictItemValid(
        DICT_TYPE_WORK_NATURE,
        dto.workNatureCode,
        BizCode.MEMBER_PROFILE_WORK_NATURE_CODE_INVALID,
        tx,
      );
    }
  }

  // ============ findOne ============

  // 决策:member 存在但无 profile → 返 null(批次 1 评审 §1.1)。
  // member 不存在 → MEMBER_NOT_FOUND。
  // hook A2 profile.read.other:本批次仅 ADMIN/SUPER_ADMIN 路由,无论是否找到 profile,
  // 只要发起一次"看他人档案"动作就记录(顶层 §11 + 草案 §14)。
  async findOne(
    memberId: string,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<MemberProfileResponseDto | null> {
    await this.assertCanOrThrow(currentUser, 'member-profile.read.record', memberId);
    await this.findMemberOrThrow(memberId);

    // §F&A-3:无 read.sensitive 者见掩码(入口码仍是 read.record)。
    const masked = !(await this.authz.can(currentUser, 'member-profile.read.sensitive', {
      type: 'member',
      id: memberId,
    }));

    const profile = await this.prisma.memberProfile.findFirst({
      where: notDeletedWhere({ memberId }),
      select: memberProfileSafeSelect,
    });

    await this.logProfileRead(profile, memberId, masked, currentUser, auditMeta, 'detail');
    if (!profile) return null;
    return presentMemberProfile(profile, masked);
  }

  private async logProfileRead(
    profile: ProfileRow | null,
    memberId: string,
    masked: boolean,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
    operation: 'detail' | 'unchanged',
    tx?: PrismaTx,
  ): Promise<void> {
    await this.auditLogs.log({
      tx,
      event: 'profile.read.other',
      actorUserId: currentUser.id,
      actorRoleSnap: currentUser.role,
      resourceType: 'member_profile',
      resourceId: profile?.id ?? null,
      meta: auditMeta,
      extra: {
        operation,
        targetMemberId: memberId,
        maskLevel: masked ? 'masked' : 'plain',
      },
    });
  }

  create(
    memberId: string,
    dto: CreateMemberProfileDto,
    currentUser: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<MemberProfileResponseDto> {
    return this.write('create', memberId, dto, currentUser, meta);
  }

  update(
    memberId: string,
    dto: UpdateMemberProfileDto,
    currentUser: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<MemberProfileResponseDto> {
    return this.write('update', memberId, dto, currentUser, meta);
  }

  private async write(
    operation: 'create' | 'update',
    memberId: string,
    dto: UpdateMemberProfileDto,
    currentUser: CurrentUserPayload,
    meta: AuditMeta,
  ): Promise<MemberProfileResponseDto> {
    const action =
      operation === 'create' ? 'member-profile.create.record' : 'member-profile.update.record';
    await this.assertCanOrThrow(currentUser, action, memberId);
    if (
      dto.writeProtocol !== PROFILE_WRITE_PROTOCOL ||
      (operation === 'update' && dto.writeMode === undefined && dto.expectedRevision === undefined)
    ) {
      throw new BizException(BizCode.MEMBER_PROFILE_WRITE_PROTOCOL_REQUIRED);
    }
    if (dto.writeMode === 'fill_empty' && dto.expectedRevision !== undefined) {
      throw new BizException(BizCode.BAD_REQUEST);
    }
    return runMemberLinearizedTransaction(this.prisma, async (tx) => {
      // 同一队员的建档与补录串行。锁后重读身份、组织范围和档案，避免两笔单字段修改拆散证件组合。
      await lockMembersForWrite(tx, [memberId]);
      await lockMemberLifecycle(tx, memberId);
      if (operation === 'update') {
        // 两种 PATCH 都可能等待其他写入。等到档案行锁之后再查操作者、范围和修订条件。
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "MemberProfile"
          WHERE "memberId" = ${memberId} AND "deletedAt" IS NULL FOR UPDATE`);
      }
      const actor = await loadActiveUserIdentityInTx(tx, currentUser.id);
      if (!actor) throw new BizException(BizCode.UNAUTHORIZED);
      await this.assertCanOrThrow(actor, action, memberId, tx);
      if (operation === 'update') {
        // PATCH 会回显整份档案，不能只靠写权限取得既有内容。
        await this.assertCanOrThrow(actor, 'member-profile.read.record', memberId, tx);
      }
      await this.findMemberOrThrow(memberId, tx);
      const masked = !(await this.authz.can(
        actor,
        'member-profile.read.sensitive',
        {
          type: 'member',
          id: memberId,
        },
        tx,
      ));

      let current: ProfileRow | null = null;
      if (operation === 'create') {
        // 软删档案仍占用唯一键，不能重建或覆盖。
        const existing = await tx.memberProfile.findUnique({
          where: { memberId },
          select: { id: true },
        });
        if (existing) throw new BizException(BizCode.MEMBER_PROFILE_ALREADY_EXISTS);
      } else {
        current = await tx.memberProfile.findFirst({
          where: notDeletedWhere({ memberId }),
          select: memberProfileSafeSelect,
        });
        if (!current) throw new BizException(BizCode.MEMBER_PROFILE_NOT_FOUND);
        if (dto.writeMode !== 'fill_empty' && dto.expectedRevision !== current.revision) {
          throw new BizException(BizCode.MEMBER_PROFILE_REVISION_CONFLICT);
        }
      }

      const { data, changedFields } = buildProfileChanges(dto, current, masked);
      if (current && !changedFields.length) {
        await this.logProfileRead(current, memberId, masked, actor, meta, 'unchanged', tx);
        return presentMemberProfile(current, masked);
      }
      await this.assertAllDictCodes(data, tx);
      const saved = current
        ? await tx.memberProfile.update({
            where: { id: current.id },
            data,
            select: memberProfileSafeSelect,
          })
        : await this.runWithUniqueConstraintGuard(() =>
            tx.memberProfile.create({
              data: { memberId, ...data },
              select: memberProfileSafeSelect,
            }),
          );
      await this.auditLogs.log({
        event: 'profile.write',
        actorUserId: actor.id,
        actorRoleSnap: actor.role,
        resourceType: 'member_profile',
        resourceId: saved.id,
        meta,
        extra: { operation, targetMemberId: memberId, changedFields },
        tx,
      });
      return presentMemberProfile(saved, masked);
    });
  }
}
