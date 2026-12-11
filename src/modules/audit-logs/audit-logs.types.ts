// V2 第一阶段批次 6 audit_logs 模块类型契约(D6 v1.1 §8 / §10 / §11)。
//
// 本文件承载 3 个类型契约,与 audit-logs.service.ts 同进同退:
//   1. AuditLogEvent  — 落库入口 union(首批 6 项起渐进迁入;D-INSURANCE PR2 后共 123 项)
//   2. AuditContext   — Prisma AuditLog.context Json 字段的运行时锁形(6 字段:3 必填 + 3 可选)
//   3. AuditMeta      — controller 层从 @Req() 构造,显式传给 service
//
// 历史 `src/common/audit/audit-placeholder.ts` 已在敏感读取统一落库批次退役:
// - 所有活跃 placeholder 调用均迁入 AuditLogsService,审计失败 fail-closed
// - 流式导出在返回 generator 前审计,签名 URL 在 provider 调用前审计
// - 第一波(PR #2)6 项落库:emergency-contact.write × 3 service 上下文 + certificate.{create,update,delete,verify,reject}
// - 第二波第一步(PR #3)+3 项落库:contribution-rule.{create,update,delete};沿 D-A 修订渐进迁出
// - 第二波第二步(PR #4)+1 项落库:activity.publish(activities.service: create / update / softDelete / publish / cancel 共 5 处共用同一事件名,operation 在 extra 区分,沿 batch3 草案有意设计)
// - 第二波第三步(PR #5)+2 项落库:registration.create / registration.review(activity-registrations 写路径共用,extra.viaPath / extra.action 区分;候补递补复用 action=promote;本批次 exportCsv 复用 registration.review)
// - 第二波最后一批(PR #6)+5 项落库:attendance-sheet.{submit,edit,delete,review,final-review}(attendances.service: 8 处写;5 个事件名共用,extra.operation / extra.action 区分)
// - 本批次 +8 个真实敏感读取事件;registration export 复用既有 registration.review
// - **绝对禁止**:在本 union 自行新增字符串值;新增审计事件必须先经评审稿或 goal 显式预授权(D6 v1.1 §8.1 / §16)

