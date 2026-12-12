# tear 测试体系重建：执行清单

> 任务：移除全部旧测试，按 tear 官方分层从零重建测试体系。属性测试与单示例测试跑在 `node --test`，模型测试与系统测试跑在 `tear test`。本文件是唯一的施工范围，逐个模块推进。

## 评审基线（施工前记录，后续轮次保持不变）

- 起始提交：`7b23c092694b79b37252f9abd850aac9883efa79`，本任务不提交、不暂存。
- 任务前工作区已有 48 个未提交改动（登录态池三个阶段的实现与 Playwright CLI 替换的在途代码），完整补丁、状态清单与逐文件快照保存在仓库之外：`C:\Users\Administrator\AppData\Local\Temp\aitest-tear-baseline`（`head.txt`、`status.txt`、`pre-task.patch`、`files/`）。
- 与任务改动重叠的文件：[package.json](C:/Users/Administrator/Desktop/tansuo/package.json)、[pnpm-lock.yaml](C:/Users/Administrator/Desktop/tansuo/pnpm-lock.yaml)、[.gitignore](C:/Users/Administrator/Desktop/tansuo/.gitignore)、`tests/` 下全部文件、4.2 涉及的各 README 与两份设计文档。评审时以快照为任务前基准，不以 `HEAD` 为准。
- 旧测试被删除后仍可在快照的 `files/tests/` 下查阅，仅用于理解既有行为，不迁移用例。

## 已确认的裁决

- **裁决 1**：旧测试文件全部清理，从零重建，不迁移旧用例。
- **裁决 2**：`node --test` 保留为底层 runner，按 tear 官方分层落地。tear 分层表的第一层是“单示例、校验、顺序 CRUD”，用项目自带单元测试，因此新体系里允许有少量单示例测试文件。
- **推进方式（已按用户指示调整）**：1.1 由主上下文单独完成；其余各项由子代理并行编写，每个子代理在仓库的隔离副本里完成若干项（写测试、植入并还原缺陷、跑门禁），由主上下文收回新增测试文件后统一验证。发现真实 Bug 时停下汇报，不自行修复。
- **裁决 3（批注）**：Playwright CLI 替换的在途收尾并入第 4 阶段一起做。
- **裁决 4（批注“去掉”）**：取消覆盖率门禁。不设 85% 分支覆盖率要求，原设计验证计划里的对应条目在 4.1 改写。
- **裁决 5（批注“先放弃”）**：取消运行管线的模型测试，不给 `executeCasesPipeline` 加注入口，不改生产代码。这段逻辑只由 3.2 的顺序冒烟覆盖。

## 目标结构

```text
tests/
  unit/      *.test.ts       第 1 层：单示例、校验、顺序冒烟（node --test）
  pbt/       *.test.ts       第 2 层：属性测试，@anomaly/tear/pbt/node（node --test）
  mbt/       *.tear.ts       第 3 层：模型测试，本地宿主（tear test）
  system/    *.system.ts     第 4 层：系统测试，进程宿主（tear test）
  helpers/                   共享夹具：临时工作区、合成数据
```

脚本：`test` 跑第 1、2 层，`test:tear` 跑第 3、4 层，`test:all` 一键全跑。

## 每个 tear 测试的完成定义

以下四步对第 2、3、4 层的每个文件都是必做，清单里不再逐条重复：

1. **基线**：默认运行通过；再换三个种子各跑一遍。属性测试额外跑一次 `PBT_PROFILE=nightly`。
2. **植入 Bug 证明**：在被测代码里临时植入一个真实缺陷，记录缩减后的最小反例或步骤，以及程序打印的回放命令；回放确认稳定复现（模型与系统测试加 `--twice`）；还原缺陷后再跑一遍确认通过。植入过的缺陷绝不留在代码里。
3. **接入脚本**：属性测试随 `pnpm test` 自动运行；模型与系统测试随 `pnpm test:tear` 运行。
4. **每轮门禁**：`pnpm run lint && pnpm run build && pnpm test && pnpm run test:tear` 全部通过；`dist/` 里搜不到 `@anomaly/tear`；离线包构建到临时目录后，其 `node_modules` 与 `package.json` 的 `dependencies` 里没有 `@anomaly/tear`。

---

## 阶段 0：清场与工具链

