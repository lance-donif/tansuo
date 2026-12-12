# 本地工作台与 Flow 回放

## 用例及执行边界

一条 Flow 是一个同名 YAML 与 Playwright spec 组成的独立测试。YAML 保存步骤、预期和运行预算，spec 实现具体交互。没有第二套脚本解释器。一个项目内编号唯一，跨项目用项目名和编号共同定位用例、报告与执行证据。不同角色账号使用独立浏览器上下文。

UI 用 page，API 用 request。混合流程使用两个夹具或 page.request，共享页面登录 Cookie 时选择后者。用 test.step 的返回值传递业务 ID。只有事先设计的步骤允许切换通道，接口失败直接报告。完整的可执行示例见 [工作台回归测试](../../scripts/test-workbench.mjs)。

### 多轮对话

在草稿目录保存 C01.yaml 和 C01.spec.ts。选择器按被测页面调整。每轮等待应用追加一条已经完成的助手消息，避免把上一轮的内容或流式中间态当成结果。

```yaml
schema_version: 1
project: demo
id: C01
title: 按月份生成报表
node: demo.reports.chat
method: state
automation: auto
requirement: REQ-1
owner: qa
priority: P1
flow: {mode: ui, timeout_ms: 600000}
preconditions: []
steps:
  - {no: S1, kind: action, text: 生成报表并按月分组}
  - {no: S2, kind: assert, text: 检查最终回复}
expected:
  - {step: S2, matcher: toContainKeywords, value: [报表, 月份]}
```

```ts
import { test, flow } from "ai-tester/fixtures";

test("按月份生成报表", async ({ page, assertStep }) => {
  const reply = await test.step("S1", async () => {
    await page.goto("/reports");
    const panel = {
      input: page.getByRole("textbox"),
      send: page.getByRole("button", { name: "发送" }),
      replies: page.locator("[data-role=assistant][data-state=done]"),
      choices: "[data-choice]",
      question: "[data-question]",
    };
    await flow.askUI(panel, "生成报表", { answers: ["今年"] });
    return flow.askUI(panel, "按月份分组");
  });
  await test.step("S2", async () => {
    await assertStep("S2", reply);
  });
});
```

每次选当前消息内第一个可见选项。自由文本追问按顺序消耗 answers，默认最多追问 8 次。缺少答案或超过上限时记录待处理。关键词按字面、区分大小写、全部包含，不能证明语义正确。API 使用同一 matcher 配合 `target: "json:$.answer"` 或 `target: text`。API 多轮对话可用 `flow.ask(prompt, exchange, {answers})`，exchange 绑定会话，返回 `{kind:"choice",options}`、`{kind:"question"}` 或 `{kind:"answer",value:response}`。

### 接口长任务

将下面的读取逻辑放在 action 步骤。id 来自单次提交或上次保存的业务任务编号。回放现有 ID 时不要再次提交任务。使用返回的真实 response 调用 assertStep。

```ts
const response = await flow.waitForTask(id, async (taskId, remainingMs) => {
  const res = await request.get("/jobs/" + encodeURIComponent(taskId), { timeout: remainingMs });
  if (!res.ok()) return { state: "failed", reason: "HTTP " + res.status() };
  const data = await res.json();
  if (data.status === "done") return { state: "done", value: res };
  await res.dispose();
  if (data.status === "failed") return { state: "failed", reason: data.reason };
  return { state: "pending" };
}, { intervalMs: 2000, timeoutMs: 1200000 });
```

轮询期间仍占用一个 Playwright worker。流程预算 flow.timeout_ms 要包含准备、等待和断言，整次运行受 run_timeout_ms 限制，默认 30 分钟。声明 flow 的用例禁止整条自动重试，防止重复提交。中断后可显式传入已有任务编号继续查询，浏览器状态和本地执行队列不跨进程恢复。

## 需求覆盖与模型

在 meta/requirements.yaml 写入独立的验收条件清单。共享模式放在共享根目录的 meta 下。用例的 requirement 精确引用本项目内的编号。

```yaml
- project: demo
  id: REQ-1
  title: 可按月份生成报表
  source: 报表需求第 2 章
```

- 质量看板按活跃用例统计设计覆盖，列出无用例的需求。未提供清单时显示未知。
- 本批 Excel 需求覆盖矩阵及 coverage.json 保留来源和未选中的需求。只有本批已完成，关联用例非空、均有预期、获人工确认且通过，才标为本批已验证。局部批次不能替代全库结论。
- 节点覆盖仅使用完成的定时全量结果，分母为已注册节点。任一挂载的活跃自动化用例未通过，节点就不能标为已验证。
- 可选设计模型使用 Chat Completions 协议。在获准的本地网关配置 ai.enabled、ai.base_url、ai.model。若 Jev 已通过兼容网关部署，填写实际模型标识。执行 `aitest plan demo REQ-1 > draft.json` 只发送选中的编号及标题，草案须复核，不会执行模型返回内容。没有验证 Jev 专用协议或真实服务。
- ai.enabled 还会启用既有全库与入库试跑后的可选漂移诊断，可能向配置端点发送用例源码。离线执行端保持关闭。手工重跑不调用该诊断。

## 工作台

DSH Web 的 `/aitest` 命令按当前会话的本地目录启动工作台，返回本机动态端口链接，宿主卸载时释放。命令行 serve 默认本机端口 3780。按账号批次并行，多个回放请求共享本地串行队列，避免同时占用同一账号。暂停和停止在批次之间生效，暂停期间总预算仍计时。共享模式提交文件队列，由 poll 执行。

测试侧不调用模型时仍可以测试真实 AI 服务，前提是被测服务本身可用。测试侧不根据任意回答生成下一轮问题。
