# 部署指南

> **SRVF 现场执行入口**：先读 [当前状态与生产边界](current-state.md)，由 SRV-1 索引定位实际目标、当前制品、备份、回退包及授权。下文为通用工程手册，不是批准书。

## 切换与回退的顺序

1. 固定各仓提交、实际构建树和制品摘要；区分当前公开验收栈与独立生产栈。在批准的操作窗前，核对来源、环境、受控配置、只读就绪、权限、恢复演练和对外通道隔离。
2. 经负责人批准后才切流；切前冻结原公开路由、API 镜像、后台/H5 静态资源和对应数据库恢复点。分别验 API 就绪、后台、H5 及不应改变的独立 DP 路由。开启真实写入和外发须单独放行。
3. 首写前可按已验证恢复点恢复原公开路由和配套版本。首写后先维护、停写和外发消费者，保全当前库、事务日志与队列；经隔离核对及批准后再决定前向修复或回退，不用旧空库覆盖真实数据。

> V1.1 起仅交付应用镜像本身;`docker-compose.yml` 仅供本地起 PostgreSQL,生产部署形态由部署环境决定。
> **多实例检查清单(2026-06-11 B 队列起;2026-07-18 D-Throttle 把第 2 项改为已支持)**:当前部署形态仍是单实例；横向扩成多副本前必须逐项核对下列 7 项，不能因限流已共享就推断其余进程内任务/缓存也已具备多实例一致性:
>
> 1. **生日/到期通知任务(已支持多实例 durable enqueue)**:两个进程级 `@Cron` 仍会在每个应用副本 09:00 Asia/Shanghai 触发，但只向 PostgreSQL outbox enqueue；稳定 eventKey unique 使多副本同一业务意图只保留一行。marker/证书状态/audit 与 intent 同事务，独立 worker 用 `FOR UPDATE SKIP LOCKED` + lease/fencing 竞争领取。provider 调用为 at-least-once，effect 成功后、ack 前崩溃可能重复触达；下游模板与运营文案须容忍重复。
> 2. **10 个 PostgreSQL shared 限流器(已支持多实例)**:`@nestjs/throttler@6.5.0` 的 login(`default`)/ password-change / refresh / sms-send / sms-verify / password-reset / login-sms / login-wechat / recruitment / content-public 全部注入 [`PostgresqlThrottlerStorage`](../src/bootstrap/postgresql-throttler-storage.ts)。`(throttlerName,key)` 唯一行在同一事务内原子更新，副本间共享一份 IP 配额；阈值、TTL、blockDuration、包生成的 hash key、42900 与无 header 行为不变。数据库/storage 异常严格走 50000，绝不回退进程内 Map；无 Redis、无第 3 个 cron。
>    IP tracker 的正确性前提是下文“可信代理与真实客户端 IP”边界已经按现场拓扑验证；共享 PostgreSQL 只能共享同一个已解析 client IP 的额度，不能修正错误的代理信任配置。
> 3. **RBAC 权限解析(已支持多实例即时一致)**:`RbacService` 每次判权都从 PostgreSQL 解析当前在期 GLOBAL USER RoleBinding → RolePermission → Permission,不保留跨请求权限缓存；grant/revoke、role-permission 变更与角色软删在任一实例提交后,其他实例下一次请求直接读取当前 DB 事实。`POST /api/system/v1/rbac/reload` 的 endpoint、三档入参与 `{reloaded:true}` 响应保持兼容,内部无需清理状态。用户禁用 / 软删仍由 JwtStrategy 每请求查库校验 `status` / `deletedAt`,职责不变。
> 4. **storage-settings(多实例 live-read；enabled 恢复闭环)**:[`storage-settings.service.ts`](../src/modules/storage/storage-settings.service.ts) 每次调用直读 PostgreSQL 当前已提交 singleton；写事务提交后任一实例的下一次读取无需 wait/restart/reload/invalidate，当前 Effect 只使用一份已解析参数快照。`enabled=false` 会拒绝下一次普通业务 put/delete/sign/head/read（含历史 pinned locator 与自动 worker），但 API/worker 控制面可重启并 WARN；仅经过人工复核的 manual maintenance 可绕过。production 运行期 settings 丢失/LOCAL/unknown 均 fail-closed，普通 PATCH 冻结 providerType/bucket/region。
> 5. **sms-settings(已支持多实例即时切换)**:[`sms-settings.service.ts`](../src/modules/sms/sms-settings.service.ts) 每次调用直读 PostgreSQL；[`SmsProviderRouter.resolveRoute()`](../src/modules/sms/sms-provider.router.ts) 把一次读取绑定为短生命周期 route。配置提交只影响下一 route，已开始发送继续使用原快照，避免验证码/provider/evidence 撕裂。
> 6. **wechat-settings + access token(已支持多实例即时切换)**:[`wechat-settings.service.ts`](../src/modules/wechat/wechat-settings.service.ts) 每次调用直读 PostgreSQL；一次 delivery 固定同一配置快照。进程内 access token cache 按不透明 configuration generation 隔离，AppID/密文凭证代次变化后下一操作不会命中旧 token；同一 delivery 的 token-invalid refresh/retry 不跨代混用。
> 7. **realname-settings(已支持多实例即时切换)**:[`realname-settings.service.ts`](../src/modules/realname/realname-settings.service.ts) 每次调用直读 PostgreSQL；单次 OCR 的 provider/credentials/region 绑定同一快照，配置提交只影响下一 Effect。

