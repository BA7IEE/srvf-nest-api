# 真机部署 runbook —— 第一阶段:空库冒烟(已实战验证)

> **首次上线空库**。先看[更正模块安装前提](./r5-human-correction-installation.md#迁移与角色)。即使不开后台更正工作器，第 155 条迁移也依赖其中五个预置角色。由数据库维护者核对角色和安装身份，缺少任何一项先停在迁移前。CI 的测试角色脚本不得用于正式库。
>
> 使用已审核的同版 [Prisma 迁移目录](../../prisma/migrations/) 和[完整性清单](../../test/helpers/migration-inventory.ts)，先比对名称和 SHA-256。首次安装由维护者批准后独立执行一次 `prisma migrate deploy`。逐条核对 `_prisma_migrations`，要求名称和摘要一致、全部成功、无未完成或已撤回的记录。再进行本环境批准的初始化及启动验证。不要单独执行某个迁移 SQL。演练和正式上线前均须按[数据库角色与四表权限核对清单](./runtime-role-three-table-acl.md)只读核验已确认目标 `srvf_production`、生产 API 账号 `srvf_core_private_api`、`public` schema、六个数据库角色（含 `r5_review_executor_20270101`）、`UserLoginSecurity`、`MemberAccountGrantItem`、`AttendanceSettlementWithdrawalReceipt`、`AttendanceCorrectionStep` 四表及三条迁移顺序；缺项、歧义或环境不符即停止，不创建角色、不自动加权，联验在含全量队员数据的副本库进行。
>
> 以下为 2026-08-20 的空库冒烟记录。89 是当时的条数，不适用于当前候选。旧发布计划、示例目录和域名仅供追溯，实际版本和环境须单独核实。

## 0. 第一阶段的目标与边界

**目标**:证明「服务器 Docker → PostgreSQL 16 → 全部 migration → 正式构建镜像 → API 启动 → API 连得上库」整条链路真实可用。

**不做**:域名 / HTTPS / 反向代理 / 公网端口 / seed / SUPER_ADMIN 初始化 / storage_settings bootstrap / 企业微信。

## 1. 实测环境(2026-08-20 通过)

| 项 | 实测值 |
|---|---|
| 系统 | OpenCloudOS 9 |
| Docker / Compose / Buildx | `26.1.4` / `2.32.1` / `0.19.3` |
| PostgreSQL | `16.15` |
| Node(镜像内) | `22.23.2` · Prisma `6.19.3` |
| migration | **89 个全部成功** |
| 健康检查 | `/health/live` → `{"status":"ok"}` · `/health/ready` → `{"status":"ok","db":"up"}` |
| 端口暴露 | API 仅 `127.0.0.1:3000`;PostgreSQL `5432` **不映射宿主机** |
| 部署目录 | **`/www/srvf`**(compose 文件与 env 文件都在这里;本文原版漏记,维护者因此白跑过命令) |
| 容器名 | **`srvf-api`** / **`srvf-postgres`** |
| compose 文件 | `/www/srvf/docker-compose.server.yml`(**服务器侧文件,不在仓库里**,见 2.1) |

## 2. 🔴 六处必须知道的事实(每条都是实战踩出来的)

### 2.1 仓库的 `docker-compose.yml` **不能直接用于服务器**

实测:它**只有 `postgres` 一个服务,没有 `api`** ⇒ `docker compose build api` / `up api` 不成立。
且它 `POSTGRES_PASSWORD: postgres` 写死、`- '5432:5432'` 会绑宿主机网卡。

⇒ **服务器上另建 `docker-compose.server.yml`**,不改仓库那份(那份是本地开发用的)。

### 2.2 正式镜像里**没有 Prisma CLI**

`Dockerfile` 的 runner 阶段只带 `dist` + 生产依赖 + `prisma/`(schema 与 migrations),**刻意不带 CLI**
⇒ `docker compose run --rm api npx prisma migrate deploy` **跑不通**。

⇒ 正确做法:**用 `deps` 阶段单独构建一个迁移镜像**执行 `prisma migrate deploy`。
(设计意图见 `Dockerfile:191-196`:生产只允许已审查、已提交的 `migrate deploy`,且必须在应用副本启动**之前**独立执行。)

### 2.3 构建需要 **BuildKit / Buildx**

`Dockerfile` 用了 2 处 `RUN --mount=type=cache` ⇒ 只装了 Docker 而没有 buildx 的机器会构建失败。
⇒ 先装 `docker-buildx-plugin`。

### 2.4 `APP_CORS_ORIGIN` **不能为空**

`app.config.ts:694`:production / smoke 下空值直接抛错拒启;`:697` 还禁止 `*`。
⇒ 第一阶段可临时填 `http://127.0.0.1:3000`;**接域名时必须换成真实前端域名**。

### 2.5 ⭐ 空库**不能**直接以 `APP_ENV=production` 启动

会撞 **`storage_settings` production fail-fast**(「storage_settings 未初始化」)。

**这不是缺陷,是设计**。正式上线顺序是:
`migration → seed → storage-settings 离线 bootstrap → production boot`。

⇒ **第一阶段用 `APP_ENV=smoke`**。依据在代码注释里(`app.config.ts:4-5`):
> `'smoke'` 是 CI Docker smoke job 专用 AppEnv;**除 storage_settings fail-fast 外**,与 production 同等。

**⇒ 用 smoke 做空库冒烟不是绕过生产规则,是代码本来就为此留的档位。**
⚠️ **但 smoke ≠ 生产就绪**:切 `production` 前必须先完成上面那条 bootstrap 顺序。

### 2.6 必填环境变量清单(缺任一项**直接拒启**)

`app.config.ts` 在启动期对下列变量 fail-fast。**`smoke` 与 `production` 同等对待**
(`isProductionLike()`,`app.config.ts:16-18`)⇒ 第一阶段虽然用 smoke,下表 11 条
**一条都不能少**;另有 2 条只在 `production` 生效,见
[第二阶段 §1.5](./server-deployment-runbook-stage2.md)。

> 部署前逐项对照目标版本的 [启动配置](../../src/config/app.config.ts) 和[环境变量说明](../reference/config-env.md)，核实必填条件与实际取值。

| 变量 | smoke | production | 出处 | 取值 |
|---|:--:|:--:|---|---|
| `APP_CORS_ORIGIN` | ✅ | ✅ | `:694` | 真实前端域名;禁空、禁 `*`(见 2.4) |
| `APP_TRUSTED_PROXY_CIDRS` | ✅ | ✅ | `:167` | 无反代时填 `none`;挂反代后**必须回头改**(第二阶段 §2.F) |
| `STORAGE_ENCRYPTION_KEY` | ✅ | ✅ | `:557` | 🔑 见下方密钥纪律 |
| `SMS_ENCRYPTION_KEY` | ✅ | ✅ | `:577` | 🔑 |
| `WECHAT_ENCRYPTION_KEY` | ✅ | ✅ | `:597` | 🔑 |
| `WECOM_ENCRYPTION_KEY` | ✅ | ✅ | `:618` | 🔑 |
| `REALNAME_ENCRYPTION_KEY` | ✅ | ✅ | `:638` | 🔑 |
| `ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED` | ✅ | ✅ | `:481` | 严格 `true` / `false`;首次上线填 `false` |
| `ACTIVITY_AUDIENCE_TAGS_HTTP_ENABLED` | ✅ | ✅ | `:499` | 同上,首次上线填 `false` |
| `ACTIVITY_V11_WORKFLOW_ENABLED` | ✅ | ✅ | `:517` | 同上,首次上线填 `false`(切换闸,见 `docs/ops/activity-batch-worker-runbook.md`) |
| `ACTIVITY_OS_CONTROL_PLANE_MODE` | ✅ | ✅ | `src/config/app.config.ts` 的 `parseActivityControlPlaneMode` | 严格 `off` / `shadow` / `active`，首次填 `off`；`active` 且 v1.1 未开时拒启 |
| `ACTIVITY_E3_CONTRIBUTION_SHADOW_MODE` | — | — | `src/config/app.config.ts` 的 `parseContributionShadowMode` | E3 独立开关，未设置默认 `off`；部署值保持 `off`，不得继承 B6 的 `shadow`；启用另审 |
| `ACTIVITY_E4_CONTRIBUTION_SETTLEMENT_MODE` | — | — | `src/config/app.config.ts` 的 `parseContributionSettlementMode` | 缺省 `off`、部署保持 `off`；严格 `active` 已有 E5 工程路径，启用仍另审并受独立 v1.1／maintenance 写闸约束；仅 `test` 可用 `fixture`，smoke／production 使用 fixture 拒启 |
| `INSURANCE_ENFORCEMENT_ENABLED` | — | ✅ | `:326` | 第二阶段 §1.5 |
| `STORAGE_CONSISTENCY_MODE` | — | ✅ | `:542` | 第二阶段 §1.5 |

另需 `JWT_SECRET`(`openssl rand -base64 48`)—— 它不在上表(不是启动期 fail-fast 项),
但换掉会让所有已签发 token 失效。

E4 行登记的是独立默认关闭的贡献结算配置，**不是新增必填项或第一阶段真机实测结果**。代码已包含 E4。阶段一常规环境仍为 `off`，新结算采用 `legacy`。不要将隔离测试的 `fixture` 配置复制到服务器，不为测试模式将真实服务改成 `APP_ENV=test`。读取原生证明不等于允许生成、送审或入账；生产启用、E5 切换和 D8-OPS 仍分别授权，详见[贡献结算边界说明](activity-contribution-settlement.md)。本次未修改服务器配置、镜像或开关。

⚠️ 三个 `ACTIVITY_*` 开关在 2026-07-24 / 08-18 / 08-19 就已是必填,**早于本文 08-20 的实测**
⇒ 那次 PASS 时它们必然已被赋值,只是**本文原版没记下来**。重建服务器前先去
`/www/srvf` 把 env 文件里的实际取值抄下来。

#### 🔑 五把加密密钥的纪律(比三个开关更要命)

`STORAGE_ENCRYPTION_KEY` · `SMS_ENCRYPTION_KEY` · `WECHAT_ENCRYPTION_KEY` ·
`WECOM_ENCRYPTION_KEY` · `REALNAME_ENCRYPTION_KEY`,各 ≥32 字符,
用 `openssl rand -base64 32` 逐把单独生成(**不要五把用同一个值**)。

它们做的是**静态加密**:实名信息等 PII、短信 / 微信 / 企微的第三方凭证,都是用它们加密后落库的。

🔴 **一经启用,不得更换。** 缺失只是启动失败(还好,当场就知道);
**换掉或填错则是用旧 key 加密的数据再也解不开** —— 而且不会当场报错,
要等到某次读取实名信息或调第三方接口时才炸,那时已经分不清是哪一批数据受影响。

⇒ 必须**离线备份**(密码管理器 / 纸质保险箱),与数据库备份**分开存放**;
**不得入库、不得写进本文或任何文档、不得贴进任何对话或工单**。
真要轮换,必须先设计存量数据的解密—重加密迁移,那是单独一次评审,不是改个 env。

## 3. 第一阶段验收判据(照此自查)

```
docker compose -f docker-compose.server.yml ps        # postgres healthy + api Up
psql -c "select version()"                            # 必须 PostgreSQL 16.x
prisma migrate deploy                                 # 全部 migration applied,零报错
curl 127.0.0.1:3000/api/system/v1/health/live         # {"status":"ok"}
curl 127.0.0.1:3000/api/system/v1/health/ready        # {"status":"ok","db":"up"}
docker port <api 容器>                                 # 只应有 127.0.0.1:3000
```

⚠️ **migration 报错时不要重跑、不要跳过** —— 顺序与完整性是正确性地基,停下取证。

## 4. 第二阶段的前置（当时尚未验证）

接域名 / HTTPS / 反向代理 · seed 与 SUPER_ADMIN 初始化 · storage_settings 离线 bootstrap ·
真实 `APP_CORS_ORIGIN` · 切 `APP_ENV=production` · 前后端**同源**部署(2026-08-03 拍板的拓扑)。

**第二阶段必须基于届时的仓库实况重新制定,不得机械沿用本文。**

### 启用 H5 本人参与账本时

确认应用连接的集群、数据库和当前 PostgreSQL 角色后，在同目标使用正常 psql 连接执行只读预检，并保存逐列回执。

```sh
docs/ops/runtime-acl/t49/check-ledger.sh "$app_database" "$app_runtime_role"
```

预检在只读事务中检查目标角色对数据库的 CONNECT、public 的 USAGE、分录 13 列及批次 id、statusCode 的有效 SELECT。它同时排除所有者、超级用户和 BYPASSRLS。若由运维账号代查，`observer_is_runtime=false`；实际 API 的连接身份仍须独立核对。同名数据库可能位于不同集群。退出 0 只能证明本读面的 ACL，缺权时退出非零并保留逐列回执。

T49 的共享候选快照缺分录 13 列，批次两列已有读权；隔离角色已具备其中七列，故只差六列。部署前重新采样。共享角色获得列权后，同角色下的进程均可读取这些列，应用仍须校验本人身份。维护者如批准实施，只授当次基线实际缺失的 SELECT。按已提交的增量逐列撤回，保留原有授权、业务行和审计。B130 独立处理。[逐列见证、回退和共享影响](https://github.com/BA7IEE/srvf-nest-api/tree/669fe55c9473a30a7a67d94f9ed0a7ba2d07372b/docs/ops/runtime-acl/t49)
