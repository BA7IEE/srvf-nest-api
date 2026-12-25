import { revokeLoginCredentials } from '../auth/login-revocation';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AssignmentStatus,
  BindingStatus,
  DictItemStatus,
  DictTypeStatus,
  MemberOfficialPortraitStatus,
  MemberStatus,
  MembershipStatus,
  PrincipalType,
  Prisma,
  Role,
  SupervisionStatus,
  UserStatus,
} from '@prisma/client';
import { normalizeDateOnly } from '../../common/datetime/date-only.util';
import { resolveMemberReadScope } from './member-read-scope';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PageResultDto } from '../../common/dto/pagination.dto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { runMemberLinearizedTransaction } from '../../common/prisma/member-advisory-lock.util';
import appConfig from '../../config/app.config';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { ActivityMemberOffboardImpactService } from '../activities/activity-member-offboard-impact.service';
import { lockAuthSessionUser } from '../auth/auth-session-lock';
import { MembershipTermStateMachine } from '../member-departments/membership-term-state-machine';
import { AuthzService } from '../authz/authz.service';
import type { VisibleOrganizationScope } from '../authz/authz.service';
import { LastAdminProtectionPolicy } from '../permissions/last-admin-protection.policy';
import { RbacService } from '../permissions/rbac.service';
import { assertEnrollmentIdentityChangeAllowed } from '../team-join/team-join-enrollment-invariant';
// T4(D-WC-10):撤销原语归 users(见该文件头注「为什么落在 users 而不是 wecom」)。
// 纯 tx 函数,与既有 `auth/auth-session-lock` 同型 —— 不注入 UsersService、不产生模块环。
import {
  CorrectMemberIdentityDto,
  CreateMemberDto,
  ListMembersQueryDto,
  MemberAudienceTagDto,
  MemberAudienceTagsResponseDto,
  MemberOffboardResponseDto,
  MemberOffboardImpactResponseDto,
  MemberOptionsQueryDto,
  MemberOptionsResponseDto,
  MemberResponseDto,
  ReplaceMemberAudienceTagsDto,
  UpdateMemberDto,
  UpdateMemberStatusDto,
} from './members.dto';
import { burnMemberNo, isMemberNoBurned } from './member-no-reservation';
import { lockMemberLifecycle } from './member-lifecycle-lock';
import { MemberAccessService, auditCtx, type PrismaTx } from './member-access.service';
import { MemberAccountService } from './member-account.service';
import { MemberAuditRecorder } from './member-audit-recorder';
import { MembersQueryService, memberSafeSelect } from './members-query.service';
import { attachAccountInfo } from './members.presenter';
import { assertGradeCodeValid, normalizeMemberNo } from './members.policy';

// 队员账号闭环 v1(MVP,2026-07-07):BCRYPT_SALT_ROUNDS 与 users.service / recruitment-promotion.service
// 同值(各模块级声明,沿既有惯例)。

// 对外 select 与其行类型已随第一刀移入 `members-query.service.ts`(§3.2 select strategy),
// 写路径回读 import 复用同一份,不另起第二份投影。

type AudienceTag = MemberAudienceTagDto & { id: string };

// 第二刀:六个 audit 事件共用的调用者上下文(actor 快照 + 资源定位 + 请求 meta)。
// payload 组装归 `member-audit-recorder.ts`,事务与调用顺序仍归本 service。

