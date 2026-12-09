# 契约版本回执登记表(contract version registry)

## 当前源码回执：使用锁定产物

```sh
pnpm contract:report /path/to/SRVFApp /path/to/srvf-admin-web
```

命令先校验后端生成物与 `scripts/contract-digest/lock.json`，再读两个本地检出的生成文件，分别输出 `CONTRACT_MATCH` 或 `CONTRACT_DRIFT`。队员端检查 `src/api/generated/` 的 App、Auth 和 shared；管理端检查 `.generated/` 的 Admin 和 shared。两端的 `pnpm contract:check` 使用同一脚本与锁：每份生成文件的 `inputDigest` 和文件字节摘要都必须与锁定产物一致。回执来自脚本的实际读取，不取决于手抄的版本号。

通过只表示指定源码检出的契约产物一致，不代表构建制品已验证、任何环境已部署、生产版本一致，或允许切流。`cutover:check` 5a 和 5b 保留各自判定；5b 仍待部署证据和维护者确认。

## 历史记录

> **E4 本地候选契约（2026-10-04）**：已离线刷新四个既有App/Admin读响应的可选贡献证明字段及六个surface生成client，
> 路由、权限声明与旧required集合不变；尚未提交、合并或部署，首次满额prepare仍失败，不代表E4验收或交付。
> 外部端未发布、未提供新回执，下表原值不动。默认off、生产NO-GO、shadow／Gate关闭、D8-OPS未执行边界不变。

> **E3-2 D3 候选契约（2026-10-02）**：本轮新增五个 System 影子对账 GET 和最小证据 DTO，
> 生成物已经刷新，但尚未提交／部署，前端也未发布或提供新回执。读面只供显式 GLOBAL Human
> `contribution-shadow.read.evidence`，不提供 HTTP 窗口登记／签字。下表回执数值保持不变；
> 真实业务验收、生产 NO-GO、shadow／Gate 关闭和 D8-OPS 未执行边界不变。

> **D8 合并提示（2026-09-22）**：D8-1 [#1341](https://github.com/BA7IEE/srvf-nest-api/pull/1341) 与
> D8-2 [#1342](https://github.com/BA7IEE/srvf-nest-api/pull/1342) 已合入 main，并已重生成 App/Admin 两个 surface
> 的 client/types；后端仍未部署，也没有收到外部端的新回执。下表因此保持原值；不能用仓库生成物把
> “未回执”改成“已对齐”。

合同 §16.1 第 ⑤ 条的五个端名和旧回执原样保留，供 5b 签字追溯，不作为当前两前端的源码门禁输入。

| 端       | 所用契约版本 | 取证方式                                                              | 填报日期 | 填报人 |
| -------- | ------------ | --------------------------------------------------------------------- | -------- | ------ |
| App      | 未回执       | —                                                                     | —        | —      |
| Admin    | 未回执       | —                                                                     | —        | —      |
| worker   | 同后端       | 同仓同构建:worker 与 HTTP 进程出自本仓同一次构建,不存在独立的契约版本 | —        | —      |
| 管理后台 | 未回执       | —                                                                     | —        | —      |
| 手机端   | 未回执       | —                                                                     | —        | —      |
