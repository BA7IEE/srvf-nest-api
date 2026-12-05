# 管理后台 API 接线：现行入口

本页替代原多阶段交接手册作为日常入口。原文、节号与相对链接均保留在[归档原稿（2026-12-05 冻结提交）](https://github.com/BA7IEE/srvf-nest-api/blob/2d29d3df1edf2814810787ca7b5e9b4e47036c42/docs/handoff/admin-web.md)，供追溯，不作为现行接线、放行或回退指令。历史验收回执不变。

## 先对版本，再接接口

1. 从 [交接索引](README.md) 找契约、生成客户端和版本说明；已知 OpenAPI 活动 `participation-summary` 的旧 Sheet 描述过时；不得用该段生成页面行为或权限。当前汇总以后续表格和同版本实现为准，其他契约再对照实际部署版本。后台源码在 [srvf-admin-web](https://github.com/BA7IEE/srvf-admin-web)。
2. 用目标 API 和后台制品的精确版本核对权限、可见性和行为。接口存在、Release 已发、CI 通过都不代表生产已切流或队员已开放；见 [当前状态](../current-state.md) 和内部 SRV-1 的实际验收读回。
3. 部署和回退只从 [现行手册](../deployment.md) 与 SRV-1 受控制品、回退点接续；不要从以前阶段的操作片段执行。普通后台审批使用获准的作用域身份，不把界面可见当成 API 已授权。

## 3.1 登录与令牌（旧节号转接）

全端通用的登录、JWT 和刷新契约以 [鉴权与刷新约定](../reference/auth-jwt-refresh.md) 为准；同源 H5 的 Cookie、续登和退出见 [H5 会话接线](h5-session.md)。本节保留旧节号供生成客户端注释定位，不复制鉴权规则。

## 活动作战室与队员 360

| 用途 | 现行接线 |
| --- | --- |
| 活动打卡证据 | `GET /api/admin/v1/activities/:activityId/check-ins`；只用响应公开给当前权限的字段。 |
| 活动参与 | 同一活动路径下的 `participation-ledger`、`participation-summary`；新版 `reconciliation` 按部署版本、活动状态与权限核验，不以旧 Sheet 作为数据源。 |
| 队员活动履历与汇总 | `GET /api/admin/v1/members/:memberId/registrations`、`participation-ledger`、`participation-summary`、`contribution-summary`；后面三项都在同一队员路径下。贡献取已提交账本，空账不回退、不按旧考勤每日封顶口径迁移，也不在前端重复汇总。 |
| 报名表与附件 | [附件访问与控制面](control-plane-and-attachment-access.md) 说明通用附件面不读取报名上传会话或报名答案归属的附件；只走对应业务专用读取，带上审核权限与冻结版本/附件归属校验。未有冻结表单版本与对应附件读回证据时，不把「可审批」写成已验；具体放行看 SRV-1。 |
| 参与时长、人工补录与结算 | [结算运维](../ops/activity-contribution-settlement.md) 与 [人工时长接线](settlement-manual-hours.md)。仅在当前角色、业务状态和契约允许时读写。 |

旧考勤 Sheet 创建、草稿、审批和旧队员考勤记录已退役，不出现在现行页面骨架或端点清单中。关闭工作流开关不会恢复这些入口。保留新版签到签退、参与账本及结算；保留已执行迁移和历史证据。

## 通知交付与历史口径

> **历史实现，已被 2026-07-26 L1–L4 durable outbox 收口取代。** 固定归档中的同步派发或提交后 best-effort 为历史，不用来判断现行通知是否送达。

该次收口覆盖报名 L1、活动 L2、责任 L3、考勤 L4 等生产者：业务事务内写 durable intent，提交后由 worker 派发，provider 失败进入 retry/dead，不回滚业务提交。仅就这次通知交付机制改造而言，前端端点、DTO、响应和操作入口完全不变；它不恢复此后退役的旧考勤路由，也不证明真实外发已验收。

后台短信日志 `system/v1/sms-send-logs` 为只读入口，手机号脱敏；页面应常驻说明：**`status=SENT` 表示已提交 Provider，不代表终端已送达**，是否送达应凭 `providerMsgId` 查供应商回执。

## 旧节号和专题记录

- [归档全文](https://github.com/BA7IEE/srvf-nest-api/blob/2d29d3df1edf2814810787ca7b5e9b4e47036c42/docs/handoff/admin-web.md) 保留 §2 作战室和队员 360、§3 旧踩坑表、§5 页面骨架：旧考勤、旧封顶与阶段性接线只供追溯。
- 身份、证书、通知、权限等专题的阶段细节从归档原稿定位；现行以交接索引、接口契约及对应部署版本为准。

## E4 原生贡献证明（Draft PR1380，未合并、未部署）

原节保留于[归档原稿](https://github.com/BA7IEE/srvf-nest-api/blob/2d29d3df1edf2814810787ca7b5e9b4e47036c42/docs/handoff/admin-web.md#e4-原生贡献证明draft-pr1380未合并未部署)；本标题是旧链接的转接，不表示当前版本仍为 Draft。现行结算和证明见 [结算运维](../ops/activity-contribution-settlement.md)。

## 4. 缺口台账(gap-ledger)

[归档缺口台账](https://github.com/BA7IEE/srvf-nest-api/blob/2d29d3df1edf2814810787ca7b5e9b4e47036c42/docs/handoff/admin-web.md#4-缺口台账gap-ledger) 保留历史状态和回执；不要把已发旧接口视作现行可用。当前未决事项从 SRV-1 和对应仓库 PR 查找。
