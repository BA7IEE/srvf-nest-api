---
name: srvf-fe-be-handoff
description: SRVF 前后端 API 对接、接口能力查询与 docs/handoff 更新时使用。
---

# 前后端交接

从 [交接索引](../../../docs/handoff/README.md) 找对应端。字段以 OpenAPI 为准，
权限以 controller 声明、service 判权和权限目录为准。

- 回答页面用哪些接口时，沿任务到端点映射核对现行代码，区分已交付接口与候选方案。
- 同 PR 更新受影响的业务交接说明。生成物按 [检查索引](../../../docs/ai-harness/README.md) 刷新和核对，
  两个前端检出的契约按 [源码回执](../../../docs/handoff/contract-version-registry.md) 比对。
- 缺接口时记录具体业务缺口供维护者决定，不把候选端点写成可调用能力。
- 页面沿活动/队员等所有权轴组织，避免将嵌套子资源拍平成顶级菜单再手选父级。
- 明确前端适配、真实联调和部署是否完成；生成文档不能代替外部端回执。
