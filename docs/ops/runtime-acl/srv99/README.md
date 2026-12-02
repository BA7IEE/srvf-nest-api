# SRV-99 / B25 隔离专池列级读取运维包

仅用于隔离 API `34cd29a86296218d8ec201248111a2f9d2718b33` 的 `srvf_activity_draft` 专池。本目录不是迁移，不接应用启动，对普通环境不执行跳过式安装。SQL 只改变 `public."RegistrationFormField"` 的 21 列 SELECT，不触碰基础池、整表权限、时间列、答案、附件存储、上传会话或写权限。普通主体的行级隔离仍由 API 本人 scope 提供，不是该 ACL 的能力。

## 管家先核对的输入

- 在受控发布记录中核真实隔离实例、部署制品摘要及其源码提交、实际 draft 和基础池登录身份、到数据库的直接连接。SQL 无法从数据库识别 API 制品；`api_revision` 是管家基于独立证据的断言，不能从脚本常量反向当作部署证明。
- 从独立维护连接绑定唯一隔离集群、库和 owner/grantor。核验直连端点、容器或服务归属、实际数据目录和 PG16 小版本。从已核准数据库实例的数据目录，以已有读权限用 `pg_controldata` 取得独立记录的系统标识，目标库名从审批记录取。SQL 每次对照系统标识和库名。`cluster_name` 可为空并保留在前像里。物理克隆可能共用系统标识和 OID，仍须在连接之外核对容器或服务以及直连端点；不要用当前受检连接给自己生成预期值。禁止使用共享代理、复制环境前像、配置未知端点，或为通过门禁修改现场标签/权限。角色、列定义和 ACL 前像必须用独立目录证据审核。
- 仅接受无继承、无成员关系、无特殊属性的独立 draft 登录；基础登录必须明确且不同。维护登录应为表 owner（有既有权限读取 `pg_control_system()`）或既有管理员。不要为脚本增加权限。使用已核准的 libpq service 文件和直接连接；同一个维护登录与连接服务用于预检、应用和回退。目标端点、角色配置或前像不明即停。
- 仅由原管家单写。在维护窗口排除其他 ACL/DDL、角色、schema、库及部署变更；表独占锁会短暂阻塞字段表读取，脚本在 5 秒锁等待后退出。不能把表锁当作整个集群角色和 ACL 的全局互斥。初始验证、审批、上线和回退均不由本目录授权。

## 操作合同

以下示例仅定义经批准后使用的命令，`$service`、`$base_role`、`$expected_system_identifier` 和 `$expected_database` 均来自核对后的受控记录。缺少独立标识或库名时拒绝执行。使用新会话，`-X` 禁止 rc，`-q` 使 stdout 只有提交后的 JSON。错误为非零退出；不得据空输出判断成功。

```bash
umask 077
rev=34cd29a86296218d8ec201248111a2f9d2718b33
sql=docs/ops/runtime-acl/srv99/b25.sql
b25() {
  psql -Xqw --dbname="service=$service" -v api_revision="$rev" \
    -v base_role="$base_role" -v expected_system_identifier="$expected_system_identifier" \
    -v expected_database="$expected_database" "$@" -f "$sql"
}
# 捕获仅为审批候选，不是授权。默认调用不是 capture。
b25 -v mode=capture > proposed-before.json
# 将独立核准的候选存为 approved-before.json；在变更记录中固定其摘要。
b25 -v approved_before="$(cat approved-before.json)" > preflight.json
cmp approved-before.json preflight.json
# 仅在另有现场授权、审批和制品/CI 门禁通过时执行：
b25 -v mode=apply -v approved_before="$(cat approved-before.json)" > committed-after.json
# 仅撤本次执行，使用原前像；先核提交回执和单写记录，不抓新前像。
b25 -v mode=rollback -v approved_before="$(cat approved-before.json)" > committed-rollback.json
cmp approved-before.json committed-rollback.json
```

默认 `preflight` 和显式 `capture` 均在数据库只读事务。前像绑定实例/版本/库、两登录和维护身份、schema/表/owner、全表列定义和原始列/表 ACL（含 grantor、grant option、NULL）。存在 draft 有效 SELECT 或列写/引用、表级权限时拒绝，不尝试覆盖。应用在单事务内验证精确前像、授权后像，试撤后对比原始前像，再重新授权和验证后像才提交；重复应用拒绝。回退仅接受从原前像推导的精确授权后像，`RESTRICT` 撤权，原始前像不匹配则不提交。回退重复、后像漂移、数据库或角色不匹配均拒绝。不会创建账本或业务记录。

四种模式均只支持没有相关登录默认设置的目标：如 `pg_db_role_setting` 存在适用于当前库的库级设置，或专池、基础池、维护登录的全库或当前库级设置，直接拒绝。脚本不输出设置值，不读取口令，不应为绕过门禁清除环境设置。

文件和维护日志留在受控环境，不进 GitHub。用 SQL 结果和受控变更记录保存提交归属；SQL 只判目录状态，不能证明是谁产生了字节相同的授权。若连接在 COMMIT 附近断开或回执丢失，不盲重试、回退或授权；原管家按变更记录和独立只读目录查询核实归属与状态。回执归属不明则退出。

## PR 与 CI

目标仓库为 `BA7IEE/srvf-nest-api`；仅带入本目录新增文件。不要推冻结祖先，不移植 SRV-92 的 Prisma 迁移。已有 #1476 的裸授权/撤权不能作为执行入口，远端 Codex 在该仓对比后接入受控增量或正式替代。CI 至少在私有 PG16 runner 上以非 root 运行：

```bash
bash -n docs/ops/runtime-acl/srv99/test-pg16.sh
# scratch 为短路径、已存在且仅本用户可访问的临时目录
bash docs/ops/runtime-acl/srv99/test-pg16.sh /absolute/pg16/bin /short/private/scratch
```

测试重建有名与无名两个集群。只开私有 Unix socket，清理连接环境并显式绑定合成用户和库；覆盖缺失和错误独立标识、错连集群或数据库的应用与回退。不调用任何 API 站点，不读生产配置。SQL 层验证 exact 21 列、普通主体谓词与基础池负控，不冒充 API handler 回执。真实 handler 的已验覆盖见 SRV-92 #575；最终独审按新包实际回执核对，移植变更后按新提交重跑。记录精确 PR head、CI 回执和制品树，再进入原管家门禁。
