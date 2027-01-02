# 生产演练与上线前的数据库角色、迁移顺序及四表权限核对

本清单用于后续生产演练（drill）和正式上线（launch）前的只读核对，并预留一份**未来另行明确批准才可执行**的一次性四表读写补齐材料。本次只交付离线脚本、SQL 生成器、清单和合成测试；**不连接真实库、不创建角色、不授权、不发布、不迁移**。文件路径沿用事项 76 原三表清单名，范围已按 #1628/#1625 更新为四表、三迁移及评审执行角色。

工具是离线编译器 `scripts/runtime-role-three-table-acl.ts`。它不读取环境变量、连接串、`.env` 或数据库，不调用 Prisma/pg 驱动，没有执行或 `--apply` 入口。它只根据显式 JSON 身份输入生成只读预检 SQL、演练差异 JSON、上线就绪判断，以及带审批编号的独立事务 SQL 草稿。SQL 始终由维护者按其现有安全通道另交 `psql` 审核执行。

## 已确认的生产目标

本人已确认本次唯一目标：目标库 **`srvf_production`**，唯一受控生产 API 数据库账号 **`srvf_core_private_api`**。脚本已锁定这两个名称：

- 身份输入的 `database` 必须为 `srvf_production`，其他库名拒绝生成；
- `apiRole` 必须为 `srvf_core_private_api`，其他任意合法角色名或测试/候选/示例账号均拒绝生成；
- 目标库 OID 与集群 `system_identifier` 仍须按审批记录显式输入并与实库回执核对。

身份输入不得包含连接串、口令或密钥。

## 权威角色与范围

### 六个数据库角色

