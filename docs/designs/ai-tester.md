# AI 测试员（AI Tester）

*   **Author:** Lance
*   **Status:** Proposed
*   **Date:** 2026-12-10

--------------------------------------------------------------------------------

## Overview

AI 测试员是一套给研发、测试、产品使用的测试工具。开发写完代码后，它先在本地按测试用例跑一轮 Web 界面测试和接口测试，然后交出三样东西：Excel 测试用例、测试报告（`report.md`）、bug 清单（`bugs.md`）。测试人员和产品人员也可以只给"网址 + 账号 + 一句话"或一份需求文档来启动测试。

它的角色是测试人员：只报告测出了什么，不改业务代码，不为了让用例通过而修改断言或预期结果。修不修、怎么修由开发决定。

跑通的用例可以不经过 AI 直接重跑。多人的用例汇总到一个内网执行端定时回放；这个执行端没有外网，默认不调用 AI。

首批使用者约 10 人，后续推广到多个项目组。

## The Problem

1.  **简单功能占用测试人员时间。** 增删改查、边界值、常见状态切换这类检查，现在都要测试人员手工过一遍。他们因此没有余力去做跨上下游系统的整体验证，而这类验证只有人能做。
2.  **需求变得快，用例跟不上。** 前期写好的用例很快过期，没人维护。需要一种办法：需求或原型一下来，就能快速产出一份可用的用例。
3.  **自动化脚本只留在个人电脑上。** A 和 B 各自在本地写了脚本，无法汇总复用。用例越多，越没有一个地方能统一执行和查看。
4.  **内部页面难以自动化。** 页面为了兼容做了很多特殊写法，通用的 AI 点击和录制回放都不稳定。项目里的专有名词，AI 也不认识。
5.  **领导看不到测试质量。** 现在没有一个地方，能展示哪些用例跑过、哪些通过、发现了哪些问题。

## Goals

*   **G1 本地闭环**：开发在 AI IDE 或 DSH 中用一条指令触发测试，输入是网址加账号或需求文档（已有用例可用 `aitest run` 一条命令重跑）。每次运行都产出 Excel 用例、`report.md`、`bugs.md` 三个文件，放在同一个产物目录里。
*   **G2 用例设计方法**：生成的用例覆盖增删改查、边界值、正交组合、状态联动四类方法。Excel 里每条用例都标明用了哪种方法、关联哪条需求。
*   **G3 只报告**：断言和预期结果的任何改动都能被检测到，没有经过人工确认的不能打包，也不能在执行端执行。本地允许运行未确认的用例，但报告和 `bugs.md` 逐条标"预期未确认"。每条失败都归到四类之一：疑似缺陷 / 页面已变需重录 / 环境问题（账号、数据、验证码）/ 需求变更。只有"疑似缺陷"才进入 `bugs.md`。
*   **G4 无 AI 重跑**：跑通的用例保存成确定性脚本。之后重跑不调用任何大模型，能在没有外网的内网执行端运行。本地运行的验证码识别模型不受这条限制。
*   **G5 多人用例汇总**：不同人提交的用例按"项目 → 页面节点 → 操作"归类并汇总。同一项目、同一节点下内容相同的用例，不论是谁提交的，都只执行一次、只计数一次。坏掉的用例能导出，退回给它的负责人。
*   **G6 可展示的质量证据**：提供一个查看页面，列出用例、执行结果和 bug。本地看到的页面和部署到服务器上的页面是同一套。
*   **G7 适配内部页面**：用户不需要预先提供任何代码或资料，只需要说"去测什么"；缺网址、账号这类信息时，AI 主动向用户要。AI 在测试中摸索出来的专有名词、特殊组件的操作方法、可复用的步骤，都沉淀进项目知识库，下次直接复用。测试环境的验证码能自动识别。

## Non-Goals

*   **不修改业务代码，不放宽断言或预期结果。** 这条在任何阶段都不做。
*   **App 端和 PC 客户端不在本期范围。** 本期只做 Web 界面和接口。
*   **本期只保证 Windows x64 和 Linux x64。** 麒麟、统信、ARM、龙芯放到后续阶段。
*   **不做用例的语义合并。** 两条用例"意思相近但写法不同"时，不自动判断成同一条；去重只看内容是否完全一致，以及归属的节点。
*   **本期不做全站自动巡检。** 遍历所有页面和接口属于后续阶段。
*   **不自研浏览器执行引擎。** 执行层复用现成的开源框架（本期选定纯 Playwright Test，见 Technical Plan 与 Alternatives Considered）。
*   **执行端不做 AI 自动修复。** 平台预留 AI 开关，默认关闭；打开后也只给出几个修复选项让人选，不会自动应用。

## Open Questions

已经确认、不再作为问题的事项：内部页面可以用 Playwright 稳定定位（团队现有的手写自动化用例都能正常运行）；验证码一律用现有识别模型处理；DSH 出现不兼容的升级时，暂时只用技能包；运行环境按"一台电脑、给一个网址就能测"来设计，不依赖其他基础设施。

*   **Q1 国产系统（后续阶段）**：麒麟、统信用的是什么 CPU（x86、ARM、龙芯）？Playwright 自带的 Chromium、系统自带的浏览器能不能用？本期不做，后续阶段再实测。

## Critical User Journeys (CUJs)

### CUJ 1：开发自测

*   **Given**：开发在本地启动了服务，AI IDE 里装了技能包。不需要预先准备任何代码或配置。
*   **When**：开发对 AI 说"测一下订单列表的增删改查"。AI 发现缺网址和账号，就向开发要，把网址记进本机 `aitest.config.yaml` 的项目映射里，把账号记进本机的 `accounts.yaml`。
*   **Then**：产物目录里出现三个文件：Excel 用例、`report.md`、`bugs.md`。`bugs.md` 里只有"疑似缺陷"；未经人工确认的用例在报告和 `bugs.md` 中逐条标"预期未确认"。跑通的用例已保存成 YAML 加脚本，可以无 AI 重跑。

### CUJ 2：提交用例，内网回放

*   **Given**：开发本地已有跑通且经人工确认（`aitest approve`）的用例。
*   **When**：开发执行打包命令，生成的 zip 投放到共享文件夹。
*   **Then**：执行端读取这个包，按本机配置的被测地址和账号池，不调用任何大模型就跑完，在同一个文件夹里写回回执：已接收、重复、ID 冲突或具体执行结果。坏掉的用例被导出，退回给负责人。

### CUJ 3：领导查看质量

*   **Given**：执行端已经积累了多次运行结果。
*   **When**：领导打开查看页面。
*   **Then**：页面首屏突出展示真实且可点开查看用例与证据的指标，不从分母里隐藏失败或待确认用例（执行端首屏默认只统计 `run_type: full` 且 `trigger: scheduled`、`run_status: completed` 的定时全库回放，所有手动重跑统一标为 `rerun` 单独展示、不污染全库指标）：
    *   **通过率**：首屏最显眼展示最近一次有效完成的定时全库回放通过率，同时标出分母（全库活跃自动化用例总执行条数）。
    *   **用例规模与增长**：活跃自动化用例总数及增长曲线，按项目、页面节点、设计方法分布。
    *   **累计节省人工时间**：仅统计有效完成（`run_status: completed`）的定时全库回放自动执行总条次（各次定时全库回放执行条数之和，不含手动重跑），乘以配置的单条人工折算分钟数（默认 5 分钟）换算为小时。
    *   **发现的缺陷**：本地页面展示提测前拦下的疑似缺陷数；执行端页面展示累计发现的疑似缺陷数（按 `case_id + 断言哈希 + 连续失败周期` 去重：同一未修复缺陷连续失败只计 1 个，用例恢复通过后再次回归失败开启新周期重新计数），以及经人确认的缺陷数与误报数（来自 `meta/overrides/<项目>.yaml`），按严重程度分布（无 AI 时默认取 YAML `priority`，可由人工定级覆盖）。
    *   **页面节点覆盖与趋势**：已验证节点（该节点下至少有 1 条活跃自动化用例且最近一次定时全库回放全部通过）占 `meta/nodes.yaml` 已注册节点总数的比例（未注册候选节点单独列出、不计入分母）；最近一次和近 30 次定时全库执行的四类归类趋势（来自 `results/runs/`，本地来自 `out/`）。

    点"重跑"不经过 AI 重新执行一遍（服务器端向 `queue/` 投递请求由 `aitest poll` 串行执行；本地直接调用本机 `aitest run`）。

## Technical Plan (Architecture)

### 术语

