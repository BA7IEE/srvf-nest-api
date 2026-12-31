# 审计事件登记表(AUDIT_EVENT_REGISTRY)

> **`AuditLogEvent` union 的对外登记表** —— P2-23 剩余半(Audit events)的落点,2026-08-27 交付。
> 合同 ④「字典、Audit events … 生成并对账」在此半上此前**零判据**:事件名虽已被
> `src/modules/audit-logs/audit-logs.types.ts` 的闭 union 收编(TS 静态锁调用点),
> 但「union 里有哪些事件」没有任何对外清单 —— ④-b 的签字只能「接受现状」。
> 本表把那半变成**逐条点名、机器核对**的清单。
>
> **机器核对**(判据本体在 `scripts/check-audit-event-registry.ts`(红区);薄运行器 `src/modules/audit-logs/audit-event-registry.spec.ts`;双向集合相等):
> union 里每个事件都必须登记在册(**漏登记 ⇒ 红**);本表每条都必须真在 union 里
> (**多登记 / 已消失 ⇒ 红**);每条的「仓内出现次数」与 AST 全仓扫描**逐条相等**
> (**漂移 ⇒ 红**);零产出事件必须显式标注(**静默死事件 ⇒ 红**)。
> ⇒ 改 union(审计事件的新增/退役)= 同一 PR 必须同步改本表,否则 CI 红。
>
> **计数口径**:「仓内出现次数」= AST 字符串字面量在 `src/**`(排除本登记表引用的
> `audit-logs.types.ts` 与所有 `.spec.ts`)中出现的次数 —— 含常量定义与三元分支,
> **不含注释**。它是「事件被代码点名」的计数,不是运行时写入量的计数。
>
> **三条写库漏斗**(全部 `event: AuditLogEvent` 类型锁,新增事件不进 union 编译不过):
> `AuditLogsService.log()` · `writeConfigAudit()`(permissions)· `user-roles.service` 内联薄封装。

**审计事件(机器核对):183 个 · 活跃(≥1 次出现):177 · 已退役/零产出:6**


## profile

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `profile.read.other` | 1 |  |
| `profile.write` | 1 | 新建或修改个人档案，只记录变更字段名 |

## emergency-contact

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `emergency-contact.read.other` | 1 |  |
| `emergency-contact.write` | 4 |  |

## certificate

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `certificate.read.other` | 5 |  |
| `certificate.read.qualification-flag` | 1 |  |
| `certificate.create` | 1 |  |
| `certificate.update` | 1 |  |
| `certificate.delete` | 1 |  |
| `certificate.verify` | 1 |  |
| `certificate.reject` | 1 |  |
| `certificate.expire` | 1 |  |

## certificate-standard

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `certificate-standard.change` | 1 |  |

## certificate-recognition-policy

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `certificate-recognition-policy.change` | 1 |  |

## recruitment-certificate-claim

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `recruitment-certificate-claim.submit` | 3 |  |
| `recruitment-certificate-claim.review` | 1 |  |
| `recruitment-certificate-claim.review-revoke` | 1 |  |

## contribution-rule

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `contribution-rule.create` | 1 |  |
| `contribution-rule.update` | 1 |  |
| `contribution-rule.delete` | 1 |  |