- [x] **0.1 删除全部旧测试。** 删除 [tests/unit](C:/Users/Administrator/Desktop/tansuo/tests/unit) 与 [tests/integration](C:/Users/Administrator/Desktop/tansuo/tests/integration) 下全部 17 个 `*.test.ts`（13 个已入库，4 个未跟踪），再删掉两个空目录。保留 [scripts/doctor-fixture](C:/Users/Administrator/Desktop/tansuo/scripts/doctor-fixture)：它是 `aitest doctor` 的产品自检夹具，不是测试。
- [x] **0.2 安装 tear。** `pnpm add -D --save-exact @anomaly/tear@0.3.1`。核对它只出现在 `devDependencies`，并记录 pnpm 是否把 jest、vitest、effect 等对等依赖一并装了进来。
- [x] **0.3 忽略失败样本。** 在 [.gitignore](C:/Users/Administrator/Desktop/tansuo/.gitignore) 加入 `.tear-failures/`。
- [x] **0.4 检查工具链。** 运行 `pnpm exec tear doctor`，记录输出与 Bun 版本。不通过则停下汇报。
- [x] **0.5 脚本。** [package.json](C:/Users/Administrator/Desktop/tansuo/package.json)：`test` 改为只跑 `tests/unit` 与 `tests/pbt`，新增 `test:tear` 与 `test:all`。显式指定目录，避免 `node --test` 扫到 `.dsh-repo` 等目录。

## 阶段 1：属性测试（第 2 层，`node --test`）

按风险从高到低。每项在 `tests/pbt/` 下新建一个文件，完成定义见上。

- [x] **1.1 账号批次调度。** 目标 [src/core/accounts.ts](C:/Users/Administrator/Desktop/tansuo/src/core/accounts.ts) 的 `groupCasesByAccountBatch`。规则：每条自动用例恰好出现在批次或缺失清单之一；普通批次的并行度等于可用账号数；多角色批次并行度为 1，且主账号与每个附加角色互不重复；缺任一角色才归入缺失。
- [ ] **1.2 哈希。** 目标 [src/core/hash.ts](C:/Users/Administrator/Desktop/tansuo/src/core/hash.ts) 的 `computeAssertHash` 与 `computeContentHash`。规则：附加角色顺序、规格文件的空白与注释不影响哈希；`timeout_ms`、附加角色、预期值或断言代码块改变则哈希改变。
- [ ] **1.3 失败归类。** 目标 [src/core/classifier.ts](C:/Users/Administrator/Desktop/tansuo/src/core/classifier.ts) 的 `classifyFailure` 与 `isTimeoutFailure`。规则以 [ai-tester.md](C:/Users/Administrator/Desktop/tansuo/docs/designs/ai-tester.md) 的六级优先级为准：任意输入恰好归入一类，高优先级压过低优先级。
- [ ] **1.4 配置解析。** 目标 [src/core/config.ts](C:/Users/Administrator/Desktop/tansuo/src/core/config.ts) 的 `resolveConfigDefaults` 与 `parseLoginUrlPattern`。规则：默认值补齐；`#snippets/` 前缀被剥离；正则字面量按标志编译，非法正则报错并带字段名。
- [ ] **1.5 模式校验。** 目标 [src/core/schemas.ts](C:/Users/Administrator/Desktop/tansuo/src/core/schemas.ts)。规则：合法用例文档总能通过校验；对任一字段做单点破坏（`timeout_ms` 越界、附加角色重复、类型错误）总是被拒绝。
- [ ] **1.6 片段解析与依赖闭包。** 目标 [src/core/snippets-hook.ts](C:/Users/Administrator/Desktop/tansuo/src/core/snippets-hook.ts) 与 [src/core/snippet-dependencies.ts](C:/Users/Administrator/Desktop/tansuo/src/core/snippet-dependencies.ts)。规则：源码里的片段引用都被提取且不重复；含 `..`、绝对路径、反斜杠或冒号的说明符被拒绝；传递闭包恰好等于可达集合，缺失模块被点名。
- [ ] **1.7 静态检查。** 目标 [src/core/checker.ts](C:/Users/Administrator/Desktop/tansuo/src/core/checker.ts) 的 `checkCase` 与 `lintSnippetFile`。规则：干净文件不报错；植入一种违规恰好触发对应规则；干净工程的 `check --json` 结构不变。
- [ ] **1.8 知识检索。** 目标 [src/core/kb-search.ts](C:/Users/Administrator/Desktop/tansuo/src/core/kb-search.ts) 的 `searchKb`。规则：节点过滤只作用于用例类条目；过滤先于条数上限；同一编号本地用例优先于共享索引。
- [ ] **1.9 断言参数构造。** 目标 [src/fixtures/assert-step.ts](C:/Users/Administrator/Desktop/tansuo/src/fixtures/assert-step.ts) 的纯函数部分。规则：超时选项落在各匹配器正确的参数位置；`toHaveJSProperty` 在第三参数；`not.` 前缀翻转正确；测试前缀替换完整。
- [ ] **1.10 报表与看板纯规则。** 目标 [src/core/overrides.ts](C:/Users/Administrator/Desktop/tansuo/src/core/overrides.ts)、[src/core/graph-builder.ts](C:/Users/Administrator/Desktop/tansuo/src/core/graph-builder.ts)、[src/core/ai-diagnose.ts](C:/Users/Administrator/Desktop/tansuo/src/core/ai-diagnose.ts)。规则在开工时读源码后确定，写入汇报。
- [ ] **1.11 登录态快照守卫。** 目标 [src/core/auth-pool.ts](C:/Users/Administrator/Desktop/tansuo/src/core/auth-pool.ts) 的 `isValidAuthSnapshot`、`resolveAuthSnapshotPath`、`buildStorageInitScript`。规则：过期、时间戳非 UTC、来源不一致、结构损坏都判为未命中；含路径分隔符的项目或账号名被拒绝；初始化脚本对两种存储各写一个哨兵。
- [ ] **1.12 Playwright CLI 启动器守卫。** 目标 [plugins/dsh-ai-tester/playwright-cli.ts](C:/Users/Administrator/Desktop/tansuo/plugins/dsh-ai-tester/playwright-cli.ts) 的 `splitArguments`、`validateCommand`、`planLaunch`，以及 [plugins/dsh-ai-tester/index.ts](C:/Users/Administrator/Desktop/tansuo/plugins/dsh-ai-tester/index.ts) 的技能前置元数据解析与安装段落剔除。规则：被禁命令与启动标志对任意参数形态都被拒绝；`--filename` 的目录包含判断对 `..`、混合分隔符、同前缀兄弟目录都成立；会话名对工作区、run、角色三元组唯一。