*   **DSH**：[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，一个开源的 AI 代理运行框架，自带 Web 界面，功能都以插件形式扩展。目前还是开发者预览版。
*   **蜂巢模式**：多个 AI 代理分工协作的工作方式，由一个统筹代理分配任务，其余代理并行执行，并在同一块看板上交流。
*   **项目知识库**：AI 在测试过程中自己生成并维护的资料。纯本地模式下（未配置或不可达共享文件夹）直接读写本地 `kb/<项目>/`；接入共享文件夹后，权威副本存放在 `meta/kb/<项目>/`，由 `aitest` 单点合入、本地只读拉取。包括按词条/组件拆分的 Markdown（含 YAML Frontmatter）文件（`glossary/*.md` 专有名词、`components/*.md` 特殊组件操作说明）和可复用的步骤片段（`snippets/*.ts`，例如"登录 + 验证码""操作某种特殊下拉框"），由 `minisearch` + Node 26 内置 `Intl.Segmenter`（叠加专有名词词典优先匹配）提供全内存离线检索。用户不需要预先提供任何代码。

### 已定的架构选择

| 问题 | 选择 |
| :-- | :-- |
| 核心逻辑放在哪里 | 技能包是主体。确定性的步骤写成技能包自带的命令 `aitest`，不写成给 AI 读的说明。 |
| 一条用例以哪份为准 | 结构化用例文件（YAML）为准，预期值只存在于 YAML。 |
| 用例怎么送到内网 | 共享文件夹加 zip 包，带清单和回执。 |
| 执行层 | 纯 Playwright Test。AI 通过 Playwright MCP 编写标准脚本；执行时不调用任何大模型。 |
| 依赖交付 | 开发调试阶段可以联网安装；最终交付离线发行包，所有依赖都打包在里面，内网不做任何安装。 |
| 凭据 | 内部自用，账号密码明文存放，不做脱敏（作者决定，见 Risks & Mitigations）。 |

### 总体结构

```mermaid
flowchart LR
  subgraph Local["本地（开发、测试、产品）"]
    IDE["AI IDE 或 DSH"] --> Skills["技能说明"]
    Skills --> CLI["aitest 命令"]
    CLI --> PW["Playwright Test"]
    PW --> Out["产物：Excel / report.md / bugs.md"]
    CLI --> Pack["aitest pack：zip 用例包"]
  end
  Pack --> Share["共享文件夹"]
  subgraph Intranet["内网执行端（无外网、默认无 AI）"]
    Poll["aitest poll"] --> PW2["Playwright Test"]
    PW2 --> Results["结果与回执"]
    Results --> Site["aitest serve"]
  end
  Share --> Poll
  Results --> Share
```

本地和内网共用同一套 `aitest` 命令，区别只有一处：本地由 AI 调用，内网由系统定时任务调用（Windows 用任务计划程序，Linux 用 cron）。

### 技能包的组成

#### 技能说明（`skills/`，平铺 `<kebab-case>/SKILL.md` 兼容 DSH `/` 发现，共 3 个自建 + 6 个开源 MIT）

*   **自建核心技能（3 个）**：
    *   **`ai-tester`（统筹）**：判断输入是网址加一句话还是需求文档，缺参主动向用户要，然后按序调度以下开源与自建技能及 `aitest` 命令（严禁引入 Playwright 内置 `planner`/`healer` 代理）。
    *   **`case-design`（用例设计）**：按增删改查、边界值、正交组合（调用 `pict-test-designer` + 本地 PICT）、状态联动四类方法拆分测试点，直接写成唯一真源 YAML。
    *   **`knowledge`（文件型知识库）**：读写本地 `kb/<项目>/`（`glossary/*.md`、`components/*.md`、`snippets/*.ts`），通过 `aitest kb-search` 检索专有名词与组件配方。配置了共享文件夹时，探索前调用 `aitest sync` 只读拉取 `meta/kb/<项目>/` 与 `meta/nodes.yaml`，新沉淀内容随 `aitest pack` 的 `kb_delta/` 由 `aitest poll` 单点合入（本地 AI 不直接写共享目录）。
*   **直接引入的开源技能（6 个，均为 MIT 协议）**：
    *   **`agentic-browser-testing`**（`petrkindlmann/qa-skills`）：Playwright MCP 目标驱动探索与稳定路径毕业转为确定性脚本。
    *   **`playwright-automation`**（`petrkindlmann/qa-skills`）：TypeScript `@playwright/test` 编码规范、角色定位器与自动等待纪律（在 `ai-tester` 中断言统一经 `assertStep` 与 `test.step`）。
    *   **`api-testing`**（`petrkindlmann/qa-skills`）：Playwright `APIRequestContext` 接口与契约测试。
    *   **`selector-drift-recovery`**（`petrkindlmann/qa-skills`）：UI 改版后定位器恢复（在 `ai-tester` 中仅限修改 `kind: action` 定位器，严禁触及 `kind: assert` 与 `approvals/`）。
    *   **`ai-bug-triage`**（`petrkindlmann/qa-skills`）：失败指纹去重与分级定级（配合 `ai-tester` 只报告、不改断言）。
    *   **`pict-test-designer`**（`omkamal/pypict-claude-skill`）：PICT 正交组合与约束建模。

#### `aitest` 命令（Node.js 26.15.0 LTS，AI 和定时任务都能调用）

| 子命令 | 作用 | 主要输出 | 失败时退出码 |
| :-- | :-- | :-- | :-- |
| `aitest sync` | 配置共享文件夹时，只读拉取 `meta/kb/` 与 `meta/nodes.yaml` 到本地缓存 | 本地 `kb/` 与 `nodes.yaml` 副本 | 1 |
| `aitest kb-search <project> <query>` | 用 `minisearch` + Node 26 `Intl.Segmenter`（叠加专有名词词表优先匹配）检索本地知识库 | 匹配词条/组件/片段 JSON 列表 | 1 |
| `aitest check` | 校验 YAML 与 `.spec.ts` 结构约束（细则见下文数据模型）、断言哈希与确认记录 | 终端报告 | 1 |
| `aitest approve <project>/<case_id>` | 由人在交互式终端（TTY）执行：展示 `expected` 与 `kind: assert` 代码块差异，键入确认后写入确认记录（非交互调用直接拒绝） | `approvals/<项目>/<用例ID>.json` | 1 |
| `aitest run` | 执行用例，归类失败，生成三份产物与运行摘要 `summary.json`（未确认用例逐条标"预期未确认"） | `out/<run_id>/` | 有疑似缺陷时为 2，其余失败为 1 |
| `aitest pack` | 先执行 `check`（含确认记录校验），再打成 zip 包（跳过手工用例） | `<提交人>_<时间戳>.zip` | 1 |
| `aitest poll` | 单次执行：默认高频模式处理新包（含知识库增量合入）与 `queue/` 队列，无任务即退出；加 `--full` 触发定时全库回放并刷新 `graph.json`（遇活跃锁被存活进程占用时自动退化为向 `queue/` 投递定时全库任务） | `results/packages/<包名>/`、`results/runs/<run_id>/` | 1 |
| `aitest graph` | 从用例库 YAML 与长期运行摘要重建业务图索引 | `graph.json` | 1 |
| `aitest serve` | 启动只读展示加重跑请求入口（服务器重跑向 `queue/` 投递请求；本地重跑调用本机 `aitest run`） | HTTP 服务 | 1 |
| `aitest doctor` | 断网自检 | 终端报告 | 1 |

#### 配置文件与内置确定性能力

*   **配置文件**：唯一的配置文件是 `aitest.config.yaml`，字段包括：`projects.<项目>.base_url`（按项目的被测网址）、结果目录、共享文件夹路径、浏览器路径（可选）、账号池文件路径、本机账号段（`account_pool_slice`）、本地知识库路径、`serve.host`（默认 `127.0.0.1`，服务器部署改 `0.0.0.0`）与 `serve.port`、`approvers`（确认人白名单，仅执行端生效）、`metrics.minutes_per_case`（单条折算人工分钟数，默认 5）、单次确定性回放时长上限、DSH 探索上限（token 与时长硬上限；AI IDE 路径仅作为技能说明软约束，由宿主 IDE 配额控制）、`ai.enabled`、`ai.base_url`、`ai.max_cases_per_run`、`ai.max_tokens_per_run`。各字段的类型和默认值在详细实施计划中列出。
*   **技能包内置的确定性能力**：只有三样，都随技能包发布，不需要用户提供。
    *   验证码识别：通过 `onnxruntime-node` 在 Node 里直接加载现有的 ONNX 模型。
    *   `EnvError`：一个约定的错误类型。AI 生成的登录、验证码、造数步骤失败时，统一抛出它，方便归类。
    *   `assertStep`、只读运行上下文与跳转记录 fixture：包装 Playwright 原生 `request`（将真实返回的 `APIResponse` 登记到模块私有 `WeakSet` 供不可伪造校验），统一执行 UI 与接口断言，注入只读 `testPrefix` 与当前账号，并在运行期记录页面跳转写入 `summary.json`。

### 用例的数据模型

每条用例由一个 YAML 文件组成；自动化用例再加一个脚本文件：

```text
cases/<项目>/<用例ID>.yaml                 # 真源：步骤、预期、元数据（节点由 YAML 的 node 字段表达，与执行端一致）
cases/<项目>/<用例ID>.spec.ts              # 执行文件，只有 automation: auto 时才有
approvals/<项目>/<用例ID>.json             # 断言的人工确认记录
```

YAML 结构：

```yaml
schema_version: 1
id: crm-order-list-003
title: 订单列表按状态筛选
project: crm
node: crm.order_list          # 优先选 meta/nodes.yaml 中已有节点；未注册节点在执行端记为候选
method: crud | boundary | pairwise | state   # 增删改查 / 边界值 / 正交 / 状态联动
automation: auto | manual
requirement: REQ-123          # 需求编号或需求文档里的章节号
owner: zhangsan
priority: P0 | P1 | P2
account_role: normal          # 可选，匹配 accounts.yaml 中的 role
preconditions: [已登录, 存在 3 条待审核订单]
pict: {model: pict/order_filter.txt, seed: 42}   # 只有 method 为 pairwise 时才写
steps:
  - {no: S1, kind: action, text: 打开订单列表}
  - {no: S2, kind: action, text: 状态选择"待审核"}
  - {no: S3, kind: assert, text: 列表只显示待审核订单}
expected:
  - {step: S3, matcher: toHaveCount, value: 3}
  # 接口断言示例：- {step: S4, target: "json:$.code", matcher: toBe, value: 0}
```

*   **步骤、路径与片段解析约定**：每个 YAML 步骤在 `.spec.ts` 中都必须用 Playwright 原生 `test.step('<步骤号>', ...)` 包裹，`aitest check` 校验两边步骤编号一一对应。脚本里只能写相对路径，`aitest check` 遇到绝对网址（`page.goto('http...')` 或 `request` 的绝对地址）就拒绝，运行时由 `aitest` 把 `projects.<项目>.base_url` 注入 Playwright 的 `use.baseURL`。引用知识库步骤片段一律使用固定模块别名 `#snippets/<name>`；`aitest run` 启动 Playwright 子进程时注入自定义模块解析钩子（兼容 Playwright TS 转译加载器），**按导入方文件路径（per-importer）**与运行上下文动态路由到 `<kb_path>/<project>/snippets/`（本地）、`<pkg_dir>/snippets/`（单包运行）或 `<case_dir>/snippets/`（执行端同批次多用例并行时各自隔离），三处源码逐字节一致、无需改写；`aitest pack` 与去重哈希递归收集片段间的传递引用。
*   **跨步骤数据传递与执行型断言（`assertStep`）**：
    *   跨步骤只读契约：动态数据前缀 `testPrefix` 与当前账号由内置 fixture 以只读字段注入，供 `action`、`assert` 与 `afterEach` 共用（YAML 的 `expected.value` 可引用 `{{testPrefix}}`）；接口响应通过 `const response = await test.step('S1', ...)` 不可变传递（或直接在 `kind: assert` 内发起请求），`assertStep` 在运行时通过内置 `request` 包装 fixture 维护的模块私有 `WeakSet.has(response)` 校验其确为真实返回的 `APIResponse` 对象以防伪造（因 `APIResponse` 仅为 TypeScript 接口、无公开构造函数）。
    *   UI 断言：`await assertStep('S3', page.locator(...))`，定位器必须在 `kind: assert` 块内直接构造；内部按 YAML 中 `step: S3` 的全部 `expected` 条目依次执行标准 web-first 自动等待；**禁止断言前做 `count()` 预检**，仅在正向断言失败后的 `catch` 中做一次 `count() === 0` 事后诊断（对 `toHaveCount(0)`、`toBeHidden` 等反向断言不做该诊断）。
    *   接口断言：`await assertStep('S3', response)`，先判 `response.status() >= 500` 归为"疑似缺陷·待确认"，再按 YAML 中 `step: S3` 的 1 至多条 `expected`（`target` 为 `status` 或 `json:$.path`）依次断言，单次请求可同时校验状态码与多个响应字段。
    *   `aitest check` 浅层结构校验：每个 `kind: assert` 步骤对应 1 至多条同编号 `expected` 与恰好 1 次 `assertStep()` 调用；禁止在 `test.step` 外声明跨步骤 `let`/`var`；禁止在 `kind: assert` 外调用 `expect`/`assertStep`；禁止 UI 断言定位器来自 `kind: action` 返回值；禁止脚本字面量预期值。
*   **人工确认**：断言哈希由三部分规范化后共同计算：`steps[].{no, kind}`、`expected`，以及 `.spec.ts` 中所有 `kind: assert` 对应 `test.step` 代码块的规范化原文（去注释、统一空白）。这同时覆盖 UI 与接口断言，无需复杂 AST 数据流分析，且允许修复逻辑自由修改 `kind: action` 步骤而不破坏哈希（修改 `kind: action` 篡改前置状态的残余风险由打包前人工 diff 审阅兜底）。`aitest approve` 必须在交互式终端（TTY）展示差异并由人键入确认（非交互调用直接拒绝），确认人身份取操作系统用户名（`os.userInfo().username`），结果写入 `approvals/<项目>/<用例ID>.json`。`aitest check`、`aitest pack` 和执行端三处比对哈希，执行端同时核对确认人是否在 `approvers` 白名单里。本地 `aitest run` 允许运行未确认用例，但必须在 `report.md` 和 `bugs.md` 中逐条标"预期未确认"。
*   **手工用例边界（`automation: manual`）**：仅用于本地设计评审与 Excel 生成，不要求 `.spec.ts`、不参与执行；`aitest pack` 显式跳过手工用例并打印跳过条数，手工用例不入执行端库、不计入自动化通过率分母与节点覆盖率。

### 执行规则

*   **无大模型执行**：共享的用例是标准 Playwright 脚本，断言统一通过 `assertStep`（封装 Playwright `expect` 与接口 `request` 断言）执行。
*   **版本兼容**：Playwright 的版本由执行端的发行包决定，用例包只要求主版本和次版本相同。执行端升级前，先用一组通过过的基准用例包跑一遍回归。
*   **运行摘要**：每次 `aitest run` 除三份产物外，写出永久保留的 `summary.json`，记录 `run_type`（`full` / `rerun` / `package`）、`trigger`（`scheduled` / `manual`）、`run_status`（`completed` / `aborted`）、每条用例的结果与断言哈希，以及轻量 fixture 在运行期捕获的页面跳转列表。

#### 失败归类

`aitest run` 按以下优先级判定（从 Playwright JSON reporter 读取失败所在的 `test.step` 标题）。**测试主体失败优先于清理失败**：`test.afterEach` 清理失败绝不覆盖测试主体已产生的失败归类，只把清理失败与残留前缀写入 `report.md` 告警栏。

| 顺序 | 条件 | 归类 | 进 `bugs.md` |
| :-- | :-- | :-- | :-- |
| 1 | 浏览器/页面进程崩溃；非 Playwright 的步骤片段运行时代码异常（如 `ReferenceError`/`TypeError`） | 环境问题，加"待确认"标记 | 否 |
| 2 | 测试主体或前置 fixture 抛出 `EnvError`（登录、验证码、造数、缺少匹配角色账号）；主文档导航失败或被测域核心请求失败（排除 `net::ERR_ABORTED` 与第三方外链）；接口连接失败 | 环境问题 | 否 |
| 3 | YAML 里 `kind: action` 的步骤失败 | 页面已变需重录 | 否 |
| 4 | `kind: assert` 正向断言失败且 `catch` 中事后诊断 `count() === 0`；接口返回 5xx | 疑似缺陷，加"待确认"标记 | 是，单独列出 |
| 5 | 其余 `kind: assert` 步骤失败；接口返回的状态码或字段与预期不符 | 疑似缺陷 | 是 |
| 6 | 测试主体通过但 `test.afterEach` 清理失败；或其余无法判定的失败 | 环境问题（未判定项加"待确认"标记） | 否 |

*   **超时**：超时类失败先用单个 worker 复测一次，再按上表归类。
*   **人工改判**：权威副本存放在共享文件夹 `meta/overrides/<项目>.yaml`（人工编辑，改动保留 `.bak`；执行端读取遇 YAML 语法错误时告警并自动回退读取 `.bak`），分两类键管理：
    *   **缺陷周期级改判**（`确认缺陷`、`误报`、`severity` 严重程度覆盖）：**强制绑定** `(case_id, 断言哈希, cycle_start_run_id)`（`report.md` 与查看页面在每条失败周期旁直接输出 `cycle_start_run_id` 供复制），仅作用于该连续失败周期——周期关闭（用例恢复通过）后，历史累计统计永久保留该周期的确认/误报/定级，而后续新的回归失败因 `cycle_start_run_id` 不同天然不继承旧改判。
    *   **需求级改判**（`需求变更`）：绑定 `(case_id, 断言哈希)`，持续生效直至断言哈希变更。

### 产物

*   **Excel**：由 `aitest run` 从 YAML 生成，使用 exceljs，每次运行一个文件。列为：用例 ID、标题、项目、页面节点、设计方法、关联需求、优先级、前置条件、步骤、预期、自动化、负责人、本次结果、归类。Excel 是只读的，改了也不会写回 YAML。
*   **`report.md`**：本次运行的范围、各类结果的数量、"待确认"清单、每条失败的归类和下一步动作。
*   **`bugs.md`**：只收"疑似缺陷"。字段固定为：用例 ID、复现步骤、预期、实际、证据（截图或 trace 路径）、环境、严重程度（本地有 AI 探索时可由 AI 建议初始级别，无 AI 执行端默认取 YAML 的 `priority` `P0`/`P1`/`P2`，最终可由 `meta/overrides/<项目>.yaml` 的 `severity` 覆盖）。
*   所有产物都带上 `run_id` 和 `case_id`，方便从 Excel 的一行查到对应的 trace 和 bug。三份产物的完整模板在详细实施计划中给出。

### 用例包与内网执行

*   **包内容（除被测地址与账号池外自包含）**：YAML、`.spec.ts`、`approvals/<项目>/`、`manifest.json`，脚本递归用到的知识库步骤片段（复制到包内 `./snippets/`），以及可选的知识库新增/更新增量（`kb_delta/`，含词条、组件说明与更新后的片段）。包里不放 trace 和截图；清单字段为 `schema_version`、Playwright 主次版本、`project`、`submitter`。运行方只需从本机 `aitest.config.yaml` 和 `accounts.yaml` 补齐被测地址和账号池。
*   **导出给别人**：同一个包也可以直接发给同事，在他的本地用 `aitest run <包>` 运行（使用他本机配置的被测地址与账号）。
*   **轮询解耦、锁与崩溃恢复**：高频交互与低频全库回放解耦，共用同一把 `poll.lock`（记录 PID 与时间戳；启动时先检查同机 PID 是否存活，进程已死或超过 2 倍单次运行时长上限均视为残留锁清除；若被存活进程占用，高频 `aitest poll` 直接退出，而低频 `aitest poll --full` 自动退化为向 `queue/` 原子投递定时全库任务，确保夜间全库回放永不丢失）。每次启动先扫描 `processing/` 中上次崩溃残留的包重新处理（累计中断超过 2 次则写出 `interrupted` 回执并移入 `done/`）：
    1.  **高频定时任务（如每 5 分钟）跑 `aitest poll`**：先接收新包（本地 `.tmp` 改名为 `<提交人>_<时间戳>.zip`，移入 `processing/`，处理完移入 `done/`，回执写到 `results/packages/<包名>/receipt.json`，`run_type: package`）；再处理队列文件 `queue/<时间戳>_<随机串>.json`（同样先 `.tmp` 后原子改名，字段 `{project: <项目>|"all", case_ids: [...] | "all", trigger: "scheduled"|"manual", requested_at}`，处理完移入 `done/`，结果写到 `results/runs/<run_id>/`）。无任务即立刻退出。
    2.  **低频定时任务（如每日夜间）跑 `aitest poll --full`**：执行全部项目中 `status: active` 的自动化用例（`run_type: full, trigger: scheduled`），结果写入 `results/runs/<run_id>/`，完成后自动调用 `aitest graph` 刷新 `graph.json`。只有 `project: "all" && case_ids: "all" && trigger: "scheduled"` 才记为 `run_type: full`；由 `aitest serve` 手动触发的任意重跑（含单项目全量或全库手动重跑）一律记为 `run_type: rerun, trigger: manual`，不覆盖定时全库指标也不冲刷 30 次保留窗口。
*   **执行端用例库、片段隔离与人工治理分离**：接收的用例按物理目录 `library/<项目>/<用例ID>/` 存放（节点归属由 YAML `node` 字段索引）；该用例的步骤片段私有存放在同一目录下的 `snippets/`，通过 `#snippets/<name>` 按导入文件解析，不互相覆盖。机器维护的 `library/<项目>/_meta.json` 仅由 `aitest poll` 单方写入（记录 `co_owners` 及同步后的有效 `owner`/`status`）；人工治理（用例归档 `status: archived`、负责人移交 `owner`）统一写在共享目录 `meta/governance/<项目>.yaml`（人工编辑，改动保留 `.bak` 与语法回退，由 `aitest poll` 校验变更记录中的白名单确认人后只读生效），消除并发写冲突。
*   **知识库团队共享（单点合入，严禁共享盘放 SQLite）**：共享文件夹 `meta/kb/<项目>/` 为团队知识库权威副本（`glossary/*.md`、`components/*.md`、`snippets/*.ts` 均以纯文本保存，写入前保留 `.bak` 备份并采用 `.tmp` 原子改名；Frontmatter 解析出错告警并回退 `.bak`；严禁把 SQLite 文件放入共享盘，以免 SMB 锁导致数据库损坏）。本地探索前由 `aitest sync` 只读拉取副本，本地由 `minisearch` + `Intl.Segmenter` 毫秒级全内存建索引检索；新沉淀或修复后的内容通过 `aitest pack` 的 `kb_delta/` 原子投递，**合入门禁**：仅当包内至少有 1 条自动化用例通过白名单校验与试跑门禁后，由 `aitest poll` 持 `poll.lock` 单点合入（按文件 ID/路径新增或以最新通过试跑的版本覆盖，保留 `.bak`；因已入库用例均使用各自目录内的私有 `snippets/` 快照，不受影响）。整包拒收或试跑全败时不合入 `kb_delta/`。
*   **入库判定与试跑门禁**：收到包后对每条自动化用例依次执行：
    1.  **版本与确认校验**：检查 Playwright 主次版本、断言哈希和确认人白名单，不通过即拒收。
    2.  **ID 冲突与归档检查**：库里已有同 ID 用例时，校验 `manifest.submitter` 是否为当前有效 `owner`（已移交以 `_meta.json` 为准，否则取原 YAML `owner`）或 `co_owners`；无权限则拒收并记 `id_conflict`（任何 `co_owners` 覆盖时均保留原 `owner` 不被来包 YAML 篡改，负责人移交统一经 `meta/governance/<项目>.yaml` 生效）；若该 ID 当前为 `archived`，需先在 `meta/governance/` 解除归档，否则拒收记 `archived`。
    3.  **内容去重**：仅与库中同 `(project, node)` 下**其他 `case_id`** 的 `status: active` 用例比对（显式排除同 ID 自身更新，防止仅改 `title`/`priority` 被判重复自身），计算哈希（纳入 `steps`、`expected`、`preconditions`、规范化脚本及递归引用片段的规范化内容，不算 `id`、`owner`、`title`）。重复时保留最先提交的一份，后者记入 `_meta.json` 的 `co_owners` 并在回执写 `duplicate_of`。
    4.  **试跑门禁**：通过上述静态校验的新增或更新用例先在 `processing/` 试跑（`run_type: package`）：结果为"通过 / 疑似缺陷 / 环境问题"的提交写入 `library/`（回执 `executed`）；结果为"页面已变需重录"的不写入/不覆盖 `library/`（回执 `rejected_broken`），导出至坏用例包退回负责人。
*   **两层回执** `results/packages/<包名>/receipt.json`：包级字段为 `status`（`accepted` / `partial` / `rejected` / `interrupted`）和 `run_id`；明细数组 `cases[]` 每条包含 `{case_id, status (executed / rejected_broken / duplicate / id_conflict / archived / version_unsupported / approval_invalid), duplicate_of, result, category, reason}`。
*   **坏掉的用例（按用例独立打包）**：单包收包试跑失败的坏用例导出到 `results/packages/<包名>/broken/<用例ID>.zip`；全库或队列回放中归为"页面已变需重录"的坏用例按用例独立导出到 `results/runs/<run_id>/broken/<项目>/<负责人>/<用例ID>.zip`（在 `report.md` 与 `summary.json` 列出索引）。每个导出 zip 严格遵循单一项目、单套私有 `./snippets/` 的标准用例包格式，无片段覆盖，负责人本地可直接 `aitest run <包>` 复现与重新 `aitest pack`。

### 业务图

*   **节点注册表** `meta/nodes.yaml`：权威副本放在共享文件夹 `meta/` 下（人工编辑，改动保留 `.bak`；读取遇 YAML 语法错误告警并自动回退 `.bak`），执行端直接读取，本地读取其副本。每个节点包含：`id`（`项目前缀.页面名`，跨项目共用页放 `shared.` 前缀，旧 ID 永不复用）、`aliases`（改名别名）、`routes`（URL 路由模板，归一化规则：去域名、去非白名单 query、保留 SPA hash 路径、数字与 UUID 路径段归一为 `:id`；匹配作用域优先匹配当前用例所属 `<project>.*`，未命中再回退 `shared.*`，防止跨项目同名路径撞车）；文件级 `excluded_edges` 使用 `[from_node, to_node]` 二元组记录人工标记为"已排除"的边。
*   **边模型与重建刷新**：业务图由**节点挂载的用例状态**与**页面拓扑跳转边**组成；拓扑边的唯一键为 `(from_node, to_node)`（`from_node !== to_node`；单页 CRUD 与纯接口用例归属其 `node`，不生成自环边）。`aitest graph` 仅依据用例库 YAML 与永久保留的 `run_type: full` 历史 `summary.json`（含轻量 fixture 在运行期捕获的页面跳转列表）重建 `graph.json`，不再依赖会被滚动清理的原始 `trace.zip`。未匹配路由模板的页面不拒收，列为候选节点等人确认后写入 `meta/nodes.yaml`。每次定时全库回放结束后由 `aitest poll` 自动刷新 `graph.json`。
*   **状态推导（全部由 `full` 运行结果推导，不由 AI 改写）**：
    *   节点下用例状态：通过 → 已验证；新增、"页面已变需重录"或"需求变更" → 待验证；"疑似缺陷"或"环境问题" → 回溯最近一次非缺陷/非环境 `full` 结果保留原状态并附失败标记。
    *   节点覆盖率口径：某已注册节点下至少有 1 条活跃自动化用例且最近一次定时全库回放全部通过，记为已验证节点；分母仅统计 `meta/nodes.yaml` 中已注册节点（未注册候选节点单独列出、不计入分母）。
    *   拓扑边 `(from_node, to_node)` 关联与状态：先从所有当前 `status: active` 用例的历史 `full` `summary.json` 中，归并每条用例**最近一次通过的 `full` 运行（及本次 `full` 运行）**经过的边，得到活跃边集合及其关联活跃用例集（用例归档或新版通过脚本不再经过该边时自动解绑，若某边已无关联活跃用例则从活跃边视图移除）。状态按该边的**关联活跃用例集**在本次 `full` 的结果判定：在 `excluded_edges` 中 → 已排除；任一关联用例失败为"页面已变需重录"或"需求变更"（无论发生在到达 `to_node` 之前跳转失效，还是到达之后）→ 待验证；全部关联用例本次通过且实际经过该边 → 已验证；仅含"疑似缺陷"或"环境问题" → 回溯上一次 `full` 状态并附失败标记。
*   图只是一份索引文件 `graph.json`，随时可以重新生成，不单独存储。

### 并行、账号与测试数据

*   **账号池** `accounts.yaml`：明文写账号、项目、角色与密码，示例：`- {name: dev_zhangsan_1, project: crm, role: normal, user: test01, password: xxx}`（跨项目通用账号填 `project: shared`）。账号按人划分，每人一段（在 `aitest.config.yaml` 的 `account_pool_slice` 指定本机使用的段），执行端单独使用一段，避免多台机器互相踢下线。
*   **按 `(project, account_role)` 分批并行**：执行时按项目与用例 `account_role`（未指定取默认角色）分批运行，每批注入对应项目的 `base_url` 并设置 `workers = 该批次匹配到的可用账号数`，每个 worker 独占 1 个账号（1 个账号即串行，零角色错配与互顶风险）；缺少匹配项目及角色的账号时该用例直接归为环境问题。每批启动时打印一行说明可用账号数与并行度。
*   **测试数据**：造数据时用 `aitest_<机器名>_<worker编号>_<时间戳>` 作为前缀。AI 生成用例时，同时生成这条用例自己的清理步骤（通过界面或接口删除它造的数据），放在 `test.afterEach` 里，测试失败时也会执行。清理失败绝不覆盖主体失败归类，残留数据前缀记入 `report.md` 告警栏；仅当主体通过而清理失败时归为环境问题。
*   **蜂巢模式**：只在 DSH 插件里提供，只用于需要 AI 的用例设计和探索阶段。回放的并行直接用 Playwright 的 worker，不需要蜂巢。

### 查看页面与 DSH 插件

*   **`aitest serve`**：用 Node 内置的 `http` 模块加静态资源实现，监听地址与端口由配置 `serve.host`（默认 `127.0.0.1`，服务器部署改 `0.0.0.0`）和 `serve.port` 控制。页面是只读展示加重跑请求入口，首屏按 CUJ 3 展示质量指标（执行端首屏默认只统计 `run_type: full` 全库回放，局部重跑单独展示），趋势数据来自 `results/runs/`（本地来自 `out/`）。点"重跑"在服务器端向 `queue/` 投放重跑请求，由 `aitest poll` 串行执行；在本地直接调用本机 `aitest run`。本地和服务器运行同一份代码。
*   **DSH 插件**：锁定 DSH 的确切版本（对齐 DSH `pnpm@11.28.5` 与 Node `>=26.13.1` 引擎要求），版本对不上就拒绝加载。插件只做三件事：通过 `ctx.skills` 注册平铺 `skills/` 目录（由 `@deepseek-ai/dsh-client-ui-skill` 自动暴露为 `/` 模糊发现与 `/name` 调用）、把 `aitest serve` 的页面嵌进 DSH 的 Web UI、提供蜂巢模式。用例数据、结果、运行状态都不存在 DSH 里。插件不是任何目标或用户旅程的前提：DSH 不兼容或插件失效时，暂时停用插件，用技能包完成所有目标（作者已确认可以接受）。

### 离线发行包

内网无法安装任何依赖，所以最终交付的是一个解压就能运行的发行包。开发调试阶段允许联网 `npm install`，但发行包的构建脚本从第一天起就要维护，避免最后才发现打不进去。

*   **包含的内容**：便携版 Node.js `26.15.0` LTS 运行时；`tsdown` 打包后的核心产物与运行时 `node_modules`（`@playwright/test`、`exceljs`、`yaml`、`minisearch`、`onnxruntime-node`、`adm-zip`、`ajv`）；Chromium 浏览器二进制，放在包内的 `browsers/` 目录，由 `aitest` 在启动时设置 `PLAYWRIGHT_BROWSERS_PATH` 指向它；验证码模型文件；技能说明、`aitest`。PICT 只在本地设计用例时使用，执行端的发行包里不放。
*   **本期平台**：只出 Windows x64 和 Linux x64（Debian、Ubuntu）两个包，浏览器都用 Playwright 自带的 Chromium，验证码都用 onnxruntime 的官方版本。麒麟、统信、ARM、龙芯放到后续阶段（见 Q1）。
*   **系统浏览器（备用）**：配置文件可以写一个浏览器路径，`aitest` 启动时通过 Playwright 的 `executablePath` 使用它。本期只作为备用手段，不作为默认方案。
*   **系统共享库**：Playwright 自带的 Chromium 在 Linux 上依赖 libnss3、libgbm 等系统库，内网没法补装。`aitest doctor` 用 `ldd` 列出缺少的库；缺库的机器，在交付前就要确认清楚。
*   **升级方式**：整包替换，不做增量更新。旧版本的目录保留一个，用于回退。
*   **自检**：`aitest doctor` 在断网状态下运行，检查 Node、浏览器、验证码模型能否加载，并跑内置本地页面用例与两条同批次同名不同内容 `#snippets/` 隔离用例以验证模块解析钩子兼容 Playwright TS 加载器。发行包交付前，必须在 Windows x64 和 Linux x64 上，各找一台断网的实机通过这项自检。

### 平台 AI 开关

*   **配置**：`ai.enabled`，默认关闭；`ai.base_url` 填一个 OpenAI 兼容的地址；同时配置 `ai.max_cases_per_run` 与 `ai.max_tokens_per_run` 作为单次运行的硬上限。
*   **打开后与修复闭环**：执行端在用例被归为"页面已变需重录"时，按同页面节点合并诊断（超配额即停止调模型，其余仅输出证据包），把截图、DOM 快照和 trace 发给模型生成 2 到 4 个修复选项；产出补丁时先经 `aitest check` 预过滤，剔除任何触及 `kind: assert` 步骤或改变断言哈希的选项，再随对应坏用例的独立 `<用例ID>.zip` 和报告写出，由负责人在本地选用验证后通过 `aitest pack` 重新提交入库。
*   **内网没有模型服务时**：这个开关保持关闭。失败证据包通过回执目录导出，拿到有模型的一侧去诊断。

## Risks & Mitigations

| 风险 | 触发条件 | 应对办法 | 残余风险 |
| :-- | :-- | :-- | :-- |
| 断言被悄悄放宽 | AI 或人改松预期或换掉断言目标 | 预期值只存在于 YAML；执行型 `assertStep`（含接口 `APIResponse` 运行时类型校验）+ 断言哈希覆盖 `steps.kind`、`expected` 与 `kind: assert` 代码块原文；`aitest approve` 强制交互式终端确认；三处校验 | 工作区未签名 `approvals/` 仅防脚本误改，防不住同权限本地 AI 直接写文件、模拟 PTY 或修改 `kind: action` 篡改前置状态，打包前靠人工 diff 审阅与确认记录复核兜底 |
| 凭据明文、用例包可执行任意代码 | 任何能写共享文件夹的人 | 作者决定接受：内部自用，不做脱敏和权限隔离 | 账号密码可能出现在 trace、截图和回执目录里；恶意用例包能在执行端上执行代码 |
| 内部页面数据发往外部大模型 | 本地探索时把 DOM 和截图发给模型 | 使用公司允许的模型服务地址；在技能说明里写明 | 需要公司确认数据合规边界 |
| 失败归类错误 | 动作和断言的步骤类型标错；元素因 bug 消失 | 按步骤类型判定；元素不存在的单独标"待确认" | 少量真实缺陷会先落进"待确认"，需要人工判断 |
| 单台执行端的吞吐量和单点故障 | 推广到多个项目组后用例变多 | 单次运行有时长上限；超时的写进报告 | 本期不做多执行端调度；执行端宕机期间没有回放 |
| 本地探索成本失控 | 页面复杂、AI 反复尝试 | DSH 插件路径强制计量 token 与时长硬上限；AI IDE 路径在技能说明中设轮次与时长软约束（实际消耗由宿主 IDE 配额控制）；`aitest` 强制执行确定性回放时长上限 | AI IDE 路径下 `aitest` 不在 MCP 链路上，无法硬熔断探索消耗；达到上限时探索可能不完整 |
| 平台 AI 诊断成本失控 | 公共导航或登录页改版导致上百条用例同时失效 | 执行端设 `ai.max_cases_per_run` 与 `ai.max_tokens_per_run` 硬上限，并按页面节点合并诊断；超限后仅输出证据包 | 超限后的失效用例需回到本地诊断 |
| 超时或崩溃遗留脏数据 | 单次运行超时强杀或浏览器崩溃导致 `test.afterEach` 未执行 | 所有测试数据带 `aitest_<机器名>_` 前缀并在报告标出异常终止批次，测试环境定期按前缀清扫 | 清扫前残留数据可能影响测试环境列表展示 |
| 结果目录只增不减 | 长期运行 | `aitest poll` 按定时全库回放（`full && scheduled`）保留最近 30 次 trace 与截图（不被手动重跑冲刷）；`summary.json`、回执与图跳转摘要长期保留 | 30 次之前定时全库运行的原始 trace 和截图会被清理 |
| DSH 出现不兼容的升级 | DSH 预览版升级 | 锁定版本；插件失效不影响任何目标 | 蜂巢模式暂时不可用 |
| 后续接入国产系统时浏览器起不来 | 麒麟、统信缺系统库；龙芯 CPU | 本期不做；后续阶段先实测，再决定用 Playwright 自带的浏览器还是系统浏览器 | 龙芯上没有 onnxruntime 官方版本，验证码识别要另找办法 |
| 知识库里的内容过期 | 页面改版后，旧的组件操作方法失效 | 用到某个片段的用例被归为"页面已变需重录"时，`report.md` 列出涉及的片段，由 AI 在下次探索时更新 | 更新之前，复用这个片段的新用例会继续失败 |

## Alternatives Considered

### 执行层

以下事实取自各项目的官方仓库和文档，数据日期为 2026-12-10：[e2e](https://github.com/e2e-inc/e2e)、[Midscene 缓存文档](https://github.com/web-infra-dev/midscene/blob/main/apps/site/docs/en/caching.mdx)、[Stagehand 文档](https://github.com/browserbase/stagehand/tree/main/packages/docs)、[Playwright 测试代理](https://playwright.dev/docs/test-agents)。

#### Alternative A：e2e

*   **Pros**：可以把自然语言步骤和定位器混着写；跑通的步骤会被录下来，回放不调用模型；有探索模式，也能做接口测试。
*   **Cons**：在 Windows 上要放进 WSL 才能运行；还没到 1.0，小版本之间接口会变；用例只能写成 `.e2e.ts`，不能导出成标准 Playwright 代码；`agent.assert`、`agent.waitFor`、`agent.extract` 每次运行都会调用模型。
*   **Reason for Rejection**：Rejected by author：内网执行端可能是 Windows，而内网不能安装任何东西，WSL2 本身就要安装；用例被锁定在 e2e 的私有格式里。

#### Alternative B：e2e 只用于本地探索，共享的用例转换成标准 Playwright

*   **Pros**：本地保留自然语言探索能力，内网在本期目标平台上都能执行。
*   **Cons**：e2e 没有导出成 Playwright 的功能，转换工具要自己写，并且要跟着 e2e 录制格式的变化一直维护。
*   **Reason for Rejection**：Rejected by author：转换工具是一个长期依附在 e2e 内部格式上的自研组件，e2e 一改录制格式，共享用例就会成批出错。

#### Alternative C：Midscene.js

*   **Pros**：MIT 协议；可以作为 Playwright 的扩展嵌入；自然语言加视觉模型定位，对没有定位属性的组件比较友好。
*   **Cons**：缓存失效后会自动回头调用 AI，没有找到"失效就直接报错"的开关；`aiAssert` 从不缓存；定位依赖视觉模型。
*   **Reason for Rejection**：Rejected by author：内网没有 AI，只要有一次缓存未命中，或者用了自然语言断言，执行就会失败。

#### Alternative D：Stagehand

*   **Pros**：MIT 协议；用户量大；可以直接操作 Playwright 的页面对象。
*   **Cons**：最新的 v4 在本地浏览器下没有回放缓存；它本身不是测试框架，没有测试运行器、报告和接口测试。
*   **Reason for Rejection**：Rejected by author：要么停在维护中的 v3 线上，要么失去本地缓存，而缺的运行器、报告这些仍然要靠 Playwright Test 来补。

#### Alternative D2：复用 Playwright 内置 `planner` / `healer` 测试代理

*   **Pros**：Playwright 官方提供测试规划与自动修复代理，开箱可用。
*   **Cons**：`planner` 输出的 Markdown 计划与自有 YAML 真源重叠；`healer` 的内置目标是自由修改测试代码直至通过，不理解本项目的 `assertStep` 与 `approvals/` 不可变断言边界，易违背 G3。
*   **Reason for Rejection**：Rejected by author：探索与定位器修复统一收口到自有技能包 + Playwright MCP，单一路径且由 `aitest check` 守住断言防线。

### 核心逻辑放在哪里

#### Alternative E：命令行核心 + 技能包和 DSH 插件两层薄壳（已采纳其变体）

*   **Pros**：确定性逻辑集中在一个程序里，两种分发形态共用这个程序。
*   **Cons**：要单独维护一个命令行工具，以及它的发布方式。
*   **Reason for Rejection**：Rejected by author：采纳的是它的变体：确定性逻辑同样集中在一个命令里（`aitest`），区别在于这个命令放在技能包里一起发布，而不是单独发布。这样只有一个发布单元；代价是 `aitest` 和技能包的版本绑定在一起，不能分开升级。

#### Alternative F：DSH 插件作为主体

*   **Pros**：在 DSH 里开发最直接，和蜂巢模式、网页集成最紧。
*   **Cons**：DSH 是开发者预览版，已经公告会有不兼容的变更；技能包会变成另一份降级的逻辑。
*   **Reason for Rejection**：Rejected by author：DSH 一出现不兼容的升级，测试核心和演示页面会一起坏掉；同时维护两份逻辑会越来越对不上。

### 一条用例以哪份为准

#### Alternative G：可执行脚本为准

*   **Pros**：能跑的东西就是唯一来源，不存在"文档和脚本不一致"的问题。
*   **Cons**：产品和测试人员读代码比较吃力；只能人工执行的用例没有地方放。
*   **Reason for Rejection**：Rejected by author：用户里有产品和测试人员，他们需要能审阅的格式；手工用例和自动化用例要用同一种格式。

#### Alternative H：Excel 为准

*   **Pros**：最贴近现有的工作习惯。
*   **Cons**：Excel 不好做版本对比和合并，多人同时改会冲突；AI 改了脚本，Excel 不会自动跟着变。
*   **Reason for Rejection**：Rejected by author：Excel 不好做版本对比，多人同时改会冲突，也没法保证和脚本同步变化。所以 Excel 只作为从 YAML 生成的只读产物。

### 用例怎么送到内网

#### Alternative I：独立的 Git 用例仓库 + 内网 CI

*   **Pros**：版本记录、合并、冲突处理都由 Git 完成，基本不用自己写。
*   **Cons**：依赖内网有 Git 和 CI，并且要求产品、测试人员会用 Git。
*   **Reason for Rejection**：Rejected by author：沿用现有的共享文件夹流程，不依赖内网是否有 Git 和 CI。如果以后确认内网有 Git 和 CI，可以重新评估。

#### Alternative J：上传到平台

*   **Pros**：平台能马上显示接收结果，用户体验最好。
*   **Cons**：必须先部署好平台服务。
*   **Reason for Rejection**：Rejected by author：计划是先跑通本地，再部署平台；用例的传送方式不能依赖一个还没部署的服务。

### 其他架构与流程取舍

#### Alternative K：允许 AI 在用例失败时修改预期结果，然后重跑

*   **Pros**：用例失败后可以快速全部变绿，减少人工介入。
*   **Cons**：真实缺陷会被悄悄改成通过。
*   **Reason for Rejection**：Rejected by author：这会把真实缺陷悄悄改成通过，违背 G3 "只报告"的原则。

#### Alternative L：用文档数据库存放知识库

*   **Pros**：多项目组条目达到数千条后，在线检索和并发编辑更方便。
*   **Cons**：多出一份运维；和步骤片段代码的版本对不上。
*   **Reason for Rejection**：Rejected by author：改用 Markdown（YAML Frontmatter）+ 代码片段作为文件型知识库真源，配合 `minisearch` + Node 26 内置 `Intl.Segmenter` 全内存中文检索，零额外数据库运维且彻底规避 SQLite 在 SMB 共享盘上的锁损坏风险；仅在未来达数万条时再考虑本地临时目录 `node:sqlite` FTS5 衍生缓存。

#### Alternative M：自研报告和 trace 查看器，或者本地和云端各维护一套可写的 UI

*   **Pros**：界面和交互完全自主可控，可在网页里直接编辑用例。
*   **Cons**：重复 Playwright 已有的能力；两条数据路径。
*   **Reason for Rejection**：Rejected by author：Playwright 已自带 HTML 报告与 trace 查看器，两套可写 UI 会引入两条数据路径，改由 `aitest serve` 在本地和服务器运行同一份只读展示代码。

#### Alternative N：用蜂巢模式做回放的并行

*   **Pros**：本地探索与回放统一使用一套多代理调度框架。
*   **Cons**：回放不需要模型，引入多代理协调纯属额外复杂度。
*   **Reason for Rejection**：Rejected by author：回放不调用大模型，直接按 `(project, account_role)` 用 Playwright worker 并行即可，蜂巢模式仅用于需要 AI 的设计与探索阶段。

#### Alternative O：单账号时"只读操作并行、写操作串行"

*   **Pros**：只有一个测试账号时也能部分并行，缩短执行时间。
*   **Cons**：页面操作会不会改数据，没法可靠地自动判断。
*   **Reason for Rejection**：Rejected by author：页面操作是否产生写副作用无法可靠静态判定，单账号时统一串行更安全。

#### Alternative P：第一版就做语义合并和全站巡检

*   **Pros**：一开始就能自动发现不同写法的重复用例并覆盖全站页面。
*   **Cons**：依赖 AI 和稳定的节点身份；结果没法审计。
*   **Reason for Rejection**：Rejected by author：语义合并依赖 AI 且难以审计回退，全站巡检在成本与节点规则未成熟前风险过高，均列为非目标。

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **安全与隐私**：内部自用场景，账号密码与测试数据明文存放、不做脱敏（已接受风险，见 Risks & Mitigations）。本地探索阶段发送内部页面 DOM/截图至大模型时，仅使用公司允许的模型服务地址；执行端默认不联网、不调用大模型。
*   **性能与资源**：
    *   执行端按 `(project, account_role)` 分批并行，单批 worker 数等于该角色可用账号数；单次确定性回放设硬时长上限（默认 30 分钟，可配）。
    *   高频 `aitest poll`（默认 5 分钟一次）无任务时在 2 秒内退出；结果目录按定时全库回放保留最近 30 次原始 trace/截图，`summary.json` 与回执长期保留。
    *   平台 AI 开关默认关闭；开启后受 `ai.max_cases_per_run`（默认 10）与 `ai.max_tokens_per_run`（默认 50,000）硬上限约束。
*   **发布与回退**：
    *   离线发行包按 Windows x64 与 Linux x64 分别打包，升级采用整包替换并保留上一个可用版本目录用于回退。
    *   DSH 插件锁定精确版本号，不匹配即拒绝加载，停用插件不影响技能包与 `aitest` 全部功能。
    *   `meta/*.yaml`（`nodes.yaml`、`overrides/`、`governance/`、`kb/`）读取遇语法错误时告警并自动回退读取同目录 `.bak`。

--------------------------------------------------------------------------------

## Detailed Implementation Plan

本节逐一列出需新建的全部文件、职责与接口契约（不含具体实现代码），供实施阶段直接按表落地。

### 目录总览

```text
ai-tester/
├── package.json
├── tsconfig.json
├── .oxlintrc.json
├── tsdown.config.ts
├── aitest.config.example.yaml
├── accounts.example.yaml
├── skills/
│   ├── THIRD_PARTY_LICENSES.md
│   ├── ai-tester/SKILL.md
│   ├── case-design/SKILL.md
│   ├── knowledge/SKILL.md
│   ├── agentic-browser-testing/SKILL.md     # MIT (petrkindlmann/qa-skills)
│   ├── playwright-automation/SKILL.md       # MIT (petrkindlmann/qa-skills)
│   ├── api-testing/SKILL.md                 # MIT (petrkindlmann/qa-skills)
│   ├── selector-drift-recovery/SKILL.md     # MIT (petrkindlmann/qa-skills)
│   ├── ai-bug-triage/SKILL.md               # MIT (petrkindlmann/qa-skills)
│   └── pict-test-designer/SKILL.md          # MIT (omkamal/pypict-claude-skill)
├── src/
│   ├── cli/
│   │   ├── index.ts
│   │   ├── commands/
│   │   │   ├── sync.ts
│   │   │   ├── kb-search.ts
│   │   │   ├── check.ts
│   │   │   ├── approve.ts
│   │   │   ├── run.ts
│   │   │   ├── pack.ts
│   │   │   ├── poll.ts
│   │   │   ├── graph.ts
│   │   │   ├── serve.ts
│   │   │   └── doctor.ts
│   ├── core/
│   │   ├── config.ts
│   │   ├── schemas.ts
│   │   ├── yaml-io.ts
│   │   ├── hash.ts
│   │   ├── checker.ts
│   │   ├── classifier.ts
│   │   ├── accounts.ts
│   │   ├── snippets-hook.ts
│   │   ├── reporter.ts
│   │   ├── excel.ts
│   │   ├── packager.ts
│   │   ├── library.ts
│   │   ├── queue.ts
│   │   ├── kb-sync.ts
│   │   ├── kb-search.ts
│   │   ├── graph-builder.ts
│   │   ├── overrides.ts
│   │   └── ai-diagnose.ts
│   ├── fixtures/
│   │   ├── index.ts
│   │   ├── assert-step.ts
│   │   ├── captcha-onnx.ts
│   │   ├── nav-tracker.ts
│   │   └── env-error.ts
│   └── web/
│       ├── server.ts
│       ├── api.ts
│       └── static/
│           ├── index.html
│           ├── app.js
│           └── style.css
├── plugins/
│   └── dsh-ai-tester/
│       ├── package.json
│       ├── index.ts
│       └── hive.ts
├── scripts/
│   ├── build-bundle.mjs
│   └── doctor-fixture/
│       ├── sample.html
│       ├── case-a.spec.ts
│       └── case-b.spec.ts
└── tests/
    ├── unit/
    │   ├── checker.test.ts
    │   ├── hash.test.ts
    │   ├── classifier.test.ts
    │   ├── library-ingest.test.ts
    │   ├── overrides-episode.test.ts
    │   ├── graph-builder.test.ts
    │   └── queue-lock.test.ts
    └── integration/
        ├── local-run.test.ts
        ├── pack-and-poll.test.ts
        ├── snippets-isolation.test.ts
        └── serve-api.test.ts
```

### 关键配置与数据契约（供各文件共用）

#### 1. `aitest.config.yaml` 字段与默认值

```yaml
schema_version: 1
projects:
  crm:
    base_url: "http://127.0.0.1:8080"
results_dir: "./out"                     # 执行端为 "<shared_dir>/results"
shared_dir: ""                           # 空字符串表示纯本地模式
library_dir: "./library"                 # 仅执行端使用
kb_dir: "./kb"                           # 本地知识库目录
accounts_file: "./accounts.yaml"
account_pool_slice: "default"            # 本机使用的账号段名
browser_executable_path: ""              # 可选，备用系统浏览器路径
captcha_model_path: "./models/captcha.onnx"
run_timeout_ms: 1800000                  # 单次确定性回放硬上限（30 分钟）
retention_full_runs: 30                  # 定时全库 trace/截图保留次数
approvers: []                            # 确认人用户名白名单（仅执行端生效）
serve:
  host: "127.0.0.1"                      # 服务器部署改为 "0.0.0.0"
  port: 3780
metrics:
  minutes_per_case: 5                    # 单条用例折算人工分钟数
dsh:
  max_tokens_per_explore: 100000         # 仅 DSH 插件路径生效
  max_duration_ms: 600000
ai:
  enabled: false                         # 执行端默认关闭
  base_url: ""
  api_key: ""
  model: ""
  max_cases_per_run: 10
  max_tokens_per_run: 50000
```

#### 2. 产物模板契约

*   **Excel（`cases_<run_id>.xlsx`）**：双工作表。
    *   `Cases` 表头 14 列：`run_id`、`case_id`、`title`、`project`、`node`、`method`、`requirement`、`priority`、`preconditions`、`steps`、`expected`、`automation`、`owner`、`result`、`category`（注：带 `run_id` 共 15 列，只读生成）。
    *   `Meta` 表：记录 `run_id`、`run_type`、`trigger`、`executed_at`、以及正交用例引用的 `pict.model` 与 `pict.seed`。
*   **`report.md` 章节**：1) 运行概要（`run_id`、`run_type`、`trigger`、总条数、通过率、耗时、异常终止/残留数据前缀告警）；2) 四类失败统计表；3) 待确认清单（含 `cycle_start_run_id` 与涉及的知识库片段）；4) 每条失败详情（归类、步骤号、原因、下一步动作、trace/截图路径；本地未确认用例显式标"预期未确认"）。
*   **`bugs.md` 章节**：仅收"疑似缺陷"（含"疑似缺陷·待确认"单独分区）。每条包含：`case_id`、`run_id`、`cycle_start_run_id`、`severity`（初始取 `priority` 或 AI 建议，可被 `overrides` 覆盖）、`env`、`repro_steps`、`expected`、`actual`、`evidence`（截图/trace 相对路径）、`unconfirmed_flag`（若本地未确认）。

