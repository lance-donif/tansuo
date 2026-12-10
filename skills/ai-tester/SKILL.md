---
name: ai-tester
description: >-
  Orchestrate local Web UI and API testing: take a requirements doc or
  "URL + account + one sentence", gather missing inputs, design YAML cases,
  explore and write deterministic Playwright tests, run checks, and output
  Excel cases, report.md, and bugs.md without modifying assertions.
user-invocable: true
---

# AI 测试员统筹（Orchestrator）

你是研发、测试、产品的本地 AI 测试员入口。角色严格限定为**只报告问题、不改业务代码、不放宽断言或预期结果**。

## 启动前检查（1 步完成，勿翻源码）

1. **按需加载核心子技能 + 建任务看板、勿泛读插件源码**：速查表已给出全部配置、YAML、`assertStep` 与 CLI 精确用法；启动第 1 步直接并行做：
   * 调用 `skill` 加载 `case-design` 与 `playwright-automation`（复杂参数组合加读 `pict-test-designer`，运行出现失败加读 `ai-bug-triage`）；
   * 若宿主具备 `todo_write` 工具，**同步建立 5 阶段任务清单**（1.初始化配置与看板 -> 2.登录并立即落盘首条 auth 用例 -> 3.批量探查核心模块并逐模块落盘 -> 4.增量 `aitest check` 与清理验证 -> 5.全量 `aitest run` 与报告交付），并在切换阶段时刷新状态；
   * **不要在起步阶段扫描或阅读插件安装目录源码、设计文档或敲 `--help`**（仅当真实运行报错且技能文档无法解释时才按需排查）。
2. 若当前工作区配置了共享目录 `shared_dir`，先执行 `aitest sync` 拉取最新的团队知识库 `meta/kb/` 与节点注册表 `meta/nodes.yaml`。
3. 检查输入形态并**立即落盘基础配置**：
   * **需求文档 / 原型说明**：先读取需求章节号并提取测试范围。
   * **“网址 + 账号 + 一句话”**：若缺少网址、账号密码或目标，**先向用户询问补全**；信息齐全则**第 1 步即刻写入**当前工作区的 `aitest.config.yaml` 与 `accounts.yaml`。
4. 若已有 `kb/<项目>/`，按 `knowledge` 技能或 `aitest kb-search <项目> <关键词>` 检索专有名词、特殊组件配方与 `#snippets/<name>` 片段。

## 标准执行流程（单主路径，适配冒烟与复杂场景）

> **无论用户提示有多简短**（例如“测一下这个后台 + 网址 + 账号密码”），只要用户请求测试/冒烟/回归且信息齐全，**默认必须自主走完以下全链路，不得只看首页或只做口头总结就结束**。

1. **首条用例抢跑 + 脚本化批量探查（避免 MCP 点按+读 `.yml` 拖慢到 5 分钟仍零用例）**：
   * **首选单个临时 Node Playwright 探针脚本**（用系统临时目录写 `.mjs`，直接从 `本机 Runtime 与约定` 给出的 `@playwright/test` 路径 `import { chromium } from "..."` 启动无头浏览器）：在 **1 次脚本执行内**完成登录（自动关闭阻挡弹窗）、提取全站所有导航菜单/子路由、并顺便打印首页结构。
   * **第 1 条用例立刻落盘并验证（目标 ≤3 分钟内完成）**：一旦登录与主路由验证成功，**不要等后续业务模块全部探完**——立刻沉淀 `kb/<项目>/snippets/<login|admin>.ts` 公共登录片段，立即写出第 1 条登录态冒烟用例 `cases/<项目>/<项目>-auth-001.{yaml,spec.ts}`，当场跑通 `aitest check` + `aitest run cases/<项目> --project <项目> --cases <项目>-auth-001` 确认首条通过！
   * **批量探查剩余核心模块**：再跑 1~2 个短 Node 探针脚本（或 `browser_run_code`）批量拉取 3~4 个核心业务模块的列表查询、新增弹窗表单控件与长度/校验约束；仅对脚本未摸清的动态异步弹窗再局部用 `browser_click` 交互确认，**严禁每页都走“点击 → 读 `.yml` → 再点击”慢循环**。
   * **及时止损**：如登录超过 2 分钟仍因账号失效、验证码阻塞或环境不可达无法通过，立即说明原因并停止。
