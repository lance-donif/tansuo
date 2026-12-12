# src

## Overview

`src` 是 AI Tester 的 TypeScript 源码根目录，采用 Node 原生 Type Stripping 兼容的可擦除 TS 语法，按职责划分为命令行入口、确定性领域内核、Playwright 运行时夹具与质量看板 Web 四个子域。

## Subdirectories & Boundaries

- [cli](./cli/README.md)：CLI 主入口（`runCli`）与 13 个子命令编排接口；依赖 `core` 与 `web`。
- [core](./core/README.md)：Schema、AST 校验、哈希、6 级失败归类、打包入库、队列锁、业务图、全内存知识库检索与报告/Excel 生成内核。
- [fixtures](./fixtures/README.md)：Playwright 测试夹具（`test`、`assertStep`、`recognizeCaptcha`、`EnvError`、`attachNavTracker`）；仅依赖 `core/schemas.ts` 与 `core/yaml-io.ts`。
- [web](./web/README.md)：内置质量看板 HTTP 服务、只读 REST API 与静态前端资源。
