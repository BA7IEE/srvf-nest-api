# 生产演练与上线前的五角色及三表权限核对

本清单用于后续生产演练（drill）和正式上线（launch）前的只读核对，并预留一份**未来另行明确批准才可执行**的一次性三表读写补齐材料。本次只交付离线脚本、SQL 生成器、清单和合成测试；**不连接真实库、不创建角色、不授权、不发布、不迁移**。

工具是离线编译器 `scripts/runtime-role-three-table-acl.ts`。它不读取环境变量、连接串、`.env` 或数据库，不调用 Prisma/pg 驱动，没有执行或 `--apply` 入口。它只根据显式 JSON 身份输入生成只读预检 SQL、演练差异 JSON、上线就绪判断，以及带审批编号的一键事务 SQL 草稿。SQL 始终由维护者按其现有安全通道另交 `psql` 审核执行。

## 权威对象与范围

### 五个角色

以下固定名称来自已跟踪的 [R5 安装说明](r5-human-correction-installation.md#迁移与角色) 与第 155 条迁移 `prisma/migrations/20261031223000_r5_correction_set_materialization/migration.sql`；脚本按该名单核对存在性、不可登录、无超级用户/建库/建角色/复制/绕过 RLS，以及仅 P 继承 C 和 U 仅可切换到 C 的既有成员关系。**缺任一角色、名称/OID 不明或属性、成员关系不符即停止，不创建角色，也不修改角色。**

| 代号 | 固定角色 | 核对要点 |
|---|---|---|
| O | `r5_boundary_owner_h7c6` | 不可登录，无高权限，非继承，无额外成员关系 |
| C | `r5_boundary_caller_h7c6` | 不可登录，无高权限，非继承，仅 P/U 两条成员关系 |
| M | `r5_mat_writer_20261029_q1` | 不可登录，无高权限，非继承，无额外成员关系 |
| P | `r5_human_queue_login_20261030_q1` | 不可登录，无高权限，是唯一继承者；继承并可切换到 C，非管理 |
| U | `r5_untrusted_caller_login_20261030_q1` | 不可登录，无高权限，非继承；仅可切换到 C，非管理 |

### 受控的生产 API 数据库账号

已跟踪文档只以 **N** 表示“既有普通应用账号 / 普通 API 数据库身份”，其确切生产账号名尚需维护者按部署审批记录核对（见 [贡献提醒交接](../handoff/contribution-milestone-reminders.md) 与 [协助换号说明](../reference/member-login-phone.md#已有数据库与回退)）。因此：

- 身份输入必须由审批记录显式给出 `apiRole` 精确名称；脚本不猜名字，不把 `srvf_dp_acceptance_runtime`、`t63_api`、`ordinary_api` 等测试/候选/示例身份当作生产账号。
- 核对账号存在且可登录，不得是超级用户、建库、建角色、复制、绕过 RLS、对象所有者、持有角色成员关系或具备 schema CREATE；也不得是五位封存角色之一。不符即停止。
- 只针对这一个指定账号补齐，不向其他角色、`PUBLIC` 或未来对象授权。

### 三张表与允许权限

只限以下三张表、只限 `SELECT`、`INSERT`、`UPDATE`、`DELETE` 四种整表权限，且不改变原有许可、业务、触发器、RBAC、迁移或生产工作流：

| 表 | 核对列（来自对应迁移和当前 `schema.prisma`） |
|---|---|
| `public."UserLoginSecurity"` | `lastIssuedAt`, `loginValidFrom`, `phoneChangeHold`, `userId` |
| `public."MemberAccountGrantItem"` | `actorUserId`, `createdAt`, `grantedUserId`, `intentTag`, `memberId`, `operationHash`, `ordinal`, `reviewedAt`, `stage`, `verifiedAt` |
| `public."AttendanceSettlementWithdrawalReceipt"` | `activityId`, `actorUserId`, `createdAt`, `operationKey`, `requestHash`, `settlementRunId`, `settlementVersionId` |

预检同时核对 `public` schema、目标库名/OID、集群系统标识、三张表的 `public` schema 与精确列集合、表类型为普通表/分区表；拒绝已有 `GRANT OPTION`、`PUBLIC` 权限、额外表级权限及非四类列权限。任何一项缺失、歧义或环境不符即停止。脚本生成的功能权限不会创建角色或更改角色属性。

## 输入身份（不含连接串、口令或密钥）

所有模式从标准输入读取 JSON。基础身份文件示例（尖括号占位必须在审批时填实，不能留在生产记录里）：

```json
{
  "identity": {
    "database": "<经审批的目标库名>",
    "databaseOid": 123456,
    "cluster": "<经审批的集群 system_identifier 十进制字符串>",
    "schema": "public",
    "apiRole": "<经审批的唯一生产 API 数据库账号>"
  }
}
```

仅 `grant-sql` 与 `rollback-sql` 还要求 `identity.approvalReference` 为审批编号；缺少或格式不符即拒绝生成。工具只输出 SQL 和核对结果，不保存任何凭据。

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

   预检事务是 `REPEATABLE READ READ ONLY`，末尾 `ROLLBACK`。输出 JSON 回执后若未就绪会以非零退出并在错误输出说明：角色/账号/库/schema/表结构缺失或冲突即停止，不在检查中创建角色或补权；若仅为三表权限缺口，保存回执进入只读演练输出差异。回执包含数据库/OID/集群、五角色及成员关系、API 账号属性、三表精确列、有效/直接/授权转授及 `PUBLIC` 权限、`otherObjects` 摘要和 `ready`。

3. 把 `identity` 与 `receipt.json` 组装为 `{ "identity": ..., "snapshot": ... }`，运行演练：

   ```sh
   pnpm exec tsx scripts/runtime-role-three-table-acl.ts drill \
     < drill-input.json > drill-result.json
   ```

   演练只校验角色、目标库、schema、API 账号和三表结构，并输出缺失/已具备权限、未来一次性补齐清单及精确回退清单；`executableSql` 恒为 `null`，不输出 GRANT/REVOKE 执行稿，不修改数据库。结构缺项会直接报错停止；三表权限缺口作为差异列出。

## 正式上线流程（只读核验，缺项停止）

正式上线前使用**同一只读预检**，不以演练差异代替放行：

```sh
pnpm exec tsx scripts/runtime-role-three-table-acl.ts launch \
  < launch-input.json > launch-result.json
```

`launch` 在校验五角色、目标库、schema、指定 API 账号、三表结构和 `ready` 后，才输出就绪结果；任一角色/账号/库/schema/表缺失、属性或环境不符、权限缺口、已有转授或 `PUBLIC` 冲突都会失败退出。**失败即停止上线准备，转未来独立审批的一次性补齐流程；不得在安装、启动、CI、部署前检查或迁移中自动加权。**

如已取得新回执用于比较前后差异，可将 `{ "identity": ..., "before": ..., "after": ... }` 交给 `diff` 子命令；它只允许三表四种权限的精确增减，任何额外对象摘要变化或范围外许可变化都会报错。

## 未来一次性补齐（独立、显式、需另批）

只有维护者另行明确批准、确定生产账号名/目标库/审批编号并完成独立复核后，才可生成一次性补齐事务。**本任务未执行以下任何步骤，也未向任何流程接入自动调用。**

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

- 校验目标库名/OID/集群、五角色、schema、指定 API 账号、三表结构及其他对象摘要与冻结基线一致；
- 仅对基线中确实缺失的 `SELECT`/`INSERT`/`UPDATE`/`DELETE` 发出静态、精确到表名的 `GRANT`；不出现 `GRANT OPTION`、`PUBLIC`、`SUPERUSER`、全库、未来对象、其他表、角色创建/修改或权限转授；
- 已全部具备时重复执行同一 `grant.sql` 为幂等无操作（`added: []`），并发或半途漂移则整笔回滚；
- 输出含审批编号、计划/实际新增、前后完整状态和 `otherObjects` 不变校验的 JSON 回执，便于前后差异核对。

若 `drill` 显示无缺失，`grant-sql` 会拒绝生成（不需要补齐）。补齐后必须重新运行只读 `check-sql`、`drill` 和 `launch`。

## 精确回退（未来独立审批）

回退以**原补齐前基线回执**和独立审批编号生成，仅撤回该次基线中缺失、即本次可能新增的精确权限：

```sh
pnpm exec tsx scripts/runtime-role-three-table-acl.ts rollback-sql \
  < rollback-input.json > rollback.sql
psql -X -v ON_ERROR_STOP=1 -f rollback.sql > rollback-receipt.json
```

回退事务只对三张表发出 `REVOKE ... RESTRICT`，仅包含原基线缺失清单；**基线中已存在的权限不会进入回退清单**，其他对象、角色成员、schema/库权限、触发器与业务数据不触碰。重复运行同一回退在已全部撤回时为幂等无操作（`revoked: []`）；出现部分状态或其他变更则整笔拒绝。回退后同样重新只读核对。

## 演练/上线检查表

- [ ] 五角色名称与固定名单完全一致，均不可登录、无高权限；仅 P 继承 C、P/U 为 C 成员且无管理权限，无额外成员。
- [ ] 目标库名、数据库 OID、集群系统标识与审批一致；`public` schema 存在；观察连接只读且不输出连接串/凭据。
- [ ] 受控生产 API 账号名取自审批记录而非测试/候选身份；账号属性、成员关系、对象所有权与 schema/库权限符合限制。
- [ ] 三张表均在 `public`，列集合精确匹配迁移，无缺表、错表、额外表级权限、`GRANT OPTION` 或 `PUBLIC` 权限。
- [ ] 演练 `drill` 仅输出差异；正式上线 `launch` 仅在 `ready` 时通过，缺项停止。
- [ ] 一次性补齐与回退分别保留独立审批编号、独立复核、非生产合成验证与脱敏回执；未混入迁移、安装、启动、CI 或部署检查。
- [ ] 补齐/回退前后 `otherObjects` 摘要一致，既有许可、既有触发器、RBAC、业务与生产工作流均未改动。
- [ ] 未在本次材料准备中访问生产、修改权限、增删角色、连接真实库、发布或迁移。

## 边界与已知缺口

- 五角色权威名单可在已跟踪文档和迁移中独立核实；生产 API 账号的**确切名称**未在已跟踪正式文档中给出，必须由本次未来审批显式提供，不在脚本或仓库中硬编码或猜测。
- 既有文档通常要求最小列授权，本清单的一次性整表读写（含 `DELETE`）只作为本人另行明确批准的限定例外，范围严格限定为上述三张表和指定账号；默认检查和演练仍只读，不扩大其他对象权限。若目标环境存在更严格既有契约或已有额外授权冲突，先停止并报缺口，不擅自收权或放宽。
- 执行由未来获授权的维护者按现行安全流程完成；脚本本身永不触达数据库。以上未执行生产命令、授权、连接或发布。
