# SRVF — AI 协作规则

做业务或修 Bug 前，先查配对根的 `AGENTS.md` 和 `_cross-repo/README.md`，按需读五份地图中的相关章节、模块规则和技能。独立启动时从任务记录找三仓父目录及 `_cross-repo/SRVF 当前工程交接.md`，核对提交和回执。缺资料时标明未核项，不假定自动加载。

## 分层快测梯子

- 只改文档：运行 `git diff --check`，核对链接、路径和引用。若单测读取这份文档，再跑对应单测。
- 改代码：先跑 `pnpm typecheck:src`，再跑受影响的单文件单测（如 `pnpm test --runInBand --runTestsByPath src/modules/permissions/protected-role-codes.spec.ts`）和 `pnpm check:rbac`。
- 需要扩大检查时，`pnpm typecheck` 还覆盖测试和脚本。缓存 lint 用 `pnpm lint:cached`，跨文件规则以 CI 冷检查为准。
- 禁止在本机跑全量 E2E，包括会间接触发全量的 `pnpm agent:check:full`。全套交给 GitHub CI 并行跑。

## 已拍板不重做清单

- 活动报名不设贡献分门槛。
- E4 保持关闭。开发测试未经明确授权不得实发短信或企微消息。旧考勤单已退役，考勤看场次打卡事件和有效服务时段。
- 不使用 `.cursorignore`。默认检索范围由 `.ignore` 控制，查迁移、变更记录、测试夹具或生成客户端时指定路径。
- 协作规则统一写在各级 `AGENTS.md`，同目录 `CLAUDE.md` 只保留 `@AGENTS.md`。

## 工作方式

- 目标和验收以维护者确认的需求为准，按授权推进。核对实际代码、引用链和测试；冲突时说明差异。
- 查[环境边界](docs/current-state.md)和[交付流程](docs/process.md)。按任务查 `docs/reference/`、`docs/api-surface-policy.md` 和 `docs/ops/`。
- 不要求固定 Goal、PR 分级、lane、开工令牌或台账更新。多任务使用独立工作树，避免交叉改动。
- 不输出密钥、JWT、完整签名 URL 或个人敏感信息。新增敏感字段先明确业务用途、查看角色/掩码、保存期限/退队清理。
- 报告实际改动、验证结果及未完成项；局部通过不能写成全量通过，合并不能写成上线。

## 工具入口

环境版本、命令、CI 与发版流程见 [开发与交付](docs/process.md)。按上面的分层快测选择检查，
涉及 API 契约用 `pnpm agent:check:api`。按实际改动选择定向行为测试，隔离库和现场验收各留证据。

结构和授权声明的机器检查入口是 [ESLint 配置](eslint.config.mjs)、[仓库规则](eslint.harness.mjs)
与 CI 的 `pnpm check:rbac`。生成物检查及其适用范围见 [检查索引](docs/ai-harness/README.md)。

公共依赖变化须覆盖直接受影响模块。修改服务编排先固定既有行为回归。
行为契约变化须在授权范围内。审阅每处 snapshot 变化，保留已有业务断言。

## 实现边界与既定决策

- Service 执行业务判权，`AuthzDeclarationGuard` 校验访问声明。`RolesGuard` 保留兜底。
  `RbacService` 只读 GLOBAL，scope 不编码进权限码。代码审查对照实际资源、调用者身份和作用域。
  身份和权限每请求查库，禁止跨请求缓存、TTL 或 invalidate 正确性链。
- 多写、先查后写和管理员保护使用同一事务；计数守护与写入同事务。锁后重读权限和业务前置。
  软删查询用 `notDeletedWhere`；唯一性预查用 `findUnique`（含软删），详情用 `findFirst`。
- 沿六类职责边界分工。Presenter / QueryService / Policy / StateMachine / AuditRecorder / Effect
  的具体职责见 [架构边界](docs/architecture-boundary.md)。Presenter、Policy 不查库。
  Prisma 全局软删 extension 会改变显式查重语义，继续禁用。
- D-1：`contribution-rules` 属 System。D-5：App 准入为 memberId 非空且 User/Member 均 ACTIVE；
  capabilities 不是权限码，`/me/*` 与 `/my/*` 分离。D-6：App DTO 不派生自 Admin，
  L3 默认不返回（content 读面既有例外见 `docs/api-surface-policy.md` §9.6）。
- 保持 [会话与防枚举合同](docs/reference/auth-jwt-refresh.md) 及
  [认证模块约束](src/modules/auth/AGENTS.md)。我方可控耗时分支归一，上游耗时仅有界缓解，
  残余差异为已接受决策。第三方真实链仍须 T6 真机验证。
- 基础设施维持两个 cron；不自行新增 Redis、queue、LLM、vector、多租户或自动数据清理。
  既定业务行为及以上决策需维护者明确授权才能重开。

## 人工边界

- 不自动执行 `prisma migrate dev`、`migrate reset`、`db push`，不自动操作生产数据库、
  物理删除数据、批量回填或启用生产 Gate。已审查 migration 的生产 deploy 由维护者执行。
- 不 force push、`reset --hard`、强删分支/工作树或 `rm -rf` 非构建目录，不覆盖他人改动。
- 数据库、鉴权核心与 CI 控制面由 `harness/redzone.json` 定义最小审批范围。
  `Red-zone (trusted)` 只运行 base 上的裁判，维护者在 `harness-review` 审批；AI 不代点。
  本地设置中的危险命令限制是补充，不假定每个 Agent 都支持 hooks。
- 未获授权不合并、发布或部署。发版按 `docs/process.md` 的两段命令执行。

历史规则与台账全文：`git show harness-v3-final:<原路径>`；恢复时只读所需片段，不将旧流程重新作为现行要求。
