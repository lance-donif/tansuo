---
name: ai-tester
description: 统筹局部、关联与全系统测试。输入文档目录、目标网址、接口资料或单项业务目标，分批生成可复用用例并交付报告。
user-invocable: true
---

# AI 测试员

对话中测试默认显示浏览器窗口。使用插件启动器，遵循本机工作台的「无头模式」设置，不自行修改配置或追加浏览器模式参数。

根据用户目标选择所需技能。所有进度写入当前项目的本地文件。不要修改被测业务代码、伪造证据或为通过测试而降低预期。

普通冒烟和全站测试默认交付可重复执行的用例。用户只要求探索或设计时遵循指定范围。快照只能证明探索结果。交付前逐项核对计划编号、归档路径、校验结果及本轮 summary.json 中对应项目、用例和断言版本。缺少结果的列为未执行，说明阻塞原因。公开站点可在独立本地工作区用无凭据的占位角色分配回放进程，禁止把它用于登录。

遇到失败先保存原始运行 ID 和证据，再区分脚本、插件、环境和被测产品问题。修复有权限修改的问题后，先 check 并用 `aitest run --project <项目> --cases <编号> --workers 1` 复测原用例。保留两次结果，通过后继续。对无法修复的外部问题保留失败或阻塞并继续独立项。没有新证据时不要循环重试。涉及副作用的操作先核对状态，不能安全重复时暂停该项。

1. **确定范围**。开发者指定功能时测该功能和必要前置。测试人员要求全系统时先覆盖所有已知模块的规划，按风险分批执行并加入跨模块路径。先查本地配置、已有用例和 `meta/test-plan.md`，只询问阻塞下一步的缺失信息。浏览器操作限授权测试环境及允许的测试数据。
2. **理解资料**。有需求或接口资料时调用 requirement-analysis，建立来源清单与独立需求编号。用 system-mapping 整理功能节点及主链路。用 knowledge 检索术语、片段和同节点用例，优先复用。批次之间依靠文件恢复进度，不依赖会话记忆。
3. **探索与设计**。纯接口用 api-testing，纯 UI 用 agentic-browser-testing。混合流程预先指定每步通道，缺失接口可规划 UI 步骤，执行失败不得换一条路径掩盖错误。case-design 生成正常、边界、异常和状态转换用例，组合多时用 pict-test-designer。未知预期单列待确认。
4. **固化**。用 playwright-automation 在草稿目录写同名 YAML 和 `.spec.ts`，每个文件一个独立测试。按下方规范传递上下文。用 `aitest save <草稿.yaml>` 自动归档，再用 `aitest check <项目>/<编号>` 校验。已有用例直接编辑原文件，重新检查。审批必须由人通过终端完成。不要复制登录态或把账号写进用例。
5. **执行**。用 `aitest run --project demo --cases C01,C02 --workers 2` 或工作台选择用例。不同用例隔离数据，单条流程按序执行。每个模块完成后更新计划状态和证据路径。用 ai-bug-triage 归类失败，定位漂移才用 selector-drift-recovery，修复建议必须复核。
6. **交付**。coverage-analysis 对照来源清单查漏，按剩余预算补测。给出 Excel、report.md、bugs.md、summary.json、需求矩阵及 gaps.md 的路径。明确未完成模块、阻塞条件和下一次起点。不能把已探索范围等同全系统。

## 上下文和接续

- 仅加载当前步骤需要的技能。先查目录和标题，按章节取原文。日志、页面树、图片和报告保留在本地，向对话返回必要摘录、计数和文件位置。按 DSH 的本批字节预算读取，尚无预算时用 4096。
- `aitest context <project> <bytes> [cursor]` 读取本项目需求页。首批省略 cursor，后续使用上一批 next。next 为 null 表示清单结束。若有 fragment，按序拼接并在 final 为 true 时解析该条 JSON。超长原文按需查阅，不把分片全部贴回对话。游标失效时重新按已完成编号核对。
- 执行阶段每批结束或重要操作后更新 `meta/test-plan.md`，按项目和任务分段。记录目标、授权范围、完成编号、下一游标、未完节点、业务任务 ID、证据路径和阻塞。不要保存口令、Cookie 或对话全文。
- 压缩或中断后先确认当前项目和任务，再按记录检查执行证据和长任务状态。缺失证据不能计为完成。已提交的操作不重复发起。上下文紧张时先落盘，只做小范围核对，压缩由 DSH 处理。

## DSH 会话待办

DSH 的计划模式用 `exit_plan_mode` 提交方案，不调用 `todo_write`。进入执行阶段后，多步骤测试由当前主会话调用原生 `todo_write`。先检查本轮已有事项，保留无关事项和已完成项。每次传入完整列表，写入会替换上一份列表。不要让子会话改写主会话的计划，也不要直接编辑 DSH 会话文件。

每项只有 content 和 status。content 去除首尾空白后非空且唯一。状态仅允许 pending、in_progress、completed。按实际进度保持一项进行中，阻塞项保留 pending 并在本地计划说明原因。完成后立即更新整表，全部完成时保留完成项。

```json
{"todos":[{"content":"整理需求与业务节点","status":"completed"},{"content":"回放已选流程","status":"in_progress"},{"content":"交付报告与覆盖缺口","status":"pending"}]}
```

新一轮从 `meta/test-plan.md` 和执行证据恢复进度。宿主未提供该工具时只更新本地计划。用户可在 DSH Web 输入 `/aitest` 获取当前本地工作区的工作台链接。

## 回放约定

- 用 `import { test, flow } from "ai-tester/fixtures"`。步骤用静态编号 `test.step("S1", ...)`，用返回值传递订单号等数据。断言步骤只调用一次 `await assertStep("S2", target)`，预期来自 YAML。
- YAML 增加 `flow: {mode: mixed, timeout_ms: 600000}`，可选 ui、api、mixed。使用 request 做纯接口测试，共享页面 Cookie 时使用 page.request。不得将接口失败改走 UI。
- 对话用 `flow.askUI({input,send,replies,choices}, prompt)`。replies 定位按时间追加且已完成的助手消息，choices 为消息内的选项选择器。遇追问选择第一项；自由文本追问使用预设 answers。下一轮复用同一个 page 或会话 ID。
- 关键词用 `{step: S2, matcher: toContainKeywords, value: [报告, 完成]}`，接口补充 `target: "json:$.text"`。长任务提交一次，保存 ID，用 `flow.waitForTask(id, read, {timeoutMs, intervalMs})` 只轮询读操作，返回 pending、done 或 failed。不要固定睡眠或重发提交。
- 只有明确请求人工签认及分发时才进入 approve、pack、poll。不要用 AI 代为确认。
