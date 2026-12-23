# 测试指南

E2E 跑在独立的 `app_test` 物理库,与开发库 `app` 完全隔离,**不污染开发数据**。配置由 [`.env.test`](../.env.test) 驱动,Jest globalSetup 与 setupFiles 双层加载并强制 `override: true`,防止 shell 中已 export 的 `DATABASE_URL` 误打开发库。

> 普通 E2E 的文件清单用 `pnpm test:e2e --listTests` 核对。实际运行、通过、跳过及待办数看对应 Jest 汇总。契约和 Golden journeys 各有独立配置，分别统计。

E2E 默认并行，worker 数由 [Jest 配置](../test/jest-e2e.config.ts)按可用核数折半并限制在 1 到 8 之间，`JEST_MAX_WORKERS` 可显式指定。并行时使用以下隔离措施。

1. **per-worker 派生测试库**:globalSetup 对模板库(主仓 `app_test`;linked worktree `app_test_<slug>_<hash6>`)migrate deploy 一次,再按 `CREATE DATABASE ... TEMPLATE` 克隆出 `<模板名>_w<N>`,每个 jest worker 连自己的克隆库;globalTeardown 回收克隆库、保留模板。孤儿库用 `pnpm db:test:prune` 按 git worktree 白名单差集回收(默认 dry-run,`--force` 才删)。
2. **per-worker 本地存储目录**:`tmp/storage-w<N>`(setup-files 派生),attachment/content 类 spec 的文件断言互不干扰。
3. **显式连接预算**:`.env.test` 的 `connection_limit=5&pool_timeout=20` + Postgres `max_connections=200`。

**句柄泄漏检测**(原 `detectOpenHandles` 与并行互斥,已分两条线;**禁 `forceExit`、afterAll 必须 `app.close()` 的纪律不变**):

| 线                                                           | 何时跑            | 判据                                                              | 性质                    |
| ------------------------------------------------------------ | ----------------- | ----------------------------------------------------------------- | ----------------------- |
| 并行主线([CI](../.github/workflows/ci.yml) E2E 分片)                                  | 适用的代码 PR           | grep `A worker process has failed to exit gracefully`             | **告警注解**,不阻塞     |
| 串行线([夜间工作流](../.github/workflows/nightly-e2e-leaks.yml) / 本地 `pnpm test:e2e:leaks`) | 北京时间 02:00 + 手动 | grep `Jest has detected the following ... open handle` + 超时兜底 | **硬失败**(权威判据)    |
| ↑ 同上,**按域 2 分片**(2026-08-19 起)                        | 同上              | 逐片各判各报;另加「实收 suite 数 == 清单预算数」防静默漏跑        | **任一片红 ⇒ 整条线红** |

夜间检查按 [分片计划](../scripts/e2e-shard-plan.mjs)分组，避免单进程串行超时。同域套件在同一进程内连续运行，方便发现累积的句柄泄漏。
并行 worker 退出告警与串行 `--detectOpenHandles` 的检测结果应分开看。

**新 e2e 并行纪律**(约束收紧,非放宽):不得依赖跨 spec 残留状态;不得写入固定共享路径(用 config 的 `localRoot` 或 `mkdtemp`);查 `pg_locks` / `pg_stat_activity` 必须按当前库或自身 pid 收敛(见 [`testing-discipline §16.1`](reference/testing-discipline.md));不得在 spec 内 inline 破坏性 SQL 打非当前库;不要同时跑两条 jest 命令(`test:e2e` 与 `test:contract` 争抢 `_w1` 克隆库 —— 现在会**明确报错**而非静默互擦)。

**跑 e2e 时不要并发跑其他重负载**(另一个 jest、`agent:check:quick`、大型构建):每个 worker 都要启动完整 Nest app,CPU 争抢会把 `beforeAll` 顶到 30s `testTimeout` 之上,表现为一批 suite 集体超时(**不是** flaky 断言,也**不应**靠抬 testTimeout 掩盖 —— 那会同时掩盖真实性能回归)。若确实需要在低配机器上跑,降并发:`JEST_MAX_WORKERS=2 pnpm test:e2e`。排查失败时用 `SRVF_KEEP_TEST_DBS=1` 保留 worker 库验尸。

---

## 准备与运行

### 本地运行前确认目标库

Contract、E2E 与 Golden journeys 共用 globalSetup，都会准备模板库、执行迁移并重建 worker 库；不是无数据库检查。先按准备执行的**同一命令和 worker 参数**预览，例如：

```bash
SRVF_TEST_RUN_PLAN_ONLY=1 pnpm test:contract
SRVF_TEST_RUN_PLAN_ONLY=1 pnpm test:e2e --runInBand <spec路径>
```

预览在任何数据库操作之前以“仅预览”错误退出，退出码非零是预期行为，不能记为测试通过。输出只含库名与动作，不含连接串或凭证。它仍要求本地测试环境可加载且通过既有目标库校验。

本地实际运行时，`SRVF_TEST_RUN_SCOPE` 必须列明**已获维护者批准**的模板库及全部 worker 库，以逗号分隔，不支持通配符。主仓串行示例（仅在这两个库及重建动作已获准时使用）：

```bash
SRVF_TEST_RUN_SCOPE=app_test,app_test_w1 pnpm test:contract
```