### Target Files to Create/Modify

#### 1. `package.json`、`tsconfig.json`、`.oxlintrc.json`、`tsdown.config.ts`（Create）

*   **Type / Scope**：工程构建与依赖锁配置（TypeScript / Node.js `26.15.0` LTS、`pnpm@11.28.5`）。
*   **Proposed Changes**：声明 `engines.node: ">=26.13.1"` 与 `bin.aitest -> dist/cli/index.js`；精确锁定 `@playwright/test`（`1.65.2`）、`exceljs`、`yaml`、`minisearch`（`7.2.0`）、`onnxruntime-node`（`1.31.1`）、`adm-zip`、`ajv`、`typescript`（用于 `tsc --noEmit` 与浅层 AST 校验 `checker.ts`）；dev 依赖锁定 `oxlint`（`1.97.0`）与 `tsdown`（`0.23.9`）；开发期可用 Node 26 原生 Type Stripping 直接运行 `.ts`（仅用可擦除语法），打包期由 `tsdown` 捆绑核心输出；单测用 Node 内置 `node:test`。

#### 2. `aitest.config.example.yaml`、`accounts.example.yaml`（Create）

*   **Type / Scope**：配置示例。
*   **Proposed Changes**：给出上述完整配置字段与按 `(slice, project, role)` 分段的 `accounts.yaml` 示例，供新用户直接复制修改。

