# 多账号登录态环境池、二次复用与流式对话断言（auth-pool-and-setup-reuse）

*   **Author:** Lance
*   **Status:** Proposed
*   **Date:** 2026-12-11

--------------------------------------------------------------------------------

## Overview

本设计扩展 [ai-tester.md](./ai-tester.md) 定义的确定性测试闭环，面向新项目直接在现有 `CaseYaml` 单用例模型之上增强四项能力，不引入平行的 `Suite` 调度/库体系，也不保留历史兼容包袱：

1.  **多账号完整登录态环境变量池（`.auth/`）**：由项目配置 `auth_snippets` 指向 `#snippets/` 登录片段（优先走登录接口，无接口时走 UI 登录），在运行端通过 Node 直调 Playwright 捕获并缓存各账号完整浏览器会话（Cookies、`localStorage` 与 `sessionStorage`）。所有业务用例启动时直接向托管上下文注入已缓存会话以跳过登录步骤。
2.  **单用例内多账号快速切号（`authEnv`）与接口前置造数（`#snippets/`）**：保持每条业务用例各自独立存在于 `cases/<project>/`，支撑看板网页任意单点执行与独立统计；在同用例内通过 `authEnv.useContext(role)` 秒切隔离上下文验证权限隔离，并通过 `#snippets/seed-*` 接口前置片段跳过繁琐 UI 造数动作。
3.  **AI 探索生成保障与“二次任务复用 / 同页增改更新”工作流**：明确 AI 通过 Playwright MCP `browser_network_requests` 抓包提炼 `#snippets/auth-*` 与 `seed-*`、先探 A 再探 B 合成切号脚本、以及实测流式耗时填写 `timeout_ms` 的能力路径；同时扩展 `aitest kb-search` 与 `aitest sync` 索引同节点已有用例与片段清单，并定死同页“新增功能 / UI 改版 / 需求变更 / 废弃 / 多人共管” 5 类业务场景的更新规则。
4.  **AI 对话流式等待与两段式确定性断言**：扩展 `CaseExpected.timeout_ms` 作用于异步 UI 定位器断言，配合 `page.waitForTimeout` 禁用校验，实现“发提问 → `assertStep` 等待思考成功且无报错 → `assertStep` 断言正文”的确定性验收。

## The Problem

在现有模型下，虽然每条 `.spec.ts` 拥有完整的独立可回放与看板单点优势，但在实际业务测试与 AI 连续迭代中存在五类痛点：

1.  **每条用例重复登录耗时且脆弱**：各业务用例启动新上下文后都要重走登录页、验证码与跳转，批量回放耗时成倍放大，且验证码偶发抖动污染执行稳定性。
2.  **跨账号权限与数据隔离用例难编写**：例如“账号 A 登录后新建私密书目，验证账号 B 登录后能否看到该书目”。现有 `accounts.yaml` 每次仅向单个 worker 注入 1 个单角色账号，无法在一条隔离验证用例中先用 A 造数、再秒切 B 的已登录会话上下文查验。
3.  **上游造数与导航导致重复点击**：例如“编辑商品”用例独立单点执行时，若没有接口造数片段协作，就会被迫重走一遍“UI 打开新增弹窗 → 填表保存”的漫长动作；同时无固定直达 URL 时缺乏标准化的前置片段复用约定。
4.  **AI 对话等流式异步场景缺超时与分步断言控制**：大模型思考常超过 Playwright 默认 `5000ms` `expect` 超时；若放在 `kind: action` 等待则会把后端思考超时误判为前端定位器改版（`locator_drift`），且现有 `CaseExpected` 不支持按断言项配置超时时间。
5.  **二次任务与同页功能演进缺少检索复用与更新边界**：`aitest kb-search` 目前只索引词条、组件与片段，不索引 `cases/<project>/` 与团队库同节点历史用例清单，导致 AI 在第二次测试同一页面时无法感知已有用例与可复用片段；同时同页新增功能、仅 UI 改版、业务规则变更与功能下线时，缺乏硬性的“只增不改老用例 / 仅修 `action` / 需人工 re-approve”分流契约。

## Goals

*   **G1 跳过所有用例的登录步骤**：运行端固定在 `.auth/<project>/<account_name>.json` 完整缓存 Cookies、`localStorage` 与 `sessionStorage`；缺失或过期时自动调用项目 `kb/<project>/snippets/`（或共享库 `meta/kb/<project>/snippets/`）下的 `auth_snippets`（接口登录优先、UI 登录兜底）生成缓存，所有业务用例启动即保持已登录状态。
*   **G2 单用例内多账号秒切验权**：`CaseYaml` 支持声明附加角色 `extra_roles`，在脚本内通过 `authEnv.useContext(role)` 秒级拉起另一账号的已登录隔离上下文（含完整存储与请求 `WeakSet` 校验），无需退出重登即可完成跨账号数据可见性断言。
*   **G3 保持单用例独立粒度、用接口片段跳过 UI 造数**：确保看板网页上任意一条用例随时可单独点击运行；UI 用例与接口用例各自保持独立真源，AI 利用 MCP 网络请求捕获将接口造数沉淀为 `#snippets/seed-*`，供下游独立用例在 `S1` 毫秒级造数并直达目标页（有路由 URL 直接 `page.goto` 跳过菜单，纯内存 SPA 调用 `#snippets/` 进页面）。
*   **G4 登录态失效自动探测与单次重登恢复**：任意用例失败后，若其捕获的 `navigations` 跳转到项目 `login_url_pattern`，先于超时重试清除对应失效快照、重新执行 `auth_snippets` 登录并单次重试该用例，防止过期令牌把大批用例误报为 `locator_drift` 或业务缺陷。
*   **G5 AI 对话长等待与两段式确定性断言**：`CaseExpected` 支持可选 `timeout_ms` 覆盖异步 UI 定位器断言默认 `5000ms` 上限，配合 `wait_for_timeout_forbidden` AST 校验，在 `S2 (assert)` 精准捕获思考阶段故障、在 `S3 (assert)` 精准验证回答正文。
*   **G6 二次任务全量复用与同页 5 类场景精确更新**：扩展 `aitest kb-search` 支持索引同节点历史用例及所引用 `#snippets/`，并确保 `ai-tester`、`case-design`、`knowledge` 技能完备指引 AI：首次如何通过 MCP 探索生成全部新形态用例，二次任务如何检索复用同节点片段，以及同页发生新增、UI 改版、需求变更、废弃与多人协同更新时的安全修改边界。
*   **G7 严守安全与零兼容简化**：`.auth/` 严格禁止进入 Git、zip 包与 `aitest serve` 静态路由；本方案直接演进现有 `CaseYaml` 与 `meta/kb/` 主路径，不新增冗余配置开关与双套存储目录。

## Non-Goals

*   **不把登录态快照打包进跨环境 zip**：Cookies 与本地存储绑定特定环境域名与会话生命周期，禁止写入 `aitest pack` 产出的共享 zip 包；各运行端各自按本机 `accounts.yaml` 与 `base_url` 生成本地 `.auth/`。
*   **不做跨用例同页刷新接力（不引入 `SuiteYaml`）**：放弃跨独立用例共用同一个未关闭浏览器 Tab 原地刷新的机制，避免前序用例状态残留或失败阻塞引发的大面积连锁误报与网页单点限制；所有需要跳过登录与前置造数的需求通过 `.auth/` 与 `#snippets/` 接口前置解决。
*   **不把多条独立业务操作硬合并为一条大用例**：新增、编辑等仍各自保持独立 `CaseYaml` 与 `.spec.ts`，保证 Excel、报告与看板网页单点按钮颗粒度不变。
*   **不将 `auth_snippets` 登录片段混入 `cases/` 业务用例库**：登录初始化作为项目基础设施片段存放在既有 `kb/<project>/snippets/` 与 `meta/kb/<project>/snippets/`，不计入业务通过率分母、Excel 用例表或人工 `approvals/` 审签流，也避免多人打包发生 `id_conflict`。

## Open Questions

None

## Critical User Journeys (CUJs)

### CUJ 1：多账号登录态环境池免登与单用例秒切验权