worktree 的库名从实际路径派生，须使用该工作树预览结果，不能照抄主仓示例；改变 worker 数量后重新核对范围。缺少清单、清单非法或遗漏任一目标时，入口在建库/迁移/清理前拒绝。仅获准 w98 不能授权模板库或 w1。助手不能将提示的目标列表自行当作授权；同一已授权范围内可以复用清单，不需每跑一次测试重新确认。

GitHub Actions 沿既有隔离配置运行，未指定本地清单时保持原行为；显式提供清单仍会校验。`GITHUB_ACTIONS` 仅用于兼容执行环境，不是权限凭据，不得在本地伪装该标志绕过核对。数据库原有精确目标及零连接等保护继续执行。

这项检查只覆盖共享 globalSetup/Teardown 的模板与 worker 操作。具名测试自行建立的 scratch 库、`db:test:init` 等独立命令仍须单独核实并授权。以下运行命令需先满足上述范围要求；本地无数据库任务只跑 unit/静态检查。

```bash
# 1. 起 PostgreSQL 容器(若尚未起)
docker compose up -d

# 2. 首次跑测试前,创建 app_test 库(幂等,已存在则跳过)
pnpm db:test:init

# 3. 跑 E2E(并行;单 spec:pnpm test:e2e -- <spec名>,位置参数是路径 pattern)
pnpm test:e2e

# 只重跑上次失败的 suite(串行,消除并行噪声;依赖 jest cache)
pnpm test:e2e:failed

# 串行 + 句柄泄漏检测(夜间 CI 同款;发版前可手动跑)
pnpm test:e2e:leaks

# watch 模式
pnpm test:e2e:watch

# 仅在确认目标库和重建授权后重置对应模板库
pnpm db:test:reset

# 回收孤儿派生库(默认 dry-run;--force 执行删除)
pnpm db:test:prune
```

测试准备和清理会核对连接目标、当前工作树派生的库名及授权范围。库名含有 `app_test` 不足以放行。详见 [测试库保护](../test/setup/test-db.ts)。

---

## 覆盖范围一览

> 下表为早期代表性 spec 列举(v0.7 / v0.8 时代锁定),**非全集**;当前完整 spec 清单以 `find test/e2e -name '*.ts'` 实际输出为准。

| spec 文件                                                                                                                                                                                                                                                                                         | 覆盖内容                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [`health`](../test/e2e/health.e2e-spec.ts)                                                                                                                                                                                                                                                        | 健康检查响应包装                                                                                                                   |
| [`response-format`](../test/e2e/response-format.e2e-spec.ts) / [`swagger`](../test/e2e/swagger.e2e-spec.ts) / [`bizcode-http-status`](../test/e2e/bizcode-http-status.e2e-spec.ts)                                                                                                                | 横切:统一响应格式 / Swagger 跳过包装 / BizCode httpStatus 一致性                                                                   |
| [`auth-login`](../test/e2e/auth-login.e2e-spec.ts) / [`auth-jwt-guard`](../test/e2e/auth-jwt-guard.e2e-spec.ts)                                                                                                                                                                                   | 登录正反路径(含防账号枚举四场景一致性)+ JWT 鉴权失效全部分支                                                                       |
| [`app-me`](../test/e2e/app-me.e2e-spec.ts) / [`app-me-password`](../test/e2e/app-me-password.e2e-spec.ts)                                                                                                                                                                                         | App 本人接口 `/api/app/v1/me*`(资料白名单 + 本人改密铁律;Route B Phase 4 删除 `/api/users/me*` 后,原 `users-me` spec 由此二者承接) |
| [`users-admin-list`](../test/e2e/users-admin-list.e2e-spec.ts) / [`users-admin-crud`](../test/e2e/users-admin-crud.e2e-spec.ts) / [`users-role-boundary`](../test/e2e/users-role-boundary.e2e-spec.ts)                                                                                            | 管理接口分页 / CRUD 基础路径 / 跨角色边界                                                                                          |
| [`users-self-protection`](../test/e2e/users-self-protection.e2e-spec.ts) / [`users-last-super-admin`](../test/e2e/users-last-super-admin.e2e-spec.ts) / [`users-soft-delete`](../test/e2e/users-soft-delete.e2e-spec.ts) / [`users-password-reset`](../test/e2e/users-password-reset.e2e-spec.ts) | 自我保护 / SUPER_ADMIN 互操作正向回归 / 软删副作用矩阵 / 密码重置完整流程                                                          |
| [`seed`](../test/e2e/seed.e2e-spec.ts)                                                                                                                                                                                                                                                            | `prisma/seed.ts` 子进程行为 + production 强校验                                                                                    |

---

## 编写新 E2E 的约束

- E2E 必须断言统一响应格式;错误响应必须**同时断言 HTTP status code 与 `BizCode.httpStatus` 一致**
- 登录失败必须覆盖防账号枚举四场景(`username` 不存在 / `password` 错 / 已禁用 / 已软删除),响应体与 HTTP status 完全相同
- 任何破坏性 SQL 与 migration 命令统一通过 [`test/setup/test-db.ts`](../test/setup/test-db.ts) 调度,禁止在 spec 内 inline 执行,以保证 `app_test` 子串护栏始终命中

详见 [`reference/testing-discipline.md`](reference/testing-discipline.md)(承接 harness-v1 `AGENTS.md §16`)。