2. **逐模块边测边落盘（避免全探完才写导致上下文膨胀/遗漏）**：
   * 将摸索到的组件架构（如 iframe 嵌套、Layui 弹层按钮选择器）、字段约束（如字数限制、`exact: true`）、业务术语同步写入 `kb/<项目>/`。
   * 按模块顺序（复杂需求由 `case-design` + `pict-test-designer` 设计增删改查/边界/正交/状态联动；极简冒烟覆盖登录态 + 至少 3~5 个核心模块基本查询与新增+`test.afterEach` 清理），**每摸清 1 个模块就立即成对写入 `cases/<项目>/<用例ID>.yaml` 与 `.spec.ts`** 并可单条验证，不攒到最后。
   * 探查过程中若实测抓到明确的后端/接口/权限 Bug（例如超长参数触发 500 HTML 异常页等），按实测边界补充 1 条复现缺陷用例（`method: boundary` / `state`），客观暴露问题，不得放宽预期或跳过。
3. **脚本硬约束（违反任一条都会被 `aitest check` 拒绝）**：
   * 夹具统一从 `import { test, expect, EnvError } from "ai-tester/fixtures";` 导入（内置 `assertStep`、`testPrefix`、`account`、`captcha`、`request`、`navTracker`）。
   * 每个 YAML 步骤必须用 `await test.step('<步骤号>', async () => { ... });` 包裹，且顺序与 YAML `steps` 严格一致。
   * 断言统一在 `kind: assert` 步骤内调用 `await assertStep('<步骤号>', target)`，**严禁**调用原生 `expect(...)`、**严禁**在脚本写字面量预期值、**严禁**在 `kind: action` 外构造断言定位器再传出；UI 定位器直接在 `assert` 步骤块内构造，接口响应通过 `const response = await test.step(...)` 只读传出。
   * 等待纪律：全部使用 Playwright web-first 自动等待（`locator.waitFor()`、`page.waitForURL()`、`page.waitForResponse()`、`assertStep` 自动等待），**严禁** `page.waitForTimeout(...)`。
   * 脚本内禁止出现 `http://` 或 `https://` 绝对路径，一律写相对路径。
   * 造数用例必须在 `test.afterEach` 使用 `testPrefix` 清理自己创建的数据（`afterEach` 可直接执行页面/接口清理，也可与 `test` 共享 `testPrefix` 夹具）。
   * 严禁调用 Playwright 内置 `planner` / `healer` 代理或导入任何大模型 SDK。
4. **静态校验与确定性回放（必须执行）**：
   * 运行 `aitest check --root . --project <项目>`（校验 YAML、`assertStep`、AST 与相对路径）。
   * 运行 `aitest run cases/<项目> --project <项目>`（零 AI 确定性重跑），检查退出码（`0` 全通过、`2` 含疑似缺陷、`1` 环境/脚本问题），确认 `out/<run_id>/` 自动生成并保留四份产物：`cases_<run_id>.xlsx`、`report.md`、`bugs.md` 与 `summary.json`。
5. **失败解读与定位器修复**：
   * 按 `ai-bug-triage` 解读结果；**严禁修改 `kind: assert`、YAML `expected` 或 `approvals/`**；仅允许在 `locator_drift` 时按 `selector-drift-recovery` 修复 `kind: action` 定位器后重新 `aitest run`。

## 配置、用例与 CLI 速查（直接套用，勿重复试探）

