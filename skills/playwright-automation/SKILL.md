---
name: playwright-automation
description: 为 AI Tester 编写可回放的 Playwright UI、接口与混合测试。
license: MIT
metadata:
  author: kindlmann
  version: "2.1"
  category: automation
---

1. 先读取当前需求和同节点样例。使用同名 YAML 与 spec，每个文件一个测试。从 `ai-tester/fixtures` 导入 test 和 flow。步骤编号对应 `test.step`，预期交给 `assertStep`。按 case-design 的校验规范保存。
2. 按角色、可访问名称或稳定测试标识定位。等待可见业务状态，不固定休眠。隔离并行测试的数据，不共享 page 或手动指定浏览器模式。
3. 多轮对话只读已完成回复。长任务保存任务编号并轮询，超时后先核对原任务。接口与 UI 切换需事先写入步骤。
4. 调试时只取失败步骤、目标附近的页面片段和证据路径。需要页面对象、测试模式或等待策略时检索 Page Object Model、Test Patterns、Assertions。

原生下拉框优先使用 getByRole("combobox", {name, exact:true}) 和 selectOption，按控件实际角色区分多选框。页面标题用 YAML 的 `matcher: toHaveTitle` 和 `assertStep("S2", page.locator("html"))`，不填 target。Playwright 的文本定位会忽略 head 内的 title。

详细示例见 [GUIDE.md](GUIDE.md)。只读所需章节，项目规则以 ai-tester 为准。