#### 3. `skills/`（3 个自建技能 + 6 个 MIT 开源技能 + `THIRD_PARTY_LICENSES.md`）（Create）

*   **Type / Scope**：AI 技能说明文档（平铺 `<kebab-case>/SKILL.md`，兼容 DSH `/` 模糊发现与任意 AI IDE）。
*   **Proposed Changes**：
    *   自建 `ai-tester/SKILL.md`：统筹入口，识别"网址+一句话"或需求文档；缺网址/账号时主动向用户询问并写入配置；有 `shared_dir` 时先调 `aitest sync`；串联其余技能与 `aitest check` / `run`；包含 AI IDE 探索轮次/时长软约束说明。
    *   自建 `case-design/SKILL.md`：按 CRUD、边界值、正交组合（调用 `pict-test-designer` + 本地 PICT 并记录 `pict.model`/`seed`）、状态联动输出 `cases/<项目>/<用例ID>.yaml`。
    *   自建 `knowledge/SKILL.md`：读写本地 `kb/<项目>/`（`glossary/*.md`、`components/*.md`、`snippets/*.ts`），调用 `aitest kb-search` 检索并沉淀，禁止直接写共享目录 `meta/kb/`。
    *   开源引入（保留原 `LICENSE` 与 `references/`）：`agentic-browser-testing`、`playwright-automation`、`api-testing`、`selector-drift-recovery`、`ai-bug-triage`（均源自 `petrkindlmann/qa-skills`，MIT），以及 `pict-test-designer`（源自 `omkamal/pypict-claude-skill`，MIT）。