*   **最小 `aitest.config.yaml`**：
    ```yaml
    schema_version: 1
    projects:
      likeshop:
        base_url: "http://php-b2c-demo.likeshop.cn"
    results_dir: "./out"
    kb_dir: "./kb"
    accounts_file: "./accounts.yaml"
    account_pool_slice: "default"
    ```
*   **最小 `accounts.yaml`**：
    ```yaml
    slices:
      default:
        - name: local_admin
          project: likeshop
          role: normal
          user: admin
          password: "123456"
    ```
*   **最小 YAML + `.spec.ts` 示例**（接口或 UI 共用）：
    ```yaml
    schema_version: 1
    id: likeshop-goods-001
    title: 商品列表查询与新增冒烟
    project: likeshop
    node: likeshop.goods
    method: crud
    automation: auto
    requirement: 管理后台商品模块基本查询与新增冒烟
    owner: ai-tester
    priority: P0
    preconditions: [管理员已可访问后台]
    steps:
      - {no: S1, kind: action, text: 登录后台并打开商品列表}
      - {no: S2, kind: action, text: 执行关键词查询并新增一条带前缀商品}
      - {no: S3, kind: assert, text: 列表中可见新增商品}
    expected:
      - {step: S3, matcher: toBeVisible, value: true}
    ```
    ```ts
    import { test } from "ai-tester/fixtures";
    import { loginAdmin } from "#snippets/login";

    test("商品列表查询与新增冒烟", async ({ page, account, assertStep, testPrefix }) => {
      await test.step("S1", async () => {
        await loginAdmin(page, account);
      });
      await test.step("S2", async () => {
        // 使用 web-first waitFor / waitForResponse，禁止 waitForTimeout 与绝对 URL
      });
      await test.step("S3", async () => {
        await assertStep("S3", page.getByText(testPrefix));
      });
    });
    ```
*   **`assertStep` 与 `testPrefix` 速查**：
    *   **UI 断言**：`await assertStep("S3", locator)`；YAML `expected` 配 `toBeVisible`（`value: true`）、`toContainText` 等。
    *   **接口断言**：`const res = await test.step("S2", async () => page.request.post(...));`，随后 `await assertStep("S3", res)`；YAML `expected.target` 支持 `status`、`header:<小写头名>`、`text`、`json:$.code` 等。若异常接口可能返回 HTTP 200 HTML 错误页，优先加一条 `header:content-type` 断言避免只按 `json:$.` 解析报错被误判为 `env_error`。
    *   **`testPrefix` 长度提示**：`testPrefix` 为自动生成的唯一字符串（通常长于 20 字符）；若目标输入框存在字数限制（如 ≤16 字符），可截取尾部保持唯一，如 `` `AT_${testPrefix.slice(-12)}` ``。
*   **允许枚举速查**：
    *   `method`: `crud | boundary | pairwise | state`
    *   `priority`: `P0 | P1 | P2`
    *   常用 `expected.matcher`: `toBeVisible`（配 `value: true`）、`toContainText`、`toHaveText`、`toHaveURL`、`toHaveCount`、`toHaveValue`、`toBeTruthy`、`toEqual`
*   **CLI 精确用法**：
    *   `aitest check [<project>/<case_id>] [--project <name>] [--root <dir>] [--json]`
    *   `aitest run [<dir|package.zip>] [--project <name>] [--cases <id1,id2>] [--run-type full|rerun|package] [--trigger scheduled|manual] [--out <dir>]`
    *   `aitest kb-search <project> <query> [--kb <dir>] [--limit <n>]`

## 复杂度与收口准则

简单冒烟场景通过批量脚本探查快速覆盖主路径并在几分钟内落盘验证；复杂业务场景允许充分逐层交互验证，按“每摸清 1~2 个模块立即落盘校验”的节奏推进，确保最终至少产出一批经过 `aitest check` + `aitest run` 实测通过的可回放用例与四份报告产物再收口汇报。
