# src/core

## Overview

`src/core` 封装 AI Tester 的全部确定性领域内核：配置与 Schema 校验、容错原子 YAML/JSON I/O、断言与去重哈希、浅层 AST 检查、6 级失败归类、账号分批、模块解析钩子、打包入库治理、队列锁、全内存中文知识库检索、业务图重建、可选 AI 诊断以及报告与 Excel 生成。

## Interface

- [`accounts.ts`](./accounts.ts)：`loadAccounts`、`groupCasesByAccountBatch`、`AccountEntry`、`AccountBatchResult` — 读取账号切片并按 `(project, account_role)` 分批计算 worker 数。
- [`ai-diagnose.ts`](./ai-diagnose.ts)：`diagnoseBrokenByNode`、`DiagnoseResult`、`BrokenCaseDiagnoseInput` — 按节点批量诊断 `locator_drift` 用例并预过滤补丁。
- [`checker.ts`](./checker.ts)：`checkCase`、`checkProjectCases`、`CheckResult`、`CheckViolation` — 单条或项目级 YAML 与 `.spec.ts` 浅层 AST 校验。
- [`classifier.ts`](./classifier.ts)：`classifyFailure`、`isTimeoutFailure`、`ClassifiedResult` — 按 6 级优先级规则归类失败与识别超时。
- [`config.ts`](./config.ts)：`loadConfig`、`createDefaultConfig`、`resolveConfigDefaults`、`AitestConfig`、`aitestConfigSchema` — 加载、校验并填充 `aitest.config.yaml` 默认值。
- [`excel.ts`](./excel.ts)：`writeCasesExcel` — 生成只读 `cases_<run_id>.xlsx`（含 `Cases` 15 列与 `Meta` 工作表）。
- [`graph-builder.ts`](./graph-builder.ts)：`buildBusinessGraph`、`normalizeRouteUrl`、`matchNodeRoute` — 路由归一化与基于历史 `full` 摘要重建 `graph.json`。
- [`hash.ts`](./hash.ts)：`computeAssertHash`、`computeContentHash`、`extractAssertStepBlocks`、`normalizeScript` — 计算断言哈希与去重内容哈希。
- [`kb-search.ts`](./kb-search.ts)：`searchKb`、`loadKbEntries`、`KbSearchHit` — 全内存加载词条/组件/片段并基于 MiniSearch + `Intl.Segmenter` 检索。
- [`kb-sync.ts`](./kb-sync.ts)：`syncSharedKbToLocal`、`mergeKbDelta`、`SyncKbResult`、`MergeKbDeltaResult` — 只读拉取共享知识库与单点合入 `kb_delta/`。
- [`library.ts`](./library.ts)：`loadActiveLibraryCases`、`ingestPackage`、`LibraryCaseRecord`、`IngestDeps` — 扫描活跃用例库并执行 4 步收包试跑门禁与回执输出。
- [`overrides.ts`](./overrides.ts)：`computeDefectCycles`、`mergeOverrides`、`DefectCycleRecord`、`ResolvedDefectMeta` — 计算连续失败周期并合并人工改判。
- [`packager.ts`](./packager.ts)：`packCases`、`unpackPackage`、`exportBrokenCaseZip`、`collectTransitiveSnippets`、`getInstalledPlaywrightVersion` — 收集传递片段并打包/解包/导出单用例坏包。
- [`queue.ts`](./queue.ts)：`acquirePollLock`、`releasePollLock`、`enqueueTask`、`claimNextQueueTasks`、`completeQueueTask`、`recoverProcessing`、`clearProcessingRetryState` — 管理 `poll.lock`、`queue/` 任务队列与 `processing/` 崩溃恢复。
- [`reporter.ts`](./reporter.ts)：`writeRunArtifacts`、`CleanupWarning`、`WrittenRunArtifacts` — 校验并写出 `summary.json`、`report.md` 与 `bugs.md`。
- [`schemas.ts`](./schemas.ts)：`assertValid`、`formatAjvErrors` 及全部 Ajv 校验器（`validateCaseYaml`、`validateManifestJson`、`validateApprovalJson`、`validateNodesYaml`、`validateOverridesYaml`、`validateGovernanceYaml`、`validateQueueJson`、`validateSummaryJson`、`validateReceiptJson`、`validateGraphJson`）。
- [`snippets-hook.ts`](./snippets-hook.ts)：`registerSnippetsHook`、`resolveSnippetSpecifier`、`extractSnippetImports`、`buildSnippetsHookEnv`、`readSnippetsContextFromEnv` — 按导入方与运行模式隔离解析 `#snippets/<name>`。
- [`yaml-io.ts`](./yaml-io.ts)：`readYamlWithFallback`、`writeAtomicWithBak`、`writeYamlAtomicWithBak`、`readJson`、`readJsonWithFallback`、`writeJsonAtomic` — 提供 `.bak` 回退读取与 `.tmp` 原子写入。

## Invariants