export type AuditLogEvent =
  | 'seed.acceptance-account.create'
  | 'activity.contribution-shadow.evidence-read'
  | 'activity.contribution-shadow.window-register'
  | 'activity.contribution-shadow.disposition-sign'
  | 'activity.contribution-shadow.mapping-register' // E3-2 D2：受控登记函数同事务写入，不复制凭据或原始清单
  | 'activity.contribution-rule.conversion' // E2 隔离夹具候选提交；仅锚点、数量与摘要，不复制旧规则原文
  | 'activity.contribution-policy.command'
  | 'activity.contribution-policy-version.command'
  | 'activity.contribution-policy.selection'
  | 'activity.metric-definition.command'
  | 'activity.time-policy.command'
  | 'activity.time-policy.selection'
  | 'activity.time-allocation.command'
  | 'activity.time-settlement.command'
  | 'activity.time-cutover.command'
  | 'activity.metric-set.command'
  | 'activity.metric-selection.command'
  | 'activity.outcome.command'
  | 'activity.outcome.finalization'
  | 'activity.metric-candidate.command'
  | 'activity.metric-rule-binding.command'
  | 'activity.template-version.command'
  | 'profile.read.other' // admin 读他人扩展档案;extra 仅资源 id / operation / maskLevel
  | 'emergency-contact.read.other' // admin 列出他人紧急联系人;extra 仅 count / operation / maskLevel
  | 'emergency-contact.write' // PR #2 接入(emergency-contacts.service: create / update / softDelete 共 3 处)
  | 'certificate.read.other' // admin 读他人证书 list/detail
  | 'certificate.read.qualification-flag' // admin 查他人资质布尔;不记录原始 certTypeCode
  | 'certificate.create' // PR #2 接入(certificates.service: create)
  | 'certificate.update' // PR #2 接入(certificates.service: update)
  | 'certificate.delete' // PR #2 接入(certificates.service: softDelete)
  | 'certificate.verify' // PR #2 接入(certificates.service: verify)
  | 'certificate.reject' // PR #2 接入(certificates.service: reject)
  | 'certificate.expire' // v0.47.0 到期扫描:verified → expired,同事务落 before/after;系统 actor 为空
  // 证书标准库 PR-2(冻结稿 §17):4 个高价值事件。本刀只登记常量,消费方在 PR-3(Standard/
  // Policy 管理)与 PR-4a(Claim 审核)接入 —— 事件名先落是为了让 counts/契约一次到位,
  // 不必在后续刀里再动 AuditLogEvent 这类跨模块枚举。
  // 具体动作由 `extra.operation` 区分(create / update / activate / deactivate / delete /
  // create-policy / activate-policy / retire-policy / replace-draft-issuers /
  // approve / reject / needs-info / revoke-approval)。
  // snapshot 允许含 code/name/kind/category/level/status/policyVersion/issuerPolicy/
  // issuerNames/validityMode/validityMonths/certNumberMode;**禁**完整证书编号、图片 key、
  // signed URL、审核备注全文、申请人姓名手机证件号(§17 / D-CERT-024)。
  | 'certificate-standard.change' // Standard 身份与状态变更
  | 'certificate-recognition-policy.change' // 认定规则版本创建 / 激活 / 退役 / issuer 整体替换
  // 证书标准库 PR-4a-2(§8.1):申请人自助提交 / 重传 / 撤回单条申报。
  // actor 恒 null(公开端点无账号),通道与操作由 extra.channel / extra.operation 区分。
  // extra 闭集,**禁**完整编号 / 图片 key / 申请人 PII;编号只留 certNumberProvided 布尔。
  | 'recruitment-certificate-claim.submit'
  | 'recruitment-certificate-claim.review' // 招新证书申报审核(approve / reject / needs-info)
  | 'recruitment-certificate-claim.review-revoke' // 发号前撤回 APPROVED 结论,重算门槛
  | 'contribution-rule.create' // PR #3 接入(contribution-rules.service: create)
  | 'contribution-rule.update' // PR #3 接入(contribution-rules.service: update)
  | 'contribution-rule.delete' // PR #3 接入(contribution-rules.service: softDelete)
  | 'activity.publish' // PR #4 接入(activities.service: create / update / softDelete / publish / cancel 共 5 处;5 个 operation 通过 extra.operation 区分,沿 batch3 草案 §20.2 A1 同名设计)
  | 'activity-series.change' // Activity OS R1 / A7：Series 创建 / Revision 追加 / 生命周期 / 手工生成；Activity 实例仍沿 activity.publish 留痕
  | 'registration.create' // PR #5 接入(activity-registrations.service: create [ADMIN 代报名] / createMy [USER 自助] 共 2 处;extra.viaPath ∈ {admin, self} 区分)
  | 'registration.review' // PR #5 接入;approve/reject/cancel/reopen/promote/export 共用,extra.action/operation 区分;cancel 再用 extra.cancelledByPath ∈ {admin, self} 细分
  | 'invitation.change' // P1-28 第4批⑦: create / decline / revoke / expire 共用;extra.operation 闭集,审计不复制 reason
  | 'visitor.create' // P1-28 第4批⑦: 只留资源锚点与安全摘要,不复制姓名/单位/备注
  | 'attendance-sheet.submit' // PR #6 接入；Sheet+N records 一次性入库，D2-a 起不再推动 Activity.completed
  | 'attendance-sheet.edit' // PR #6 接入(attendances.service: edit 2 处共用;extra.operation ∈ {edit, edit-no-records} 区分;version+1 + previousSnapshot)
  | 'attendance-sheet.delete' // PR #6 接入(attendances.service: softDelete 1 处;pending Sheet 软删 + records 级联软删)
  | 'attendance-sheet.review' // PR #6 接入(attendances.service: approve / reject 共 2 处;extra.action ∈ {approve, reject} 区分;approve 走 pending → pending_final_review)
  | 'attendance-sheet.final-review' // PR #6 接入(attendances.service: finalApprove / finalReject 共 2 处;extra.action ∈ {final-approve, final-reject} 区分;final-approve 触发 attendance.recorded 业务事件,final-reject records 跟随软删;APD 细分权限后置)
  | 'attendance-sheet.reopen' // v0.47.0 F2:撤回终审 approved → pending;同事务 before/after 含完整 records + extra.reason
  | 'attendance-sheet.read.other' // admin 读他人考勤 list/detail/review-detail
  | 'attachment.upload' // V2.x C-7 PR #6c 接入(attachments.service: create 1 处;沿 D7-attachments v1.0 §7.1)
  | 'attachment.delete' // V2.x C-7 PR #6c 接入(attachments.service: delete 1 处;extra.deletedByPath ∈ {owner, admin} 区分;沿 D7-attachments v1.0 §7.1)
  | 'attachment.config.change' // V2.x C-7 PR #6d 接入(配置三表 11 处写共用单事件;沿 D7-attachments v1.0 §7.1 路线 A:extra.configType ∈ {type, mime, sizeLimit} + extra.operation ∈ {create, update, update-status, delete} 区分;updateStatus 沿 Q1 PR #6d 拍板细分独立 operation)
  | 'password.change.self' // P0-D PR-3(2026-05-17)接入(users.service: changeMyPassword 1 处;沿 docs/first-release-p0d-change-my-password-review.md §5.6 + §9.1 复核 #1:与现有 kebab-case `<res>.<action>.<scope>` 风格对齐 + 与 `profile.update.self` 对称)。resourceType='user' / resourceId=currentUser.id;不写 oldPassword / newPassword / passwordHash 任何明文或 hash
  // P0-E PR-3(2026-05-18)接入(沿 docs/first-release-p0e-refresh-token-review.md §3.8 D-8 + §5.9 audit 写入表)。
  // 5 项命名沿 P0-D `password.change.self` kebab-case `<resource>.<action>` / `<resource>.<action>.<scope>` 范式;
  // `auth.logout-all` action 段含 dash 沿 `attendance-sheet.final-review` 范式。
  // `extra` 禁止写:refresh token 明文 / `tokenHash` / `passwordHash` / IP 完整段(IP 已在 AuditContext.ip 字段)。
  // `extra` 允许写:`familyId`(cuid)/ `replayDetected: boolean` / `familyRevoked?: boolean` /
  //   `revokedCount: number` / `found: boolean` / `refreshTokensRevoked: number`。
  | 'auth.login' // P0-E PR-3 接入(auth.service.login 成功路径 1 处;resourceType='user' / resourceId=user.id;extra.familyId)
  | 'auth.login.sms' // B 队列 F4-T2(2026-06-11)接入(login-sms.service.login 成功路径经 AuthService.createSession 1 处;extra.familyId + phone 掩码 + codeId;评审稿 queue-b-otp-birthday-infra-review.md E-O7;登录失败不写,镜像密码登录)
  | 'auth.refresh' // P0-E PR-3 接入(auth.service.refresh 成功 + family revoke 路径共 1 处;extra.familyId / replayDetected / familyRevoked?)
  | 'auth.logout' // P0-E PR-3 接入(auth.service.logout 含幂等命中均写;extra.found: boolean)
  | 'auth.logout-all' // P0-E PR-3 接入(auth.service.logoutAll 1 处;extra.revokedCount: number)
  | 'password.reset.by-admin' // P0-E PR-3 隐含范围扩展(users.service.resetPassword 1 处;沿 P0-D `password.change.self` 对称范式;extra.refreshTokensRevoked: number)
  // SMS 基础设施 T3(2026-06-10)接入(冻结评审稿 sms-verification-infra-review.md §3.5 / D-SMS-9)。
  // 3 项命名沿 kebab-case `<resource>.<action>.<scope>` 范式(对称 password.change.self / password.reset.by-admin)。
  // detail(before / after / extra)中手机号**一律掩码** 138****1234(maskPhone,评审稿 E-21/E-24);
  // **禁止**写入:明文验证码 / codeHash / 完整手机号。SmsSettings 控制面写已由第六刀接入专用事件,
  // reset-credentials context 不含任何凭证字段名或值。
  | 'phone.bind.self' // T3 接入(users.service.bindMyPhone 首绑路径;after.phone 掩码;extra.codeId)
  | 'phone.rebind.self' // T3 接入(users.service.bindMyPhone 换绑路径;before/after.phone 掩码;extra.codeId)
  | 'phone.clear.by-admin' // T3 接入(users.service.clearUserPhone;仅实际清除时写〔幂等空清不写〕;before.phone 掩码)
  // 找回密码 T2(2026-06-11)接入(冻结评审稿 password-reset-by-sms-review.md §3.4 / D-PR-3)。
  // 命名沿 password.change.self / password.reset.by-admin 对称范式;actor = 本人(pre-auth 下
  // actor 即被重置账号本人);手机号一律掩码;禁明文码 / codeHash / 完整号码 / 密码任何形态。
  | 'password.reset.by-sms' // T2 接入(auth/password-reset.service.reset 成功事务内 1 处;extra.refreshTokensRevoked + phone 掩码 + codeId)
  // 微信小程序登录 T3(2026-06-12)接入(冻结评审稿 wechat-mini-login-review.md §3.5 / E-23)。
  // 4 项命名沿 kebab-case 既有范式(auth.login.sms / phone.{bind,rebind}.self / phone.clear.by-admin 对称)。
  // detail(before / after / extra)中 openid **一律掩码**(maskOpenid,前 4 后 4;openid 非 L3
  // 但不滥回显);**禁止**写入:wx code / session_key / appSecret / 完整 openid 任何形态。
  // wechat.bind.self / wechat.rebind.self 双写入路径 extra.viaPath ∈ {'pre-auth','me'} 区分
  // (沿 registration.create viaPath 范式);pre-auth 路径另含 phone 掩码 + codeId。
  | 'auth.login.wechat' // T3 接入(AuthService.createSession 经 login-wechat 两调用方;extra.familyId + openid 掩码;登录失败不写,镜像密码登录)
  | 'auth.step-up' // Identity Session P0 PR1:仅 password/SMS/WeChat proof 成功签发写;extra 恰好 action/factor
  | 'wechat.bind.self' // T3 接入(auth/login-wechat.service.bind 首绑 + users.service.bindMyWechat 首绑;after.openid 掩码;extra.viaPath)
  | 'wechat.rebind.self' // T3 接入(同上双路径换绑;before/after.openid 掩码;extra.viaPath)
  | 'wechat.clear.by-admin' // T3 接入(users.service.clearUserWechat;仅实际清除时写〔幂等空清不写〕;before.openid 掩码)
  // 保险模块 T2(2026-06-13)接入(冻结评审稿 insurance-module-review.md §3.5 / E-9)。
  // 10 项命名沿 kebab-case 既有范式(自助三事件 <resource>.<action>.self 对称 phone.bind.self;
  // 队保单三事件 <resource>.<action> 对称 certificate.create)。
  // snapshot 沿 certificates 全量不打码(保单号/保险公司中敏感非 L3,audit_logs 自身 RBAC 保护);
  // 本域无 L3 字段。admin 读他人自购保险必须落 audit_logs;App self 读不写 audit(D-P2-7-16)。
  | 'member-insurance.read.other' // admin 查队员自购保险 list;不记录保单号/保险公司
  | 'member-insurance.review' // D-INSURANCE PR2 admin 审核;before/after 仅 reviewStatusCode+version;extra 仅 memberId/insuranceId/decision
  | 'member-insurance.create.self' // T2 接入(app-me-insurances.service.create;after snapshot;extra.memberId)
  | 'member-insurance.update.self' // T2 接入(app-me-insurances.service.update;before/after;extra.memberId)
  | 'member-insurance.delete.self' // T2 接入(app-me-insurances.service.softDelete;before;extra.memberId)
  | 'team-insurance-policy.create' // T2 接入(team-insurance-policies.service.create;after)
  | 'team-insurance-policy.update' // T2 接入(team-insurance-policies.service.update;before/after)
  | 'team-insurance-policy.delete' // T2 接入(team-insurance-policies.service.softDelete;before;不级联覆盖行 E-4)
  | 'team-insurance-coverage.add' // T2 接入(单加 + 一键加共用;resourceId=policyId;extra.mode ∈ {single, all-active},single 带 memberId / all-active 带 addedCount)
  | 'team-insurance-coverage.remove' // T2 接入(覆盖行软删;resourceId=policyId;extra.memberId)
  // 招新一期 T3 追加 5 项(2026-06-18;冻结评审稿 recruitment-phase1-review.md §3.5;
  // 自助 submit / realname-verify 的 actorUserId 置空——无账号报名者,沿 AuditLogInput actorUserId:null):
  | 'recruitment-cycle.create' // admin 建轮;after
  | 'recruitment-cycle.update' // admin 开关/容量/通知配置;before/after
  | 'recruitment-application.submit' // 公开提交(自助;actor 置空);after〔状态〕;手机/openid/身份证号一律掩码
  | 'recruitment-application.realname-verify' // 每次提交端付费 OCR 调用(OCR 改造 2026-06-22 语义重定;配套③;建终态记录同事务写;actor 置空);idCard/name 掩码 + documentType + outcome(matched/mismatch/forgery_warning/ocr_unclear/ocr_error)
  | 'recruitment-application.resolve-manual' // admin 人工 resolve;before/after status;extra tempNo?/eliminationStage?
  | 'recruitment-application.read.other' // admin list/detail/export/certificate-images/promotion-precheck
  | 'recruitment-application.id-card-image.read' // admin 取证件图;必须先审计后签 URL
  // 招新可用性收口 F2(2026-07-11;评审稿 recruitment-usability-closeout-review.md §3 R1):
  | 'recruitment-application.update' // admin 改报名资料(R1 白名单);before/after 仅身份字段掩码值;extra {changedFields, identityChanged}
  // 招新二期(后段)T2/T3(2026-06-19;评审稿 recruitment-phase2-review.md §3.5 / E-R2-12):
  | 'recruitment-application.mark-threshold' // admin 标/清门槛;before/after status;extra {thresholdCode, completed, allComplete}
  // 证书标准库 PR-4a-2(§8.4):证书门槛派生重算。**不是**人工动作 ——
  // 由 Claim 状态变化在同一事务内触发,actor 可能为 null(申请人侧自助路径无账号)。
  // 它是「为什么这份报名的状态自己动了」的唯一线索,所以必须落审计。
  // extra 闭集 {operation, satisfiedCategories, evaluationCleared};不记 Claim 明细、编号、key。
  | 'recruitment-application.threshold-recompute'
  | 'recruitment-application.evaluate' // admin 综合评定/淘汰;before/after status;extra {approved, eliminationStage?}
  | 'recruitment-application.promote' // admin 一键发号(逐报名一条);before/after status;extra {memberNo, memberId, tempNo, openid:掩码}
  // 招新四期 S4a(H5 + 手机身份链)T1(2026-06-24;评审稿 recruitment-phase4-loop-optimization-review.md §3.4):
  // 申请人自助换绑(actor 置空;手机/openid 一律掩码,沿 phone.rebind.self / wechat.rebind.self 范式):
  | 'recruitment-application.rebind-wechat' // 自助换微信换绑;before/after.openid 掩码;extra {phone:掩码}
  | 'recruitment-application.rebind-phone' // 自助换手机换绑;before/after.phone 掩码;extra {method, reason}
  // 招新可用性收口 F6(2026-07-11;评审稿 §3 R4):
  | 'recruitment-application.withdraw' // 申请人自助撤销(actor 置空);before/after status;extra {channel: wechat|phone, phone/openid 掩码}
  // 招新可用性收口 F7(2026-07-11;评审稿 §2.9 R6):
  | 'recruitment-application.certificate-upload' // 〔已退役 · 无产出者〕(生产者随 #830 PR-4a-2 删旧 category 端点,2026-07-30;词条刻意保留 —— 库中存在历史行,同批已发布错误码同款「保留不删」拍板)原语义:申请人自助上传证书图(actor 置空);extra {channel, category, imageCount, replacedCount, phone 掩码}
  | 'recruitment-application.certificate-review' // 〔已退役 · 无产出者〕(同上一条,随 #830 退役)原语义:admin 审核申请人证书;extra {category, approved, imageCount},零 PII
  // 招新三期(入队:志愿者→队员)T2(2026-06-19;评审稿 recruitment-phase3-review.md §3.5 / E-J-8;
  // 本 PR 仅 admin 4 项,自助 submit〔T3〕/ join〔T4〕后续追加):
  | 'team-join-cycle.create' // admin 建入队轮;after
  | 'team-join-cycle.update' // admin 开/关/改名;before/after
  | 'team-join-application.mark-gate' // admin 标 gate;before/after status;extra {gateCode, passed, generalGatesSatisfied, contributionSatisfied}
  | 'team-join-application.evaluate' // admin 综合评估/淘汰;before/after status;extra {approved, eliminationStage?}
  | 'team-join-application.withdraw-evaluation' // 待入队撤回；保留原评定和候选，记录原因与恢复后状态
  // 招新三期(入队)T3(2026-06-19;评审稿 §3.5):App 自助发起 / 改候选部门(actorUserId = 本人 User):
  | 'team-join-application.submit' // 自助发起入队申请(after status/cycle/targetCount)
  | 'team-join-application.update-targets' // 改候选部门(before/after targetCount)
  // 招新三期(入队)T4(2026-06-19;评审稿 §4.5):admin 一键入队(志愿者→队员;设部门 + 级别 level-1):
  | 'team-join-application.join' // before/after status;extra {organizationId, gradeCode, memberId}
  // 并发审计 K2 / B-F5(2026-07-31):一键入队同事务终结同一队员名下其它 live 申请。
  // 与 evaluate 刻意分开:没有人评估过被顶掉的那条,它是被「已入队」这个事实收尾的。
  | 'team-join-application.supersede' // before/after status;extra {eliminationStage, supersededByApplicationId, memberId}
  // CMS 内容发布模块(第 28 模块)T2(2026-06-21;评审稿 content-module-review.md §7):admin 内容写 4 事件。
  // content.publish 为伞事件,覆盖 publish / unpublish / archive(extra.operation 区分 + before/after statusCode,
  // 沿 activity.publish 一事件多 operation 范式)。读取面 / viewCount 自增不写 audit;附件上传/删复用 attachment.{upload,delete}。
  | 'content.create' // admin 建内容草稿(after 快照)
  | 'content.update' // admin 更新内容(before/after;set-cover 复用,extra.operation='set-cover')
  | 'content.delete' // admin 软删内容(before)
  | 'content.publish' // admin 状态机;extra.operation ∈ {publish, unpublish, archive} + before/after statusCode
  // 统一通知模块 S1 站内信渠道(第 28 模块 notifications 扩 controller)T1(2026-06-25;评审稿
  // unified-notification-dispatcher-review.md §13 + member-notification-review.md §2⑩):admin 写 4 事件。
  // notification.publish 为伞事件,覆盖 publish / unpublish / archive(extra.operation 区分 + before/after statusCode,
  // 沿 content.publish / activity.publish 一事件多 operation 范式)。会员 mark-read / 阅读不写 audit(运营触达阅读侧,
  // 镜像生日批 + content viewCount + App self 读不写;评审稿 §13 / D-P2-7-16)。
  // 统一通知 S5 短信兜底渠道(2026-06-27;评审稿 §4 / §13.2「admin 入 audit;逐条投递不入 audit」):admin 显式发起
  // 短信(紧急召集)复用本伞事件,extra.operation='send-sms' + extra.{recipientCount,sent,failed,skipped}(收件人计数,
  // **无新增 audit 事件串**——沿伞事件多 operation 范式,不破 D6 v1.1 §8.1 闭 union 铁律);逐条投递落 NotificationDelivery
  // / sms_send_logs 不入 audit(手机号经 maskPhone,audit 仅计数无明文)。
  // 企业微信 T6-1 定向 replay 运维入口(2026-08-03;第二轮外部评审 SHOULD-FIX 3 收口):同样复用本伞事件,
  // extra.operation='replay-wecom' + extra.{overrideReason,replayed,skipped,outcomes,newIntentIds}
  // (**无新增 audit 事件串**,沿 send-sms 同一范式)。`overrideReason` 单独成布尔字段 ⇒
  // 「谁绕过了允许集」可按 extra 直接筛出来;wecomUserId / 深链 / 凭证一概不入(§5.5)。
  | 'notification.create' // admin 建通知草稿(after 快照)
  | 'notification.update' // admin 更新通知(before/after)
  | 'notification.delete' // admin 软删通知(before)
  | 'notification.publish' // admin 状态机 + S5 短信发起 + T6-1 定向 replay;extra.operation ∈ {publish, unpublish, archive, send-sms, replay-wecom}
  // 终态 scoped-authz PR4「任职」(2026-07-01;冻结评审稿 org-position-scoped-authz-terminal-design-review.md
  // §1.7〔"任命/撤销...审计...复用本表,resourceType 扩 position_assignment"〕/ §11 PR4 决议):任职写 2 事件。
  // resourceType='position_assignment';create 写 after 快照 / revoke 写 before+after(status ACTIVE→REVOKED)。
  // 命名沿 kebab-case `<resource>.<action>` 既有范式(对称 certificate.create / team-insurance-policy.create)。
  | 'position-assignment.create' // admin 任命(position-assignments.service: create 1 处;extra.operation='create' + organizationId + targetMemberId)
  | 'position-assignment.revoke' // admin 撤销任职(position-assignments.service: revoke 1 处;before/after status;extra.operation='revoke' + targetMemberId)
  // 终态 scoped-authz PR5「分管」(2026-07-01;冻结评审稿 org-position-scoped-authz-terminal-design-review.md
  // §3.5 / §7.4 / §4.3 / §11 PR5):分管写 2 事件。resourceType='supervision_assignment';
  // create 写 after 快照 / revoke 写 before+after(status ACTIVE→REVOKED)。命名沿 kebab-case `<resource>.<action>` 既有范式。
  | 'supervision-assignment.create' // admin 建分管(supervision-assignments.service: create 1 处;extra.operation='create' + organizationId + supervisorMemberId)
  | 'supervision-assignment.revoke' // admin 撤销分管(supervision-assignments.service: revoke 1 处;before/after status;extra.operation='revoke' + supervisorMemberId)
  // 终态 scoped-authz PR6「RoleBinding」(2026-07-01;冻结评审稿 org-position-scoped-authz-terminal-design-review.md
  // §3.6 / §7.5 / §10.6 / §11 PR6):角色绑定写 2 事件(伞事件,一事件多来源,沿 registration.create viaPath 范式)。
  // resourceType='role_binding';create 写 after 快照 / revoke 写 before+after(status ACTIVE→ENDED)。
  // extra.viaPath ∈ {'role-binding','user-role'} 区分来源:'role-binding' = role-bindings CRUD 面(scoped 各型);
  //   'user-role' = 兼容面 user-roles CRUD(现经 global RoleBinding;UserRolesService 直写 auditLog,避免模块环)。
  | 'role-binding.create' // admin 建角色绑定(role-bindings.service: create + user-roles.service: assign;extra.viaPath 区分)
  | 'role-binding.update' // admin 改角色绑定状态/任期/note(role-bindings.service: update;before/after 可变字段)
  | 'role-binding.revoke' // admin 撤销 / 软删角色绑定(role-bindings.service: remove + user-roles.service: revoke;before/after status)
  // 审计留痕批(2026-07-03;review #484 G5):memberships 双入口写路径补齐 audit。resourceType='membership'。
  // 两个写入口共用同一张 member_organization_memberships 表,伞事件 + extra.viaPath ∈ {'membership','department'}
  // 区分入口(沿 role-binding.* extra.viaPath 范式)。PATCH(memberships.update)仍不写 audit——仅改
  // status/note 等非建/终字段；role-binding.update 已由 2026-07-13 finding #25 单独补审计,不再作此先例。
  | 'membership.set' // 建 / 设归属(memberships.service: create;member-departments.service: set 幂等分支〔同 org 无变更〕不写);extra.viaPath ∈ {membership, department}
  | 'membership.end' // 结束归属(memberships.service: end;member-departments.service: remove〔v0.40.0 起 status=ENDED + endedAt + endedByUserId,不再软删〕);extra.viaPath ∈ {membership, department}
  // F4「D 组」transfer(2026-07-04;路线图 §4;goal 显式预授权的唯一 +1 AuditLogEvent):
  // 第三写入口取新 viaPath 值(本模块 CLAUDE.md 铁律);一次迁移一条留痕(end+create 两腿不再各写 set/end)。
  | 'membership.transfer' // 归属迁移(memberships.service: transfer,单事务 end 旧 + create 新;resourceId=新行;extra.viaPath='membership-transfer' + from/toOrganizationId + endedMembershipId)
  // organizations 写面审计留痕补齐(2026-07-03;review #484 G18 → NEXT_TASKS P1-16)。resourceType='organization'。
  // PR1(2026-07-01)遗留缺口:OrganizationsService 写路径全程无 audit;PR11 announcement-import 把
  // create() 推到单请求最多 200 行的批量规模,放大"谁在何时批量建了哪些组"缺失审计轨迹的暴露面。
  // 审计范围收窄至「建 / 树结构变更 / 授权相关状态变更 / 终」四类,沿 role-binding.*/supervision-assignment.*
  // 均不审计纯 cosmetic update 的既有先例:update(name/sortOrder/nodeTypeCode)**不写 audit**——非建/终
  // 字段变更,不构成审计事件(详见 src/modules/organizations/CLAUDE.md)。
  | 'organization.create' // admin 建组织节点(organizations.service: create 1 处;含 announcement-import 批量复用同一方法;after 快照,无 before)
  | 'organization.move' // admin 重挂父级/reparent(organizations.service: move 1 处;before/after.parentId;树结构 + scoped 判权范围变更;同父幂等 no-op 分支不写)
  | 'organization.status-change' // admin 启停(organizations.service: updateStatus 1 处;before/after.status;INACTIVE 会使 covers() 拒绝 scoped grant)
  | 'organization.delete' // admin 软删组织节点(organizations.service: softDelete 1 处;仅 before 快照,沿 certificate.delete/content.delete 纯删除既有先例)
  // 队员账号闭环 v1(MVP,2026-07-07;goal「队员账号闭环 v1(MVP)」显式预授权的唯一 +1 AuditLogEvent)。
  // resourceType='member' / resourceId=memberId(建号是"给队员挂账号",非 user 自身操作,归 member 域)。
  | 'member.account-granted' // admin 给队员开通登录账号(members.service: grantAccount 1 处;extra.{memberId,userId,phone:掩码};禁明文号 / passwordHash;无 before/after——建号非改属性)
  // 队员账号闭环 v2(2026-07-07;冻结评审稿 docs/archive/reviews/member-account-loop-v2-review.md
  // §3.4)。同 resourceType='member' / resourceId=memberId 口径。
  | 'member.account-bound' // admin 绑定既有悬空账号到队员(members.service: bindAccount 1 处;extra.{memberId,userId})
  | 'member.account-unbound' // admin 解绑队员账号(members.service: unbindAccount 1 处;extra.{memberId,userId}——userId 为断链前的值)
  | 'member.account-reopened' // admin 退号重开(members.service: reopenAccount 1 处;extra.{memberId,oldUserId,newUserId,phone:掩码,wecomIdentitiesRevoked:number});企业微信 T4 起 extra 增 wecomIdentitiesRevoked(旧 User 代际终止时撤销的 active 身份数,恒写含 0;冻结稿 §11.3 末条:复用 umbrella 事件不另造逐腿事件)
  // 第七刀·members 轴审计残留(2026-07-14;goal 显式预授权 +1,110→111)。before/after
  // 仅含账号 status;extra 仅含 linkedUserId / refreshTokensRevoked,不含 phone/openid/secret。
  | 'member.account.status-change' // admin 从队员面启停关联 USER 账号(members.service:updateAccountStatus;与 user status 写 / refresh 撤销同事务)
  | 'member.audience-tags.update' // 活动 B7:管理员全量替换会员受众标签(before/after 为排序 code;extra 为 added/removed code,不含 PII)
  // 第七轮评审 R7-A-01(2026-08-21):队员身份主档订正入口。此前 memberNo / memberSinceDate /
  // memberOriginCode 录错**只能直接改库**(全仓这三个字段的写点只有 3 处 create,零订正路径),
  // 于是没有统一的操作者 / 理由 / 前后值记录。resourceType='member' / resourceId=memberId。
  | 'member.identity.correct' // admin 订正队员身份事实(members.service: correctIdentity 1 处;before/after 恒为完整身份三元组 {memberNo,memberSinceDate,memberOriginCode};extra.{changedFields,reason};reason 由 DTO 保证非空)
  // 参与域生命周期收口⑤(v0.40.0;goal「参与域生命周期收口…」T4 显式预授权的唯一 +1 AuditLogEvent)。
  // resourceType='member' / resourceId=memberId;一键离队关闭全部当前授权来源的伞事件。
  | 'member.offboard' // admin 一键离队(members.service: offboard/offboardCore;extra 含 member/归属/账号/refresh/任职/分管/绑定实际计数与锁后残留探针)
  // RBAC 授权配置写面审计留痕补齐(2026-07-10;第三轮全仓 review v0.38.0 §F&A-2 →
  // NEXT_TASKS P1-19;冻结报告 docs/archive/reviews/full-repo-first-principles-adversarial-review-v0.38.0.md)。
  // 此前 RBAC 授权模型自身的运行时变更(RbacRole 建/改/软删、RolePermission 授予/撤销、Permission CRUD)
  // 全程无 audit,与项目"可审计"红线(A-1)冲突;且 rbac-roles.service 有假称已存在 rbac.role.delete
  // 事件的僵尸注释(该事件从不产生)。8 事件命名沿 kebab-case `<resource>.<verb>` 既有范式
  // (对称 role-binding.create / organization.create)。三服务**直写** auditLog(见
  // permissions/config-audit.util.ts;避免 PermissionsModule↔AuditLogsModule 模块环,镜像 user-roles
  // writeRoleBindingAudit 先例)。纯 cosmetic 读/列表不写;config-audit 权威规则见 docs/security.md。
  | 'rbac-role.create' // admin 建 RBAC 角色(rbac-roles.service: create;resourceType='rbac_role';after 快照 code/displayName/description)
  | 'rbac-role.update' // admin 改角色(rbac-roles.service: update;before/after displayName/description)
  | 'rbac-role.delete' // admin 软删角色(rbac-roles.service: softDelete;before 快照 code/displayName)
  // ⚠️ 下面两条自 P1-32 PR 8(2026-08-24)起**已无产出者** —— 它们的唯一写入口
  //    (POST assign / DELETE revoke 两条旧增量端点)已退役。**词条刻意保留**:
  //    历史 audit_log 行里已经躺着这两个字符串,把名字从词表里删掉不会删掉那些行,
  //    只会让将来读旧审计的人查不到这个事件是什么意思(号段 / 名字一律不回收复用)。
  //    ⇒ 新写入一律走 'role-permission.replace'。
  | 'role-permission.grant' // 〔已退役 · 无产出者〕admin 授予角色权限点(旧 role-permissions.service: assign;resourceType='role_permission' / resourceId=roleId;extra.{permissionCodes,requestedCount})
  | 'role-permission.revoke' // 〔已退役 · 无产出者〕admin 撤销角色权限点(旧 role-permissions.service: revoke;resourceId=roleId;extra.permissionId)
  // P1-32 PR 4a(2026-08-23;goal 显式授权的唯一 +1 AuditLogEvent):整集替换。
  // 三条写路径共用同一条 replace 原语,但**事件名按入口分**:旧 POST / DELETE 保持
  // grant / revoke 逐字不变(它们的 audit 形状被 permissions-config-audit-characterization
  // B1/B2 钉着),新 PUT 用本事件 —— 一次替换同时含增与减,套 grant 或 revoke 都是说谎。
  | 'role-permission.replace' // admin 整集替换角色权限(role-permissions.service: replace;resourceId=roleId;extra.{operation,addedCodes,removedCodes,resultCodes,fromRevision,toRevision})
  | 'permission.create' // admin 建权限点(permissions.service: create;resourceType='permission';after 快照 code/module/action/resourceType)
  | 'permission.update' // admin 改权限点描述(permissions.service: update;before/after description)
  | 'permission.delete' // admin 物理删权限点(permissions.service: delete;before 快照;RolePermission FK cascade 自动清理)
  // 第六刀·控制面审计补全(2026-07-13;finding 15;goal 显式预授权 +11,99→110)。
  // users 三项 before/after 仅含 role/status/删除布尔;四 provider settings update 只记 DTO
  // changedFields 字段名,不记配置值;reset-credentials context 仅含 requestId/ip/ua,**禁止**任何
  // 凭证明文、密文、字段值、passwordHash、SecretId/SecretKey/AppSecret。
  | 'user.role.update' // admin 改用户角色;resourceType='user';before/after.role
  | 'user.status.update' // admin 启停用户;resourceType='user';before/after.status
  | 'user.soft-delete' // admin 软删用户;resourceType='user';before/after.deleted + status;企业微信 T4 起 extra.wecomIdentitiesRevoked:number(同事务撤销的 active 企业微信身份数,恒写含 0;冻结稿 §11.3 末条 + D-WC-10)
  | 'storage-setting.update' // storage settings upsert;resourceType='storage_setting';extra.changedFields
  | 'storage-setting.reset-credentials' // storage credentials reset;无 before/after/extra
  | 'sms-setting.update' // sms settings upsert;resourceType='sms_setting';extra.changedFields
  | 'sms-setting.reset-credentials' // sms credentials reset;无 before/after/extra
  | 'wechat-setting.update' // wechat settings upsert;resourceType='wechat_setting';extra.changedFields
  | 'wechat-setting.reset-credentials' // wechat credentials reset;无 before/after/extra
  // 企业微信接入 T2(2026-08-01;冻结稿 §11.3)。T2 只落 settings 两条。
  // 红线(§11.3):CorpSecret、access token、OAuth code、state、binding ticket、
  // 完整 wecomUserId **永不入 Audit**。
  | 'wecom-setting.update' // wecom settings upsert;resourceType='wecom_setting';**只记 extra.changedFields**(corpId 的 value 也不写)
  | 'wecom-setting.reset-credentials' // wecom CorpSecret reset;**不传 before/after/extra**(连字段名都不写)
  // 企业微信接入 T3(2026-08-02;冻结稿 §11.3 剩余四条)。写入方随本刀一并落地,不预埋空事件名:
  // auth.login.wecom 在 AuthService.createSession 事务内(与 auth.login.sms / .wechat 同构);
  // wecom.bind/rebind.self 分别在 pre-auth 绑定事务(extra.viaPath='pre-auth')与
  // me/wecom 换绑事务(extra.viaPath='me');wecom.clear.by-admin 在 admin 清除事务。
  // extra 白名单逐字沿 §11.3:login 允许 familyId / identityId / wecomUserIdMasked;
  // bind/rebind 的 before/after **只允许掩码身份**;clear 的 before 只允许掩码身份。
  | 'auth.login.wecom' // 企业微信 OAuth 登录签发;resourceType='user';extra.{familyId,identityId,wecomUserIdMasked}
  | 'wecom.bind.self' // 本人首次绑定;无 before;after.wecomUserId 掩码;extra.viaPath
  | 'wecom.rebind.self' // 本人换绑;before/after 均掩码身份;extra.viaPath
  | 'wecom.clear.by-admin' // 管理员清除身份;before.wecomUserId 掩码;**幂等空转不写**
  | 'realname-setting.update' // realname settings upsert;resourceType='realname_setting';extra.changedFields
  | 'realname-setting.reset-credentials' // realname credentials reset;无 before/after/extra
  // ===== 队员视觉身份资产终态升级(issue #1055)T1:6 个事件 =====
  //
  // **本刀只登记事件名,消费方在 T3(账号头像)/ T4(队员标准照)接入** ——
  // 沿证书标准库 PR-2 的既有范式(事件名先落,让 counts / 契约一次到位,
  // 不必在后续刀里再动 AuditLogEvent 这类跨模块 union)。
  // 本 union 的铁律是「绝对禁止自行新增字符串值,须经评审稿或 goal 显式预授权」:
  // 授权出处 = issue #1055 §11.2 逐条列名 + 本 goal T1 DoD 第 4 条。
  //
  // ⚠️ extra **闭集**(issue §11.2 的禁记清单,比本仓一般口径更严):
  // 允许 userId / memberId / portraitVersionId / attachmentId / specVersion / source /
  // oldVersionId / newVersionId / reason;
  // **禁** storage key、signed URL、图片二进制、身份证件号、真实文件路径、
  // Provider bucket/locator、EXIF/GPS。
  // 头像与标准照的二进制定位信息一旦进了 audit,就等于把一条**不随附件删除而消失**的
  // 旁路留存链写进了合规范围 —— 附件删了、审计里的 key 还在。
  | 'user.avatar.change.self' // App 本人换头像;resourceType='user';extra {attachmentId, oldAttachmentId?}
  | 'user.avatar.clear.self' // App 本人清空头像;幂等空转不写(沿 wecom.clear.by-admin 范式)
  | 'member.official-portrait.activate' // 首次激活标准照(此前无 ACTIVE);extra {portraitVersionId, specVersion, source}
  | 'member.official-portrait.replace' // 替换:旧版转 SUPERSEDED + 新版 ACTIVE 同事务;extra {oldVersionId, newVersionId}
  | 'member.official-portrait.void' // 作废当前版本;extra {portraitVersionId, reason}(reason 必填,issue §8.3)
  | 'member.official-portrait.purge' // 〔预留 · 未接〕(#1106 T1 刻意未接;合规清理流程见 issue #1055 §5.2,建流程时接通)语义:历史版本二进制合规清理;extra {portraitVersionId}
  // Integration Foundation v1 PR2–PR5(规格书 §24;双主体字段承载技术 Actor 与业务 Subject)。
  | 'service-principal.create'
  | 'service-principal.update'
  | 'service-principal.status-change'
  | 'service-principal.credential-create'
  | 'service-principal.credential-revoke'
  | 'delegation-grant.create'
  | 'delegation-grant.revoke'
  | 'auth.service-token'
  | 'auth.delegated-token';

