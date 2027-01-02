import { HttpStatus, RequestMethod, type INestApplication, type Type } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { httpServer } from '../helpers/http-server';
import { createTestApp } from '../setup/test-app';

// V1.3-3 OpenAPI 契约快照。
//
// 目标:
//   1. 全量路由清单显式锁定 — 任何 controller 路径 / HTTP 方法的增删改,必须显式更新本测试,
//      避免无意识漂移(尤其是 v1 已锁定的 14 个业务接口 + 3 个健康检查 + auth 登录)。
//   2. 核心响应 schema 不漂移 — 用 Jest 原生 toMatchSnapshot() 锁定 paths 与 components。
//      未来 controller / DTO 改动后,需要显式 `pnpm test:contract -u` 更新快照,
//      在 PR diff 里直接 review schema 变更。
//   3. /api/docs-json 能成功生成 — Swagger 装配链路完整(applySwagger + ResponseInterceptor 跳过 + setGlobalPrefix)。
//
// 不做的事:
//   - 本 contract 测试采用 Jest snapshot,不引入 dredd / prism / 其他外部 schema 工具
//   - 不做语义版本号绑定(snapshot 自身就是 truth)
//   - 不断言完整 OpenAPI 文档逐字节相等(交给 toMatchSnapshot 自动维护)
//
// 兼容已有 swagger.e2e-spec.ts:本 spec 关注 schema 内容,e2e 关注 HTTP 跳过包装,职责互补。

interface OpenApiSchema {
  items?: OpenApiSchema;
  allOf?: OpenApiSchema[];
  $ref?: string;
  type?: string;
  format?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  nullable?: boolean;
  example?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, OpenApiSchema>;
}

interface OpenApiResponse {
  content?: Record<string, { schema?: OpenApiSchema }>;
}

interface OpenApiOperation {
  parameters?: Array<{ in: string; name: string; required?: boolean }>;
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  security?: Array<Record<string, unknown[]>>;
  responses?: Record<string, OpenApiResponse>;
  requestBody?: {
    content?: {
      'application/json'?: { schema?: OpenApiSchema };
    };
  };
  deprecated?: boolean;
}

type OpenApiPathItem = Partial<
  Record<'get' | 'post' | 'put' | 'patch' | 'delete', OpenApiOperation>
>;

interface OpenApiDoc {
  openapi: string;
  info: { title: string; version: string; description?: string };
  paths: Record<string, OpenApiPathItem>;
  components?: {
    schemas?: Record<string, unknown>;
    securitySchemes?: Record<string, unknown>;
  };
}

function documented4xxCodes(operation: OpenApiOperation | undefined): number[] {
  return Object.entries(operation?.responses ?? {})
    .filter(([status]) => /^4\d\d$/.test(status))
    .flatMap(([, response]) => {
      const codeSchema = response.content?.['application/json']?.schema?.properties?.code;
      return (codeSchema?.enum ?? []).filter((code): code is number => typeof code === 'number');
    });
}

// v1 锁定路由清单 + V2 第一阶段(Step 3 起)dictionaries。
// 新增 / 删除任一路由必须同步本表 + 重新生成快照。
// v1 14 接口 schema 必须**零漂移**(Step 3 引入 V2 路由后,v1 段位 schema 不应被改动)。
const EXPECTED_ROUTES: ReadonlyArray<
  readonly [Lowercase<'get' | 'post' | 'put' | 'patch' | 'delete'>, string]