*   **Given**：本机或内网执行端配置了 `accounts.yaml`（含 `normal` 账号 A 与 `auditor` 账号 B）及项目的 `base_url`、`auth_snippets`。
*   **When**：运行跨账号隔离用例“A 创建私密书目后验证 B 不可见”（YAML 声明 `account_role: normal` 与 `extra_roles: ["auditor"]`）。启动前 `run.ts` 检查 `.auth/` 中 A 与 B 的快照，缺失或超时时先由 `auth-pool.ts` 直调 `auth_snippets` 片段（优先调用登录接口）生成并原子落盘；进入用例后，主 `context` 已自动注满 A 的完整会话（Cookies + `localStorage` + `sessionStorage`）并完成创建书目拿到 `bookId`，随即调用 `const ctxB = await authEnv.useContext("auditor")` 直接打开 B 的已登录隔离页面查询 `bookId`。
*   **Then**：全过程无任何登录界面输入动作；`test.afterEach` 自动清理造数并关闭 `ctxB` 上下文；`report.md` 与 `bugs.md` 准确报告权限隔离结果。

### CUJ 2：网页单点独立编辑（`.auth/` 免登 + 接口前置造数跳过 UI 新增）

*   **Given**：研发或测试在 `aitest serve` 看板网页中跳过“新增商品”用例，直接点击“编辑商品”用例的“重跑”按钮。
*   **When**：“编辑商品”用例以已登录 `.auth/` 会话起步，在 `S1 (kind: action)` 调用 `#snippets/seed-product` 通过商品新增接口在百毫秒内创建一条带 `testPrefix` 的测试商品并拿到 `itemId`，随后直接跳转 `/products`（或调用 `#snippets/open-product-menu`）定位该 `itemId` 完成编辑与 `assertStep` 断言，结束后在 `test.afterEach` 调用接口清理该商品。
*   **Then**：无需依赖前一条“新增商品”用例先运行，网页任意单点都能独立跑通；同时因为通过接口替代了 UI 填表造数，大幅缩短执行时间并保持 UI 与接口能力清晰分离。

### CUJ 3：会话运行期过期自动重登恢复

*   **Given**：本地 `.auth/crm/dev_1.json` 在 `auth_ttl_ms` 窗口内，但后端服务因重启使该会话失效，项目配置了 `login_url_pattern: "/login"`。
*   **When**：执行业务用例时页面发生重定向至 `/login` 导致断言或定位失败。
*   **Then**：`run.ts` 在失败处理阶段优先扫描该用例附带的 `navigations` 列表命中 `/login`，立即删除早于本批次开始时间的对应失效快照、重新执行 `auth_snippets` 刷新登录态，并单次重试该用例直至跑通（若重试后仍然命中登录页跳转，再强制归类为 `env_error` 写入报告，绝不误报为 `locator_drift` 坏包）。

### CUJ 4：AI 对话流式等待与两段式确定性断言

*   **Given**：AI 对话页面用例在 YAML 中拆为 3 步：`S1 (action)` 发送提示词、`S2 (assert, timeout_ms: 45000)` 断言思考阶段完成且无错误提示、`S3 (assert)` 断言最终输出正文。
*   **When**：提交提示词后，`S2` 的 `assertStep` 依据 `timeout_ms: 45000` 执行 Playwright web-first 自动等待，直至“思考中”收敛、完成标识就绪且错误提示不存在，随后 `S3` 校验正文内容。
*   **Then**：模型思考 20 秒内完成不会因默认 `5000ms` 超时假失败；若超过 45 秒或报错则精准失败在 `S2`；若思考正常结束但答案不符则精准失败在 `S3`。

### CUJ 5：二次任务复用与同页面新增/改版/需求变更更新

*   **Given**：某项目已存在“商品列表页（`crm.product_list`）”的历史用例、`#snippets/seed-product` 与 `#snippets/open-product-menu`，现产品提出新需求（同页新增“批量上架”功能，或页面改版 / 校验提示语变更）。
*   **When**：AI 启动任务前先运行 `aitest sync` 与 `aitest kb-search crm "<关键词>" --include-cases --node crm.product_list`，拿到同节点现存用例清单与已沉淀片段；随后按变更类型分支处理：
    *   **新增功能**：保持既有正常用例不变，复用现有 `#snippets/` 仅增量生成新 `CaseYaml` + `.spec.ts`；
    *   **纯 UI 改版**：调用 `selector-drift-recovery` 仅修复 `.spec.ts` 中 `kind: action` 定位器或更新共有 `#snippets/`（打入 `kb_delta/`），不改 `expected`；
    *   **业务规则/预期变更**：显式更新对应用例 `steps`/`expected`/`requirement` 并输出“需求变更待确认”差异提示，由人工在终端重走 `aitest approve`。
*   **Then**：AI 不重头探索已走通步骤，老用例回归基线不受非预期改写，所有断言修改均受人工签认控制。

## Technical Plan (Architecture)

### 整体结构与数据流

本方案沿用既有的单 `CaseYaml`、`meta/kb/<project>/snippets/` 与 `library/<project>/<case_id>/` 架构，新增 `auth-pool.ts` 在运行前按需预热 `.auth/` 会话快照，在 `fixtures/index.ts` 向托管 `{ context }` 注入主会话并提供 `authEnv.useContext(role)` 秒切能力，在 `run.ts` 失败路径利用 `navigations` 实现登录过期自愈重试，并扩展 `kb-search`/`kb-sync` 与技能规范完成 AI 探索生成与二次复用闭环：

```mermaid
flowchart LR
  subgraph DiscoveryReuse["AI 探索与二次复用 (sync + kb-search + MCP)"]
    Sync["aitest sync\n拉取 meta/kb/ + cases_index.json"] --> Search["aitest kb-search --include-cases --node\n检索已有用例与 #snippets"]
    Search --> MCP["Playwright MCP 探索 + network 抓包\n提炼 auth-* / seed-* & 实测 timeout_ms"]
  end

  subgraph PreWarm["运行前本地会话环境池 (auth-pool.ts，不入 zip)"]
    AuthCfg["ProjectConfig.auth_snippets\n(接口登录优先 / UI 兜底)"] -->|"缺失或超过 auth_ttl_ms"| DirectPW["Node 直调 Playwright\n加载 snippets-hook 运行 #snippets/auth-*"]
    DirectPW -->|"writeJsonAtomic"| Cache[".auth/<proj>/<account>.json\nCookie + localStorage + sessionStorage"]
  end

  subgraph WorkerRun["单用例确定性执行 (run.ts + fixtures/index.ts)"]
    direction TB
    Inject["托管 context.addCookies + addInitScript\n& 同步 request 至 context.request"] --> S1["S1: 跳过登录 · 接口 #snippets/ 造数\n或直接路由跳转业务页"]
    S1 --> Extra["按需 authEnv.useContext(role)\n秒切 extra_roles 隔离上下文验权"]
    Extra --> Assert["assertStep (runUiExpected 支持 timeout_ms)\n完成 AI 流式两段断言与业务校验"]
  end

  MCP --> AuthCfg
  Cache --> Inject
  Assert -->|"失败先查 navigations 命中 login_url_pattern"| ReAuth["删失效快照 → 重跑 auth_snippets\n→ 单用例重试 1 次"]
```

### 核心组件与契约设计