> 8. **HTTP access log query 边界**:应用 pino 只记录 method + pathname；生产 ingress / gateway / CDN 必须使用不含 query 的 pathname 字段（Nginx 使用 `$uri`），禁止 `$request_uri`、`$request`、`$args`、`$query_string` 或 raw upstream URL。仓库不持有真实 ingress 配置，发布前须在部署侧验证手机号/邮箱/姓名搜索值不进入边缘 access log。

---

## V1.1 已落地的工程能力

V1.1 在 v1 业务接口与数据模型不变的前提下补齐基础工程能力。历史摘要见 [`ARCHITECTURE.md`](../ARCHITECTURE.md) §11;当前执行铁律见 [`AGENTS.md §1/§3`](../AGENTS.md) + [`reference/config-env.md`](reference/config-env.md) + 本文件,任务清单与验收标准见 [`TASKS.md`](../TASKS.md)。

| 能力 | 说明 |
|---|---|
| GitHub Actions CI | 每次 push / PR 自动跑 `lint` + `typecheck` + `pnpm test:e2e`(基于 docker-compose 启动 `postgres:16-alpine`) |
| 结构化日志 | `nestjs-pino` 输出 JSON,生产 stdout 直出;非生产由 `pino-pretty` 美化(`pino-pretty` 是 dev 依赖,生产镜像 runner 阶段不包含)。敏感字段日志显示为 `[REDACTED]`,清单详见 [`security.md`](./security.md) |
| 请求 ID `x-request-id` | 客户端可传入沿用,缺失时由 `cuid()` 生成;同时回写响应头并自动出现在每条 HTTP 请求日志 / 请求相关边界日志的 `reqId` 字段中(启动日志无请求上下文;不写入响应体、不进 JWT payload) |
| 优雅关闭 | `app.enableShutdownHooks()` + `PrismaService.onModuleDestroy()`,SIGTERM / SIGINT 时等待 in-flight 请求并干净断开 Prisma 连接 |
| 健康检查分层 | `/api/system/v1/health`(根端点,等同 /live)/ `/api/system/v1/health/live`(进程存活)/ `/api/system/v1/health/ready`(基于 `@nestjs/terminus` 的 DB 连通探测);三端点均走统一响应包装(Route B 终态前缀,原 `/api/health*` 已删除) |
| helmet HTTP 安全头 | 默认开启 helmet,Swagger UI 路径 `/api/docs` 局部禁用 CSP 以保留交互能力 |
| 登录接口限流 | `POST /api/auth/v1/login` 走 `@nestjs/throttler` PostgreSQL shared storage,默认 IP 维度 5 次 / 60 秒，多实例共用一份额度。命中后返回 HTTP 429 + `{ code: 42900, message: "请求过于频繁，请稍后再试", data: null }`,**不在响应体或响应头中暴露阈值、剩余配额、重置时间**(包括 `Retry-After`)；DB/storage 异常 fail-closed 为 50000 |
| Dockerfile 多阶段构建 | `deps` → `builder` → `runner` 三阶段,基于 `node:22-alpine`,以非 root 用户(`uid=1000 node`)运行;镜像内不包含 `.env*` / `.git` / `test/` / `.planning/` / 项目协作文档(由 [`.dockerignore`](../.dockerignore) 保证) |

