# members — 队员范围与生命周期

队员轴的账号启停、重开和离队仍以 role=USER 为账号管理边界，其他角色回用户轴处理。
超管账号的队员绑定和解绑只能由超管执行，且只写 memberId。
正式等级唯一谓词isFormalMemberGradeCode仅认精确level-1…level-7，不复制Set/正则或用归属推导。

## 读取与边界

- list/options取member.read.record的visible scope，与organizationId/includeDescendants求交；
  只active PRIMARY扩大范围，其他归属类型不算。持码但scope空返空列表，无码30100。
- 独立名册 member.read.group-roster 只认有效正副组长职务授权和本人在组。
  名单用同组有效 PRIMARY/SECONDARY 去重分页，仅编号、姓名、等级、主属部门和所选组。
  分管名册单独取有效分管的 EXACT/TREE 范围，仅有效 PRIMARY，外部门兼属、支援不扩大。
  单人电话须由同一职务或分管持有 member.read.roster-contact，手工授权不生效。核对与
  读取在同一事务。仅取档案 mobile，无值返回 null，不回退登录号。按人跨端限流，
  每 60 秒至多受理 20 次，包含拒绝。拒绝审计标为失败，额度耗尽另行限次留痕。
  结果不缓存，审计不含用户提交的队员编号原文或电话，禁止批量返回。
  不改普通 member scope、详情/写入、站内信或结算。两端选项与数据在各自事务重新核对。
  除create无ref/GLOBAL-only外，详情/单项写用member ref，bulk每项独立判。
  certificate用certificate ref，档案/联系人/保险用member ref。
  resource_not_found仅旧GLOBAL持码者回既有NOT_FOUND，scoped统一30100。
- sensitive权限也带member ref，基础read允许不等于sensitive允许；未获敏感授权继续掩码。
  副职只读投影不含read.sensitive。
- MembersQueryService只接算好的scope做where/closure/投影，不注入rbac/authz、不export；
  跨模块复用MembersService.options，不开绕判权的第二入口。
  presenter/policy自由函数显式依赖；AuditRecorder仅AuditLogsService+调用方tx，不持PrismaService/自开事务。
- audience-tags按revokedAt保留历史、live pair partial unique。
  Member lifecycle锁内全量替换，仅ACTIVE未删member_audience_tag；空数组撤标不硬删；
  同事务member.audience-tags.update。GET/PUT先member authz后HTTP gate，已授权但gate关503。

## 账号、离队与锁

开户始终按 member.grant.account 逐人判权，Member 锁后复取经办人并在写入前再次确认。
旧批量格式不产生复核凭据。显式 UUID v4 批次先持久化行凭据，开户成功、回执和审计同事务。
复核仅限当前仍有权的原经办人及原申请行，不接受任意查号，不返回号码、其他账号或档案。
结果未知先核对，只有当前未生效且可恢复的行能在 5 分钟内显式申请一次。
已确认的开户、拒绝、冲突、失权和再次中断不能自动重办。登录与首登均不依赖回执。


updateAccountStatus(DISABLED)、offboard/updateStatus(INACTIVE)、reopen旧号软删
共用LastAdminProtectionPolicy，保当前有效ops-admin及endedAt=null常驻holder，任一归零30101。
顺序固定invariant advisory→Member→User，锁后重算，不复制count/任期/锁键；
role护栏仍优先。bind/unbind只改memberId、账号仍live，不接last-admin守卫。
拒绝时账号/角色/成员所有腿/refresh/新号全不变；
放行沿既有refresh reason、username探测、先软删旧号后建新号和幂等skip。

Member生命周期统一member-lifecycle-lock：软删15001、inactive17030。
离队、linked账号启用/绑定/重开、任职/分管、活动责任、报名/递补、direct binding创建恢复共用Member排他锁；
通常Member→User，报名team保险保持Policy→Coverage→Member。
reopen/status/offboard在Member之后按linked userId调用lockAuthSessionUser，
锁后复读memberId/role/status再mutation/revoke/audit，不恢复第二套裸User锁。

offboard同事务终结授权来源、revoked活动责任并同步结束MEMBER system-managed binding，
audit记activityResponsibilitiesEnded，不异步补偿。
归属逐条走状态机ACTIVE→ENDED，以当前时刻结束，不盲批改任期。
改gradeCode与INACTIVE/offboard先过assertEnrollmentIdentityChangeAllowed，
有live入队申请28211，不开离队例外；member键在lifecycle前、offboard中在ops invariant之后。
这两类路径用runMemberLinearizedTransaction（ReadCommitted+有界锁等待）。

账号status写/refresh撤销/audit同事务，status-change仅before/after.status及
linkedUserId/refreshTokensRevoked。offboard/reopen复用既有umbrella事件，不多记一腿。
reopen的旧User代际终止：User锁后、refresh前复用revokeActiveWecomIdentityInTx，
extra.wecomIdentitiesRevoked恒写含0，新号不继承身份。
offboard/disable/enable是可恢复停用，WecomIdentity整行（含updatedAt）不动。
不注入UsersService或制造模块环。

## 标准照

member-official-portrait独立service，multipart由AttachmentVisualIdentityUploadService规范化。
Member FOR UPDATE→锁后重读ACTIVE→同事务旧SUPERSEDED+新ACTIVE→DB one-active partial unique，
P2002映射15040；provider阶段锁已释放，不能沿用锁前pointer。
旧endedAt与新activatedAt同一时刻，版本max(version)+1（作废也占号），被替代二进制保留作历史，
清理另走purge。scoped权限须再检目标在范围，复用buildOrganizationScopeFilter；
范围外/不存在同15001，不以hasPermission代替范围判定。
Swagger鉴权后缀严格`[rbac: <码>]`，范围说明放正文。

验证department-data-scope-members、last-ops-admin/account-lifecycle/offboard、
control-plane-audit、wecom整行生命周期与标准照并发/越权；
audit形状用完整字段集相等，不能多泄露字段。
