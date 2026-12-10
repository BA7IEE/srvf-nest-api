---
name: srvf-auth-security
description: 修改 SRVF 登录、refresh、密码、JWT、限流、Guard 或安全敏感访问行为时使用。
---

# 鉴权变更

按改动范围读取 [认证模块](../../../src/modules/auth/CLAUDE.md)、[权限模块](../../../src/modules/permissions/CLAUDE.md)、
[会话合同](../../../docs/reference/auth-jwt-refresh.md) 和 [安全指引](../../../docs/security.md)。

- 对照现有 payload、验证/撤销顺序、限流分配、审计字段及 E2E；跨模块变更先确认调用链。
- 将失败码、返回体和耗时一起核对，特别留意验证码预检前的密码校验、找回密码的返回字段和外部平台错误映射。
- 用涉及的 auth、users、permissions 单测、契约和定向 E2E 覆盖变更。单列真实第三方链的验证结果。
  生产开关需要维护者另行授权。
