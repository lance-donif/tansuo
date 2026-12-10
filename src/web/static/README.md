# src/web/static

## Overview

`src/web/static` 提供质量证据看板与手工重跑界面的无构建静态前端页面及交互脚本（本地查看与执行端共享同一套界面）。

## Interface

- [`index.html`](./index.html)：定义 5 个主导航页签与对应 DOM 挂载点：质量看板（`#tab-overview`）、运行记录（`#tab-runs`）、用例库（`#tab-cases`）、业务图（`#tab-graph`）与手工重跑（`#tab-rerun`）。
- [`app.js:loadAllData`](./app.js)：并发拉取 `/api/overview`、`/api/runs`、`/api/cases`、`/api/graph` 并触发各页签渲染。
- [`app.js`](./app.js)：渲染与事件处理函数 `renderOverview`、`renderTrendChart`、`renderDistribution`、`renderDefectCycles`、`renderCandidateNodes`、`renderRunsTable`、`openRunDetail`、`renderCasesTable`、`renderGraph`、`renderRerunsTable`、`switchTab`、`setupEvents`。

## Invariants

- [`app.js:esc`](./app.js)：对所有插入 `innerHTML` 的动态文本执行 HTML 实体转义。
- [`app.js:apiGet`](./app.js)：使用 `cache: 'no-store'` 拉取只读接口，非 2xx 响应抛错并在 `#status-banner` 展示。
- [`index.html`](./index.html) 与 [`app.js:setupEvents`](./app.js)：不内嵌任何大模型调用；手工重跑表单仅向 `POST /api/rerun` 提交 `{ project, case_ids, requested_by? }`。

## Side Effects

- [`app.js`](./app.js)：向同源 `/api/*` 发起 HTTP `fetch` 请求，更新页面 DOM，并在点击复制 `cycle_start_run_id` 按钮时调用 `navigator.clipboard.writeText`。

## Verification

- Run: `pnpm test`