V1.1 / V1.2 **没有**做的事(沿用 [`ARCHITECTURE.md`](../ARCHITECTURE.md) §9 升级条件):未引入 Redis / BullMQ / 队列;未接入 OpenTelemetry / Sentry / APM / Prometheus;未实现 RBAC / refresh token / 多租户 / 文件上传 Provider / LLM;未持久化审计日志;未交付 `docker-compose.prod.yml` / K8s manifests / 镜像推送脚本。

---

## Docker 镜像

### 构建

```bash
docker build -t u-nest-api-starter:<release-tag> .
```

### 运行(配置形态示例)

生产镜像面向 `APP_ENV=production` 运行:runner 阶段已裁掉 devDependencies(包括 `pino-pretty`),因此若以 `APP_ENV=development` 启动,会在初始化日志模块时因加载不到 `pino-pretty` 而启动失败。先以 [`.env.example`](../.env.example) 为字段清单制作一份**不入仓库、逐项审核、权限收紧**的 production env-file；其中所有 production 必填项均须填写真实值，尤其不能照抄示例 secret，也不能由仓库猜测代理 CIDR。下面只展示加载完整 env-file 的形态，不是一份可直接执行的生产配置:

```bash
docker run --rm -p 3000:3000 \
  --env-file /secure/path/srvf-api.production.env \
  u-nest-api-starter:<release-tag>
```

启动强校验会拒绝无单位、非正数或越界的 JWT TTL：access 只允许 1m–24h，refresh 只允许 1d–365d。`APP_ENV=production` 还会拒绝:`JWT_SECRET` 等于 `.env.example` 默认值、`APP_CORS_ORIGIN` 为空或 `*`、`APP_TRUSTED_PROXY_CIDRS` 缺失/空白/非法、`SUPER_ADMIN_PASSWORD` 等于默认值(seed 时)、`SUPER_ADMIN_USERNAME=admin`(seed 时)。Docker Smoke 现以真实 `APP_ENV=production` 执行 migration→seed→Storage bootstrap→容器 boot，并固定 trusted proxy 为 `none`；它不触发真实 COS Effect，不能替代现场 COS 验收。完整字段以 [`.env.example`](../.env.example) 为准。

四把 `*_ENCRYPTION_KEY` 必须在首发凭证落库前生成并冻结，所有 API/worker/蓝绿实例使用同一代值；当前版本不支持直接轮换，普通 reset API 只允许在 key 不变时替换 provider credential。完整边界见 [`ops/encryption-key-freeze.md`](ops/encryption-key-freeze.md)。

每个 release candidate 在最终 SHA 上运行 `pnpm audit:production`；high/critical 阻断，moderate/low 逐条分析并登记。tag 推送还会触发 `Production dependency audit` workflow，当前 COS 传递链基线与接受边界见 [`ops/production-dependency-audit.md`](ops/production-dependency-audit.md)。

### 可信代理与真实客户端 IP

- `APP_TRUSTED_PROXY_CIDRS` 只能是精确小写 `none` 或逗号分隔的 canonical IPv4/IPv6 network CIDR。`none` **仅适用于 backend 真实直连客户端**；任何反代部署都必须信任实际直连 backend socket 的精确代理 CIDR。反代下切 `none` 会把所有 client 汇入 proxy IP，导致全站共享限流桶/429，并污染 audit、SMS 与 OCR IP 证据，绝不是止血方案。parser 精确拒绝三个完整 RFC1918 aggregation root（`10/8`、`172.16/12`、`192.168/16`），并不禁止经现场证据确认的更小私网代理 CIDR；运维仍不得把整个 Pod/私网段无证据扩进 trust list。另禁止 `trust proxy=true`、hop 数、loopback/link-local/IPv6 unique-local 或临时全信。
- edge 必须覆盖外部来流自带的 `X-Forwarded-For`，内部代理按约定追加；backend 网络 ACL 只允许已登记代理直连。应用仅使用 Express 原生 XFF 右向左首个不可信截断，不读取 `Forwarded` / `X-Real-IP`。Express 选出的 client chain 随后在 CORS preflight/pino/throttler/controller 前统一 canonicalize（mapped IPv4→native，IPv6→lowercase 压缩）；port/bracket/zone/空白/任意字符串、proxy-addr getter 异常，或配置非 `none` 时最终 identity 仍落在 trusted CIDR（缺/空 XFF 或全链仅 trusted proxy），都以 40000 fail-closed，不能进入限流、audit、SMS/OCR consumer。来自 trusted proxy 的 health/readiness probe 也必须提供合法 client XFF，不能用 proxy socket 充当 client。上线前必须用真实 ingress 流量核对单层、双层、缺失/空 XFF、全 trusted chain、缺失 edge trust、IPv4-mapped socket、IPv6 与外部伪造/非法 XFF，不能以 Supertest header 冒充现场证据。
- 配置变更按同代 binary/config 建立新池，核对镜像与 CIDR 后停止旧池接流、排空旧事务，再原子切流；禁止新旧 trust 配置混跑。反代部署回退只能先停流排空，再恢复上一份已验证的 binary/CIDR 配置并原子切流，不能切 `none`，也不能在仍有 in-flight 请求时热改拓扑语义。
- 切换后旧 PostgreSQL throttler bucket 按原 TTL/blockDuration 自然过期，不删除；OCR 旧 IP/dateKey 不回填、不删，切换日可能同时保留旧/新键，北京零点后自然进入完整新口径。配置代码/测试已交付不等于生产已启用，生产 CIDR 必须由现场网络事实提供，本仓库不猜测。