1.  **多账号完整登录态环境池（`src/core/auth-pool.ts` + `src/core/config.ts`）**
    *   **精简配置契约**：不在 `AitestConfig` 中添加易与安全守卫冲突的 `auth_dir` 或多余开关 `auth_exclusive_per_account`——缓存根目录固定为 `<workspace>/.auth/<project>/<account_name>.json`（由 `resolveAuthSnapshotPath(rootDir, project, accountName)` 计算），同账号排他互斥始终生效。`AitestConfig` 仅新增 `auth_ttl_ms`（默认 `43200000`，AJV `integer`, `minimum: 1`）；`ProjectConfig` 新增可选 `auth_snippets?: Record<string, string>`（键与值均为 `minLength: 1` 非空字符串，映射角色名或 `"*"` 到片段名如 `"auth-login"`，解析侧容错剥离可选前缀 `#snippets/`）与 `login_url_pattern?: string`（`minLength: 1`，若为 `/pattern/flags` 写法在 `config.ts` 校验正则语法合法性）。
    *   **直接 Playwright Node 登录执行器**：登录片段统一导出 `export async function run(ctx: AuthSnippetContext): Promise<void>`（`ctx = { baseUrl, account, context, page, request, captcha }`，不暴露原始 `browser` 句柄以免干扰生命周期，复用 `AitestFixtures.captcha` 类型）。片段内优先调 `request.post(...)` 完成接口登录（若接口登录需把令牌写入 `localStorage`/`sessionStorage`，**必须先调用 `await page.goto('/')` 建立同源 origin** 后再执行 `page.evaluate(...)`，禁止在 `about:blank` 写存储）；无登录接口时走 `page` UI 登录并按需调 `ctx.captcha.recognize(...)`。`auth-pool.ts` 接收 `browserExecutablePath` 与 `captchaModelPath`，在运行片段前注册 `registerSnippetsHook({ mode: "package", packageDir: dirname(resolve(snippetsDir)) })` 并在 `try / finally` 强制调用 `hook.deregister()`，同时使用 `pathToFileURL(snippetFilePath).href + "?t=" + Date.now()` 动态导入以防 `poll` / `serve` 长进程 ESM 缓存陈旧；随后启动 Playwright（`chromium.launch()` + `browser.newContext({ baseURL })`）执行 `run(ctx)`，遍历所有已打开的 `http(s)` 来源页面抓取 `window.sessionStorage`（跳过 `about:blank` 与非 `http(s)` origin，剔除双水合哨兵键 `__aitest_ls_hydrated` 与 `__aitest_ss_hydrated`）及 `context.storageState()`，并通过既有 `writeJsonAtomic`（`src/core/yaml-io.ts`）原子写至 `.auth/`。
    *   **轻量校验与防重载/多 Tab 覆写水合**：`AuthSessionSnapshot` 中 `captured_at` 统一为 ISO-8601 UTC 字符串，在 `auth-pool.ts` 使用轻量 TypeScript 类型守卫 `isValidAuthSnapshot(raw, expectedOrigin, ttlMs)` 校验 `base_url` `.origin` 与 `captured_at`（损坏 JSON 直接视为缓存未命中并重新登录）。`buildStorageInitScript(origins, sessionStorageMap)` 注入 `BrowserContext.addInitScript` 时校验 `window.location.origin`，分别为 `localStorage` 与 `sessionStorage` 各自写入独立一次性哨兵（`window.localStorage.__aitest_ls_hydrated` 与 `window.sessionStorage.__aitest_ss_hydrated`），既保证同一 Tab `page.reload()` 不冲回旧 `sessionStorage`，也防止同上下文新开 Tab 覆写运行期已变更的 `localStorage`。

2.  **单用例多角色分配、托管上下文切号与失效重试（`src/core/accounts.ts` + `src/fixtures/index.ts` + `src/cli/commands/run.ts`）**
    *   **零波及的 `extra_roles` 串行批次与按 `case_id` 键控注入**：`CaseYaml` 新增可选 `extra_roles?: string[]`（AJV `minItems: 1`, `uniqueItems: true`）。更新 `groupCasesByAccountBatch`：对无 `extra_roles` 的普通单角色用例，**完全维持**既有按 `(project, account_role)` 账号数并行分片不变（零连带串行化）；仅将声明了 `extra_roles` 的用例按项目单独归入 `workers = 1` 串行批次（`AccountBatch` 仅新增 `caseAccounts?: Record<string, { primary: AccountEntry; extras: Record<string, AccountEntry> }>`，以 `Boolean(batch.caseAccounts)` 判定串行多角色批次），并在同项目下从本项目与 `"shared"` 账号池按轮询为其分配互不冲突的 `primary` 与各 `extra_roles` 具体 `AccountEntry`（缺失任一角色归入 `missing`）。`run.ts` 固定基于 `process.cwd()` 注入 `AITEST_AUTH_ROOT_DIR` 与按 `case_id` 键控的 `AITEST_CASE_ACCOUNTS_JSON`；`fixtures/index.ts` 优先按 `resolveCaseYamlPath(testInfo.file)` 读取当前用例 `caseId`（找不到 YAML 时安全回退文件主干名），并同步更新 `{ account }` 夹具读取 `AITEST_CASE_ACCOUNTS_JSON[caseId]?.primary` 与 `resolveWorkerAccount` 保持一致。
    *   **保留 Playwright 托管 `{ context }`、独立 `request` 与统一收尾合并**：在 `fixtures/index.ts` 扩展 Playwright 托管的 `{ context }` 夹具：在 `AITEST_AUTH_ROOT_DIR` 与主账号快照存在时调用 `context.addCookies(...)` 与 `context.addInitScript(...)`，完整保留原生 `trace: "retain-on-failure"` 与 `screenshot: "only-on-failure"`；`request` 夹具**不依赖 `{ context }`**（避免纯接口测试被迫启动 Chromium），在启用 `.auth/` 且存在主账号快照时改用 `playwright.request.newContext({ baseURL, storageState: { cookies: snapshot.storage_state.cookies, origins: [] } })` 包裹 `wrapApiRequestContext` 并在结束时 `dispose()`（UI 测试仍经 `wrapPageRequestInPlace(page.request)` 共享实时 `Set-Cookie`）。新增 `authEnv.useContext(role)` 夹具，为自建隔离辅助上下文挂载完整存储水合、`wrapApiRequestContext`/`wrapPageRequestInPlace`、`attachNavTracker`（写入 `extraNavTrackersByTestInfo`）及 `tracing`；在 **`authEnv` 自身 `finally` 块**对失败测试保存并 `testInfo.attach` 辅助上下文 `trace` 与截图，调用 `extraTracker.dispose()` 后关闭全部辅助上下文。复用 `nav-tracker.ts` 既有 `getNavigations()`、`getFailedRequests()` 与 `dispose()`（不改动 `nav-tracker.ts`）：主 `page` 夹具 `finally` 改为调用 `tracker.dispose()`，由 `{ auto: true }` 的 `navTracker` 夹具 `finally` 汇总主 `navTrackersByTestInfo` 与 `extraNavTrackersByTestInfo` 全部导航和失败请求，合并去重后附加单份 `"aitest-navigations"` 与（非空时）`"aitest-nav-failures"`（即使用例未解构 `{ page }` 仅用 `{ authEnv, assertStep }` 也能完整采集）；`run.ts` 亦改为合并累加多份同名附件。
    *   **基于 `navigations` 的优先级重试与预热容错**：在 `executeCasesPipeline`（`run.ts`）中用 `try/catch` 按账号捕获预热阶段 `ensureAccountAuthSnapshot` 抛出的 `EnvError`：对非 `extra_roles` 多账号批中个别失败账号从 `batch.accounts` 剔除并按剩余账号数下调 `workers`（仅当可用账号清零或 `caseAccounts` 关联账号失败时直接为受影响用例写入 `env_error` 而不崩掉整批）。**在每批预热完毕后、启动 `runPlaywrightBatch` 前**记录 `batchStartedAt`。用例运行失败后，`run.ts` **仅当该用例关联了 `auth_snippets` 且项目配置了 `login_url_pattern` 时**，先于 `isTimeoutFailure` 检查 `aitest-navigations` 是否命中 `login_url_pattern`（并将 `isTimeoutFailure` 重试放至 `else if` 分支）：命中时精确确定该用例主/辅账号（对普通并发批按 `batch.accounts[(pwResult.workerIndex ?? 0) % batch.accounts.length]` 锁定账号并写入该次重试的 `AITEST_CASE_ACCOUNTS_JSON`），仅删除 `mtimeMs <= batchStartedAt` 的失效快照，刷新会话后以 `workersOverride: 1` 重试 1 次；若重试仍命中 `login_url_pattern`，调用 `classifyFailure` 显式传 `isEnvError: true` 且 `isSnippetRuntimeError: false` 归为 `env_error`。

