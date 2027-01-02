# 成员建档与关联账号判权的部署预检

> T 系列目录保留当时的权限、回执和失败记录。退役站点不得重新接入。T26 的两份旧站脚本仅在[原快照](https://github.com/BA7IEE/srvf-nest-api/blob/1b47ac917285798a9009857dedba32836a7f7c3b/docs/ops/runtime-acl/t26/README.md)中追溯。T38 和单场试运行的脚本参与原证据校验，禁止照旧址执行。当前范围查[首发进度](../../stage1/PROGRESS.md)。

在应用流量切入前，用目标数据库连接执行以下只读预检。runtime_role 填应用实际连接角色。退出非零时检查部署角色契约及业务启用范围，再由维护者审核修正。该命令仅核验已验证的必要列权限；更宽的历史权限需另行对照部署 ACL 基线。

    psql -X -v ON_ERROR_STOP=1 -v runtime_role=实际运行角色 -f docs/ops/runtime-acl/check-member.sql

候选库曾在建档、绑定行锁、普通角色判权上分别缺少 Member 列权限及两张组织关系表的读取权限。数据库角色代表共用连接身份，应用角色由每请求的 RBAC/资源范围判定。预检不写 ACL，也不分配应用权限。正式环境应使用相应环境的角色与启用功能重新验证。保留授予来源和变更前列 ACL，撤销仅覆盖本次新增。

跨活动创建、报名、考勤、结算与通知的静态调用并非单一运行角色的授权清单。尤其后台处理者、受控数据库写入器和人工作业须按真实入口及部署身份拆分验证。不得按模块名或缺口数量批量赋权。

## 数据库角色与四表读写

生产演练和正式上线前还须按[数据库角色与四表权限核对清单](../runtime-role-three-table-acl.md)执行离线生成的只读预检：核对已确认目标 `srvf_production`、生产 API 账号 `srvf_core_private_api`、`public` schema、五个封存角色（含 `r5_boundary_caller_h7c6`）及 `r5_review_executor_20270101`、`UserLoginSecurity`、`MemberAccountGrantItem`、`AttendanceSettlementWithdrawalReceipt`、`AttendanceCorrectionStep` 四表结构、三条迁移顺序及 `SELECT`、`INSERT`、`UPDATE`、`DELETE`。缺项、顺序不符或环境不符即停，不创建角色；联验在含全量队员数据的副本库进行，一次性整表补齐仅作为未来另行批准的独立步骤，默认检查和演练不写库。

## 正式环境采用条件

先在 API 正常数据库连接上核实 current_database() 和 current_user，再以同目标、同角色运行检查。独立列清单仅衡量候选历史增量。其他列已有 UPDATE 也可能满足行锁；拥有整表权限也能通过列测试。应独立审计角色继承、PUBLIC 与整表直接授权。Member 读回、编号预留、账号绑定、审计、应用权限目录及业务范围需要单独验证。四组列检查成功不能签发业务上线结论。

普通队员临时归属与活动草稿的实测边界见 [T26](t26/README.md)。正式环境应先确认启用契约，再对进入的事务分别检查真实数据库执行角色及最小授权。部署方不应从静态扫描推导 GRANT。

本人参与记录页部署前还须核对已入账明细的分页与计数读面。预检按 API 真实运行角色返回 15 个列权限的明细。T49 保存了候选差额、逐列拒绝见证和仅撤新增的边界。[本人参与账本部署合同](t49/README.md)
