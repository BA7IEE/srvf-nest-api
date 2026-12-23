# Swagger 100% 覆盖(reference · 触碰才读)

> 按需细则；协作规则见根 [AGENTS.md](../../AGENTS.md)。历史来源保存在 `harness-v3-final` 标签。
> 机器锁定:contract snapshot(schema 漂移即红)。

## 6. Swagger 100% 覆盖

- 每个 Controller 方法必须 `@ApiOperation({ summary })`
- 每个 DTO 字段必须 `@ApiProperty({ description })`
- 需鉴权方法必须 `@ApiBearerAuth()`
- 响应类型按返回结构选用,**禁止裸写** `@ApiOkResponse({ type: Dto })`:
  - 单对象:`@ApiWrappedOkResponse(Dto)`
  - 创建成功(HTTP 201):`@ApiWrappedCreatedResponse(Dto)`
  - 可空单对象(HTTP 200,`data: Dto | null`):`@ApiWrappedNullableResponse(Dto)`
  - 数组:`@ApiWrappedArrayResponse(Dto)`
  - **分页:`@ApiWrappedPageResponse(Dto)`**(必须用此装饰器)
- CSV / 204 响应分别用集中定义的 `@ApiCsvResponse()` / `@ApiNoContentResponse()`；不伪装成统一 JSON envelope
- 所有响应装饰器集中放在 `common/decorators/api-response.decorator.ts`
- POST 创建资源保持 Nest 默认 201 并声明 Created response；action / command 若约定 200 必须显式 `@HttpCode(HttpStatus.OK)`，禁止只改文档状态
- `PageResultDto<T>` 是 TS 泛型,`@nestjs/swagger` 无法 reflect 泛型参数,因此分页接口**必须**用 `@ApiWrappedPageResponse(Dto)`,装饰器内部用 `getSchemaPath(Dto)` + `allOf` 显式描述 `data: { items, total, page, pageSize }`,否则前端 SDK 生成器拿到的是单对象 schema。需要在 controller 类上配套 `@ApiExtraModels(Dto, PageResultDto)`

## 7. 路由权限声明

- 新增 Controller 路由必须带一项结构化权限声明装饰器；在 enforce 模式下，未声明路由会由 `AuthzDeclarationGuard` 在 handler 执行前以 `AUTHZ_UNDECLARED` 拒绝。
- 声明族、scope canonical 和示例以 [`ROUTE_AUTHZ`](../ai-harness/ROUTE_AUTHZ.md) 为准。

## 8. 变更核对

修改接口说明或权限声明后运行 `pnpm docs:refresh`，复核 OpenAPI、生成客户端、授权清单和契约快照的差异。
执行 `pnpm docs:openapi:check`、`pnpm docs:feclient:check`、`pnpm docs:authz:check` 及 `pnpm test:contract`。
涉及[红区](../../harness/redzone.json)的变更按[开发与交付](../process.md)由维护者审批。