- [`checker.ts:checkCase`](./checker.ts)：禁止大模型 SDK 导入、禁止 `http(s)://` 绝对路径、禁止 `test.step` 外声明 `let`/`var`、禁止 `kind: assert` 外调用 `expect`/`assertStep`、禁止脚本字面量预期值、禁止 `action` 步骤返回定位器，且要求步骤编号与顺序与 YAML 严格一致。
- [`hash.ts:computeAssertHash`](./hash.ts)：仅对规范化 `steps[].{no, kind}`、`expected` 与 `kind: assert` 代码块计算 SHA-256，修改 `kind: action` 不改变断言哈希；[`hash.ts:computeContentHash`](./hash.ts) 排除 `id`/`owner`/`title`/`requirement`/`priority`/`status` 并纳入传递 `#snippets/`。
- [`classifier.ts:classifyFailure`](./classifier.ts)：严格遵守 6 级优先级，`bodyPassed === true && afterEachError` 归为 `env_error` 而不覆写测试主体失败，仅 `suspected_bug` 的 `in_bugs_md` 为 `true`。
- [`library.ts:ingestPackage`](./library.ts)：依次校验 Playwright 主次版本、审批白名单与 `assert_hash`、`governance` 归档/移交与 `owner`/`co_owners` 权限（`co_owner` 不可篡改原 `owner`）、同 `(project, node)` 跨 `case_id` 内容去重、以及试跑仅因 `locator_drift` 拒收并导出坏包；至少 1 条用例入库才合入 `kb_delta/`。
- [`ai-diagnose.ts:diagnoseBrokenByNode`](./ai-diagnose.ts)：默认关闭（`ai.enabled = false`）；启用时硬受 `max_cases_per_run` 与 `max_tokens_per_run` 限制，且所有补丁须通过 `checkCase` 并保持 `assertHash` 不变。
- [`graph-builder.ts:buildBusinessGraph`](./graph-builder.ts)：节点覆盖率分母仅计 `nodes.yaml` 已注册节点；路由匹配优先 `<project>.*` 再回退 `shared.*`，未命中路由记入 `candidate_nodes`；忽略自环边与 `excluded_edges`。
- [`overrides.ts:computeDefectCycles`](./overrides.ts)：用例通过即关闭活跃缺陷周期，后续回归生成新 `cycle_start_run_id` 从而不继承旧周期人工改判；[`overrides.ts:mergeOverrides`](./overrides.ts) 需求改判按 `(case_id, assert_hash)` 生效。
- [`accounts.ts:groupCasesByAccountBatch`](./accounts.ts)：跳过 `manual` 用例并优先匹配项目专用与 `shared` 账号，`batches[].workers === 匹配账号数`。
- [`snippets-hook.ts:resolveSnippetSpecifier`](./snippets-hook.ts)：拒绝 `'..'` 与绝对路径，按 `local`/`package`/`library` 上下文及导入方路径隔离解析 `#snippets/<name>`。
- [`kb-search.ts:searchKb`](./kb-search.ts)：纯内存建索引，不创建或访问共享盘 SQLite 文件；词条解析支持 `.bak` 回退。
- [`queue.ts:acquirePollLock`](./queue.ts)：使用排他标志 `'wx'` 创建锁文件，仅在同机 PID 死亡或超出 `staleMs` 时清理残留锁。
- [`yaml-io.ts:readYamlWithFallback`](./yaml-io.ts)：主文件读取或解析失败时若存在 `.bak` 则告警并回退；[`yaml-io.ts:writeAtomicWithBak`](./yaml-io.ts) 先写 `.tmp` 并备份 `.bak` 后原子 `rename`。

## Side Effects

- [`yaml-io.ts`](./yaml-io.ts)：执行本地磁盘 `.tmp`/`.bak` 原子写操作。
- [`excel.ts`](./excel.ts) 与 [`reporter.ts`](./reporter.ts)：生成并原子写入 `cases_<run_id>.xlsx`、`summary.json`、`report.md` 与 `bugs.md`。
- [`packager.ts`](./packager.ts)：读写 zip 压缩包及解压目标目录。
- [`library.ts`](./library.ts) 与 [`kb-sync.ts`](./kb-sync.ts)：读写 `library/`、`_meta.json`、`kb/`、`nodes.yaml`、`meta/kb/`、`broken/*.zip` 与 `receipt.json`。
- [`queue.ts`](./queue.ts)：读写与移动 `poll.lock`、`queue/`、`.processing/`、`done/` 及 `.retry.json`。
- [`ai-diagnose.ts`](./ai-diagnose.ts)：在 `ai.enabled` 且有可用配置时通过 `fetchFn` 请求 OpenAI 兼容 `/chat/completions` 接口。
- [`snippets-hook.ts`](./snippets-hook.ts)：向 `node:module` 注册同步 `resolve` 钩子；当进程环境变量 `AITEST_SNIPPETS_MODE` 为 `local`/`package`/`library` 时导入模块即自动注册。

## Verification

- Run: `pnpm test`
