import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { normalizeDateOnly } from '../../common/datetime/date-only.util';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { assertEmergencyRelationCodeValid } from '../emergency-contacts/emergency-relation.validation';
import { RbacService } from '../permissions/rbac.service';
import { maskIdCard, maskName } from '../realname/realname.constants';
import {
  APP_INACTIVE_STATUS_CODES,
  APP_STATUS_MANUAL,
  APP_STATUS_PENDING,
  APP_STATUS_PENDING_EVALUATION,
  APP_STATUS_PROMOTED,
  APP_STATUS_PUBLICITY,
  APP_STATUS_REJECTED,
  APP_STATUS_VERIFIED,
  ELIM_STAGE_EVALUATION,
  ELIM_STAGE_THRESHOLD_TIMEOUT,
  RECRUITMENT_MAX_AGE,
  RECRUITMENT_MIN_AGE,
  type ManualThresholdCode,
  type ThresholdMarks,
  allThresholdsComplete,
  computeAge,
  extractBirthDate,
  extractGenderCode,
  isMainlandId,
  normalizeMainlandId,
  isProfileExtraWithinLimit,
  isDerivedCertificateThresholdCode,
  isValidChineseId,
} from './recruitment.constants';
import { resolveBatchMatches } from './recruitment-batch-matching';
import { lockActiveApplicationOrThrow, lockApplicationRow } from './recruitment-application-lock';
import { withdrawClaimsOnApplicationTerminal } from './recruitment-application-terminal';
import { recomputeCertificateThresholds } from './recruitment-certificate-threshold-derive';
import { toAdminApplicationDto } from './recruitment-applications.presenter';
import type {
  BatchMarkThresholdDto,
  BatchMarkThresholdResultDto,
  BatchMarkThresholdRowResultDto,
  EvaluateRecruitmentApplicationDto,
  MarkThresholdDto,
  RecruitmentApplicationAdminDto,
  UpdateRecruitmentApplicationDto,
} from './recruitment.dto';

// 招新报名 admin 评审写动作 service(god-service 拆分 2026-06-28)。
// 从 RecruitmentApplicationsService 抽出**核验之后**的 admin 评审工作流:门槛标记 / 批量标门槛 / 综合评定淘汰。
// 仍为 application service(持有各自写事务,沿 architecture-boundary §4「事务归属不下放」);状态机判定 +
// audit 仍内联(规模未达 StateMachine/AuditRecorder 抽离触发线,本次纯搬家,不改判定语义/事件名/BizCode)。
// 注:发临时编号的两条路径(submit / resolveManual,含 FM-C 容量原子兜底)留 RecruitmentApplicationsService;
// 本 service 三动作均不发号(markThreshold→pending_evaluation/verified、evaluate→publicity/rejected)。

const AUDIT_RESOURCE_TYPE = 'recruitment_application'; // 与 RecruitmentApplicationsService 同一资源类型(审计行为锁)

