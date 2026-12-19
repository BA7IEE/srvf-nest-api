# 逐段时长更正的首发安装与验证

适用于首次上线、没有存量更正任务的目标。安装、启用账号、放行流量是不同操作，均需相应授权。未完成下列核对时保持关闭。

## 迁移与角色

只在受控环境对已备份的指定库执行 `pnpm exec prisma migrate deploy`。保留第 1 至 168 条的原字节。第 155 条建立来源和默认拒绝的预检函数。第 169 条新增 `HumanCorrectionJobItem`，把专用账号原有的 13 列读、11 列新增、6 列更新权限等量移过来。普通任务继续用 `ActivityBatchJobItem`。发现已有更正任务、列权不符或专用账号已开放登录会中止。无历史数据转换，不重置、不补录。

第 155 条要求预先具备五个封存角色。它们都不能登录，不能有超级用户、建库、建角色、复制或绕过行权限的能力。只有 P 继承。仅允许 P 和 U 作为 C 的成员，均能切换到 C，均不能管理成员，只有 P 继承 C。

| 代号 | 固定角色 | 用途 |
|---|---|---|
| O | r5_boundary_owner_h7c6 | 受控对象的所有者 |
| C | r5_boundary_caller_h7c6 | 执行受控函数 |
| M | r5_mat_writer_20261029_q1 | 仅拥有指定写入函数，整个集群只允许这一处所有权 |
| P | r5_human_queue_login_20261030_q1 | 受限的更正连接 |
| U | r5_untrusted_caller_login_20261030_q1 | 独立认证和拒绝对照，不能处理任务明细 |

N 是既有普通应用账号。首发来源模型要求 N 可读写普通业务表，没有授权转授、角色成员或对象所有权，不可执行四个更正函数，不可读写专用明细。不得为通过检查授予新权限。不要在同一集群复制 M 拥有的函数，恢复演练使用独立集群。

### 变更前的恢复点

首发前应在隔离的同版本集群用一致的物理备份演练恢复，校验恢复后的目标身份、迁移记录、受控对象定义、角色及授权，再启动旧镜像验证。跨主机共享集群不得整体覆盖恢复。逻辑导出可用于额外核查数据，单靠 `pg_dump` 和 `pg_restore` 不能证明能恢复受控目录。重建表可能重排列号、约束表达式或授权顺序，导致已锁定的目录不再匹配。遇到差异应暂停，不能修改预期摘要来迁就恢复结果。

## 目标与来源

安装记录使用 v2，绑定五个角色的名称和 OID。任何一项改变都要重新审核。历史 q1 测量清单和原单一回执只供追溯，不作为本次认证或运行依据。当前 CI 使用独立的 `r5-ci-authentication.py` 认证夹具，首发另验 N、P 的 HTTP 连接与专用工作器。

用锁定版本的源码及依赖运行 `pnpm exec ts-node --transpile-only scripts/r5-correction-installation.ts`，末尾加下表中的一个参数。工具从标准输入读取 JSON，仅生成材料，不连库。预期定义从经校验的迁移和源码生成，禁止用目标库的实测目录作为预期目录。

输入的 `identity` 含 `database`、`databaseOid`、`cluster`（系统标识十进制字符串）、`roles`（上表精确角色名到 OID）、`ordinaryRole`（`name` 和 `oid`）及 `approvalReference`。对照审批记录独立核实这些标识。测试用的固定库名只允许用于 CI。切勿在输入中放入连接串或密钥。

| 参数 | 产物及使用条件 |
|---|---|
| `plan` | 生成目标摘要和安装 SQL 摘要。由审核者独立核对并封存，不能从运行中的安装文件反算审批值。 |
| `sql` | 输出单次安装事务。核对摘要和目标后另行授权执行。要求迁移账本一致、原函数未绑定、无更正申请。只清理已被整表权限或公共用法覆盖的普通账号重复授权，保留实际权限。核对全部目录、函数正文并以 C 运行预检，任何不符即回滚。 |
| `record` | 对应安装和认证都已独立核实后才生成记录。另传 `proofs.installation` 和 `proofs.authentication`，各含 `reference`、`sha256`、`targetSha256`，另有 `proofs.credentialBindingReference`。工具检查结构及目标，不能替代回执真实性审核。 |

绑定后再按受控流程限定 P、U 的登录来源和有效期，核对真实认证成功、错误凭据拒绝、U 无明细权限和 P 无普通明细权限。不要给应用安装者连接。将两份不同回执与安装材料分别留存。计算记录文件原始字节的 SHA-256。记录须为绝对路径的普通文件，不可用符号链接，最大 2 MiB，运行用户只读。附带的 [JSON](r5-human-correction-installed-record.example.json) 是故意不能启用的模板。

## 运行与恢复

- 默认 `ACTIVITY_HUMAN_CORRECTION_BACKGROUND_MODE=off`，不创建专用连接。启用逐段更正的 HTTP 和专用工作器使用 `first-launch`，同时需要 `ACTIVITY_HUMAN_CORRECTION_INSTALLED_RECORD_PATH`、`ACTIVITY_HUMAN_CORRECTION_INSTALLED_RECORD_SHA256` 和独立审批的 `ACTIVITY_HUMAN_CORRECTION_TARGET_SHA256`。不能只换库名或只改安装记录。
- `node dist/main.js` 使用 N 的 `DATABASE_URL` 和 P 的 `HUMAN_CORRECTION_DATABASE_URL`。同一主机、端口、目标库，显式分配总计最多 5 个连接，例如 4 和 1。P 连接用 URL 编码的 `options=-c role=r5_boundary_caller_h7c6`，N 不得夹带切换角色参数。启动时核对真实会话、库、集群及权限，更正事务仍逐次核验来源、身份和任务租约。拒绝后不得回退到其他连接。
- 专用工作器只给 P，运行 `node dist/notification-outbox-worker.js --human-correction-only`。也可用 `node dist/storage-consistency-worker.js --human-correction-only` 替代，只选一个。通用任务与存储工作器用 N，保持更正开关关闭，不分发 P。保留原先的存储启动校验、连接预算和业务超时。
- 正式配置原件保持原属主和权限。向每个进程投影仅运行用户可读的配置，明确指定受信代理和维护位。切换前验正常、维护、恢复、重启和干净停机，覆盖 HTTP、普通任务、专用任务及存储工作器。网关需覆盖原 240 秒大批准备请求，停机宽限需容许正在执行的任务结束。维护位只保护考勤和结算，需要另行隔离其他写入及外发。
- 预检不符先停。若尚无新写入，可在隔离环境从变更前的备份恢复原版并验证。已有新写入须先保全增量，不能拿旧库直接覆盖。恢复到另一库或集群时，原目标审批和记录不能照搬，有已生效数据时禁止重放首次安装。