#### 4. `src/cli/index.ts` 及 `src/cli/commands/*.ts`（10 个子命令文件）（Create）

*   **Type / Scope**：CLI 入口与各子命令适配层（`sync`、`kb-search`、`check`、`approve`、`run`、`pack`、`poll`、`graph`、`serve`、`doctor`）。
*   **Proposed Changes**：
    *   `index.ts`：解析子命令、加载 `--config`（默认 `./aitest.config.yaml`）、统一退出码（0 成功、1 错误、2 `run` 存在疑似缺陷）。
    *   `sync.ts`：配置 `shared_dir` 时只读拷贝 `meta/kb/` 与 `meta/nodes.yaml` 到本地；未配置时提示纯本地模式并正常退出 0。
    *   `kb-search.ts`：调用 `core/kb-search.ts` 在本地知识库执行离线中文检索，返回匹配文件路径与摘要 JSON。
    *   `check.ts`：调用 `core/checker.ts` 与 `core/hash.ts` 检查单个或全部用例，打印结构化违规明细。
    *   `approve.ts`：检查 `process.stdin.isTTY && process.stdout.isTTY`（非交互直接退出 1），展示 `expected` 与 `kind: assert` 块 diff，要求键入 `yes` 后以 `os.userInfo().username` 写入 `approvals/<项目>/<用例ID>.json`。
    *   `run.ts`：支持运行本地目录或单个 `<包>.zip`；按 `(project, account_role)` 分批调用 Playwright Test，注入 `PLAYWRIGHT_BROWSERS_PATH`、模块解析钩子与 `baseURL`，产出三份产物与 `summary.json`。
    *   `pack.ts`：显式跳过 `automation: manual` 并输出跳过数；对自动化用例执行 `check`（含确认记录校验），递归收集 `#snippets/` 依赖与可选 `kb_delta/`，按 `.tmp` → `<提交人>_<时间戳>.zip` 原子写出。
    *   `poll.ts`：支持默认高频模式（收包 + 试跑门禁 + 合入 `kb_delta/` + 消费 `queue/`）与 `--full` 定时全库模式（遇存活进程持锁自动向 `queue/` 原子投递 `{project:"all", case_ids:"all", trigger:"scheduled"}`）；处理 `poll.lock` PID 存活检查与 `processing/` 崩溃恢复；全库完成后刷新 `graph.json` 并按 `retention_full_runs` 清理过期 trace/截图。
    *   `graph.ts`：调用 `core/graph-builder.ts` 从 `library/` 与 `full` `summary.json` 重建 `graph.json`。
    *   `serve.ts`：启动 `web/server.ts`，监听 `serve.host:serve.port`。
    *   `doctor.ts`：断网自检 Node、Playwright Chromium（Linux 上执行 `ldd` 检查缺失系统库）、ONNX 验证码模型加载、运行 `scripts/doctor-fixture/` 内置本地页面用例与同批次同名不同内容 `#snippets/` 隔离用例。

