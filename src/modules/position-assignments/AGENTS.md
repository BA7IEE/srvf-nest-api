# position-assignments — 本地铁律

> 全局规则读 [`/AGENTS.md`](../../../AGENTS.md)。本文件只记录任职执行容易回归的当前事实。

## 单一 policy 与锁序

- [`position-assignment-policy.ts`](position-assignment-policy.ts) 是新任命时职务规则的唯一执行点。`create` 与 `preview` 共用它;preview 不取写锁,只是时点建议,最终以 create 为准。
- 写路径在同一事务内按 `Member → OrganizationPosition → matching OrganizationPositionRule` 锁序执行。职务有具体组织限定时再对目标组织加共享锁，复核 ID、状态、类型及秘书处编码。锁后核对操作人权限、已有任职与职数。不得改回 count 后裸 insert。
- Member 锁与 offboard/revoke 共用 `lockMemberLifecycle`;同一人跨职务并发任命必须串行。Position 锁按职务全局串行其各组织的人数上限重算。

## 字段执行口径

- 新任命同时要求 Position 与 matching Rule 都是 `ACTIVE`;停用只禁止新任命,不追溯撤销已有 assignment,也不直接翻转 AuthzService 已有任职口径。
- 人数上限是严格交集:`Position.allowMultiple=false` 等价于上限 1,再与 `Rule.maxCount` 取较小值;`maxCount=null` 表示规则层不限。上限命中保持既有 `32023`。
- 兼任是严格交集:新任职的 `Position.allowConcurrent && Rule.allowConcurrent` 必须为真,且每个已有任职的 Position/Rule 也必须允许兼任;任一方禁止就返回既有 `32024`。既有任职只读其 allowConcurrent,Position/Rule 后续停用或软删不追溯扩成全局禁令;matching Rule 真缺失、无法判定时仍 fail-close。
- `Rule.requireMembership=true` 按 MembershipTermStateMachine 的“当前有效”口径查本组织或 closure 祖先归属;SUSPENDED/ENDED/未生效归属不算。
- 具体组织限定与类型规则取交集。仅秘书长、副秘书长、秘书处主管要求 SEC 本处有效 PRIMARY 或 SECONDARY。上级、临时、支援或关闭 requireMembership 均不能代替它。无对应真实关系继续拒绝，不自动变动归属或授权。
- `Rule.required/minCount` 当前是 advisory/reserved:写配置时校验语义一致,但不阻断 revoke/offboard 或人员安全。没有补位/合规工作流前不得伪造下限 enforcement。
- Rule PATCH 在合并现值前先锁定该 Rule 行,避免并发局部更新各自校验通过后组合出非法基数。

## 保持不变的边界

- 组织限定通过职务定义和已有入口配置，不新增权限或审计事件。`rank/isLeadership/categoryCode` 仍是排序/元数据;assignment 没有 update 端点。
- `isConcurrent` 仍是公告回填标记,不能用它绕过 Position/Rule 的兼任约束。
- 撤销必须先锁 Member 后重读 assignment;required/minCount 不得被加到撤销或 offboard 守卫。
- preview 必须镜像 create 的 Member.ACTIVE 前置条件并继续收集完整 violations;不得只 select member.id 或因 inactive 提前返回。

## Validation

- `pnpm test -- position-assignment-policy position-assignments positions`
- `pnpm test:e2e -- positions\\.e2e-spec position-assignments\\.e2e-spec position-assignment-policy-concurrency members-offboard`
- 真并发 spec 必须保持两套独立 Nest app/Prisma pool 与 PostgreSQL 锁等待编排;除 maxCount/同成员双请求外,还要分别保留 Position 更新-vs-任命、Rule 更新-vs-任命 barrier,确保单删任一配置行锁都会失败;不得降级成串行 `Promise.all` 表演。
