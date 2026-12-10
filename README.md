# tansuo

AI 测试员（AI Tester）工程与设计方案仓库。

## 文档索引

*   [AI 测试员（AI Tester）设计文档](docs/designs/ai-tester.md)
*   [AI 测试员概念简报](docs/designs/concepts_brief.md)
*   [设计文档目录](docs/designs/SITEMAP.md)

## System Overview

`tansuo` 实现 AI 测试员（AI Tester）的本地与内网闭环系统：研发/测试/产品在本地借助 9 项技能驱动 Playwright MCP 与 `aitest` CLI 完成用例生成、确定性执行、三产物输出（Excel/`report.md`/`bugs.md`）及人工终端确认；确认后的用例连同传递 `#snippets/` 与可选知识库增量 `kb_delta/` 打包投递至共享目录，由无外网内网执行端 `aitest poll` 经 4 步门禁入库与定时全库回放，并通过同一套 `aitest serve` 质量看板展示只读指标与业务拓扑图（详情见 [ai-tester.md](docs/designs/ai-tester.md)）。

## Local Interface & Invariants

*   [`tsdown.config.ts`](./tsdown.config.ts#L1-L34)：构建清单配置，定义 6 个 ESM 构建入口（`cli/index`、`core/snippets-hook`、`fixtures/index`、`web/server`、`plugins/dsh-ai-tester/index`、`plugins/dsh-ai-tester/hive`），输出至 `dist`（`platform: "node"`、`target: "node24"`、`dts: false`）。
*   [`cordis.patch.yml`](./cordis.patch.yml) 与 [`package.json`](./package.json)：声明 DSH 组合包清单（`dsh.bundle.patch: "./cordis.patch.yml"`、`engines.dsh: ">=0.1.0-0 <1.0.0"`、`main`/`exports` 指向编译后的 `dist/plugins/dsh-ai-tester/index.js`）。
*   **Invariants**：运行时原生/重型依赖（`@playwright/test`、`playwright`、`playwright-core`、`onnxruntime-node`、`exceljs`、`yaml`、`minisearch`、`adm-zip`、`ajv`、`typescript`）全部配置在 `deps.neverBundle` 中，不内联打入 `dist/` chunk。
*   **Side Effects**：执行 `tsdown` 构建时因 `clean: true` 会清空并重建 `dist/` 目录。

## Subdirectories & System Boundaries

*   [src](./src/README.md) — TypeScript 源码根目录，包含 `cli`（命令行入口与 10 个子命令）、`core`（领域模型、校验、队列、知识库与业务图内核）、`fixtures`（`assertStep`/`WeakSet`/`onnxruntime-node`/`nav-tracker`）与 `web`（`node:http` 看板与只读 API）。
*   [plugins](./plugins/README.md) — 外部宿主插件适配层，包含锁定精确宿主版本的 DeepSeek Harness（DSH）薄壳插件 `dsh-ai-tester`。
*   [scripts](./scripts/README.md) — 离线分发包组装脚本（`build-bundle.mjs`）与 `doctor` 自检夹具目录（`doctor-fixture`）。
*   [skills](./skills/README.md) — 9 项扁平化技能包目录（含 2 个带代码技能包契约与 7 个纯 Markdown 规范 `SKILL.md`）。

## Global Invariants

*   **单向真源与断言防线**：测试用例唯一真源为 `cases/<project>/<case_id>.yaml`；预期值仅存于 YAML，[`src/core/checker.ts`](./src/core/checker.ts) 与 [`src/fixtures/assert-step.ts`](./src/fixtures/assert-step.ts) 联合禁止字面量断言与伪造 `APIResponse`，且人工确认 `aitest approve` 强制交互式 TTY。
*   **回放零模型与离线可打包**：确定性回放与内网轮询路径禁止导入/调用任何大模型 SDK（本地离线 ONNX 验证码识别除外）；`tsdown` 产物配合 `scripts/build-bundle.mjs` 组装平台离线包。
*   **单点写入与 `.bak` 容错**：共享目录严禁使用 SQLite；知识库、治理、改判与节点注册均以纯文本文件 + `.tmp`/`.bak` 原子机制维护，并由 `aitest poll` 持 `poll.lock` 单点合入。
*   **全库指标隔离**：看板首屏核心 KPI 与缺陷周期仅统计 `run_type === 'full' && trigger === 'scheduled' && run_status === 'completed'` 批次；手工重跑单独展示。

## Global Side Effects

*   **本地与共享目录读写**：CLI 命令与 `core` 模块在配置目录下读写 `cases/`、`approvals/`、`kb/`、`out/` 及共享目录下的 `incoming/`、`processing/`、`queue/`、`done/`、`library/`、`meta/`、`results/` 与 `poll.lock`。
*   **子进程、网络与硬件/系统边界**：`run`/`poll`/`doctor` 拉起 Playwright 子进程并监听临时本地端口；`serve` 启动 `node:http` 看板监听；仅当 `ai.enabled = true` 时 `ai-diagnose.ts` 向配置的 OpenAI 兼容端点发起受限诊断请求；DSH 插件向宿主注册技能目录、可选 WebView 与 Hive 探索桥接。

## System Verification

*   Run: `pnpm run lint`
*   Run: `pnpm run build`
*   Run: `pnpm test`
