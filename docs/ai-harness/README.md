# 按需资料

此目录不再是开工门禁。只读取任务需要的资料。

| 资料 | 用途 |
|---|---|
| [ROUTE_AUTHZ](ROUTE_AUTHZ.md) | 从路由声明生成的授权清单，journey/契约工具仍消费 |
| [AUDIT_EVENT_REGISTRY](AUDIT_EVENT_REGISTRY.md) | 审计事件注册，业务测试校验 |
| [DICTIONARY_SEED_REGISTRY](DICTIONARY_SEED_REGISTRY.md) | 字典 seed 注册，业务测试校验 |
| [CUTOVER_SIGNOFF](CUTOVER_SIGNOFF.md) | 生产切换签字，`cutover:check` 仍校验 |
| [CAPABILITIES](CAPABILITIES.md) | 能力及业务合同指针 |
| [NEXT_TASKS](NEXT_TASKS.md) | 未完事项入口；不再强制逐 PR 更新 |

## 当前执行入口

| 要核对的内容 | 执行入口 |
|---|---|
| 结构、DTO 和授权声明的静态规则 | `pnpm lint` 通过 [冷 lint](../../scripts/check-cold-lint.ts) 加载 [ESLint 配置](../../eslint.config.mjs) 和 [仓库规则](../../eslint.harness.mjs) |
| 权限目录和代码中的权限声明 | `pnpm check:rbac`，见 [RBAC 检查](../../scripts/check-rbac-map.ts) |
| OpenAPI、客户端和路由授权清单 | `pnpm docs:refresh`，用 `docs:openapi:check`、`docs:feclient:check`、`docs:authz:check` 验证生成物 |
| 管理端与队员端源码契约 | `pnpm contract:report <队员端检出> <管理端检出>`，按 [回执指引](../handoff/contract-version-registry.md) 核对锁定文件。部署证据与切流审批单独核验 |
| 合并、运行时回归和受保护路径 | [CI 工作流](../../.github/workflows/ci.yml) 和 [可信红区工作流](../../.github/workflows/redzone-trusted.yml)，人工步骤见 [开发与交付](../process.md) |

旧 read-tax、计数、CODEMAP、架构债务/尺寸台账、冻结稿分类和事故回放已退出必过检查。
业务验收、切换前检查、ESLint 规则与业务注册表仍有效。
旧版材料可用 `git show harness-v3-final:docs/ai-harness/<文件名>` 读取。