3.  **接口前置造数、AI 流式断言超时与 `hash.ts`（`src/fixtures/assert-step.ts` + `src/core/checker.ts` + `src/core/hash.ts`）**
    *   **异步 UI 断言精准超时与哈希联动**：在 `CaseExpected` 新增可选 `timeout_ms?: number`（AJV `integer`, `minimum: 100`, `maximum: 120000`）。`assert-step.ts` 仅在异步 `runUiExpected` 中使用 `timeout_ms`（不动同步 `runValueExpected`），在 `buildMatcherArgs` 中覆盖 `toBeVisible`、`toBeHidden`、`toBeAttached`、`toBeEnabled`、`toBeDisabled`、`toBeChecked`、`toBeEditable`、`toBeEmpty`、`toBeFocused`、`toBeInViewport`（`value` 为布尔值或选项对象）合并为 `{ timeout: item.timeout_ms, ... }`，并为 `toHaveJSProperty` 在第 3 参数合并 `{ timeout: item.timeout_ms }`，避免尾部追加被忽略；`run.ts`（含正常批与超时/重登单条重试）若检测到用例存在 `timeout_ms`，解除原有 `120_000` 硬编码上限，将 `runPlaywrightBatch` 的单测 `timeoutMs` 调整为 `Math.min(remainingMs, Math.max(120_000, sumTimeoutMs + 30_000))`。`src/core/hash.ts` 将排序规范化后的 `CaseYaml.extra_roles` 纳入 `computeContentHash`，并将 `CaseExpected.timeout_ms` 同时纳入 `computeAssertHash` 与 `computeContentHash`。
    *   **简洁静态规则与纯依赖收集边界**：`checker.ts` 保持 `checkCase` 单文件纯静态校验边界，新增 `wait_for_timeout_forbidden` 规则禁止调用 `waitForTimeout`，并提供独立片段校验函数供 `checkProjectCases`（传入 `resolve(rootDir, config.kb_dir)`；单用例 `aitest check <proj>/<id>` 亦校验所引用片段，且无违规时不改变 `--json` 数组结构）与 `packCases` 调用；`packager.ts` 中的 `collectTransitiveSnippets` / `collectTransitiveSnippetsFromNames` 保持纯依赖收集，不在内部抛校验错误以免破坏 `ingestPackage` 与坏包导出。保留在 `kind: assert` 内直接调用 `authEnv.useContext` 的只读验权写法（不做 `auth_env_in_assert` 限制）。

4.  **复用现有知识库体系、打包安全与二次任务复用闭环（`src/core/packager.ts` + `src/core/kb-sync.ts` + `src/core/kb-search.ts` + `skills/`）**
    *   **消除 `_auth_snippets/`，复用既有 `meta/kb/` 与 `kb_dir`**：不引入任何额外库目录。`auth_snippets` 直接作为普通 `#snippets/` 存放与传播——本地模式从 `<kb_dir>/<project>/snippets/` 读取，单包模式从 `<pkg>/snippets/` 读取，内网全库/队列模式从 `<shared_dir>/meta/kb/<project>/snippets/` 读取（回退 `<kb_dir>/<project>/snippets/`）。`packager.ts` 新增 `collectTransitiveSnippetsFromNames(names, snippetsDir)` 供 `packCases` 与 `exportBrokenCaseZip`（新增可选 `authSnippetsDir?: string` 与 `authSnippets?: string[]`，配置了非空 `authSnippets` 时不得因 `!existsSync(opts.snippetsDir)` 跳过）一并打包登录片段；同时 `packCases` 将收集到的 `auth_snippets` 及其传递依赖补写入 zip 内 `kb_delta/snippets/`（以显式 `kbDeltaDir` 同名文件为先，并置 `has_kb_delta: true`），确保送审通过后经 `ingestPackage` 既有的 `executedCount > 0` 门禁自动通过 `mergeKbDelta` 沉淀至 `meta/kb/`；`run.ts`（`executeCasesPipeline` 导出坏包）与 `library.ts`（`IngestDeps` 新增 `projectAuthSnippets?: Record<string, string[]>` 由 `poll.ts` 传入并在 `ingestPackage` 导出坏包时透传）均向 `exportBrokenCaseZip` 传入 `authSnippets` 与 `authSnippetsDir`。无论路径段（`seg.toLowerCase() === ".auth"`）还是源码字符串/模板字面量命中路径边界正则 `/(?:^|[/\\])\.auth(?:[/\\]|$)/` 均拒绝打包（不误杀 `.auth-form` CSS 选择器）；`server.ts` 在 `/artifacts/` 与 `serveSafeFile` 校验路径段 `seg.toLowerCase() === ".auth"` 返回 `403`。
    *   **二次任务检索同节点用例与 5 类业务更新规则（`kb-sync.ts` + `kb-search.ts` + `skills/`）**：
        *   `kb-sync.ts` 的 `syncSharedKbToLocal` 遍历 `<sharedDir>/meta/kb/` 与 `<sharedDir>/library/` 并集项目，按 `_meta.json` 跳过 `status === "archived"` 用例并复用 `extractSnippetImports`（轻量读取而不反向导入 `library.ts` 防循环引用），生成只读索引 `<local_kb_dir>/<project>/cases_index.json`（`{ schema_version: 1, project, cases: [...] }`）并以 `writeJsonAtomic` 落盘，在 `SyncKbResult` 新增 `casesIndexed: number`；
        *   `kb-search.ts` 与 `cli/commands/kb-search.ts` 新增 `--include-cases` 与 `--node <node_id>` 参数（CLI 未传 `casesDir` 时默认解析 `join(dirname(resolve(config.kb_dir)), "cases")`）：启用时跳过 `kb/<project>` 缺失早退，合并本地 `cases/<project>/*.yaml` 与 `cases_index.json` 入库检索；`nodeFilter` 仅过滤 `kind === "case"` 条目（保留同项目可复用 `#snippets/`、词条与组件）且**先过滤后 `.slice(0, limit)`**，同时在 `KbSearchHit` 返回可选 `node`、`owner`、`co_owners`、`snippets_used`；
        *   在 `skills/ai-tester/SKILL.md`、`skills/case-design/SKILL.md`、`skills/knowledge/SKILL.md` 固化三项 AI 能力与五类同页更新法则：
            1.  **MCP 抓包提炼片段**：AI 首次用 Playwright MCP 操作登录或新增造数时，同步通过 `browser_network_requests` 捕获接口路径、载荷与返回 `id`，自动沉淀 `#snippets/auth-*`（写存储前先 `page.goto('/')`）与 `#snippets/seed-*`（含 `afterEach` 清理）；
            2.  **跨账号分步探索 & 流式实测**：AI 先以 A 账号探索创建动作与定位器，再切 B 账号验证可见性并合成带 `extra_roles` + `authEnv.useContext` 的单条 `.spec.ts`；探索 AI 对话时实测思考耗时，按 `Math.max(15000, observedMs * 2)`（封顶 `120000`）填入 `timeout_ms`；
            3.  **同页 5 类业务场景更新准则**：二次任务先跑 `sync` + `kb-search --include-cases --node` 复用现有片段；同页**新增功能**仅增量新建用例、不改老用例；**纯 UI 改版**走 `selector-drift-recovery` 仅修 `action` 或公共片段不碰 `expected`；**需求变更**显式改 YAML `expected` 并标“需求变更待确认”强制重新 `aitest approve`；**功能下线**由负责人走 `meta/governance/` 归档；**多人修改他人用例**先核对 `co_owners` 防 `id_conflict`。

## Alternatives Considered

### Alternative A：引入 `SuiteYaml` 用例链跨多条 `.spec.ts` 共享同一页面并原地刷新传递 `runEnv`

*   **Pros**：同页连续用例可彻底省去重新开 Tab 与纯内存菜单点击。
*   **Cons**：要求在 `schemas.ts`、`hash.ts`、`library.ts`、`packager.ts`、`run.ts`、`poll.ts`、`graph-builder.ts`、`reporter.ts`、`excel.ts`、`web/api.ts` 与 `app.js` 全面引入并行 `Suite` 体系（改动约 45 个文件），需要拦截 Playwright `.spec.ts` 顶层注册与新增阻塞状态，且破坏单条下游用例在看板网页的独立执行能力。
*   **Reason for Rejection**：在确认放弃跨用例原地刷新需求后，使用 `.auth/` 登录池 + `#snippets/` 接口前置造数 + `authEnv.useContext` 单用例切号即可用极小改动面满足多账号复用、网页任意单点与跳过冗余步骤的目标。

### Alternative B：仅保存 Playwright 原生 `storageState`，不处理 `sessionStorage`