@Injectable()
export class MembersService {
  constructor(
    // 第三域第五刀:多段共用前置 + 账号族实现持有者;本 service 保留同名薄委托作为唯一入口。
    private readonly access: MemberAccessService,
    private readonly accounts: MemberAccountService,
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly authz: AuthzService,
    private readonly lastAdminProtection: LastAdminProtectionPolicy,
    private readonly auditRecorder: MemberAuditRecorder,
    private readonly activityOffboardImpact: ActivityMemberOffboardImpactService,
    private readonly query: MembersQueryService,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  // ============ helpers ============

  private assertAudienceTagsHttpEnabled(): void {
    if (!this.config.activityAudienceTags.httpEnabled) {
      throw new BizException(BizCode.SERVICE_UNAVAILABLE);
    }
  }

  private sortAudienceTags(tags: AudienceTag[]): AudienceTag[] {
    return [...tags].sort(
      (left, right) => left.sortOrder - right.sortOrder || left.code.localeCompare(right.code),
    );
  }

  private toAudienceTagDto(tag: AudienceTag): MemberAudienceTagDto {
    return {
      code: tag.code,
      label: tag.label,
      status: tag.status,
      sortOrder: tag.sortOrder,
    };
  }

  private async resolveActiveAudienceTags(
    tx: PrismaTx,
    tagCodes: string[],
  ): Promise<AudienceTag[]> {
    if (tagCodes.length === 0) return [];
    const type = await tx.dictType.findFirst({
      where: {
        code: 'member_audience_tag',
        status: DictTypeStatus.ACTIVE,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!type) throw new BizException(BizCode.BAD_REQUEST);
    const items = await tx.dictItem.findMany({
      where: {
        typeId: type.id,
        code: { in: tagCodes },
        status: DictItemStatus.ACTIVE,
        deletedAt: null,
      },
      select: { id: true, code: true, label: true, status: true, sortOrder: true },
    });
    if (items.length !== tagCodes.length) throw new BizException(BizCode.BAD_REQUEST);
    return this.sortAudienceTags(items);
  }

  async getAudienceTags(
    id: string,
    currentUser: CurrentUserPayload,
  ): Promise<MemberAudienceTagsResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.read.record', { type: 'member', id });
    this.assertAudienceTagsHttpEnabled();
    await this.access.findMemberOrThrow(id);
    const assignments = await this.prisma.memberAudienceTagAssignment.findMany({
      where: { memberId: id, revokedAt: null },
      select: {
        dictItem: { select: { id: true, code: true, label: true, status: true, sortOrder: true } },
      },
    });
    const tags = this.sortAudienceTags(assignments.map((assignment) => assignment.dictItem));
    return { memberId: id, tags: tags.map((tag) => this.toAudienceTagDto(tag)) };
  }

  async replaceAudienceTags(
    id: string,
    dto: ReplaceMemberAudienceTagsDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<MemberAudienceTagsResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.update.record', {
      type: 'member',
      id,
    });
    this.assertAudienceTagsHttpEnabled();
    return runMemberLinearizedTransaction(this.prisma, async (tx) => {
      await lockMemberLifecycle(tx, id);
      await this.access.findMemberOrThrow(id, tx);
      const existing = await tx.memberAudienceTagAssignment.findMany({
        where: { memberId: id, revokedAt: null },
        select: {
          id: true,
          dictItem: {
            select: { id: true, code: true, label: true, status: true, sortOrder: true },
          },
        },
      });
      const beforeTags = this.sortAudienceTags(existing.map((assignment) => assignment.dictItem));
      const desiredTags = await this.resolveActiveAudienceTags(tx, dto.tagCodes);
      const desiredCodes = new Set(desiredTags.map((tag) => tag.code));
      const existingCodes = new Set(beforeTags.map((tag) => tag.code));
      const revokeIds = existing
        .filter((assignment) => !desiredCodes.has(assignment.dictItem.code))
        .map((assignment) => assignment.id);
      const additions = desiredTags.filter((tag) => !existingCodes.has(tag.code));
      const now = new Date();
      if (revokeIds.length > 0) {
        await tx.memberAudienceTagAssignment.updateMany({
          where: { id: { in: revokeIds } },
          data: { revokedAt: now },
        });
      }
      if (additions.length > 0) {
        await tx.memberAudienceTagAssignment.createMany({
          data: additions.map((tag) => ({ memberId: id, dictItemId: tag.id })),
        });
      }
      const beforeTagCodes = beforeTags.map((tag) => tag.code).sort();
      const afterTagCodes = desiredTags.map((tag) => tag.code).sort();
      await this.auditRecorder.audienceTagsUpdated(tx, auditCtx(id, currentUser, auditMeta), {
        beforeTagCodes,
        afterTagCodes,
        addedTagCodes: afterTagCodes.filter((code) => !existingCodes.has(code)),
        removedTagCodes: beforeTagCodes.filter((code) => !desiredCodes.has(code)),
      });
      return {
        memberId: id,
        tags: desiredTags.map((tag) => this.toAudienceTagDto(tag)),
      };
    });
  }

  // 唯一性预检查:**两个独立理由,任一命中即拒**(2026-08-22 起)。
  //
  // ① Member 表 `findUnique` **含软删**(memberNo 全局唯一不复用,memberNo 决议 Q2 = B-1)
  //    — 防止"软删后旧 memberNo 复活创建"撞约束 + 防止前端拿到 P2002 而非业务级错误码。
  //
  // ② 已烧号台账 `MemberNoReservation` —— ① 覆盖不到的那一半。
  //    `correctIdentity` 是**原地 update**:`A001` 订正成 `A999` 后库里再没有任何行持有
  //    `A001`,①**查不到**,旧号就被重新发出去了。而 memberNo 是登录识别锚
  //    (auth.service 按 memberNo 兜底查)⇒ 复用 = 曾用 A001 登录的是甲、现在是乙。
  //    台账只增不删,占住的正是这批"曾经发出去过、现在不挂在任何人身上"的号。
  //
  // ⚠️ 顺序执行不用 `Promise.all`:两条查询共用同一个交互式事务客户端,
  //    Prisma 的事务连接是单条,并发下发只会排队,拿不到并行收益却多一层出错姿势。
  //
  // ⚠️ 本预检**不是**执法位,只是错误码翻译器 —— 真正拦住复用的是台账上的 DB 唯一约束。
  //    这个分工是刻意的:招新发号从不调本函数(它从 memberNoSeq 取号),
  //    靠 `burnMemberNo` 撞 P2002 → 28042 兜底,同样被管住。
  private async assertMemberNoUnique(memberNo: string, tx?: PrismaTx): Promise<void> {
    const client = tx ?? this.prisma;
    const existing = await client.member.findUnique({
      where: { memberNo },
      select: { id: true },
    });
    if (existing) throw new BizException(BizCode.MEMBER_NO_ALREADY_EXISTS);
    if (await isMemberNoBurned(client, memberNo)) {
      throw new BizException(BizCode.MEMBER_NO_ALREADY_EXISTS);
    }
  }