## activity

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `activity.publish` | 32 | 普通考勤撤回 `settlement-withdraw` 记录本次撤回的结算和提交版。含考勤解锁 `attendance-unlock`、场次改期 `activity-session-reschedule`、生成活动 `generate_series_instance`、账本基线更新后重备 `settlement-ledger-reprepare`。简单草稿还会查询 `create_quick` 或 `create_from_template` 核对模板创建人。旧草稿归属和历史指派各有一处读取创建审计。发布审核读取本次提交审计比对提交身份，草稿、管理详情、重放和受理展示共用一处批量核对，审计列表和详情去除内部摘要，沿用原事件。 |
| `activity.contribution-rule.conversion` | 1 | E2 第一层：仅隔离测试夹具成功提交 draft 候选时同事务记录；只记政策／版本锚、批次摘要与来源数量，不记旧规则值、身份明细或原始映射；相同收据重放不重复审计 |
| `activity.contribution-policy.command` | 1 | E1-2：创建稳定政策；仅记录命令、政策 ID 及闭合结果锚，和事实、收据同事务；不记录 code、name、description、definition、幂等键或请求哈希 |
| `activity.contribution-policy-version.command` | 1 | E1-2：创建、激活或退役不可变政策版本；仅记录政策／版本 ID、definition hash、evaluator 与前后状态，和事实、收据同事务；不记录 definition、幂等键或请求哈希 |
| `activity.contribution-policy.selection` | 1 | E1-3：活动贡献政策选择修订；仅记录 activityId、revision、selectionHash、operationCode 与目标数量，和选择、收据同事务；不记录完整政策定义、operationKey、requestHash 或人员明细 |
| `activity.contribution-shadow.mapping-register` | 1 | E3-2 D2：实际产出位于 csm_register_mapping_fn，与批准／登记收据同事务；TS类型常量是SQL合同见证而非第二次写审计，E2E核对实际事件。context仅内部requestId、null ip／ua与manifestHash／approvalCount，不记录令牌或原始清单 |
| `activity.contribution-shadow.evidence-read` | 1 | E3-2 D3：最小目标id／固定动作／行数，调用者五秒事务内记录，失败不返回证据 |
| `activity.contribution-shadow.window-register` | 1 | E3-2 D3：SQL登记与窗口收据同事务；TS类型常量见证、真实LOGIN E2E核验实际审计，不重复写审计 |
| `activity.contribution-shadow.disposition-sign` | 1 | E3-2 D3：SQL逐候选批准／处置同事务闭环，只记录允许名单锚点、revision，不记录批准正文或凭据 |

## activity-series

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `activity-series.change` | 1 | Activity OS R1 / A7：Series 创建、Revision 追加、生命周期变更与按需生成的安全审计；实例 Activity 仍使用 `activity.publish` |
| `activity.metric-definition.command` | 1 | C1 D2a：定义版本命令；仅记录操作、code/version、前后 hash/status，和收据、业务写同事务 |
| `activity.time-policy.command` | 1 | D1-2：政策目录创建/版本激活退役；仅操作、版本ID及前后hash/status，与业务及收据同事务，不记录定义或幂等键 |
| `activity.time-policy.selection` | 1 | D1-3：活动四层选择修订；仅记录activityId、revision、selectionHash、operationCode与目标数量，和选择、收据同事务；不记录完整定义、用户身份、operationKey或requestHash |
| `activity.time-allocation.command` | 1 | D3：追加参与时长认定、片段/证据、收据与审计同事务；仅记录活动、源段、认定修订、模式和数量，不记录幂等键、请求哈希、附件内容或完整政策 JSON |
| `activity.time-settlement.command` | 1 | D4：分类 prepare / submit 及重放由 `activity-time-settlement-audit-recorder.ts` 同事务记录；仅操作、活动/版本 ID、计数和重放标记，不记录理由、附件内容、幂等键或请求哈希 |
| `activity.time-cutover.command` | 1 | D8-1：首次成功写入不可变切换收据时同事务记录；仅记 actor、收据 ID、部署 SHA、证据包摘要、结果和重放标记，不记 token、完整请求、DB 地址或人员明细；同任务重放不重复写审计 |
| `activity.metric-set.command` | 1 | C1 D2a：指标集版本命令；不记录配置全文或 operationKey |
| `activity.metric-selection.command` | 1 | C1 D2b：草稿选择与创建初选；仅固定来源、前后要求/hash/revision，和选择、收据同事务；不记录配置全文或 operationKey |
| `activity.outcome.command` | 1 | C2 D2：人工成果草稿追加、旧 draft 替代、收据及审计同事务；仅修订锚点、状态、来源和数量，不记实际值、operationKey、内部来源引用或附件凭证 |
| `activity.outcome.finalization` | 1 | C3-2：确认、准备更正与取消更正；状态、值、证据、来源、收据及审计同事务。仅记录操作、修订锚点、状态、来源类别和数量，不记录实际值、操作键或凭证 |
| `activity.metric-candidate.command` | 1 | C3-1：创建不可变系统候选，业务值、来源、收据与审计同事务；仅记候选锚点、修订、状态、来源类别和数量，不记值、参与明细或操作键 |
| `activity.metric-rule-binding.command` | 1 | C3-1：显式 GLOBAL 授权下创建或复用不可变绑定；记精确定义/hash、规则版本与是否复用，不记操作键 |
| `activity.template-version.command` | 1 | C1 D2b：V3 创建、草稿编辑、激活、退役；仅固定操作、code/version、前后 hash/status，不记录表单题干或 operationKey |