*   **Pros**：直接传文件路径给 `browser.newContext({ storageState })`，无需 `addInitScript`。
*   **Cons**：内部 Web 系统常将权限菜单树、当前租户上下文或令牌存放在 `sessionStorage`，缺失该部分会导致跳过登录后页面白屏或无权限。
*   **Reason for Rejection**：必须同时提取 Cookies、`localStorage` 与 `sessionStorage`，并以存储在 `window.sessionStorage` 自身的哨兵标记确保重载不覆写运行期状态。

### Alternative C：复用 `@playwright/test` 跑业务登录用例（`CaseYaml`）或单设 `_auth_snippets/` 目录

*   **Pros**：登录过程看起来像普通用例，或库目录独立存放登录脚本。
*   **Cons**：将登录脚本作为 `CaseYaml` 纳入 `cases/` 与 `aitest pack`，会导致多人打包触发 `id_conflict` 并污染业务指标；而在 `library/` 下单设 `_auth_snippets/` 与现有 `meta/kb/<project>/snippets/` 重复，且破坏 `exportBrokenCaseZip` 片段来源统一性。
*   **Reason for Rejection**：直接复用既有 `meta/kb/<project>/snippets/` 与 `kb_dir`，由 Node 直调 Playwright 生成 `.auth/` 可零冗余解决归属冲突与离线同步。

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy**：`.auth/` 保存实时会话令牌，必须加入 `.gitignore`，`src/web/server.ts` 拦截包含 `seg === ".auth"` 的请求返回 `403`，`aitest pack` 与 `exportBrokenCaseZip` 遇到 `.auth` 路径段或字符串字面量引用立即报错拒绝打包。
*   **Performance & Latency**：业务用例省略全部登录 UI 与验证码识别步骤，并通过接口造数片段替代耗时 UI 准备动作；`extra_roles` 用例单独走串行批次防止后端互踢，不影响普通单角色用例并行吞吐。
*   **Rollout & Rollback**：作为新项目方案直接扩展现有 `CaseYaml` 与 `AitestConfig` 可选字段；未配置 `auth_snippets` 的项目仍按既有无预热模式运行，不破坏现有单条用例测试流程。

## Risks & Mitigations

| 风险 | 触发条件 | 应对办法 | 残余风险 |
| :--- | :--- | :--- | :--- |
| 纯内存 SPA 无独立 URL 时仍需点击菜单进入子页 | 系统页面必须经首页菜单点击才能渲染且不采用单用例合并写法 | 通过 `#snippets/` 封装轻量导航片段，结合 `.auth/` 跳过登录与接口跳过造数把前置压至最短 | 每条独立用例新开 Tab 后仍需执行约 0.5–1 秒的菜单点击导航 |
| `extra_roles` 多账号串行执行吞吐受限 | 大量跨账号权限用例被集中到 `workers = 1` 串行批次 | 仅将声明 `extra_roles` 的少数隔离用例串行化，不拖累普通单角色批量并行用例 | 若大量跨账号用例串行排队，需依赖 `run_timeout_ms` 控制超时上限 |
| `auth_snippets` 本身凭据过期或验证码失败 | 测试账号密码变更或验证码识别连续失败 | 登录片段失败由 `executeCasesPipeline` 按账号捕获 `EnvError` 转记 `env_error` 而不崩掉整批运行、不入 `bugs.md` | 需人工更新 `accounts.yaml` 或排查测试环境登录服务 |
| AI 二次任务未检索到最新团队用例 | 本地未运行 `aitest sync` 直接基于过时本地缓存探索 | 在 `ai-tester` 启动检查强制执行 `aitest sync` 与 `aitest kb-search --include-cases` 并在 `ingestPackage` 保留内容去重兜底 | 离线纯本地无共享目录时仅能检索本机 `cases/` |

--------------------------------------------------------------------------------

## Detailed Implementation Plan

本实施计划拆分为 **3 个可独立编译与验证的渐进阶段**，每阶段结束均保持代码库可构建、可 lint 且测试通过。

### Phase 1：本地多账号完整登录态环境池与跳过登录主路径

#### 1. `./.gitignore` (Modify)

*   **Type / Scope**：Repository Ignore Configuration
*   **Proposed Changes**：新增 `.auth/` 忽略规则，防止运行端生成的本地登录态快照被提交至版本库。
*   **Rationale**：会话快照绑定本机域名与实时凭证，禁止纳入版本控制。

#### 2. `./aitest.config.example.yaml` (Modify)

*   **Type / Scope**：Example Configuration
*   **Proposed Changes**：在示例配置顶层补充 `auth_ttl_ms: 43200000`，在 `projects.crm` 下补充 `auth_snippets: { "*": "auth-login" }` 与 `login_url_pattern: "/login"`。
*   **Rationale**：提供开箱可查的多账号会话池配置示例。

#### 3. `./src/core/config.ts` (Modify)

*   **Type / Scope**：Configuration Schema & Defaults
*   **Proposed Changes**：扩展 `AitestConfig`、`RawAitestConfig`、`aitestConfigSchema`、`createDefaultConfig` 与 `resolveConfigDefaults`：新增 `auth_ttl_ms`（默认 `43200000`，AJV `integer`, `minimum: 1`）；在 `ProjectConfig` 新增可选 `auth_snippets?: Record<string, string>`（键与值均为 `string`, `minLength: 1`，值为片段名且解析时容错剥离 `#snippets/` 前缀）与 `login_url_pattern?: string`（`minLength: 1`，并校验 `/pattern/flags` 正则语法合法性），在 `resolveConfigDefaults` 完整透传这两个字段。
*   **Rationale**：保证新增配置项完成校验、默认值填充、正则合法性防护及向下传递。

#### 4. `./src/core/auth-pool.ts` (Create)

*   **Type / Scope**：Core Runtime Auth Session Pool
*   **Proposed Changes**：实现多账号完整登录态管理：
    *   `AuthSessionSnapshot`（`schema_version: 1`、`project`、`account_name`、`base_url`、`captured_at` 为 ISO-8601 UTC 字符串、`storage_state`、`session_storage: Record<string, Record<string, string>>`）与轻量类型守卫 `isValidAuthSnapshot(raw, expectedOrigin, ttlMs)`（损坏或超时视为未命中）；
    *   `AuthSnippetContext`（`{ baseUrl, account, context, page, request, captcha }`，复用 `AitestFixtures["captcha"]` 能力）；
    *   `resolveAuthSnapshotPath(rootDir, project, accountName)`：固定定位至 `<rootDir>/.auth/<project>/<account_name>.json`；
    *   `buildStorageInitScript(origins, sessionStorageMap)`：注入 `BrowserContext.addInitScript`，校验 `window.location.origin`，恢复 `localStorage` 与 `sessionStorage`，并分别为两者注入独立哨兵（`window.localStorage.__aitest_ls_hydrated` 与 `window.sessionStorage.__aitest_ss_hydrated`）防同 Tab 重载及多 Tab 覆写；
    *   `captureContextAuthSnapshot(context, meta)`：遍历已打开的 `http(s)` 来源页面抓取 `window.sessionStorage`（跳过 `about:blank` / 非 `http(s)` origin 并剔除双哨兵键）与 `context.storageState()`，调用 `writeJsonAtomic`（`src/core/yaml-io.ts`）原子落盘；
    *   `ensureAccountAuthSnapshot(opts)`：接收 `browserExecutablePath` 与 `captchaModelPath`，在缺失或过期时注册 `registerSnippetsHook({ mode: "package", packageDir: dirname(resolve(snippetsDir)) })` 并在 `try / finally` 调用 `hook.deregister()`，用 `pathToFileURL(snippetFilePath).href + "?t=" + Date.now()` 动态导入片段防 ESM 缓存陈旧，启动 Playwright 执行 `run(ctx)` 并原子写入 `.auth/`。
*   **Rationale**：独立封装登录预热与完整会话还原，不与 `@playwright/test` 业务指标耦合，且防多项目缓存串染。

#### 5. `./tests/integration/local-run.test.ts` (Modify — Phase 1 Config Parity)

*   **Type / Scope**：Type Parity Fix (Phase 1 Checkpoint)
*   **Proposed Changes**：在测试中构造 `AitestConfig` 字面量的位置补齐新增必填字段 `auth_ttl_ms: 43_200_000`。
*   **Rationale**：确保 Phase 1 Checkpoint 运行 `pnpm run lint && pnpm run build`（均含 `tsc --noEmit`）零报错通过。