## 阶段 2：模型测试（第 3 层，`tear test`）

每项在 `tests/mbt/` 下新建一个文件，第 1 轮控制在 2–4 个动作、1–2 条不变量、`maxSteps` 约 10。

- [ ] **2.1 文件锁与队列。** 目标 [src/core/queue.ts](C:/Users/Administrator/Desktop/tansuo/src/core/queue.ts)。宿主用 tear 的虚拟时钟。动作：加锁、解锁、崩溃（持锁消失）、推进时间。不变量：同一把锁在任一静止时刻至多一个持有者；过期锁恰好被重新获取一次；崩溃恢复不重复排队已完成项。并发宽度 2。
- [ ] **2.2 原子读写。** 目标 [src/core/yaml-io.ts](C:/Users/Administrator/Desktop/tansuo/src/core/yaml-io.ts)。动作：写入、写中断（留下临时文件）、损坏主文件、删除备份、读取。不变量：读取只会得到上一份完整文档，或在主文件损坏时回退到备份并告警；成功写入后没有残留临时文件。
- [ ] **2.3 登录态预热。** 目标 [src/core/auth-pool.ts](C:/Users/Administrator/Desktop/tansuo/src/core/auth-pool.ts) 的 `ensureAccountAuthSnapshot`。动作：预热、推进时间越过有效期、模拟另一轮运行写入更新的快照、按时间界限失效。不变量：失效界限之后写入的快照被保留且不再登录；过期或损坏的快照被重新生成。**开工先做可行性探测**：文件修改时间走真实时钟，而 tear 的时钟是虚拟的，二者是否对得上决定本项能否在不改生产代码的前提下成立；对不上则停下汇报。
- [ ] **2.4 用例库入库。** 目标 [src/core/library.ts](C:/Users/Administrator/Desktop/tansuo/src/core/library.ts)。动作：入库、审批、归档、重试。不变量：同一用例编号不重复；已归档用例不回到活动状态；内容哈希去重生效；重试不超过上限。
- [ ] **2.5 内网轮询。** 目标 [src/cli/commands/poll.ts](C:/Users/Administrator/Desktop/tansuo/src/cli/commands/poll.ts)。动作：入队、轮询一次、崩溃、推进时间。不变量：每个包至多被处理一次；崩溃后处理中状态能恢复；重试计数不越界。
- [ ] **2.6 打包守卫。** 目标 [src/core/packager.ts](C:/Users/Administrator/Desktop/tansuo/src/core/packager.ts)。动作：打包、入库、写入引用 `.auth/` 的规格文件、放入显式知识库增量。不变量：含 `.auth` 路径段或源码引用的包被拒绝，`.auth-form` 选择器不被误杀；显式增量文件优先于收集到的同名文件。
- [ ] **2.7 看板接口守卫。** 目标 [src/web/api.ts](C:/Users/Administrator/Desktop/tansuo/src/web/api.ts) 与 [src/web/server.ts](C:/Users/Administrator/Desktop/tansuo/src/web/server.ts)。直接驱动请求处理函数，不监听真实端口。不变量：路径段为 `.auth`（不区分大小写）一律返回 403；越出根目录的路径被拒绝。
- ~~2.8 运行管线调度~~ **已取消**（裁决 5）。运行管线的重试与调度逻辑不写模型测试，由 3.2 的顺序冒烟覆盖。
- [ ] **2.9 知识同步到检索。** 目标 [src/core/kb-sync.ts](C:/Users/Administrator/Desktop/tansuo/src/core/kb-sync.ts) 与 [src/core/kb-search.ts](C:/Users/Administrator/Desktop/tansuo/src/core/kb-search.ts)。动作：发布用例、归档、同步、按节点检索。不变量：同步后的索引等于未归档用例集合；已归档用例检索不到。