## registration

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `registration.create` | 3 |  |
| `registration.review` | 10 | 逐场通过和驳回共用 `session_review`，按场次和参与身份记录审核结果。 |

## invitation

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `invitation.change` | 1 |  |

## visitor

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `visitor.create` | 2 |  |

## attendance-sheet

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `attendance-sheet.read.other` | 1 | SettlementReadAuditRecorder（管理员结算列表及逐人复核）。 |

## attachment

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `attachment.upload` | 1 |  |
| `attachment.delete` | 1 |  |
| `attachment.config.change` | 11 |  |

## password

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `password.change.self` | 1 |  |
| `password.reset.by-admin` | 1 |  |
| `password.reset.by-sms` | 1 |  |

## auth

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `auth.login` | 2 |  |
| `auth.login.sms` | 2 |  |
| `auth.refresh` | 3 |  |
| `auth.logout` | 1 |  |
| `auth.logout-all` | 1 |  |
| `auth.login.wechat` | 3 |  |
| `auth.step-up` | 1 |  |
| `auth.login.wecom` | 3 |  |

## integration

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `service-principal.create` | 1 |  |
| `service-principal.update` | 1 |  |
| `service-principal.status-change` | 1 |  |
| `service-principal.credential-create` | 1 |  |
| `service-principal.credential-revoke` | 1 |  |
| `delegation-grant.create` | 1 |  |
| `delegation-grant.revoke` | 1 |  |
| `auth.service-token` | 1 |  |
| `auth.delegated-token` | 1 |  |

## phone

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `phone.bind.self` | 1 |  |
| `phone.rebind.self` | 1 |  |
| `phone.isolate.by-admin` | 1 | 疑似错绑隔离 |
| `phone.verify-request.by-admin` | 1 | 本人验号请求 |
| `phone.change.by-admin` | 1 | 原账号换号 |
| `phone.clear.by-admin` | 1 |  |

## wechat

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `wechat.bind.self` | 2 |  |
| `wechat.rebind.self` | 2 |  |
| `wechat.clear.by-admin` | 1 |  |

## member-insurance

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `member-insurance.read.other` | 11 |  |
| `member-insurance.review` | 1 |  |
| `member-insurance.create.self` | 1 |  |
| `member-insurance.update.self` | 1 |  |
| `member-insurance.delete.self` | 1 |  |

## team-insurance-policy

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `team-insurance-policy.create` | 1 |  |
| `team-insurance-policy.update` | 1 |  |
| `team-insurance-policy.delete` | 1 |  |

## team-insurance-coverage

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `team-insurance-coverage.add` | 2 |  |
| `team-insurance-coverage.remove` | 1 |  |

## recruitment-cycle

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `recruitment-cycle.create` | 1 |  |
| `recruitment-cycle.update` | 1 |  |