#### 6. `./tests/unit/auth-pool.test.ts` (Create)

*   **Type / Scope**：Unit Tests (Phase 1 Checkpoint)
*   **Proposed Changes**：验证 `isValidAuthSnapshot`（TTL 过期、ISO UTC 时间戳、`.origin` 不匹配、损坏 JSON 视为未命中）、`buildStorageInitScript`（双哨兵防同 Tab 重载与多 Tab 覆写、跨域隔离）、`captureContextAuthSnapshot` 剔除双哨兵键与跳过 `about:blank`，以及端到端写入 `.auth/`。
*   **Rationale**：在进入运行器改造前先独立锁定 `auth-pool.ts` 契约正确性。

*   **Phase 1 Checkpoint**：执行 `pnpm run lint && pnpm run build && pnpm test` 验证配置扩展与会话池单测全绿。

---

### Phase 2：单用例切号（`authEnv`）、过期自愈重试与 AI 流式超时断言

#### 7. `./src/core/schemas.ts` (Modify)

*   **Type / Scope**：Domain Types & AJV Schemas
*   **Proposed Changes**：在 `CaseYaml` 与 `caseYamlSchema` 增加可选 `extra_roles?: string[]`（`minItems: 1`, `uniqueItems: true`）；在 `CaseExpected` 与 `caseYamlSchema` 增加可选 `timeout_ms?: number`（`integer`, `minimum: 100`, `maximum: 120000`）。
*   **Rationale**：为多角色用例分配与流式长等待提供强校验类型。

#### 8. `./src/core/hash.ts` (Modify)

*   **Type / Scope**：Assertion & Content Hashing
*   **Proposed Changes**：更新 `computeAssertHash`（在规范化 `expected` 投影中纳入可选 `timeout_ms`）与 `computeContentHash`（纳入排序后的 `extra_roles` 与 `expected[].timeout_ms`）。
*   **Rationale**：保证调整断言超时触发重新人工签认，且不把不同附加角色的用例误判为重复。

#### 9. `./src/core/accounts.ts` (Modify)

*   **Type / Scope**：Account Pool & Multi-Role Batch Scheduler
*   **Proposed Changes**：扩展 `AccountBatch`（仅新增可选 `caseAccounts?: Record<string, { primary: AccountEntry; extras: Record<string, AccountEntry> }>`，以 `Boolean(batch.caseAccounts)` 判定串行多角色批次）与 `groupCasesByAccountBatch`：对无 `extra_roles` 的普通单角色用例维持既有按 `(project, account_role)` 并行分片不变；对含 `extra_roles` 的用例按项目单独归入 `workers = 1` 串行批次，并在同项目下从本项目与 `"shared"` 账号池按轮询分配不冲突的 `primary` 与各 `extra_roles` 账号（缺失任一角色归入 `missing`）。
*   **Rationale**：在不拖累普通用例并行度的前提下消除多角色切换串号与互踢风险。

#### 10. `./src/fixtures/assert-step.ts` (Modify)

*   **Type / Scope**：Assertion Step Timeout Support
*   **Proposed Changes**：仅在异步 `runUiExpected` 更新 `buildMatcherArgs`：当 `CaseExpected.timeout_ms` 存在时，覆盖 `toBeVisible`、`toBeHidden`、`toBeAttached`、`toBeEnabled`、`toBeDisabled`、`toBeChecked`、`toBeEditable`、`toBeEmpty`、`toBeFocused`、`toBeInViewport`（`value` 为布尔或选项对象）合并为单个 `{ timeout: item.timeout_ms, ... }` 参数，并为 `toHaveJSProperty` 在第 3 参数合并 `{ timeout: item.timeout_ms }`（不动同步 `runValueExpected`）。
*   **Rationale**：确保流式长等待精准生效，不遗漏布尔与属性类存在性断言。

#### 11. `./src/fixtures/index.ts` (Modify)

*   **Type / Scope**：Playwright Test Runtime Fixtures
*   **Proposed Changes**：
    *   按 `resolveCaseYamlPath(testInfo.file)` 安全解析当前 `caseId`（无 YAML 时回退文件主干名），同步更新 `account` 夹具优先按 `AITEST_CASE_ACCOUNTS_JSON[caseId]?.primary` 解析并与 `context` 夹具保持完全一致；
    *   扩展 Playwright 托管 `{ context }` 夹具注入主账号 Cookies 与 `buildStorageInitScript` 脚本（保留原生 `trace` 与 `screenshot`）；
    *   保持 `request` 夹具不依赖 `{ context }`，启用 `.auth/` 且存在主账号快照时通过 `playwright.request.newContext({ baseURL, storageState: { cookies, origins: [] } })` 包裹 `wrapApiRequestContext` 并在结束时 `dispose()`（避免纯 API 测试拉起浏览器）；
    *   新增 `authEnv` 夹具（`useContext(role)`）：为自建辅助上下文挂载完整存储、API 请求包装、`attachNavTracker` 与 `tracing`，并在 **`authEnv` 自身 `finally` 块**对失败测试附加辅助 `trace` 与失败截图、调用 `extraTracker.dispose()` 后关闭全部辅助上下文；主 `page` `finally` 改为调用 `tracker.dispose()`，由 `{ auto: true }` `navTracker` 夹具收尾统一复用既有 `getNavigations()` / `getFailedRequests()` 合并去重并附加单份 `"aitest-navigations"` 与 `"aitest-nav-failures"`（即使用例省略 `{ page }` 参数亦完整生效）。
*   **Rationale**：在不破坏录屏、截图、`APIResponse` 防线与纯 API 测试性能的前提下，安全实现免登、秒切多账号及无 `{ page }` 用例的导航/故障收集。

#### 12. `./src/cli/commands/run.ts` (Modify)

*   **Type / Scope**：CLI Runner & Session Pre-Warming / Retry / Broken Export
*   **Proposed Changes**：
    *   在 `executeCasesPipeline` 中固定基于 `process.cwd()` 注入 `AITEST_AUTH_ROOT_DIR`，透传 `browser_executable_path` / `captcha_model_path` 预热 `.auth/`：捕获 `EnvError` 后，若属普通并发批部分账号失败则将其从 `batch.accounts` 剔除并下调 `workers`（仅清零或关联多角色账号失败时直接产出 `env_error`）；在**每批预热完毕后、调 `runPlaywrightBatch` 前**记录 `batchStartedAt`；
    *   在 `runPlaywrightBatch`（含单条超时/重登重试）检测到存在 `timeout_ms` 时解除 `120_000` 上限，将 `timeoutMs` 调整为 `Math.min(remainingMs, Math.max(120_000, sumTimeoutMs + 30_000))`；合并累加多份 `aitest-navigations` 与 `aitest-nav-failures` 附件；
    *   失败处理阶段**仅当用例匹配 `auth_snippets` 且配置了 `login_url_pattern` 时**，先于 `else if` 的 `isTimeoutFailure` 重试检查登录页重定向：对普通并发批按 `batch.accounts[(pwResult.workerIndex ?? 0) % batch.accounts.length]` 锁死该条重试的 `AITEST_CASE_ACCOUNTS_JSON`，仅删除 `mtimeMs <= batchStartedAt` 的失效快照并重登单条重试 1 次；二次仍跳登录则传 `isEnvError: true` 且 `isSnippetRuntimeError: false` 强制归为 `env_error`；并在调用 `exportBrokenCaseZip`（`L924`）时按 `snippetsContext` 解析 `meta/kb/<project>/snippets`（回退 `kb_dir`）传入 `authSnippets` 与 `authSnippetsDir`。
*   **Rationale**：堵住时间戳竞态、部分预热失败、重试账号漂移、`120_000` 超时截断与坏包登录片段缺失。

#### 13. `./tests/integration/local-run.test.ts` (Modify — Phase 2 Checkpoint)

*   **Type / Scope**：Integration Tests (Phase 2 Checkpoint)
*   **Proposed Changes**：补充 `extra_roles` 用例独立入串行批而不拖累普通并行批的 `groupCasesByAccountBatch` 测试、`computeAssertHash`/`computeContentHash` 对 `timeout_ms` 与 `extra_roles` 的哈希验证，以及 `CaseExpected.timeout_ms` 在 `toBeVisible` 上的等待验证。
*   **Rationale**：锁定 Phase 2 账号调度、哈希与超时断言回归。