> **生产长期运行必须配置自动重启**(2026-06-12 增量审计⑩;前提 = 进程兜底 #345:`uncaughtException` / `unhandledRejection` 经 pino 记完整上下文后 `exit(1)`——单实例部署下进程退出即全站不可用,无自动重启则停摆等人工):上面示例的 `--rm` 仅作最小演示(与 `--restart` 互斥),长期运行改用 `docker run -d --restart unless-stopped ...`,或 systemd 单元 `Restart=always`,或编排平台等价物(K8s `restartPolicy` 默认 `Always`)。崩溃可观测性(fatal/error 日志)与自动复活二者都到位,#345 的兜底语义才完整。

---

## 生产数据库迁移原则

- 生产环境**只允许** `prisma migrate deploy`(已审查、已提交的 migration),仓库内的等价入口为 `pnpm prisma:deploy`;**禁止** `prisma migrate dev`
- 应用 runner 镜像默认只负责运行已构建的 NestJS 应用;**不会**在启动时自动执行 migration:Dockerfile 中没有 entrypoint 触发 `migrate deploy`,`CMD` 只跑 `node dist/main.js`
- migration 必须由部署流程**显式**触发(CI/CD pipeline 独立步骤、K8s `Job` / `initContainer` / Helm pre-upgrade hook、平台一次性 migration job 等),并在应用副本启动**之前**完成
- 应用 runner 镜像不保证包含 Prisma CLI(runner 阶段已裁掉 devDependencies)。如需在容器环境执行迁移,应使用 CI/CD 的源码工作区(直接 `pnpm prisma:deploy`),或单独构建 migrator 镜像
- 不在容器启动时自动 migrate 的原因:连库失败会触发反复重启(K8s rollback 行为不可控);多副本同时启动会让多个 `migrate deploy` 并发,Prisma migration_lock 不保证安全。详见 [`Dockerfile`](../Dockerfile) 文末注释
- 所有分项上线 SOP 都必须先由维护者为本次维护窗明确批准 release tag，并以 GitHub tag / Release、不可变 SHA / image digest 与部署记录互证；同时按 [`current-state.md §1`](current-state.md) 核对生产 GO/NO-GO 与开关边界。migration 通过条件是该 tag 的已审查 migration 均已部署且 `pnpm prisma migrate status` 无 pending，禁止使用会随版本增长的累计数量作门槛

### D-INSURANCE v3 PR3 single gate 上线与回退 SOP（本次未部署）

> 本节只定义未来 production cutover；代码/PR 交付不表示已 release、deploy 或 enable。维护者“旧客户端都没上线”的确认不等于旧 server=0，后者必须在实际维护窗重新验证。

1. **先铺同一 PR3 binary、显式 false**：所有新实例必须显式设置 `INSURANCE_ENFORCEMENT_ENABLED=false`；production 缺失/空值/非法值会启动 fail-fast。确认健康检查、数据库连接及保险 focused smoke 全绿，期间不得启动 true 实例承接流量。
2. **停相关写并排空**：暂停 App 自购保险 PATCH/DELETE、Activity 报名、Team Join final join 与 Cycle 保险 flag 更新入口；等待所有 in-flight 事务结束。下线全部旧 binary，按实例/连接/流量证据确认旧 server=0，不能用客户端未上线代替。
3. **建立全绿 true 池后原子切流**：以同一 PR3 binary、显式 true 启动完整新池，先在不承接用户写流量时完成 readiness；随后一次性把流量从已排空的 false 池切到全绿 true 池。任何时刻都禁止 true/false 或旧/新 binary 混合承接相关写。
4. **切后验证再恢复写**：确认缺失/null/空白 expectedVersion→40000 且零写/审计、stale→26011、活动 26030、入队 26031、成功路径恰一 evidence 与 rollback smoke 后，才恢复相关写并持续观察错误率、锁等待与 40P01。
5. **回退只回同 binary false**：异常时再次停相关写，排空 true 事务；用同一 PR3 binary 的显式 false 完整替换/切回，确认所有承流实例同档且无 true/旧 binary 后才恢复写。不得在相关写继续流入时改档，也不得用 true/false 混跑作为渐进回退。

### D-Throttle 部署、观测与回退

1. **先 migration，后应用副本**：先按当前批准 release tag / 不可变 SHA（或 image digest）锁定待部署制品，再审查并执行 `20260718090000_postgresql_throttler_buckets`；以 `pnpm prisma migrate status` 确认该 tag 无 pending 后，才启动使用 PostgreSQL storage 的应用。表未就绪时启动新代码会按设计 fail-closed 为 50000。
2. **发布观察**：持续看 throttler increment latency p50/p95/p99、`throttler_buckets` row-lock wait、hot-key 等待、连接池占用/timeout、DB CPU、HTTP 429 与 500 比例、表行数/增长率。429 比例变化须与真实流量和阈值核对，不能用本地 fallback“止血”。
3. **运行中故障语义**：PostgreSQL/storage 报错时业务 handler 不执行；所有副本继续 fail-closed。禁止动态切回每进程 Map，否则会静默恢复多实例额度穿透。
4. **回退**：increment p99、锁等待、DB CPU/连接池或 429 比例异常时，先停止/替换新部署并缩到单实例，再显式恢复上一应用版本；回退完成前保持 fail-closed。additive `throttler_buckets` 表保留，不做 down migration、不立即 `DROP`。
5. **retention**：过期桶只按 [`postgresql-throttler-retention-sop.md`](ops/postgresql-throttler-retention-sop.md) 在维护窗手工小批清理；零自动 cron。

### D-Outbox 部署、观测与回退

1. **先 migration，再应用与 worker**：先按当前批准 release tag / 不可变 SHA（或 image digest）锁定待部署制品，再审查并执行 `20260718210000_notification_outbox_intents` 至 `20260720193621_notification_prepared_template` 的 additive migrations；以 `pnpm prisma migrate status` 确认该 tag 无 pending 后，再部署应用，最后至少启动一个独立 `pnpm start:notification-outbox-worker` 进程。worker 与 API 使用同一 `DATABASE_URL` 及既有 SMS/WeChat 配置，但不监听 HTTP、不 import `AppModule`/`ScheduleModule`。
2. **可用性底线**：API 已开始写 outbox 而 worker 未运行时不会丢 intent，但通知会积压。上线探针至少覆盖 pending oldest age、processing lease 超时、attempts 分布、dead 增长率、claim/ack/nack latency、provider 成功率和数据库连接池。
3. **交付语义**：worker 在 provider 事务外发送；admin SMS 的 `sms_send_logs SENT` 与 `NotificationDelivery sent` 同一短事务提交后才 ack，微信成功证据同样先落库再 ack。provider accepted 到本地证据事务 commit 前、或证据已提交但 ack 前崩溃仍属于明确的 at-least-once 窗口，不宣称 exactly-once。微信 quota 的首次条件扣减与 `preparedAt + preparedTemplateId` 同短事务提交；重领只用持久模板。仅同进程同 attempt 正向扣减后拿到的临时 capability，可在 final permission 拒绝且 provider 尚未开始时原子精确退款并清双 marker；崩溃、重领或 provider 结果未知时绝不退款。
4. **回退**：异常时先停止 worker，再回退 API；保留 outbox 表和 pending/dead 证据。不得把 intent 手工改成 succeeded、不得修改 `_prisma_migrations`、不得切进程内 fallback。
5. **retention**：succeeded 30 天、dead 90 天后只按 [`notification-outbox-retention-sop.md`](ops/notification-outbox-retention-sop.md) 人工小批清理；零自动清理、cron 仍恰好 2。

#### Notification publish-generation G2 切换（禁止混跑）

1. **前置**：先确认 expand-only `Notification.publishGeneration` 与 nullable `NotificationOutboxIntent.preparedTemplateId` migrations 均已部署；暂停 notification publish/update/delete/send-sms 写入口并排空旧 API 事务。
2. **清场**：确认旧 API server=0；等待所有 v1 admin wechat root/child/admin-SMS intent 不再处于 pending/processing，再确认旧 worker=0、旧事务=0。另执行下列 gate，结果必须为 `0`；任何 active v1 WeChat child 出现单边 prepare marker 都禁止切换（尤其旧 worker 可形成的 `preparedAt!=null + preparedTemplateId=null`），G2 不会回退读取当前模板：
   ```sql
   SELECT count(*) AS incompatible_partial_v1_wechat_children
   FROM "notification_outbox_intents"
   WHERE "status" IN ('pending', 'processing')
     AND "eventType" = 'notification.wechat-delivery'
     AND "payloadVersion" = 1
     AND (
       ("preparedAt" IS NOT NULL AND "preparedTemplateId" IS NULL)
       OR ("preparedAt" IS NULL AND "preparedTemplateId" IS NOT NULL)
     );
   ```
   切换时唯一可留给新 worker 兼容的 v1 intent 是**尚未 prepare**（双 marker 均为 null）、对应 published system-directed 通知、payload member 与通知收件人一致且 channels 含 `wechat` 的 WeChat child；其余 v1 均须先清零。G2 运行后由这类 child 形成的 complete 双 marker 可安全重领；`preparedAt!=null + preparedTemplateId=null` 永远 fail-closed。
3. **同 binary 切入**：只启动同一 G2 binary 的 API 与 worker，禁止旧 producer/new worker、new producer/old worker或任意新旧混跑。恢复写前验证：publish generation +1、v2 payload、parent/recipient 撤销先赢时 provider=0 且仅 same-attempt reservation 精确退款清 marker、permission 先赢时只允许该 attempt 完成、system-directed admin mutation=31030/send-sms=31013。
4. **回退**：先停新 API 以阻止继续生产，再由 G2 worker 单向 drain；旧 worker 不得接管。下列只读 gate 必须为 `0` 后，才能停止 G2 worker并启动旧 worker：它同时清点全部 active v2，以及旧 worker 无法安全重领的、已有完整 prepare marker 的 active v1 WeChat child。
   ```sql
   SELECT count(*) AS incompatible_active_for_old_worker
   FROM "notification_outbox_intents"
   WHERE "status" IN ('pending', 'processing')
     AND (
       "payloadVersion" = 2
       OR (
         "eventType" = 'notification.wechat-delivery'
         AND "payloadVersion" = 1
         AND "preparedTemplateId" IS NOT NULL
       )
     );
   ```
   不得手改 payload/status/generation/prepare marker 绕过 gate；不得让旧 worker 抢占上述 intent。若 drain 失败，保持 G2 worker 停线并排障，不以旧 binary 接管。
5. **保留数据**：回退不删除 `publishGeneration` 字段、不做 down migration；provider permission 已赢锁后的在途 attempt 仍允许完成，继续遵守 at-least-once 而非 exactly-once。

---

## 数据备份与恢复

> 本仓库不交付具体备份实现——托管数据库与自建实例的备份手段差异很大,选型属于部署环境决策,不在应用代码职责范围内(与本文件顶部"生产部署形态由部署环境决定"同一原则)。下面只登记**上线前必须为真**的底线,不锁定具体机制。

上线前必须确认:

- **自动备份已开启**,且备份频率与保留期已知(参考基线:至少每日一次全量,保留 ≥ 7–30 天,具体视数据变更速率与合规要求由维护者决定)
- **至少完整演练过一次恢复**:把某次备份实际还原到一个可用实例并核对数据,而不是只看备份任务显示"成功"——未演练过的备份不能视为已具备恢复能力
- **重大不可逆变更(如 DROP 表 / 批量数据回填类 migration)执行前手动打一次快照**,即便自动备份已开启也建议如此,避免变更窗口与常规备份周期错开导致的空窗期

可选机制(任选其一或组合,按实际托管环境决定,不是本仓库强制的一种):

- 托管 PostgreSQL(如云厂商 RDS/云数据库)自带的自动快照 / PITR(point-in-time recovery)
- 自建 Postgres:`pg_dump` 或 `pg_basebackup` 走 cron,产物异地存放(不与数据库同一台宿主机 / 同一块磁盘)
- 数据卷快照(宿主机 LVM snapshot、云盘快照等),需确认对 Postgres 数据目录是崩溃一致的(crash-consistent),或搭配 `pg_start_backup`/`pg_stop_backup` 语义使用

具体选型、频率、保留期、演练节奏由维护者按实际托管环境决定并归档;本节只登记"必须为真"的底线,不替代维护者的选型判断。

---

## Branch protection / required checks

仓库内 `.github/workflows/` 目前提供三条 CI 流水线:[`ci.yml`](../.github/workflows/ci.yml)、[`docker-smoke.yml`](../.github/workflows/docker-smoke.yml) 与 [`nightly-e2e-leaks.yml`](../.github/workflows/nightly-e2e-leaks.yml)。建议在 GitHub branch protection 中按下表配置 required checks(具体勾选在仓库 Settings → Branches 中操作,代码仓库本身不持有该配置):

> ⚠️ **红线**:main 的 required contexts 逐字为 `Lint / Typecheck / E2E` 与 `Docker image build`,且 `enforce_admins=true`。这两个 job name 一旦不再上报,所有 PR 永久卡死且 owner 也无法合并。`ci.yml` 已按此约束设计:内部拆成 `changeset` / `fast` / `slow` 三个 job,由 **`gate` job 用锁死的 name 聚合上报**(见 ci.yml 头部注释)。改名或删除必须先在 main 上让新 name 跑过一次、再改保护规则,且不得与其他改动同 PR。

| Check | 来源 workflow / job | 建议状态 | 理由 |
|---|---|---|---|
| `Lint / Typecheck / E2E` | `ci.yml` 的 `gate` job(聚合 `fast` + `slow`;name 逐字锁定,勿改) | **required** | 覆盖 lint / typecheck / docs guards / build / unit(fast)+ `prisma:deploy` / contract / 并行 e2e(slow),是模板核心契约护栏 |
| `Docker image build` | `ci.yml` 的 `docker-build` job | **required** | 验证多阶段 Dockerfile 在 CI 环境可成功构建出生产镜像 |
| `Container boot + API smoke + graceful shutdown` | `docker-smoke.yml` 的 `docker-smoke` job | **non-required**(当前阶段建议) | 容器启动级 smoke,受 runner / docker / network 时序影响更高,失败更可能是基础设施抖动而非代码缺陷 |
| `E2E serial + detectOpenHandles (片 1)` / `(片 2)` | `nightly-e2e-leaks.yml` 的 `e2e-leaks` 矩阵 job(每日 02:00 北京时间 / 可手动触发) | **non-required**(定时) | 串行全量 e2e + 句柄泄漏堆栈定位,2026-08-19 起**按域 2 分片**(切法见 `scripts/e2e-shard-plan.mjs`)。每 PR 的泄漏检测已由 `ci.yml` 的 slow job grep worker 强杀文案承担;本线提供逐句柄堆栈,单片 25–33 分钟(2026-08-19 实测)不适合阻塞 PR。任一片红即整条线红,失败经 Issue 投递(label `nightly-e2e-leaks`) |

### 为什么 Docker Smoke 当前建议 non-required

- 该 workflow 在 `pull_request` 触发时启动 docker compose、build 镜像、跑容器、轮询健康检查,链路长,任何一环受 GitHub Actions runner 资源 / Docker daemon 状态 / 网络抖动影响都会失败
- 它是**早期告警**而非代码契约:真实回归在 `ci.yml` 的 e2e 与 contract 测试已覆盖
- 失败时维护者应**人工查看** dump 出的 `docker logs` / `/tmp/smoke-*.json`,判断是基础设施问题还是真实回归;不默认阻塞所有 PR

### 什么时候考虑提升为 required

满足任一条件即可考虑把 Docker Smoke 提升为 required check:

- 在 main 上**连续观察 ≥ 4 周**未出现假阳性(失败原因均为真实代码问题,非 runner 抖动)
- 即将进入正式生产部署前的最后一轮加固(把容器层契约也并入合并门槛)
- 引入了会显著放大容器启动差异的变更(切换 base image、调整 entrypoint、引入新启动期依赖等)

提升时同步更新本节描述,并在 [`docker-smoke-test.md`](./docker-smoke-test.md) 的"自动化 workflow"指引中标注。
