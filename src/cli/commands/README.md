# src/cli/commands

## Overview

`src/cli/commands` 实现 `aitest` CLI 的子命令处理器及 Playwright 分批执行与轮询调度管线，作为命令行与核心领域层之间的编排适配层。

## Interface

- [`context`](./context.ts) 按项目和字节预算读取一页需求。用返回的 next 继续，需求变化后须重新核对。

- [`approve.ts:runApproveCommand`](./approve.ts)：交互式 TTY 审阅 `expected` 与 `kind: assert` 代码块差异并写入 `approvals/<project>/<case_id>.json`。
- [`check.ts:runCheckCommand`](./check.ts)：对单条或全量用例执行 YAML / AST 与可选审批哈希校验，输出终端报告或 JSON。
- [`doctor.ts:runDoctorCommand`](./doctor.ts)：执行断网环境自检（Node 版本、Chromium 及 Linux `ldd` 缺库检测、`onnxruntime-node`、并发 `#snippets` 隔离夹具）。
- [`graph.ts:runGraphCommand`](./graph.ts)、[`graph.ts:resolveConfiguredPaths`](./graph.ts)、[`graph.ts:loadFullSummariesFromDir`](./graph.ts)、[`graph.ts:loadNodesRegistry`](./graph.ts)：从 `library/` 与历史 `full` `summary.json` 重建 `graph.json`。
- [`kb-search.ts:runKbSearchCommand`](./kb-search.ts)：调用本地全内存知识库检索并输出 JSON 命中列表。
- [`pack.ts:runPackCommand`](./pack.ts)：校验并打包项目自动化用例、传递 `#snippets/` 与可选 `kb_delta/` 为 `<submitter>_<ts>.zip`。
- [`poll.ts:runPollCommand`](./poll.ts)（含重导出 `createDefaultConfig`）：单轮轮询入口，支持崩溃恢复、收包试跑入库、消费 `queue/` 与 `--full` 定时全库回放及 `graph.json` 刷新。
- [`run.ts:runRunCommand`](./run.ts)、[`run.ts:discoverCasesFromDir`](./run.ts)、[`run.ts:executeCasesPipeline`](./run.ts)、[`run.ts:DiscoveredCase`](./run.ts)、[`run.ts:ExecutePipelineOptions`](./run.ts)、[`run.ts:ExecutePipelineResult`](./run.ts)：发现本地目录或 zip 包用例并按账号分批驱动 Playwright 执行与产出生成。
- [`plan`](./plan.ts) 为指定项目或需求生成测试计划草稿。
- [`save`](./save.ts) 检查草稿并按项目和节点保存用例。
- [`serve`](./serve.ts) 启动工作台，支持浏览器设置、本地回放与共享队列。
- [`sync.ts:runSyncCommand`](./sync.ts)：将共享目录 `meta/kb/` 与 `meta/nodes.yaml` 只读拉取到本地缓存。

## Invariants