## recruitment-application

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `recruitment-application.submit` | 1 |  |
| `recruitment-application.realname-verify` | 1 |  |
| `recruitment-application.resolve-manual` | 1 |  |
| `recruitment-application.read.other` | 7 |  |
| `recruitment-application.id-card-image.read` | 1 |  |
| `recruitment-application.update` | 1 |  |
| `recruitment-application.mark-threshold` | 1 |  |
| `recruitment-application.threshold-recompute` | 1 |  |
| `recruitment-application.evaluate` | 1 |  |
| `recruitment-application.promote` | 1 |  |
| `recruitment-application.rebind-wechat` | 1 |  |
| `recruitment-application.rebind-phone` | 1 |  |
| `recruitment-application.withdraw` | 1 |  |
| `recruitment-application.certificate-upload` | 0 | 已退役(#830 PR-4a-2,2026-07-30 删旧 category 端点;词条刻意保留,union 已补标注) |
| `recruitment-application.certificate-review` | 0 | 已退役(同上,随 #830 退役;union 已补标注) |

## team-join-cycle

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `team-join-cycle.create` | 1 |  |
| `team-join-cycle.update` | 1 |  |

## team-join-application

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `team-join-application.mark-gate` | 1 |  |
| `team-join-application.evaluate` | 1 |  |
| `team-join-application.withdraw-evaluation` | 1 | 撤回入队评定时保留原评定和撤回原因。 |
| `team-join-application.submit` | 1 |  |
| `team-join-application.update-targets` | 1 |  |
| `team-join-application.join` | 1 |  |
| `team-join-application.supersede` | 1 |  |

## content

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `content.create` | 1 |  |
| `content.update` | 2 |  |
| `content.delete` | 1 |  |
| `content.publish` | 1 |  |

## notification

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `notification.create` | 1 |  |
| `notification.update` | 1 |  |
| `notification.delete` | 1 |  |
| `notification.publish` | 3 |  |

## position-assignment

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `position-assignment.create` | 1 |  |
| `position-assignment.revoke` | 1 |  |

## supervision-assignment

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `supervision-assignment.create` | 1 |  |
| `supervision-assignment.revoke` | 1 |  |

## role-binding

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `role-binding.create` | 2 |  |
| `role-binding.update` | 1 |  |
| `role-binding.revoke` | 2 |  |

## membership

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `membership.set` | 1 |  |
| `membership.end` | 1 |  |
| `membership.transfer` | 1 |  |

## organization

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `organization.create` | 1 |  |
| `organization.move` | 1 |  |
| `organization.status-change` | 1 |  |
| `organization.delete` | 1 |  |

## member

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `member.account-grant.begin` | 1 |  |
| `member.account-grant.review` | 1 |  |
| `member.account-grant.throttled` | 1 |  |
| `member.account-granted` | 1 |  |
| `member.account-bound` | 1 |  |
| `member.account-unbound` | 1 |  |
| `member.account-reopened` | 1 |  |
| `member.account.status-change` | 1 |  |
| `member.audience-tags.update` | 1 |  |
| `member.identity.correct` | 1 |  |
| `member.offboard` | 1 |  |
| `member.roster-contact.read` | 1 |  |
| `member.roster-contact.throttled` | 1 |  |
| `member.official-portrait.activate` | 1 |  |
| `member.official-portrait.replace` | 1 |  |
| `member.official-portrait.void` | 1 |  |
| `member.official-portrait.purge` | 0 | 零产出:预留事件(#1106 T1 未接,合规清理流程 issue #1055 §5.2 未建;union 已补标注,接通时本表计数自动跟走) |

## rbac-role

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `rbac-role.create` | 1 |  |
| `rbac-role.update` | 1 |  |
| `rbac-role.delete` | 1 |  |

## role-permission

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `role-permission.grant` | 0 | 已退役(union 标注〔已退役 · 无产出者〕;词条刻意保留) |
| `role-permission.revoke` | 0 | 已退役(union 标注〔已退役 · 无产出者〕;词条刻意保留) |
| `role-permission.replace` | 1 |  |

## permission

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `permission.create` | 1 |  |
| `permission.update` | 1 |  |
| `permission.delete` | 1 |  |

## user

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `user.role.update` | 1 |  |
| `user.status.update` | 1 |  |
| `user.soft-delete` | 1 |  |
| `user.avatar.change.self` | 1 |  |
| `user.avatar.clear.self` | 1 |  |

## seed

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `seed.acceptance-account.create` | 0 | `src/**` 扫描范围内零产出。离线入口 `prisma/seed.ts --acceptance-account-only` 在创建账号的同一事务写入一条审计。 |

## storage-setting

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `storage-setting.update` | 1 |  |
| `storage-setting.reset-credentials` | 1 |  |

## sms-setting

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `sms-setting.update` | 1 |  |
| `sms-setting.reset-credentials` | 1 |  |

## wechat-setting

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `wechat-setting.update` | 1 |  |
| `wechat-setting.reset-credentials` | 1 |  |

## wecom-setting

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `wecom-setting.update` | 1 |  |
| `wecom-setting.reset-credentials` | 1 |  |

## wecom

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `wecom.bind.self` | 2 |  |
| `wecom.rebind.self` | 2 |  |
| `wecom.clear.by-admin` | 1 |  |

## realname-setting

| event | 仓内出现次数 | 备注 |
|---|---|---|
| `realname-setting.update` | 1 |  |
| `realname-setting.reset-credentials` | 1 |  |
