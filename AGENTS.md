# SRVF 后端协作规则

先确认谁对哪个对象做什么、预期改变什么、失败时哪些数据必须不变。从真实入口追到业务判断、写入、返回和现有测试。需求以维护者确认为准，发现冲突先核版本与事实。不要把其他工作树中的方案当成本版行为。

## 分层快测梯子

- **文档**跑 `git diff --check`，核对链接、路径、命令及读取该文档的测试。
- **改代码**先复现，修错补能识别原问题的用例。跑 `pnpm typecheck:src`、受影响单测和 `pnpm check:rbac`。例如 `pnpm test --runInBand --runTestsByPath src/modules/activities/activity-publish-review-state-machine.spec.ts`。改脚本或测试再跑 `pnpm typecheck`。快速 lint 用 `pnpm lint:cached`，跨文件规则以冷检查为准。
- **按风险补验**改公共依赖覆盖直接使用者，重排流程先锁定原行为。变更行为契约需授权，审阅每处 snapshot 变化，保留业务断言。写操作核对有权、越界、重复请求和失败后的实际记录。模拟、隔离库、现场分开报告。
- **本机禁止全量 E2E**，包括会间接触发全量的 `pnpm agent:check:full`。全套交给 GitHub CI 并行跑。

## 已拍板不重做清单

- 活动报名不设贡献分门槛。旧考勤单已退役，考勤看场次打卡事件和有效服务时段。E4 关闭，未经明确授权不得实发短信或企微消息。
- 不用 `.cursorignore`。默认检索由 `.ignore` 控制，查迁移、变更记录、夹具或生成客户端时指定路径。规则写在各级 `AGENTS.md`，同级 `CLAUDE.md` 仅引用 `@AGENTS.md`。

## 工作方式

- 先查 `git status -sb`、`git worktree list` 和原任务进度。配对开发先查父目录 `AGENTS.md`、`_cross-repo/README.md` 相关地图和交接，单仓从本仓入口和测试查起。缺配对信息标未核实，独立部分继续。并行写入用独立工作树，共享文件指定一人改。
- 查[环境边界](docs/current-state.md)、[交付流程](docs/process.md)和相关模块规则。按需查 `docs/reference/`、`docs/api-surface-policy.md` 和 `docs/ops/`。沿用原授权与完成条件，无需另设固定 Goal、PR 分级、开工令牌或台账。
- 不输出密钥、JWT、完整签名 URL 或个人敏感信息。新增敏感字段先明确用途、可见角色、掩码、保存期限及退队清理。
- 交接报告可验证的结果、实际版本、未完成项。独立复核看原需求与同版证据。局部测试、组合联调、合并、部署及现场验收分别记录。

## 工具入口

- **推送前必跑** `bash scripts/prepush-check.sh`：一键串联权限清单摘要（`pnpm docs:authz && pnpm docs:authz:check`）、权限说明绑定（`pnpm exec tsx scripts/check-permission-surface-binding.ts`）、验收索引核对（`activity-business-overhaul-acceptance.spec.ts`）、类型检查（`pnpm typecheck`）、格式检查（Prettier 全仓 `--check`、改动 TS 的 ESLint、`git diff --check`）。任一步失败即停；它不替代受影响模块的定向测试与 GitHub CI 冷 lint、E2E。
- 接口变化跑 `pnpm agent:check:api`。核对三仓生成物用 `pnpm contract:report ../SRVFApp ../srvf-admin-web`。按提交联调时在开始和结束做[组合核对](docs/process.md#三仓组合核对)，换版后重验受影响项。
- 判权和结构约束见 [ESLint 配置](eslint.config.mjs)、[仓库规则](eslint.harness.mjs)与 `pnpm check:rbac`。生成物检查见[检查索引](docs/ai-harness/README.md)。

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
- 提交、推送、开 PR、合并、发布或部署分别按已获授权执行。发版按 `docs/process.md` 的两段命令执行。

历史规则与台账全文：`git show harness-v3-final:<原路径>`；恢复时只读所需片段，不将旧流程重新作为现行要求。
