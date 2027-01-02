# 现实状态与生产边界

三仓首发已上线。[首发记录](stage1/PROGRESS.md)保留当时的候选及联测范围。开发前核对目标提交，部署范围查项目交接及当次回执，入口见[仓库规则](../AGENTS.md)。迁移数量、契约来源和部署版本分别核对。

2026-12-24 的检查针对当时含 173 条迁移的主线。`pnpm cutover:check` 的 3b、4b 签字与迁移、seed 及登记表读数不一致，
完整范围的 9a 仍有延期项，6b、10a、10b 待人工复核。切换前须逐项复核并取得授权。

## 环境与启用边界

- 早期验收域名已退役，阶段一临时入口已撤。队友联测时使用独立的程序和合成库。新环境不得带入联测任务页、辅助账号或演练数据。部署与切换需另获批准。
- 历史 B198 演练时的合成库有 168 条迁移。正式安装核对目标库自己的迁移名称与校验值、角色和恢复点。正式环境不得使用演练备份、计分样本或测试身份。
- 后续生产演练与正式上线前按[数据库角色与四表权限核对清单](ops/runtime-role-three-table-acl.md)只读核验已确认目标 `srvf_production`、生产 API 账号 `srvf_core_private_api`、`public` schema、六个数据库角色（五个 R5 封存角色与 `r5_review_executor_20270101`）、`UserLoginSecurity`、`MemberAccountGrantItem`、`AttendanceSettlementWithdrawalReceipt`、`AttendanceCorrectionStep` 四表及三条迁移（`20270101031800` → `20270101031900` → `20270101133500`）顺序；缺项、歧义或环境不符停止，不自动创建角色或补权；联验在含全量队员数据的副本库进行，一次性整表补齐仅留作未来独立明确批准步骤。
- 隔离联测已取得企微登录、绑定及通知卡片回接的手机回执。正式环境变更须由维护者批准，独立核对可信域、回调和出口，并分别验证身份与消息通道。实现见[当前接入说明](reference/attendance-authz-wecom.md)。
- 前端与 API 走同源 HTTPS。H5 续登 Cookie 为 `__Host-srvf_h5_refresh`，启用 Secure、HttpOnly 和 SameSite=Strict。企微浏览器授权的临时 Cookie 单独使用 SameSite=Lax。变更拓扑前须重新评审，不自行打开 credentialed CORS。
- 2026-08-20 的 PG16、镜像与 readiness 验证仅为 `APP_ENV=smoke` 第一阶段，不是生产验收。
  v0.66.0 pre-release 永久不代表可部署；首次安装先核[空库前提和同版迁移](ops/server-deployment-runbook.md)，按[更正模块安装前提](ops/r5-human-correction-installation.md#迁移与角色)核对预置角色。
- E4 保持关闭。分别核对登录验证码、通知短信、生日短信、企微登录和企微消息。入口可用不证明消息已送达。活动 v1.1、R5、D8-OPS、保险及真实外部通道的启用范围分别核对现场记录，变更由维护者另行批准。
  切换前仍需逐项确认入口、权限、镜像、实际提交、工作器排空、稳定观察和授权记录。
  仓内证据不得代替现场回执。

## 活动交付与开关

- D8-1/D8-2 仓库交付不等于不可逆生产切换。无收据时既有统计按原口径，正式证明 fail-closed。
  D8-OPS 现场两次授权、证据包、结算只读及排空未执行；AI 不运行 `--execute`。
- E3 来源/映射证明与影子复核能力已仓内交付，31 类真实映射继续 hold；
  shadow/Gate 关闭，真实业务未验收。详见 [影子对账](ops/contribution-shadow-reconciliation.md)。
- [分类时长单场验收](ops/activity-time-ledger.md#单场分类时长验收) 常规大样本为 1000 人，准备事务上限为 180 秒。2000 身份等原硬边界、R5 受限准入以及生产启用条件各自保留。
- E4 关闭时，新活动按活动类型和考勤角色匹配 ContributionRule。选择政策不等于启用 policy_v1。启用新版须单独批准并核对规则、目录及写入前置，见[贡献结算](ops/activity-contribution-settlement.md)。已冻结版本不随开关重算。
  首次空库演练无历史业务数据。新环境按同版迁移初始化，已存在的库禁止清空重建。历史失败、验收与预算见
  [R5 发布准备](plans/activity-os-r5-limited500-release-readiness.md) 和
  [账本预算](plans/activity-os-r5-e4-ledger-commit-budget.md)；active500 边界不变。
- `ACTIVITY_V11_WORKFLOW_ENABLED` 不由 AI 开启。开闸前执行 `pnpm cutover:check` 并按业务合同顺序：
  在隔离库验证迁移链与同版程序，按授权启用当前写链并验证业务全程。
  A 项失败不能放行，B/C 项须人工确认。`--profile r5-limited500` 仅为已批准的受限首发口径。
- AC-013/020/025 上线后按诉求立项、AC-017 搁置，四项仍为 TODO，完整合同 9a 不宣称完成。
  考勤仅走场次打卡事件与服务时段。统计中的正式时长按有效认定结果汇总，已入账贡献只算净额。
  关闭写入不会恢复旧接口。首次全新初始化保留迁移链，无须导入退役考勤数据。

## 其他现场待办与已定边界

- 保险启用须排空旧服务实例，禁止混用不同配置。更换工作器时，确认新实例状态后才能交由它们发送企微消息。
- 证书标准库 migration 67 含不可逆 DROP。核对目标库迁移记录，已执行的版本不重跑。首次安装按
  [go-live](ops/certificate-standard-library-go-live.md) 停写、备份验证、探针后由维护者 deploy。
  按目标版本核对客户端契约。只内置法规定死内容的标准（业余无线电 A/B/C）；
  队内认定标准须按 [初始化 SOP](ops/certificate-standard-library-initialization.md) 人工创建，
  `code` 不可撤销，招新 `first_aid`/`bsafe` 选择器仍依赖该初始化。
- COS、微信小程序、腾讯云 OCR/SMS 的真实通道由维护者按 `docs/ops/` 验证。
  SMS/招新脱敏清理仍走手动 SOP；招新身份证 v1 明文入库为已有决定，加密/哈希另行立项。
- Decision 15.1=B/15.2=B（业务负责人最终确认:2026-07-27）：
  通知/内容管理为 SA 或 GLOBAL 读码，ADMIN 不直通；
  部门接收按 PRIMARY/SECONDARY/TEMPORARY/SUPPORT 有效任职与组织 ACTIVE。
  审计 SA 全量，其他持码者只看 self/USER，extra 禁 PII。
- scoped 授权余面、招新后续、入队同意书/退队清理期限、storage 深化、CMS 后续、
  repository 抽象与大 service 重构均按真实需求另行授权，不自动启动。
  多次锁等待累计预算、考勤审核备注永久留存的隐私口径仍待处理。

现行 API 见 `docs/handoff/`，业务规格与未完项见对应 `docs/plans/` 和
[未完事项索引](ai-harness/NEXT_TASKS.md)。历史全文使用 `git show harness-v3-final:<原路径>`。