## 阶段 3：系统测试与顺序冒烟

- [ ] **3.1 单示例测试。** 在 `tests/unit/` 下为各命令行子命令各写一条最简单的调用示例（审批、检查、知识检索、同步、看板数据、打包），再写一条验证已构建的插件入口能加载并登记技能的示例。这是第 1 层，不需要植入 Bug 证明。
- [ ] **3.2 运行管线顺序冒烟。** 在 `tests/unit/` 下用真实 Chromium 和本地回环页面跑一条用例走完 `executeCasesPipeline`，断言结果与登录态快照落盘。属于第 1 层的顺序冒烟。
- [ ] **3.3 离线自检。** 在 `tests/system/` 下用进程宿主跑一次 `aitest doctor`。不变量：各项检查结论与退出码一致。**开工先做可行性探测**：tear 的进程宿主能否承载会拉起 Playwright 子进程和浏览器的 Node 应用；不能则改为第 1 层的单条示例并汇报。
- [ ] **3.4 Playwright CLI 链路。** 在 `tests/system/` 下驱动启动器、命令行、守护进程与浏览器。动作：以两个角色打开、查询身份、关闭其中一个。不变量：两个角色身份互不串扰；关闭一个不影响另一个；工作区没有残留产物。可行性探测同 3.3。

## 阶段 4：收口

