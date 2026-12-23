# docs/handoff — 前后端交接层(派生 · 指针优先 · 双向)

> 后端是 SRVF 的契约源。这里记录管理后台、队员端和公开报名入口的接口用法、验收边界和待办。前端按同一份后端生成物核对字段。
>
> [D7-1 历史修复计划](../plans/activity-os-r4-d7-1-sql-pairing-fix-plan.md)未改变客户端契约，部署与开关状态另查[环境约束](../current-state.md)。

---

## 0. 一条铁原则(否则这层会变成会烂的第三事实源)

**机器能自校验的东西,永远以后端生成物为准,本目录只引用、不手抄:**

| 你要什么 | 权威源(live / 机器校验) | 本目录做什么 |
|---|---|---|
| 端点清单 / 入参出参 / 字段 | **`/api/docs-json`**(live)· `test/contract/openapi.contract-spec.ts` 的 `EXPECTED_ROUTES` | 不复制;只在能力图里引用端点名 |
| RBAC 权限码(总数见 [`current-state.md §1`](../current-state.md)) | [`docs/ai-harness/RBAC_MAP.md`](../ai-harness/RBAC_MAP.md) · 各端点 `[rbac: x]` summary | 不复制;能力图里写"用哪个码门" |
| 当前版本 / surface 状态 / 债务 | [`docs/current-state.md`](../current-state.md) | 不复制 |

**本目录只放契约表达不了的这几样**(需要人/AI curate、且不会被 contract 测出来的):
1. **任务→端点图**(capability-map):某个页面/任务该调哪几个接口、按哪条轴下钻;
2. **踩坑表**(gotchas):登录几步走、令牌双计时器、贡献值别裸 SUM、字段以 docs-json 为准等对接陷阱;
3. **缺口台账**(gap-ledger):前端缺什么、是否已出 goal、是否已发——双向请求簿。
4. **契约版本回执**([`contract-version-registry.md`](contract-version-registry.md)):队员端和管理端的源码产物可离线比对；实际部署版本仍需另证。

> 字段级真相永远是 live `/api/docs-json`。本目录若与之冲突,**以 live 为准**,并回来修本目录。

### 通用请求体错误处理

