# dsh-ai-tester

## Overview

`dsh-ai-tester` 是 AI Tester 面向 DeepSeek Harness（DSH）宿主环境的薄壳插件（thin plugin wrapper），负责校验宿主版本、加载 AI Tester 配置、向宿主注册技能目录与可选 WebView/命令入口，并在受限预算下编排 DSH Hive 探索任务（[package.json:name](package.json#L1-L19), [index.ts:registerPlugin](index.ts#L75-L144), [hive.ts:runHiveExploration](hive.ts#L58-L157)）。

工作台顶部「无头模式」默认关闭。对话探索通过插件启动器读取当前项目的 `aitest.config.yaml`，每个新会话与本机回放遵循同一设置。

## Interface

- **包入口与导出**（[package.json:exports](package.json#L6-L18)）：
  - `.` -> `./index.ts`（[package.json:main](package.json#L7-L9)）
  - `./hive` -> `./hive.ts`（[package.json:exports](package.json#L8-L11)）
  - 运行时约束：`node >=26.13.1`、`pnpm 11.28.5`、`dsh.requiredVersion = "0.1.0"`（[package.json:engines](package.json#L12-L18)）。
- **DSH Cordis 组合包入口**（[index.ts:name](index.ts), [index.ts:inject](index.ts), [index.ts:apply](index.ts)）：
  - `name = "ai-tester"`、`inject = ["skills"]`：供根目录 [../../cordis.patch.yml](../../cordis.patch.yml) 由 DSH Loader 加载。
  - `apply(ctx: CordisContext): Promise<void>`：向宿主 `ctx.skills.registerProvider(...)` 注册全部 12 个 `skills/<name>/SKILL.md`（支持 `dist/` 与 `src/` 双路径解析）。
- **插件编程式注册入口**（[index.ts:EXPECTED_DSH_VERSION](index.ts), [index.ts:registerPlugin](index.ts)）：
  - `EXPECTED_DSH_VERSION`：常量 `"0.1.0"`（[index.ts:EXPECTED_DSH_VERSION](index.ts#L13)）。
  - `registerPlugin(hostCtx: DshHostContext, pluginConfig?: DshPluginConfig): RegisteredDshPlugin`（[index.ts:registerPlugin](index.ts#L75-L78)）。
  - 输入与宿主契约类型：`DshPluginConfig`、`DshSkillsRegistry`、`DshWebViewDescriptor`、`DshUiHost`、`DshHostContext`、`RegisteredDshPlugin`（[index.ts:DshPluginConfig](index.ts#L15-L56)）。
  - 注册返回对象 `RegisteredDshPlugin` 暴露 `name`（`"dsh-ai-tester"`）、`version`（`"0.1.0"`）、`dshVersion`、`skillsDir`、`serveUrl` 与 `runHiveExplore(project, targetUrl, goal, tasks)`（[index.ts:RegisteredDshPlugin](index.ts#L44-L56), [index.ts:registerPlugin](index.ts#L136-L143)）。
- **Hive 探索编排入口**（[hive.ts:runHiveExploration](hive.ts#L58-L157)）：
  - `runHiveExploration(options: HiveExploreOptions): Promise<HiveExploreResult>`（[hive.ts:runHiveExploration](hive.ts#L58)）。
  - 协议类型：`HiveTaskSpec`（`role`: `"explorer" | "designer" | "locator"`）、`HiveAgentOutcome`（`status`: `"completed" | "skipped" | "failed"`）、`HiveAgentDispatchInput`、`HiveAgentDispatchOutput`、`HiveHostBridge`、`HiveExploreOptions`、`HiveExploreResult`（`status`: `"completed" | "token_limit_reached" | "duration_limit_reached"`）（[hive.ts:HiveTaskSpec](hive.ts#L3-L52)）。

## Invariants

- **宿主 DSH 版本精确匹配**：`registerPlugin` 校验 `hostCtx.dshVersion` 必须存在且严格等于 `pluginConfig.expectedDshVersion ?? EXPECTED_DSH_VERSION`（默认 `"0.1.0"`，对应 [package.json:dsh.requiredVersion](package.json#L16-L18)）；不匹配时直接抛出 `Error`，提示禁用插件并改用 `skills/`（[index.ts:registerPlugin](index.ts#L79-L85)）。
- **技能目录必须存在**：`skillsDir` 取 `path.resolve(pluginConfig.skillsDir ?? resolveDefaultSkillsDir())`，默认解析至 `../../skills`；若 `existsSync(skillsDir)` 为假则抛出 `Error`（[index.ts:resolveDefaultSkillsDir](index.ts#L58-L61), [index.ts:registerPlugin](index.ts#L88-L91)）。
- **配置加载回退规则**：`loadPluginAitestConfig` 默认检查 `./aitest.config.yaml`（或 `pluginConfig.configPath`），文件存在时调用 `loadConfig`，不存在时回退为 `createDefaultConfig()`（[index.ts:loadPluginAitestConfig](index.ts#L63-L69), [../../src/core/config.ts:createDefaultConfig](../../src/core/config.ts#L52-L87)）。
- **通配监听地址重写**：未提供 `pluginConfig.serveUrl` 时，若 `aitestConfig.serve.host === "0.0.0.0"` 则将其重写为 `"127.0.0.1"` 再拼接 `http://${serveHost}:${aitestConfig.serve.port}`（[index.ts:registerPlugin](index.ts#L95-L96)）。
- **Hive 桥接按需强制校验**：调用 `RegisteredDshPlugin.runHiveExplore`（或同名宿主命令）时，若 `hostCtx.hive` 未提供则抛出 `Error`（[index.ts:registerPlugin](index.ts#L112-L114)）。
- **Token 与时长硬上限（按任务顺序串行执行）**：
  - 每次派发前检查 `remainingMs = dshConfig.max_duration_ms - (Date.now() - startedAt)`，若 `<= 0` 则置 `stopReason = "duration_limit_reached"` 并将该任务记为 `skipped`（[hive.ts:runHiveExploration](hive.ts#L69-L82)）。
  - 每次派发前检查 `remainingTokens = dshConfig.max_tokens_per_explore - tokensUsed`，若 `<= 0` 则置 `stopReason = "token_limit_reached"` 并将该任务记为 `skipped`（[hive.ts:runHiveExploration](hive.ts#L84-L96)）。
  - 单个任务完成后按 `Math.max(0, Math.floor(result.tokensUsed))` 累加消耗；若 `tokensUsed >= maxTokens` 标记 `"token_limit_reached"`，否则若总耗时 `>= maxDurationMs` 标记 `"duration_limit_reached"`（[hive.ts:runHiveExploration](hive.ts#L112-L128)）。
  - 注意：`HiveExploreOptions` 声明了 `targetUrl` 与 `goal`，但 `runHiveExploration` 仅解构并使用 `project`、`tasks`、`dshConfig`、`bridge`，未将 `targetUrl` 与 `goal` 透传给 `bridge.runAgent`（[hive.ts:HiveExploreOptions](hive.ts#L35-L42), [hive.ts:runHiveExploration](hive.ts#L58-L59), [hive.ts:runHiveExploration](hive.ts#L105-L110)）。

## Side Effects

- **读取本地配置文件**：`loadPluginAitestConfig` 通过 `existsSync` 检查并调用 `loadConfig` 读取 YAML 配置文件（[index.ts:loadPluginAitestConfig](index.ts#L63-L69)）。
- **向 DSH 宿主注册技能目录**：调用 `hostCtx.skills.registerDirectory(skillsDir)`（[index.ts:registerPlugin](index.ts#L93)）。
- **可选注册宿主 WebView**：当 `hostCtx.ui` 存在时，调用 `hostCtx.ui.registerWebView({ id: "ai-tester-dashboard", title: "AI Tester", url: serveUrl })`（[index.ts:registerPlugin](index.ts#L98-L104)）。
- **可选注册宿主命令**：当 `hostCtx.registerCommand` 存在时，注册命令 `"ai-tester.hive-explore"`，并将参数 `project`、`targetUrl`、`goal` 转为字符串、`tasks`（非数组时退化为空数组 `[]`）后委托给 `runHiveExplore`（[index.ts:registerPlugin](index.ts#L126-L134)）。
- **调度宿主 Hive Agent 并管理超时定时器**：`runHiveExploration` 为每个待执行任务创建 `AbortController` 与 `setTimeout`（延迟 `remainingMs` 后触发 `controller.abort`），调用异步宿主桥接 `bridge.runAgent`，在 `finally` 中通过 `clearTimeout` 清理定时器，并在任务异常或中止时将结果记录为 `status: "failed"`（不向上抛出任务级异常）（[hive.ts:runHiveExploration](hive.ts#L98-L145)）。

## Verification

- Run: `pnpm test`

## 工作台

Cordis 的 apply 在提供 ui.registerWebView 的宿主内注册本地动态端口的测试工作台，宿主支持 dispose 时关闭服务。程序接口 registerPlugin 的 serveUrl 用于连接已运行的工作台。插件从项目加载 12 个技能，另按锁定的 Playwright 版本提供上游 CLI 技能。