以下固定名称来自已跟踪的 [R5 安装说明](r5-human-correction-installation.md#迁移与角色)、第 155 条迁移 `prisma/migrations/20261031223000_r5_correction_set_materialization/migration.sql`，以及 #1628 的 `prisma/migrations/20270101031900_trusted_correction_review/migration.sql`。脚本按该名单核对存在性、不可登录、无超级用户/建库/建角色/复制/绕过 RLS，以及继承与成员关系。**缺任一角色、名称/OID 不明或属性、成员关系不符即停止，不创建角色，也不修改角色。**

| 代号 | 固定角色 | 核对要点 |
|---|---|---|
| O | `r5_boundary_owner_h7c6` | 不可登录，无高权限，非继承，无额外成员关系 |
| C | `r5_boundary_caller_h7c6` | 不可登录，无高权限，非继承，仅 P/U 两条成员关系 |
| M | `r5_mat_writer_20261029_q1` | 不可登录，无高权限，非继承，无额外成员关系 |
| P | `r5_human_queue_login_20261030_q1` | 不可登录，无高权限，是五角色中唯一继承者；继承并可切换到 C，非管理 |
| U | `r5_untrusted_caller_login_20261030_q1` | 不可登录，无高权限，非继承；仅可切换到 C，非管理 |
| E | `r5_review_executor_20270101` | #1628 新增评审执行角色：`NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`，无任何角色成员关系（入/出均无），不是 API 账号的成员 |

#1628 的第 182 条迁移在存在该角色时校验其封存属性并把评审函数所有权及受限列权交给它；若角色缺失，迁移不会安装评审函数。因此演练和上线前必须核验其存在且属性、成员关系正确；缺失或不符直接停止。

### 四张表与允许权限

只限以下四张表、只限 `SELECT`、`INSERT`、`UPDATE`、`DELETE` 四种整表权限，且不改变原有许可、业务、触发器、RBAC、迁移或生产工作流：

| 表 | 核对列（来自对应迁移和 `schema.prisma`） |
|---|---|
| `public."UserLoginSecurity"` | `lastIssuedAt`, `loginValidFrom`, `phoneChangeHold`, `userId` |
| `public."MemberAccountGrantItem"` | `actorUserId`, `createdAt`, `grantedUserId`, `intentTag`, `memberId`, `operationHash`, `ordinal`, `reviewedAt`, `stage`, `verifiedAt` |
| `public."AttendanceSettlementWithdrawalReceipt"` | `activityId`, `actorUserId`, `createdAt`, `operationKey`, `requestHash`, `settlementRunId`, `settlementVersionId` |
| `public."AttendanceCorrectionStep"` | `actionCode`, `activityId`, `actorMemberId`, `actorUserId`, `baseClosureRevision`, `baseSettlementVersionId`, `correctionRequestId`, `createdAt`, `note`, `operationHash`, `previousAction`, `previousVersion`, `requestVersion`, `runStatus`, `settlementRunId`, `stageCode` |

预检同时核对 `public` schema、目标库名/OID、集群系统标识、四张表的 `public` schema 与精确列集合、表类型为普通表/分区表；拒绝已有 `GRANT OPTION`、`PUBLIC` 权限、额外表级权限及非四类列权限。任何一项缺失、歧义或环境不符即停止。脚本生成的功能权限不会创建角色或更改角色属性。

### 三条迁移及先后顺序

`_prisma_migrations` 账本必须存在、无未完成或已回滚迁移，并按应用顺序（`started_at`）精确包含以下三条，名称、先后和 SHA-256 均须匹配：

| 顺序 | 迁移名 | SHA-256 |
|---|---|---|
| 1 | `20270101031800_completed_correction_steps` | `6c4486a865268530cc08cd0f18bf8ec6548ba7475cf8a42299fc3a9b201f22c8` |
| 2 | `20270101031900_trusted_correction_review` | `385d8991883f3435edcfd57a295fa2968c6175c452fbfb38a7c9ee3dc43add09` |
| 3 | `20270101133500_activity_initiation_mode` | `ca0c41fd98023ebe2d7c9cd1ba84394d7ed0cf5aea6d3631bf8965acad9c2f09` |

前两条来自 #1628（考勤更正步骤表及可信评审执行），第三条来自 #1625（部门发起资格与复制草稿日期，迁移 `20270101133500`）。顺序不符、缺项、校验和不符、未完成或已回滚即停止，不重放、不手工改账本。

## 身份输入示例

所有模式从标准输入读取 JSON。基础身份文件示例（目标库/账号已锁定；OID、集群和审批编号须按实际审批填写，不写入连接串或密钥）：

```json
{
  "identity": {
    "database": "srvf_production",
    "databaseOid": 123456,
    "cluster": "<经审批的集群 system_identifier 十进制字符串>",
    "schema": "public",
    "apiRole": "srvf_core_private_api"
  }
}
```

仅 `grant-sql` 与 `rollback-sql` 还要求 `identity.approvalReference` 为审批编号；缺少或格式不符即拒绝生成。

## 演练流程（只读差异，不授权）

1. 生成只读预检 SQL：

   ```sh
   pnpm exec tsx scripts/runtime-role-three-table-acl.ts check-sql \
     < identity.json > check.sql
   ```

2. 由维护者用现有受信观察连接在目标库运行（`-XAtq` 只让回执输出到标准输出；禁止把连接串写入命令行或记录）：

   ```sh
   psql -XAtq -v ON_ERROR_STOP=1 -f check.sql > receipt.json
   ```

   预检事务是 `REPEATABLE READ READ ONLY`，末尾 `ROLLBACK`。输出 JSON 回执后若未就绪会以非零退出并在错误输出说明：角色/账号/库/schema/表结构/迁移顺序/账本缺失或冲突即停止，不在检查中创建角色或补权；若仅为四表权限缺口，保存回执进入只读演练输出差异。回执包含数据库/OID/集群、六个角色及成员关系、API 账号属性、四表精确列、有效/直接/授权转授及 `PUBLIC` 权限、三条迁移顺序与校验和、`otherObjects` 摘要和 `ready`。

3. 把 `identity` 与 `receipt.json` 组装为 `{ "identity": ..., "snapshot": ... }`，运行演练：

   ```sh
   pnpm exec tsx scripts/runtime-role-three-table-acl.ts drill \
     < drill-input.json > drill-result.json
   ```

   演练只校验角色、目标库、schema、API 账号、四表结构和迁移顺序，并输出缺失/已具备权限、未来一次性补齐清单、精确回退清单及迁移顺序；`executableSql` 恒为 `null`，不输出 GRANT/REVOKE 执行稿，不修改数据库。结构缺项或迁移顺序不符直接报错停止；四表权限缺口作为差异列出。

## 正式上线流程（只读核验，缺项停止）

正式上线前使用**同一只读预检**，不以演练差异代替放行：

```sh
pnpm exec tsx scripts/runtime-role-three-table-acl.ts launch \
  < launch-input.json > launch-result.json
```

`launch` 在校验六个角色、目标库、schema、指定 API 账号、四表结构、三条迁移顺序及 `ready` 后，才输出就绪结果；任一角色/账号/库/schema/表/迁移缺失或顺序不符、属性或环境不符、权限缺口、已有转授或 `PUBLIC` 冲突都会失败退出。**失败即停止上线准备，转未来独立审批的一次性补齐流程；不得在安装、启动、CI、部署前检查或迁移中自动加权。**

如已取得新回执用于比较前后差异，可将 `{ "identity": ..., "before": ..., "after": ... }` 交给 `diff` 子命令；它只允许四表四种权限的精确增减，任何额外对象摘要变化或范围外许可变化都会报错。`check`、`grant`、`rollback` 的快照查询都包含 `ready`，回执可直接用于 `diff`。

## 未来一次性补齐（独立、显式、需另批）

只有维护者另行明确批准、确定审批编号并完成独立复核后，才可生成一次性补齐事务。**本任务未执行以下任何步骤，也未向任何流程接入自动调用。**

```sh
# 仅在 identity 中填入本次独立审批编号后
pnpm exec tsx scripts/runtime-role-three-table-acl.ts grant-sql \
  < grant-input.json > grant.sql
```

审核并保存 `grant.sql` 摘要，由授权的数据库操作者在目标库以独占窗口、现有安全注入方式运行：

```sh
psql -X -v ON_ERROR_STOP=1 -f grant.sql > grant-receipt.json
```

生成的事务只做以下事情：

- 校验目标库名/OID/集群、六角色、schema、指定 API 账号、四表结构、三条迁移及其他对象摘要与冻结基线一致；基线中既有但非计划内的权限若丢失或变化立即拒绝；
- 仅对基线中确实缺失的 `SELECT`/`INSERT`/`UPDATE`/`DELETE` 发出静态、精确到表名的 `GRANT`；不出现 `GRANT OPTION`、`PUBLIC`、`SUPERUSER`、全库、未来对象、其他表、角色创建/修改或权限转授；
- 已全部具备时重复执行同一 `grant.sql` 为幂等无操作（`added: []`），并发或半途漂移则整笔回滚；
- 输出含审批编号、计划/实际新增、前后完整状态（含 `ready`）和 `otherObjects` 不变校验的 JSON 回执，便于前后差异核对。

若 `drill` 显示无缺失，`grant-sql` 会拒绝生成（不需要补齐）。补齐后必须重新运行只读 `check-sql`、`drill` 和 `launch`。

## 精确回退（未来独立审批）

回退以**原补齐前基线回执**和独立审批编号生成，仅撤回该次基线中缺失、即本次可能新增的精确权限：

```sh
pnpm exec tsx scripts/runtime-role-three-table-acl.ts rollback-sql \
  < rollback-input.json > rollback.sql
psql -X -v ON_ERROR_STOP=1 -f rollback.sql > rollback-receipt.json
```

回退事务只对四张表发出 `REVOKE ... RESTRICT`，仅包含原基线缺失清单；**基线中已存在的权限不会进入回退清单**，其他对象、角色成员、schema/库权限、触发器与业务数据不触碰。若基线既有非计划权限丢失或状态漂移则整体拒绝。重复运行同一回退在已全部撤回时为幂等无操作（`revoked: []`）；出现部分状态或其他变更则整笔拒绝。回退后同样重新只读核对。

## 含全量队员数据的副本库联验步骤

后续联验不再只用空库或合成夹具，必须在**含全量队员数据的副本库**上进行；本次只编写清单和离线测试，不连接或复制真实数据。

1. **建立隔离副本。** 从经核对的生产备份恢复为独立副本库，使用同版本 PostgreSQL 与独立集群/实例，禁止公网入口和外发通道，停止工作器、定时投递及外部集成；记录来源备份标识与时间、目标集群系统标识、数据库名/OID、恢复校验结果和数据摘要（只记录计数/摘要，不把真实队员明细复制进仓库或工单）。
2. **先核副本基线与全量数据。** 核对目标库、迁移账本、六角色、API 账号、四表结构和基线权限，确认全量队员数据已恢复且与来源一致；缺失、脱敏不明、数据不完整或环境不符即停止。
3. **按顺序核对三条迁移。** 在副本上按审批演练从既有版本升级或回放 `20270101031800_completed_correction_steps` → `20270101031900_trusted_correction_review` → `20270101133500_activity_initiation_mode`；每次核对校验和、执行顺序与账本状态，随后用 `check-sql`/`drill`/`launch` 确认迁移顺序和权限差异。顺序不符、缺项或校验失败即停止，不跳过、不重放。
4. **核对角色与 API 权限。** 确认 `r5_review_executor_20270101` 与五个 R5 封存角色属性、成员关系符合要求，`srvf_core_private_api` 对四表的权限差异与回执一致；如需演练一次性补齐/回退，只能在独立批准的副本上按 `grant-sql`/`rollback-sql` 预演并核对前后差异、幂等及既有许可保留，不得把副本草案当作生产批准。
5. **执行业务联验。** 在副本上用全量队员数据验证登录/续登与 `UserLoginSecurity`、开户批次复核 `MemberAccountGrantItem`、考勤更正步骤及可信评审执行、结算撤回回执 `AttendanceSettlementWithdrawalReceipt`、部门发起资格/复制草稿日期等流程；外部短信、企微等通道保持关闭，不把真实明细或凭据写入记录。记录脱敏后的请求号、计数、摘要和失败点，任一项不符保持关闭并停止。
6. **收尾与回退依据。** 保留副本身份、迁移账本、只读回执、差异和联验结果；正式生产补齐/回退仍各自另行审批，不以副本成功代替生产授权。

## 演练/上线检查表

- [ ] 目标库为已确认的 `srvf_production`，库 OID、集群系统标识与审批一致；`public` schema 存在；观察连接只读且不输出连接串/凭据。
- [ ] 六个数据库角色名称与固定名单完全一致：五个 R5 封存角色（仅 P 继承 C、P/U 为 C 成员且无管理权限，无额外成员）和 `r5_review_executor_20270101`（NOLOGIN/NOINHERIT、无高权限、无成员关系）。
- [ ] 受控生产 API 账号确认为 `srvf_core_private_api`，属性、成员关系、对象所有权与 schema/库权限符合限制。
- [ ] 四张表均在 `public`，列集合精确匹配迁移，无缺表、错表、额外表级权限、`GRANT OPTION` 或 `PUBLIC` 权限。
- [ ] `_prisma_migrations` 无未完成/已回滚记录，三条迁移按 `20270101031800` → `20270101031900` → `20270101133500` 顺序存在且校验和一致。
- [ ] 演练 `drill` 仅输出差异；正式上线 `launch` 仅在 `ready` 时通过，缺项或顺序不符停止。
- [ ] 含全量队员数据的副本库联验已完成并留证，未用合成夹具成果冒充全量副本联验。
- [ ] 一次性补齐与回退分别保留独立审批编号、独立复核、非生产验证与脱敏回执；未混入迁移、安装、启动、CI 或部署检查。
- [ ] 补齐/回退前后 `otherObjects` 摘要一致，既有非计划权限未丢失，既有触发器、RBAC、业务与生产工作流均未改动。
- [ ] 未在本次材料准备中访问生产、修改权限、增删角色、连接真实库、发布或迁移。

## 边界与已知缺口

- 五个 R5 封存角色及 `r5_review_executor_20270101` 的权威名称、属性和成员关系可在已跟踪文档以及 #1628/#1625 的有校验和迁移中独立核实；脚本不自行创建角色。
- 目标库 `srvf_production` 与生产 API 账号 `srvf_core_private_api` 已由本人确认并锁定；其他账号或库名一律拒绝生成。
- 既有文档通常要求最小列授权，本清单的一次性整表读写（含 `DELETE`）只作为本人另行明确批准的限定例外，范围严格限定为上述四张表和指定账号；默认检查、演练和上线核验仍只读，不扩大其他对象权限。若目标环境存在更严格既有契约或已有额外授权冲突，先停止并报缺口，不擅自收权或放宽。
- 副本库联验必须使用含全量队员数据的隔离副本；只读/脱敏证据留存，不能把真实明细带出。执行由未来获授权的维护者按现行安全流程完成；脚本本身永不触达数据库。以上未执行生产命令、授权、连接或发布。