// Prisma AuditLog.context Json 字段的运行时锁形(D7 拍板)。
// 共 6 字段:3 必填 + 3 可选。AuditLogsService.log() 内部构造,e2e 强断言每条 audit
// 必含 `requestId` / `ip` / `ua` 三字段(ip / ua 可为 null,但字段必须存在;requestId 必为非空字符串)。
//
// 字段语义(D6 v1.1 §10.3):
// - requestId:nestjs-pino `req.id`(ARCHITECTURE.md §11.1),用于跨日志关联。
//   必为非空字符串
// - ip:request.ip,可为 null(测试环境无来源 IP)
// - ua:request.headers['user-agent'],可为 null(curl / 内部调用可能缺)
// - before:service 调用方构造,敏感字段已打码;create 场景无
// - after:service 调用方构造,敏感字段已打码;softDelete 场景无
// - extra:调用方自定义 metadata(targetMemberId / operation / verifierMemberId 等),不打码字段
export interface AuditContext {
  requestId: string;
  ip: string | null;
  ua: string | null;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

// AuditMeta 由 controller 层从 @Req() 构造,显式传给 service(D8 拍板:不引入 cls-rs / AsyncLocalStorage)。
// 实施路径(D6 v1.1 §11.2):每个写操作 controller 方法从 req 构造 AuditMeta 后传给 service,
// service 在 log() 内部把 AuditMeta 的 3 字段合并到 AuditContext 的 3 必填字段。
//
// PR #1 范围内:本类型已就绪;但 8 处 service / controller 实际迁移调用方为 PR #2 范围。
export interface AuditMeta {
  requestId: string;
  ip: string | null;
  ua: string | null;
}