- [`approve.ts:runApproveCommand`](./approve.ts) 强制要求 `process.stdin.isTTY && process.stdout.isTTY` 且键入精确 `'yes'`，拒绝批准 `automation: 'manual'` 用例，写入前须通过 `checkCase`。
- [`check.ts:runCheckCommand`](./check.ts) 开启 `--require-approval` 时缺失审批或 `assert_hash` 不一致必判失败；无用例可查返回退出码 `1`。
- [`doctor.ts:runDoctorCommand`](./doctor.ts) Linux 下 Chromium 存在 `ldd` `'not found'` 缺库必判失败；`--require-model` 下缺少 `captcha_model_path` 必判失败。
- [`graph.ts:loadFullSummariesFromDir`](./graph.ts) 仅采集 full、scheduled、completed 的有效 `summary.json`；`nodes.yaml` 读取支持 `.bak` 回退。
- [`pack.ts:runPackCommand`](./pack.ts) 跳过 `automation: 'manual'` 用例并打印跳过数量，要求所有自动化用例已通过 `checkCase` 与审批校验。
- [`poll.ts:runPollCommand`](./poll.ts) 必须配置 `shared_dir`；通过 `acquirePollLock(lockPath, run_timeout_ms * 2)` 互斥，锁被存活进程占用时普通模式退出 `0`、`--full` 模式改为向 `queue/` 原子投递定时全库任务；`processing/` 崩溃恢复累计超过 `2` 次记为 `interrupted`。
- [`run.ts:executeCasesPipeline`](./run.ts) 按 `(project, account_role)` 分批，缺账号或 `base_url` 时标记为 `env_error` 而不阻断其它批次；配置登录片段且导航命中 `login_url_pattern` 时优先重登，否则超时触发单条重试，两条路径均锁定原账号；`afterEach` 清理失败不覆盖主体失败归类；存在 `suspected_bug` 返回退出码 `2`，其余失败或 `aborted` 返回 `1`，全通过返回 `0`。
- [`serve.ts:runServeCommand`](./serve.ts) 本地重跑通过 ReplayQueue 调用 executeCasesPipeline，固定 rerun/manual。
- [`sync.ts:runSyncCommand`](./sync.ts) 未配置 `shared_dir` 时按纯本地模式返回 `0`；配置后若共享目录不可达返回 `1`。

## 会话池与知识检索

- `run` 按角色预热后记录批次起点，从并发批移除预热失败账号。多角色用例单独串行，缺少所需会话的用例记为 `env_error`。失效重试仅刷新批次开始前的快照，重新跳回登录页时记为环境错误。长 UI 断言的预算还受整次运行剩余时间约束。
- `check --root <dir>` 同时检查当前用例引用的传递片段。`pack` 将项目登录片段及依赖放入运行包与知识增量。`poll` 试跑使用包内片段，队列和全库回放使用 `meta/kb/<project>/snippets/`，缺目录时使用本地项目知识库。
- `sync` 写入团队用例索引并报告 `casesIndexed`。`kb-search <project> "<关键词>" --include-cases --node <node_id>` 同时返回本地和团队用例，以及项目内的公共词条、组件和片段。

## Side Effects

- [`approve.ts:runApproveCommand`](./approve.ts)：原子写入 `approvals/<project>/<case_id>.json`（保留 `.bak`）。
- [`doctor.ts:runDoctorCommand`](./doctor.ts)：在系统临时目录创建夹具与 `node_modules` 符号链接、监听 `127.0.0.1` 临时 HTTP 服务、拉起 Playwright 子进程并在 `finally` 清理，可能设置 `PLAYWRIGHT_BROWSERS_PATH`。
- [`graph.ts:runGraphCommand`](./graph.ts)：原子写入 `graph.json`（保留 `.bak`）。
- [`pack.ts:runPackCommand`](./pack.ts)：在目标输出目录原子生成 `<submitter>_<ts>.zip`。
- [`poll.ts:runPollCommand`](./poll.ts)：读写 `poll.lock`，移动/清理 `incoming/`、`processing/`、`queue/`、`done/`，更新 `library/`、`_meta.json`、`meta/kb/`、`receipt.json`、`runs/` 与 `graph.json`，并清理超出 `retention_full_runs` 的旧全库 `artifacts/`。
- [`run.ts:executeCasesPipeline`](./run.ts)：创建临时 Playwright 运行目录与子进程，向 `outDir` 写入 `summary.json`、`report.md`、`bugs.md`、`cases_<run_id>.xlsx`、复制 `artifacts/`、按需导出 `broken/<project>/<owner>/<case_id>.zip` 及在 `ai.enabled` 时写入 `ai-diagnose.json`。
- [`serve.ts:runServeCommand`](./serve.ts)：启动 `node:http` 监听并注册 `SIGINT`/`SIGTERM` 信号处理器。
- [`sync.ts:runSyncCommand`](./sync.ts)：写入本地 `kb_dir` 与 `nodes.yaml` 副本（保留 `.bak`）。

## Verification

- Run: `pnpm test`
