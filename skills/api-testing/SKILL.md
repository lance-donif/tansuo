---
name: api-testing
description: 依据接口契约设计并回放 API 流程，验证响应和业务状态。
license: MIT
metadata:
  author: kindlmann
  version: "2.3"
  category: automation
---

1. 从接口契约选取当前操作、参数约束、角色、返回结构和状态变化。按端点查阅，避免一次加载完整 OpenAPI。
2. 通过 request 发送请求，使用返回的业务 ID 连接后续步骤。需要同一浏览器会话时用 page.request。预先定义哪些步骤由 UI 完成。请求失败不能临时切换通道。
3. 校验状态码、关键字段、错误和业务结果。用 YAML 预期与 assertStep 检查真实响应，长任务只轮询已有编号。不要记录密钥或原始会话。
4. 区分边界、空结果、重复操作和异步失败。需要契约校验或请求模式时查 Schema Validation、Playwright API Testing、Test Patterns。

详细示例见 [GUIDE.md](GUIDE.md)。只读所需章节，项目规则以 ai-tester 为准。
