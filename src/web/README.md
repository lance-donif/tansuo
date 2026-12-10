# src/web

## Overview

`src/web` 实现基于 Node 内置 `node:http` 的质量看板服务器、只读 `/api/*` 与 `/artifacts/*` 路由及手工重跑分发入口，本地开发端与内网执行端运行同一套代码。

## Interface

- [`server.ts:startServeServer`](./server.ts)、`ServeHandle`、`ServeServerOptions`：启动并管理内置 HTTP 服务，路由 `/api/*`、`/artifacts/*` 与静态前端目录。
- [`api.ts:handleApiRequest`](./api.ts)、`resolveWebPaths`、`WebApiDeps`、`RerunRequestInput`、`RerunResult`、`CaseCatalogEntry`：处理 `GET /api/overview`、`GET /api/runs`、`GET /api/runs/:id`、`GET /api/cases`、`GET /api/graph` 与 `POST /api/rerun`。
- 前端静态资源契约：[./static/README.md](./static/README.md)。

## Invariants

- [`api.ts:buildOverviewPayload`](./api.ts)：首屏核心指标、趋势、节省工时与缺陷周期严格仅统计 `run_type === 'full' && trigger === 'scheduled' && run_status === 'completed'` 的批次；`reruns` 单独列表展示。
- [`api.ts:handleApiRequest`](./api.ts)：`POST /api/rerun` 限制请求体不超过 `64 KiB`、经 `validateQueueJson` 校验并强制 `trigger = 'manual'`；server 模式投递 `queue/`，local 模式通过 `localRerunChain` 串行调用 `onLocalRerun`（未配置返回 `501`）。
- [`server.ts:serveSafeFile`](./server.ts) 与 [`server.ts:startServeServer`](./server.ts)：静态资源与 `/artifacts/` 仅允许 `GET`/`HEAD`，经路径解析与 `realpathSync` 阻断 `'..'` 与符号链接逃逸，`/artifacts/` 仅暴露白名单扩展名并附带 `X-Content-Type-Options: nosniff`。

## Side Effects

- [`server.ts:startServeServer`](./server.ts)：绑定 `config.serve.host` 与 `config.serve.port` 监听 TCP 端口，流式读取静态目录与 `resultsDir` 下产物文件。
- [`api.ts:handleApiRequest`](./api.ts)：读取磁盘 `results/`、`runs/`、`library/`、`cases/`、`meta/` 与 `graph.json`；server 模式下 `POST /api/rerun` 写入 `queue/<ts>_<rand>.json`，local 模式下执行 `deps.onLocalRerun` 回调。

## Verification

- Run: `pnpm test`