#### 5. `src/core/config.ts`、`src/core/schemas.ts`、`src/core/yaml-io.ts`（Create）

*   **Type / Scope**：配置加载、JSON Schema 校验与容错 YAML 读写。
*   **Proposed Changes**：
    *   `config.ts`：加载并校验 `aitest.config.yaml`，填充上述默认值。
    *   `schemas.ts`：用 `ajv` 定义 `case.yaml`、`manifest.json`、`approval.json`、`nodes.yaml`、`overrides.yaml`、`governance.yaml`、`queue.json`、`summary.json`、`receipt.json` 的严格 schema。
    *   `yaml-io.ts`：提供带 `.bak` 自动回退的 `readYamlWithFallback(path)`（遇语法错误告警并回退 `.bak`）与原子写入 `writeAtomicWithBak(path, content)`（先写 `.tmp`、备份旧版 `.bak`、rename 替换）。

#### 6. `src/core/hash.ts`、`src/core/checker.ts`（Create）

*   **Type / Scope**：断言哈希、内容去重哈希与浅层静态校验引擎。
*   **Proposed Changes**：
    *   `hash.ts`：`computeAssertHash(yamlDoc, assertStepBlocks)` 对规范化 `steps[].{no, kind}`、`expected` 与 `kind: assert` 的 `test.step` 代码块（去注释、统一空白）算 SHA-256；`computeContentHash(yamlDoc, normalizedSpec, transitiveSnippets)` 排除 `id`/`owner`/`title`/`requirement`/`priority` 算 SHA-256。
    *   `checker.ts`：用 TypeScript Compiler API 做浅层 AST 校验：步骤号 `test.step` 与 YAML 一一对应；每个 `kind: assert` 对应 1 至多条同编号 `expected` 与恰好 1 次 `assertStep()`；禁止跨步骤外层 `let`/`var`；禁止 `kind: assert` 外调用 `expect`/`assertStep`；禁止 UI 断言定位器来自 `kind: action` 返回值；禁止字面量预期值、绝对网址（`http://`/`https://`）与常见大模型 SDK 导入（`openai`、`@ai-sdk/*`、`@anthropic-ai/*`、`@google/genai` 等）。