- [ ] **4.1 文档同步。** 更新引用旧测试的文档：[README.md](C:/Users/Administrator/Desktop/tansuo/README.md)、[src/core/README.md](C:/Users/Administrator/Desktop/tansuo/src/core/README.md)、[src/fixtures/README.md](C:/Users/Administrator/Desktop/tansuo/src/fixtures/README.md)、[src/cli/README.md](C:/Users/Administrator/Desktop/tansuo/src/cli/README.md)、[src/cli/commands/README.md](C:/Users/Administrator/Desktop/tansuo/src/cli/commands/README.md)、[src/web/README.md](C:/Users/Administrator/Desktop/tansuo/src/web/README.md)、[plugins/dsh-ai-tester/README.md](C:/Users/Administrator/Desktop/tansuo/plugins/dsh-ai-tester/README.md)、[scripts/README.md](C:/Users/Administrator/Desktop/tansuo/scripts/README.md)，以及两份设计文档里点名旧测试文件的条目与验证计划：[auth-pool-and-setup-reuse.md](C:/Users/Administrator/Desktop/tansuo/docs/designs/auth-pool-and-setup-reuse.md)、[ai-tester.md](C:/Users/Administrator/Desktop/tansuo/docs/designs/ai-tester.md)。验证计划按裁决 4 去掉覆盖率门禁，改为 tear 分层的验证方式。
- [ ] **4.2 Playwright CLI 替换收尾：文档。** 把技能与说明里残留的 MCP 指引换成启动器用法：[skills/ai-tester/SKILL.md](C:/Users/Administrator/Desktop/tansuo/skills/ai-tester/SKILL.md)、[skills/case-design/SKILL.md](C:/Users/Administrator/Desktop/tansuo/skills/case-design/SKILL.md)、[skills/knowledge/SKILL.md](C:/Users/Administrator/Desktop/tansuo/skills/knowledge/SKILL.md)、[skills/agentic-browser-testing](C:/Users/Administrator/Desktop/tansuo/skills/agentic-browser-testing)、[skills/playwright-automation/SKILL.md](C:/Users/Administrator/Desktop/tansuo/skills/playwright-automation/SKILL.md)、[skills/README.md](C:/Users/Administrator/Desktop/tansuo/skills/README.md)、[skills/THIRD_PARTY_LICENSES.md](C:/Users/Administrator/Desktop/tansuo/skills/THIRD_PARTY_LICENSES.md)、[plugins/README.md](C:/Users/Administrator/Desktop/tansuo/plugins/README.md)、[plugins/dsh-ai-tester/README.md](C:/Users/Administrator/Desktop/tansuo/plugins/dsh-ai-tester/README.md)、根 README，以及设计文档里的探索机制描述。
- [ ] **4.3 Playwright CLI 替换收尾：门禁。** 在新测试体系下跑通 `pnpm run lint && pnpm run build && pnpm test && pnpm run test:tear`。
- [ ] **4.4 DSH 安装验收。** `pnpm pack` 打包，记录 SHA-256；装进一个隔离的全新 DSH profile（用独立的 `DSH_HOME`，不碰现有配置和会话）；确认插件加载、官方技能与参考文件可读、启动器前缀可用、没有插件自带的 MCP 注册；对本地回环页面跑通一次探索。真实宿主不可用则如实记为未验收。
- [ ] **4.5 离线自检。** 构建离线包，从空工作区运行 `<bundle>/aitest.cmd doctor`，要求退出码 0、Chromium 与两条自检用例通过，且离线包里没有 `@anomaly/tear`。

---

## 裁决记录

原“待裁决”的 B、C 两项已由批注定案：B 先放弃（2.8 取消），C 去掉（覆盖率门禁取消）。全清单因此不改动任何生产代码。

**时钟注入口（原 D）不再是待裁决项。** tear 的本地宿主自带虚拟时钟，应用的 `Date.now()` 和定时器可以直接受控，默认不需要改生产代码。唯一例外是 2.3 里文件修改时间与虚拟时钟的关系，已在该项里安排可行性探测。

## 已接受的过渡风险

- **删除旧测试后到新测试补齐前，仓库没有任何回归保护。** 这是裁决 1 的直接后果。按清单顺序，最早在第 0 阶段结束时进入这个窗口。
- **今天为 Playwright CLI 替换写的两组测试（启动器 8 条、插件包 3 条）会随旧测试一起删除**，由 1.12、3.4 与 3.1 重建。

## 延后到对应项开工时才做的验证

- `[⚠️ UNVERIFIED]` `tear doctor` 在这台 Windows 上是否通过（0.4）。
- `[⚠️ UNVERIFIED]` `node --test` 能否直接接受目录参数，否则脚本改用通配符（0.5）。
- `[⚠️ UNVERIFIED]` `/pbt/node` 在 0.3.1 里的实际签名，以及 `dev` 分支规范里的 `--twice`、`*.system.ts` 发现是否已发布（1.1 起逐项确认）。
- `[⚠️ UNVERIFIED]` Bun 能否加载 `onnxruntime-node`。`auth-pool.ts` 会间接引入它，影响 2.3 与 3.3。
- `[⚠️ UNVERIFIED]` tear 的虚拟时钟与真实文件修改时间能否配合（2.3）。
- `[⚠️ UNVERIFIED]` tear 的进程宿主能否承载会拉起 Playwright 子进程和 Chromium 的 Node 应用（3.3、3.4）。

## 不在本清单内

- **CLI 设计草稿的第二轮独立评审**（EGM 流程）仍待启动。草稿里的覆盖率验收步骤已因裁决 4 失效，评审前需要先改草稿。

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly scheduled.