[PR #1420](https://github.com/BA7IEE/srvf-nest-api/pull/1420) 已合入 `main`。

全局过滤器接管的 body-parser 400／413／415 解析异常保留原 HTTP 状态，业务码统一为 `40000`，`data` 为 null，使用通用参数错误文案，不回显请求体。普通 JSON 请求体超限返回 HTTP 413 / `40000`，不是服务器故障；客户端应修正请求，不盲目重试原大包。本批次不提高请求体上限，也不改既有定向大请求解析配置。App 活动变更审核及后台更正任务的接线变化见 [miniapp](miniapp.md)。

---

## 1. 文件与读者

| 文件 | 给谁 | 内容 |
|---|---|---|
| [`admin-web.md`](admin-web.md) | `srvf-admin-web`(PC 管理后台,Vue3 + pure-admin,私有仓) | 轴模型 + 任务→端点图 + 踩坑(§3;**登录/令牌接线 §3.1 为全端通用节**)+ 缺口台账 + IA 建议 |
| [`miniapp.md`](miniapp.md) | `SRVFApp`、小程序与招新 H5 | 队员端 `/api/app/v1/*`、无账号 `open/v1` 及缺口台账 |
| [`h5-session.md`](h5-session.md) | 需要登录的同源 HTTPS H5 | 登录、启动时续登、退出及代理/Cookie 接线；不影响 `open/v1` 无账号链 |
| [`openapi.json`](openapi.json) | 离线核对与版本审查 | 从同一提交的后端代码离线生成，运行版本单独核对 |
| [`contract-version-registry.md`](contract-version-registry.md) | 维护者 + 各前端仓 | `contract:report` 的源码对照与 5b 历史记录；不替代部署核验或切流审批 |

在后端执行 `pnpm docs:openapi` 离线导出快照。该命令在进程内创建 Nest 应用，不监听端口、不连接数据库。
CI 用 `pnpm docs:openapi:check` 检查快照是否与代码一致。不要从其他工作树的运行实例复制快照。

**前端仓地图**　`srvf-admin-web` 查[管理后台](admin-web.md)，`SRVFApp` 查[队员端](miniapp.md)并使用仓内生成客户端。招新 H5 使用 [miniapp.md](miniapp.md) 中的 `open/v1` 说明。跨仓核对在后端执行 `pnpm contract:report ../SRVFApp ../srvf-admin-web`。

---

## 2. 变更触发对照表(反漂铁律逐行版)

> 接口、权限或契约发生变更时，在同一 PR 内更新受影响的说明并核对 `openapi.json`。

| 后端变更 | 前端接入说明 | 同步核对 |
|---|---|---|
| **auth 契约**(login / refresh / token 语义、auth 错误码) | [`admin-web.md §3.1`](admin-web.md)(登录/令牌接线,全端通用)+ §3 踩坑 #1(3-call);[`miniapp.md §1.1`](miniapp.md) | `reference/auth-jwt-refresh.md`(P0-E 冻结,动它先过决策锁);openapi.json |
| **RBAC 码 / 绑定语义**(新增、摘除、换绑、派生角色) | admin-web.md 受影响能力图行的 `[rbac:]` 标注 + §2.6 落地进度与提示文案;影响 App 能力时 → miniapp.md capabilities 相关行 | 以 permission-catalog、seed 和 service 为准；`pnpm check:rbac` 校验代码；summary 变化同步 openapi.json |
| **新增 / 删除端点** | 对应能力图(admin-web §2.x / miniapp §2);若答某缺口 → 对应 gap-ledger 行标「已发」 | openapi.json 刷新;`EXPECTED_ROUTES` 显式登记(contract spec 自带断言) |
| **DTO 字段(additive)** | 仅当带对接语义(新开关 / 新展示口径 / 新过滤参数)才补对应行;纯字段不抄(字段真相在 docs-json) | openapi.json 刷新 |
| **DTO 字段(breaking)/ 行为变更** | 对应行加 **⚠️ 行为变更** 注记(旧客户端后果 + 适配点);admin / miniapp 两篇**都**查一遍(如 submit 收紧同时打 H5 与小程序) | 核对 openapi.json，业务变更按[开发与交付](../process.md)补充 `changelog.d/` 记录 |
| **BizCode 新增或语义变化** | 对应能力图和前端提示分支 | 错误码定义、OpenAPI 和契约测试 |
| **App 准入与作用域** | miniapp.md §1 | [客户端边界](../api-surface-policy.md) |
| **通知类型 / 字典项**（影响前端图标或文案） | admin-web.md §2.5 和 miniapp.md 的通知说明 | 核对 seed 与[字典登记表](../ai-harness/DICTIONARY_SEED_REGISTRY.md)，按红区规则审批 |

发布前按[开发与交付](../process.md)核对快照、版本号与受影响的接入说明。缺口台账按实际发布证据更新。

> **v0.59.0 基础设施说明(D-Throttle)**:10 个命名 throttler 的计数从每进程 Map 改为 PostgreSQL shared storage；IP/路由 key、阈值、TTL、blockDuration、42900 与无 header 契约逐字不变，前端无需适配；该交付切片因此没有单独产生 OpenAPI 契约差异。

---

## 2.5 生成的 TS client(`clients/`,派生物,禁手改)

> **字段真相仍以 live `/api/docs-json` 为准。** 本目录的 client 是从 `openapi.json` 快照派生的**便利产物**,
> 与 §0 铁原则一致:机器能自校验的东西以后端生成物为准,这里只生成、不手抄、不当第二事实源。

**六个 surface 全覆盖**(2026-08-30 Integration Foundation v1 PR6 true-up):部分生成 = 剩下那部分回到手写,
等于亲手制造第二份真相 —— 而消灭第二份真相正是本目录 §0 铁原则要的东西。

| 产物 | 内容 |
|---|---|
| [`clients/shared/`](clients/shared/) | 跨 surface 共用类型的**唯一定义处**:`ApiEnvelope<T>` / `PageResult<T>` / `FetchRequest` / `Fetcher` + 被 ≥2 个 surface 引用的 DTO |
| [`clients/admin/`](clients/admin/) | Admin 管理后台(`/api/admin/**`) |
| [`clients/app/`](clients/app/) | `SRVFApp` 和小程序（`/api/app/**`） |
| [`clients/auth/`](clients/auth/) | 登录与令牌（`/api/auth/**`），`SRVFApp` 通过仓内副本使用 |
| [`clients/system/`](clients/system/) | System 系统面(`/api/system/**`) |
| [`clients/open/`](clients/open/) | Open 无账号公开面(`/api/open/**`,招新 H5 消费) |
| [`clients/integration/`](clients/integration/) | Integration 外部系统面(`/api/integration/**`;产物不内置任何凭证) |

每个 surface 出 `types.ts` + `client.ts`,共用类型从 `../shared/types` 引入并再导出 ——
**消费方仍只需 import 一个 `./types`,但仓内每个类型只有一份定义**(零重复由 selftest 机核)。

客户端头部的 `contractVersion` 来自 `openapi.json` 的 `info.version`。同一版本仍可能有多次变更，定位来源提交和摘要时查[契约锁](../../scripts/contract-digest/lock.json)。
使用 `pnpm docs:feclient` 刷新客户端，用 `pnpm docs:feclient:check` 复核。[跨仓比对](contract-version-registry.md)只校验源文件，部署和切流另核回执。

**产物边界(刻意很窄)**:

- 只有**类型与调用签名**。**不含 baseURL、不含令牌、不含任何鉴权逻辑** —— 传输层由消费方注入一个
  `Fetcher`,登录态怎么带、令牌怎么刷新全在前端仓自己手里(三步登录接线见 [`admin-web.md §3.1`](admin-web.md))。
- `code/message/data` envelope 与分页形状按仓内既有契约表达为 `ApiEnvelope<T>` / `PageResult<T>`。
- 头部带确定性 `inputDigest`,**不含时间戳/git SHA**(治理登记表元规范:时间戳会让逐字比对恒假红)。
- **六个 surface 全生成**,无手写补充面。`auth` 单独成一份而不是往 admin/app 各塞一份:
  它两边都要调,复制就是两份各自演化的定义。

管理端调用示例由消费方提供传输层，方法名取自[生成客户端](clients/admin/client.ts)。

```ts
import { createAdminClient } from './clients/admin/client';
import type { Fetcher } from './clients/shared/types';

export async function readAdminProfile(fetcher: Fetcher) {
  const client = createAdminClient(fetcher);
  return (await client.AdminMeControllerGetMe()).data;
}
```

## 3. 双向怎么用

- **后端 → 前端**:改了能力 → 照 §2 对照表更新 admin-web/miniapp 能力图 + 刷 openapi;前端据此对接。
- **前端 → 后端**:前端发现"想做的任务后端没接口" → 在对应文件的 **gap-ledger 登记一行**(诉求 / 涉及任务 / 期望端点);维护者据此决定出不出 goal。goal 出了/发了 → 回来更新这行状态。
- **漏账警示**:前端仓文档里出现「后端缺口候选」而不回本台账登记 = 漏账(2026-07-17 归一即从 srvf-admin-web 蓝图 §10.4 补登 GAP-009/010,识别与登记之间漂了 11 天)。

## 4. 对接增量的生命周期

发版前的契约增量可先在本页挂「Unreleased 对接增量」节;**随发版把版本号钉上、内容并入两篇正文,不留常驻 Unreleased 节**(两篇正文内的历史 Unreleased 标注同理,应随发版 true-up 为版本号)。已流转完毕的增量:活动参与度量/批量审批(审计刀 5 → **v0.51.0**;见 admin-web §2.1–§2.3/§2.7、miniapp §2)· 活动评价 F2–F4(→ **v0.54.0**;见 admin-web §2.1、miniapp §2.3)。

## 5. 维护协议(谁在什么时候动这里)

| 角色 / 时机 | 动作 |
|---|---|
| 契约类 PR 作者 | 按 §2 在同一 PR 中更新受影响的说明，同时核对后台和队员端 |
| 发布核对 | 核对快照与 `info.version`，有发布回执后更新缺口台账 |
| 前端各仓 | 通过契约锁和对应的生成客户端核对版本、接口与字段，避免手抄统计数字 |
| 维护者 | 核对跨仓入口，将前端反馈记入缺口台账并确定处理范围 |

本 README 自身只做索引 + 协议页,不承载能力图与契约事实。
