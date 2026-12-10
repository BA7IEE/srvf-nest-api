---
name: srvf-api-surface
description: 修改 SRVF controller、DTO、路由、Swagger、OpenAPI 或客户端 surface 时使用。
---

# API 变更

先看相关 controller、service 和契约测试。[API 分层策略](../../../docs/api-surface-policy.md)
定义六个接口面、App 与 Admin DTO 的边界、共享例外和敏感字段出站规则。

- 物理拆分保留原服务调用和行为。需要改变契约时，逐项解释路径、访问声明及字段变化。
- 按 [检查索引](../../../docs/ai-harness/README.md) 刷新和核对生成物，审阅快照差异。
  业务回归和结果说明按 [开发与交付](../../../docs/process.md) 执行。
- 核对 capability 的产品含义及 L3 字段是否有明确出站例外，说明破坏性变化、前端适配和未验项。