> = [
  ['get', '/api/app/v1/my/managed-activities/effective/drafts'],
  ['get', '/api/app/v1/my/managed-activities/effective/{id}/target'],
  ['post', '/api/app/v1/my/managed-activities/effective/{id}/preview'],
  ['post', '/api/app/v1/my/managed-activities/effective/{id}/confirm'],
  ['get', '/api/admin/v1/activity-publish-reviews/effective/drafts'],
  ['get', '/api/admin/v1/activity-publish-reviews/effective/{id}/target'],
  ['post', '/api/admin/v1/activity-publish-reviews/effective/{id}/preview'],
  ['post', '/api/admin/v1/activity-publish-reviews/effective/{id}/confirm'],
  // D7-2: Human/App fact-correction lifecycle.  Submit/resubmit create a new
  // immutable request; review/prepare/commit deliberately remain separate
  // actions so a client cannot collapse the approval and posting boundaries.
  ['post', '/api/app/v1/my/managed-activities/{activityId}/time-corrections'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/time-corrections'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/time-corrections/segment-sources'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/review'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/resubmit'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/prepare'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/commit'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/time-correction-jobs'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/commit-jobs',
  ],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/commit-jobs/{jobId}',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/time-corrections/{requestId}/commit-jobs/{jobId}/retry',
  ],
  // D4: explicit Human/App classified-settlement commands and bounded frozen read models.
  ['get', '/api/app/v1/my/managed-activities/{activityId}/time-settlement'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/time-settlement/sources'],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/time-settlement/allocations/{allocationRevisionId}',
  ],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/time-settlement/revisions/{timeRevisionId}/buckets',
  ],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/time-settlement/revisions/{timeRevisionId}/sources',
  ],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/time-settlement/allocations'],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/time-settlement/revisions/{timeRevisionId}/shadow',
  ],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/time-settlement/revisions/{timeRevisionId}/ledger',
  ],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/time-settlement/versions/{settlementVersionId}/correction-ledger',
  ],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/time-settlement/prepare'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/time-settlement/submit'],
  // C3-1: separate immutable rule bindings and system candidate commands/read model.
  ['post', '/api/admin/v1/activity-metric-rule-bindings'],
  ['get', '/api/admin/v1/activity-metric-rule-bindings'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/metric-candidates'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/metric-candidates'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/metric-candidates/{candidateId}'],
  // C1 D2b/D1-3: global template versions + App initiation options + independent metric/time selections.
  ['get', '/api/admin/v1/activity-template-versions'],
  ['get', '/api/admin/v1/activity-template-versions/editor-options'],
  ['get', '/api/admin/v1/activity-template-versions/{id}'],
  ['post', '/api/admin/v1/activity-template-versions'],
  ['put', '/api/admin/v1/activity-template-versions/{id}/draft'],
  ['post', '/api/admin/v1/activity-template-versions/{id}/activate'],
  ['post', '/api/admin/v1/activity-template-versions/{id}/retire'],
  ['get', '/api/app/v1/my/managed-activities/metric-set-options'],
  ['get', '/api/app/v1/my/managed-activities/time-policy-options'],
  ['get', '/api/app/v1/my/managed-activities/template-version-options'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/metric-selection'],
  ['put', '/api/app/v1/my/managed-activities/{activityId}/metric-selection'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/time-policy-selection'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/time-policy-readiness'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/time-policy-selection'],
  ['get', '/api/app/v1/my/managed-activities/contribution-policy-options'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/contribution-policy-selection'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/contribution-policy-selection'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/outcomes'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/outcome-confirmations'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/outcome-corrections'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/outcome-corrections/{outcomeRevisionId}/cancel',
  ],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/outcome-confirmed'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/ending-workbench'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/outcome-report'],
  ['post', '/api/app/v1/my/managed-activities/outcome-reports/query'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/outcomes'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/outcomes/entry-context'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/outcomes/{outcomeRevisionId}'],
  ['get', '/api/admin/v1/my/activity-publish-reviews/pending'],
  ['post', '/api/admin/v1/my/activity-publish-reviews/{reviewId}/withdraw'],
  ['get', '/api/admin/v1/my/activity-place-presets'],
  ['post', '/api/admin/v1/my/activity-place-presets'],
  ['delete', '/api/admin/v1/my/activity-place-presets/{id}'],
  ['get', '/api/admin/v1/activities/{id}/metric-selection'],
  ['put', '/api/admin/v1/activities/{id}/metric-selection'],
  ['get', '/api/admin/v1/activities/{id}/time-policy-selection'],
  ['patch', '/api/admin/v1/activities/{id}/time-policy-selection'],
  ['get', '/api/admin/v1/activities/{id}/contribution-policy-selection'],
  ['patch', '/api/admin/v1/activities/{id}/contribution-policy-selection'],
  ['get', '/api/admin/v1/activity-metric-definitions'],
  ['get', '/api/admin/v1/activity-time-policies'],
  ['get', '/api/admin/v1/activity-time-policies/{id}'],
  ['get', '/api/admin/v1/activity-time-policies/{id}/versions'],
  ['get', '/api/admin/v1/activity-time-policies/{id}/versions/{versionId}'],
  ['post', '/api/admin/v1/activity-time-policies'],
  ['post', '/api/admin/v1/activity-time-policies/{id}/versions'],
  ['post', '/api/admin/v1/activity-time-policies/{id}/versions/{versionId}/activate'],
  ['post', '/api/admin/v1/activity-time-policies/{id}/versions/{versionId}/retire'],
  ['get', '/api/admin/v1/activity-metric-definitions/{id}'],
  ['post', '/api/admin/v1/activity-metric-definitions'],
  ['put', '/api/admin/v1/activity-metric-definitions/{id}/draft'],
  ['post', '/api/admin/v1/activity-metric-definitions/{id}/activate'],
  ['post', '/api/admin/v1/activity-metric-definitions/{id}/retire'],
  ['get', '/api/admin/v1/activity-metric-sets'],
  ['get', '/api/admin/v1/activity-metric-sets/{id}'],
  ['post', '/api/admin/v1/activity-metric-sets'],
  ['put', '/api/admin/v1/activity-metric-sets/{id}/draft'],
  ['post', '/api/admin/v1/activity-metric-sets/{id}/activate'],
  ['post', '/api/admin/v1/activity-metric-sets/{id}/retire'],
  // Route B Phase 4(2026-06-01;沿 docs/api-surface-migration-plan.md §6 Phase 4):
  // auth → auth/v1、health → system/v1/health 的老 path 已删除(无生产消费者,直接收口);
  // 下列为 canonical 单一前缀。
  ['post', '/api/auth/v1/member-phone-change/verify'],
  ['post', '/api/auth/v1/login'],
  ['post', '/api/auth/v1/refresh'],
  ['post', '/api/auth/v1/logout'],
  ['post', '/api/auth/v1/h5/login'],
  ['post', '/api/auth/v1/h5/login-sms'],
  ['post', '/api/auth/v1/h5/login-wecom'],
  ['post', '/api/auth/v1/h5/refresh'],
  ['post', '/api/auth/v1/h5/logout'],
  ['post', '/api/auth/v1/logout-all'],
  // Identity session P0 PR1(2026-07-17):5 分钟 action-bound step-up proof;
  // 四端点复用既有 AuthController 与 throttler，App 身份换绑消费 proof。
  ['post', '/api/auth/v1/step-up/password'],
  ['post', '/api/auth/v1/step-up/sms/send-code'],
  ['post', '/api/auth/v1/step-up/sms'],
  ['post', '/api/auth/v1/step-up/wechat'],
  // 找回密码 T2(2026-06-11;冻结评审稿 password-reset-by-sms-review.md §3.2):
  // pre-auth 两端点,155→157。
  ['post', '/api/auth/v1/password-reset/send-code'],
  ['post', '/api/auth/v1/password-reset'],
  // OTP 登录 F4-T2(2026-06-11;冻结评审稿 queue-b-otp-birthday-infra-review.md §5.2):
  // pre-auth 两端点,157→159;登录成功响应复用 LoginResponseDto(与密码登录同 DTO)。
  ['post', '/api/auth/v1/login-sms/send-code'],
  ['post', '/api/auth/v1/login-sms'],
  // 微信小程序登录 T3(2026-06-12;冻结评审稿 wechat-mini-login-review.md §3.2 ④-⑥):
  // 第三个独立认证端点 + 手机短信锚点绑定两端点,162→165(连同 me/wechat 与 admin 清除 →168);
  // login-wechat 未绑返 bindingRequired:true;wechat-bind 成功响应复用 LoginResponseDto。
  ['post', '/api/auth/v1/login-wechat'],
  ['post', '/api/auth/v1/wechat-bind/send-code'],
  ['post', '/api/auth/v1/wechat-bind'],
  // 企业微信接入 T3(2026-08-02;冻结稿 wecom-integration-t0-terminal-review.md §6.2):
  // 第四个独立认证端点族,442→447(连同 me/wecom 两端点与 admin 清除 →450)。
  // authorize 签发 snsapi_base 授权 URL(state 一次性 5 分钟);login-wecom 未绑返
  // bindingRequired:true + 一次性 bindingTicket;wecom-bind 成功响应复用 LoginResponseDto;
  // wecom-bind/authorize **需登录**(state 锚定 subjectUserId=本人)。
  ['post', '/api/auth/v1/login-wecom/authorize'],
  ['post', '/api/auth/v1/login-wecom'],
  ['post', '/api/auth/v1/wecom-bind/send-code'],
  ['post', '/api/auth/v1/wecom-bind'],
  ['post', '/api/auth/v1/wecom-bind/authorize'],
  ['get', '/api/system/v1/health'],
  ['get', '/api/system/v1/health/live'],
  ['get', '/api/system/v1/health/ready'],
  ['get', '/api/app/v1/me'],
  ['get', '/api/app/v1/me/account'],
  ['get', '/api/app/v1/me/capabilities'],

  // Phase 2 P2-2(2026-05-20):App /api/app/v1/me/profile GET + PATCH
  // 沿 docs/app-api-p2-2-profile-review.md §7.3 + §9.3;字段集恰好 9(GET 出参)/ 2(PATCH 入参);
  // canUseApp=false → FORBIDDEN(40300);empty body / forbidden field → BAD_REQUEST(40000);
  // P2-2 不新增 BizCode(沿 §6.1);字段集 / 行为契约沿 §10.3 + §14.2 锁定。
  ['get', '/api/app/v1/me/profile'],
  ['patch', '/api/app/v1/me/profile'],
  // issue #1055 T3(2026-08-20):App 账号头像闭环。**三个**端点而不是 issue §7.1 写的四个 ——
  // 维护者拍板走 multipart 直传服务端(服务端要规范化就必须看见字节;签名 URL 直传会让
  // 未规范化的原图带着 EXIF/GPS 先落进 storage),于是 upload-url 与 confirm-upload 合成一次 POST。
  // 准入沿本 controller 既有口径 app-member + self;**不**要任何 attachment.upload.* 通用权限码。
  ['get', '/api/app/v1/me/avatar'],
  ['post', '/api/app/v1/me/avatar'],
  ['delete', '/api/app/v1/me/avatar'],

  // Phase 2 P2-3(2026-05-20):App /api/app/v1/me/password
  // 沿 docs/app-api-p2-3-password-review.md §1 + §11;**复用** ChangeMyPasswordDto +
  // UserResponseDto(0 新 DTO 注册到 components.schemas);**复用** UsersService.changeMyPassword +
  // @PasswordChangeThrottle() + password.change.self audit + refresh token 撤销
  // (revokedReason='self-password-change');**0 新 BizCode**;
  // **D-P2-3-1 = X**(沿评审稿 §4.3 锁定):admin without member 允许使用,
  // 该豁免**严格仅本端点**适用(沿 §4.6)。
  ['put', '/api/app/v1/me/password'],
  // SMS 基础设施 T3(2026-06-10;评审稿 §3.2 ⑤⑥):账号级手机号绑定,沿 me/password
  // 豁免先例不强约 canUseApp(E-5);phone/send-code 发码 + phone 验码绑定/换绑一体。
  ['post', '/api/app/v1/me/phone/send-code'],
  ['put', '/api/app/v1/me/phone'],
  // 微信小程序登录 T3(2026-06-12;wechat 评审稿 §3.2 ⑦⑧):账号级微信绑定,沿 me/phone
  // 豁免先例(E-18);GET 状态查询(openid 掩码)+ PUT 绑定/换绑一体(JWT 已证身份免短信)。
  ['get', '/api/app/v1/me/wechat'],
  ['put', '/api/app/v1/me/wechat'],
  // 企业微信接入 T3(2026-08-02;冻结稿 §6.3):账号级企业微信绑定,沿同一豁免先例;
  // GET 状态查询(wecomUserId 掩码)+ PUT 绑定/换绑一体(需 WECOM_BIND step-up proof)。
  // **无** DELETE:本人裸解绑不开(D-WC-9),释放身份唯一路径是 admin 清除。
  ['get', '/api/app/v1/me/wecom'],
  ['put', '/api/app/v1/me/wecom'],

  // 保险模块 T2 + D-INSURANCE v3 PR2:App 自助自购保险
  // CRUD,self-scope 锁 currentUser.memberId 不接 RBAC(D-INS-3);无 :id 详情端点(E-14);
  // PR2 PATCH body / DELETE query expectedVersion 可选；显式 stale=26011；response additive
  // reviewStatusCode/version/reviewedAt。PR3 才切 required，不提前改变 consumer。
  ['get', '/api/app/v1/me/insurances'],
  ['post', '/api/app/v1/me/insurances'],
  ['patch', '/api/app/v1/me/insurances/{id}'],
  ['delete', '/api/app/v1/me/insurances/{id}'],

  // 第 3 批第三刀：App 内部活动目录。published-only；显式 invitation 只给本人
  // pending/accepted 邀请，详情同一栅栏统一 404 式隐藏。
  ['get', '/api/app/v1/activities'],

  // Phase 2 P2-4a(2026-05-20):App /api/app/v1/activities/available 列表
  // 沿 docs/app-api-p2-4-activities-review.md §1 接口清单 + §4.1 字段集恰好 11 项;
  // 可见性沿 D-P2-4-1 = A:仅 statusCode='published' AND deletedAt IS NULL;
  // canUseApp=false → FORBIDDEN(40300);不沿 P2-3 admin-without-member 例外(沿 §6.2);
  // 0 新 BizCode;0 schema 变更;行为契约沿 §11.4 锁定。
  ['get', '/api/app/v1/activities/available'],

  // 活动岗位 F3：公开报名活动的岗位列表 + 余量 / 当前队员是否可报；login-only。
  ['get', '/api/app/v1/activities/{activityId}/positions'],

  // Phase 2 P2-4b(2026-05-20):App /api/app/v1/activities/{id} 详情
  // 第 3 批第三刀在原字段上仅加 registrationMode / formVersion(null seam) / sessions.positions；
  // 可见性沿 D-P2-4-1 = A:仅 statusCode='published' AND deletedAt IS NULL，且 invitation
  // 对无邀请队员隐藏；不可见(draft / cancelled / terminated / completed / 软删 / 不存在)
  // 统一 → 404 ACTIVITY_NOT_FOUND
  // (沿 D-P2-4-3 v0.1 锁定;避免存在性侧信道);
  // 0 新 BizCode(复用既有 ACTIVITY_NOT_FOUND=20001);0 schema 变更;
  // 行为契约沿 §11.4 锁定。
  ['get', '/api/app/v1/activities/{id}'],
  ['get', '/api/app/v1/activities/{id}/registration-insurance'],

  // 活动业务改造 v1.1 第 4 批：队员只读 active Form；附件会话由后端中转 multipart，
  // 不开放 provider signed upload URL。④的 canonical 报名命令只接受 operationKey、
  // formVersion、answers 与有序 preferences，旧 App/Admin 创建入口对 v1.1 活动 fail-closed。
  ['post', '/api/app/v1/activities/{activityId}/registrations'],
  ['post', '/api/app/v1/activities/{activityId}/registration-upload-sessions'],
  ['post', '/api/app/v1/activities/{activityId}/registration-upload-sessions/{sessionId}/files'],
  // 第 5 批：App 自助扫描二维码的正式现场事实链；token 仅作为请求体输入，状态读面不返
  // 凭证或坐标。第 6 批补入 staff_scan / proxy / 批量 / 导入；离线公共 wire 仍待后续精确合同。
  ['post', '/api/app/v1/activities/{activityId}/sessions/{sessionId}/punches/check-in'],
  ['post', '/api/app/v1/activities/{activityId}/sessions/{sessionId}/punches/check-out'],
  ['get', '/api/app/v1/activities/{activityId}/sessions/{sessionId}/my-punch-state'],
  ['get', '/api/app/v1/my/activities/{activityId}/terminated-checkout'],
  ['post', '/api/app/v1/my/attendance-member-credential/render'],

  // Phase 2 P2-5a(2026-05-20):App /api/app/v1/my/* 3 只读 endpoint
  // 沿 docs/app-api-p2-5-registrations-review.md §13.7 + D-P2-5-5;5 endpoint 全部
  // 挂在 AppMyRegistrationsController @Controller('app/v1/my');本 PR 仅落 3 GET,
  // 写 2 endpoint(POST / PATCH cancel)留 P2-5b。
  // 准入沿 §7.1 / §7.3 + D-5.2:5 endpoint 全部前置 AppIdentityResolver.resolve +
  // canUseApp;**不**沿 D-P2-3-1 admin-without-member 例外。
  // 0 新 BizCode(D-P2-5-10);0 schema 变更;行为契约沿 §5.3 + §15.2 + 风险 14.13 锁定
  // (PR review 强查 controller.ts 无 diff)。
  ['get', '/api/app/v1/my/group-rosters'],
  ['get', '/api/app/v1/my/group-rosters/{id}/members'],
  ['post', '/api/app/v1/my/group-rosters/{id}/contact'],
  ['get', '/api/app/v1/my/supervised-rosters'],
  ['get', '/api/app/v1/my/supervised-rosters/{id}/members'],
  ['post', '/api/app/v1/my/supervised-rosters/{id}/contact'],
  ['get', '/api/app/v1/my/registrations'],
  ['get', '/api/app/v1/my/registrations/{id}'],
  ['get', '/api/app/v1/my/registrations/{id}/attachments'],
  ['get', '/api/app/v1/my/registrations/{id}/attachments/{answerId}/download'],
  ['get', '/api/app/v1/my/activities'],

  // 活动责任闭环 PR-6:App 我发起或承担责任的活动；与既有 `/my/activities`
  // “本人已建立报名关系”语义物理分离。核心、岗位、职责三组 controller 共 19 路由。
  ['get', '/api/app/v1/my/managed-activities/organization-options'],
  ['get', '/api/app/v1/my/managed-activities'],
  ['post', '/api/app/v1/my/managed-activities'],
  ['get', '/api/app/v1/my/managed-activities/draft-creation-receipt'],
  ['post', '/api/app/v1/my/managed-activities/from-template'],
  ['get', '/api/app/v1/my/managed-activities/control-plane/status'],
  ['post', '/api/app/v1/my/managed-activities/professional'],
  ['post', '/api/app/v1/my/managed-activities/emergency'],
  // 第 3 批第三刀：App 生命周期命令、配置 clone 与既有 evidence seal 的 HTTP 接线。
  ['post', '/api/app/v1/my/managed-activities/{activityId}/cancel'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/complete'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/terminate'],
  // 归档动作(2026-08-25 拍板;§6.6 + AC-004 / AC-064):同一个标记、两套开工条件,可撤销且留痕。
  ['post', '/api/app/v1/my/managed-activities/{activityId}/archive'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/unarchive'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/clone'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/evidence-seals'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/evidence-seals/unlock'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}'],
  ['delete', '/api/app/v1/my/managed-activities/{activityId}'],
  // 第 4 批：草稿发起人直改 Form；published 仍由 change review 接管。
  ['get', '/api/app/v1/my/managed-activities/{activityId}/registration-form'],
  ['put', '/api/app/v1/my/managed-activities/{activityId}/registration-form'],
  // P2-14 刀 A:App 面同两条(与 Admin 面委托同一个 ActivityCoverService)。
  ['put', '/api/app/v1/my/managed-activities/{activityId}/cover'],
  ['put', '/api/app/v1/my/managed-activities/{activityId}/gallery'],
  // 第 4 批资格配置/发布激活：草稿全量替换读取/写入；已发布变更仍经 change review。
  ['get', '/api/app/v1/my/managed-activities/{activityId}/qualification-rules'],
  ['put', '/api/app/v1/my/managed-activities/{activityId}/qualification-rules'],
  // 第 4 批⑦：负责人/报名协办管理邀请与独立访客名单；本人拒绝固定在 self surface。
  ['get', '/api/app/v1/my/managed-activities/{activityId}/invitations'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/registration-member-options'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/invitations'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/invitations/{invitationId}/revoke'],
  // 第 4 批分配核心：本人接受邀请仍走 canonical 报名；负责人仅对 rank/lottery 冻结、提交或作废批次。
  ['post', '/api/app/v1/my/activity-invitations/{invitationId}/accept'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/allocation-batches'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/allocation-batches/{batchId}/commit'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/allocation-batches/{batchId}/void'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/allocation-batches/{batchId}'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/visitors'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/visitors'],
  // 第 4 批⑧：负责人现场临时参加，受 D-5、scoped permission 与责任事实共同约束。
  ['post', '/api/app/v1/my/managed-activities/{activityId}/onsite-participations'],
  // 第 5 批：考勤责任人签发/作废/渲染 QR，以及 append-only 早退、作废、替代更正。
  // 所有 managed 路由保持 LoginScoped(responsibility)，service 事务内复查责任事实。
  ['get', '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/qr-credentials'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/qr-credentials/{action}/issue',
  ],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/qr-credentials/{credentialId}/revoke'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/qr-credentials/{credentialId}/render'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/early-departure-close',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/early-departure-close-receipt',
  ],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/onsite/punch-events/{eventId}/void'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/onsite/punch-events/{eventId}/replace'],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/punch-events',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/correction-receipt',
  ],
  // 第 6 批：工作人员扫码（可信成员凭证或受控人工确认）、责任人代签、可重放的批任务，及
  // 文件摘要/解析器版本/预览摘要三重冻结的 CSV 导入。所有 managed 写入仍在 Activity 根事务
  // 内重验 canManageAttendance；B6-2 追加确定性离线包、单事件上传与安全复核 wire。
  ['post', '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/staff-scan'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/proxy-punch',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/bulk-punch-jobs',
  ],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/onsite/bulk-punch-jobs/{jobId}'],
  // 合同 §6.13 后台任务统一读面(第 6 批收口刀):跨活动跨类型,与上面那条
  // 单活动单类型的 bulk-punch-jobs 回执并存,路径逐字照合同。
  ['get', '/api/app/v1/my/activity-batch-jobs'],
  ['get', '/api/app/v1/my/activity-batch-jobs/{jobId}'],
  ['get', '/api/app/v1/my/activity-batch-jobs/{jobId}/items'],
  ['post', '/api/app/v1/my/activity-batch-jobs/{jobId}/retry-failed'],
  ['post', '/api/app/v1/my/activity-batch-jobs/{jobId}/cancel'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/import-previews',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/import-preview-receipt',
  ],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/onsite/import-previews/{previewId}'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/import-previews/{previewId}/execute',
  ],
  [
    'get',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/offline-packages',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/offline-packages',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/offline-packages/{packageId}/revoke',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/offline-packages/{packageId}/upload',
  ],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/onsite/offline-review-items'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/offline-review-items/{reviewItemId}/approve',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/offline-review-items/{reviewItemId}/reject',
  ],
  ['post', '/api/app/v1/my/activity-invitations/{invitationId}/decline'],
  // 活动业务改造 v1.1 第 3 批第一刀：草稿场次/新表岗位嵌套 CRUD。
  // 只允许发起人（SUPER_ADMIN 兜底）操作 draft；published 直写返回 change-review-required。
  ['get', '/api/app/v1/my/managed-activities/{activityId}/sessions'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/sessions'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}'],
  ['delete', '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/positions'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/positions'],
  [
    'patch',
    '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/positions/{positionId}',
  ],
  [
    'delete',
    '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/positions/{positionId}',
  ],
  // 第 3 批第二刀：canonical 发布/变更 proposal、本人撤回与模板解析读面。
  ['post', '/api/app/v1/my/managed-activities/{activityId}/publish-reviews'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/change-reviews'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/reviews/withdraw'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/template-resolution'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/submit-publish-review'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/direct-publish'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/submit-change-review'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/withdraw-publish-review'],
  // 活动业务改造 v1.1 第 2 批第 ⑧b 刀:结算最小 HTTP 闭环。
  ['post', '/api/app/v1/my/managed-activities/{activityId}/settlement/generate'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/settlement/submit'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/settlement/close'],
  // 第 ⑨a 刀:负责人结算工作台读面 + working draft 单项编辑；Admin 审核和账本读面留 ⑨b。
  ['get', '/api/app/v1/my/managed-activities/{activityId}/settlement'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/settlement/items'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/settlement/items'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/settlement/items/{identityId}'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/settlement/versions/{versionId}'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/settlement/versions/{versionId}/withdraw',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/settlement/versions/{versionId}/resubmit',
  ],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/positions'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/positions'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/positions/{activityPositionId}'],
  ['delete', '/api/app/v1/my/managed-activities/{activityId}/positions/{activityPositionId}'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/responsibilities'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/collaborator-options'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/collaborators'],
  ['delete', '/api/app/v1/my/managed-activities/{activityId}/collaborators/{assignmentId}'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/transfer-initiator'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/transfer-owner'],
  // 活动责任闭环 PR-7:负责人/报名协办 App 报名管理薄壳，复用现有单条状态机与 bulk wrapper。
  ['get', '/api/app/v1/my/managed-activities/{activityId}/registrations'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/answers'],
  [
    'patch',
    '/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/approve',
  ],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/reject'],
  [
    'patch',
    '/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/sessions/{sessionId}/approve',
  ],
  [
    'patch',
    '/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/sessions/{sessionId}/reject',
  ],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/cancel'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/registrations/{registrationId}/reopen'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/registrations/bulk-approve'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/registrations/bulk-reject'],
  // 活动责任闭环 PR-8:负责人/考勤协办 App 考勤管理薄壳；App DTO 与 Admin 物理隔离。
  ['get', '/api/app/v1/my/managed-activities/{activityId}/check-ins'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/attendance-roster'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/post-end-checkouts',
  ],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/sessions/{sessionId}/manual-attendance'],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/proxy-punch-receipt',
  ],
  [
    'post',
    '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/bulk-punch-receipt',
  ],
  ['post', '/api/app/v1/my/attendance/qr-reference/resolve'],

  // Phase 2 P2-5b(2026-05-20):App /api/app/v1/my/registrations 2 写 endpoint
  // 沿 docs/app-api-p2-5-registrations-review.md §13.7 + D-P2-5-5 / D-P2-5-8 / D-P2-5-9 /
  // D-P2-5-10;两 endpoint 挂在同一 AppMyRegistrationsController(P2-5a 已建)。
  // 准入沿 §7.1(canUseApp 前置);D-P2-5-8 锁定 cancelled/draft/completed/soft-deleted 活动
  // 统一抛 ACTIVITY_NOT_FOUND=20001 防侧信道;复用既有 audit event registration.create /
  // registration.review;0 新 BizCode;0 schema 变更;旧 admin / me write path 行为不变。
  ['post', '/api/app/v1/my/registrations'],
  ['patch', '/api/app/v1/my/registrations/{id}/cancel'],

  ['get', '/api/app/v1/my/participation-summary'],
  ['get', '/api/app/v1/my/activity-publish-reviews/pending'],
  ['post', '/api/app/v1/my/activity-publish-reviews/{reviewId}/withdraw'],
  ['get', '/api/app/v1/my/activity-place-presets'],
  ['post', '/api/app/v1/my/activity-place-presets'],
  ['delete', '/api/app/v1/my/activity-place-presets/{id}'],
  ['get', '/api/app/v1/my/participation-ledger'],
  ['get', '/api/app/v1/my/participation-time-proof'],
  ['put', '/api/app/v1/my/activities/{activityId}/feedback'],
  ['get', '/api/app/v1/my/activities/{activityId}/feedback'],

  // Phase 2 P2-7(2026-05-20):App /api/app/v1/my/certificates 1 endpoint
  // 沿 docs/app-api-p2-7-my-certificates-review.md §4 endpoint 契约 + §5 字段集恰好 12;
  // 独立 AppMyCertificatesService(沿 D-P2-7-9;**不** thin-wrap certificates.service.list;
  // **不**新增 listForMember);PrismaService 直查 Certificate(memberId + deletedAt:null + 可选
  // certStatusCode / certTypeCode filter;orderBy createdAt desc);
  // 0 新 BizCode / 0 schema / 0 migration / 0 新依赖;
  // 行为契约沿 D-P2-7-15 + §11.1 锁定。
  ['get', '/api/app/v1/my/certificates'],

  // System surface(Ops-* tag;65 路由):终态前缀 /api/system/v1/*
  // (Route B 终态;v2 老前缀已于 Phase 4 删除,沿 docs/api-surface-migration-plan.md §3.4)。
  ['get', '/api/system/v1/dict-options/{typeCode}'],
  ['get', '/api/system/v1/dict-types'],
  ['post', '/api/system/v1/dict-types'],
  ['get', '/api/system/v1/dict-types/{id}'],
  ['patch', '/api/system/v1/dict-types/{id}'],
  ['patch', '/api/system/v1/dict-types/{id}/status'],
  ['delete', '/api/system/v1/dict-types/{id}'],
  ['get', '/api/system/v1/dict-items'],
  ['post', '/api/system/v1/dict-items'],
  ['get', '/api/system/v1/dict-items/tree'],
  ['get', '/api/system/v1/dict-items/{id}'],
  ['patch', '/api/system/v1/dict-items/{id}'],
  ['patch', '/api/system/v1/dict-items/{id}/status'],
  ['delete', '/api/system/v1/dict-items/{id}'],
  ['get', '/api/system/v1/contribution-policies'],
  ['post', '/api/system/v1/contribution-policies'],
  ['get', '/api/system/v1/contribution-policies/{id}'],
  ['get', '/api/system/v1/contribution-policies/{id}/versions'],
  ['post', '/api/system/v1/contribution-policies/{id}/versions'],
  ['get', '/api/system/v1/contribution-policies/{id}/versions/{versionId}'],
  ['post', '/api/system/v1/contribution-policies/{id}/versions/{versionId}/activate'],
  ['post', '/api/system/v1/contribution-policies/{id}/versions/{versionId}/retire'],
  ['get', '/api/system/v1/contribution-rules'],
  ['get', '/api/system/v1/contribution-shadow/windows'],
  ['get', '/api/system/v1/contribution-shadow/windows/{windowId}/summary'],
  ['get', '/api/system/v1/contribution-shadow/windows/{windowId}/candidates'],
  ['get', '/api/system/v1/contribution-shadow/windows/{windowId}/candidates/{auditLogId}'],
  ['get', '/api/system/v1/contribution-shadow/windows/{windowId}/attempts/{attemptId}/comparisons'],
  ['post', '/api/system/v1/contribution-rules'],
  ['get', '/api/system/v1/contribution-rules/{id}'],
  ['patch', '/api/system/v1/contribution-rules/{id}'],
  ['delete', '/api/system/v1/contribution-rules/{id}'],
  ['get', '/api/system/v1/audit-logs'],
  ['get', '/api/system/v1/audit-logs/{id}'],
  ['get', '/api/system/v1/permissions'],
  // P1-32 PR 2(冻结稿 §9.1):权限目录只读投影。复用 rbac.permission.read,零新增权限码;
  // 一次返回全部条目、**不分页**(分页铁律的已登记例外,见 reference/response-pagination-errors.md §4)。
  ['get', '/api/system/v1/permissions/catalog'],
  ['post', '/api/system/v1/permissions'],
  ['patch', '/api/system/v1/permissions/{id}'],
  ['delete', '/api/system/v1/permissions/{id}'],
  ['get', '/api/system/v1/roles'],
  // F1/A4(admin-api-fe-integration-roadmap.md §4 A4;D4:roles 选择器落 system/v1)。
  ['get', '/api/system/v1/roles/options'],
  ['post', '/api/system/v1/roles'],
  ['get', '/api/system/v1/roles/{id}'],
  ['patch', '/api/system/v1/roles/{id}'],
  ['delete', '/api/system/v1/roles/{id}'],
  // P1-32 PR 4b(冻结稿 §9.2 / §9.3):读 / 预览面。**零新增权限码** ——
  // GET 复用 rbac.role.read(GET /roles/{id} 同码,且今天就已返回完整 permissions[]);
  // preview 复用 rbac.role-permission.{create,delete} + require=all,与 PUT 逐字相同。
  // ⚠️ GET 返回**一个对象**(role / permissionRevision / permissionCodes[] / editPolicy),
  //    不是集合端点 ⇒ 分页铁律无适用对象,也**不**进 §4 那张「整取型只读目录」例外表
  //    (那张表要求「固定参考集合」,角色权限集是运行时数据)。详见 controller 头注。
  // ⚠️ P1-32 PR 8(2026-08-24):两条旧增量端点已退役 —— `POST …/permissions`(assign)与
  //    `DELETE …/permissions/{permissionId}`(revoke)。写面只剩 `PUT` 与 `POST …/preview`。
  ['get', '/api/system/v1/roles/{id}/permissions'],
  ['put', '/api/system/v1/roles/{id}/permissions'],
  // preview 是 POST + @HttpCode(200):入参含 permissionCodes[](≤100)+ expectedRevision,
  // 塞 query string 要自己编数组;零写入靠 service 的 dry-run 分支表达,不靠动词。
  ['post', '/api/system/v1/roles/{id}/permissions/preview'],
  ['get', '/api/system/v1/users/{userId}/roles'],
  ['post', '/api/system/v1/users/{userId}/roles'],
  ['delete', '/api/system/v1/users/{userId}/roles/{roleId}'],
  ['get', '/api/system/v1/rbac/me/permissions'],
  ['post', '/api/system/v1/rbac/reload'],
  // v0.49 部门数据范围:三源授权有效权限码前端出口；旧 rbac/me/permissions 语义零变化。
  ['get', '/api/system/v1/authz/me/effective-permissions'],
  ['get', '/api/system/v1/attachment-type-configs'],
  ['post', '/api/system/v1/attachment-type-configs'],
  ['get', '/api/system/v1/attachment-type-configs/{id}'],
  ['patch', '/api/system/v1/attachment-type-configs/{id}'],
  ['patch', '/api/system/v1/attachment-type-configs/{id}/status'],
  ['delete', '/api/system/v1/attachment-type-configs/{id}'],
  ['get', '/api/system/v1/attachment-mime-configs'],
  ['post', '/api/system/v1/attachment-mime-configs'],
  ['get', '/api/system/v1/attachment-mime-configs/{id}'],
  ['patch', '/api/system/v1/attachment-mime-configs/{id}'],
  ['patch', '/api/system/v1/attachment-mime-configs/{id}/status'],
  ['delete', '/api/system/v1/attachment-mime-configs/{id}'],
  ['get', '/api/system/v1/attachment-size-limit-configs'],
  ['post', '/api/system/v1/attachment-size-limit-configs'],
  ['get', '/api/system/v1/attachment-size-limit-configs/{id}'],
  ['patch', '/api/system/v1/attachment-size-limit-configs/{id}'],
  ['delete', '/api/system/v1/attachment-size-limit-configs/{id}'],
  ['get', '/api/system/v1/storage-settings'],
  ['patch', '/api/system/v1/storage-settings'],
  ['post', '/api/system/v1/storage-settings/reset-credentials'],

  // SMS 基础设施 T2(2026-06-10;冻结评审稿 docs/archive/reviews/sms-verification-infra-review.md §3.2):
  // settings 三端点动词镜像 storage-settings 现状(评审稿 E-1)+ send-logs 分页只读;
  // T3 已增 app/v1/me/phone* 两端点与 admin 清号端点(见各 surface 段)。
  ['get', '/api/system/v1/sms-settings'],
  ['patch', '/api/system/v1/sms-settings'],
  ['post', '/api/system/v1/sms-settings/reset-credentials'],
  ['get', '/api/system/v1/sms-send-logs'],

  // 微信小程序登录 T2(2026-06-12;冻结评审稿 docs/archive/reviews/wechat-mini-login-review.md §3.2):
  // settings 三端点动词镜像 sms-settings 现状(评审稿 E-6),159→162;
  // T3 将增 auth/v1 三公开端点 + app/v1/me/wechat 两端点 + admin 清除端点(届时 →168)。
  ['get', '/api/system/v1/wechat-settings'],
  ['patch', '/api/system/v1/wechat-settings'],
  ['post', '/api/system/v1/wechat-settings/reset-credentials'],

  // 企业微信接入 T2(2026-08-01;冻结稿 docs/archive/reviews/wecom-integration-t0-terminal-review.md §6.1):
  // settings 四端点(438→442)—— 前三个动词镜像 wechat/sms-settings 现状,
  // 第四个 test-connection 是本批特有的只读诊断(只返计数,不返任何成员/部门/标签 ID)。
  // T3 将增 auth/v1 OAuth 公开端点 + app/v1/me/wecom + admin 清除端点。
  ['get', '/api/system/v1/wecom-settings'],
  ['patch', '/api/system/v1/wecom-settings'],
  ['post', '/api/system/v1/wecom-settings/reset-credentials'],
  ['post', '/api/system/v1/wecom-settings/test-connection'],

  // 招新一期 · 实名核验通道 T2(2026-06-18):realname-settings 三端点(评审稿 §3.2 端点 1-3;
  // 路径动词镜像 wechat/sms-settings;183→186);T3 将增 recruitment 公开/admin 端点(届时 →~196)。
  ['get', '/api/system/v1/realname-settings'],
  ['patch', '/api/system/v1/realname-settings'],
  ['post', '/api/system/v1/realname-settings/reset-credentials'],

  // Admin surface(Admin-* tag;79 路由):终态前缀 /api/admin/v1/*
  // (Route B 终态;v2 老前缀已于 Phase 4 删除,沿 docs/api-surface-migration-plan.md §3.4)。
  // 注:历史 mobile-like 自助端点已收口到 App surface(/api/app/v1/me|my/*);
  // 原 *-legacy controller 已于 Phase 4 删除,App 自助流由 app-me / app-my-* controller 承载。
  // Admin 自视角本人身份只读 bootstrap(2026-06-14;AdminMeController,单一 'Admin - Me' tag;
  // 任意登录用户返本人身份 9 字段,不内联角色/权限——权限走 system/v1/rbac/me/permissions)。
  ['get', '/api/admin/v1/me'],
  ['get', '/api/admin/v1/users'],
  // F1/A2(admin-api-fe-integration-roadmap.md §4 A2)。
  ['get', '/api/admin/v1/users/options'],
  ['post', '/api/admin/v1/users'],
  ['get', '/api/admin/v1/users/{id}'],
  ['patch', '/api/admin/v1/users/{id}'],
  ['put', '/api/admin/v1/users/{id}/password'],
  ['patch', '/api/admin/v1/users/{id}/role'],
  ['patch', '/api/admin/v1/users/{id}/status'],
  ['delete', '/api/admin/v1/users/{id}'],
  // SMS 基础设施 T3(评审稿 §3.2 ⑦):管理员清除绑定手机号(幂等;解除绑定唯一路径)。
  ['delete', '/api/admin/v1/users/{id}/phone'],
  // 微信小程序登录 T3(wechat 评审稿 §3.2 ⑨):管理员清除绑定微信 openid(幂等;镜像清号)。
  ['delete', '/api/admin/v1/users/{id}/wechat'],
  // 企业微信接入 T3(冻结稿 §6.4):管理员清除企业微信身份(幂等;镜像清号 / 清微信)。
  ['delete', '/api/admin/v1/users/{id}/wecom'],
  ['get', '/api/admin/v1/organizations'],
  ['get', '/api/admin/v1/organizations/tree'],
  // F1/A3(admin-api-fe-integration-roadmap.md §4 A3)。
  ['get', '/api/admin/v1/organizations/options'],
  ['get', '/api/admin/v1/organizations/tree-options'],
  ['post', '/api/admin/v1/organizations'],
  ['get', '/api/admin/v1/organizations/{id}'],
  ['patch', '/api/admin/v1/organizations/{id}'],
  ['patch', '/api/admin/v1/organizations/{id}/status'],
  // 终态 scoped-authz PR1(2026-07-01 goal「组织基座」;冻结稿 §8.3/§11 PR1):reparent 重挂父级。
  ['post', '/api/admin/v1/organizations/{id}/move'],
  ['delete', '/api/admin/v1/organizations/{id}'],
  ['get', '/api/admin/v1/group-rosters'],
  ['get', '/api/admin/v1/group-rosters/{id}/members'],
  ['post', '/api/admin/v1/group-rosters/{id}/contact'],
  ['get', '/api/admin/v1/supervised-rosters'],
  ['get', '/api/admin/v1/supervised-rosters/{id}/members'],
  ['post', '/api/admin/v1/supervised-rosters/{id}/contact'],
  ['get', '/api/admin/v1/members'],
  // F1/A1(admin-api-fe-integration-roadmap.md §4 A1)。
  ['get', '/api/admin/v1/members/options'],
  ['post', '/api/admin/v1/members'],
  ['get', '/api/admin/v1/members/{id}'],
  ['patch', '/api/admin/v1/members/{id}'],
  ['patch', '/api/admin/v1/members/{id}/status'],
  ['post', '/api/admin/v1/members/{id}/identity-corrections'],
  ['delete', '/api/admin/v1/members/{id}'],
  // 队员账号闭环 v1(MVP,2026-07-07):开号(手机验证码登录,不设密码),320→321。
  ['post', '/api/admin/v1/members/{id}/account'],
  // 队员账号闭环 v2(2026-07-07;冻结评审稿 docs/archive/reviews/member-account-loop-v2-review.md):
  // 绑定既有悬空账号 / 解绑(只断链)/ 退号重开 / 队员面启停账号,+4 路由,321→325。
  ['post', '/api/admin/v1/members/{id}/account/bind'],
  ['post', '/api/admin/v1/members/{id}/account/unbind'],
  ['post', '/api/admin/v1/members/{id}/account/reopen'],
  ['patch', '/api/admin/v1/members/{id}/account/status'],
  ['post', '/api/admin/v1/members/{id}/account/phone-change/review'],
  ['post', '/api/admin/v1/members/{id}/account/phone-change/isolate'],
  ['post', '/api/admin/v1/members/{id}/account/phone-change/send-code'],
  ['post', '/api/admin/v1/members/{id}/account/phone-change/confirm'],
  // B7: 会员受众标签查询与全量替换，+2 路由，529→531。
  // issue #1055 T4(2026-08-20):队员标准照闭环。**四个**端点而不是 issue §8.1 写的五个 ——
  // upload-url 与 confirm-upload 按 T3 已拍板的口径合成一次 multipart POST
  // (服务端要规范化就必须看见字节;签名 URL 直传会让未规范化的原图带着 EXIF/GPS 先落进 storage)。
  // 读当前复用 member.read.record;管理与作废用 member-portrait.manage.record;
  // 历史另有 member-portrait.read.history —— 看得见当前不等于看得见历史。
  ['get', '/api/admin/v1/members/{id}/official-portrait'],
  ['post', '/api/admin/v1/members/{id}/official-portrait'],
  ['delete', '/api/admin/v1/members/{id}/official-portrait'],
  ['get', '/api/admin/v1/members/{id}/official-portraits'],
  ['get', '/api/admin/v1/members/{id}/audience-tags'],
  ['put', '/api/admin/v1/members/{id}/audience-tags'],
  // 参与域生命周期收口⑤(v0.40.0):一键离队,+1 路由,328→329。
  ['get', '/api/admin/v1/members/{id}/offboard-impact'],
  ['post', '/api/admin/v1/members/{id}/offboard'],
  // 队员账号闭环 v2 批量开号(2026-07-07):+1 路由,325→326。
  ['post', '/api/admin/v1/members/accounts/bulk-grant'],
  ['post', '/api/admin/v1/members/accounts/bulk-grant/review'],
  ['get', '/api/admin/v1/members/{memberId}/memberships'],
  ['post', '/api/admin/v1/members/{memberId}/memberships'],
  ['patch', '/api/admin/v1/members/{memberId}/memberships/{id}'],
  ['delete', '/api/admin/v1/members/{memberId}/memberships/{id}'],
  ['get', '/api/admin/v1/members/{memberId}/profile'],
  ['post', '/api/admin/v1/members/{memberId}/profile'],
  ['patch', '/api/admin/v1/members/{memberId}/profile'],
  ['get', '/api/admin/v1/members/{memberId}/emergency-contacts'],
  ['post', '/api/admin/v1/members/{memberId}/emergency-contacts'],
  ['patch', '/api/admin/v1/members/{memberId}/emergency-contacts/{id}'],
  ['delete', '/api/admin/v1/members/{memberId}/emergency-contacts/{id}'],
  ['get', '/api/admin/v1/members/{memberId}/certificates'],
  ['post', '/api/admin/v1/members/{memberId}/certificates'],
  ['get', '/api/admin/v1/members/{memberId}/certificates/qualification-flag'],
  ['get', '/api/admin/v1/members/{memberId}/certificates/{id}'],
  ['patch', '/api/admin/v1/members/{memberId}/certificates/{id}'],
  ['delete', '/api/admin/v1/members/{memberId}/certificates/{id}'],
  ['patch', '/api/admin/v1/members/{memberId}/certificates/{id}/verify'],
  ['patch', '/api/admin/v1/members/{memberId}/certificates/{id}/reject'],
  // 证书标准库 PR-3(2026-07-30;冻结稿 §13.1 / §13.2):通用证书标准 7 + 队内认定规则 6 = 13。
  //
  // `/options` 必须在 `/{id}` **之前**被 Nest 声明,否则会被动态段吞掉(恒 404)。
  // 本表不体现声明顺序 —— 顺序由 controller 内方法次序保证,
  // 且 e2e「§16.4 options 替代入口码」用真请求证明它没被吞。
  ['get', '/api/admin/v1/certificate-standards'],
  ['post', '/api/admin/v1/certificate-standards'],
  // 证书标准库 PR-5(2026-07-30;冻结评审稿 v1.2 §13.5 / §13.6 / §14):
  //   证据读取 1(RECRUITMENT 读 sourceClaim.imageKeys;ADMIN 经 AttachmentsService 的
  //   可读性 + pinned ledger,另需 attachment.view —— 维护者拍板走方案 A,
  //   不在 attachments 的「仅限 content-* owner」护栏上开口)
  //   + 全局工作台 2(跨队员;scope 先下推再分页与计数,§15.7)。零新增权限码。
  ['get', '/api/admin/v1/members/{memberId}/certificates/{id}/evidence-urls'],
  ['get', '/api/admin/v1/certificates'],
  ['get', '/api/admin/v1/certificates/stats'],
  ['get', '/api/admin/v1/certificate-standards/options'],
  ['get', '/api/admin/v1/certificate-standards/{id}'],
  ['patch', '/api/admin/v1/certificate-standards/{id}'],
  ['delete', '/api/admin/v1/certificate-standards/{id}'],
  ['patch', '/api/admin/v1/certificate-standards/{id}/status'],
  ['get', '/api/admin/v1/certificate-standards/{standardId}/recognition-policies'],
  ['post', '/api/admin/v1/certificate-standards/{standardId}/recognition-policies'],
  ['get', '/api/admin/v1/certificate-recognition-policies/{id}'],
  ['patch', '/api/admin/v1/certificate-recognition-policies/{id}'],
  ['delete', '/api/admin/v1/certificate-recognition-policies/{id}'],
  ['patch', '/api/admin/v1/certificate-recognition-policies/{id}/status'],

  // 保险模块 T2 + D-INSURANCE v3 PR2:队统一保单 CRUD +
  // 覆盖名单管理(单加/一键加幂等/移除)+ admin 查队员自购保险(read.other,镜像 certificates
  // N:1 子资源数组无分页)。判权全部 service 层 rbac.can(team-insurance-policy 6 码 +
  // member-insurance.read.other)。PR2 唯一新增 review route 走
  // member-insurance.review.record，body 仅 decision + required expectedVersion。
  ['get', '/api/admin/v1/team-insurance-policies'],
  ['post', '/api/admin/v1/team-insurance-policies'],
  ['get', '/api/admin/v1/team-insurance-policies/{id}'],
  ['patch', '/api/admin/v1/team-insurance-policies/{id}'],
  ['delete', '/api/admin/v1/team-insurance-policies/{id}'],
  ['get', '/api/admin/v1/team-insurance-policies/{id}/members'],
  ['post', '/api/admin/v1/team-insurance-policies/{id}/members'],
  ['post', '/api/admin/v1/team-insurance-policies/{id}/members/add-all-active'],
  ['delete', '/api/admin/v1/team-insurance-policies/{id}/members/{memberId}'],
  ['get', '/api/admin/v1/members/{memberId}/insurances'],
  ['get', '/api/admin/v1/members/{memberId}/insurances/overview'],
  ['post', '/api/admin/v1/members/{memberId}/insurances/{insuranceId}/review'],
  // 保险审核工作台:跨队员面,不属于任何一个队员故挂顶层。
  // 保单号恒掩码(policyNumberMasked),明文只在上面那个单人面。
  ['get', '/api/admin/v1/member-insurances'],
  ['get', '/api/admin/v1/activities'],
  // F1/A6(admin-api-fe-integration-roadmap.md §4 A6)。
  ['get', '/api/admin/v1/activities/options'],
  // ActivityOS V1 L2:本人单场次草稿及发布提审；复用既有组织/责任/授权，不新增权限码。
  ['get', '/api/admin/v1/activities/organization-options'],
  ['get', '/api/admin/v1/activities/activity-type-options'],
  ['get', '/api/admin/v1/activities/template-version-options'],
  ['post', '/api/admin/v1/activities/from-template'],
  ['post', '/api/admin/v1/activities/simple-direct'],
  ['get', '/api/admin/v1/activities/{id}/simple-draft'],
  ['put', '/api/admin/v1/activities/{id}/simple-draft'],
  ['post', '/api/admin/v1/activities/{id}/publish-reviews'],
  ['post', '/api/admin/v1/activities'],
  ['get', '/api/admin/v1/activities/{id}'],
  ['patch', '/api/admin/v1/activities/{id}'],
  ['delete', '/api/admin/v1/activities/{id}'],
  ['patch', '/api/admin/v1/activities/{id}/publish'],
  // B7: 以会员受众标签发布，+1 路由，531→532。
  ['patch', '/api/admin/v1/activities/{id}/publish-with-audience-tags'],
  ['patch', '/api/admin/v1/activities/{id}/cancel'],
  ['post', '/api/admin/v1/activities/{id}/complete'],
  // P2-14 刀 A:封面 / 图集改附件制。写入口从 create/update 的裸 URL 字段
  // 搬到这两条专用路由(附件必须先归属本活动 ⇒ create 时结构上无法校验)。
  ['put', '/api/admin/v1/activities/{id}/cover'],
  ['put', '/api/admin/v1/activities/{id}/gallery'],
  // 活动责任闭环 PR-4:独立发布审核工作台 4 端点。
  ['get', '/api/admin/v1/activity-publish-reviews'],
  ['get', '/api/admin/v1/activity-publish-reviews/{id}'],
  ['get', '/api/admin/v1/activity-publish-reviews/{id}/referenced-policies'],
  ['post', '/api/admin/v1/activity-publish-reviews/{id}/approve'],
  ['post', '/api/admin/v1/activity-publish-reviews/{id}/return'],
  // 活动责任闭环 PR-5:负责人/协办人读取、增删、移交，以及 legacy 认领/补发起人 6 端点。
  ['get', '/api/admin/v1/activities/{activityId}/responsibilities'],
  ['post', '/api/admin/v1/activities/{activityId}/responsibilities/collaborators'],
  ['delete', '/api/admin/v1/activities/{activityId}/responsibilities/collaborators/{assignmentId}'],
  ['post', '/api/admin/v1/activities/{activityId}/responsibilities/transfer'],
  ['post', '/api/admin/v1/activities/{activityId}/responsibilities/claim'],
  ['post', '/api/admin/v1/activities/{activityId}/responsibilities/assign-initiator'],
  // 活动岗位与时段 F2:Admin 嵌套子资源 5 端点；两 GET login-only，三写复用 activity.update.record。
  ['post', '/api/admin/v1/activities/{activityId}/positions'],
  ['get', '/api/admin/v1/activities/{activityId}/positions'],
  ['get', '/api/admin/v1/activities/{activityId}/positions/{activityPositionId}'],
  ['patch', '/api/admin/v1/activities/{activityId}/positions/{activityPositionId}'],
  ['delete', '/api/admin/v1/activities/{activityId}/positions/{activityPositionId}'],
  // 审计刀 5 F1/F2：活动报名×实到核对 + 活动参与合计；两项读码带 activity ref。
  ['get', '/api/admin/v1/activities/{activityId}/reconciliation'],
  ['get', '/api/admin/v1/activities/{activityId}/participation-summary'],
  // 活动业务改造 v1.1 第 2 批第 ⑨b 刀：活动轴已生效账本。
  ['get', '/api/admin/v1/activities/{activityId}/participation-ledger'],
  // 活动评价 F3：Admin 实名分页 + 均分/五桶/评价率；复用 attendance.read.sheet + activity ref。
  ['get', '/api/admin/v1/activities/{activityId}/feedbacks'],
  ['get', '/api/admin/v1/activities/{activityId}/feedback-summary'],
  ['post', '/api/admin/v1/activities/{activityId}/registrations'],
  ['get', '/api/admin/v1/activities/{activityId}/registrations'],
  ['get', '/api/admin/v1/activities/{activityId}/registrations/export'],
  // 审计刀 5 F6：字面段先于 :id，逐条独立复用单条 approve/reject 全语义。
  ['patch', '/api/admin/v1/activities/{activityId}/registrations/bulk-approve'],
  ['patch', '/api/admin/v1/activities/{activityId}/registrations/bulk-reject'],
  ['get', '/api/admin/v1/activities/{activityId}/registrations/{id}/attachments'],
  [
    'get',
    '/api/admin/v1/activities/{activityId}/registrations/{id}/attachments/{answerId}/download',
  ],
  ['patch', '/api/admin/v1/activities/{activityId}/registrations/{id}/approve'],
  ['patch', '/api/admin/v1/activities/{activityId}/registrations/{id}/reject'],
  [
    'patch',
    '/api/admin/v1/activities/{activityId}/registrations/{id}/sessions/{sessionId}/approve',
  ],
  ['patch', '/api/admin/v1/activities/{activityId}/registrations/{id}/sessions/{sessionId}/reject'],
  ['patch', '/api/admin/v1/activities/{activityId}/registrations/{id}/cancel'],
  ['post', '/api/admin/v1/activities/{activityId}/registrations/{id}/reopen'],
  // 活动自助 GPS 签到 F3：Admin 证据分页 + 只读考勤提交草稿；两路复用
  // attendance.read.sheet，并以 activity ref 支持 GLOBAL / scoped 判权。
  ['get', '/api/admin/v1/activities/{activityId}/check-ins'],
  // 活动业务改造 v1.1 第 2 批第 ⑧b/⑨b 刀：审核 action + 跨活动工作台、详情、账本批次读面。
  ['get', '/api/admin/v1/attendance-settlements'],
  ['get', '/api/admin/v1/attendance-settlements/{settlementVersionId}/review-detail'],
  ['post', '/api/admin/v1/attendance-settlements/{id}/first-approve'],
  ['post', '/api/admin/v1/attendance-settlements/{id}/first-return'],
  ['post', '/api/admin/v1/attendance-settlements/{id}/final-approve'],
  ['post', '/api/admin/v1/attendance-settlements/{id}/final-return'],
  ['get', '/api/admin/v1/attendance-settlements/{id}/posting-batch'],
  // 队员/审批跨轴只读查询(2026-06-23;前端任务驱动后台 · GAP-001 Tier2 / GAP-002 Tier3):
  //   5 个 admin 只读端点,224→229(仅新增;复用 read 码零新码 / 零 schema 列 / 零 migration)。
  //   Tier2 跨活动横扫(审批工作台):registrations + attendance-sheets(根 @Get 加在既有
  //   AttendanceSheetsResourceController);Tier3 队员 360:members/:memberId/{registrations,
  //   attendance-records,contribution-summary}(贡献值实时算复用 team-join 封顶核,生涯累计 3/北京日)。
  ['get', '/api/admin/v1/registrations'],
  ['get', '/api/admin/v1/members/{memberId}/registrations'],
  ['get', '/api/admin/v1/members/{memberId}/contribution-summary'],
  // 审计刀 5 F3：队员 360 个人参与累计，既有 contribution-summary 原样保留。
  ['get', '/api/admin/v1/members/{memberId}/participation-summary'],
  // 活动业务改造 v1.1 第 2 批第 ⑨b 刀：队员轴已生效账本。
  ['get', '/api/admin/v1/members/{memberId}/participation-ledger'],
  // Activity OS R4 D8-1：队员轴正式时长证明，复用 attendance.read.sheet 访问面。
  ['get', '/api/admin/v1/members/{memberId}/participation-time-proof'],
  ['post', '/api/admin/v1/attachments'],
  ['get', '/api/admin/v1/attachments'],
  ['post', '/api/admin/v1/attachments/upload-url'],
  ['post', '/api/admin/v1/attachments/confirm-upload'],
  ['get', '/api/admin/v1/attachments/by-owner'],
  ['get', '/api/admin/v1/attachments/{id}'],
  ['patch', '/api/admin/v1/attachments/{id}'],
  ['delete', '/api/admin/v1/attachments/{id}'],
  // 招新一期(招新前段)T3(2026-06-18;冻结评审稿 recruitment-phase1-review.md §3.2):
  //   recruitment 10 路由,186→196。open/v1 公开报名 surface **首用**(api-surface-policy §0
  //   「预留→首用」解锁;第 5 canonical 前缀,见文件尾 CANONICAL_PREFIXES);admin/v1 轮次×4 + 报名×4。
  ['post', '/api/open/v1/recruitment/applications'],
  // 招新实名环节 OCR 改造(2026-06-22;冻结评审稿 recruitment-realname-ocr-review.md §3.2 端点 4b):
  //   +1 公开识别端点(扫证件 OCR 回填供申请人确认;无状态);仅新增。
  ['post', '/api/open/v1/recruitment/applications/recognize'],
  ['post', '/api/open/v1/recruitment/applications/query'],
  // 招新四期 S4a(H5 + 手机身份链;2026-06-24;冻结评审稿 recruitment-phase4-loop-optimization-review.md §3):
  //   +5 公开端点(身份链发码/验码 2 + 手机查询②/自助换微信/自助换手机 3);均 open/v1 仅新增,235→240。
  ['post', '/api/open/v1/recruitment/identity/send-code'],
  ['post', '/api/open/v1/recruitment/identity/verify-code'],
  ['post', '/api/open/v1/recruitment/applications/query-by-phone'],
  // 招新可用性收口 F6(2026-07-11;评审稿 §3 R4):自助撤销(公开双通道;0 新码)。
  ['post', '/api/open/v1/recruitment/applications/withdraw'],
  // 证书标准库 PR-4a-2(2026-07-30;冻结评审稿 v1.2 §8.1 / §13.3):一证一行的公开申报
  //   3 端点,取代旧「按类别整组覆盖上传」`POST applications/certificates`(本刀删除,
  //   不留兼容窗口 —— §21 约束 3)。同类别可提交多张、单证重传与撤回互不影响。
  ['post', '/api/open/v1/recruitment/certificate-claims'],
  ['post', '/api/open/v1/recruitment/certificate-claims/{id}/resubmit'],
  ['post', '/api/open/v1/recruitment/certificate-claims/{id}/withdraw'],
  ['post', '/api/open/v1/recruitment/applications/rebind-wechat'],
  ['post', '/api/open/v1/recruitment/applications/rebind-phone'],
  // 十项收口刀F(2026-07-11):公开公示名单(view-publicity 悬空动作收口;姓名+拟发号,公示=实发同源)。
  ['get', '/api/open/v1/recruitment/publicity'],
  // 证书标准库 PR-4a-1(2026-07-30;冻结评审稿 certificate-standard-library-t0-review.md v1.2 §13.3):
  //   公开证书标准选项(申请人侧选择器;只返 ACTIVE CREDENTIAL 且按招新证书类别过滤;
  //   不含认定规则细节;零新 RBAC 码 —— 公开面无判权,沿 recruitment throttler 限流)。
  ['get', '/api/open/v1/recruitment/certificate-standards'],
  ['post', '/api/admin/v1/recruitment/cycles'],
  ['get', '/api/admin/v1/recruitment/cycles'],
  ['get', '/api/admin/v1/recruitment/cycles/{id}'],
  ['patch', '/api/admin/v1/recruitment/cycles/{id}'],
  ['get', '/api/admin/v1/recruitment/applications'],
  ['get', '/api/admin/v1/recruitment/applications/{id}'],
  // 招新可用性收口 F2(2026-07-11;评审稿 recruitment-usability-closeout-review.md §3 R1):admin 改报名资料。
  ['patch', '/api/admin/v1/recruitment/applications/{id}'],
  ['get', '/api/admin/v1/recruitment/applications/{id}/id-card-image-url'],
  ['post', '/api/admin/v1/recruitment/applications/{id}/resolve'],
  // 证书标准库 PR-4a-2:旧 `applications/{id}/certificates/{category}/review` 与
  //   `applications/{id}/certificate-image-urls` **本刀删除**(§13.4)——
  //   category 不是证书实例 id,做不到同类别多张、单证重传与单证审核。
  // 招新可用性收口 F3(2026-07-11;评审稿 §3 R3):单人手动建档(批量 skip 项收尾通道)。
  ['post', '/api/admin/v1/recruitment/applications/{id}/promote-single'],
  // 招新二期(招新后段)T2(2026-06-19;冻结评审稿 recruitment-phase2-review.md §3.2):
  //   admin 标门槛 + 综合评定 + 公示名单,196→199(均 admin/v1,仅新增)。
  ['patch', '/api/admin/v1/recruitment/applications/{id}/thresholds'],
  ['post', '/api/admin/v1/recruitment/applications/{id}/evaluate'],
  ['get', '/api/admin/v1/recruitment/cycles/{id}/publicity-list'],
  // 招新二期 T3:一键发号(建 User+Member),199→200。
  ['post', '/api/admin/v1/recruitment/cycles/{id}/promote'],
  // 招新闭环优化 S2(2026-06-24;冻结评审稿 recruitment-phase4-loop-optimization-review.md §7):
  //   招新工作台聚合只读 stats(五组;纯读零 schema;复用 read.record 零新 RBAC 码;答 GAP-003)。
  ['get', '/api/admin/v1/recruitment/cycles/{id}/stats'],
  // 招新闭环优化 S6(2026-06-24;冻结评审稿 recruitment-phase4-loop-optimization-review.md §8):
  //   批量操作 3 端点(纯加端点,零 schema / 零新 RBAC 码)——批量标门槛(复用单行 markThreshold)/
  //   批量导出 CSV(脱敏复用 S3 toAdminDto)/ 一键发号前预检(复用 decidePromotionIssuance,预检=实发)。
  //   批量通知不做(挂 §9 / GAP-005,随 S7)。
  ['post', '/api/admin/v1/recruitment/applications/batch-mark-threshold'],
  ['post', '/api/admin/v1/recruitment/applications/export'],
  ['get', '/api/admin/v1/recruitment/cycles/{id}/promote-precheck'],
  // 证书标准库 PR-4a-1(2026-07-30;冻结评审稿 v1.2 §13.4):招新证书申报管理端 5 路由。
  //   集合挂报名下、单体挂扁平前缀(claimId 足够定位;旧 `:category` 路径在 PR-4a-2 删)。
  //   review 锁定 Standard/Policy/机构/编号/日期;revoke-review 是发号前纠错的独立动作。
  ['get', '/api/admin/v1/recruitment/applications/{applicationId}/certificate-claims'],
  ['get', '/api/admin/v1/recruitment/certificate-claims/{id}'],
  ['get', '/api/admin/v1/recruitment/certificate-claims/{id}/image-urls'],
  ['post', '/api/admin/v1/recruitment/certificate-claims/{id}/review'],
  ['post', '/api/admin/v1/recruitment/certificate-claims/{id}/revoke-review'],
  // 招新三期(入队:志愿者→队员)T2(2026-06-19;冻结评审稿 recruitment-phase3-review.md §3.2):
  //   team-join admin 面 8 端点(入队轮 CRUD 4 + 报名 list/detail/标 gate/综合评估 4),200→208(均 admin/v1,仅新增)。
  //   app 自助面(T3)/ 一键入队(T4)后续追加。
  ['post', '/api/admin/v1/team-join/cycles'],
  ['get', '/api/admin/v1/team-join/cycles'],
  ['get', '/api/admin/v1/team-join/cycles/{id}'],
  ['patch', '/api/admin/v1/team-join/cycles/{id}'],
  ['get', '/api/admin/v1/team-join/applications'],
  ['get', '/api/admin/v1/team-join/applications/{id}'],
  ['patch', '/api/admin/v1/team-join/applications/{id}/gates'],
  ['post', '/api/admin/v1/team-join/applications/{id}/evaluate'],
  ['post', '/api/admin/v1/team-join/applications/{id}/withdraw-evaluation'],
  // 招新三期 T4(2026-06-19;评审稿 §4.5):一键入队(设部门 + 级别 level-1),211→212。
  ['post', '/api/admin/v1/team-join/applications/{id}/join'],
  // 招新三期 T3(2026-06-19;评审稿 §3.2):app/v1/me 自助面 3 端点(发起/查进度/改候选),208→211。
  ['post', '/api/app/v1/me/team-join/applications'],
  ['get', '/api/app/v1/me/team-join/applications/current'],
  ['patch', '/api/app/v1/me/team-join/applications/{id}/targets'],
  // CMS 内容发布模块(第 28 模块)T2(2026-06-21;冻结评审稿 content-module-review.md §8 端点 1-12):
  //   admin/v1/contents 12 端点,212→224(仅 admin 面;app/open 面 T3/T4 后续追加)。
  //   判权 R 模式 content.* 5 码;附件端点(upload-url/confirm/删)经 AttachmentsService 写路径 RBAC;封面 set/clear。
  ['post', '/api/admin/v1/contents'],
  ['get', '/api/admin/v1/contents'],
  ['get', '/api/admin/v1/contents/{id}'],
  ['patch', '/api/admin/v1/contents/{id}'],
  ['delete', '/api/admin/v1/contents/{id}'],
  ['post', '/api/admin/v1/contents/{id}/publish'],
  ['post', '/api/admin/v1/contents/{id}/unpublish'],
  ['post', '/api/admin/v1/contents/{id}/archive'],
  ['post', '/api/admin/v1/contents/{id}/attachments/upload-url'],
  ['post', '/api/admin/v1/contents/{id}/attachments/confirm'],
  ['delete', '/api/admin/v1/contents/{id}/attachments/{attachmentId}'],
  ['put', '/api/admin/v1/contents/{id}/cover'],
  // CMS 内容发布模块(第 28 模块)T3/T4(2026-06-21;冻结评审稿 content-module-review.md §8 open/app):
  //   open/v1/contents 2 端点(@Public + content-public throttle〔第 10〕;仅 published+public,无码 `[public]`)
  //   + app/v1/contents 2 端点(canUseApp 准入 + 5 档可见性;无码 `[auth]`),224→228。
  //   读者出参零敏感(无 authorUserId / visibleOrganizationIds);签名 URL 为范围例外 a(§5.7)仅过可见级后返。
  ['get', '/api/open/v1/contents'],
  ['get', '/api/open/v1/contents/{id}'],
  ['get', '/api/app/v1/contents'],
  ['get', '/api/app/v1/contents/{id}'],
  // 统一通知模块 S1 站内信渠道(第 28 模块 notifications 扩 controller;2026-06-25;冻结评审稿
  //   unified-notification-dispatcher-review.md §5 / member-notification-review.md §6/§7),+12 → 255。
  //   admin/v1/notifications 8(CRUD + 状态机 publish/unpublish/archive;R 模式 notification.* 5 码,无 @RequirePermissions)
  //   + app/v1/notifications 4(list/unread-count/detail/mark-read;canUseApp 准入 + 4 档可见性〔复用 content.visibility 去 public〕,无码 [auth])。
  //   读者出参零敏感(无 authorUserId / visibleOrganizationIds / statusCode / readCount);unread-count 字面段声明于 :id 之前。
  ['post', '/api/admin/v1/notifications'],
  ['get', '/api/admin/v1/notifications'],
  ['get', '/api/admin/v1/notifications/{id}'],
  ['patch', '/api/admin/v1/notifications/{id}'],
  ['delete', '/api/admin/v1/notifications/{id}'],
  ['post', '/api/admin/v1/notifications/{id}/publish'],
  ['post', '/api/admin/v1/notifications/{id}/unpublish'],
  ['post', '/api/admin/v1/notifications/{id}/archive'],
  // 统一通知模块 S5 短信兜底渠道(2026-06-27;冻结评审稿 unified-notification-dispatcher-review.md §4),+1 → 260。
  //   admin/v1/notifications/:id/send-sms(显式发起短信兜底紧急召集;计费确认必需 confirmed=true 才真发,
  //   false 仅预览受众计数;R 模式 notification.send.sms 无 @RequirePermissions;短信永不随 publish 自动发)。
  ['post', '/api/admin/v1/notifications/{id}/send-sms'],
  // 企业微信 T6-1 定向通知 replay 运维入口(2026-08-03;第二轮外部评审 SHOULD-FIX 3 收口),+1 → 451。
  //   admin/v1/notifications/:id/replay-wecom(系统定向通知的企业微信重发;R 模式新码
  //   notification.replay.wecom〔绑 ops-admin,不绑 biz-admin〕无 @RequirePermissions)。
  //   **恒返 200**,结局在 outcome 十值闭集里(诊断端点:"为什么没重发"比"HTTP 几"更该一眼看到);
  //   判据(允许集 + 已 SENT / 在途 attempt / 非系统定向三条护栏)全在 NotificationOutboxService
  //   原语里,端点层零第二份 —— 连"通知存不存在"都不预检(那会是原语已有判断的第二份拷贝)。
  ['post', '/api/admin/v1/notifications/{id}/replay-wecom'],
  ['get', '/api/app/v1/notifications'],
  ['get', '/api/app/v1/notifications/unread-count'],
  ['get', '/api/app/v1/notifications/{id}'],
  ['post', '/api/app/v1/notifications/{id}/read'],
  // 统一通知模块 S2 微信订阅 quota 渠道(2026-06-25;冻结评审稿
  //   unified-notification-dispatcher-review.md §3/§7),+4 → 259。
  //   app/v1/notifications/subscriptions 2(ack 上报授权 quota +1 封顶 / status 查剩余配额;canUseApp 准入,无码 [auth];
  //   字面段 subscriptions/* 声明于 :id 之前)+ admin/v1/notification-wechat-templates 2(list / upsert 模板配置;
  //   R 模式 read.record / update.template,无 @RequirePermissions;独立 base path 避与 notifications/:id 冲突)。
  //   微信派发 = publish 事务外同步分支(NotificationDelivery 记账,零新端点);token/openid 零出参(L3)。
  ['post', '/api/app/v1/notifications/subscriptions/ack'],
  ['get', '/api/app/v1/notifications/subscriptions/status'],
  ['get', '/api/admin/v1/notification-wechat-templates'],
  ['put', '/api/admin/v1/notification-wechat-templates/{typeCode}'],
  // 终态 scoped-authz PR3「职务定义」(2026-07-01;冻结稿 §7.2),+9 → 274。
  //   positions 5(GET 列 / POST 建 / GET :id / PATCH :id / DELETE :id)+ position-rules 4
  //   (GET 列〔按 nodeTypeCode 过滤〕/ POST 建 / PATCH :id / DELETE :id;GET :id §7.2 未列不实装)。
  //   R 模式 position.*.definition 4 + position-rule.*.record 4,无 @Roles。
  ['get', '/api/admin/v1/positions'],
  // F1/A5(admin-api-fe-integration-roadmap.md §4 A5)。
  ['get', '/api/admin/v1/positions/options'],
  ['post', '/api/admin/v1/positions'],
  ['get', '/api/admin/v1/positions/{id}'],
  ['patch', '/api/admin/v1/positions/{id}'],
  ['delete', '/api/admin/v1/positions/{id}'],
  ['get', '/api/admin/v1/position-rules'],
  ['post', '/api/admin/v1/position-rules'],
  ['patch', '/api/admin/v1/position-rules/{id}'],
  ['delete', '/api/admin/v1/position-rules/{id}'],
  // 终态 scoped-authz PR4「任职」(2026-07-01;冻结稿 §7.3),+5 → 279。
  //   双轴:组织轴 GET 在任列表 / POST 任命 + 队员轴 GET 任职(含历史) + 扁平 POST 撤销 / GET 历史链。
  //   单 PositionAssignmentsController(@Controller('admin/v1') 共同前缀 + 完整子路径);
  //   R 模式 position-assignment.{read,create,revoke}.record + .read.history 4 码,无 @Roles。
  ['get', '/api/admin/v1/organizations/{orgId}/position-assignments'],
  ['post', '/api/admin/v1/organizations/{orgId}/position-assignments'],
  ['get', '/api/admin/v1/members/{memberId}/position-assignments'],
  ['post', '/api/admin/v1/position-assignments/{id}/revoke'],
  ['get', '/api/admin/v1/position-assignments/{id}/history'],
  // 终态 scoped-authz PR5「分管」(2026-07-01;冻结稿 §7.4),+6 → 285。
  //   扁平 GET 在任列表 / POST 建 / PATCH 改 / POST 撤销 + 队员轴 GET 分管范围 + 组织轴 GET 被谁分管。
  //   单 SupervisionAssignmentsController(@Controller('admin/v1') 共同前缀 + 完整子路径);
  //   R 模式 supervision-assignment.{read,create,update,revoke}.record 4 码,无 @Roles(分管绝不进判权路径)。
  ['get', '/api/admin/v1/supervision-assignments'],
  ['post', '/api/admin/v1/supervision-assignments'],
  ['get', '/api/admin/v1/members/{memberId}/supervision-scope'],
  ['get', '/api/admin/v1/organizations/{orgId}/supervisors'],
  ['patch', '/api/admin/v1/supervision-assignments/{id}'],
  ['post', '/api/admin/v1/supervision-assignments/{id}/revoke'],
  // 终态 scoped-authz PR6「RoleBinding」(2026-07-01;冻结稿 §7.5),+4 → 289。
  //   带 scope 的角色绑定管理面:GET 列 / POST 建 / PATCH 改 / DELETE 软删。
  //   单 RoleBindingsController(@Controller('admin/v1') 共同前缀 + 完整子路径 role-bindings[/:id]);
  //   R 模式 role-binding.{read,create,update,delete}.record 4 码,无 @Roles。
  //   UserRole→global RoleBinding 无损升级 = 判权唯一读源(RbacService 只读 GLOBAL);scoped 入库即止(判权是 PR8)。
  ['get', '/api/admin/v1/role-bindings'],
  ['post', '/api/admin/v1/role-bindings'],
  ['patch', '/api/admin/v1/role-bindings/{id}'],
  ['delete', '/api/admin/v1/role-bindings/{id}'],
  // 终态 scoped-authz PR10「authz/explain」(2026-07-02;冻结稿 §7.6 + §9 行 20),+1 → 290。
  //   权限解释可解释性出口(诊断读):POST 入 { userId, action, resourceRef? },出
  //   { targetUser, decision: AuthzDecision };deny 是 200 数据不是错误(resource_not_found 亦然),
  //   reason 稳定枚举(2 allow + 9 deny)入 OpenAPI 契约锁。
  //   AuthzController(authz 模块第一个 controller;@Controller('admin/v1') + 完整子路径 authz/explain);
  //   R 模式 authz.explain.decision 1 码,无 @Roles,无 audit(goal 决断④)。
  ['post', '/api/admin/v1/authz/explain'],
  // 终态 scoped-authz PR11「公告导入」(2026-07-02;冻结稿 §8.4 + §11 PR11),+2 → 292。
  //   两段式:POST preview(零写入诊断,逐行回显 ok/blocked/already-exists/needs-manual)+
  //   POST execute(幂等落库,单行失败不影响其它行)。AnnouncementImportController
  //   (@Controller('admin/v1') + 完整子路径 announcement-import/{preview,execute});
  //   R 模式 announcement-import.{preview,execute}.record 2 码,无 @Roles。
  ['post', '/api/admin/v1/announcement-import/preview'],
  ['post', '/api/admin/v1/announcement-import/execute'],
  // F1「A 组:搜索 & 选择器 + resolve-labels」(2026-07-04;冻结路线图
  //   admin-api-fe-integration-roadmap.md §4 A7;net-new meta 模块),+1 → 300(连同上方
  //   6 处 /options·/tree-options 插入共 +8,292→300)。跨资源批量 id→label 解析:POST 入
  //   { refs: [{type,id}] }(refs≤200),出 {[type]:{[id]:{label,...}}};per-type 读权限
  //   过滤 + 无权/不存在静默省略(D5)。R 模式 meta.resolve.label 1 码,无 @Roles,无 audit。
  ['post', '/api/admin/v1/meta/resolve-labels'],
  // F3「C 组:授权诊断 & role-bindings」(2026-07-04;冻结路线图
  //   admin-api-fe-integration-roadmap.md §4 C1/C2/C3 + D8/D9),+6 → 306。
  //   C1(D9):role-bindings /page 分页兄弟路由(旧 bare 数组端点逐字不动)+ GET :id detail +
  //   GET preview(dry-run 与 create 同参同校验,零写入)+ POST batch(≤200 逐条
  //   ok/blocked/already-exists,幂等,镜像 announcement-import);读三路复用 role-binding.read.record,
  //   batch 复用 role-binding.create.record(goal 拍板:preview 不设新码)。
  //   静态段(page/preview)在 controller 内先于 GET :id 声明(Nest 按声明序注册)。
  ['get', '/api/admin/v1/role-bindings/page'],
  ['get', '/api/admin/v1/role-bindings/preview'],
  ['get', '/api/admin/v1/role-bindings/{id}'],
  ['post', '/api/admin/v1/role-bindings/batch'],
  //   C2(D8):explain-batch = 单条 explain 的批量壳(≤200;同 11 值 reason 枚举,deny 是 200 数据;
  //   任一 userId 不存在 → 整请求 10001);扩 AuthzController;+1 码 authz.explain-batch.decision。
  ['post', '/api/admin/v1/authz/explain-batch'],
  //   C3(D8):action-state/batch = 批量业务态闸(调用者本人;allowed = authz 判权 ∧ 已注册 action 的
  //   状态机只读校验;reason ∈ 11 值 ∪ state_forbidden 入 OpenAPI)。第二个 controller
  //   ActionStateController(authz 模块内;三 StateMachine 以零依赖纯类入 providers,不 import 业务
  //   module 不成环);+1 码 authz.action-state.decision。
  ['post', '/api/admin/v1/authz/action-state/batch'],
  // F4「D 组:memberships 扁平/组织轴增强 + transfer」(2026-07-04;冻结路线图
  //   admin-api-fe-integration-roadmap.md §4 D 组),+7 → 313。
  //   扁平:分页总表(过滤 + expand=member,organization,D6)+ conflicts 只读诊断(多 ACTIVE PRIMARY /
  //   悬空队员 / 悬空组织 / 停用组织;数据体检面)+ transfer(唯一写端点:单事务 end 旧 + create 新,
  //   受既有 partial unique;+1 码 membership.transfer.record 绑 biz-admin + 1 audit event
  //   membership.transfer〔goal 显式预授权〕)+ GET :id detail(membership.read.record 预埋孤码实装,
  //   WARN 清零)。新 MembershipsAdminController(@Controller('admin/v1') 跨 memberships/organizations
  //   两根;既有队员轴 4 端点逐字不动)。静态段(conflicts/transfer)先于 GET :id 声明。
  ['get', '/api/admin/v1/memberships'],
  ['get', '/api/admin/v1/memberships/conflicts'],
  ['post', '/api/admin/v1/memberships/transfer'],
  ['get', '/api/admin/v1/memberships/{id}'],
  //   组织轴:归属分页(includeDescendants 展开)+ 队员下拉(复用 F1 members/options 同一份投影,
  //   member.read.record)+ 整树归属计数(直属/子树合计,单 groupBy 禁 N+1;org.read.node;
  //   OrganizationsController 静态段先于 :id)。
  ['get', '/api/admin/v1/organizations/{orgId}/memberships'],
  ['get', '/api/admin/v1/organizations/{orgId}/members/options'],
  ['get', '/api/admin/v1/organizations/tree-with-summary'],
  // F5「E 组:任职/分管总表 + preview」(2026-07-04;冻结路线图
  //   admin-api-fe-integration-roadmap.md §4 E1/E2),+6 → 319 = 路线图 F1–F5 全量落地终值。
  //   E1 任职:全局分页总表(organizationId+includeDescendants〔closure 直读仅列表过滤,沿本模块
  //   create() requireMembership 既有范式,非判权〕/memberId/positionId/status/q + expand=
  //   member,position,organization,D6;缺省含 REVOKED 历史,与组织轴仅 ACTIVE 刻意不同)+
  //   GET :id detail + POST preview(dry-run:任期+存在性+任命 5 校验**逐项收集** violations,
  //   零写入;goal 拍板复用 read 码不设新码;刻意不复用 create(dryRun) 沙箱——那是 first-failure
  //   + create 码 + 真实事务成本,见 service 注释)。扩既有 PositionAssignmentsController。
  ['get', '/api/admin/v1/position-assignments'],
  ['post', '/api/admin/v1/position-assignments/preview'],
  ['get', '/api/admin/v1/position-assignments/{id}'],
  //   E2 分管(D9 同型):/page 分页兄弟路由(旧 bare 数组端点〔仅 ACTIVE〕逐字不动;总表缺省含
  //   REVOKED 历史 + expand=supervisor,organization)+ GET :id detail + POST coverage-preview
  //   (dry-run 覆盖预演:EXACT=[该节点] / TREE=closure 展开含后代;展示读非判权,零写入;复用 read 码)。
  //   扩既有 SupervisionAssignmentsController;静态段(page/coverage-preview)先于 GET :id 声明。
  ['get', '/api/admin/v1/supervision-assignments/page'],
  ['post', '/api/admin/v1/supervision-assignments/coverage-preview'],
  ['get', '/api/admin/v1/supervision-assignments/{id}'],
  // 首页按权限展示报名待办与活动概览。
  ['get', '/api/admin/v1/meta/dashboard-summary'],
  // 审计刀 5 F5：两项读码可见组织范围求交，按 Activity.startAt UTC 月份聚合。
  ['get', '/api/admin/v1/meta/participation-overview'],
  // Integration Foundation v1 PR2(2026-08-28;规格书 §35):ServicePrincipal 控制面 8 端点。
  ['post', '/api/system/v1/service-principals'],
  ['get', '/api/system/v1/service-principals'],
  ['get', '/api/system/v1/service-principals/{id}'],
  ['patch', '/api/system/v1/service-principals/{id}'],
  ['patch', '/api/system/v1/service-principals/{id}/status'],
  ['post', '/api/system/v1/service-principals/{id}/credentials'],
  ['get', '/api/system/v1/service-principals/{id}/credentials'],
  ['post', '/api/system/v1/service-principals/{id}/credentials/{credentialId}/revoke'],
  // Integration Foundation v1 PR3(规格书 §12.3):Client Credentials 换 Service Token。
  ['post', '/api/auth/v1/service-token'],
  // Integration Foundation v1 PR5(规格书 §14/§36):Delegated Token 换取 + Grant 控制面。
  ['post', '/api/auth/v1/delegated-token'],
  ['post', '/api/system/v1/delegation-grants'],
  ['get', '/api/system/v1/delegation-grants'],
  ['get', '/api/system/v1/delegation-grants/{id}'],
  ['post', '/api/system/v1/delegation-grants/{id}/revoke'],
  // Integration Foundation v1 PR6(规格书 §37/§62):第六 surface 的唯一新增端点。
  ['get', '/api/integration/v1/me'],
  // Integration Foundation v1 PR7:首个业务面只读接入，只暴露活动类型最小参考数据。
  ['get', '/api/integration/v1/reference/activity-types'],
  // SRV-1: existing form and activity-scoped attachment storage shared by creation surfaces.
  ['get', '/api/admin/v1/activities/{id}/registration-form'],
  ['put', '/api/admin/v1/activities/{id}/registration-form'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/image-upload-url'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/image-confirm-upload'],
  ['get', '/api/app/v1/my/activity-authoring/activity-types'],
];

/**
 * 路由足迹的**唯一数字**。加端点时只改这里一处 ——
 * 生成器(`generate-authz-manifest.ts:525` 的 `contractCount()`)数的是 EXPECTED_ROUTES 的条目数,
 * 本文件的用例断言的是本常量;两者必须同源,否则「条目加了、断言没加」会以
 * 「contract spec 内部不一致」的形式在 docs:counts 上爆出来(本刀就是这么被拦下的)。
 */
const EXPECTED_ROUTE_COUNT = 726;

const NULLABLE_SETTINGS_ROUTES = [
  '/api/system/v1/storage-settings',
  '/api/system/v1/sms-settings',
  '/api/system/v1/wechat-settings',
  // 企业微信 T2:GET 不存在时同样返 data:null(冻结稿 §6.1「不存在时返回 data:null」)
  '/api/system/v1/wecom-settings',
  '/api/system/v1/realname-settings',
] as const;

function schemaAllowsNull(schema: OpenApiSchema | undefined): boolean {
  return schema?.nullable === true;
}

// 至少必须出现的 schema(DTO)清单。新增重要 DTO 时按需扩充。
const EXPECTED_SCHEMAS: readonly string[] = [
  'AdminMyPendingActivityPublishReviewDto',
  'AdminWithdrawMyActivityPublishReviewDto',
  'AdminMyActivityPublishReviewWithdrawalDto',
  'AppMyPendingActivityPublishReviewDto',
  'AppWithdrawMyActivityPublishReviewDto',
  'AppMyActivityPublishReviewWithdrawalDto',
  'ScheduleEditDto',
  'ScheduleRootEditDto',
  'EffectivePreviewDto',
  'ConfirmEffectiveDto',
  'EffectiveOverviewDto',
  'EffectiveSessionDto',
  'EffectiveTargetDto',
  'EffectiveTargetsDto',
  'EffectiveComparisonDto',
  'EffectiveReceiptDto',

  'MemberPhoneChangeDto',
  'MemberPhoneIsolationDto',
  'MemberPhoneReviewDto',
  'MemberPhoneReviewResponseDto',
  'MemberPhoneChallengeResponseDto',
  'VerifyMemberPhoneChangeDto',
  'AdminCreateSimpleActivityDto',
  'AdminSaveSimpleActivityDto',
  'AdminSubmitSimpleActivityReviewDto',
  'AdminSimpleActivityCreationResultDto',
  'AdminSimpleActivityInstanceDto',
  'AdminSimpleActivityPlaceDto',
  'AdminSimpleDraftPolicyDto',
  'AdminSimpleDraftPositionDto',
  'AdminSimpleDraftResponseDto',
  'AdminSimpleDraftReviewDto',
  'AdminSimpleDraftSessionDto',
  'AdminSimpleInlinePlaceDto',
  'AdminSimpleOrganizationOptionDto',
  'AdminSimplePlaceCoordinateDto',
  'AdminSimpleTemplateFamilyOptionDto',
  'AdminSimpleTemplateVersionOptionDto',
  'AppActivityTimeCorrectionJobDto',
  'LoginDto',
  'CreateUserDto',
  'UpdateUserDto',
  'UpdateUserRoleDto',
  'UpdateUserStatusDto',
  'ResetUserPasswordDto',
  'UserResponseDto',
  'LoginResponseDto',
  'HealthResponseDto',
  'PageResultDto',

  // D-INSURANCE v3 PR2:App/Admin 独立出参 + optional/required CAS 入参。
  'AppMyInsuranceDto',
  'UpdateAppMeInsuranceDto',
  'MemberInsuranceAdminResponseDto',
  'ReviewMemberInsuranceDto',

  // V2 dictionaries (Step 3)
  'CreateDictTypeDto',
  'UpdateDictTypeDto',
  'UpdateDictTypeStatusDto',
  'DictTypeResponseDto',
  'CreateDictItemDto',
  'UpdateDictItemDto',
  'UpdateDictItemStatusDto',
  'DictItemResponseDto',
  'DictOptionDto',
  'DictItemTreeNodeDto',

  // V2 organizations (Step 4)
  'CreateOrganizationDto',
  'UpdateOrganizationDto',
  'UpdateOrganizationStatusDto',
  'OrganizationResponseDto',
  'OrganizationReadDto',
  'OrganizationTreeNodeDto',

  'RosterContactRequestDto',
  'RosterContactResponseDto',
  'SupervisedRosterMemberDto',
  'SupervisedRosterOptionDto',
  'AppRosterContactRequestDto',
  'AppRosterContactResponseDto',
  'AppSupervisedRosterMemberDto',
  'AppSupervisedRosterOptionDto',

  // V2 members (Step 5)
  'CreateMemberDto',
  'UpdateMemberDto',
  'UpdateMemberStatusDto',
  'MemberResponseDto',

  // 终态 scoped-authz PR2(2026-07-01;冻结稿 §3.1/§7.1)memberships 组织归属
  'MembershipResponseDto',
  'CreateMembershipDto',
  'UpdateMembershipDto',

  // V2 第一阶段批次 1 member-profiles
  'CreateMemberProfileDto',
  'UpdateMemberProfileDto',
  'MemberProfileResponseDto',
  'MedicalNoteItemDto',

  // V2 第一阶段批次 1 emergency-contacts
  'CreateEmergencyContactDto',
  'UpdateEmergencyContactDto',
  'EmergencyContactResponseDto',

  // V2 第一阶段批次 2 certificates
  // 注:QualificationFlagQueryDto 是 @Query() DTO,NestJS Swagger 把其属性内联为
  // parameters,不进 components.schemas;这里**不列**,与 @Body() / 出参 DTO 区分。
  'CreateCertificateDto',
  'UpdateCertificateDto',
  'VerifyCertificateDto',
  'RejectCertificateDto',
  'CertificateResponseDto',
  'CertificateListItemDto',
  'QualificationFlagResponseDto',

  // V2 第一阶段批次 3A activities + activity-registrations
  // 注:ListActivitiesQueryDto / ListRegistrationsQueryDto / ListMyRegistrationsQueryDto /
  //   ExportRegistrationsQueryDto / ActivityIdParamDto / ActivityRegistrationIdParamDto
  //   均为 @Query / @Param DTO,被内联为 parameters,不进 components.schemas。
  'CreateActivityDto',
  'UpdateActivityDto',
  'CancelActivityDto',
  'PublishActivityDto',
  'ActivityResponseDto',
  'ActivityListItemDto',
  'CreateActivityPositionDto',
  'UpdateActivityPositionDto',
  'ActivityPositionResponseDto',
  'AppActivityPositionDto',
  'CreateRegistrationDto',
  'ApproveRegistrationDto',
  'RejectRegistrationDto',
  'CancelRegistrationDto',
  'ActivityRegistrationResponseDto',
  'ActivityRegistrationListItemDto',
  'ActivityRegistrationActivityPositionDto',
  // 活动责任闭环 PR-5:责任人/协办人投影和三类写入请求。
  'ActivityResponsibilitiesResponseDto',
  'ActivityResponsibilityAssignmentDto',
  'ActivityResponsibilityMemberDto',
  'CreateActivityCollaboratorDto',
  'TransferActivityOwnerDto',
  'ClaimLegacyActivityDto',
  'AssignLegacyActivityInitiatorDto',
  // 活动责任闭环 PR-6:App managed activities 独立 DTO，禁止从 Admin DTO 派生。
  'AppActivityInitiationOrganizationOptionDto',
  'AppManagedActivityListItemDto',
  'CreateAppManagedActivityDto',
  'UpdateAppManagedActivityDto',
  'AppManagedActivityDetailDto',
  'AppManagedActivityProjectionDto',
  'AppManagedMemberSummaryDto',
  'AppManagedMyResponsibilityDto',
  'AppManagedPublishReviewSummaryDto',
  'AppManagedActivityCountsDto',
  'AppManagedActivityClosureDto',
  'AppSubmitActivityChangeReviewDto',
  'AppActivityChangePositionDto',
  'CreateAppManagedActivityPositionDto',
  'UpdateAppManagedActivityPositionDto',
  'AppManagedActivityPositionDto',
  'AppCollaboratorOptionDto',
  'AppCollaboratorOptionsResponseDto',
  'CreateAppManagedCollaboratorDto',
  'TransferAppManagedActivityOwnerDto',
  'AppManagedResponsibilityAssignmentDto',
  'AppManagedResponsibilitiesDto',
  // 活动业务改造 v1.1 第 2 批第 ⑧b 刀:App 结算写面独立 DTO；不派生 Admin DTO，关账只返安全摘要。
  'AppSettlementGenerateCommandDto',
  'AppSettlementSubmitCommandDto',
  'AppSettlementWithdrawCommandDto',
  'AppSettlementCloseCommandDto',
  'AppSettlementGenerateResponseDto',
  'AppSettlementSubmitResponseDto',
  'AppSettlementWithdrawResponseDto',
  'AppSettlementCloseGapDto',
  'AppSettlementCloseCheckDto',
  'AppSettlementCloseResponseDto',
  // 活动责任闭环 PR-7:App managed registration 独立 DTO。
  'AppManagedRegistrationPositionDto',
  'AppManagedRegistrationMemberDto',
  'AppManagedRegistrationListItemDto',
  'AppManagedRegistrationDto',
  'ApproveAppManagedRegistrationDto',
  'RejectAppManagedRegistrationDto',
  'CancelAppManagedRegistrationDto',
  'BulkReviewAppManagedRegistrationsDto',
  'AppManagedRegistrationBulkFailureDto',
  'AppManagedRegistrationBulkResponseDto',

  // V2 第一阶段批次 3B attendances
  // 注:ListAttendanceSheetsQueryDto / MyAttendanceRecordsQueryDto / ActivityIdParamDto
  //   均为 @Query / @Param DTO,被内联为 parameters,不进 components.schemas。
  //   AttendanceMemberSummaryDto / AttendanceSheetActivitySummaryDto 仅作为嵌套字段类型,
  //   Swagger 内联为父 DTO 的 property 而不注册为 named schema(沿 batch 1 / 2 嵌套范式)。

  // 队员/审批跨轴只读查询(2026-06-23;GAP-001 Tier2 / GAP-002 Tier3):4 个 admin 出参 DTO,
  // 独立 admin-surface class(**不** extends / Pick / Omit 既有 list-item;沿 §2.1 / §0)。
  //   AdminRegistrationListItemDto(activity-registrations 模块)= 既有列表项 + activityTitle;
  //   AdminAttendanceSheetListItemDto / AdminMemberAttendanceRecordDto = 既有 + activity 上下文;
  //   MemberContributionSummaryDto = { memberId, contributionPoints }(生涯累计 capped 总分)。
  // 注:ListRegistrationsQueryDto / ListAttendanceSheetsQueryDto / PaginationQueryDto 复用既有
  //   @Query DTO,被内联为 parameters,不进 components.schemas;:memberId 为 raw @Param 同理。
  'AdminRegistrationListItemDto',
  'MemberContributionSummaryDto',

  // V2 第一阶段批次 4-B(APD 部门部长 / 副部长终审)
  // 活动业务改造 v1.1 第 2 批第 ⑧b 刀:Admin 结算审核写面；Params DTO 内联为 path parameter。
  'AdminSettlementApproveCommandDto',
  'AdminSettlementReturnCommandDto',
  'AdminSettlementReviewResponseDto',

  // V2 第一阶段批次 5-A contribution-rules
  // 注:ContributionRuleQueryDto 是 @Query() DTO,NestJS Swagger 把其属性内联为
  //   parameters,不进 components.schemas(沿 batch 3 ListActivities / Attendance 范式)。
  'CreateContributionRuleDto',
  'UpdateContributionRuleDto',
  'ContributionRuleResponseDto',

  // V2 第一阶段批次 6 PR #1 audit-logs
  // 注:AuditLogQueryDto 是 @Query() DTO,被内联为 parameters,不进 components.schemas。
  //   AuditContextDto 是嵌套 DTO(AuditLogResponseDto.context 字段引用),Swagger 注册为 named schema。
  'AuditContextDto',
  'AuditLogResponseDto',

  // V2.x C-6 RBAC 实施 PR #2 permissions(2026-05-14;沿 D7 v1.1 §5.2)
  // 注:ListPermissionsQueryDto 是 @Query() DTO,被内联为 parameters,不进 components.schemas。
  'CreatePermissionDto',
  'UpdatePermissionDto',
  'PermissionResponseDto',

  // V2.x C-6 RBAC 实施 PR #3 rbac-roles(2026-05-14;沿 D7 v1.1 §5.2.2 / §5.2.6)
  // 注:ListRbacRolesQueryDto 是 @Query() DTO,被内联为 parameters,不进 components.schemas。
  //   RbacRoleDetailResponseDto extends RbacRoleResponseDto + 含 permissions: PermissionResponseDto[]
  //   字段;Swagger 注册为独立 named schema。
  'CreateRbacRoleDto',
  'UpdateRbacRoleDto',
  'RbacRoleResponseDto',
  'RbacRoleDetailResponseDto',

  // V2.x C-6 RBAC 实施 PR #4 role-permissions(2026-05-14;沿 D7 v1.1 §5.2.3)
  // 注:RevokeRolePermissionParamDto 是 @Param() DTO,被内联为 parameters,不进 components.schemas。
  //   出参复用 RbacRoleDetailResponseDto(沿 RbacRole detail 范式)。
  // ⚠️ **P1-32 PR 8(2026-08-24)删掉了本组唯一的条目 `AssignRolePermissionsDto`** ——
  //    它是旧 `POST /roles/:id/permissions`(增量授权)的入参,端点退役后 DTO 一并删除。
  //    入参 DTO 只剩 `ReplaceRolePermissionsDto`(`PUT` 与 `POST …/preview` **共用同一个类**),
  //    它已登记在下方 P1-32 PR 4a 那组,故本组不再有条目,**整组只留这段注释**。
  //
  // 🔴 **本清单是第三份独立事实源,删端点时三处都要改**(踩过才写下来):
  //    ① `EXPECTED_ROUTES`(路由白名单)② `EXPECTED_ROUTE_COUNT`(计数常量)
  //    ③ **本清单 `EXPECTED_SCHEMAS`**(schema 名白名单)。
  //    ①② 的「不同源」已经在 `EXPECTED_ROUTE_COUNT` 头注里写过;③ **此前没人写过** ——
  //    它由 `it.each(EXPECTED_SCHEMAS)('Schema 仍存在: %s')` 消费,与两份 snapshot **各判各的**:
  //    snapshot 用 `-u` 刷新会自动跟上,而本清单**只会以「Schema 仍存在: X → undefined」的形式报错**,
  //    `-u` 对它一点作用都没有。⇒ 删 DTO 时别以为刷完快照就完了。

  // V2.x C-6 RBAC 实施 PR #5 user-roles(2026-05-14;沿 D7 v1.1 §5.2.4 / §5.2.6)
  // 注:UserIdParamDto / RevokeUserRoleParamDto 是 @Param() DTO,被内联为 parameters,
  //   不进 components.schemas。
  //   AssignUserRoleDto 是 @Body() 单字段 DTO,UserRoleResponseDto 是出参,均注册为 named schema。
  'AssignUserRoleDto',
  'UserRoleResponseDto',

  // V2.x C-6 RBAC 实施 PR #6 rbac me/permissions(2026-05-14;沿 D7 v1.1 §5.2.6 / §5.3)
  // MyPermissionsResponseDto 出参 + EffectiveRoleDto 嵌套 DTO(@ApiExtraModels 显式声明
  // 注册为独立 named schema)。
  'MyPermissionsResponseDto',
  'EffectiveRoleDto',

  // v0.49 部门数据范围:direct RoleBinding + 职务 policy + 分管三源的有效 permission code 并集。
  'EffectivePermissionsResponseDto',

  // V2.x C-6 RBAC 实施 PR #7 rbac reload(2026-05-14;沿 D7 v1.1 §5.2.5 / §5.4)
  // ReloadRbacDto 是 @Body() DTO + ReloadRbacResponseDto 是出参,均注册为 named schema。
  'ReloadRbacDto',
  'ReloadRbacResponseDto',

  // V2.x C-7 attachments 实施 PR #3 attachment-type-configs(2026-05-15;沿 D7 v1.0 §4.2 / §16 Q1-Q7)
  // CreateAttachmentTypeConfigDto / UpdateAttachmentTypeConfigDto / UpdateAttachmentTypeConfigStatusDto
  // 是 @Body() DTO;AttachmentTypeConfigResponseDto 是出参;均注册为 named schema。
  // 注:ListAttachmentTypeConfigsQueryDto 是 @Query() DTO 继承 PaginationQueryDto,
  //   NestJS swagger 反射时不一定独立 schema(若反射出来则也加入本表;否则保持注释即可)。
  'CreateAttachmentTypeConfigDto',
  'UpdateAttachmentTypeConfigDto',
  'UpdateAttachmentTypeConfigStatusDto',
  'AttachmentTypeConfigResponseDto',

  // V2.x C-7 attachments 实施 PR #4 attachment-mime-configs(2026-05-15;沿 D7 v1.0 §4.3 + Q1-Q8)
  // CreateAttachmentMimeConfigDto / UpdateAttachmentMimeConfigDto / UpdateAttachmentMimeConfigStatusDto
  // 是 @Body() DTO;AttachmentMimeConfigResponseDto 是出参;
  // AttachmentMimeConfigTypeConfigSummaryDto 是嵌套 typeConfig 摘要(@ApiExtraModels 显式注册);
  // 均注册为 named schema。
  'CreateAttachmentMimeConfigDto',
  'UpdateAttachmentMimeConfigDto',
  'UpdateAttachmentMimeConfigStatusDto',
  'AttachmentMimeConfigResponseDto',
  'AttachmentMimeConfigTypeConfigSummaryDto',

  // V2.x C-7 attachments 实施 PR #5 attachment-size-limit-configs(2026-05-15;沿 D7 v1.0 §4.4 + Q1-Q8)
  // CreateAttachmentSizeLimitConfigDto / UpdateAttachmentSizeLimitConfigDto 是 @Body() DTO;
  // AttachmentSizeLimitConfigResponseDto 是出参;
  // AttachmentSizeLimitConfigTypeConfigSummaryDto 是嵌套 typeConfig 摘要(Q4 v1.0:独立 DTO,
  //   不复用 mime 的 summary;@ApiExtraModels 显式注册);均注册为 named schema。
  // **本表无 UpdateStatusDto**(Q1 v1.0:本表无 status 字段;无独立 status 端点)。
  'CreateAttachmentSizeLimitConfigDto',
  'UpdateAttachmentSizeLimitConfigDto',
  'AttachmentSizeLimitConfigResponseDto',
  'AttachmentSizeLimitConfigTypeConfigSummaryDto',

  // V2.x C-7 attachments 实施 PR #6b attachments 主模块(2026-05-15;沿 D7 v1.0 §5.4)
  // CreateAttachmentDto / UpdateAttachmentDto 是 @Body() DTO;
  // AttachmentResponseDto 是出参(含 accessUrl 占位字段;Q14 v1.0 恒返 null);
  // 注:ListAttachmentsQueryDto / ListAttachmentsByOwnerQueryDto / PaginationQueryDto(me/uploaded)
  //   均为 @Query() DTO,被内联为 parameters,不进 components.schemas。
  //   IdParamDto 复用 common/dto/id-param.dto,不重复注册。
  'CreateAttachmentDto',
  'UpdateAttachmentDto',
  'AttachmentResponseDto',

  // V2.x C-7.5 实施 PR #10:upload-url + confirm-upload DTO(沿评审 §8.3 / §8.4 + Q-10-14)
  // GenerateUploadUrlDto:upload-url 入参(5 字段;沿 §8.3.1)
  // UploadUrlResponseDto:upload-url 出参(6 字段含 uploadToken;沿 §8.3.2)
  // ConfirmUploadDto:confirm-upload 入参(1 必填 + 1 可选;沿 §8.4.1)
  'GenerateUploadUrlDto',
  'UploadUrlResponseDto',
  'ConfirmUploadDto',

  // V2.x C-7.5 实施 PR #11:Storage Settings admin DTO(沿评审 §6.5 / §6.6 + Q-11)
  // StorageSettingsResponseDto:出参(永不含 secret/Encrypted/credentials;沿 §6.6.2)
  // UpdateStorageSettingsDto:PATCH 入参(白名单;严禁凭证字段)
  // ResetStorageCredentialsDto:reset 入参(仅 secretId + secretKey)
  'StorageSettingsResponseDto',
  'UpdateStorageSettingsDto',
  'ResetStorageCredentialsDto',

  // Phase 2 P2-1(2026-05-19):App /api/app/v1/me* DTO
  // AppMeResponseDto / AppMeAccountDto:GET /me + /me/account 出参,均独立注册为 named schema
  // (沿 Phase 0.7 §2.2 #1-#2:**禁止**继承 / Pick / Omit Admin DTO,DTO 物理隔离)。
  // AppCapabilityResponseDto + 6 个 namespace 子 DTO(account / activities / attendance /
  // certificates / tasks / managed):嵌套结构,均独立注册为 named schema(沿 §4.2 冻结结构)。
  // 沿 §4.3 #7:reason 字段是展示字符串,**不**绑定 BizCode 段位;P2-1 不新增 BizCode。
  'AppMeResponseDto',
  'AppMeAccountDto',
  'AppCapabilityResponseDto',
  'AppCapabilityAccountDto',
  'AppCapabilityActivitiesDto',
  'AppCapabilityAttendanceDto',
  'AppCapabilityCertificatesDto',
  'AppCapabilityTasksDto',
  'AppCapabilityManagedDto',

  // Phase 2 P2-2(2026-05-20):App /api/app/v1/me/profile DTO
  // AppSelfProfileDto:GET / PATCH 共用出参,字段恰好 9(沿 §2.4 v0.1 锁定)。
  // UpdateAppSelfProfileDto:PATCH 入参,字段恰好 2(`nickname` / `avatarKey`;沿 §3.1)。
  // 两 DTO 均独立注册为 named schema;**禁止**继承 / Pick / Omit Admin DTO(沿 §4.3 + Phase 0.7 §2.2)。
  'AppSelfProfileDto',
  'UpdateAppSelfProfileDto',

  // Phase 2 P2-4a(2026-05-20):App /api/app/v1/activities/available 列表 DTO
  // AppAvailableActivityListItemDto:列表 item 出参,字段恰好 11(沿 §4.1 v0.1 锁定);
  // 独立 class,**禁止**继承 / Pick / Omit / Mapped Types Admin DTO(沿 §4.3 + Phase 0.7 §2.2)。
  // 分页外层走 @ApiWrappedPageResponse(已注册 PageResultDto + AppAvailableActivityListItemDto)。
  'AppAvailableActivityListItemDto',

  // Phase 2 P2-4b(2026-05-20):App /api/app/v1/activities/{id} 详情 DTO
  // AppActivityDetailDto:详情出参在旧 17 项基础上只加 registrationMode / formVersion /
  // sessions；sessions 的岗位 projection 独立 App DTO，禁止继承 Admin DTO。
  'AppActivityDetailDto',
  'AppRegistrationInsuranceEligibilityDto',
  'AppActivityDetailSessionDto',
  'AppActivityDetailSessionPositionDto',
  'AppActivityDirectoryListItemDto',
  'AppActivityLifecycleResultDto',
  'AppEvidenceSealResultDto',
  'AppManagedActivityCancelCommandDto',
  'AppManagedActivityTerminateCommandDto',
  // 归档动作(2026-08-25 拍板;§6.6 + AC-004 / AC-064)。
  'AppManagedActivityArchiveCommandDto',
  'AppManagedActivityUnarchiveCommandDto',
  'AppActivityArchiveResultDto',
  'AppManagedActivityCloneCommandDto',
  'AppManagedActivityCloneResultDto',

  // Phase 2 P2-5a(2026-05-20):App /my/* registrations DTO(3 核心出参)
  // 字段集严格沿 docs/app-api-p2-5-registrations-review.md §8.2.1 (11 项) / §8.2.2
  // (12 项 - §16.B.2 不返 memberId = 11 项) / §8.2.3 (11 项)。
  // **禁止**继承 / Pick / Omit / IntersectionType / PartialType / OmitType / Mapped Types
  // admin DTO(沿 D-P2-5-6 + §8.1 + 风险 14.1)。
  // 注:ListAppMyRegistrationsQueryDto / ListAppMyActivitiesQueryDto 是 @Query() DTO
  // 继承 PaginationQueryDto,被 NestJS Swagger 内联为 parameters,**不**注册到
  // components.schemas(沿 batch 3 / P2-4 query DTO 同范式)。
  'AppMyRegistrationListItemDto',
  'AppMyRegistrationDto',
  'AppMyActivityListItemDto',

  // Phase 2 P2-5b(2026-05-20):App /my/registrations 2 入参 DTO
  // 字段集 additive 增加可选 activityPositionId(activityId + activityPositionId + extras);
  // CancelAppMyRegistrationDto 严格 1 字段(可选 cancelReason;沿 D-P2-5-9 不必填)。
  // **禁止**继承 / Pick / Omit / IntersectionType / PartialType / OmitType / Mapped Types
  // admin CreateRegistrationDto / CreateMyRegistrationDto / CancelRegistrationDto
  // (沿 D-P2-5-6 + §8.1 + 风险 14.1)。
  'CreateAppMyRegistrationDto',
  'CancelAppMyRegistrationDto',

  // 第 5 批：自助 QR/现场事实 DTO；path params 被 Swagger 内联，故不列。
  'AppActivityPunchDto',
  'AppActivityPunchReceiptDto',
  'AppActivityPunchStateDto',
  'AppManagedAttendanceQrCredentialDto',
  'IssueAppManagedAttendanceQrDto',
  'RevokeAppManagedAttendanceQrDto',
  'EarlyDepartureCloseAppManagedOnsitePunchDto',
  'CorrectAppManagedOnsitePunchDto',

  // Admin 服务段打卡证据列表。
  // ListActivityCheckInsQueryDto 继承 PaginationQueryDto，仅内联为 query parameters。
  'AdminActivityCheckInMemberDto',
  'AdminActivityCheckInListItemDto',

  // Phase 2 P2-7(2026-05-20):App /my/certificates 出参 DTO
  // 字段集严格沿 docs/app-api-p2-7-my-certificates-review.md §5.1 v0.1 锁定 12 项;
  // 独立 class,**禁止**继承 / Pick / Omit / IntersectionType / PartialType / OmitType /
  // Mapped Types admin CertificateResponseDto / CertificateListItemDto
  // (沿 D-P2-7-3 + Phase 0.6 §1.3 + Phase 0.7 §2.2)。
  // 注:ListAppMyCertificatesQueryDto 是 @Query() DTO,被 NestJS Swagger 内联为
  // parameters,**不**注册到 components.schemas(沿 P2-5a / P2-6 query DTO 同范式)。
  'AppMyCertificateDto',

  // Admin surface 本人身份 bootstrap(2026-06-14):GET /api/admin/v1/me 出参。
  // AdminMeResponseDto 独立注册为 named schema,字段集恰好 9(User 本体身份);
  // **禁止**继承 / Pick / Omit / Mapped Types 任何既有 DTO(含 AppMeResponseDto /
  // UserResponseDto;沿 api-surface-policy §2.1 四 surface DTO 物理隔离)。
  'AdminMeResponseDto',

  // 招新一期(招新前段)T3(2026-06-18;冻结评审稿 recruitment-phase1-review.md §3.2):
  //   recruitment DTO 物理隔离(独立 class,禁止继承 / Pick / Omit / Mapped Types)。
  //   admin 出参 RecruitmentApplicationAdminDto = 含 PII(列表掩码 / 详情全显由 service 控)。
  //   注:RecruitmentSubmitPayloadDto 走 multipart 内嵌 JSON 串(@Body('payload') string),
  //   **不**作为 @Body() 类型 → NestJS Swagger 不注册为 component schema(沿 query DTO 内联范式)。
  // 招新闭环优化 S4b(2026-06-24;评审稿 §2.1):submit 出参由 RecruitmentApplicationPublicDto 升级为
  //   RecruitmentSubmitResultDto(OCR 六分流:outcome 区分落记录 submitted 与不落记录的中性延迟引导
  //   retake/confirm/retry;**不暴露 riskLevel/forgery 分级**)。独立 class 物理隔离。
  'RecruitmentSubmitResultDto',
  // 招新闭环优化 S1(2026-06-24;评审稿 §4/§6):公开本人查询出参 enrich 为进度模型
  //   RecruitmentApplicationProgressDto(业务态 stage + 字典文案 + 门槛 todoList 真投影 +
  //   嵌套 RecruitmentTodoItemDto);独立 class 物理隔离。
  'RecruitmentApplicationProgressDto',
  'RecruitmentTodoItemDto',
  'RecruitmentQueryDto',
  // 招新四期 S4a(H5 + 手机身份链;2026-06-24):身份链发码/验码/手机查询②/换绑 DTO(注册为 named schema)
  'RecruitmentSendCodeDto',
  'RecruitmentSendCodeResponseDto',
  'RecruitmentVerifyCodeDto',
  'RecruitmentVerifyCodeResponseDto',
  'RecruitmentQueryByPhoneDto',
  'RecruitmentRebindWechatDto',
  'RecruitmentRebindPhoneDto',
  'RecruitmentCycleResponseDto',
  'CreateRecruitmentCycleDto',
  'UpdateRecruitmentCycleDto',
  'RecruitmentApplicationAdminDto',
  'ResolveRecruitmentApplicationDto',
  'IdCardImageUrlResponseDto',
  // OCR 鉴伪版充分利用(2026-06-29;评审稿 recruitment-ocr-anti-forgery-enrichment-review.md §4.2):
  //   recognize 响应嵌套 ocrDetail(字段级 + 卡片级告警 + 证件类型);3 个新 named schema。
  'RecruitmentOcrDetailDto',
  'RecruitmentOcrFieldDto',
  'RecruitmentOcrCardWarningsDto',
  // 招新闭环优化 S2(2026-06-24;评审稿 §7.1):招新工作台 stats 五组出参(独立 class 物理隔离;
  //   嵌套 today/pending/threshold(+ item)/evaluation/issuance 六个子 DTO 均注册为 named schema)。
  'RecruitmentCycleStatsDto',
  'RecruitmentStatsTodayDto',
  'RecruitmentStatsPendingDto',
  'RecruitmentStatsThresholdDto',
  'RecruitmentStatsThresholdItemDto',
  'RecruitmentStatsEvaluationDto',
  'RecruitmentStatsIssuanceDto',
  // 招新闭环优化 S6(2026-06-24;评审稿 §8):批量操作 DTO(独立 class 物理隔离)。
  //   批量标门槛入参 BatchMarkThresholdDto(+ 嵌套 match)/ 出参 BatchMarkThresholdResultDto(+ 嵌套 row);
  //   批量导出入参 ExportRecruitmentApplicationsDto(出参为 text/csv StreamableFile,无响应 schema);
  //   发号预检出参 PromotePrecheckResultDto(+ 嵌套 row)。
  'BatchMarkThresholdMatchDto',
  'BatchMarkThresholdDto',
  'BatchMarkThresholdRowResultDto',
  'BatchMarkThresholdResultDto',
  'ExportRecruitmentApplicationsDto',
  'PromotePrecheckRowDto',
  'PromotePrecheckResultDto',

  // CMS 内容发布模块(第 28 模块)T2(2026-06-21;冻结评审稿 content-module-review.md §6/§8):
  //   content admin DTO 物理隔离(独立 class,禁止继承 / Pick / Omit / Mapped Types)。
  //   入参 CreateContentDto / UpdateContentDto / ContentAttachmentUploadUrlDto /
  //   ContentAttachmentConfirmDto / SetContentCoverDto;出参 ContentAdminDetailDto /
  //   ContentAdminListItemDto + 嵌套 ContentAttachmentDto。
  //   注:ListContentAdminQueryDto 是 @Query() DTO,被 NestJS Swagger 内联为 parameters,
  //   **不**注册到 components.schemas(沿既有 query DTO 内联范式);附件端点复用
  //   UploadUrlResponseDto / AttachmentResponseDto(attachments 模块已注册)。
  'CreateContentDto',
  'UpdateContentDto',
  'ContentAttachmentUploadUrlDto',
  'ContentAttachmentConfirmDto',
  'SetContentCoverDto',
  'ContentAdminDetailDto',
  'ContentAdminListItemDto',
  'ContentAttachmentDto',

  // CMS 内容发布模块(第 28 模块)T3/T4(2026-06-21;冻结评审稿 content-module-review.md §8 open/app):
  //   open + app 读取面共用出参 ContentReadListItemDto / ContentReadDetailDto(独立 class,物理隔离;
  //   零 authorUserId / 零 visibleOrganizationIds;复用嵌套 ContentAttachmentDto)。
  //   注:ListContentReadQueryDto 是 @Query() DTO,被 NestJS Swagger 内联为 parameters,
  //   **不**注册到 components.schemas(沿既有 query DTO 内联范式)。
  'ContentReadListItemDto',
  'ContentReadDetailDto',

  // 统一通知模块 S1 站内信渠道(第 28 模块 notifications 扩 controller;2026-06-25;冻结评审稿
  //   unified-notification-dispatcher-review.md §5 / member-notification-review.md §6/§7):
  //   notification DTO 物理隔离(独立 class,禁止继承 / Pick / Omit)。
  //   admin 入参 Create/Update;出参 NotificationAdminDetailDto / NotificationAdminListItemDto;
  //   app 读取面出参 NotificationReadListItemDto / NotificationReadDetailDto + mark-read / unread-count 出参。
  //   注:ListNotificationAdminQueryDto / ListNotificationReadQueryDto 是 @Query() DTO,被内联为 parameters,
  //   不进 components.schemas(沿既有 query DTO 内联范式)。
  'CreateNotificationDto',
  'UpdateNotificationDto',
  'NotificationAdminDetailDto',
  'NotificationAdminListItemDto',
  'NotificationReadListItemDto',
  'NotificationReadDetailDto',
  'MarkNotificationReadResponseDto',
  'NotificationUnreadCountDto',
  // 统一通知 S5 短信兜底渠道(2026-06-27;评审稿 §4):admin 显式发起短信入参 + 回执(物理隔离独立 class)。
  'SendNotificationSmsDto',
  'NotificationSmsSendResultDto',

  // 统一通知 S2 微信订阅 quota 渠道:ack/status 入参出参 + 模板配置 admin DTO(物理隔离独立 class)。
  'WechatSubscriptionAckDto',
  'WechatSubscriptionAckResponseDto',
  'WechatSubscriptionStatusResponseDto',
  'WechatQuotaItemDto',
  'UpsertWechatSubscribeTemplateDto',
  'WechatSubscribeTemplateDto',

  // 终态 scoped-authz PR3「职务定义」(2026-07-01;冻结稿 §3.2/§3.3/§7.2):
  //   positions / position-rules DTO 物理隔离(独立 class;入参 Create/Update + 出参 Response)。
  //   注:PositionQueryDto / PositionRuleQueryDto 继承 PaginationQueryDto,被 NestJS Swagger 内联为
  //   parameters,不进 components.schemas(沿既有 query DTO 内联范式)。
  'PositionResponseDto',
  'CreatePositionDto',
  'UpdatePositionDto',
  'PositionRuleResponseDto',
  'CreatePositionRuleDto',
  'UpdatePositionRuleDto',

  // 终态 scoped-authz PR4「任职」(2026-07-01;冻结稿 §3.4/§7.3):
  //   position-assignments DTO(入参 Create + 出参 Response;撤销无 body、历史/列表复用 Response)。
  'PositionAssignmentResponseDto',
  'CreatePositionAssignmentDto',

  // 终态 scoped-authz PR5「分管」(2026-07-01;冻结稿 §3.5/§7.4):
  //   supervision-assignments DTO(入参 Create/Update + 出参 Response;分管范围 ScopeEntry + 被谁分管 Supervisor〔嵌 Response〕)。
  'SupervisionAssignmentResponseDto',
  'CreateSupervisionAssignmentDto',
  'UpdateSupervisionAssignmentDto',
  'SupervisionScopeEntryDto',
  'OrganizationSupervisorDto',

  // 终态 scoped-authz PR6「RoleBinding」(2026-07-01;冻结稿 §3.6/§7.5):
  //   role-bindings DTO(入参 Create/Update + 出参 Response;scoped 各型入库不判,判权是 PR8)。
  'RoleBindingResponseDto',
  'CreateRoleBindingDto',
  'UpdateRoleBindingDto',

  // 终态 scoped-authz PR10「authz/explain」(2026-07-02;冻结稿 §7.6 + §9 行 20):
  //   权限解释 DTO(入参 userId/action/resourceRef 严格白名单 + 出参镜像 PR8 AuthzDecision;
  //   reason 11 值稳定枚举入 snapshot = 契约锁)。
  'ExplainAuthzDto',
  'ExplainResourceRefDto',
  'ExplainAuthzResponseDto',
  'ExplainTargetUserDto',
  'AuthzDecisionDto',
  'MatchedGrantDto',
  'ResolvedResourceDto',

  // 终态 scoped-authz PR11「公告导入」(2026-07-02;冻结稿 §8.4 + §11 PR11):
  //   preview/execute 共用请求/响应 DTO(三类行 + 逐行结果 + 汇总;deny/blocked 是数据不是错误)。
  'AnnouncementImportRequestDto',
  'AnnouncementImportResultDto',
  'ImportOrganizationRowDto',
  'ImportOrganizationRowResultDto',
  'ImportPositionRowDto',
  'ImportPositionRowResultDto',
  'ImportSupervisionRowDto',
  'ImportSupervisionRowResultDto',
  'ImportRowIssueDto',
  'ImportSummaryDto',

  // F3「C 组」(2026-07-04;路线图 §4 C1/C2/C3):
  //   C1 role-bindings /page(expand=role,principal)+ preview(dry-run)+ batch(逐条结果);
  //   C2 explain-batch(同 11 值 reason 枚举);C3 action-state/batch(reason ∪ state_forbidden 入 OpenAPI)。
  'RoleBindingExpandedRoleDto',
  'RoleBindingExpandedPrincipalDto',
  'RoleBindingPreviewResponseDto',
  'RoleBindingPreviewConflictDto',
  'RoleBindingResolvedScopeDto',
  'BatchCreateRoleBindingsDto',
  'BatchCreateRoleBindingsResponseDto',
  'RoleBindingBatchItemResultDto',
  'RoleBindingBatchSummaryDto',
  'ExplainAuthzBatchDto',
  'ExplainBatchItemDto',
  'ExplainAuthzBatchResponseDto',
  'ExplainBatchResultItemDto',
  'ActionStateBatchDto',
  'ActionStateItemDto',
  'ActionStateBatchResponseDto',
  'ActionStateResultItemDto',

  // F4「D 组」(2026-07-04;路线图 §4):memberships 分页总表(expand=member,organization)+
  // conflicts 只读诊断 + transfer(单事务 end+create)+ 组织树归属计数。
  'MembershipExpandedMemberDto',
  'MembershipExpandedOrganizationDto',
  'MembershipConflictItemDto',
  'MembershipConflictsResponseDto',
  'TransferMembershipDto',
  'OrganizationTreeWithSummaryNodeDto',

  // F5「E 组」(2026-07-04;路线图 §4 E1/E2):任职/分管总表 expand 子对象 + 两 preview 请求/响应。
  'PositionAssignmentExpandedMemberDto',
  'PositionAssignmentExpandedPositionDto',
  'PositionAssignmentExpandedOrganizationDto',
  'PreviewPositionAssignmentDto',
  'PositionAssignmentPreviewResponseDto',
  'PositionAssignmentViolationDto',
  'SupervisionExpandedSupervisorDto',
  'SupervisionExpandedOrganizationDto',
  'SupervisionCoveragePreviewDto',
  'SupervisionCoveragePreviewResponseDto',

  // GAP-003(2026-07-05;goal「GAP-003 收口」):工作台/首页待办汇总,三个可省略块各自
  // 物理隔离子 DTO(镜像 RecruitmentCycleStatsDto 嵌套子 DTO 的既有惯例)。
  'DashboardSummaryResponseDto',
  'DashboardRegistrationsSummaryDto',
  'DashboardActivitiesSummaryDto',

  // 审计刀 5 F1–F6：活动/个人/总览度量与逐条批量审批。
  'DurationHistogramDto',
  'ActivityRegistrationCountsDto',
  'ActivityParticipationSummaryDto',
  'ActivityReconciliationRegisteredParticipantDto',
  'ActivityReconciliationTemporaryParticipantDto',
  'ActivityReconciliationDto',
  'MemberParticipationSummaryDto',
  'AppMyParticipationSummaryDto',
  'ParticipationOverviewMonthDto',
  'ParticipationOverviewResponseDto',
  'BulkReviewRegistrationsDto',
  'BulkReviewFailureDto',
  'BulkReviewRegistrationsResponseDto',

  // Integration Foundation v1 PR6:机器主体 /me 的最小、独立出参。
  'IntegrationServicePrincipalDto',
  'IntegrationMeResponseDto',
  // Integration Foundation v1 PR7:活动类型仅返回稳定业务码、显示名和排序。
  'IntegrationActivityTypeItemDto',
];

const RETIRED_ATTENDANCE_ROUTES = [
  ['post', '/api/app/v1/my/managed-activities/{activityId}/declare-attendance-complete'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/attendance-sheet-draft'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/attendance-sheets'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/attendance-sheets'],
  ['get', '/api/app/v1/my/managed-activities/{activityId}/attendance-sheets/{sheetId}'],
  ['patch', '/api/app/v1/my/managed-activities/{activityId}/attendance-sheets/{sheetId}'],
  ['delete', '/api/app/v1/my/managed-activities/{activityId}/attendance-sheets/{sheetId}'],
  ['post', '/api/app/v1/my/managed-activities/{activityId}/attendance-sheets/{sheetId}/resubmit'],
  ['get', '/api/app/v1/my/attendance-records'],
  ['post', '/api/app/v1/my/activities/{activityId}/check-in'],
  ['post', '/api/app/v1/my/activities/{activityId}/check-out'],
  ['get', '/api/app/v1/my/activities/{activityId}/check-in'],
  ['get', '/api/admin/v1/activities/{activityId}/attendance-sheet-draft'],
  ['post', '/api/admin/v1/activities/{activityId}/attendance-sheets'],
  ['get', '/api/admin/v1/activities/{activityId}/attendance-sheets'],
  ['get', '/api/admin/v1/attendance-sheets/{id}/review-detail'],
  ['get', '/api/admin/v1/attendance-sheets/{id}'],
  ['patch', '/api/admin/v1/attendance-sheets/{id}'],
  ['delete', '/api/admin/v1/attendance-sheets/{id}'],
  ['patch', '/api/admin/v1/attendance-sheets/{id}/approve'],
  ['patch', '/api/admin/v1/attendance-sheets/{id}/reject'],
  ['post', '/api/admin/v1/attendance-sheets/{id}/return'],
  ['patch', '/api/admin/v1/attendance-sheets/{id}/final-approve'],
  ['patch', '/api/admin/v1/attendance-sheets/{id}/final-reject'],
  ['post', '/api/admin/v1/attendance-sheets/{id}/final-return'],
  ['post', '/api/admin/v1/attendance-sheets/{id}/resubmit'],
  ['post', '/api/admin/v1/attendance-sheets/{id}/reopen'],
  ['get', '/api/admin/v1/attendance-sheets'],
  ['get', '/api/admin/v1/members/{memberId}/attendance-records'],
] as const;

describe('OpenAPI 契约快照', () => {
  let app: INestApplication;
  let doc: OpenApiDoc;

  beforeAll(async () => {
    app = await createTestApp();
    const res = await request(httpServer(app)).get('/api/docs-json');
    expect(res.status).toBe(200);
    doc = res.body as OpenApiDoc;
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(RETIRED_ATTENDANCE_ROUTES)('退役考勤不再注册: %s %s', async (method, path) => {
    expect(doc.paths[path]?.[method]).toBeUndefined();
    const concretePath = path.replace(/\{[^}]+\}/g, '00000000-0000-4000-8000-000000000001');
    await request(httpServer(app))[method](concretePath).expect(HttpStatus.NOT_FOUND);
  });

  it('OpenAPI 文档可生成,顶层字段齐全', () => {
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info.title).toBe('深圳公益救援队数字化平台 API(SRVF-DP)');
    expect(typeof doc.info.version).toBe('string');
    expect(doc.paths).toBeDefined();
    expect(doc.components?.schemas).toBeDefined();
    expect(doc.components?.securitySchemes).toBeDefined();
    // bearer 鉴权方案必须存在
    const securitySchemes = doc.components?.securitySchemes ?? {};
    const hasBearer = Object.values(securitySchemes).some(
      (s) => typeof s === 'object' && s !== null && (s as { scheme?: string }).scheme === 'bearer',
    );
    expect(hasBearer).toBe(true);
  });

  it('普通整稿确认在版本详情显式申请，首次和重提兼容旧端省略', () => {
    const schemas = doc.components?.schemas ?? {};
    const detail = '/api/app/v1/my/managed-activities/{activityId}/settlement/versions/{versionId}';
    expect(doc.paths[detail]?.get?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          in: 'query',
          name: 'includeDraftConfirmation',
          required: false,
          schema: expect.objectContaining({ type: 'boolean' }),
        }),
      ]),
    );
    const response = schemas.AppSettlementVersionDetailResponseDto as OpenApiSchema;
    expect(response.required ?? []).not.toContain('draftConfirmation');
    expect(JSON.stringify(response.properties?.draftConfirmation)).toContain(
      '#/components/schemas/AppSettlementDraftConfirmationDto',
    );
    const snapshot = schemas.AppSettlementDraftConfirmationDto as OpenApiSchema;
    const fields = ['hash', 'items', 'returnReason', 'returnedVersionId'];
    expect(Object.keys(snapshot.properties ?? {}).sort()).toEqual(fields);
    expect([...(snapshot.required ?? [])].sort()).toEqual(fields);
    expect(snapshot.properties?.items).toMatchObject({
      type: 'array',
      items: { $ref: '#/components/schemas/AppSettlementItemDto' },
    });
    const condition = { type: 'string', pattern: '^[a-f0-9]{64}$' };
    expect(snapshot.properties?.hash).toMatchObject(condition);
    for (const name of ['AppSettlementSubmitCommandDto', 'AppSettlementResubmitCommandDto']) {
      const body = schemas[name] as OpenApiSchema;
      expect(body.properties?.expectedDraftHash).toMatchObject(condition);
      expect([...(body.required ?? [])].sort()).toEqual([
        'confirmation',
        'evidenceSealId',
        'expectedDraftVersion',
        'operationKey',
      ]);
    }
  });

  it('原开户请求保持兼容，复核须指定同一原始行且不返回号码、目录或全批次信息', () => {
    const schemas = doc.components?.schemas ?? {};
    const request = schemas.BulkGrantMemberAccountsDto as OpenApiSchema;
    expect(request.required).toEqual(['items']);
    expect(Object.keys(request.properties ?? {}).sort()).toEqual([
      'items',
      'operationKey',
      'resume',
    ]);
    const review = schemas.GrantAccountReviewDto as OpenApiSchema;
    expect([...(review.required ?? [])].sort()).toEqual(['memberId', 'operationKey', 'phone']);
    const response = schemas.GrantAccountReviewResultDto as OpenApiSchema;
    const keys = [
      'active',
      'canResume',
      'isolated',
      'markedVerified',
      'matched',
      'occupied',
      'status',
      'userId',
    ];
    expect(Object.keys(response.properties ?? {}).sort()).toEqual(keys);
    expect([...(response.required ?? [])].sort()).toEqual(keys);
  });

  it('档案读写明确区分无档案、隐藏和已清空，只有 PATCH 可以要求条件补录', () => {
    const schemas = doc.components?.schemas ?? {};
    const create = schemas.CreateMemberProfileDto as OpenApiSchema;
    const update = schemas.UpdateMemberProfileDto as OpenApiSchema;
    const response = schemas.MemberProfileResponseDto as OpenApiSchema;
    for (const schema of [create, update]) {
      expect(schema.required).toEqual(['writeProtocol']);
      expect(schema.properties?.writeProtocol).toMatchObject({
        type: 'string',
        enum: ['profile-v2'],
      });
      expect(schema.properties).not.toHaveProperty('revision');
    }
    expect(create.properties).not.toHaveProperty('expectedRevision');
    expect(update.properties?.expectedRevision).toMatchObject({ type: 'integer', minimum: 0 });
    expect(response.required).toContain('revision');
    expect(response.properties?.revision).toMatchObject({ type: 'integer', minimum: 0 });
    expect(response.properties).not.toHaveProperty('writeProtocol');
    expect(response.properties).not.toHaveProperty('expectedRevision');
    for (const key of [
      'genderCode',
      'birthDate',
      'documentTypeCode',
      'documentNumber',
      'mobile',
      'email',
      'volunteerNo',
      'privacyConsentSigned',
      'privacyConsentSignedAt',
    ]) {
      for (const schema of [create, update, response])
        expect(schema.properties?.[key]?.nullable).toBe(true);
    }
    expect(response.required).toContain('sensitiveMasked');
    expect(response.properties?.sensitiveMasked).toMatchObject({ type: 'boolean' });
    expect(create.properties).not.toHaveProperty('writeMode');
    expect(response.properties).not.toHaveProperty('writeMode');
    expect(update.properties?.writeMode).toMatchObject({ type: 'string', enum: ['fill_empty'] });
    const endpoint = doc.paths['/api/admin/v1/members/{memberId}/profile'];
    expect(
      endpoint?.get?.responses?.['200']?.content?.['application/json']?.schema?.properties?.data
        ?.nullable,
    ).toBe(true);
    expect(
      endpoint?.patch?.responses?.['409']?.content?.['application/json']?.schema?.properties?.code
        ?.enum,
    ).toEqual(
      expect.arrayContaining([
        BizCode.MEMBER_PROFILE_FILL_CONFLICT.code,
        BizCode.MEMBER_PROFILE_WRITE_PROTOCOL_REQUIRED.code,
        BizCode.MEMBER_PROFILE_REVISION_CONFLICT.code,
      ]),
    );
    expect(
      endpoint?.post?.responses?.['409']?.content?.['application/json']?.schema?.properties?.code
        ?.enum,
    ).toContain(BizCode.MEMBER_PROFILE_WRITE_PROTOCOL_REQUIRED.code);
  });

  it('Admin 结算审核明细提供有界分页冻结结果和安全人员摘要，不混入 App DTO 或原始证据', () => {
    const schemas = doc.components?.schemas ?? {};
    const detail = schemas.AdminSettlementReviewDetailDto as OpenApiSchema;
    expect(detail.required).toEqual(
      expect.arrayContaining(['results', 'isCurrentUserFirstReviewer']),
    );
    expect(detail.properties?.isCurrentUserFirstReviewer).toMatchObject({ type: 'boolean' });
    expect(detail.properties).not.toHaveProperty('firstReviewerUserId');
    expect(detail.properties?.results).toMatchObject({ nullable: true });
    const page = schemas.AdminSettlementFrozenResultsPageDto as OpenApiSchema;
    expect([...(page.required ?? [])].sort()).toEqual(['items', 'page', 'pageSize', 'total']);
    const result = schemas.AdminSettlementFrozenResultDto as OpenApiSchema;
    expect(result.properties?.recognizedServiceHours).toMatchObject({ type: 'string' });
    expect(result.properties?.nativeRecognizedContributionPoints).toMatchObject({
      type: 'string',
      nullable: true,
    });
    expect(result.properties?.timeResultState?.enum).toEqual(['legacy', 'ready', 'pending']);
    expect(
      Object.keys(
        (schemas.AdminSettlementResultMemberDto as OpenApiSchema).properties ?? {},
      ).sort(),
    ).toEqual(['id', 'label', 'memberNo', 'nickname', 'realName']);
    for (const field of ['adjustmentReason', 'reviewNote']) {
      expect(result.properties?.[field]).toMatchObject({ type: 'string', nullable: true });
      expect(
        (schemas.AdminAttendanceSettlementListItemDto as OpenApiSchema).properties,
      ).not.toHaveProperty(field);
    }
    expect(result.properties?.isOnsite).toMatchObject({ type: 'boolean' });
    expect(result.properties?.serviceHourSources).toMatchObject({
      type: 'array',
      items: { type: 'string' },
    });
    expect(result.properties?.attendanceReasons).toMatchObject({
      type: 'array',
      items: { type: 'string' },
    });
    expect(
      (schemas.AdminAttendanceSettlementListItemDto as OpenApiSchema).properties,
    ).not.toHaveProperty('attendanceReasons');
    for (const command of [
      'PostEndCheckoutsDto',
      'ManualAttendanceDto',
      'AppSettlementBatchUpdateDto',
    ]) {
      expect(schemas[command]).toMatchObject({
        required: expect.arrayContaining(['items', 'reason']),
        properties: {
          items: { minItems: 1, maxItems: 200 },
          reason: { minLength: 1, maxLength: 500 },
        },
      });
    }
    expect(schemas.ManualAttendanceDto).toMatchObject({
      required: expect.arrayContaining(['operationKey', 'mode', 'confirmed']),
      properties: { mode: { enum: ['paper', 'short'] } },
    });
    expect(schemas.ManualAttendanceItemDto).toMatchObject({
      required: expect.arrayContaining(['participationIdentityId', 'checkInAt', 'checkOutAt']),
    });
    expect(schemas.PostEndCheckoutItemDto).toMatchObject({
      required: ['participationIdentityId'],
      properties: {
        sourceCheckInEventId: { type: 'string' },
        checkOutAt: { type: 'string', format: 'date-time' },
      },
    });
    expect(schemas.AppManagedSessionRosterPageDto).toMatchObject({
      properties: {
        attendanceStartAt: { type: 'string', format: 'date-time' },
        paperCheckInDeadline: { type: 'string', format: 'date-time' },
        checkOutDeadline: { type: 'string', format: 'date-time' },
        canPostEndCheckout: { type: 'boolean' },
      },
    });
    expect(schemas.PostEndCheckoutsDto).toMatchObject({
      required: expect.arrayContaining(['operationKey']),
    });
    expect(schemas.AppSettlementBatchUpdateDto).toMatchObject({
      required: expect.arrayContaining(['expectedDraftVersion']),
    });
    for (const name of ['AppSettlementUpdateDraftItemDto', 'AppSettlementBatchItemDto']) {
      const schema = schemas[name] as OpenApiSchema;
      expect(schema.required).toContain('recognizedServiceHours');
      expect(schema.required).not.toContain('recognizedContributionPoints');
      expect(schema.properties?.recognizedContributionPoints).toMatchObject({
        type: 'number',
        minimum: 0,
        maximum: 999.99,
      });
    }
    for (const field of [
      'punchEvents',
      'operatorUserId',
      'sourceCheckInEventId',
      'sourceCloseEventId',
      'exceptionFlagsJson',
      'sourceSnapshotJson',
      'checkInLongitude',
      'checkInLatitude',
      'mobile',
      'documentNumber',
    ]) {
      expect(result.properties).not.toHaveProperty(field);
    }
    const item = schemas.AdminAttendanceSettlementListItemDto as OpenApiSchema;
    expect(item.properties?.submittedBy).toBeDefined();
    expect(item.properties?.activity).toBeDefined();
    expect(item.properties?.reviewStage?.enum).toEqual(['first', 'final']);
    const operation =
      doc.paths['/api/admin/v1/attendance-settlements/{settlementVersionId}/review-detail'].get;
    expect(operation?.tags).toEqual(['Admin - Attendance Settlements']);
    expect(operation?.security).toEqual([{ bearer: [] }]);
  });

  it('Integration 认证方案与 Human bearer 物理分名', () => {
    const securitySchemes = doc.components?.securitySchemes ?? {};
    expect(securitySchemes.integrationClientCredentials).toMatchObject({
      type: 'http',
      scheme: 'basic',
    });
    expect(securitySchemes.integrationBearer).toMatchObject({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });

    expect(doc.paths['/api/auth/v1/service-token']?.post?.security).toEqual([
      { integrationClientCredentials: [] },
    ]);
    for (const [method, path] of [
      ['post', '/api/auth/v1/delegated-token'],
      ['get', '/api/integration/v1/me'],
      ['get', '/api/integration/v1/reference/activity-types'],
    ] as const) {
      expect(doc.paths[path]?.[method]?.security).toEqual([{ integrationBearer: [] }]);
    }
    expect(documented4xxCodes(doc.paths['/api/auth/v1/delegated-token']?.post)).toContain(
      BizCode.PRINCIPAL_KIND_FORBIDDEN.code,
    );
  });

  it('Integration /me 只暴露最小身份 DTO，并声明主体类型错误', () => {
    const operation = doc.paths['/api/integration/v1/me']?.get;
    expect(
      operation?.responses?.['200']?.content?.['application/json']?.schema?.properties?.data,
    ).toEqual({ $ref: '#/components/schemas/IntegrationMeResponseDto' });
    expect(documented4xxCodes(operation)).toContain(BizCode.PRINCIPAL_KIND_FORBIDDEN.code);

    const schemas = doc.components?.schemas ?? {};
    expect((schemas.IntegrationMeResponseDto as OpenApiSchema).required).toEqual([
      'principalKind',
      'servicePrincipal',
      'delegated',
    ]);
    expect(
      Object.keys((schemas.IntegrationMeResponseDto as OpenApiSchema).properties ?? {}),
    ).toEqual(['principalKind', 'servicePrincipal', 'delegated']);
    expect(
      Object.keys((schemas.IntegrationServicePrincipalDto as OpenApiSchema).properties ?? {}),
    ).toEqual(['clientId', 'name']);
  });

  it('Integration 活动类型参考数据是 Service-only 的分页最小读模型', () => {
    const operation = doc.paths['/api/integration/v1/reference/activity-types']?.get;
    expect(operation?.security).toEqual([{ integrationBearer: [] }]);
    expect(operation?.requestBody).toBeUndefined();
    expect(documented4xxCodes(operation)).toEqual(
      expect.arrayContaining([
        BizCode.INTEGRATION_TOKEN_INVALID.code,
        BizCode.PRINCIPAL_KIND_FORBIDDEN.code,
        BizCode.RBAC_FORBIDDEN.code,
        BizCode.DICT_TYPE_NOT_FOUND.code,
      ]),
    );
    expect(
      operation?.responses?.['503']?.content?.['application/json']?.schema?.properties?.code?.enum,
    ).toContain(BizCode.INTEGRATION_API_DISABLED.code);

    const dataSchema = operation?.responses?.['200']?.content?.['application/json']?.schema
      ?.properties?.data as OpenApiSchema & { allOf?: OpenApiSchema[] };
    expect(dataSchema?.allOf).toEqual([
      { $ref: '#/components/schemas/PageResultDto' },
      {
        type: 'object',
        required: ['items', 'total', 'page', 'pageSize'],
        properties: {
          items: {
            type: 'array',
            items: { $ref: '#/components/schemas/IntegrationActivityTypeItemDto' },
          },
        },
      },
    ]);

    const itemSchema = doc.components?.schemas?.IntegrationActivityTypeItemDto as OpenApiSchema;
    expect(itemSchema.required).toEqual(['code', 'label', 'sortOrder']);
    expect(Object.keys(itemSchema.properties ?? {})).toEqual(['code', 'label', 'sortOrder']);
  });

  describe.each(['App', 'Admin'])('%s 本人发布申请', (prefix) => {
    const path = '/api/' + prefix.toLowerCase() + '/v1/my/activity-publish-reviews/';
    const base = ['activityId', 'id', 'requestType', 'requestVersion'];
    const commonErrors = [BizCode.BAD_REQUEST, BizCode.UNAUTHORIZED, BizCode.FORBIDDEN];

    it('只分页给出待审单号、提交时刻和快照标题', () => {
      const op = doc.paths[path + 'pending'].get;
      expect(op?.security).toEqual([{ bearer: [] }]);
      expect(op?.parameters?.map((p) => [p.in, p.name])).toEqual([
        ['query', 'page'],
        ['query', 'pageSize'],
      ]);
      expect(op?.requestBody).toBeUndefined();
      expect(documented4xxCodes(op)).toEqual(commonErrors.map((e) => e.code));
      const name = prefix + 'MyPendingActivityPublishReviewDto';
      const data = op?.responses?.['200'].content?.['application/json'].schema?.properties?.data;
      expect(data?.allOf?.[1].properties?.items.items?.$ref).toBe('#/components/schemas/' + name);
      const schema = doc.components?.schemas?.[name] as OpenApiSchema;
      expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
        ...base,
        'submittedAt',
        'title',
      ]);
      expect(schema.properties?.title).toMatchObject({ type: 'string', nullable: true });
    });

    it('撤回必须同时指定申请号和活动 ID，回执不含快照和审批信息', () => {
      const op = doc.paths[path + '{reviewId}/withdraw'].post;
      expect(op?.security).toEqual([{ bearer: [] }]);
      expect(op?.parameters).toMatchObject([
        { in: 'path', name: 'reviewId', required: true, schema: { minLength: 8, maxLength: 64 } },
      ]);
      const input = prefix + 'WithdrawMyActivityPublishReviewDto';
      expect(op?.requestBody).toMatchObject({
        required: true,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/' + input } } },
      });
      const body = doc.components?.schemas?.[input] as OpenApiSchema;
      expect(body.required).toEqual(['activityId']);
      expect(Object.keys(body.properties ?? {})).toEqual(['activityId']);
      expect(body.properties?.activityId).toMatchObject({
        type: 'string',
        minLength: 8,
        maxLength: 64,
      });
      const name = prefix + 'MyActivityPublishReviewWithdrawalDto';
      const data = op?.responses?.['200'].content?.['application/json'].schema?.properties?.data;
      expect(data?.$ref).toBe('#/components/schemas/' + name);
      const receipt = doc.components?.schemas?.[name] as OpenApiSchema;
      expect(Object.keys(receipt.properties ?? {}).sort()).toEqual([...base, 'status']);
      expect(receipt.properties?.status.enum).toEqual(['withdrawn']);
      expect(documented4xxCodes(op)).toEqual([
        ...commonErrors.map((e) => e.code),
        BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND.code,
        BizCode.ACTIVITY_PUBLISH_REVIEW_STATUS_INVALID.code,
      ]);
    });
  });

  it.each(EXPECTED_ROUTES)('路由仍存在: %s %s', (method, path) => {
    const item = doc.paths[path];
    expect(item).toBeDefined();
    expect(item[method]).toBeDefined();
    // 每个 operation 必须声明响应,避免漏写 @ApiWrappedXxxResponse 装饰器
    expect(item[method]?.responses).toBeDefined();
    expect(Object.keys(item[method]?.responses ?? {}).length).toBeGreaterThan(0);
  });

  // 证书标准库 PR-3(2026-07-30):+13(证书标准 7 + 队内认定规则 6)→ 429。
  // 证书标准库 PR-4a-1(2026-07-30):+6(招新证书申报管理端 5 + 公开标准选项 1)→ 435。
  // 证书标准库 PR-4a-2(2026-07-30):+3 公开申报 −1 旧公开上传 −2 旧 admin category 端点
  //   = **净 0**,足迹仍 435。数字不变但集合变了 —— 下面「未出现意料之外的路由」那条
  //   会抓住任何一侧漏改。
  // 这个数字被 scripts/docs-counts.ts 反向交叉校验(条目数 ≠ 本断言即 exit 2),
  // 所以它不会和上面的表悄悄脱钩。
  // 证书标准库 PR-4a-3 / PR-4b(2026-07-30):零新增端点(只换入参 / 删列)。
  // 证书标准库 PR-5(2026-07-30):+3(证据读取 1 + 全局工作台 2)→ 438。
  // 企业微信接入 T2(2026-08-01):+4 settings 端点(GET / PATCH / reset-credentials /
  //   test-connection)→ **442**。T3 起还会增 OAuth 公开面与 me/wecom、admin 清除。
  // 企业微信 T6-1(2026-08-03):+1 定向 replay 运维入口
  //   (POST admin/v1/notifications/:id/replay-wecom)→451；第 2 批第 ⑧b 刀结算最小 HTTP 闭环 +7 →458；
  //   第 ⑨a 刀负责人结算工作台 +5 →463；第 ⑨b 刀审核/账本读面 +6 →469；
  //   第 3 批第一刀草稿场次/新表岗位嵌套 CRUD +8 →477；第三刀目录 + 生命周期/clone/seal
  //   +5 →482；第 3 批第二刀 proposal / withdraw / resolution +4 →486；第 4 批
  //   Form GET/PUT + 一次性上传会话 POST/POST +4 →490；第 4 批④ canonical 报名命令
  //   POST +1 →491；第 4 批⑦邀请/访客五路 managed + 本人 decline 一路 →497；
  //   第 4 批⑧ managed onsite 临时参加 POST +1 →498；第 4 批分配核心：本人 accept
  //   邀请 + rank/lottery 批次 prepare/commit/void/get +5 →503；资格配置草稿 GET/PUT +2
  //   →505；第 5 批 QR 自助/managed attendance 十路 →515；第 6 批 staff/proxy/bulk/import
  //   八路 →523；B6-2 offline package/review 六路 →529；B7 audience tags 三路 →532;
  //   issue #1055 T3 App 账号头像三路(GET/POST/DELETE /app/v1/me/avatar) →540;
  //   issue #1055 T4 队员标准照四路(official-portrait GET/POST/DELETE + official-portraits GET) →544;
  //   第七轮评审 R7-A-01 队员身份主档订正一路(POST /admin/v1/members/{id}/identity-corrections) → **545**。
  // P1-32 PR 4a(2026-08-23):+1 角色权限整集替换
  //   (PUT /system/v1/roles/{id}/permissions;**零新增权限码**,复用
  //    rbac.role-permission.{create,delete} 两条并要求 require=all)→ **550**。
  // P1-32 PR 4b(2026-08-24):+2 角色权限**读 / 预览面**
  //   (GET /system/v1/roles/{id}/permissions + POST …/permissions/preview;
  //    **零新增权限码**)→ **554**。
  // P1-32 PR 8(2026-08-24):**−2** 旧增量写端点退役
  //   (POST /system/v1/roles/{id}/permissions 与
  //    DELETE /system/v1/roles/{id}/permissions/{permissionId})→ **552**。
  //   🔴 **这是对外契约破坏,已按 operation 各出一块申报**(见 changelog.d;R11 双向配对)。
  //   ⚠️ 冻结稿同句里的另一半「删除 Permission 写 CRUD」**不在本刀**:那三条端点
  //      (POST / PATCH / DELETE /system/v1/permissions)没有任何替代端点,
  //      删掉会让 ~34 条断言失去被测对象 ⇒ 维护者 2026-08-24 拍板拆成单独一刀,
  //      代价清单与三条候选路登记在 NEXT_TASKS P1-32。
  // ⚠️ **这条流水自己有缺口**:4a 那行写着 550,而本刀开工时常量已是 552 ——
  //    中间两笔(其中一笔是 PR 2 的 /permissions/catalog)没记进流水。
  //    本刀只在尾部续记自己的 +2,**不回补历史**(回补要逐笔取证,不是顺手能做对的事);
  //    真值恒以 `EXPECTED_ROUTES` 条目数为准,`docs:counts` 会在两者不一致时当场红。
  //
  // ⚠️ 用例标题**从写死数字改成插值**:动它之前标题写着「精确为 532」而断言是 537 ——
  // 有人 bump 了数字没 bump 标题,标题从此说谎。插值之后它不可能再漂。
  // (同一形状在 `activity-v11-batch4-*-migration` 那批 spec 上刚治过一次。)
  it(`路由足迹精确为 ${EXPECTED_ROUTE_COUNT}`, () => {
    expect(EXPECTED_ROUTES).toHaveLength(EXPECTED_ROUTE_COUNT);
  });

  it('两端组员与分管目录仍为五字段，主动查看只接受单人编号并仅返回档案电话', () => {
    const schemas = (doc.components?.schemas ?? {}) as Record<string, OpenApiSchema>;
    for (const prefix of ['', 'App']) {
      for (const name of ['GroupRosterMemberDto', 'SupervisedRosterMemberDto']) {
        expect(Object.keys(schemas[prefix + name]?.properties ?? {}).sort()).toEqual([
          'departmentName',
          'gradeLabel',
          'groupName',
          'memberNo',
          'realName',
        ]);
      }
      expect(Object.keys(schemas[prefix + 'RosterContactRequestDto']?.properties ?? {})).toEqual([
        'memberNo',
      ]);
      expect(Object.keys(schemas[prefix + 'RosterContactResponseDto']?.properties ?? {})).toEqual([
        'mobile',
      ]);
    }
  });

  it('未出现意料之外的路由(全量路由集合与白名单一致)', () => {
    const actual = new Set<string>();
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const method of Object.keys(item) as Array<keyof OpenApiPathItem>) {
        actual.add(`${method} ${path}`);
      }
    }
    const expected = new Set(EXPECTED_ROUTES.map(([m, p]) => `${m} ${p}`));
    const extraInActual = [...actual].filter((r) => !expected.has(r)).sort();
    const missingInActual = [...expected].filter((r) => !actual.has(r)).sort();
    expect({ extraInActual, missingInActual }).toEqual({ extraInActual: [], missingInActual: [] });
  });

  it('全部 operation 的 OpenAPI success status 与 Nest handler 有效状态一致', () => {
    const effectiveStatusByOperationId = new Map<string, number>();
    const modules = app.get(ModulesContainer);
    for (const moduleRef of modules.values()) {
      for (const wrapper of moduleRef.controllers.values()) {
        const controller = wrapper.metatype as Type<unknown> | undefined;
        if (!controller) continue;
        const prototype = controller.prototype as Record<string, unknown>;
        for (const methodName of Object.getOwnPropertyNames(prototype)) {
          const handler = prototype[methodName];
          if (typeof handler !== 'function') continue;
          const requestMethod = Reflect.getMetadata(METHOD_METADATA, handler) as
            | RequestMethod
            | undefined;
          if (requestMethod === undefined) continue;
          const explicitStatus = Reflect.getMetadata(HTTP_CODE_METADATA, handler) as
            | number
            | undefined;
          effectiveStatusByOperationId.set(
            `${controller.name}_${methodName}`,
            explicitStatus ??
              (requestMethod === RequestMethod.POST ? HttpStatus.CREATED : HttpStatus.OK),
          );
        }
      }
    }

    const mismatches: string[] = [];
    for (const [method, path] of EXPECTED_ROUTES) {
      const operation = doc.paths[path]?.[method];
      const operationId = operation?.operationId;
      const effectiveStatus = operationId
        ? effectiveStatusByOperationId.get(operationId)
        : undefined;
      const documentedSuccess = Object.keys(operation?.responses ?? {})
        .filter((status) => /^2\d\d$/.test(status))
        .sort();
      if (
        effectiveStatus === undefined ||
        documentedSuccess.join(',') !== String(effectiveStatus)
      ) {
        mismatches.push(
          `${method.toUpperCase()} ${path}: operationId=${operationId ?? '<missing>'}, ` +
            `effective=${effectiveStatus ?? '<missing>'}, documented=${documentedSuccess.join(',')}`,
        );
      }
    }

    expect(mismatches).toEqual([]);
    expect(effectiveStatusByOperationId.size).toBeGreaterThanOrEqual(EXPECTED_ROUTES.length);
  });

  it.each(NULLABLE_SETTINGS_ROUTES)('settings GET 明确声明 nullable data: %s', (path) => {
    const dataSchema =
      doc.paths[path]?.get?.responses?.['200']?.content?.['application/json']?.schema?.properties
        ?.data;
    expect(schemaAllowsNull(dataSchema)).toBe(true);
  });

  it('nullable settings route allowlist 精确，无漏项或额外 settings GET', () => {
    const actual = Object.entries(doc.paths)
      .filter(([path, item]) => {
        if (!path.startsWith('/api/system/v1/') || !path.endsWith('-settings')) return false;
        const dataSchema =
          item.get?.responses?.['200']?.content?.['application/json']?.schema?.properties?.data;
        return schemaAllowsNull(dataSchema);
      })
      .map(([path]) => path)
      .sort();
    expect(actual).toEqual([...NULLABLE_SETTINGS_ROUTES].sort());
  });

  it.each(EXPECTED_SCHEMAS)('Schema 仍存在: %s', (schemaName) => {
    expect(doc.components?.schemas?.[schemaName]).toBeDefined();
  });

  it.each([
    ['App', '/api/app/v1/my/managed-activities/{activityId}/metric-selection'],
    ['Admin', '/api/admin/v1/activities/{id}/metric-selection'],
  ])(
    'C1 D2b %s selection has an independent exact request, receipt and three-state read model',
    (surface, path) => {
      const schemas = doc.components?.schemas ?? {};
      const read = schemas[`${surface}ActivityMetricSelectionResponseDto`] as OpenApiSchema;
      const receipt = schemas[`${surface}ActivityMetricSelectionResultDto`] as OpenApiSchema;
      const command = schemas[`${surface}SelectActivityMetricSetDto`] as OpenApiSchema;
      expect(Object.keys(read.properties ?? {}).sort()).toEqual([
        'activityId',
        'metricRequirementCode',
        'metricSelectionRevision',
        'metricSetName',
        'metricSetPointer',
        'selectable',
      ]);
      expect(read.properties?.metricRequirementCode.enum).toEqual([
        'unconfigured',
        'not_required',
        'required',
      ]);
      expect(Object.keys(receipt.properties ?? {}).sort()).toEqual([
        'activityId',
        'metricRequirementCode',
        'metricSelectionRevision',
        'metricSetPointer',
      ]);
      expect(Object.keys(command.properties ?? {}).sort()).toEqual([
        'expectedRevision',
        'metricSelection',
        'operationKey',
      ]);
      expect(command.required?.slice().sort()).toEqual([
        'expectedRevision',
        'metricSelection',
        'operationKey',
      ]);
      expect(doc.paths[path].put?.requestBody?.content?.['application/json']?.schema?.$ref).toBe(
        `#/components/schemas/${surface}SelectActivityMetricSetDto`,
      );
      expect(documented4xxCodes(doc.paths[path].put)).toEqual(
        expect.arrayContaining([
          BizCode.ACTIVITY_METRIC_SELECTION_INVALID.code,
          BizCode.ACTIVITY_METRIC_SELECTION_STALE.code,
          BizCode.ACTIVITY_METRIC_SELECTION_COMMAND_CONFLICT.code,
          BizCode.ACTIVITY_METRIC_SELECTION_RECEIPT_INVALID.code,
        ]),
      );
    },
  );
  it.each(['professional', 'emergency'])(
    'C1 D2b %s adds optional App selection without changing the creation receipt',
    (mode) => {
      const name =
        mode === 'professional'
          ? 'AppProfessionalActivityCreationDto'
          : 'AppEmergencyActivityCreationDto';
      const schema = doc.components?.schemas?.[name] as OpenApiSchema;
      expect(schema.properties?.metricSelection).toMatchObject({
        allOf: [{ $ref: '#/components/schemas/AppActivityMetricSelectionInputDto' }],
      });
      expect(schema.required).not.toContain('metricSelection');
      expect(schema.properties?.metricSelection.nullable).not.toBe(true);
    },
  );
  it.each(['metric-set-options', 'template-version-options'])(
    'C1 D2b %s is authenticated and documents explicit candidate overflow',
    (name) => {
      const operation = doc.paths[`/api/app/v1/my/managed-activities/${name}`].get;
      expect(operation?.security).toEqual([{ bearer: [] }]);
      expect(documented4xxCodes(operation)).toEqual(
        expect.arrayContaining([
          BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN.code,
          BizCode.ACTIVITY_OPTIONS_CANDIDATE_LIMIT_EXCEEDED.code,
        ]),
      );
      expect(operation?.responses?.['409']).toBeDefined();
    },
  );
  it('C1 D2b App options never expose full template/form/permission content and keep exact safe summaries', () => {
    const schemas = doc.components?.schemas ?? {};
    const metric = schemas.AppActivityMetricSetOptionDto as OpenApiSchema;
    const template = schemas.AppActivityTemplateVersionOptionDto as OpenApiSchema;
    expect(Object.keys(metric.properties ?? {}).sort()).toEqual([
      'code',
      'definitionHash',
      'id',
      'name',
      'schemaVersion',
      'version',
    ]);
    expect(Object.keys(template.properties ?? {}).sort()).toEqual([
      'activityTypeCode',
      'code',
      'createdAt',
      'definitionHash',
      'effectiveFrom',
      'effectiveTo',
      'family',
      'id',
      'name',
      'schemaVersion',
      'statusCode',
      'updatedAt',
      'version',
      'visibilityCode',
    ]);
    expect(template.properties?.schemaVersion.enum).toEqual([1, 2, 3, 4, 5]);
    expect(template.properties?.statusCode.enum).toEqual(['active']);
    expect(JSON.stringify(template)).not.toContain('Admin');
    expect(JSON.stringify(metric)).not.toContain('Admin');
  });
  it.each([
    ['get', 'activity-type-options'],
    ['get', 'organization-options'],
    ['get', 'template-version-options'],
    ['post', 'from-template'],
    ['post', 'simple-direct'],
    ['get', '{id}/simple-draft'],
    ['put', '{id}/simple-draft'],
    ['post', '{id}/publish-reviews'],
  ] as const)('L2 simple activity %s %s retains bearer authentication', (method, suffix) => {
    const operation = doc.paths[`/api/admin/v1/activities/${suffix}`]?.[method];
    expect(operation?.security).toEqual([{ bearer: [] }]);
    expect(documented4xxCodes(operation)).toEqual(
      expect.arrayContaining([BizCode.UNAUTHORIZED.code, BizCode.FORBIDDEN.code]),
    );
  });
  it('L2 simple commands bind the full draft hash and preserve explicit nullable instance values', () => {
    const schemas = doc.components?.schemas ?? {};
    const create = schemas.AdminCreateSimpleActivityDto as OpenApiSchema;
    const save = schemas.AdminSaveSimpleActivityDto as OpenApiSchema;
    const instance = schemas.AdminSimpleActivityInstanceDto as OpenApiSchema;
    const submit = schemas.AdminSubmitSimpleActivityReviewDto as OpenApiSchema;
    expect(Object.keys(create.properties ?? {}).sort()).toEqual([
      'confirmedCapacity',
      'defaultPlaceVisibilityCode',
      'endAt',
      'instance',
      'isOnline',
      'location',
      'operationKey',
      'organizationId',
      'places',
      'startAt',
      'templateVersionId',
      'title',
    ]);
    const direct = schemas.AdminCreateDirectActivityDto as OpenApiSchema;
    expect(direct.required).toContain('activityTypeCode');
    expect(Object.keys(direct.properties ?? {}).sort()).toEqual(
      [
        ...Object.keys(create.properties ?? {}).filter(
          (key) => !['confirmedCapacity', 'templateVersionId'].includes(key),
        ),
        'activityTypeCode',
      ].sort(),
    );
    const simple = schemas.AdminSimpleDraftResponseDto as OpenApiSchema;
    for (const field of ['selectedTemplateVersionId', 'definitionHash']) {
      expect(simple.properties?.[field]?.nullable).toBe(true);
    }
    expect(Object.keys(save.properties ?? {}).sort()).toEqual([
      'endAt',
      'expectedDraftHash',
      'instance',
      'isOnline',
      'location',
      'organizationId',
      'places',
      'startAt',
      'title',
    ]);
    expect(save.required?.slice().sort()).toEqual(
      Object.keys(save.properties ?? {})
        .filter((key) => key !== 'isOnline')
        .sort(),
    );
    expect(create.properties?.isOnline).toMatchObject({ type: 'boolean', default: false });
    expect(save.properties?.expectedDraftHash).toMatchObject({
      type: 'string',
      pattern: '^[0-9a-f]{64}$',
    });
    expect(instance.required ?? []).toEqual([]);
    for (const field of ['capacity', 'description', 'registrationDeadline', 'registrationNotes']) {
      expect(instance.properties?.[field]?.nullable).toBe(true);
    }
    expect(instance.properties?.content).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: { format: { enum: ['markdown'] }, body: { maxLength: 50000 } },
    });
    expect(Object.keys(submit.properties ?? {}).sort()).toEqual([
      'confirmation',
      'expectedDraftHash',
      'operationKey',
    ]);
    expect(submit.required?.slice().sort()).toEqual(['confirmation', 'operationKey']);
    const operation = doc.paths['/api/admin/v1/activities/{id}/simple-draft']?.put;
    expect(operation?.requestBody?.content?.['application/json']?.schema?.$ref).toBe(
      '#/components/schemas/AdminSaveSimpleActivityDto',
    );
    expect(documented4xxCodes(operation)).toContain(BizCode.ACTIVITY_SIMPLE_DRAFT_STALE.code);
    expect(operation?.responses?.['409']).toBeDefined();
  });
  it('exposes only business dictionary options to signed-in users', () => {
    const operation = doc.paths['/api/system/v1/dict-options/{typeCode}']?.get;
    expect(operation?.security).toEqual([{ bearer: [] }]);
    expect(operation?.parameters).toContainEqual(
      expect.objectContaining({ name: 'typeCode', in: 'path', required: true }),
    );
    expect(documented4xxCodes(operation)).toContain(BizCode.DICT_TYPE_NOT_FOUND.code);
    const option = doc.components?.schemas?.DictOptionDto as OpenApiSchema;
    const keys = ['code', 'label', 'sortOrder', 'status'];
    expect(Object.keys(option.properties ?? {}).sort()).toEqual(keys);
    expect(option.required?.slice().sort()).toEqual(keys);
  });

  it('documents explicit grade clearing and both credential revocation parameters', () => {
    const update = doc.components?.schemas?.UpdateMemberDto as OpenApiSchema;
    expect(update.properties?.gradeCode).toMatchObject({ type: 'string', nullable: true });
    expect(update.required ?? []).not.toContain('gradeCode');
    const revoke =
      doc.paths['/api/system/v1/service-principals/{id}/credentials/{credentialId}/revoke']?.post;
    expect(
      revoke?.parameters
        ?.filter((param) => param.in === 'path' && param.required)
        .map((param) => param.name),
    ).toEqual(['id', 'credentialId']);
  });

  it('Activity authoring resources require human authentication', () => {
    for (const [method, path] of [
      ['get', '/api/admin/v1/activities/{id}/registration-form'],
      ['put', '/api/admin/v1/activities/{id}/registration-form'],
      ['post', '/api/app/v1/my/managed-activities/{activityId}/image-upload-url'],
      ['post', '/api/app/v1/my/managed-activities/{activityId}/image-confirm-upload'],
      ['get', '/api/app/v1/my/activity-authoring/activity-types'],
    ] as const) {
      expect(doc.paths[path]?.[method]?.security).toEqual([{ bearer: [] }]);
    }
  });

  it('grade allow-lists are optional across the mobile, direct, template and managed draft commands', () => {
    const schemas = doc.components?.schemas ?? {};
    // Changes after publication must use the versioned qualification collection.
    expect((schemas.UpdateAppManagedActivityDto as OpenApiSchema).properties).not.toHaveProperty(
      'gradeCodes',
    );
    for (const name of [
      'CreateActivityDto',
      'UpdateActivityDto',
      'CreateAppManagedActivityDto',
      'PatchAppManagedActivityDto',
      'AdminSimpleActivityInstanceDto',
      'AppQuickActivityCreationDto',
    ]) {
      const schema = schemas[name] as OpenApiSchema;
      expect(schema.required ?? []).not.toContain('gradeCodes');
      expect(schema.properties?.gradeCodes).toMatchObject({
        type: 'array',
        items: { type: 'string' },
        uniqueItems: true,
        maxItems: 9,
      });
    }
    for (const name of ['AppManagedActivityDetailDto', 'ActivityDetailResponseDto']) {
      expect((schemas[name] as OpenApiSchema).properties?.gradeCodes).toMatchObject({
        type: 'array',
        items: { type: 'string' },
      });
    }
  });

  it('activity reach and the default place scope are independent, including template creation', () => {
    const schemas = doc.components?.schemas ?? {};
    for (const key of [
      'AppActivityTemplateVersionOptionDto',
      'AdminSimpleTemplateVersionOptionDto',
      'AppActivityDetailDto',
      'ActivityListItemDto',
      'AppQuickActivityCreationDto',
      'CreateActivityDto',
      'CreateAppManagedActivityDto',
    ]) {
      const schema = schemas[key] as OpenApiSchema;
      expect(schema.properties?.visibilityCode.enum).toEqual([
        'internal',
        'department',
        'invitation',
      ]);
    }
    for (const key of [
      'AdminCreateSimpleActivityDto',
      'AdminCreateDirectActivityDto',
      'AppQuickActivityCreationDto',
    ]) {
      const schema = schemas[key] as OpenApiSchema;
      expect(schema.required).not.toContain('defaultPlaceVisibilityCode');
      expect(schema.properties?.defaultPlaceVisibilityCode).toMatchObject({
        default: 'public',
        enum: ['public', 'accepted', 'staff', 'command'],
      });
    }
    for (const key of ['CreateActivityDto', 'CreateAppManagedActivityDto']) {
      expect((schemas[key] as OpenApiSchema).properties?.visibilityCode).toMatchObject({
        default: 'internal',
      });
    }
    expect(
      (schemas.AppQuickActivityCreationDto as OpenApiSchema).properties?.visibilityCode,
    ).not.toHaveProperty('default');
  });
  it('L2 Admin template options keep the exact safe summary without a full definition', () => {
    const schema = doc.components?.schemas?.AdminSimpleTemplateVersionOptionDto as OpenApiSchema;
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
      'activityTypeCode',
      'code',
      'createdAt',
      'definitionHash',
      'effectiveFrom',
      'effectiveTo',
      'family',
      'id',
      'name',
      'schemaVersion',
      'statusCode',
      'updatedAt',
      'version',
      'visibilityCode',
    ]);
    expect(schema.properties?.schemaVersion.enum).toEqual([1, 2, 3, 4, 5]);
    expect(schema.properties?.statusCode.enum).toEqual(['active']);
    expect(JSON.stringify(schema)).not.toContain('App');
  });
  it('definition versions remain independent through V5 additive policy selections', () => {
    const schemas = doc.components?.schemas ?? {};
    for (const [version, fields] of [
      [1, ['activity', 'sessions']],
      [2, ['activity', 'registrationForm', 'sessions']],
      [3, ['activity', 'metricSelection', 'registrationForm', 'sessions']],
      [4, ['activity', 'metricSelection', 'registrationForm', 'sessions', 'timePolicySelection']],
      [
        5,
        [
          'activity',
          'contributionPolicySelection',
          'metricSelection',
          'registrationForm',
          'sessions',
          'timePolicySelection',
        ],
      ],
    ] as const) {
      const schema = schemas[`AdminActivityTemplateDefinitionV${version}Dto`] as OpenApiSchema;
      expect(Object.keys(schema.properties ?? {}).sort()).toEqual(fields);
      expect(schema.required?.slice().sort()).toEqual(fields);
    }
  });

  it('change review keeps metric input stable and pairs time/contribution policy revisions', () => {
    const schemas = doc.components?.schemas ?? {};
    const change = schemas.ChangeReviewDto as OpenApiSchema;
    const selection = schemas.AppActivityMetricSelectionInputDto as OpenApiSchema;
    const appPrefix = '/api/app/v1/my/managed-activities/{activityId}';
    const initial = doc.paths[`${appPrefix}/publish-reviews`]?.post;
    const update = doc.paths[`${appPrefix}/change-reviews`]?.post;
    const approve = doc.paths['/api/admin/v1/activity-publish-reviews/{id}/approve']?.post;

    expect(change.properties?.expectedWorkflowRevision).toMatchObject({
      type: 'number',
      minimum: 0,
      maximum: 2147483647,
    });
    expect(Object.keys(change.properties ?? {}).sort()).toEqual([
      'activityPatch',
      'confirmation',
      'contributionPolicySelectionChanges',
      'expectedContributionPolicySelectionRevision',
      'expectedMetricSelectionRevision',
      'expectedTimePolicySelectionRevision',
      'expectedWorkflowRevision',
      'metricSelection',
      'operationKey',
      'positions',
      'qualificationRuleSets',
      'registrationForm',
      'sessions',
      'timePolicySelectionChanges',
    ]);
    expect(change.required?.slice().sort()).toEqual([
      'activityPatch',
      'confirmation',
      'operationKey',
      'positions',
      'sessions',
    ]);
    expect(change.properties?.metricSelection).toEqual({
      description: '可选的完整指标选择；传入时必须与 expectedMetricSelectionRevision 成对出现',
      allOf: [{ $ref: '#/components/schemas/AppActivityMetricSelectionInputDto' }],
    });
    expect(change.properties?.expectedMetricSelectionRevision).toMatchObject({
      type: 'number',
      minimum: 0,
      maximum: 2147483647,
    });
    expect(change.required).not.toEqual(
      expect.arrayContaining(['metricSelection', 'expectedMetricSelectionRevision']),
    );
    expect(change.properties?.timePolicySelectionChanges).toEqual(
      expect.objectContaining({ type: 'array', minItems: 1, maxItems: 100 }),
    );
    expect(change.properties?.expectedTimePolicySelectionRevision).toMatchObject({
      type: 'number',
      minimum: 0,
      maximum: 2147483647,
    });
    expect(change.required).not.toEqual(
      expect.arrayContaining(['timePolicySelectionChanges', 'expectedTimePolicySelectionRevision']),
    );
    expect(change.properties?.contributionPolicySelectionChanges).toEqual(
      expect.objectContaining({ type: 'array', minItems: 1, maxItems: 10001 }),
    );
    expect(change.properties?.expectedContributionPolicySelectionRevision).toMatchObject({
      type: 'number',
      minimum: 0,
      maximum: 2147483647,
    });
    expect(change.required).not.toEqual(
      expect.arrayContaining([
        'contributionPolicySelectionChanges',
        'expectedContributionPolicySelectionRevision',
      ]),
    );
    expect(Object.keys(selection.properties ?? {}).sort()).toEqual([
      'metricRequirementCode',
      'metricSetPointer',
    ]);
    expect(selection.required?.slice().sort()).toEqual([
      'metricRequirementCode',
      'metricSetPointer',
    ]);
    expect(selection.properties?.metricRequirementCode?.enum).toEqual(['not_required', 'required']);
    expect(initial?.requestBody?.content?.['application/json']?.schema?.$ref).toBe(
      '#/components/schemas/SubmitAppInitialActivityPublishReviewDto',
    );
    const initialSubmit = schemas.SubmitAppInitialActivityPublishReviewDto as OpenApiSchema;
    const detail = schemas.AppManagedActivityDetailDto as OpenApiSchema;
    expect(detail.properties).toHaveProperty('initialDraftConfirmation');
    expect(detail.required).not.toContain('initialDraftConfirmation');
    const bundle = schemas.AppInitialDraftConfirmationDto as OpenApiSchema;
    expect(Object.keys(bundle.properties ?? {}).sort()).toEqual([
      'hash',
      'positions',
      'qualificationRules',
      'registrationForm',
      'sessions',
      'templateResolution',
    ]);
    expect(initialSubmit.properties?.expectedInitialDraftHash).toMatchObject({
      type: 'string',
      pattern: '^[0-9a-f]{64}$',
    });
    expect(change.properties).not.toHaveProperty('expectedInitialDraftHash');
    expect(initialSubmit.properties?.expectedRegistrationFormVersion).toMatchObject({
      type: 'integer',
      minimum: 1,
      nullable: true,
    });
    expect(initialSubmit.required?.slice().sort()).toEqual(['confirmation', 'operationKey']);
    expect(change.properties).not.toHaveProperty('expectedRegistrationFormVersion');
    expect(update?.requestBody?.content?.['application/json']?.schema?.$ref).toBe(
      '#/components/schemas/ChangeReviewDto',
    );
    expect(documented4xxCodes(initial)).toEqual(
      expect.arrayContaining([
        BizCode.ACTIVITY_METRIC_SELECTION_INVALID.code,
        BizCode.ACTIVITY_METRIC_REFERENCE_UNAVAILABLE.code,
        BizCode.REGISTRATION_FORM_VERSION_INVALID.code,
        BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH.code,
      ]),
    );
    expect(documented4xxCodes(update)).toEqual(
      expect.arrayContaining([
        BizCode.ACTIVITY_METRIC_SELECTION_INVALID.code,
        BizCode.ACTIVITY_METRIC_SELECTION_STALE.code,
        BizCode.ACTIVITY_METRIC_REFERENCE_UNAVAILABLE.code,
      ]),
    );
    expect(documented4xxCodes(approve)).toEqual(
      expect.arrayContaining([BizCode.ACTIVITY_METRIC_REFERENCE_UNAVAILABLE.code]),
    );
  });

  it('logout OpenAPI 明确 family 撤销且成功 data=null', () => {
    const operation = doc.paths['/api/auth/v1/logout']?.post;
    const dataSchema =
      operation?.responses?.['200']?.content?.['application/json']?.schema?.properties?.data;

    expect(operation?.summary).toBe(
      '撤销该 refresh family 内全部未过期且未撤销 token(幂等;不吊销 access) [public]',
    );
    expect(dataSchema).toEqual({ type: 'object', nullable: true, example: null });
    expect(dataSchema?.$ref).toBeUndefined();
    expect(JSON.stringify(dataSchema)).not.toContain('LogoutAllResponseDto');
  });

  it('managed activity closure enum additive 支持 cancelled 且列表维持扁平契约', () => {
    const closureSchema = doc.components?.schemas?.AppManagedActivityClosureDto as OpenApiSchema;
    const listItemSchema = doc.components?.schemas?.AppManagedActivityListItemDto as OpenApiSchema;
    const detailSchema = doc.components?.schemas?.AppManagedActivityDetailDto as OpenApiSchema;

    // 活动阶段与结算进度分别读取，禁止把退役的考勤声明带回现行契约。
    expect(closureSchema?.properties).not.toHaveProperty('attendanceDeclaredCompleteAt');
    expect(closureSchema?.properties?.status?.enum).toEqual([
      'draft',
      'publish-review-pending',
      'published',
      'cancelled',
      'closed',
      'archived',
    ]);
    expect(closureSchema?.properties?.nextAction).toEqual({
      type: 'string',
      nullable: true,
    });
    expect(listItemSchema?.properties?.closure).toBeUndefined();
    expect(listItemSchema?.properties?.statusCode).toEqual({ type: 'string' });
    expect(listItemSchema?.properties?.nextAction).toEqual({
      type: 'string',
      nullable: true,
    });
    // AC-004「长期未处理草稿在工作台提示」的后端半格:列表行上的纯布尔事实位,
    // 契约仍是扁平的(不塞嵌套对象)。
    // ⚠️ 用 objectContaining 而不是精确对象:本字段带 `@ApiProperty({ description })`,
    //    精确对象会把**说明文案**也钉成契约 —— 那不是本条要守的东西(要守的是「它是布尔、
    //    且没有变成嵌套结构」)。相邻两条 statusCode / nextAction 没有 description,
    //    所以它们写精确对象是等价的,不是两套口径。
    expect(listItemSchema?.properties?.staleDraft).toEqual(
      expect.objectContaining({ type: 'boolean' }),
    );
    expect(listItemSchema?.properties?.staleDraft?.$ref).toBeUndefined();
    expect(detailSchema?.properties?.closure).toEqual({
      $ref: '#/components/schemas/AppManagedActivityClosureDto',
    });
  });

  it.each([
    [
      'POST',
      'post',
      '/api/app/v1/my/managed-activities',
      [
        BizCode.ORGANIZATION_NOT_FOUND.code,
        BizCode.ORGANIZATION_INACTIVE.code,
        BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN.code,
        BizCode.ACTIVITY_INITIATOR_NOT_FORMAL.code,
        BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN.code,
      ],
    ],
    [
      'PATCH',
      'patch',
      '/api/app/v1/my/managed-activities/{activityId}',
      [
        BizCode.ORGANIZATION_NOT_FOUND.code,
        BizCode.ORGANIZATION_INACTIVE.code,
        BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN.code,
        BizCode.ACTIVITY_INITIATOR_NOT_FORMAL.code,
        BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN.code,
        BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING.code,
        BizCode.ACTIVITY_CHANGE_REVIEW_REQUIRED.code,
      ],
    ],
  ] as const)(
    '%s /app/v1/my/managed-activities 显式声明活动发起边界错误',
    (_label, method, path, expectedCodes) => {
      const operation = doc.paths[path]?.[method];
      expect(documented4xxCodes(operation)).toEqual(expect.arrayContaining(expectedCodes));
    },
  );

  it('普通发起契约：复制日期可省略，提供时为日期字符串', () => {
    const clone = doc.paths['/api/app/v1/my/managed-activities/{activityId}/clone']?.post;
    expect(clone?.requestBody?.content?.['application/json']?.schema).toEqual({
      $ref: '#/components/schemas/AppManagedActivityCloneCommandDto',
    });
    const dto = doc.components?.schemas?.AppManagedActivityCloneCommandDto as OpenApiSchema;
    expect(dto.properties?.newDate).toMatchObject({ type: 'string', format: 'date' });
    expect(dto.properties?.newDate?.nullable).not.toBe(true);
    expect(dto.required ?? []).not.toContain('newDate');
  });

  it('普通发起契约：手机模板拒绝保留原 403 并列出 20019 和 20020', () => {
    const quick = doc.paths['/api/app/v1/my/managed-activities/from-template']?.post;
    const schema = quick?.responses?.['403']?.content?.['application/json']?.schema;
    expect(schema?.properties?.code?.enum).toEqual(
      expect.arrayContaining([40300, 30100, 20019, 20020]),
    );
  });

  it.each([
    '/api/app/v1/my/managed-activities',
    '/api/app/v1/my/managed-activities/{activityId}/clone',
    '/api/app/v1/my/managed-activities/from-template',
    '/api/admin/v1/activities',
    '/api/admin/v1/activities/from-template',
    '/api/admin/v1/activities/simple-direct',
  ])('普通发起契约：%s 说明目标组织的条件发布权', (path) => {
    const description = doc.paths[path]?.post?.description;
    expect(description).toContain('未设置时继承全队默认 A');
    expect(description).toContain('A 不额外要求发布权');
    expect(description).toContain('B 要求操作人对目标组织有 activity.publish.record');
  });

  it.each(['professional', 'emergency'])('普通发起契约：%s 不套普通发起条件', (path) => {
    const op = doc.paths['/api/app/v1/my/managed-activities/' + path]?.post;
    expect(op).toBeDefined();
    expect(op?.description ?? '').not.toContain('B 要求操作人对目标组织有 activity.publish.record');
  });

  it.each([
    ['from-template', 'AppQuickActivityCreationDto'],
    ['professional', 'AppProfessionalActivityCreationDto'],
    ['emergency', 'AppEmergencyActivityCreationDto'],
  ])('B6 %s has a physical App request and safe creation receipt', (path, schemaName) => {
    const operation = doc.paths[`/api/app/v1/my/managed-activities/${path}`]?.post;
    expect(operation?.requestBody?.content?.['application/json']?.schema).toEqual({
      $ref: `#/components/schemas/${schemaName}`,
    });
    expect(
      operation?.responses?.['201']?.content?.['application/json']?.schema?.properties?.data,
    ).toEqual({ $ref: '#/components/schemas/AppActivityCreationResultDto' });
    const schema = doc.components?.schemas?.[schemaName] as OpenApiSchema;
    expect(schema.required).toEqual(
      expect.arrayContaining([
        'operationKey',
        'title',
        'organizationId',
        'startAt',
        'endAt',
        'location',
      ]),
    );
    if (path === 'professional') {
      expect(schema.properties?.content).toMatchObject({
        type: 'object',
        additionalProperties: false,
        properties: { format: { enum: ['markdown'] }, body: { maxLength: 50000 } },
      });
    } else {
      expect(schema.properties?.content).toBeUndefined();
    }
    for (const forbidden of [
      'registrationSchema',
      'safetyPolicy',
      'incidentId',
      'statusCode',
      'createdBy',
    ])
      expect(schema.properties?.[forbidden]).toBeUndefined();
    expect(documented4xxCodes(operation)).toEqual(
      expect.arrayContaining([
        BizCode.BAD_REQUEST.code,
        BizCode.FORBIDDEN.code,
        BizCode.RBAC_FORBIDDEN.code,
        BizCode.ACTIVITY_STATUS_INVALID.code,
      ]),
    );
  });

  it('B6 response contains immutable creation identity and closed follow-up states only', () => {
    const schemas = doc.components?.schemas;
    const result = schemas?.AppActivityCreationResultDto as OpenApiSchema;
    const detail = schemas?.AppActivityCreationDetailDto as OpenApiSchema;
    const followUp = schemas?.AppEmergencyCreationFollowUpDto as OpenApiSchema;
    expect(Object.keys(result.properties ?? {}).sort()).toEqual([
      'activity',
      'followUpItems',
      'mode',
      'replayed',
    ]);
    expect(Object.keys(detail.properties ?? {}).sort()).toEqual([
      'activityId',
      'createdAt',
      'createdStatusCode',
    ]);
    expect(detail.properties?.createdStatusCode?.enum).toEqual(['draft']);
    expect(followUp.properties?.statusCode?.enum).toEqual([
      'pending',
      'verified',
      'unrepresentable',
    ]);
    expect(followUp.properties?.itemCode?.enum).toEqual([
      'session',
      'position',
      'detailed_location',
      'equipment',
      'attendance',
      'outcome',
      'incident_relation',
    ]);
    expect(Object.keys(followUp.properties ?? {}).sort()).toEqual(['itemCode', 'statusCode']);
  });

  it('B7 status is a minimal App-only mode DTO and only B6 creation documents its 503', () => {
    const root = '/api/app/v1/my/managed-activities';
    const operation = doc.paths[`${root}/control-plane/status`]?.get;
    expect(operation?.security).toEqual([{ bearer: [] }]);
    const schema = doc.components?.schemas?.AppActivityControlPlaneStatusDto as OpenApiSchema;
    expect(schema.required?.slice().sort()).toEqual(['creationAvailability', 'mode']);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(['creationAvailability', 'mode']);
    expect(schema.properties?.mode.enum).toEqual(['off', 'shadow', 'active']);
    expect(schema.properties?.creationAvailability.enum).toEqual([
      'unavailable',
      'pilot',
      'enabled',
    ]);
    for (const path of ['from-template', 'professional', 'emergency']) {
      const error = doc.paths[`${root}/${path}`]?.post?.responses?.['503'];
      expect(error?.content?.['application/json']?.schema?.properties?.code.enum).toContain(
        BizCode.ACTIVITY_CONTROL_PLANE_UNAVAILABLE.code,
      );
    }
    expect(
      doc.paths[root]?.post?.responses?.['503']?.content?.['application/json']?.schema?.properties
        ?.code.enum,
    ).toEqual([BizCode.ACTIVITY_RESPONSIBILITY_WORKFLOW_NOT_ENABLED.code]);
  });

  it('canonical 报名命令显式声明性别、岗位与保险准入错误', () => {
    const operation = doc.paths['/api/app/v1/activities/{activityId}/registrations']?.post;

    expect(documented4xxCodes(operation)).toEqual(
      expect.arrayContaining([
        BizCode.ACTIVITY_REGISTRATION_GENDER_MISMATCH.code,
        BizCode.ACTIVITY_POSITION_REQUIRED.code,
        BizCode.INSURANCE_REQUIRED.code,
      ]),
    );
  });

  it.each([
    [
      'POST',
      'post',
      '/api/app/v1/my/managed-activities/{activityId}/invitations',
      [
        BizCode.ACTIVITY_INVITATION_NOT_FOUND.code,
        BizCode.ACTIVITY_INVITATION_ALREADY_PENDING.code,
      ],
    ],
    [
      'POST',
      'post',
      '/api/app/v1/my/managed-activities/{activityId}/invitations/{invitationId}/revoke',
      [BizCode.ACTIVITY_INVITATION_NOT_FOUND.code, BizCode.ACTIVITY_INVITATION_STATUS_INVALID.code],
    ],
    [
      'POST',
      'post',
      '/api/app/v1/my/activity-invitations/{invitationId}/accept',
      [
        BizCode.ACTIVITY_INVITATION_NOT_FOUND.code,
        BizCode.ACTIVITY_INVITATION_STATUS_INVALID.code,
        BizCode.ACTIVITY_INVITATION_OPERATION_KEY_CONFLICT.code,
        BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT.code,
        BizCode.ACTIVITY_QUALIFICATION_NOT_MET.code,
        BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID.code,
        BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code,
      ],
    ],
    [
      'POST',
      'post',
      '/api/app/v1/my/activity-invitations/{invitationId}/decline',
      [
        BizCode.ACTIVITY_INVITATION_NOT_FOUND.code,
        BizCode.ACTIVITY_INVITATION_STATUS_INVALID.code,
        BizCode.ACTIVITY_INVITATION_OPERATION_KEY_CONFLICT.code,
      ],
    ],
  ] as const)(
    '%s invitation endpoint declares its stable business errors',
    (_label, method, path, codes) => {
      expect(documented4xxCodes(doc.paths[path]?.[method])).toEqual(expect.arrayContaining(codes));
    },
  );

  it.each([
    [
      'POST prepare',
      'post',
      '/api/app/v1/my/managed-activities/{activityId}/allocation-batches',
      [
        BizCode.ACTIVITY_REGISTRATION_DEADLINE_PASSED.code,
        BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT.code,
        BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code,
        BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID.code,
      ],
    ],
    [
      'POST commit',
      'post',
      '/api/app/v1/my/managed-activities/{activityId}/allocation-batches/{batchId}/commit',
      [
        BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT.code,
        BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code,
        BizCode.ACTIVITY_QUALIFICATION_CONFIGURATION_INVALID.code,
      ],
    ],
    [
      'POST void',
      'post',
      '/api/app/v1/my/managed-activities/{activityId}/allocation-batches/{batchId}/void',
      [
        BizCode.ACTIVITY_ALLOCATION_MODE_INCONSISTENT.code,
        BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code,
      ],
    ],
  ] as const)(
    '%s allocation endpoint declares its stable business errors',
    (_label, method, path, codes) => {
      expect(documented4xxCodes(doc.paths[path]?.[method])).toEqual(expect.arrayContaining(codes));
    },
  );

  it('allocation DTO keeps nullable scalar wire types precise for generated clients', () => {
    const prepare = doc.components?.schemas
      ?.PrepareAppManagedActivityAllocationBatchDto as OpenApiSchema;
    const candidate = doc.components?.schemas?.AppActivityAllocationCandidateDto as OpenApiSchema;
    const batch = doc.components?.schemas?.AppActivityAllocationBatchDto as OpenApiSchema;

    expect(prepare.properties?.positionId).toMatchObject({ type: 'string', nullable: true });
    expect(candidate.properties?.qualificationScore).toMatchObject({
      type: 'string',
      nullable: true,
    });
    expect(candidate.properties?.lotteryOrder).toMatchObject({
      type: 'integer',
      nullable: true,
      minimum: 1,
    });
    expect(candidate.properties?.waitlistRank).toMatchObject({
      type: 'integer',
      nullable: true,
      minimum: 1,
    });
    expect(candidate.properties?.waitlistPositionId).toMatchObject({
      type: 'string',
      nullable: true,
    });
    expect(batch.properties?.positionId).toMatchObject({ type: 'string', nullable: true });
    expect(batch.properties?.randomSeedReveal).toMatchObject({
      type: 'string',
      nullable: true,
    });
    expect(batch.properties?.committedAt).toMatchObject({
      type: 'string',
      format: 'date-time',
      nullable: true,
    });
    expect(batch.properties?.voidReason).toMatchObject({ type: 'string', nullable: true });
    expect(batch.properties?.voidedAt).toMatchObject({
      type: 'string',
      format: 'date-time',
      nullable: true,
    });
  });

  it.each([
    [
      'POST self check-in',
      'post',
      '/api/app/v1/activities/{activityId}/sessions/{sessionId}/punches/check-in',
      [
        BizCode.ATTENDANCE_QR_NOT_FOUND.code,
        BizCode.ATTENDANCE_QR_REVOKED.code,
        BizCode.ATTENDANCE_QR_ACTION_MISMATCH.code,
        BizCode.ATTENDANCE_QR_VERSION_CONFLICT.code,
        BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT.code,
        BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW.code,
        BizCode.ATTENDANCE_PUNCH_LOCATION_REQUIRED.code,
        BizCode.ATTENDANCE_PUNCH_LOCATION_OUT_OF_RANGE.code,
        BizCode.ATTENDANCE_PUNCH_OPEN_SEGMENT_EXISTS.code,
      ],
    ],
    [
      'POST self check-out',
      'post',
      '/api/app/v1/activities/{activityId}/sessions/{sessionId}/punches/check-out',
      [
        BizCode.ATTENDANCE_QR_NOT_FOUND.code,
        BizCode.ATTENDANCE_QR_REVOKED.code,
        BizCode.ATTENDANCE_QR_ACTION_MISMATCH.code,
        BizCode.ATTENDANCE_QR_VERSION_CONFLICT.code,
        BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT.code,
        BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW.code,
        BizCode.ATTENDANCE_PUNCH_LOCATION_REQUIRED.code,
        BizCode.ATTENDANCE_PUNCH_LOCATION_OUT_OF_RANGE.code,
        BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT.code,
        BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED.code,
      ],
    ],
    [
      'POST managed early close',
      'post',
      '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/early-departure-close',
      [
        BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT.code,
        BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW.code,
        BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT.code,
        BizCode.ATTENDANCE_EARLY_DEPARTURE_REASON_REQUIRED.code,
      ],
    ],
    [
      'POST managed void',
      'post',
      '/api/app/v1/my/managed-activities/{activityId}/onsite/punch-events/{eventId}/void',
      [
        BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT.code,
        BizCode.ATTENDANCE_PUNCH_EVENT_ALREADY_VOIDED.code,
      ],
    ],
  ] as const)('%s declares the frozen B5 business errors', (_label, method, path, codes) => {
    expect(documented4xxCodes(doc.paths[path]?.[method])).toEqual(expect.arrayContaining(codes));
  });

  it('B5 QR wire keeps the raw token request-only and render binary protected', () => {
    const schemas = doc.components?.schemas ?? {};
    const requestBody = schemas.AppActivityPunchDto as OpenApiSchema;
    const receipt = schemas.AppActivityPunchReceiptDto as OpenApiSchema;
    const state = schemas.AppActivityPunchStateDto as OpenApiSchema;
    const credential = schemas.AppManagedAttendanceQrCredentialDto as OpenApiSchema;
    const render =
      doc.paths[
        '/api/app/v1/my/managed-activities/{activityId}/qr-credentials/{credentialId}/render'
      ]?.post;

    expect(requestBody.properties?.qrToken).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: 4096,
    });
    expect(render?.responses?.['201']?.content?.['image/svg+xml']?.schema).toEqual({
      type: 'string',
      format: 'binary',
    });
    for (const schema of [receipt, state, credential]) {
      expect(Object.keys(schema.properties ?? {})).not.toEqual(
        expect.arrayContaining(['qrToken', 'tokenDigest', 'requestHash']),
      );
    }
  });

  it('B6-2 offline wire is single-event, token-minimal, and review reads expose no raw evidence', () => {
    const schemas = doc.components?.schemas ?? {};
    const issue = schemas.AppManagedOfflinePackageIssueDto as OpenApiSchema;
    const issueReceipt = schemas.AppManagedOfflinePackageIssueReceiptDto as OpenApiSchema;
    const packageView = schemas.AppManagedOfflinePackageDto as OpenApiSchema;
    const upload = schemas.AppManagedOfflineUploadDto as OpenApiSchema;
    const review = schemas.AppManagedOfflineReviewItemDto as OpenApiSchema;
    const resolution = schemas.AppManagedOfflineOperationDto as OpenApiSchema;
    const issuePath =
      '/api/app/v1/my/managed-activities/{activityId}/onsite/sessions/{sessionId}/offline-packages';
    const revokePath =
      '/api/app/v1/my/managed-activities/{activityId}/onsite/offline-packages/{packageId}/revoke';
    const uploadPath =
      '/api/app/v1/my/managed-activities/{activityId}/onsite/offline-packages/{packageId}/upload';
    const listPath = '/api/app/v1/my/managed-activities/{activityId}/onsite/offline-review-items';
    const approvePath = `${listPath}/{reviewItemId}/approve`;
    const rejectPath = `${listPath}/{reviewItemId}/reject`;

    expect(doc.paths[issuePath]?.post?.requestBody?.content?.['application/json']?.schema).toEqual({
      $ref: '#/components/schemas/AppManagedOfflinePackageIssueDto',
    });
    expect(issue.required).toEqual(['operationKey', 'deviceId']);
    expect(Object.keys(issue.properties ?? {})).toEqual(['operationKey', 'deviceId']);
    expect(issue.properties?.operationKey).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: 96,
      pattern: '^[A-Za-z0-9_-]+$',
    });
    expect(issue.properties?.deviceId).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: 128,
      pattern: '^[A-Za-z0-9._:-]+$',
    });
    expect(issueReceipt.required).toEqual(['package', 'packageToken']);
    expect(Object.keys(issueReceipt.properties ?? {})).toEqual(['package', 'packageToken']);
    expect(issueReceipt.properties?.packageToken).toMatchObject({ type: 'string', minLength: 1 });
    expect(Object.keys(packageView.properties ?? {})).toEqual([
      'id',
      'activityId',
      'sessionId',
      'deviceId',
      'packageVersion',
      'packageKeyVersion',
      'statusCode',
      'validFrom',
      'validUntil',
      'uploadUntil',
      'sequenceStart',
      'nextExpectedSequence',
      'ruleSnapshotHash',
      'workflowRevision',
      'participantSnapshotHash',
    ]);
    expect(
      doc.paths[revokePath]?.post?.responses?.['201']?.content?.['application/json']?.schema
        ?.properties?.data,
    ).toEqual({ $ref: '#/components/schemas/AppManagedOfflinePackageDto' });

    expect(doc.paths[uploadPath]?.post?.requestBody?.content?.['application/json']?.schema).toEqual(
      {
        $ref: '#/components/schemas/AppManagedOfflineUploadDto',
      },
    );
    expect(upload.required).toEqual([
      'packageToken',
      'sequence',
      'priorHash',
      'eventKey',
      'actionCode',
      'deviceTime',
      'memberCredential',
      'signature',
    ]);
    expect(Object.keys(upload.properties ?? {})).toEqual([
      'packageToken',
      'sequence',
      'priorHash',
      'eventKey',
      'actionCode',
      'deviceTime',
      'memberCredential',
      'location',
      'signature',
    ]);
    expect(upload.properties?.actionCode?.enum).toEqual(['check_in', 'check_out']);
    expect(upload.properties?.priorHash?.pattern).toBe('^[0-9a-f]{64}$');
    expect(
      doc.paths[uploadPath]?.post?.responses?.['201']?.content?.['application/json']?.schema
        ?.properties?.data,
    ).toEqual({ $ref: '#/components/schemas/AppActivityPunchReceiptDto' });
    expect(documented4xxCodes(doc.paths[uploadPath]?.post)).toEqual(
      expect.arrayContaining([
        BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT.code,
        BizCode.ATTENDANCE_OFFLINE_PACKAGE_INVALID.code,
        BizCode.ATTENDANCE_OFFLINE_PACKAGE_EXPIRED.code,
        BizCode.ATTENDANCE_OFFLINE_REVIEW_REQUIRED.code,
      ]),
    );

    expect(
      doc.paths[listPath]?.get?.responses?.['200']?.content?.['application/json']?.schema
        ?.properties?.data,
    ).toBeDefined();
    expect(Object.keys(review.properties ?? {}).sort()).toEqual(
      [
        'id',
        'packageId',
        'sessionId',
        'sequence',
        'eventKey',
        'statusCode',
        'anomalyCode',
        'approvalPolicyCode',
        'participationIdentityId',
        'actionCode',
        'deviceTime',
        'stagedAt',
        'reviewedAt',
        'reviewReason',
        'formalPunchEventId',
      ].sort(),
    );
    expect(review.required).toEqual([
      'id',
      'packageId',
      'sessionId',
      'sequence',
      'eventKey',
      'statusCode',
      'anomalyCode',
      'approvalPolicyCode',
      'participationIdentityId',
      'actionCode',
      'deviceTime',
      'stagedAt',
      'reviewedAt',
      'reviewReason',
      'formalPunchEventId',
    ]);
    expect(review.properties?.anomalyCode?.enum).toEqual([
      'operator_authorization_revoked',
      'package_revoked',
      'package_expired',
      'device_mismatch',
      'sequence_gap',
      'sequence_duplicate',
      'future_time',
      'time_out_of_window',
      'hash_chain_invalid',
      'signature_invalid',
      'participant_snapshot_mismatch',
    ]);
    expect(Object.keys(review.properties ?? {})).not.toEqual(
      expect.arrayContaining([
        'packageToken',
        'signature',
        'signatureDigest',
        'memberCredential',
        'providedPriorHash',
        'eventPayloadHash',
        'longitude',
        'latitude',
        'accuracy',
      ]),
    );
    expect(resolution.required).toEqual(['operationKey', 'reason']);
    expect(Object.keys(resolution.properties ?? {})).toEqual(['operationKey', 'reason']);
    expect(
      doc.paths[approvePath]?.post?.requestBody?.content?.['application/json']?.schema,
    ).toEqual({
      $ref: '#/components/schemas/AppManagedOfflineOperationDto',
    });
    expect(doc.paths[rejectPath]?.post?.requestBody?.content?.['application/json']?.schema).toEqual(
      {
        $ref: '#/components/schemas/AppManagedOfflineOperationDto',
      },
    );
    for (const path of [approvePath, rejectPath]) {
      expect(
        doc.paths[path]?.post?.responses?.['201']?.content?.['application/json']?.schema?.properties
          ?.data,
      ).toEqual({ $ref: '#/components/schemas/AppManagedOfflineReviewItemDto' });
    }
    expect(documented4xxCodes(doc.paths[approvePath]?.post)).toEqual(
      expect.arrayContaining([
        BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT.code,
        BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW.code,
        BizCode.ATTENDANCE_PUNCH_LOCATION_REQUIRED.code,
        BizCode.ATTENDANCE_PUNCH_LOCATION_OUT_OF_RANGE.code,
        BizCode.ATTENDANCE_PUNCH_OPEN_SEGMENT_EXISTS.code,
        BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT.code,
        BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED.code,
        BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED.code,
      ]),
    );
  });

  it('qualification configuration wire is typed, review-scoped, and exposes no opaque valueJson', () => {
    const path = '/api/app/v1/my/managed-activities/{activityId}/qualification-rules';
    const get = doc.paths[path]?.get;
    const put = doc.paths[path]?.put;
    const schemas = doc.components?.schemas ?? {};
    const input = schemas.AppActivityQualificationRuleInputDto as OpenApiSchema;
    const scope = schemas.AppActivityQualificationRuleScopeDto as OpenApiSchema;
    const review = schemas.ChangeReviewDto as OpenApiSchema;
    const positionCreate = schemas.ChangeReviewSessionPositionCreateDto as OpenApiSchema;

    expect(
      get?.responses?.['200']?.content?.['application/json']?.schema?.properties?.data,
    ).toEqual({
      $ref: '#/components/schemas/AppActivityQualificationRulesDto',
    });
    expect(put?.requestBody?.content?.['application/json']?.schema).toEqual({
      $ref: '#/components/schemas/PutAppManagedActivityQualificationRulesDto',
    });
    expect(
      put?.responses?.['200']?.content?.['application/json']?.schema?.properties?.data,
    ).toEqual({
      $ref: '#/components/schemas/AppActivityQualificationRulesDto',
    });
    expect(input.properties?.ruleTypeCode?.enum).toEqual([
      'grade',
      'gender',
      'organization',
      'certificate',
      'training',
      'age',
      'insurance',
    ]);
    expect(input.properties?.operator?.enum).toEqual([
      'in',
      'in_subtree',
      'has_any',
      'between',
      'covers_activity',
    ]);
    expect(scope.properties?.sessionId).toMatchObject({ type: 'string', nullable: true });
    expect(scope.properties?.positionId).toMatchObject({ type: 'string', nullable: true });
    expect(review.properties?.qualificationRuleSets).toEqual({
      $ref: '#/components/schemas/ChangeReviewQualificationRuleSetCollectionsDto',
    });
    expect(positionCreate.properties?.clientRef).toMatchObject({ type: 'string', minLength: 1 });
    expect(JSON.stringify({ input, scope, review, positionCreate })).not.toContain('valueJson');
  });

  it('C2 D2 exposes only the approved manual outcome command and safe historical projections', () => {
    const schemas = doc.components?.schemas ?? {};
    const command = schemas.AppRecordActivityOutcomeDto as OpenApiSchema;
    const inputFields = [
      'expectedRevision',
      'metricSetDefinitionHash',
      'metricSetVersionId',
      'operationKey',
      'values',
    ];
    expect(Object.keys(command.properties ?? {}).sort()).toEqual(inputFields);
    expect(command.required?.slice().sort()).toEqual(inputFields);
    expect(command.properties?.expectedRevision).toMatchObject({ minimum: 0, maximum: 2147483646 });
    const value = schemas.AppActivityOutcomeValueInputDto as OpenApiSchema;
    expect(Object.keys(value.properties ?? {}).sort()).toEqual([
      'evidenceAttachmentIds',
      'metricDefinitionId',
      'value',
    ]);
    expect(value.required?.slice().sort()).toEqual(['metricDefinitionId', 'value']);
    expect(value.properties?.value).toMatchObject({
      oneOf: [{ type: 'integer' }, { type: 'string' }, { type: 'boolean' }],
    });
    const receipt = schemas.AppActivityOutcomeResultDto as OpenApiSchema;
    expect(Object.keys(receipt.properties ?? {}).sort()).toEqual([
      'activityId',
      'createdAt',
      'createdStatusCode',
      'evidenceCount',
      'metricSetDefinitionHash',
      'metricSetVersionId',
      'outcomeRevisionId',
      'revision',
      'schemaVersion',
      'sourceCode',
      'valueCount',
    ]);
    expect(receipt.properties?.createdStatusCode.enum).toEqual(['draft']);
    expect(receipt.properties?.sourceCode.enum).toEqual(['manual']);
    const summary = schemas.AppActivityOutcomeSummaryDto as OpenApiSchema;
    expect(Object.keys(summary.properties ?? {}).sort()).toEqual([
      'activityId',
      'createdAt',
      'metricSetDefinitionHash',
      'metricSetVersionId',
      'outcomeRevisionId',
      'priorRevisionId',
      'revision',
      'statusCode',
    ]);
    const detail = schemas.AppActivityOutcomeDetailDto as OpenApiSchema;
    expect(Object.keys(detail.properties ?? {}).sort()).toEqual(
      [...Object.keys(summary.properties ?? {}), 'values'].sort(),
    );
    const form = schemas.AppActivityOutcomeEntryContextDto as OpenApiSchema;
    expect(Object.keys(form.properties ?? {}).sort()).toEqual([
      'definitions',
      'expectedRevision',
      'metricSetDefinitionHash',
      'metricSetVersionId',
    ]);
    expect(form.properties?.expectedRevision).toMatchObject({ minimum: 0 });
    expect(form.properties?.definitions).toMatchObject({
      maxItems: 100,
      items: { $ref: '#/components/schemas/AppActivityOutcomeEntryMetricDto' },
    });
    const entryMetric = schemas.AppActivityOutcomeEntryMetricDto as OpenApiSchema;
    expect(Object.keys(entryMetric.properties ?? {}).sort()).toEqual([
      'definition',
      'metricDefinitionId',
      'required',
    ]);
    const path = '/api/app/v1/my/managed-activities/{activityId}/outcomes';
    expect(doc.paths[path].post?.responses?.['201']).toBeDefined();
    expect(doc.paths[`${path}/entry-context`].get?.responses?.['200']).toBeDefined();
    expect(doc.paths[path].get?.responses?.['200']).toBeDefined();
    expect(doc.paths[`${path}/{outcomeRevisionId}`].get?.responses?.['200']).toBeDefined();
  });

  it('C3-1 separates candidate creation facts, safe reads and closed rule binding commands', () => {
    const schemas = doc.components?.schemas ?? {};
    const command = schemas.AppCalculateActivityMetricCandidateDto as OpenApiSchema;
    const fields = [
      'bindingIds',
      'expectedCandidateRevision',
      'expectedOutcomeRevision',
      'metricSetDefinitionHash',
      'metricSetVersionId',
      'operationKey',
      'schemaVersion',
    ];
    expect(Object.keys(command.properties ?? {}).sort()).toEqual(fields);
    expect(command.required?.slice().sort()).toEqual(fields);
    expect(command.properties?.bindingIds).toMatchObject({
      minItems: 1,
      maxItems: 100,
      uniqueItems: true,
    });
    const binding = schemas.AdminCreateActivityMetricRuleBindingDto as OpenApiSchema;
    expect(Object.keys(binding.properties ?? {}).sort()).toEqual([
      'definitionHash',
      'evaluatorVersion',
      'metricDefinitionId',
      'operationKey',
      'ruleCode',
      'schemaVersion',
    ]);
    expect(binding.properties?.ruleCode.enum).toEqual([
      'actual_participant_count_v1',
      'actual_participation_hours_v1',
    ]);
    expect(binding.properties?.evaluatorVersion.enum).toEqual([1]);
    const receipt = schemas.AppActivityMetricCandidateResultDto as OpenApiSchema;
    const receiptFields = [
      'activityId',
      'candidateId',
      'createdAt',
      'createdStatusCode',
      'metricSetDefinitionHash',
      'metricSetVersionId',
      'revision',
      'schemaVersion',
      'sourceCode',
      'sourceCount',
      'valueCount',
    ];
    expect(Object.keys(receipt.properties ?? {}).sort()).toEqual(receiptFields);
    expect(receipt.required?.slice().sort()).toEqual(receiptFields);
    expect(receipt.properties?.createdStatusCode.enum).toEqual(['candidate']);
    expect(receipt.properties?.sourceCode.enum).toEqual(['system']);
    const detail = schemas.AppActivityMetricCandidateDetailDto as OpenApiSchema;
    expect(Object.keys(detail.properties ?? {}).sort()).toEqual(
      [...receiptFields, 'freshness', 'reproducible', 'values'].sort(),
    );
    expect(detail.properties?.freshness.enum).toEqual(['fresh', 'stale', 'unavailable']);
    const value = schemas.AppActivityMetricCandidateValueDto as OpenApiSchema;
    expect(Object.keys(value.properties ?? {}).sort()).toEqual([
      'definitionHash',
      'evaluatorVersion',
      'metricDefinitionId',
      'ruleCode',
      'scale',
      'unitCode',
      'value',
      'valueHash',
    ]);
    expect(value.properties?.value).toMatchObject({
      oneOf: [{ type: 'integer' }, { type: 'string' }],
    });
    for (const prohibited of [
      'memberId',
      'identityId',
      'sourceRevisionId',
      'memberGroupOrdinal',
      'checkInAt',
      'checkOutAt',
      'signedUrl',
    ]) {
      expect(JSON.stringify({ command, receipt, detail, value, binding })).not.toContain(
        prohibited,
      );
    }
    const path = '/api/app/v1/my/managed-activities/{activityId}/metric-candidates';
    expect(doc.paths[path].post?.responses?.['201']).toBeDefined();
    expect(doc.paths[path].get?.responses?.['200']).toBeDefined();
    const directory = schemas.AppActivityMetricCandidateDirectoryDto as OpenApiSchema;
    expect(directory.properties?.candidates).toMatchObject({ maxItems: 20 });
    expect(
      Object.keys(
        (schemas.AppActivityMetricCandidateSummaryDto as OpenApiSchema).properties ?? {},
      ).sort(),
    ).toEqual(['candidateId', 'createdAt', 'revision']);
    expect(
      Object.keys(
        (schemas.AppActivityMetricCandidateOptionDto as OpenApiSchema).properties ?? {},
      ).sort(),
    ).toEqual(['bindingId', 'metricDefinitionId', 'name', 'ruleCode']);
    expect(doc.paths[`${path}/{candidateId}`].get?.responses?.['200']).toBeDefined();
  });

  it('C3-2 fixes source selection, dual revision anchors and identity-free finalization receipts', () => {
    const schemas = doc.components?.schemas ?? {};
    const command = schemas.AppConfirmActivityOutcomeDto as OpenApiSchema;
    expect(Object.keys(command.properties ?? {}).sort()).toEqual([
      'candidateId',
      'expectedConfirmedRevision',
      'expectedLatestRevision',
      'manualDraftId',
      'metricSetDefinitionHash',
      'metricSetVersionId',
      'operationKey',
      'values',
    ]);
    expect(command.required?.slice().sort()).toEqual([
      'expectedConfirmedRevision',
      'expectedLatestRevision',
      'metricSetDefinitionHash',
      'metricSetVersionId',
      'operationKey',
      'values',
    ]);
    const selection = schemas.AppOutcomeFinalizationSelectionDto as OpenApiSchema;
    expect(Object.keys(selection.properties ?? {}).sort()).toEqual([
      'evidenceAttachmentIds',
      'metricDefinitionId',
      'sourceKind',
      'sourceValueId',
    ]);
    expect(selection.properties?.sourceKind.enum).toEqual(['manual', 'system']);
    expect(selection.properties?.evidenceAttachmentIds).toMatchObject({
      minItems: 1,
      maxItems: 20,
      uniqueItems: true,
    });
    expect(command.properties?.values).toMatchObject({ minItems: 1, maxItems: 100 });
    const receipt = schemas.AppActivityOutcomeFinalizationResultDto as OpenApiSchema;
    const receiptFields = [
      'activityId',
      'createdAt',
      'createdStatusCode',
      'evidenceCount',
      'operationCode',
      'outcomeRevisionId',
      'revision',
      'schemaVersion',
      'valueCount',
    ];
    expect(Object.keys(receipt.properties ?? {}).sort()).toEqual(receiptFields);
    expect(receipt.required?.slice().sort()).toEqual(receiptFields);
    expect(receipt.properties?.operationCode.enum).toEqual([
      'confirm_outcome',
      'prepare_outcome_correction',
      'cancel_outcome_correction',
    ]);
    const formal = schemas.AppActivityOutcomeConfirmedDto as OpenApiSchema;
    const historical = schemas.AppActivityOutcomeDetailDto as OpenApiSchema;
    expect(Object.keys(formal.properties ?? {}).sort()).toEqual(
      [...Object.keys(historical.properties ?? {}), 'isCurrentConfirmed', 'confirmedAt'].sort(),
    );
    expect(formal.properties?.isCurrentConfirmed.enum).toEqual([true]);
    const cancellation = schemas.AppOutcomeFinalizationAnchorsDto as OpenApiSchema;
    expect(Object.keys(cancellation.properties ?? {}).sort()).toEqual([
      'expectedConfirmedRevision',
      'expectedLatestRevision',
      'operationKey',
    ]);
    for (const prohibited of [
      'actorUserId',
      'confirmedByUserId',
      'memberId',
      'sourceRevisionId',
      'requestHash',
      'signedUrl',
    ]) {
      expect(JSON.stringify({ command, selection, receipt, formal, cancellation })).not.toContain(
        prohibited,
      );
    }
    const root = '/api/app/v1/my/managed-activities/{activityId}';
    expect(doc.paths[`${root}/outcome-confirmations`].post?.responses?.['201']).toBeDefined();
    expect(doc.paths[`${root}/outcome-corrections`].post?.responses?.['201']).toBeDefined();
    expect(
      doc.paths[`${root}/outcome-corrections/{outcomeRevisionId}/cancel`].post?.responses?.['200'],
    ).toBeDefined();
    expect(doc.paths[`${root}/outcome-confirmed`].get?.responses?.['200']).toBeDefined();
  });

  it('C4 ending workbench is a bounded safe summary, not an action authorization', () => {
    const schemas = doc.components?.schemas ?? {};
    const summary = schemas.AppActivityEndingWorkbenchDto as OpenApiSchema;
    expect(Object.keys(summary.properties ?? {}).sort()).toEqual(
      [
        'activityId',
        'activityStatusCode',
        'currentConfirmed',
        'metricRequirementCode',
        'metricSelectionRevision',
        'notices',
        'pendingDraft',
        'selectedMetricSetVersionId',
      ].sort(),
    );
    expect(summary.properties?.currentConfirmed.nullable).toBe(true);
    expect(summary.properties?.pendingDraft.nullable).toBe(true);
    expect(summary.properties?.selectedMetricSetVersionId.nullable).toBe(true);
    expect(summary.properties?.metricRequirementCode.enum).toEqual([
      'unconfigured',
      'not_required',
      'required',
    ]);
    const formal = schemas.AppActivityEndingConfirmedSummaryDto as OpenApiSchema;
    expect(Object.keys(formal.properties ?? {}).sort()).toEqual(
      ['id', 'revision', 'metricSetVersionId', 'confirmedAt', 'valueCount'].sort(),
    );
    const draft = schemas.AppActivityEndingDraftSummaryDto as OpenApiSchema;
    expect(Object.keys(draft.properties ?? {}).sort()).toEqual(
      ['id', 'revision', 'kind', 'baseConfirmedRevision'].sort(),
    );
    const notice = schemas.AppActivityEndingNoticeDto as OpenApiSchema;
    expect(notice.properties?.code.enum).toEqual([
      'metric_selection_unconfigured',
      'formal_outcome_missing',
      'initial_draft_pending',
      'correction_pending',
    ]);
    expect(
      doc.paths['/api/app/v1/my/managed-activities/{activityId}/ending-workbench'].get?.responses?.[
        '200'
      ],
    ).toBeDefined();
  });

  it('C5 report schemas expose only formal report fields with a bounded batch', () => {
    const schemas = doc.components?.schemas ?? {};
    const report = schemas.AppActivityOutcomeReportDto as OpenApiSchema;
    expect(Object.keys(report.properties ?? {}).sort()).toEqual(
      [
        'activityId',
        'activityStatusCode',
        'metricRequirementCode',
        'metricSelectionRevision',
        'formalStatus',
        'currentConfirmed',
      ].sort(),
    );
    expect(report.properties?.formalStatus.enum).toEqual(['confirmed', 'not_confirmed']);
    expect(report.properties?.currentConfirmed).toMatchObject({
      oneOf: [
        { $ref: '#/components/schemas/AppActivityOutcomeReportConfirmedDto' },
        { type: 'object', nullable: true, enum: [null] },
      ],
    });
    const detail = schemas.AppActivityOutcomeReportDetailDto as OpenApiSchema;
    expect(detail.properties?.actions).toMatchObject({
      $ref: '#/components/schemas/AppActivityOutcomeReportActionsDto',
    });
    expect(detail.required ?? []).not.toContain('actions');
    const actions = schemas.AppActivityOutcomeReportActionsDto as OpenApiSchema;
    expect(actions.properties).toMatchObject({
      canCorrect: { type: 'boolean' },
      canConfirm: { type: 'boolean' },
    });
    expect(Object.keys(actions.properties ?? {}).sort()).toEqual(['canConfirm', 'canCorrect']);
    const metric = schemas.AppActivityOutcomeReportMetricDto as OpenApiSchema;
    expect(Object.keys(metric.properties ?? {}).sort()).toEqual(
      [
        'valueRevisionId',
        'metricDefinitionId',
        'definitionHash',
        'definition',
        'value',
        'sourceCode',
      ].sort(),
    );
    expect(metric.properties?.sourceCode.enum).toEqual(['manual', 'system']);
    const batch = schemas.AppActivityOutcomeReportBatchDto as OpenApiSchema;
    expect(Object.keys(batch.properties ?? {})).toEqual(['items']);
    expect(batch.properties?.items).toMatchObject({ maxItems: 20 });
    const input = schemas.AppActivityOutcomeReportQueryDto as OpenApiSchema;
    expect(Object.keys(input.properties ?? {})).toEqual(['activityIds']);
    expect(input.properties?.activityIds).toMatchObject({
      minItems: 1,
      maxItems: 20,
      uniqueItems: true,
    });
    const operation = doc.paths['/api/app/v1/my/managed-activities/outcome-reports/query'].post;
    expect(operation?.responses?.['200']).toBeDefined();
    expect(operation?.responses?.['201']).toBeUndefined();
  });

  it('D4 八个入口及 D5 对账、D6 账本、D7-1 更正查询仅属 Human App，三个显式写命令返回 200', () => {
    const prefix = '/api/app/v1/my/managed-activities/{activityId}/time-settlement';
    const routes = [
      [prefix, 'get'],
      [prefix + '/sources', 'get'],
      [prefix + '/allocations/{allocationRevisionId}', 'get'],
      [prefix + '/revisions/{timeRevisionId}/buckets', 'get'],
      [prefix + '/revisions/{timeRevisionId}/sources', 'get'],
      [prefix + '/revisions/{timeRevisionId}/shadow', 'get'],
      [prefix + '/revisions/{timeRevisionId}/ledger', 'get'],
      [prefix + '/versions/{settlementVersionId}/correction-ledger', 'get'],
      [prefix + '/allocations', 'post'],
      [prefix + '/prepare', 'post'],
      [prefix + '/submit', 'post'],
    ] as const;
    expect(
      Object.keys(doc.paths)
        .filter((path) => path.includes('/time-settlement'))
        .sort(),
    ).toEqual(routes.map(([path]) => path).sort());
    for (const [path, method] of routes) {
      const operation = doc.paths[path][method];
      expect(operation?.tags).toEqual(['Mobile - Managed Activity Time Settlement']);
      expect(operation?.security).toEqual([{ bearer: [] }]);
      expect(operation?.responses?.['200']).toBeDefined();
      expect(operation?.responses?.['201']).toBeUndefined();
      expect(operation?.responses?.['401']).toBeDefined();
      expect(operation?.responses?.['403']).toBeDefined();
      if (method === 'post') expect(operation?.responses?.['503']).toBeDefined();
    }
  });

  it('D7-2 Human 事实更正严格保留提交、审核、准备、提交四个独立边界', () => {
    const prefix = '/api/app/v1/my/managed-activities/{activityId}/time-corrections';
    const routes = [
      [prefix, 'post', '201'],
      [prefix, 'get', '200'],
      [prefix + '/segment-sources', 'get', '200'],
      [prefix + '/{requestId}', 'get', '200'],
      [prefix + '/{requestId}/review', 'post', '200'],
      [prefix + '/{requestId}/resubmit', 'post', '201'],
      [prefix + '/{requestId}/prepare', 'post', '200'],
      [prefix + '/{requestId}/commit', 'post', '200'],
      ['/api/app/v1/my/managed-activities/{activityId}/time-correction-jobs', 'get', '200'],
      [prefix + '/{requestId}/commit-jobs', 'post', '201'],
      [prefix + '/{requestId}/commit-jobs/{jobId}', 'get', '200'],
      [prefix + '/{requestId}/commit-jobs/{jobId}/retry', 'post', '200'],
    ] as const;
    expect(
      Object.keys(doc.paths)
        .filter((path) => path.startsWith(prefix) || path.endsWith('/time-correction-jobs'))
        .sort(),
    ).toEqual([...new Set(routes.map(([path]) => path))].sort());
    for (const [path, method, success] of routes) {
      const operation = doc.paths[path][method];
      expect(operation?.tags).toEqual(['Mobile - Managed Activity Fact Corrections']);
      expect(operation?.security).toEqual([{ bearer: [] }]);
      expect(operation?.responses?.[success]).toBeDefined();
      expect(operation?.responses?.['401']).toBeDefined();
      expect(operation?.responses?.['403']).toBeDefined();
      if (method === 'post') expect(operation?.responses?.['503']).toBeDefined();
    }

    const schemas = doc.components?.schemas ?? {};
    const source = schemas.AppActivityTimeCorrectionSourceDto as OpenApiSchema;
    expect(source.required).toEqual([
      'baseSettlementVersionId',
      'segmentKey',
      'checkInAt',
      'checkOutAt',
      'allocation',
    ]);
    const submit = schemas.AppSubmitActivityTimeCorrectionDto as OpenApiSchema;
    expect(Object.keys(submit.properties ?? {}).sort()).toEqual([
      'attachmentIds',
      'operationKey',
      'participationIdentityId',
      'reason',
      'requestTypeCode',
      'requestedChangeJson',
    ]);
    expect(submit.required).toEqual([
      'participationIdentityId',
      'requestTypeCode',
      'requestedChangeJson',
      'reason',
      'operationKey',
    ]);
    for (const forbidden of ['actorUserId', 'requestHash', 'trusted', 'calculatedSeconds']) {
      expect(submit.properties).not.toHaveProperty(forbidden);
    }

    const prepare = schemas.AppPrepareActivityTimeCorrectionDto as OpenApiSchema;
    expect(Object.keys(prepare.properties ?? {}).sort()).toEqual([
      'expectedBaseSettlementVersionId',
      'operationKey',
    ]);
    const commit = schemas.AppCommitActivityTimeCorrectionDto as OpenApiSchema;
    expect(Object.keys(commit.properties ?? {}).sort()).toEqual([
      'correctionApplicationId',
      'expectedBaseSettlementVersionId',
      'operationKey',
      'postingBatchId',
    ]);
    const detail = schemas.AppActivityTimeCorrectionDetailDto as OpenApiSchema;
    expect(detail.properties?.evidenceStatusCode.enum).toEqual(['not_frozen', 'frozen']);
    expect(detail.properties?.sourceProofHash).toEqual({
      type: 'object',
      pattern: '^[0-9a-f]{64}$',
      nullable: true,
    });
    for (const forbidden of ['actorUserId', 'preparedByUserId', 'signedUrl']) {
      expect(detail.properties).not.toHaveProperty(forbidden);
    }
    const result = schemas.AppActivityTimeCorrectionCommitResultDto as OpenApiSchema;
    expect(result.required).toEqual([
      'requestId',
      'applicationId',
      'postingBatchId',
      'settlementVersionId',
      'settlementVersion',
      'correctionStatus',
      'applicationStatus',
      'replayed',
    ]);
    expect(result.properties?.correctionStatus.enum).toEqual(['applied']);
    expect(result.properties?.applicationStatus.enum).toEqual(['committed']);
  });

  it('D4 自动未知保持 nullable，原始毫秒是十进制字符串，分页不泄露理由', () => {
    const schemas = doc.components?.schemas ?? {};
    const bucket = schemas.AppTimeSettlementBucketDto as OpenApiSchema;
    expect(bucket.properties?.categoryCode.enum).toEqual([
      'volunteer_service',
      'training',
      'organization',
      'non_creditable',
    ]);
    expect(bucket.properties?.calculatedSeconds).toMatchObject({ type: 'number', nullable: true });
    expect(bucket.properties?.emptyReasonCode).toMatchObject({
      nullable: true,
      enum: ['no_valid_segment'],
    });
    for (const name of ['AppTimeSettlementBucketDto', 'AppTimeSettlementBucketSourceDto']) {
      const schema = schemas[name] as OpenApiSchema;
      expect(schema.properties?.rawCalculatedMilliseconds).toEqual({
        type: 'string',
        nullable: true,
        pattern: '^[0-9]+$',
      });
      expect(schema.properties?.rawRecognizedMilliseconds).toEqual({
        type: 'string',
        pattern: '^[0-9]+$',
      });
    }
    for (const name of [
      'AppTimeSettlementSourceDto',
      'AppTimeSettlementBucketDto',
      'AppTimeSettlementBucketSourceDto',
      'AppTimeSettlementWorkbenchDto',
    ]) {
      const schema = schemas[name] as OpenApiSchema;
      for (const field of [
        'manualReason',
        'adjustmentReason',
        'phone',
        'idCard',
        'signedUrl',
        'createdByUserId',
        'actorUserId',
      ]) {
        expect(schema.properties).not.toHaveProperty(field);
      }
    }
    const detail = schemas.AppTimeSettlementAllocationDetailDto as OpenApiSchema;
    expect(detail.properties?.manualReason).toEqual({ type: 'string', nullable: true });
    expect(detail.properties?.slices).toMatchObject({ maxItems: 500 });
    expect(detail.properties?.evidence).toMatchObject({ maxItems: 500 });
    expect((schemas.AppTimeSettlementEvidenceDto as OpenApiSchema).properties).toEqual({
      attachmentId: { type: 'string' },
      ordinal: { type: 'number' },
    });
  });

  it('D4 人工输入只接收区间，不接收计算秒数；收据字段为安全闭集', () => {
    const schemas = doc.components?.schemas ?? {};
    const inputSlice = schemas.AppTimeSettlementManualSliceDto as OpenApiSchema;
    expect(Object.keys(inputSlice.properties ?? {}).sort()).toEqual([
      'categoryCode',
      'endAt',
      'startAt',
    ]);
    const outputSlice = schemas.AppTimeSettlementSliceDto as OpenApiSchema;
    expect(Object.keys(outputSlice.properties ?? {}).sort()).toEqual([
      'categoryCode',
      'endAt',
      'intervalKindCode',
      'startAt',
    ]);
    const recognize = schemas.AppRecognizeTimeSettlementDto as OpenApiSchema;
    expect(recognize.properties?.slices).toMatchObject({
      items: { $ref: '#/components/schemas/AppTimeSettlementManualSliceDto' },
      minItems: 1,
      maxItems: 500,
    });
    expect(recognize.properties?.evidenceAttachmentIds).toMatchObject({ maxItems: 500 });
    expect(recognize.properties?.manualReason).toMatchObject({ minLength: 1, maxLength: 1024 });
    expect(
      Object.keys((schemas.AppPrepareTimeSettlementDto as OpenApiSchema).properties ?? {}).sort(),
    ).toEqual([
      'expectedDraftVersion',
      'expectedEvidenceSealId',
      'expectedTimeRevision',
      'operationKey',
    ]);
    expect(
      Object.keys((schemas.AppSubmitTimeSettlementDto as OpenApiSchema).properties ?? {}).sort(),
    ).toEqual([
      'expectedBucketContentHash',
      'expectedDraftVersion',
      'expectedEvidenceSealId',
      'operationKey',
      'timeRevisionId',
    ]);
    expect(
      Object.keys((schemas.AppTimeSettlementResultDto as OpenApiSchema).properties ?? {}).sort(),
    ).toEqual([
      'activityId',
      'bucketContentHash',
      'bucketCount',
      'contentHash',
      'createdAt',
      'kindCode',
      'revision',
      'schemaVersion',
      'settlementRunId',
      'settlementVersion',
      'settlementVersionId',
      'sourceCount',
      'timeRevisionId',
    ]);
    expect(
      Object.keys(
        (schemas.AppTimeSettlementAllocationResultDto as OpenApiSchema).properties ?? {},
      ).sort(),
    ).toEqual([
      'activityId',
      'allocationHash',
      'allocationRevisionId',
      'createdAt',
      'evidenceCount',
      'recognitionModeCode',
      'revision',
      'schemaVersion',
      'sliceCount',
      'sourceSegmentId',
      'sourceSegmentRevision',
    ]);
  });

  it('D5 报告严格区分未知与零，完整摘要和分页同在只读响应内', () => {
    const schemas = doc.components?.schemas ?? {};
    const row = schemas.AppTimeShadowItemDto as OpenApiSchema;
    expect(row.properties?.status.enum).toEqual(['matched', 'different', 'not_comparable']);
    for (const key of [
      'legacyCalculatedSeconds',
      'legacyRecognizedSeconds',
      'calculatedDifferenceSeconds',
      'recognizedDifferenceSeconds',
    ]) {
      expect(row.properties?.[key]).toMatchObject({ type: 'number', nullable: true });
    }
    expect(Object.keys(row.properties ?? {}).sort()).toEqual(
      [
        'participationIdentityId',
        'status',
        'reasons',
        'legacyCalculatedSeconds',
        'legacyRecognizedSeconds',
        'calculatedDifferenceSeconds',
        'recognizedDifferenceSeconds',
        'categories',
      ].sort(),
    );
    const report = schemas.AppTimeShadowReportDto as OpenApiSchema;
    expect(report.properties?.resultPage).toBeDefined();
    expect(report.properties?.summary).toBeDefined();
    expect(report.properties?.inputFingerprint).toMatchObject({ type: 'string' });
    const page = schemas.AppTimeShadowPageDto as OpenApiSchema;
    expect(Object.keys(page.properties ?? {}).sort()).toEqual([
      'items',
      'page',
      'pageSize',
      'total',
    ]);
  });

  it('referenced policies remain a review-bound read without catalogue query parameters', () => {
    const operation =
      doc.paths['/api/admin/v1/activity-publish-reviews/{id}/referenced-policies']?.get;
    expect(operation).toBeDefined();
    expect(operation?.security).toEqual([{ bearer: [] }]);
    expect(operation?.parameters).toEqual([
      expect.objectContaining({ in: 'path', name: 'id', required: true }),
    ]);
    expect(operation?.requestBody).toBeUndefined();
    expect(
      operation?.responses?.['200']?.content?.['application/json']?.schema?.properties?.data,
    ).toEqual({ $ref: '#/components/schemas/ActivityPublishReviewReferencedPoliciesResponseDto' });
    expect(documented4xxCodes(operation).sort((a, b) => a - b)).toEqual(
      [
        BizCode.BAD_REQUEST.code,
        BizCode.UNAUTHORIZED.code,
        BizCode.RBAC_FORBIDDEN.code,
        BizCode.ACTIVITY_PUBLISH_REVIEW_NOT_FOUND.code,
        BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID.code,
      ].sort((a, b) => a - b),
    );
  });

  it('referenced-policy DTOs bind complete typed immutable definitions to the frozen review', () => {
    const schemas = doc.components?.schemas ?? {};
    const response = schemas.ActivityPublishReviewReferencedPoliciesResponseDto as OpenApiSchema;
    const responseFields = [
      'activityId',
      'contributionPolicies',
      'reviewId',
      'snapshotHash',
      'snapshotSchemaVersion',
      'timePolicies',
    ];
    expect(Object.keys(response.properties ?? {}).sort()).toEqual(responseFields);
    expect(response.required?.slice().sort()).toEqual(responseFields);
    expect(response.properties?.snapshotHash).toMatchObject({
      type: 'string',
      pattern: '^[0-9a-f]{64}$',
    });
    for (const [field, schemaName, definitionName] of [
      ['timePolicies', 'ActivityPublishReviewReferencedTimePolicyDto', 'TimePolicyDefinitionDto'],
      [
        'contributionPolicies',
        'ActivityPublishReviewReferencedContributionPolicyDto',
        'ContributionPolicyDefinitionDto',
      ],
    ] as const) {
      expect(response.properties?.[field]).toMatchObject({
        type: 'array',
        items: { $ref: `#/components/schemas/${schemaName}` },
      });
      const version = schemas[schemaName] as OpenApiSchema;
      const versionFields = [
        'definition',
        'definitionHash',
        'effectiveFrom',
        'effectiveUntil',
        'evaluatorVersion',
        'policyId',
        'schemaVersion',
        'version',
        'versionId',
      ];
      expect(Object.keys(version.properties ?? {}).sort()).toEqual(versionFields);
      expect(version.required?.slice().sort()).toEqual(versionFields);
      expect(version.properties?.definition?.allOf).toEqual([
        { $ref: `#/components/schemas/${definitionName}` },
      ]);
      expect(schemas[definitionName]).toBeDefined();
      expect(version.properties?.definitionHash).toMatchObject({
        type: 'string',
        pattern: '^[0-9a-f]{64}$',
      });
      expect(version.properties?.schemaVersion?.enum).toEqual([1]);
      expect(version.properties?.evaluatorVersion?.enum).toEqual([1]);
      expect(version.properties?.effectiveUntil).toMatchObject({ type: 'string', nullable: true });
    }
  });

  it('AppMe 个人资料的可空字符串仍声明为字符串', () => {
    const me = (doc.components?.schemas?.AppMeResponseDto as OpenApiSchema | undefined)?.properties;
    for (const field of [
      'email',
      'nickname',
      'memberId',
      'memberNo',
      'realName',
      'memberLabel',
      'gradeCode',
    ]) {
      expect(me?.[field]).toMatchObject({ type: 'string', nullable: true });
    }
  });

  it('paths 段快照(锁定每个 operation 的响应结构)', () => {
    // 仅快照 paths,排除 info.version(随发布递增,不视作 schema 漂移)。
    expect(doc.paths).toMatchSnapshot();
  });

  it('components.schemas 段快照(锁定 DTO 字段集合与类型)', () => {
    expect(doc.components?.schemas).toMatchSnapshot();
  });

  // Route B 终态验收基线(沿 docs/api-surface-migration-plan.md §3.4):迁移完成后,
  // OpenAPI 全部路由**只允许**落 canonical 前缀;零 v2 / 零裸 auth·health·users / 零 legacy。
  // 任何新增端点必须落 admin/v1 · app/v1 · auth/v1 · system/v1 · open/v1 · integration/v1 之一。
  //
  // 招新一期(招新前段)T3(2026-06-18):open/v1 **首用**——api-surface-policy §0「预留→首用」
  //   解锁。open/v1 = 无账号公开报名 surface(小程序自助;@Public 跳过 JwtAuthGuard);
  //   第 5 canonical 前缀。后续公开端点(无账号)统一落 open/v1,不再裸前缀。
  const CANONICAL_PREFIXES = [
    '/api/admin/v1/',
    '/api/app/v1/',
    '/api/auth/v1/',
    '/api/system/v1/',
    '/api/open/v1/',
    '/api/integration/v1/',
  ];

  it('终态:全部路由仅落 6 canonical 前缀(含 integration/v1;零 v2 / 零 legacy)', () => {
    const offenders = Object.keys(doc.paths).filter(
      (p) => !CANONICAL_PREFIXES.some((c) => p.startsWith(c)),
    );
    expect(offenders).toEqual([]);
  });
});