  // ============ 队员账号闭环 v1:hasAccount / accountStatus 批量计算(避免 N+1)============

  // 队员账号闭环 v1:User.memberId 曾是 @unique(每 member 至多 1 条历史 User,含软删)。
  // 队员账号闭环 v2(评审稿 §1.2 E-6):改 partial unique 后,reopen 可让同一 memberId
  // 同时存在 1 条软删历史行 + 1 条 live 行,查询显式收窄 `deletedAt: null`——hasAccount
  // 语义随之从"槽位是否被任何行占用过"收窄为"当前是否有 live 绑定",与 grantAccount()
  // 的 MEMBER_HAS_LINKED_USER 判定(同样只查 live)口径一致。
  // ============ list ============

  // v0.49 部门数据范围的**判权腿**:解析该 action 的可见组织集合,无有效码即 30100。
  // 第一刀边界:这一步(以及它抛的 RBAC_FORBIDDEN)留在 application service —— QueryService
  // 只接收算好的 scope 作入参,不得自己调 rbac / authz(docs/architecture-boundary.md §3.2)。
  // 有效持码但组织集合为空 ⇒ hasPermission=true,交由 filter 腿产出空列表(既有行为)。
  // issue #1048 T3:实现搬到 member-read-scope.ts —— `MemberReferenceResolver` 也要用同一份。
  // 这里保留薄委托,调用点与既有行为逐字不变。
  private async resolveMemberReadScope(
    currentUser: CurrentUserPayload,
  ): Promise<VisibleOrganizationScope> {
    return resolveMemberReadScope(this.authz, currentUser);
  }

  async list(
    query: ListMembersQueryDto,
    currentUser: CurrentUserPayload,
  ): Promise<PageResultDto<MemberResponseDto>> {
    const authScope = await this.resolveMemberReadScope(currentUser);
    const { items, total } = await this.query.list(query, authScope);
    const linkedByMemberId = await this.query.loadLinkedUsersByMemberIds(items.map((m) => m.id));
    return {
      items: items.map((m) => attachAccountInfo(m, linkedByMemberId.get(m.id))),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  // ============ F1/A1 选择器(路线图 §4;D2/D3 拍板)============

  // options = list 的轻量投影;复用 member.read.record(D2,不新增权限码)。
  async options(
    query: MemberOptionsQueryDto,
    currentUser: CurrentUserPayload,
  ): Promise<MemberOptionsResponseDto> {
    const authScope = await this.resolveMemberReadScope(currentUser);
    return this.query.options(query, authScope);
  }

  // ============ create ============

  async create(dto: CreateMemberDto, currentUser: CurrentUserPayload): Promise<MemberResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.create.record');
    const memberNo = normalizeMemberNo(dto.memberNo);

    return this.prisma.$transaction(async (tx) => {
      // 1. gradeCode 校验(若提供)— 在唯一性预检查之前,业务校验先于资源约束
      if (dto.gradeCode !== undefined) {
        await assertGradeCodeValid(tx, dto.gradeCode);
      }

      // 2. memberNo 唯一性预检查(包含软删)
      await this.assertMemberNoUnique(memberNo, tx);

      // 建档与烧号**同一个 guard 之内**:两次写都可能撞 memberNo 唯一键
      //(member 表一条、台账一条),包住的正是真正会撞的那两次写,没有包大。
      // ⚠️ 同事务是硬要求:分开写会留一个崩溃窗口 —— member 已落库、台账还没写,
      //    此刻挂掉这个号就成了「不在台账里」的活号,订正之后又会被放出去。
      const created = await this.access.runWithUniqueConstraintGuard(async () => {
        const row = await tx.member.create({
          data: {
            memberNo,
            realName: dto.realName,
            // 不传 = 没有外号,落 null;不落空串(空串会让 `formatMemberLabel` 之外的
            // 任何「有没有外号」判断出现第二种「空」的形态)。
            nickname: dto.nickname ?? null,
            // 按北京日历日归一(全仓纯日期字段统一口径,见 common/datetime/date-only.util.ts)。
            memberSinceDate: normalizeDateOnly(dto.memberSinceDate),
            memberOriginCode: dto.memberOriginCode,
            gradeCode: dto.gradeCode ?? null,
          },
          select: memberSafeSelect,
        });
        await burnMemberNo(tx, {
          memberNo,
          memberId: row.id,
          reason: 'created',
          now: new Date(),
        });
        return row;
      });
      // 新建 member.id 刚生成,不可能已有关联 User(队员账号闭环 v1;免一次多余查询)。
      return attachAccountInfo(created, undefined);
    });
  }

  // ============ findOne ============

  async findOne(id: string, currentUser: CurrentUserPayload): Promise<MemberResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.read.record', { type: 'member', id });
    const member = await this.access.findMemberOrThrow(id);
    const linked = await this.query.findLinkedUser(id);
    // issue #1055 T4:详情带出当前标准照的**版本 id**(不带签名 URL,理由见 presenter 注释)。
    // 走 `(memberId, status)` 索引,单行读。
    const portrait = await this.prisma.memberOfficialPortrait.findFirst({
      where: { memberId: id, status: MemberOfficialPortraitStatus.ACTIVE },
      select: { id: true },
    });
    return attachAccountInfo(member, linked, portrait?.id ?? null);
  }