#### 7. `src/core/classifier.ts`、`src/core/overrides.ts`（Create）

*   **Type / Scope**：失败六级归类器与连续失败周期/改判合并引擎。
*   **Proposed Changes**：
    *   `classifier.ts`：解析 Playwright JSON reporter 与 `assertStep`/fixture 附加的元数据（`EnvError`、`count() === 0` 事后诊断、5xx、崩溃/非 Playwright 异常），按设计方案 6 级顺序输出归类与 `needs_confirm` 标志，保证主体失败优先于 `afterEach` 清理失败，超时失败触发单 worker 复测一次。
    *   `overrides.ts`：从历史 `full` `summary.json` 推算每条缺陷的 `cycle_start_run_id`（连续失败周期）；读取 `meta/overrides/<项目>.yaml`，强制按 `(case_id, assert_hash, cycle_start_run_id)` 合并 `确认缺陷`/`误报`/`severity`，按 `(case_id, assert_hash)` 合并 `需求变更`。

#### 8. `src/core/accounts.ts`、`src/core/snippets-hook.ts`（Create）

*   **Type / Scope**：账号分批调度器与 `#snippets/` 自定义模块解析钩子。
*   **Proposed Changes**：
    *   `accounts.ts`：按 `account_pool_slice` 加载 `accounts.yaml`，按 `(project, account_role)` 分组用例（`project` 匹配具体项目或 `shared`），为每批分配 `workers = 匹配账号数` 并通过环境变量把每 worker 独占账号注入子进程；无匹配账号直接输出环境问题记录。
    *   `snippets-hook.ts`：通过 Node `module.register` / `--import` 钩子拦截 `#snippets/<name>`，依据调用方文件 `parentURL` 与环境变量中的运行上下文（`local` / `package` / `library`）动态解析到对应 `snippets/<name>.ts`，实现同进程多用例完全隔离。

