# B23 审批角色目录恢复

适用对象为冻结 API `34cd29a86296218d8ec201248111a2f9d2718b33` 对应的专用隔离验收数据库。该库须具备冻结版本的 160 条正式迁移、10 个所需权限点，且不存在两条标准角色，包括软删除记录。应用只新增标准考勤一审员、终审员及各自的 5 条、6 条权限映射，并把两条归属回执写入原生审计表。岗位、授权主体及业务审批由各自获准的测试人员通过产品办理。

## 核准目标和账号

由管家与隔离库管理员独立确认 API 发布记录、数据库服务和直连端点。使用受控记录确认数据库名、系统标识和登录，物理克隆另核服务与连接。已部署迁移和写相关触发器必须符合冻结输入，通过抓取与预检保存原始 JSON 及其摘要。

读前像和写目录分别使用独立连接。目录执行使用既有数据库管理员锁定事务涉及的表，在同一事务中 `SET LOCAL ROLE` 切到受限维护角色后再写入。维护角色只需读取目标 7 表，插入和删除 `roles`、`role_permissions`，插入 `audit_logs`。它还要读取系统标识的函数。读取回执的登录须独立于维护角色，并对这些表仅有读取权；它也需读取系统标识。真实审批或环境准备不属于该包。

## 执行和独立读回

以下假设已有由审查确认的服务配置和审批材料。操作编号由运维在签发前生成并保留，每次变更分别使用独立 UUID。每次运行用新连接。维护服务可以直连受限角色，锁服务由现有数据库管理员控制，读服务使用独立只读登录。应用前保留签发编号、提交和前像，确认当前隔离服务与正使用的 API 制品一致。

```bash
umask 077
script_dir=docs/ops/runtime-acl/srvf-b23-catalog
catalog() {
  service=$1
  shift
  psql -XqAtw --dbname="service=$service" \
    -v api_revision=34cd29a86296218d8ec201248111a2f9d2718b33 \
    -v expected_system_identifier="$approved_instance" \
    -v expected_database="$approved_database" -v expected_operator="$approved_operator" \
    -v expected_migrations=ee52835ca54d4043de033cc7cab2856326757a3d155c442062b08baad50d532a \
    -v expected_lock_holder="$approved_lock_holder" -v artifact_commit="$approved_commit" \
    -v expected_reader="$approved_reader" \
    "$@" -f "$script_dir/catalog.sql"
}
read_receipt() {
  operation=$1
  shift
  psql -XqAtw --dbname="service=$approved_reader_service" \
    -v approved_before="$(cat approved-before.json)" -v operation_id="$operation" \
    -v expected_reader="$approved_reader" -v expected_lock_holder="$approved_lock_holder" \
    -v artifact_commit="$approved_commit" "$@" -f "$script_dir/inspect.sql"
}
catalog "$approved_maintenance_service" -v mode=capture > proposed-before.json
# 由独立审查接受并保全 approved-before.json。
catalog "$approved_maintenance_service" -v approved_before="$(cat approved-before.json)" > preflight.json
cmp approved-before.json preflight.json
read_receipt "$apply_operation" > independent-before.json

# 审批及独立门禁齐备后，签发新操作。实际数据库变更由管家另行管理。
PGAPPNAME="$apply_operation" catalog "$approved_lock_service" -v mode=apply \
  -v approved_before="$(cat approved-before.json)" -v operation_id="$apply_operation" > committed-after.json
read_receipt "$apply_operation" > independent-after.json
```

独立读回确认 `apply_committed`、两条审计同一事务、两个角色、11 条关联、零下游引用及范围外摘要匹配后才认为目录提交成立。若写端失去输出，同样依靠独立读回，不重复签发。发现活动连接、审计/数据不符或目标变动时保留 `unknown`。无活动连接且数据与前像一致、指定操作无审计时报告 `unchanged_no_journal`，只反映本次受锁快照。写入事务与独立读者共用互斥的 advisory lock，读者在新快照前取得会话共享锁；写端在途时返回 `unknown`。仅在管家和库管理员确认原执行方停止、没有迟到的重试后，另开连接重新读回，再决定是否签发。行内审计主体为空体现 SQL 维护，实际数据库维护角色、锁会话登录、事务、候选、编号和前后像摘要记录在原生审计扩展中。

只有两角色从未绑定且无岗位策略、当前数据与原应用审计和独立读回精确一致时，才可另行签发回退：

```bash
PGAPPNAME="$rollback_operation" catalog "$approved_lock_service" -v mode=rollback \
  -v operation_id="$rollback_operation" -v apply_operation_id="$apply_operation" \
  -v approved_before="$(cat approved-before.json)" \
  -v independent_apply_receipt="$(cat independent-after.json)" > rollback.json
read_receipt "$rollback_operation" -v apply_operation_id="$apply_operation" \
  -v independent_apply_receipt="$(cat independent-after.json)" > independent-rollback.json
```

写入端在持锁事务内用完整独立回执核验原角色、逐条映射和原始审计，并在同一把写锁下重算独立回执的五项范围外摘要。发现不匹配时在删除前拒绝；交由管家和库管理员复核差异，再决定后续。独立读回只有在指定原应用编号的两条持久审计与保存的独立回执完全匹配，且两次操作按角色和映射逐条对应时才给出 `rollback_committed`。若已有业务引用，回退程序会拒绝删除，交由管家和测试人员使用产品入口处理引用。

## 隔离复跑

`bash test-pg16.sh` 只运行断网临时 PostgreSQL 16.15 容器。由 Git 冻结版本提供实际迁移，Prisma 工具容器仅共享临时数据库的回环网络并以只读方式挂载迁移。默认复用已有 `srvf-staging-tools:108feebb` 与 `postgres:16-alpine` 镜像。可通过 `B23_PRISMA_IMAGE` 指定准备用于同一 Prisma 部署的本地镜像。需有 Docker、Git 和 jq。测试以合成资源覆盖丢失回执、独立读回、范围外摘要、并发与等待后漂移、审计失败的原子回滚、身份和迁移不符、重复操作、软删、下游引用及完整恢复。此处人工丢弃标准输出用于演练回执失联。覆盖结果属于合成验证，正式验收计数按真实业务回执记录。