*   **Phase 2 Checkpoint**：执行 `pnpm run lint && pnpm run build && pnpm test` 验证核心执行器、夹具切号与超时重试闭环全绿。

---

### Phase 3：安全打包、二次任务用例检索、AI 探索能力与全链路验证

#### 14. `./src/core/checker.ts` (Modify)

*   **Type / Scope**：Static Structural Linter
*   **Proposed Changes**：保持 `checkCase` 单文件纯静态边界，扩展 `CheckProjectOptions` 增加可选 `kbDir?: string`，并导出独立片段校验函数 `lintSnippetFile`（检查 `wait_for_timeout_forbidden`、绝对 URL 与禁用 LLM SDK）；在 `checkProjectCases`（含单用例模式检查引用片段，且干净工程不改 `--json` `CheckResult[]` 输出）与 `packCases` 中统一调用该函数。
*   **Rationale**：在保持单文件与依赖收集边界清晰的同时拦截脚本与片段违规调用。

#### 15. `./src/cli/commands/check.ts` (Modify)

*   **Type / Scope**：CLI Check Command
*   **Proposed Changes**：加载配置后向 `checkProjectCases`（含单用例检查引用片段）传入 `kbDir: resolve(rootDir, config.kb_dir)`。
*   **Rationale**：确保 `aitest check --root <dir>` 实际触发对对应目录片段的校验。

#### 16. `./src/core/packager.ts` (Modify)

*   **Type / Scope**：Packaging & Broken Export with Auth Snippets
*   **Proposed Changes**：`collectTransitiveSnippets` 与新增 `collectTransitiveSnippetsFromNames(names, snippetsDir)` 保持纯依赖收集；扩展 `PackOptions` 与 `ExportBrokenCaseOptions`（增加可选 `authSnippets?: string[]` 与 `authSnippetsDir?: string`）：
    *   `packCases` 与 `exportBrokenCaseZip`（`opts.authSnippets?.length` 非空时不因 `!existsSync(opts.snippetsDir)` 跳过）一并打包 `authSnippets` 及其传递依赖至 zip `snippets/`（缺片段时明确报错）；同时 `packCases` 将其补写进 `kb_delta/snippets/`（以显式 `kbDeltaDir` 同名文件优先，并置 `has_kb_delta: true`），确保经 `ingestPackage` 合入 `meta/kb/`；
    *   `packCases` 调用 `checker.ts` 片段校验函数检查传递片段；在路径段（`seg.toLowerCase() === ".auth"`）或源码字符串/模板字面量命中边界正则 `/(?:^|[/\\])\.auth(?:[/\\]|$)/` 时拒绝打包（不误杀 `.auth-form` CSS 选择器）。
*   **Rationale**：保障离线包、坏包与共享知识库同步流均可获得登录片段，同时杜绝误杀与 `.auth/` 泄漏。

#### 17. `./src/cli/commands/pack.ts` (Modify)

*   **Type / Scope**：CLI Packaging Command
*   **Proposed Changes**：从 `config.projects[project]?.auth_snippets` 提取去重并剥离可选 `#snippets/` 前缀的片段名列表，连同 `authSnippetsDir: join(resolve(config.kb_dir), project, "snippets")` 传入 `packCases`。
*   **Rationale**：命令行打包自动携带项目登录片段。

#### 18. `./src/core/library.ts` (Modify)

*   **Type / Scope**：Package Ingestion & Broken Export
*   **Proposed Changes**：在 `IngestDeps` 新增可选 `projectAuthSnippets?: Record<string, string[]>`，并在 `ingestPackage`（`L618`）调用 `exportBrokenCaseZip` 时传入对应项目 `authSnippets` 与 `authSnippetsDir: pkgSnippetsDir`。
*   **Rationale**：补全包入库试跑阶段导出坏包缺失登录片段的断点。

#### 19. `./src/cli/commands/poll.ts` (Modify)

*   **Type / Scope**：Intranet Polling & Scheduled Replay Command
*   **Proposed Changes**：向 `processPackageZip` -> `ingestPackage` 传入各项目的 `projectAuthSnippets` 映射；在 `queue/` 消费与 `executeFullLibraryCycle` 中按用例所属项目解析 `shared_dir/meta/kb/<project>/snippets/`（回退 `config.kb_dir`）并传给 `executeCasesPipeline` 完成预热与坏包导出。
*   **Rationale**：打通内网全库回放、队列重跑与入库试跑的登录片段解析链路。

#### 20. `./src/web/server.ts` (Modify)

*   **Type / Scope**：Dashboard HTTP Server Security Guard
*   **Proposed Changes**：在 `/artifacts/` 路由与 `serveSafeFile` 静态文件解析逻辑中统一校验路径段 `seg.toLowerCase() === ".auth"`，命中即返回 `403`。
*   **Rationale**：封堵包含大小写变体在内通过静态服务访问本机会话快照的所有入口。

#### 21. `./src/core/kb-sync.ts` (Modify)

*   **Type / Scope**：Knowledge Base Sync & Case Index Export
*   **Proposed Changes**：扩展 `SyncKbResult` 新增 `casesIndexed: number`；在 `syncSharedKbToLocal` 遍历 `<sharedDir>/meta/kb/` 与 `<sharedDir>/library/` 的并集项目，直接轻量读取 `_meta.json` 状态非 `archived` 的用例并复用 `extractSnippetImports`（`snippets-hook.ts`，不反向引用 `library.ts` 防循环依赖），生成 `<localKbDir>/<project>/cases_index.json`（`{ schema_version: 1, project, cases: [...] }`）并以 `writeJsonAtomic` 落盘。
*   **Rationale**：让本地 AI 在二次任务前无需手动翻阅共享目录即可检索团队同节点现存用例与所复用片段。

#### 22. `./src/cli/commands/sync.ts` (Modify)

*   **Type / Scope**：CLI Sync Command
*   **Proposed Changes**：输出 `SyncKbResult.casesIndexed` 同步的团队用例索引条目数提示。
*   **Rationale**：反馈共享用例索引是否就绪。

#### 23. `./src/core/kb-search.ts` (Modify)

*   **Type / Scope**：Offline Search Index for Cases & KB
*   **Proposed Changes**：扩展 `KbEntryKind` 增加 `"case"`、`KbSearchHit` 增加可选 `node`/`owner`/`co_owners`/`snippets_used`；更新 `loadKbEntries` / `searchKb` 支持第 5 参数 `{ includeCases?: boolean; casesDir?: string; nodeFilter?: string }`：启用时跳过 `kb/<project>` 缺失早退，合并本地 `cases/<project>/*.yaml`（关联 `extractSnippetImports`）与 `cases_index.json`（同 `case_id` 本地优先去重）；`nodeFilter` 仅过滤 `kind === "case"` 条目（保留公共片段/词条/组件）并在 `.slice(0, limit)` 之前执行。
*   **Rationale**：支持 AI 在第二次测试同一页面时一键精准召回“既有相似用例 + 可复用 `#snippets/`”。

#### 24. `./src/cli/commands/kb-search.ts` (Modify)

*   **Type / Scope**：CLI Knowledge Search Command
*   **Proposed Changes**：新增 `--include-cases` 与 `--node <node_id>` 参数透传至 `searchKb`（默认 `casesDir = join(dirname(resolve(config.kb_dir)), "cases")`）。
*   **Rationale**：暴露同节点用例与片段联动检索入口给 AI 与开发使用。

#### 25. `./skills/ai-tester/SKILL.md` (Modify)