  // ============ update ============

  // 仅允许 realName / nickname / gradeCode;memberNo / status / memberSinceDate /
  // memberOriginCode 由 DTO 白名单兜底拒绝(理由见 UpdateMemberDto 上方注释)。
  async update(
    id: string,
    dto: UpdateMemberDto,
    currentUser: CurrentUserPayload,
  ): Promise<MemberResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.update.record', { type: 'member', id });
    // M3:本事务内会取队员线性化键 ⇒ 必须显式 ReadCommitted + 有界锁等待(见 util 注释)。
    return runMemberLinearizedTransaction(this.prisma, async (tx) => {
      // M2 唯一 transition:改级别是把「未入队志愿者」翻掉的最短路径,live 申请会就地 frozen。
      // 闸按 `dto.gradeCode !== undefined` 触发(不比对新旧值)—— 这是刻意的过近似:
      // 「把 volunteer 改写成 volunteer」这种空写也会被拦,代价为零,换来的是判定不依赖
      // 一次锁前读。真正的放行条件在闸内按 member 键复读后判定。
      if (dto.gradeCode !== undefined) {
        await assertEnrollmentIdentityChangeAllowed(tx, id, new Date());
      }
      await this.access.findMemberOrThrow(id, tx);

      if (dto.gradeCode !== undefined && dto.gradeCode !== null) {
        await assertGradeCodeValid(tx, dto.gradeCode);
      }

      const data: Prisma.MemberUpdateInput = {};
      if (dto.realName !== undefined) data.realName = dto.realName;
      // `null` 是显式清空、`undefined` 是不改动 —— 两者必须分开判,
      // 用 `dto.nickname ?? null` 会把「不传」也写成清空。
      if (dto.nickname !== undefined) data.nickname = dto.nickname;
      if (dto.gradeCode !== undefined) data.gradeCode = dto.gradeCode;

      const updated = await tx.member.update({
        where: { id },
        data,
        select: memberSafeSelect,
      });
      const linked = await this.query.findLinkedUser(id, tx);
      return attachAccountInfo(updated, linked);
    });
  }

  // ============ 身份主档订正(第七轮评审 R7-A-01)============

  // 这是 `UpdateMemberDto` 上方注释此前预告的「独立的、带审计的更正接口」。
  //
  // 为什么必须独立而不是把三个字段并进 PATCH /:id:身份事实与日常资料的**失败代价**
  // 不同量级 —— memberNo 同时是登录识别锚(auth.service:改名后旧编号不再能登录),
  // memberSinceDate / memberOriginCode 是建档时一次性确定的事实。混进日常改资料
  // 就没有必填理由、没有二次确认、也没有独立审计事件可查。
  //
  // 校验一条不松:memberNo 唯一性(含软删)+ P2002 兜底 + 日期北京日归一,
  // 全部**复用建档同一份**(assertMemberNoUnique / runWithUniqueConstraintGuard /
  // normalizeMemberNo / normalizeDateOnly),不在本路径另写一套。
  //
  // ⚠️ 刻意不做的一件事:改 memberNo **不**改已发放账号的 username。username 是开号
  // 当刻由 memberNo 推导出来的一次性铸造值(member-account.service.computeNextUsername),
  // 此后它是独立的登录标识;回头改名既可能撞上别人的 username,也会让"这个人此前用
  // 什么登录"在审计里断链。订正后两条登录路径都通:旧 username 照常,新 memberNo 走
  // auth.service 的编号回查腿。
  async correctIdentity(
    id: string,
    dto: CorrectMemberIdentityDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<MemberResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.correct.identity', {
      type: 'member',
      id,
    });

    // 三个字段一个都没传 = 空订正。先于取锁判 —— 这一档只看入参形状,不需要读库。
    if (
      dto.memberNo === undefined &&
      dto.memberSinceDate === undefined &&
      dto.memberOriginCode === undefined
    ) {
      throw new BizException(BizCode.MEMBER_IDENTITY_CORRECTION_NO_CHANGE);
    }

    // 与 updateStatus 同型:只取 Member 行锁,不取队员线性化 advisory 键
    //(本路径不碰入队身份闸,不需要 runMemberLinearizedTransaction 那套预算)。
    // 取锁的实质理由:改 memberNo 必须与「同时有人在给这个队员开号 / 退号重开」排队 ——
    // 那两条路径都在 lockMemberLifecycle 下读 member.memberNo 去铸 username。
    return this.prisma.$transaction(async (tx) => {
      await lockMemberLifecycle(tx, id);
      const before = await this.access.findMemberOrThrow(id, tx);

      // 未传 = 保持现值(不是清空)—— DTO 侧 @OmittableOnly() 已让显式 null 稳定 400,
      // 所以这里的 `undefined` 判定只会对应「真的没传」。
      const nextMemberNo =
        dto.memberNo === undefined ? before.memberNo : normalizeMemberNo(dto.memberNo);
      const nextMemberSinceDate =
        dto.memberSinceDate === undefined
          ? before.memberSinceDate
          : normalizeDateOnly(dto.memberSinceDate);
      const nextMemberOriginCode =
        dto.memberOriginCode === undefined ? before.memberOriginCode : dto.memberOriginCode;

      const memberNoChanged = nextMemberNo !== before.memberNo;

      // 二次确认只在**真的会改动**编号时要求:把现有编号原样回传什么也没改,
      // 不该被拒(维护者 2026-08-21 拍板用二次确认替代单发权限码)。
      if (memberNoChanged && dto.confirmMemberNoChange !== true) {
        throw new BizException(BizCode.MEMBER_NO_CORRECTION_NOT_CONFIRMED);
      }

      // 复用建档那条唯一性预检(Member 含软删 **或** 已烧号台账命中即拒)。
      // ⚠️ 「全局唯一不复用」这句话**不是只靠 Member 表**兑现的 —— 本方法自己就是反例:
      //    原地 update 之后旧号在 Member 表里一行不剩,只有台账还占着它。
      // 只在真改动时查 —— 不改动时它会命中队员自己,把一次无害入参平白撞成「编号已存在」。
      if (memberNoChanged) {
        await this.assertMemberNoUnique(nextMemberNo, tx);
      }

      const changedFields: string[] = [];
      if (memberNoChanged) changedFields.push('memberNo');
      if (nextMemberSinceDate.getTime() !== before.memberSinceDate.getTime()) {
        changedFields.push('memberSinceDate');
      }
      if (nextMemberOriginCode !== before.memberOriginCode) changedFields.push('memberOriginCode');

      // 传了、但每一项都与现值相同 ⇒ 与空订正同一形状,同样不静默成功。
      if (changedFields.length === 0) {
        throw new BizException(BizCode.MEMBER_IDENTITY_CORRECTION_NO_CHANGE);
      }

      // 复用建档同一个 P2002 兜底:预检查与写之间仍有并发窗口(两个管理员同时把两个
      // 队员订正成同一个编号),包住的正是真正会撞唯一键的那一次写。
      const updated = await this.access.runWithUniqueConstraintGuard(async () => {
        const row = await tx.member.update({
          where: { id },
          data: {
            memberNo: nextMemberNo,
            memberSinceDate: nextMemberSinceDate,
            memberOriginCode: nextMemberOriginCode,
          },
          select: memberSafeSelect,
        });
        // ⭐ **这里是那条铁律的执行位。**
        // 只烧**新号**;旧号那行原样留在台账里不动 —— 正因为它不动,`A001` 订正走之后
        // 库里虽然再没有任何 Member 持有它,台账仍然占着,下一个人建档时被 ① 之外的
        // 第 ② 条理由拒掉。**不删旧行**就是「永不复用」这四个字的物理形态。
        // ⚠️ 由此带来一个必须知道的后果:**订正回不去**。A001→A999 之后再想改回 A001
        //    会被拒(A001 已烧)。这是「永不复用」的直接推论,不是 bug ——
        //    要留后悔药就得引入释放入口,而那被维护者明确划为「明确不做」。
        if (memberNoChanged) {
          await burnMemberNo(tx, {
            memberNo: nextMemberNo,
            memberId: id,
            reason: 'corrected',
            now: new Date(),
          });
        }
        return row;
      });

      await this.auditRecorder.identityCorrected(tx, auditCtx(id, currentUser, auditMeta), {
        before: {
          memberNo: before.memberNo,
          memberSinceDate: before.memberSinceDate.toISOString(),
          memberOriginCode: before.memberOriginCode,
        },
        after: {
          memberNo: updated.memberNo,
          memberSinceDate: updated.memberSinceDate.toISOString(),
          memberOriginCode: updated.memberOriginCode,
        },
        changedFields,
        reason: dto.reason,
      });

      const linked = await this.query.findLinkedUser(id, tx);
      return attachAccountInfo(updated, linked);
    });
  }

  // ============ updateStatus ============

  async updateStatus(
    id: string,
    dto: UpdateMemberStatusDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<MemberResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.update.status', { type: 'member', id });
    if (dto.status === MemberStatus.INACTIVE) {
      const result = await this.offboardCore(id, currentUser, auditMeta);
      return result.member;
    }

    return this.prisma.$transaction(async (tx) => {
      await lockMemberLifecycle(tx, id);
      await this.access.findMemberOrThrow(id, tx);
      const updated = await tx.member.update({
        where: { id },
        data: { status: MemberStatus.ACTIVE },
        select: memberSafeSelect,
      });
      const linked = await this.query.findLinkedUser(id, tx);
      return attachAccountInfo(updated, linked);
    });
  }

  // ============ softDelete ============

  // 引用检查 + 软删事务原子(沿用 organizations Step 4 模式):
  //   - 有 active 部门归属(member_departments.memberId=:id, deletedAt=null)→ 拒绝
  //   - 有 v1 user 绑定(users.memberId=:id, deletedAt=null)→ 拒绝(防悬空外键)
  // 离队走 PATCH /:id/status → INACTIVE(不软删档案);软删仅"档案彻底无效"场景。
  async softDelete(id: string, currentUser: CurrentUserPayload): Promise<MemberResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.delete.record', { type: 'member', id });
    return runMemberLinearizedTransaction(this.prisma, async (tx) => {
      // Apply the same member-key-before-row-lock order as submit, enrollment and offboard.
      await assertEnrollmentIdentityChangeAllowed(tx, id, new Date());
      await lockMemberLifecycle(tx, id);
      await this.access.findMemberOrThrow(id, tx);

      const [activeDeptCount, linkedUserCount] = await Promise.all([
        // 终态 scoped-authz PR2:重指向 active PRIMARY membership(= 旧单部门语义,行为逐字保持)。
        tx.memberOrganizationMembership.count({
          where: {
            ...MembershipTermStateMachine.effectiveWhere(new Date()),
            memberId: id,
            membershipType: 'PRIMARY',
          },
        }),
        tx.user.count({
          where: { memberId: id, deletedAt: null },
        }),
      ]);
      if (activeDeptCount > 0) {
        throw new BizException(BizCode.MEMBER_HAS_ACTIVE_DEPARTMENT);
      }
      if (linkedUserCount > 0) {
        throw new BizException(BizCode.MEMBER_HAS_LINKED_USER);
      }

      const updated = await tx.member.update({
        where: { id },
        data: { deletedAt: new Date(), status: MemberStatus.INACTIVE },
        select: memberSafeSelect,
      });
      const linked = await this.query.findLinkedUser(id, tx);
      return attachAccountInfo(updated, linked);
    });
  }

  // ============ 队员账号闭环 v1(MVP)：grantAccount ============

  // ============ 队员账号闭环 v2:bindAccount ============

  // ============ 队员账号闭环 v2:unbindAccount ============

  // ============ 队员账号闭环 v2:reopenAccount ============

  // ============ 队员账号闭环 v2:updateAccountStatus ============

  // ============ 队员账号闭环 v2:bulkGrantAccounts ============

  // ============ 参与域生命周期收口⑤:一键离队编排(member offboard)============

  // POST admin/v1/members/:id/offboard:单事务关闭队员身份与全部当前授权来源。
  // **直连 prisma、不复用 member-departments/members 其它 service 方法**(Prisma 嵌套交互事务不支持 +
  // 防环,镜像 team-join-enrollment.service 一键入队先例)。事务腿:
  //   ① member.status=INACTIVE(已 INACTIVE → skip,幂等);
  //   ② END 该队员**全部** ACTIVE memberships(全类型 PRIMARY/SECONDARY/TEMPORARY/SUPPORT,
  //      status=ENDED + endedAt + endedByUserId;无 active → 0 条,幂等);
  //   ③ 若有 linked live User(role=USER)且非 DISABLED → status=DISABLED + 撤销全部未撤销未过期
  //      refresh(revokedReason='admin-disable',镜像 updateAccountStatus 唯一必要副作用);无 linked
  //      账号 → 跳过账号腿正常完成;
  //   ④ REVOKE active 任职与分管，并 END+软删 USER/MEMBER/active assignment 主体的 active RoleBinding；
  //   ⑤ 写 **1 条**伞 audit `member.offboard`(resourceType='member',extra 记各腿实际发生计数)。
  // 守卫(复用现成码,0 新 BizCode):member 不存在 → 15001;linked 账号 role≠USER → 15036
  // (先走用户轴处理,堵经队员轴绕过 last-SA / manage-user 护栏的提权,沿第三轮 review §F&A-1);
  // linked 是操作者本人 → CANNOT_OPERATE_SELF。Member 行锁是跨实例 lifecycle 线性化点；所有可重新引入
  // 账号/任职/分管/直接绑定的写路径先取同一锁，因此提交后不会残留旧授权来源。
  // 幂等:已 INACTIVE / 已 DISABLED / 无 active 归属重跑返 200,各腿 skip、extra 计数如实。

  // ============ 账号生命周期:薄委托(Phase 6-B 第三域第五刀)============
  //
  // 实现已迁至 member-account.service.ts(仅"搬家":判权 / 锁序 / 用户名派生 /
  // 末位管理员保护 / 审计逐字不变)。本 service 仍是本模块**唯一**对外入口。

  async grantAccount(...args: Parameters<MemberAccountService['grantAccount']>) {
    return this.accounts.grantAccount(...args);
  }

  async bindAccount(...args: Parameters<MemberAccountService['bindAccount']>) {
    return this.accounts.bindAccount(...args);
  }

  async unbindAccount(...args: Parameters<MemberAccountService['unbindAccount']>) {
    return this.accounts.unbindAccount(...args);
  }

  async reopenAccount(...args: Parameters<MemberAccountService['reopenAccount']>) {
    return this.accounts.reopenAccount(...args);
  }

  async updateAccountStatus(...args: Parameters<MemberAccountService['updateAccountStatus']>) {
    return this.accounts.updateAccountStatus(...args);
  }

  async reviewGrantAccount(...args: Parameters<MemberAccountService['reviewGrantAccount']>) {
    return this.accounts.reviewGrantAccount(...args);
  }

  async bulkGrantAccounts(...args: Parameters<MemberAccountService['bulkGrantAccounts']>) {
    return this.accounts.bulkGrantAccounts(...args);
  }

  async offboard(
    id: string,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<MemberOffboardResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.offboard.record', {
      type: 'member',
      id,
    });
    return this.offboardCore(id, currentUser, auditMeta);
  }

  async getOffboardImpact(
    id: string,
    currentUser: CurrentUserPayload,
  ): Promise<MemberOffboardImpactResponseDto> {
    await this.access.assertCanOrThrow(currentUser, 'member.offboard.record', {
      type: 'member',
      id,
    });
    await this.access.findMemberOrThrow(id);
    return this.activityOffboardImpact.getImpact(id);
  }

  private async offboardCore(
    id: string,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<MemberOffboardResponseDto> {
    // M3:本事务内会取队员线性化键 ⇒ 必须显式 ReadCommitted + 有界锁等待(见 util 注释)。
    return runMemberLinearizedTransaction(this.prisma, async (tx) => {
      await this.lastAdminProtection.acquireOpsAdminInvariantLock(tx);
      // M2 唯一 transition:离队会结束全部 ACTIVE 归属(含 VOL 任期),该队员名下的 live
      // 申请随即 frozen。按拍板拒绝而不是顺手终结 —— 管理员应先一键入队或综合评估淘汰。
      // 位置在 ops-admin 全局 invariant 锁之后、Member 行锁之前(锁序见闸内注释)。
      await assertEnrollmentIdentityChangeAllowed(tx, id, new Date());
      await lockMemberLifecycle(tx, id);
      // 守卫:member 存在(不存在 / 软删 → 15001)。
      const member = await this.access.findMemberOrThrow(id, tx);
      // PR-F:Member lifecycle lock 是离队与活动责任移交的共同线性化点。预检端点仅供展示；
      // 真正的阻断必须在锁后、任何业务写与 audit 之前重新计算。
      const impact = await this.activityOffboardImpact.getImpact(id, tx);
      if (
        impact.draftInitiatedActivities.length > 0 ||
        impact.blockingReasons.includes('active-owner-handoff-required')
      ) {
        throw new BizException(BizCode.MEMBER_OFFBOARD_ACTIVITY_HANDOFF_REQUIRED);
      }
      if (impact.futureRegistrations.length > 0) {
        throw new BizException(BizCode.MEMBER_OFFBOARD_REGISTRATION_CLEANUP_REQUIRED);
      }

      // linked live 账号(含 role 用于护栏)。
      let linked = await tx.user.findFirst({
        where: { memberId: id, deletedAt: null },
        select: { id: true, status: true, role: true },
      });
      if (linked) {
        if (!(await lockAuthSessionUser(tx, linked.id))) {
          throw new BizException(BizCode.MEMBER_HAS_NO_LINKED_USER);
        }
        const lockedLinked = await tx.user.findFirst({
          where: { id: linked.id, memberId: id, deletedAt: null },
          select: { id: true, status: true, role: true },
        });
        if (!lockedLinked) throw new BizException(BizCode.MEMBER_HAS_NO_LINKED_USER);
        linked = lockedLinked;
        // 护栏(§F&A-1):队员轴只停 role=USER 的关联账号;非 USER(含 ADMIN/SUPER_ADMIN)一律拒,
        // 提示走用户管理端点(否则经离队旁路可停用特权账号,绕过用户轴 last-SA / manage-user 护栏)。
        if (linked.role !== Role.USER) {
          throw new BizException(BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE);
        }
        // 自我保护:不允许离队会停用自己绑定的账号。
        if (linked.id === currentUser.id) {
          throw new BizException(BizCode.CANNOT_OPERATE_SELF);
        }
      }

      const now = new Date();

      // linked live 账号仅在当前仍启用时会进入停用腿；幂等 skip 不取锁。
      if (linked && linked.status !== UserStatus.DISABLED) {
        await this.lastAdminProtection.assertCanDeactivateOpsAdminUser(tx, linked.id);
      }

      // ① member INACTIVE(幂等 skip)。
      const memberDeactivated = member.status === MemberStatus.ACTIVE;
      if (memberDeactivated) {
        await tx.member.update({ where: { id }, data: { status: MemberStatus.INACTIVE } });
      }

      // ② END 全部 ACTIVE memberships(全类型)。Member 行锁下逐条走同一状态机；
      // ACTIVE 恒为已开始且无 endedAt，故统一以当前时刻结束。
      const activeMemberships = await tx.memberOrganizationMembership.findMany({
        where: { memberId: id, status: MembershipStatus.ACTIVE, deletedAt: null },
        select: { id: true, status: true, startedAt: true, endedAt: true },
      });
      for (const membership of activeMemberships) {
        const ended = MembershipTermStateMachine.end(membership, now);
        await tx.memberOrganizationMembership.update({
          where: { id: membership.id },
          data: {
            status: ended.status,
            endedAt: ended.endedAt,
            endedByUserId: currentUser.id,
          },
        });
      }
      const endedMemberships = { count: activeMemberships.length };

      // ③ 停用 linked 账号 + 撤 refresh(幂等 skip:无 linked / 已 DISABLED)。
      let accountDisabled = false;
      let refreshTokensRevoked = 0;
      if (linked && linked.status !== UserStatus.DISABLED) {
        await revokeLoginCredentials(tx, linked.id);
        await tx.user.update({ where: { id: linked.id }, data: { status: UserStatus.DISABLED } });
        const revoked = await tx.refreshToken.updateMany({
          where: { userId: linked.id, revokedAt: null },
          data: { revokedAt: now, revokedReason: 'admin-disable' },
        });
        accountDisabled = true;
        refreshTokensRevoked = revoked.count;
      }

      // ④ 关闭全部当前授权来源。先锁后枚举 assignment ids，令 POSITION_ASSIGNMENT 主体绑定与
      // 底层任职在同一事务终止；历史行全部保留。
      const activeAssignments = await tx.organizationPositionAssignment.findMany({
        where: { memberId: id, status: AssignmentStatus.ACTIVE, deletedAt: null },
        select: { id: true },
      });
      const activeAssignmentIds = activeAssignments.map(({ id: assignmentId }) => assignmentId);

      const revokedPositionAssignments = await tx.organizationPositionAssignment.updateMany({
        where: {
          id: { in: activeAssignmentIds },
          status: AssignmentStatus.ACTIVE,
          deletedAt: null,
        },
        data: {
          status: AssignmentStatus.REVOKED,
          revokedByUserId: currentUser.id,
          endedAt: now,
        },
      });
      const revokedSupervisions = await tx.organizationSupervisionAssignment.updateMany({
        where: {
          supervisorMemberId: id,
          status: SupervisionStatus.ACTIVE,
          deletedAt: null,
        },
        data: {
          status: SupervisionStatus.REVOKED,
          revokedByUserId: currentUser.id,
          endedAt: now,
        },
      });
      const endedActivityResponsibilities = await tx.activityResponsibilityAssignment.updateMany({
        where: { memberId: id, status: 'active' },
        data: {
          status: 'revoked',
          endedAt: now,
          endedByUserId: currentUser.id,
        },
      });

      const principalOr: Prisma.RoleBindingWhereInput[] = [
        { principalType: PrincipalType.MEMBER, principalId: id },
      ];
      if (linked) {
        principalOr.push({ principalType: PrincipalType.USER, principalId: linked.id });
      }
      if (activeAssignmentIds.length > 0) {
        principalOr.push({
          principalType: PrincipalType.POSITION_ASSIGNMENT,
          principalId: { in: activeAssignmentIds },
        });
      }
      const endedRoleBindings = await tx.roleBinding.updateMany({
        where: {
          OR: principalOr,
          status: BindingStatus.ACTIVE,
          deletedAt: null,
        },
        data: { status: BindingStatus.ENDED, endedAt: now, deletedAt: now },
      });

      // 锁后残留探针：响应字段保持兼容，终态应恒为 0。
      const [residualActivePositionAssignments, residualActiveSupervisions] = await Promise.all([
        tx.organizationPositionAssignment.count({
          where: { memberId: id, status: 'ACTIVE', deletedAt: null },
        }),
        tx.organizationSupervisionAssignment.count({
          where: { supervisorMemberId: id, status: 'ACTIVE', deletedAt: null },
        }),
      ]);

      // ④ 伞 audit(一条 member.offboard,extra 记各腿实际发生计数)。
      await this.auditRecorder.offboard(tx, auditCtx(id, currentUser, auditMeta), {
        memberDeactivated,
        membershipsEnded: endedMemberships.count,
        accountDisabled,
        refreshTokensRevoked,
        linkedUserId: linked?.id ?? null,
        positionAssignmentsRevoked: revokedPositionAssignments.count,
        supervisionsRevoked: revokedSupervisions.count,
        activityResponsibilitiesEnded: endedActivityResponsibilities.count,
        roleBindingsEnded: endedRoleBindings.count,
        residualActivePositionAssignments,
        residualActiveSupervisions,
      });

      // 回读 member(INACTIVE 后)+ 账号信息,组装响应。
      const after = await this.access.findMemberOrThrow(id, tx);
      return {
        member: attachAccountInfo(
          after,
          linked ? { id: linked.id, status: UserStatus.DISABLED } : undefined,
        ),
        memberDeactivated,
        membershipsEnded: endedMemberships.count,
        accountDisabled,
        refreshTokensRevoked,
        linkedUserId: linked?.id ?? null,
        residualActivePositionAssignments,
        residualActiveSupervisions,
      };
    });
  }
}
