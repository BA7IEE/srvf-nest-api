# 活动责任闭环本地验收与前端联调说明

> **本文件只用于专用本地联调数据库，不得复制命令操作正式环境。**
>
> 三仓首发已上线。本文仅说明隔离环境的验收步骤。前端手工联调只使用按
> [`activity-responsibility-workflow-local-bootstrap.md`](activity-responsibility-workflow-local-bootstrap.md)
> 建立的 `app_local_frontend` / `app_local_frontend_<suffix>` 专用可销毁数据库；自动测试继续只用自动派生的
> `app_test_*`、CI 临时测试库或 Docker Smoke 临时库。它不是正式上线、部署或切换指令。

## 1. 现在能做什么

先核对专用联调环境的活动责任开关和 `ACTIVITY_V11_WORKFLOW_ENABLED`。场次写入和结算需要对应工作流已获准启用。只准备测试账号不会自动满足这些条件，开关关闭时不能改走旧考勤入口。

验收范围包括发起与发布、报名、现场打卡、委托和移交、结算审核、入账、关账与完结。旧考勤单及负责人声明入口已退役，现行读写见[场次考勤](../reference/attendance-authz-wecom.md)。

验收普通活动的最终状态时，分别核对以下结果。

- 结算版本已批准，关联账本批次为 `committed`。
- 结算工作台的 `run.currentClosureRevision` 有值，管理详情返回 `closure.status='closed'` 和 `closure.nextAction=null`。
- 活动状态为 `completed`。完结和关账分别验证，不用其中一项推断另一项。

## 2. 本地测试账号