@Injectable()
export class RecruitmentApplicationReviewService {
  private readonly logger = new Logger(RecruitmentApplicationReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ============ 招新二期:标/清门槛(M-3 / E-R2-2;幂等;末次完成自动推进 pending_evaluation)============
  async markThreshold(
    id: string,
    dto: MarkThresholdDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
    now: Date,
  ): Promise<RecruitmentApplicationAdminDto> {
    await this.assertCanOrThrow(user, 'recruitment-application.mark.threshold');
    // 证书标准库 PR-4a-2(§8.4):redCross / bsafe 已改为 Claim 审核结论的派生投影,
    // 人工标记一律拒 —— **无论 completed 真假**。拒 false 同样要紧:允许人工清除,
    // 就等于允许绕过审核结论把一张已通过证书带来的门槛抹掉。
    //
    // DTO 的 @IsIn 已在契约层收窄到 3 项,这里不是重复:`batchMarkThreshold` 逐行
    // **内部直调**本方法并自造对象字面量,那条路径根本不过 ValidationPipe。
    // 少了这道 service 门,批量入口就是绕过派生的现成缺口。
    if (isDerivedCertificateThresholdCode(dto.thresholdCode)) {
      throw new BizException(BizCode.RECRUITMENT_THRESHOLD_DERIVED_READONLY);
    }
    const canSensitive = await this.rbac.can(user, 'recruitment-application.read.sensitive');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "recruitment_applications" WHERE "id" = ${id} FOR UPDATE`,
      );
      const row = await tx.recruitmentApplication.findFirst({ where: { id, deletedAt: null } });
      if (!row) {
        throw new BizException(BizCode.RECRUITMENT_APPLICATION_NOT_FOUND);
      }
      // 仅 verified / pending_evaluation 态可标(评定/公示/发号后门槛不可再动);他态 28041
      if (
        row.statusCode !== APP_STATUS_VERIFIED &&
        row.statusCode !== APP_STATUS_PENDING_EVALUATION
      ) {
        throw new BizException(BizCode.RECRUITMENT_APPLICATION_WRONG_STATE);
      }
      // 本方法自 PR-4a-2 起只处理人工族(派生族在入口已拒),所以原先那段
      // 「标证书门槛前先查该类别有图且已 approved」整段删除 —— 那两条前置条件
      // 现在由 Claim 状态机本身承担:只有 APPROVED / PROMOTED 的 Claim 才贡献门槛,
      // 而门槛值不再经由这条路径写入。
      const code = dto.thresholdCode as ManualThresholdCode; // 入口 @IsIn + 派生族守卫双保
      const { marks, allComplete, nextStatus } = this.buildThresholdMutation(
        row.statusCode,
        row.thresholdMarks,
        code,
        dto.completed,
        user.id,
        now,
      );
      const updated = await tx.recruitmentApplication.update({
        where: { id },
        data: { thresholdMarks: marks as Prisma.InputJsonValue, statusCode: nextStatus },
      });
      await this.auditLogs.log({
        event: 'recruitment-application.mark-threshold',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: AUDIT_RESOURCE_TYPE,
        resourceId: id,
        meta,
        before: { statusCode: row.statusCode },
        after: { statusCode: nextStatus },
        extra: { thresholdCode: code, completed: dto.completed, allComplete },
        tx,
      });
      return toAdminApplicationDto(updated, !canSensitive);
    });
  }

  // ============ 招新闭环优化 S6:批量标门槛(评审稿 §8.1;复用单行 markThreshold,零第二套)============
  // 入参 = 匹配键数组(临时编号 / 手机 / 姓名+手机;「签到记录导入」由前端解析为本数组)+ thresholdCode + completed。
  // **逐行复用单行 markThreshold**(各自独立事务 → 逐行幂等 + 逐行容错:某行匹配不上/状态非法不整批回滚;
  // per-row mark-threshold DB 审计 + 自动推进语义全由单行逻辑承载,本方法零重复)。批次汇总走 logger.log
  // (沿 promote 批量操作范式:per-row DB 审计 + 操作性汇总日志;不扩 locked AuditEvent union)。
  async batchMarkThreshold(
    dto: BatchMarkThresholdDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
    now: Date,
  ): Promise<BatchMarkThresholdResultDto> {
    // 入口快速失败(单行 markThreshold 内仍逐行复判,防御不破)。
    await this.assertCanOrThrow(user, 'recruitment-application.mark.threshold');

    // 候选集(限定 scope + 未软删;仅取匹配所需字段)。缺 cycleId 时跨全部未软删报名匹配
    // (手机/姓名多命中 → ambiguous 安全留人工,不误标)。
    const candidates = await this.prisma.recruitmentApplication.findMany({
      where: { deletedAt: null, ...(dto.cycleId ? { cycleId: dto.cycleId } : {}) },
      select: { id: true, tempNo: true, phone: true, realName: true },
    });
    const resolutions = resolveBatchMatches(dto.matches, candidates);

    const results: BatchMarkThresholdRowResultDto[] = [];
    let marked = 0;
    let unmatched = 0;
    let failed = 0;
    let autoAdvanced = 0;

    for (let i = 0; i < resolutions.length; i++) {
      const r = resolutions[i];
      if (r.status === 'unmatched') {
        unmatched += 1;
        results.push({
          index: i,
          status: 'unmatched',
          applicationId: null,
          matchedBy: null,
          unmatchedReason: r.reason,
          errorCode: null,
          statusCode: null,
          thresholdsComplete: null,
        });
        continue;
      }
      // 命中 → 复用单行 markThreshold(自有事务:逐行幂等 + 逐行容错 + 自动推进 + per-row 审计)。
      try {
        const updated = await this.markThreshold(
          r.applicationId,
          { thresholdCode: dto.thresholdCode, completed: dto.completed },
          user,
          meta,
          now,
        );
        marked += 1;
        const advanced = dto.completed && updated.statusCode === APP_STATUS_PENDING_EVALUATION;
        if (advanced) autoAdvanced += 1;
        results.push({
          index: i,
          status: 'marked',
          applicationId: r.applicationId,
          matchedBy: r.matchedBy,
          unmatchedReason: null,
          errorCode: null,
          statusCode: updated.statusCode,
          thresholdsComplete: updated.thresholdsComplete,
        });
      } catch (err) {
        // 逐行容错:单行业务失败(如 28041 状态非法)记 failed,批次继续(不整批回滚)。
        failed += 1;
        results.push({
          index: i,
          status: 'failed',
          applicationId: r.applicationId,
          matchedBy: r.matchedBy,
          unmatchedReason: null,
          errorCode: err instanceof BizException ? err.biz.code : null,
          statusCode: null,
          thresholdsComplete: null,
        });
      }
    }

    // 批次汇总(操作性日志;per-row 审计已由单行 markThreshold 落库)。
    this.logger.log({
      event: 'recruitment.batch-mark-threshold.completed',
      operation: 'batch-mark-threshold',
      requestId: meta.requestId,
    });

    return { results, total: dto.matches.length, marked, unmatched, failed, autoAdvanced };
  }

  // ============ 招新二期:综合评定 / 淘汰(单一人工闸;D-R2-3 / 流程冻结 §4)============
  // pending_evaluation:通过→公示 / 不通过→未通过(evaluation);
  // verified:仅 approved=false 淘汰(门槛超期/退出,threshold-timeout);approved=true→28041(门槛未齐);
  // 其余态→28041。
  //
  // 第二轮跨模型评审 findings G1:本方法此前**无锁、无锁后复读、无 CAS** ——
  // 事务外读到 pending_evaluation 就无条件 `update({ where: { id } })`。
  // 后果是等锁期间提交的整份撤销(withdrawn)或门槛回退(verified)会被覆写回 publicity,
  // 而发号内核只复核「当前是不是 publicity」、**不要求存在 APPROVED Claim** ——
  // 于是一份已撤销 / 门槛已失效的报名照样能被建 Member/User 并发出永久编号。
  //
  // 修法沿 `recruitment-application-lock.ts` 的固定范式:
  //   锁(FOR NO KEY UPDATE) → 锁后复读 → **重新聚合门槛** → 判定 → 带 expectedStatus 的 CAS。
  //
  // 门槛复算这一步不可省。锁保证的是「没人同时改」,不是「我的判断依据还成立」:
  // `thresholdMarks` 对 redCross / bsafe 只是 Claim 审核结论的**投影**,
  // 任何漏调重算的 Claim 写路径都会让投影静默落后于事实。只信投影 =
  // 把「这个人到底有没有证」交给另一处代码有没有记得同步。
  async evaluate(
    id: string,
    dto: EvaluateRecruitmentApplicationDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
    now: Date,
  ): Promise<RecruitmentApplicationAdminDto> {
    await this.assertCanOrThrow(user, 'recruitment-application.evaluate.assessment');
    const canSensitive = await this.rbac.can(user, 'recruitment-application.read.sensitive');
    return this.prisma.$transaction(async (tx) => {
      // 锁 + 复读 + 拒终态(promoted / rejected / withdrawn 一律 28041,与旧 else 分支同码)。
      let row = await lockActiveApplicationOrThrow(tx, id);

      // 通过评定是唯一会写出 publicity 的动作,也是唯一需要门槛成立的动作 ——
      // 所以只在这一支重算。`recomputeCertificateThresholds` 是这两个门槛的唯一写者:
      // 它按当前全部未软删 Claim 重新聚合,并在门槛不再完整时把报名从
      // pending_evaluation 退回 verified。不另写一套判定 —— 第二套聚合就是第二个可漂移的真相。
      //
      // 它与评定同事务:门槛不成立 → 下面抛 28041 → **重算刚写的修正一起回滚**。
      // 这是刻意的:本方法的职责是「不要基于失效依据放行」,不是「顺手修数据」。
      // 修正只在评定本身提交的那条路径上落库(例如投影漏标但 Claim 齐全时补上标记)。
      if (dto.approved && row.statusCode === APP_STATUS_PENDING_EVALUATION) {
        await recomputeCertificateThresholds(this.auditLogs, tx, id, {
          actorUserId: user.id,
          actorRoleSnap: user.role,
          meta,
          now,
        });
        // 重算可能刚刚改过这一行 —— 判定依据必须取重算**之后**的事实。
        const recomputed = await tx.recruitmentApplication.findFirst({
          where: { id, deletedAt: null },
        });
        if (!recomputed) throw new BizException(BizCode.RECRUITMENT_APPLICATION_NOT_FOUND);
        row = recomputed;
      }

      let nextStatus: string;
      let eliminationStage: string | null = null;
      if (row.statusCode === APP_STATUS_PENDING_EVALUATION) {
        if (dto.approved) {
          nextStatus = APP_STATUS_PUBLICITY;
        } else {
          nextStatus = APP_STATUS_REJECTED;
          eliminationStage = ELIM_STAGE_EVALUATION;
        }
      } else if (row.statusCode === APP_STATUS_VERIFIED) {
        if (dto.approved) {
          // 门槛未齐不可直接过评定(必须先全完成自动到 pending_evaluation)。
          // 门槛回退导致的 pending_evaluation → verified 也落在这里,同码 28041。
          throw new BizException(BizCode.RECRUITMENT_APPLICATION_WRONG_STATE);
        }
        nextStatus = APP_STATUS_REJECTED;
        eliminationStage = ELIM_STAGE_THRESHOLD_TIMEOUT;
      } else {
        throw new BizException(BizCode.RECRUITMENT_APPLICATION_WRONG_STATE);
      }
      const dropsOutOfProcess = nextStatus === APP_STATUS_REJECTED;

      // CAS 收尾:`updateMany` + `statusCode = <锁后判定的那个状态>`,而不是按 id 无条件写。
      // 上面的行锁理论上已经保证这里必然命中 1 行;保留显式条件是因为
      // 「无条件按 id 写状态」正是这批缺陷的共同形状 —— 将来谁挪走了锁,
      // 这一行会立刻变红,而不是安静地退化回旧行为。
      const written = await tx.recruitmentApplication.updateMany({
        where: { id, statusCode: row.statusCode, deletedAt: null },
        data: {
          statusCode: nextStatus,
          evaluatedByUserId: user.id,
          evaluatedAt: now,
          ...(dto.note !== undefined ? { evaluationNote: dto.note } : {}),
          ...(eliminationStage ? { eliminationStage } : {}),
        },
      });
      if (written.count !== 1) {
        throw new BizException(BizCode.RECRUITMENT_APPLICATION_WRONG_STATE);
      }
      // 评审 findings H1:淘汰 = 报名进终态,它下面的证书申报必须同事务收尾。
      // 修复前这条路径零级联 —— 而 rejected 在 `APP_INACTIVE_STATUS_CODES` 里,
      // 之后一切 Claim 写路径都被 `lockActiveApplicationOrThrow` 拒掉:
      // 那些 APPROVED / SUBMITTED 申报永久卡在非终态,留存 SOP 扫不到、证据闸不拦,
      // 一个没进队的人的证件照就此无限期留存且仍可签出下载 URL。
      //
      // 位置在 CAS **之后**:级联只动 Claim 表,但 `recomputeCertificateThresholds`
      // 会写报名行 —— 放在 CAS 之前会让它把 statusCode 改掉,CAS 当场落空。
      const cascadedWithdrawnClaimCount = dropsOutOfProcess
        ? await withdrawClaimsOnApplicationTerminal(tx, id)
        : 0;
      if (dropsOutOfProcess) {
        // Claim 状态变了就必须重算派生门槛(该函数是这两个门槛的唯一写者)。
        // 报名此刻已是 rejected,`recalcApplicationStatusForThresholds` 对终态原样返回,
        // 不会把一份已淘汰的报名拉回流程 —— 它在这里只负责清掉失去依据的门槛标记。
        await recomputeCertificateThresholds(this.auditLogs, tx, id, {
          actorUserId: user.id,
          actorRoleSnap: user.role,
          meta,
          now,
        });
      }

      const updated = await tx.recruitmentApplication.findFirst({
        where: { id, deletedAt: null },
      });
      if (!updated) throw new BizException(BizCode.RECRUITMENT_APPLICATION_NOT_FOUND);

      await this.auditLogs.log({
        event: 'recruitment-application.evaluate',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: AUDIT_RESOURCE_TYPE,
        resourceId: id,
        meta,
        before: { statusCode: row.statusCode },
        after: { statusCode: nextStatus },
        // 级联撤了几条证书申报 —— 只记条数,不记 claimId / 编号 / 图片 key。
        extra: { approved: dto.approved, eliminationStage, cascadedWithdrawnClaimCount },
        tx,
      });
      return toAdminApplicationDto(updated, !canSensitive);
    });
  }

  // ============ 招新可用性收口 F2:admin 改资料(评审稿 docs/archive/reviews/recruitment-usability-closeout-review.md §3 R1)============
  // 白名单 + 身份字段条件闸:
  // - 非身份字段(detailedAddress/cityDistrict/sourceChannel/emergencyContacts/profileExtra)恒可改;
  // - 身份字段(realName/idCardNumber/birthDate/genderCode)仅 statusCode='manual_review' **或** 非大陆证件记录
  //   可改(已 verified 的大陆记录 OCR 已核验 → 28045 不开);
  // - 大陆记录 birthDate/genderCode 恒由证件号派生(直接传 → 40000);大陆改 idCardNumber → 校验位 +
  //   年龄复检(28010)+ birthDate/genderCode 重派生 + 同轮活跃去重(28003;镜像 submit 语义);
  // - promoted / 已脱敏(sensitivePurgedAt 置)行不可改(28041)——回写 PII 会与留存 SOP「已清不再触」冲突;
  //   rejected / withdrawn **可改非身份字段**(H2 方案 A:淘汰后补个备注是合理运营动作);
  // - phone/openid 不在白名单(自助换绑通道已存在,admin 直改会绕过双验破坏身份锚;R3 取舍)。
  // 必落 audit('recruitment-application.update'):before/after 仅身份字段掩码值,非身份字段只记字段名。
  async updateApplication(
    id: string,
    dto: UpdateRecruitmentApplicationDto,
    user: CurrentUserPayload,
    meta: AuditMeta,
    now: Date,
  ): Promise<RecruitmentApplicationAdminDto> {
    await this.assertCanOrThrow(user, 'recruitment-application.update.record');
    const canSensitive = await this.rbac.can(user, 'recruitment-application.read.sensitive');

    const identityKeys = ['realName', 'idCardNumber', 'birthDate', 'genderCode'] as const;
    const nonIdentityKeys = [
      'detailedAddress',
      'cityDistrict',
      'sourceChannel',
      'emergencyContacts',
      'profileExtra',
    ] as const;
    const changedFields = [...identityKeys, ...nonIdentityKeys].filter((k) => dto[k] !== undefined);
    if (changedFields.length === 0) {
      throw new BizException(BizCode.BAD_REQUEST);
    }
    const identityChanged = identityKeys.some((k) => dto[k] !== undefined);

    // 紧急联系人 relation 字典校验(免费 fail-fast;镜像 submit / promote 双层一致)
    if (dto.emergencyContacts !== undefined) {
      for (const contact of dto.emergencyContacts) {
        await assertEmergencyRelationCodeValid(this.prisma, contact.relation);
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // 评审 findings G2:两道守卫此前建立在**锁前**的 findFirst 上。
      // 等锁期间发号可以提交(标 promoted + sensitivePurgedAt + 清空全部 PII),
      // 而旧请求醒来时守卫看的还是那份「仍然活跃、仍未脱敏」的快照 —— 守卫全过,
      // 住址 / 紧急联系人照写回去。`sensitivePurgedAt` 非空又会让留存清理
      // (`WHERE sensitivePurgedAt IS NULL`)**永远跳过该行**:这一行会永久带着本该删的 PII。
      //
      // 锁 + 复读,然后把两道守卫**在锁后重新执行一遍**。
      //
      // 评审 findings H2:这里**不用** `lockActiveApplicationOrThrow` ——
      // 它连 rejected / withdrawn 一起拒,而「给一份已淘汰的报名补个住址 / 改个来源渠道」
      // 是合理的运营动作,canonical handoff 契约里也一直是这么写的。
      //
      // G2 那一刀要封的是 **PII 并发写回**,而那件事由下面两道守卫 + CAS 承担,
      // 不需要连整个终态一起禁掉(禁掉是当时顺手取的一个更强条件,代价是砍掉了真实需求):
      //   - `promoted`:PII 已清并搬 member,回写与留存 SOP「已清不再触」冲突;
      //   - `sensitivePurgedAt != null`:**独立的一根轴** —— 留存清理跑过但状态还没到
      //     终态的行只有这一条拦得住;写回会让该行永久带着本该删的 PII
      //     (清理的 `WHERE sensitivePurgedAt IS NULL` 从此永远跳过它)。
      //
      // 两道都在**锁后**判,再由 CAS 把这两根轴一起写进 where ——
      // 等锁期间发号提交的那一路因此仍然一个字段都写不回去(G2 的并发用例守着这条)。
      const row = await lockApplicationRow(tx, id);
      if (!row) {
        throw new BizException(BizCode.RECRUITMENT_APPLICATION_NOT_FOUND);
      }
      if (row.statusCode === APP_STATUS_PROMOTED || row.sensitivePurgedAt !== null) {
        throw new BizException(BizCode.RECRUITMENT_APPLICATION_WRONG_STATE);
      }
      // 身份字段条件闸(R1):仅 manual_review 或非大陆证件记录可改
      if (identityChanged && row.statusCode !== APP_STATUS_MANUAL && !row.isForeigner) {
        throw new BizException(BizCode.RECRUITMENT_IDENTITY_FIELDS_LOCKED);
      }
      const mainland = isMainlandId(row.documentTypeCode);
      // 大陆记录 birthDate/genderCode 恒由证件号派生,不可直改(镜像「OCR 值不覆盖派生权威」口径)
      if (mainland && (dto.birthDate !== undefined || dto.genderCode !== undefined)) {
        throw new BizException(BizCode.BAD_REQUEST);
      }

      const data: Prisma.RecruitmentApplicationUpdateInput = {};
      if (dto.realName !== undefined) data.realName = dto.realName;
      if (dto.detailedAddress !== undefined) data.detailedAddress = dto.detailedAddress;
      if (dto.cityDistrict !== undefined) data.cityDistrict = dto.cityDistrict;
      if (dto.sourceChannel !== undefined) data.sourceChannel = dto.sourceChannel;
      if (dto.emergencyContacts !== undefined) {
        data.emergencyContacts = dto.emergencyContacts as unknown as Prisma.InputJsonValue;
      }
      if (dto.profileExtra !== undefined) {
        // 十项收口刀A:体积/键数上限(与 submit 共用同一判定)
        if (!isProfileExtraWithinLimit(dto.profileExtra)) {
          throw new BizException(BizCode.BAD_REQUEST);
        }
        data.profileExtra = dto.profileExtra as Prisma.InputJsonValue;
      }

      const idCardNumber =
        mainland && dto.idCardNumber !== undefined
          ? normalizeMainlandId(dto.idCardNumber)
          : dto.idCardNumber;
      if (idCardNumber !== undefined && idCardNumber !== row.idCardNumber) {
        if (mainland) {
          // 镜像 submit 第 2 步:校验位 → 生日派生 → 年龄 → 性别派生(改号即重派生,派生权威不漂移)
          if (!isValidChineseId(idCardNumber)) {
            throw new BizException(BizCode.BAD_REQUEST);
          }
          const birthDate = extractBirthDate(idCardNumber);
          if (!birthDate) {
            throw new BizException(BizCode.BAD_REQUEST);
          }
          const age = computeAge(birthDate, now);
          if (age < RECRUITMENT_MIN_AGE || age > RECRUITMENT_MAX_AGE) {
            throw new BizException(BizCode.RECRUITMENT_AGE_OUT_OF_RANGE);
          }
          data.birthDate = birthDate;
          data.genderCode = extractGenderCode(idCardNumber);
        }
        // 同轮活跃去重(排除自身;镜像 submit 第 5 步;partial unique P2002 兜底同码)
        const dup = await tx.recruitmentApplication.findFirst({
          where: {
            cycleId: row.cycleId,
            idCardNumber,
            deletedAt: null,
            statusCode: { notIn: [...APP_INACTIVE_STATUS_CODES] },
            id: { not: row.id },
          },
          select: { id: true },
        });
        if (dup) {
          throw new BizException(BizCode.RECRUITMENT_DUPLICATE_APPLICATION);
        }
        data.idCardNumber = idCardNumber;
      }
      // 非大陆证件补录(F3 手动建档前置):birthDate 归一日期,genderCode 直存。
      // 十项收口刀A:补录同样过 18-60 年龄闸——此前非大陆证件从提交到建档全程零年龄校验
      // (submit 年龄闸包在大陆分支;promote-single 齐备闸此前也只查非空)。
      if (!mainland && dto.birthDate !== undefined) {
        const birthDate = normalizeDateOnly(dto.birthDate);
        const age = computeAge(birthDate, now);
        if (age < RECRUITMENT_MIN_AGE || age > RECRUITMENT_MAX_AGE) {
          throw new BizException(BizCode.RECRUITMENT_AGE_OUT_OF_RANGE);
        }
        data.birthDate = birthDate;
      }
      if (!mainland && dto.genderCode !== undefined) {
        data.genderCode = dto.genderCode;
      }

      // CAS 收尾:条件带上锁后判定所依据的**那两根轴**(状态 + 未脱敏),而不是按 id 无条件写。
      // 行锁理论上已保证这里必然命中 1 行;显式条件是为了让「谁哪天挪走了锁」当场变红。
      let updated;
      try {
        const written = await tx.recruitmentApplication.updateMany({
          where: { id, statusCode: row.statusCode, sensitivePurgedAt: null, deletedAt: null },
          data,
        });
        if (written.count !== 1) {
          throw new BizException(BizCode.RECRUITMENT_APPLICATION_WRONG_STATE);
        }
        updated = await tx.recruitmentApplication.findFirst({ where: { id, deletedAt: null } });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new BizException(BizCode.RECRUITMENT_DUPLICATE_APPLICATION);
        }
        throw err;
      }
      if (!updated) throw new BizException(BizCode.RECRUITMENT_APPLICATION_NOT_FOUND);

      // audit:身份字段记掩码前后值;非身份字段只记字段名(PII 不进 audit 明文,沿 D6 掩码三不)
      const maskedIdentity = (r: {
        realName: string | null;
        idCardNumber: string | null;
        birthDate: Date | null;
        genderCode: string | null;
      }): Record<string, unknown> => ({
        ...(dto.realName !== undefined
          ? { realName: r.realName ? maskName(r.realName) : null }
          : {}),
        ...(dto.idCardNumber !== undefined
          ? { idCard: r.idCardNumber ? maskIdCard(r.idCardNumber) : null }
          : {}),
        ...(dto.birthDate !== undefined || dto.idCardNumber !== undefined
          ? { hasBirthDate: r.birthDate !== null }
          : {}),
        ...(dto.genderCode !== undefined || dto.idCardNumber !== undefined
          ? { genderCode: r.genderCode }
          : {}),
      });
      await this.auditLogs.log({
        event: 'recruitment-application.update',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: AUDIT_RESOURCE_TYPE,
        resourceId: id,
        meta,
        before: identityChanged ? maskedIdentity(row) : undefined,
        after: identityChanged ? maskedIdentity(updated) : undefined,
        extra: { changedFields, identityChanged },
        tx,
      });
      return toAdminApplicationDto(updated, !canSensitive);
    });
  }

  // === helpers ===

  private buildThresholdMutation(
    currentStatus: string,
    rawMarks: unknown,
    code: ManualThresholdCode,
    completed: boolean,
    by: string,
    now: Date,
  ): { marks: ThresholdMarks; allComplete: boolean; nextStatus: string } {
    const marks: ThresholdMarks = { ...((rawMarks as ThresholdMarks | null) ?? {}) };
    if (completed) marks[code] = { at: now.toISOString(), by };
    else delete marks[code];
    const allComplete = allThresholdsComplete(marks);
    const nextStatus =
      currentStatus === APP_STATUS_MANUAL || currentStatus === APP_STATUS_PENDING
        ? currentStatus
        : currentStatus === APP_STATUS_PUBLICITY && allComplete
          ? APP_STATUS_PUBLICITY
          : allComplete
            ? APP_STATUS_PENDING_EVALUATION
            : APP_STATUS_VERIFIED;
    return { marks, allComplete, nextStatus };
  }

  private async assertCanOrThrow(user: CurrentUserPayload, action: string): Promise<void> {
    if (!(await this.rbac.can(user, action))) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
  }
}