*   **Type / Scope**：Agent Skill Specification
*   **Proposed Changes**：
    *   启动检查强制在探索前运行 `aitest sync` 与 `aitest kb-search <project> "<目标>" --include-cases [--node <node>]` 识别同节点已有用例与可复用片段；
    *   增加 **MCP 探索与生成能力指引**：（1）首次探索登录或新增操作时通过 `browser_network_requests` 提取真实接口路径/载荷/返回 `id`，沉淀 `#snippets/auth-*`（写存储前先 `page.goto('/')`）与 `#snippets/seed-*`（配 `test.afterEach` 接口清理）；（2）跨账号用例先后以 A/B 账号分步探索后合成为带 `extra_roles` 与 `authEnv.useContext` 的单条 `.spec.ts`；（3）AI 对话实测思考耗时后按 `Math.max(15000, observedMs * 2)`（上限 `120000`）填入 `timeout_ms`；
    *   补充内置夹具 `authEnv`、禁用 `page.waitForTimeout`、严禁 `.auth/` 入包、**同页 5 类更新决策流**（新增只增不改老用例 / UI 改版走 `selector-drift-recovery` 仅修 `action` 或片段 / 需求变更显式改 `expected` 标待人审并重签 `aitest approve` / 废弃走 `governance` / 改他人用例核对 `co_owners`），并清理过时的 `--kb <dir>` 示例参数。
*   **Rationale**：确保 AI 在真实操作页面时具备生成与安全更新全部新型用例的操作指南。

#### 26. `./skills/case-design/SKILL.md` (Modify)

*   **Type / Scope**：Agent Skill Specification
*   **Proposed Changes**：补充独立用例前置造数优先拆分 `#snippets/seed-*` 接口片段（在 `S1 action` 调用）、`extra_roles` 字段规范，以及 AI 对话 3 步确定性断言模板（`S1 action` 发提问 → `S2 assert` 配 `timeout_ms` 等思考完成且无报错 → `S3 assert` 验正文）。
*   **Rationale**：规范用例设计阶段的数据模型与步骤拆分。

#### 27. `./skills/knowledge/SKILL.md` (Modify)

*   **Type / Scope**：Agent Skill Specification
*   **Proposed Changes**：补充 `aitest kb-search --include-cases --node` 检索同节点用例用法、接口型 `auth-*` / `seed-*` 片段标准签名与 JSDoc 摘要规范（便于 `kb-search` 召回），以及更新已有共用片段随 `kb_delta/snippets/` 合入的规则。
*   **Rationale**：打通知识库片段在二次任务中的可发现性与标准契约。

#### 28. `./tests/unit/checker.test.ts` (Modify)

*   **Type / Scope**：Unit Tests
*   **Proposed Changes**：补充 `wait_for_timeout_forbidden` 测试用例（覆盖 `.spec.ts` 与 `checkProjectCases` 传入 `kbDir` 扫描 `#snippets/`）。
*   **Rationale**：验证静态检查新规则生效。

#### 29. `./tests/unit/hash.test.ts` (Modify)

*   **Type / Scope**：Unit Tests
*   **Proposed Changes**：验证 `extra_roles` 影响 `computeContentHash` 且 `timeout_ms` 影响 `computeAssertHash` 与 `computeContentHash`。
*   **Rationale**：确保哈希防篡改与去重覆盖新增字段。

#### 30. `./tests/unit/kb-search.test.ts` (Create)

*   **Type / Scope**：Unit Tests
*   **Proposed Changes**：验证 `syncSharedKbToLocal` 生成 `cases_index.json` 及 `searchKb(..., { includeCases: true, nodeFilter })` 召回同节点用例与关联 `#snippets/`。
*   **Rationale**：验证二次任务同节点用例检索精度。

#### 31. `./tests/integration/pack-and-poll.test.ts` (Modify)

*   **Type / Scope**：Integration Tests
*   **Proposed Changes**：验证 `packCases` 收集 `auth_snippets` 并同步写入 `kb_delta/snippets/`（缺片段时报错、路径/边界字面量引用 `.auth/` 时报错拒绝打包而 `.auth-form` 选择器不误杀），以及 `ingestPackage`/`poll --full` 合入 `meta/kb/<project>/snippets/` 与向 `exportBrokenCaseZip` 透传登录片段。
*   **Rationale**：验证离线登录片段传递与会话安全拦截门禁。

#### 32. `./tests/integration/auth-and-reuse.test.ts` (Create)

*   **Type / Scope**：End-to-End Integration Tests
*   **Proposed Changes**：基于本地测试 HTTP 服务验证 5 个端到端场景：（1）首次执行调 `auth_snippets`（含 `page.goto('/')` 写入 `sessionStorage`）生成 `.auth/`，后续用例直接跳过登录且 `page.reload()` 不覆写；（2）单用例内通过 `authEnv.useContext("auditor")` 秒切账号验证跨用户权限隔离、`APIResponse` `WeakSet` 校验及合并去重 `aitest-navigations`；（3）编辑用例在 `S1` 调接口 `#snippets/seed-item` 跳过 UI 新增独立跑通并清理；（4）模拟会话失效跳回 `/login` 触发 `run.ts` 优先于超时重试清除快照重登单次通过，及二次仍失败强制归 `env_error`；（5）AI 流式接口配合 `timeout_ms` 在 `toBeVisible` 上超越默认 `5000ms` 完成两段 `assertStep` 验证。
*   **Rationale**：端到端验证全部核心用户旅程与边界恢复。

#### 33. `./docs/designs/SITEMAP.md` (Modify)

*   **Type / Scope**：Design Index Documentation
*   **Proposed Changes**：实施完成后在设计文档目录登记本方案的链接、日期、作者与涉及组件摘要。
*   **Rationale**：维持设计文档索引同步。

#### 34. `./src/core/README.md` (Modify)

*   **Type / Scope**：Engineering Documentation
*   **Proposed Changes**：补充 `auth-pool.ts` 导出契约与 `config.ts`、`schemas.ts`、`hash.ts`、`accounts.ts`、`checker.ts`、`packager.ts`、`kb-sync.ts`、`kb-search.ts` 的扩展说明。
*   **Rationale**：保持核心目录契约文档同步。

#### 35. `./src/fixtures/README.md` (Modify)

*   **Type / Scope**：Engineering Documentation
*   **Proposed Changes**：登记 `authEnv` 夹具、托管 `{ context }` / `request` `.auth/` 注入、`nav-tracker.ts` `getRecords()` 与 `assert-step.ts` `timeout_ms` 合并契约。
*   **Rationale**：保持夹具目录契约文档同步。

#### 36. `./src/cli/commands/README.md` (Modify)

*   **Type / Scope**：Engineering Documentation
*   **Proposed Changes**：补充 `run.ts` 会话预热与 `login_url_pattern` 重试、`check.ts`/`pack.ts`/`poll.ts`/`sync.ts`/`kb-search.ts` 的扩展参数契约。
*   **Rationale**：保持命令目录契约文档同步。

*   **Phase 3 Checkpoint**：执行全量 `pnpm run lint && pnpm run build && pnpm test` 以及断网 `aitest doctor`，验证所有阶段全部收口通过。

### Verification Plan

*   **Compilation / Build**：执行 `pnpm run build`（即 `tsc --noEmit && tsdown`），确保全量 TypeScript 类型检查与 6 个构建入口打包零报错。
*   **Static Analysis & Linting**：执行 `pnpm run lint`（即 `oxlint && tsc --noEmit`），保证零 lint 错误。
*   **Unit Tests**：执行 `pnpm test` 下的单元测试（含新增 `auth-pool.test.ts`、`kb-search.test.ts` 与更新后的 `checker.test.ts`、`hash.test.ts`），验证 `.auth/` 校验、`sessionStorage` 水合哨兵、AST 新规则、哈希联动及同节点用例检索。
*   **E2E / Integration**：执行 `pnpm test` 下的集成测试（含新增 `auth-and-reuse.test.ts` 与更新后的 `local-run.test.ts`、`pack-and-poll.test.ts`），端到端验证 `.auth/` 免登、秒切 `authEnv.useContext`、接口造数独立跑通、登录失效单次自愈重试、`.auth/` 打包拒绝与 `403` 防护及 AI 流式长断言。
*   **Test Coverage Requirement**：执行 `node --test --experimental-test-coverage` 校验新增与修改的核心逻辑模块（`auth-pool.ts`、`accounts.ts`、`checker.ts` 新规则、`fixtures/index.ts` `authEnv`、`run.ts` 过期重试、`kb-search.ts` 用例检索）核心分支覆盖率 >= 85%。
*   **Offline Self-Check**：在断网环境执行 `aitest doctor`，确保离线分发包基础运行时与 `#snippets/` 隔离钩子通过自检。

--------------------------------------------------------------------------------

*Drafted with EGM*