固定 17 个用户名、组织、等级、预置授权和可见性矩阵以
[`activity-responsibility-workflow-local-bootstrap.md §6`](activity-responsibility-workflow-local-bootstrap.md#6-固定账号矩阵)
为唯一准备清单。所有账号都只使用明显的 `local_fe_` / `LOCAL-FE-` 占位数据，不使用真实姓名、手机号、证件号、真实
`memberNo` 或真实组织关系；密码只从调用者提供的 `LOCAL_FRONTEND_FIXTURE_PASSWORD` 读取，任何文档、清单和日志都不记录密码。

A–I 会使用以下职责账号：

- `local_fe_owner`：普通正式队员、主流程发起人和发布后的初始 owner；
- `local_fe_publish_reviewer`：组织 A 的显式发布审核员，也单独验证本人活动直发；
- `local_fe_registration_collab` / `local_fe_attendance_collab`：发布后由 owner 通过业务接口委托；
- `local_fe_first_a` / `local_fe_first_b` 用于组织 A 的结算一审。
- `local_fe_final_a` / `local_fe_final_b` 用于组织 A 的结算终审。
- `local_fe_new_owner`：负责人移交目标；
- `local_fe_participant_a` / `local_fe_participant_b` 用于报名、场次打卡和入账后对账。
- `local_fe_unrelated_admin`：只有正常 `biz-admin`，没有 test-only legacy activity role；
- `local_fe_cross_org`：本人属于组织 A，只对组织 B 持有精确跨组织发起授权；
- `local_fe_org_b_owner`：组织 B 的正式队员和发布审核员，用于建立“组织 B 中别人负责”的活动；
- `local_fe_volunteer` / `local_fe_reserve` / `local_fe_no_grade`：三个发起准入负例。

本地验收用有明确范围的 RoleBinding 验证发布审核和结算一审、终审。提交人、一审人、终审人须为三个不同账号，SUPER_ADMIN 也受人员隔离约束。

开始 A–I 前的 fixture verify 还会拒绝 fixture Member 的 active 职务、分管关系，以及关联职务的 active
`POSITION_ASSIGNMENT` RoleBinding；这些来源为零，才能证明 reviewer、owner 和跨组织能力没有被动态授权掩盖。

## 3. 前端的五个入口

| 用户要做的事 | 前端入口 | 后端数据源 |
|---|---|---|
| 看我参加过或报名的活动 | 我参与的活动 | `GET /api/app/v1/my/activities` |
| 看我发起、主责或协办的活动 | 我发起或负责的活动 | `GET /api/app/v1/my/managed-activities` |
| 审核活动发布 | 待发布审核 | `GET /api/admin/v1/activity-publish-reviews?status=pending` |
| 审核结算版本 | 待一审 | `GET /api/admin/v1/attendance-settlements?reviewStage=first` |
| 终审结算版本 | 待终审 | `GET /api/admin/v1/attendance-settlements?reviewStage=final` |

后三项是 Admin 审批面，不要塞进 App 的“我参与的活动”。能看到列表也不等于能操作某条资源。

## 4. 从创建到闭环怎么验

### 开始前：为主流程安排真实短时间窗

本流程不直接改数据库时间，也不通过 Prisma 伪造签到、owner、审核记录或业务状态。创建主流程活动时：

1. `startAt` 预留足够时间完成发布和两名参与者报名，例如从当前时间起 20～30 分钟后开始；
2. `endAt` 使用当天可实际等待结束的短时间窗；
3. `registrationDeadline` 早于 `endAt`，但要给前端操作保留足够时间；
4. `locationLongitude` / `locationLatitude` 填前端测试设备可实际到达的位置；
5. 为参加者安排有效场次和岗位，按该场次的打卡时间窗、位置和二维码要求完成签到、签退。
6. 等待活动自然结束并满足签退宽限期后再封场。若时间安排失误，重建一场本地活动，不得用 SQL、Prisma Studio 或手改系统时钟跳状态。

建议分别建立三场本地活动：A + C–I 共用的“普通送审主流程”、B 的“审核员本人直发”、H 的“跨组织授权边界”。不要把三类互斥角色关系硬塞进同一场活动。

### A. 普通正式队员发起并送审

1. `local_fe_owner` 登录 App。只有 `gradeCode ∈ level-1..level-7`、ACTIVE 且有 ACTIVE User 的正式队员才显示“发起活动”。
2. 先读 `GET /api/app/v1/my/managed-activities/organization-options`。组织选择器只使用返回项。
3. `POST /api/app/v1/my/managed-activities` 建草稿，再用 `PATCH` 编辑活动，用 `/positions` 子资源新增和编辑岗位。
4. 普通发起人显示“提交发布审核”，调用 `POST .../:activityId/submit-publish-review`。状态仍是 `draft`，公开活动详情不可见。
5. `local_fe_publish_reviewer` 在待发布审核列表打开申请并调用 `POST /api/admin/v1/activity-publish-reviews/:id/approve`。
6. 成功后活动为 `published`，发起人成为唯一 active owner，并生成 `activity-owner@ACTIVITY` RoleBinding；审核员不是 owner。

不应出现：普通发起人的“直接发布”、审核员的 owner 管理按钮、待审活动的公开报名入口。

### B. 有审核资格的发起人直接发布

`local_fe_publish_reviewer` 另建一场组织 A 活动。当发起人对活动所属组织有有效
`activity-publish-reviewer` grant 时，详情的 `publishReview.canDirectPublish` 才能驱动“直接发布”。调用
`POST .../:activityId/direct-publish` 后仍会生成完整 `ActivityPublishReview`，其中：

- `directPublish=true`；
- `submittedByUserId === reviewedByUserId`；
- 发起人仍是唯一 owner；
- 审计保留直发动作。

不要用“是管理员”“是队长”或 `publishedBy` 判断是否显示按钮。

### C. 报名审核责任

1. 两名参与者按[队员端交接](../handoff/miniapp.md)提交场次报名，使用响应中的真实状态。选择先到先得时，成功分配的报名可直接通过，满员时进入候补。
2. 用 `GET /api/app/v1/my/managed-activities/:activityId/registrations` 核对报名和分配结果。需要审核的记录按其当前状态和授权操作，不预设每条都是 pending。
3. `local_fe_unrelated_admin` 即使有通用管理角色也应收到 `30100`。
4. owner 通过真实协办接口把 `local_fe_registration_collab` 添加为
   `canManageRegistrations=true, canManageAttendance=false` 的协办人。
5. `local_fe_registration_collab` 可以管理报名，但访问考勤管理接口应收到 `30100`。

### D. 临时委托考勤

1. owner 通过真实协办接口把 `local_fe_attendance_collab` 添加为
   `canManageRegistrations=false, canManageAttendance=true` 的协办人。
2. 两名参与者分别调用 `POST /api/app/v1/activities/:activityId/sessions/:sessionId/punches/check-in` 和同路径的 `check-out`。位置从设备获取，不伪造坐标。
3. 考勤协办人从管理活动的 `onsite/sessions` 和 `sessions/:sessionId/attendance-roster` 核对到场与服务时段。只有报名管理职责的协办人不能代办考勤。
4. 由负责人在满足封场条件后调用 `POST .../:activityId/evidence-seals`。有缺口时核查打卡、待复核事件和人员范围，再重试。

### E. 生成草稿、送审和独立审核

1. 以下 App 路径均相对 `/api/app/v1/my/managed-activities/:activityId`。负责人或有权限的考勤协办人调用 `POST settlement/generate`。若返回 `outcome=job`，用返回的任务 ID 查询进度，成功后刷新 `GET settlement`。
2. 从工作台核对封场、缺口与草稿版本。按需要校对明细和分类时长，用 `POST settlement/submit` 提交，带上操作键、草稿版本、封场 ID 和确认信息。
3. 后台从 §3 对应列表进入 `GET /api/admin/v1/attendance-settlements/:id/review-detail`，这里的 ID 是结算版本 ID。每次操作先读取当前详情，按契约提交封场与版本信息、内容摘要和操作键。
4. 独立一审员调用 `POST .../:id/first-approve`。一审后版本仍为 `submitted`，流程进入待终审。另一名终审员刷新详情后调用 `POST .../:id/final-approve`。
5. 用 `GET .../:id/posting-batch` 核对账本批次。版本 `approved` 只证明审核通过，批次 `committed` 后再核对已入账结果。

### F. 退回与重提

在独立轮次分别验证一审和终审退回。审核员对对应版本调用 `POST .../:id/first-return` 或 `final-return`，填写 `note`。核对原版本为 `returned`，工作台可重新处理草稿。

修改后，提交人携带当前草稿版本和封场信息，调用 App 的 `POST settlement/versions/:versionId/resubmit`。核对新版本重新进入一审，原版本及其审核记录保留。按新版本重新验证人员隔离。

### G. 负责人移交

`local_fe_owner` 把负责人移交给 `local_fe_new_owner`，调用 `POST .../:activityId/transfer-owner`：

- `initiatorMemberId` 永远保留原发起人；
- 旧 owner assignment 和它的 `activity-owner` binding 结束；
- 新 owner 获得新的 assignment 和 binding；
- `retainPreviousOwnerAsCollaborator=true` 时，旧 owner 转为同时管理报名和考勤的协办人；
- 历史 assignment、binding 和 transfer audit 不删除。

移交后刷新双方的管理详情。只有新负责人可以行使负责人专属权限，旧负责人若保留协办身份，仍按协办范围判权。

### H. 跨组织发起

- `local_fe_owner` 的 organization-options 只能包含组织 A，不能包含组织 B；
- `local_fe_unrelated_admin` 的 organization-options 同样只能包含组织 A、不能包含组织 B，且不得出现
  `source='cross-org-grant'`；
- `local_fe_cross_org` 属于组织 A，但 organization-options 还应包含组织 B，且该项
  `source='cross-org-grant'`；
- `local_fe_cross_org` 可在组织 B 建草稿；
- `local_fe_org_b_owner` 在组织 B 建立并发布另一场属于自己的活动；
- `local_fe_cross_org` 不能管理 `local_fe_org_b_owner` 的报名、考勤、移交或完结，越权动作返回
  `30100`；
- `ORGANIZATION` 精确授权：可在该组织发起；
- `ORGANIZATION_TREE`：可覆盖授权树下级；
- `GLOBAL` 也不能绕过停用组织或根组织禁令；
- `activity.create.cross-org` 只允许创建草稿。它不授予目标组织中别人活动的报名管理、考勤管理、移交或完结权限。

### I. 最终闭环

1. 等待真实结束时间和签退宽限期，不直接修改数据库时间、审核状态或关账字段。核对封场、送审和入账已完成。
2. 新负责人读取 `GET /api/app/v1/my/managed-activities/:activityId/settlement` 后调用 `POST .../:activityId/settlement/close`，传 `operationKey`、`expectedSettlementVersionId`、`expectedPostingBatchId`。如返回 `blocked`，展示缺口并处理后再核对。
3. 若关账后活动仍为 `published`，由当前负责人按[手机端完结活动](../handoff/miniapp.md#手机端完结活动)调用 `POST .../:activityId/complete`。
4. 重新读取管理详情、结算工作台与本人参与汇总，按 §1 核对结果。

## 5. 按钮显示规则

| 按钮 | 显示依据 | 不应仅依据 |
|---|---|---|
| 发起活动 | `/me/capabilities.activities.canInitiateActivity` + `organization-options` 非空 | ADMIN、队长头衔 |
| 直接发布 | 详情 `publishReview.canDirectPublish=true` 且活动状态允许 | `publishedBy`、页面可见 |
| 提交发布审核 | 本人是 initiator、活动为可提交 draft、无 pending review | capability 单独为 true |
| 管理报名 | `myResponsibility.canManageRegistrations=true` + 报名状态允许 | 通用管理员 |
| 管理考勤 | `myResponsibility.canManageAttendance=true`、场次状态和操作条件 | 管理报名能力 |
| 一审 / 终审 | 结算版本、当前审核阶段、授权范围与人员隔离 | 能看结算页或具备管理员身份 |
| 修改 / 重提 | 有对应权限、原版本为 `returned`、当前草稿允许处理 | 任意管理员身份 |
| 关账 / 完结 | 当前负责人、对应权限及工作台实际状态，分别判断 | 发起人、旧负责人、`publishedBy` |

`GET /api/app/v1/me/capabilities` 是产品入口提示，不是某一活动的最终授权证明。按钮还必须结合 resource-specific responsibility 和状态；服务端每次请求的判定才是最终结果。

fixture HTTP verify 会按当前 OpenAPI 精确校验 `/me/capabilities` 和 `organization-options` 的固定字段，并继续扫描
L3 黑名单。unknown 字段、unrelated admin 获得任何活动责任 capability、普通/负向等级账号获得审核 capability，或组织 B
负责人同时获得结算一审/终审能力，都会使 verify 失败。

## 6. 常见错误码与排查

| BizCode | HTTP | 大白话与本地排查 |
|---:|---:|---|
| `20019` | 403 | 当前队员不是可发起活动的正式级别。核对 `gradeCode`；`volunteer`、`reserve`、`null` 都是预期负例，不要给它们补权限绕过 |
| `20020` | 403 | 没有在目标组织发起活动的资格。先刷新 `organization-options`；本组织项应来自 `membership`，跨组织项应来自精确 `cross-org-grant`，前端不得提交 options 之外的组织 |
| `20021` | 400 | 发布审核退回时缺少原因 |
| `20022` | 409 | 发布审核快照无效，或已发布普通变更试图迁移组织 |
| `20030` | 409 | 活动当前状态不允许这个动作 |
| `20032` | 409 | 已有待处理发布审核，不能重复提交或直接改 |
| `20037` | 409 | 已发布活动不能直接改，要提交变更审核 |
| `20062` / `20063` | 409 | 提交人不能一审或终审自己提交的结算版本 |
| `20064` | 409 | 一审人不能终审同一结算版本 |
| `30100` | 403 | 核对当前活动责任、审核范围及操作权限。不能用通用角色补权掩盖问题 |

前端按 `HTTP status + BizCode` 处理，不要只比对 message 文案。

## 7. 主要接口

- App 发起与管理：`/api/app/v1/my/managed-activities`
- App 岗位：`/api/app/v1/my/managed-activities/:activityId/positions`
- App 责任：`responsibilities`、`collaborators`、`transfer-owner`
- App 报名管理：`/:activityId/registrations`
- App 场次考勤和结算见上文 D 至 I。查看报名历史用 `GET /api/app/v1/my/registrations`。
- Admin 发布审核用 `/api/admin/v1/activity-publish-reviews`，结算审核用 `/api/admin/v1/attendance-settlements`。
- 后台完结活动用 `POST /api/admin/v1/activities/:id/complete`。本人参与汇总用 `GET /api/app/v1/my/participation-summary`。

字段和响应形状以同一提交的 `docs/handoff/openapi.json`、contract snapshot 和实际 `/api/docs-json` 为准。

## 8. 现有测试

| 核对范围 | 相关用例 |
|---|---|
| 发起、发布、管理范围与移交 | [本地流程](../../test/e2e/activity-workflow-local-acceptance.e2e-spec.ts)、[管理活动](../../test/e2e/app-managed-activities.e2e-spec.ts) |
| 报名与考勤职责 | [报名](../../test/e2e/app-managed-activity-registrations.e2e-spec.ts)、[考勤](../../test/e2e/app-managed-activity-attendances.e2e-spec.ts) |
| 结算、人员隔离与关账 | [工作台](../../test/e2e/activity-batch2-9a-settlement-workbench.e2e-spec.ts)、[审核](../../test/e2e/activity-settlement-review.e2e-spec.ts)、[关账](../../test/e2e/activity-settlement-closure.e2e-spec.ts) |

## 9. 本地执行与清理

前端手工联调必须先完整执行
[`activity-responsibility-workflow-local-bootstrap.md`](activity-responsibility-workflow-local-bootstrap.md)；
其中的数据库名、显式确认值、setup、verify、print、启动与重建步骤是一条完整链，不能只复制中间一条命令。

下面的命令仅供后端开发者回归自动聚合 E2E，不会创建可供前端长期登录的 17 个稳定账号，也不能替代 bootstrap：

```bash
pnpm test:e2e -- test/e2e/activity-workflow-local-acceptance.e2e-spec.ts --runInBand
```

自动测试框架会从 worktree 名派生 `app_test_*` 数据库并由 `resetDb` 清空重建；前端手工联调则只使用经硬校验的
`app_local_frontend*`。两者不得互换，任何清理思路都不得用于日常开发库或正式环境。

## 10. 前端问题反馈模板

开始 A–I 前先跑 fixture verify。若问题发生在已经创建活动/责任/审核记录之后，保留现场，**不要**重跑只接受初始空业务态的
verify，也不要先 cleanup；先按下列模板采集最小复现证据，完成取证后再重建并 verify。严禁把 access token、refresh
token、密码、`DATABASE_URL`、数据库确认值或其他 secret 贴进 issue。

```markdown
### 活动责任闭环本地联调问题

- 页面：
- 当前账号职责（只写职责，不贴 token）：
- 请求方法和路径：
- 请求 body（已移除 secret）：
- HTTP status：
- BizCode：
- 响应 data（已移除 secret / L3 字段）：
- activity.statusCode：
- publishReview.status：
- myResponsibility：
- 结算版本、审核阶段和账本批次状态：
- closure.status：
- 预期行为：
- 实际行为：
- 可重复步骤：
- 是否每次必现：
```

## 11. 联调反馈分类

按下列情况区分联调反馈。

1. 后端已有，只是前端未使用；
2. 契约漏写；
3. 可重复复现的后端 Bug；
4. 新业务需求。

联调修复 PR 可以处理第 2、3 类，以及明确复现的权限、状态机、性能或安全问题。第 4 类必须回到产品确认，不能直接修改
业务角色、审核层级、活动主状态、谁发起谁负责、临时委托、一审/终审隔离、跨组织授权、贡献值/工时制度或已发布活动组织迁移规则。

## 12. 环境边界

本地仅用合成数据，不执行生产迁移、初始化、认领、配置、部署或切换。本地验收结果不代表线上版本或开关状态。
生产变更另行授权，按目标版本和现场回执核对[维护步骤](activity-responsibility-workflow-rollout.md)。