#### 9. `src/core/reporter.ts`、`src/core/excel.ts`、`src/core/packager.ts`（Create）

*   **Type / Scope**：三类产物生成与用例包打包/拆包器。
*   **Proposed Changes**：
    *   `reporter.ts`：输出 `summary.json`、`report.md`、`bugs.md`（按上述固定章节与字段；无 AI 时 `severity` 默认取 `priority`）。
    *   `excel.ts`：用 `exceljs` 单向生成只读 `cases_<run_id>.xlsx`（`Cases` + `Meta` 双表）。
    *   `packager.ts`：递归扫描 `.spec.ts` 与其依赖的 `#snippets/` 生成自包含 zip（`.tmp` 原子改名），支持打包 `kb_delta/` 以及全库坏用例按 `broken/<项目>/<负责人>/<用例ID>.zip` 独立导出。

#### 10. `src/core/library.ts`、`src/core/queue.ts`、`src/core/kb-sync.ts`、`src/core/kb-search.ts`、`src/core/graph-builder.ts`、`src/core/ai-diagnose.ts`（Create）

*   **Type / Scope**：执行端入库/治理、队列锁、知识库单点合入、业务图与可选 AI 诊断。
*   **Proposed Changes**：
    *   `library.ts`：实现 4 步入库（版本与确认人白名单 → 同步 `meta/governance/<项目>.yaml` 后以 `manifest.submitter` 校验当前有效 `owner`/`co_owners` 与 `archived` 状态 → 与同 `(project, node)` 下其他 `case_id` 活跃用例内容去重 → `processing/` 试跑门禁，通过/疑似缺陷/环境问题落盘 `library/<项目>/<用例ID>/` 记 `executed`，页面已变需重录拒入库记 `rejected_broken`）；单方维护 `_meta.json` 与两层 `receipt.json`。
    *   `queue.ts`：管理 `poll.lock`（写 PID 与时间，同机 `process.kill(pid, 0)` 存活检查 + 2 倍超时清理）、`processing/` 崩溃恢复（计数超 2 次记 `interrupted`）、以及 `queue/<时间戳>_<随机串>.json` 原子读写。
    *   `kb-sync.ts`：在包内至少 1 条用例通过校验与试跑门禁后，单点原子合入 `kb_delta/` 到 `meta/kb/<项目>/`（写前留 `.bak`）。
    *   `kb-search.ts`：解析 `kb/<项目>/` 下的 `glossary/*.md`、`components/*.md` 与 `snippets/*.ts`，用 `minisearch` + Node 26 `Intl.Segmenter('zh-CN', { granularity: 'word' })` 构建全内存索引；在 `tokenize` 中先做内部专有名词词表优先匹配避免切碎术语。
    *   `graph-builder.ts`：按 `<project>.*` 优先、`shared.*` 回退的归一化路由模板匹配跳转记录，归并活跃用例最近通过及本次 `full` 摘要生成活跃边与关联用例集，推导节点覆盖率（分母仅限已注册节点）与边状态，输出 `graph.json`。
    *   `ai-diagnose.ts`：`ai.enabled: true` 时对归为"页面已变需重录"的用例按页面节点合并诊断，严格受 `max_cases_per_run` 与 `max_tokens_per_run` 限制；候选补丁经 `checker.ts` 预过滤（确保不触及 `kind: assert` 与断言哈希）后随独立 `<用例ID>.zip` 写出。

#### 11. `src/fixtures/index.ts`、`assert-step.ts`、`captcha-onnx.ts`、`nav-tracker.ts`、`env-error.ts`（Create）

*   **Type / Scope**：Playwright Test 内置固定夹具。
*   **Proposed Changes**：
    *   `env-error.ts`：导出 `EnvError` 类。
    *   `index.ts`：扩展 Playwright `test`，注入只读 `testPrefix`（`aitest_<host>_<worker>_<ts>`）、当前 worker `account`、包装原生 `request`（将返回的 `APIResponse` 登记入模块私有 `WeakSet`）、`assertStep`、`captcha` 与自动挂载 `nav-tracker`（含主文档/被测域 `requestfailed` 监听，排除 `net::ERR_ABORTED` 与第三方外链）。
    *   `assert-step.ts`：读取对应 YAML `expected` 列表执行顺序断言；UI 正向断言仅在 `catch` 内补做 `count() === 0` 事后诊断；接口断言用 `WeakSet.has(response)` 防伪，先判 `status >= 500` 再按 `target`（`status` / `json:$.path`）校验，支持 `{{testPrefix}}` 模板替换。
    *   `captcha-onnx.ts`：用 `onnxruntime-node` 加载 `captcha_model_path` 识别截图验证码，失败抛 `EnvError`。
    *   `nav-tracker.ts`：监听 `page.on('framenavigated')` 记录主 frame URL 序列，测试结束后附入 Playwright test attachment 供 `reporter.ts` 写入 `summary.json`。

#### 12. `src/web/server.ts`、`src/web/api.ts`、`src/web/static/{index.html,app.js,style.css}`（Create）

*   **Type / Scope**：查看页面（Node 内置 `http` + 静态前端，本地与服务器共用）。
*   **Proposed Changes**：
    *   `server.ts` / `api.ts`：提供只读 JSON 接口（首屏定时全库汇总指标、近 30 次趋势、项目/节点/用例下钻、缺陷周期与 `cycle_start_run_id`、业务图 `graph.json`、静态 trace/截图访问），以及 `POST /api/rerun`（服务器模式原子投递 `queue/<时间戳>_<随机串>.json` 标 `trigger: manual`，本地模式串行排队调用 `aitest run`）。
    *   `static/*`：单页展示 CUJ 3 全部首屏指标（通过率含分母、用例增长曲线、累计节省人工小时数、缺陷与确认/误报分布、已注册节点覆盖率与候选节点清单、局部重跑独立页签）及"重跑"按钮。

#### 13. `plugins/dsh-ai-tester/{package.json,index.ts,hive.ts}`（Create）

*   **Type / Scope**：DSH 薄壳插件（锁定精确 DSH 版本）。
*   **Proposed Changes**：加载时校验宿主 DSH 版本（不匹配即拒载）；向 DSH 注册 `skills/` 目录、嵌入 `aitest serve` 网页视图、在 `hive.ts` 中封装探索与用例设计阶段的蜂巢多代理编排并强制计量 `dsh.max_tokens_per_explore` 与 `dsh.max_duration_ms`。

#### 14. `scripts/build-bundle.mjs`、`scripts/doctor-fixture/*`（Create）

*   **Type / Scope**：离线发行包构建脚本与自检样例。
*   **Proposed Changes**：
    *   `build-bundle.mjs`：按目标平台（Windows x64 / Linux x64）打包便携版 Node.js、编译后的 `dist/`、`node_modules/`、`browsers/`（Playwright Chromium）、`skills/`、`models/`；生成打包校验清单。
    *   `doctor-fixture/`：静态 HTML 测试页与两条同批次同名不同内容 `#snippets/helper` 隔离测试脚本。

#### 15. `tests/unit/*.test.ts` 与 `tests/integration/*.test.ts`（Create）

*   **Type / Scope**：单元测试与端到端集成测试（Node 26 内置 `node:test` + `node:assert/strict`）。
*   **Proposed Changes**：覆盖 `checker` 全部违规与合法边界（含接口 `const response`、多 `expected`、UI 定位器来源）、断言/去重哈希稳定性、6 级失败归类（含 `afterEach` 不覆盖主体缺陷与 `count() === 0` 事后诊断）、4 步入库与试跑门禁、`overrides` 跨周期失效与累计保留、业务图活跃边关联与空集处理、`poll.lock` 崩溃恢复与 `--full` 降级入队、同批次 `#snippets/` 隔离与 `serve` API。

### Verification Plan

*   **Compilation/Build**：`pnpm run build`（`tsdown` 打包 + `tsc --noEmit` 零错误）与 `node scripts/build-bundle.mjs --platform win32-x64|linux-x64`（产出离线解压即用包）。
*   **Unit Tests**：`pnpm test`（`node --test`）全部通过，覆盖 `src/core/` 全部状态机、校验器与归类规则（核心模块分支覆盖率 ≥ 85%）。
*   **Static Analysis & Linting**：`pnpm run lint`（`oxlint` + `tsc --noEmit`）零告警零错误。
*   **Integration & Offline Doctor Tests**：
    *   运行 `tests/integration/` 完整模拟本地 `run` → `approve` → `pack` → `poll`（收包试跑 + `kb_delta` 合入 + `queue` 重跑 + `--full` 刷新图）→ `serve` 指标查询闭环。
    *   在断网的 Windows x64 与 Linux x64 实机上解压发行包运行 `aitest doctor`，验证 Node、Chromium、ONNX 模型加载、内置页执行及同批次 `#snippets/` 隔离测试全部通过。

--------------------------------------------------------------------------------

*Drafted with EGM*
