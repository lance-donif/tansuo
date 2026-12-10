# scripts/doctor-fixture

## Overview

`scripts/doctor-fixture` 为 AI Tester 的离线 `doctor` 自检与夹具测试提供最小化辅助函数与静态 HTML 页面。[`build-bundle.mjs:main`](../build-bundle.mjs#L240-L243) 在构建离线分发包时，若存在该目录，会将其完整复制到离线包内的 `scripts/doctor-fixture`。

## Interface

* [`helper-a.ts:getHelperMarker`](./helper-a.ts#L1-L3)：`getHelperMarker(): string` — 返回固定标记字符串 `"doctor-marker-A"`。
* [`helper-b.ts:getHelperMarker`](./helper-b.ts#L1-L3)：`getHelperMarker(): string` — 返回固定标记字符串 `"doctor-marker-B"`。
* [`sample.html`](./sample.html#L1-L23)：静态夹具页面（标题与 `#page-title` 为 `AI Tester Doctor Fixture`），包含表单 `#fixture-form`、输入标签与输入框 `#snippet-input`、按钮 `#apply-btn`（`type="button"`）以及输出节点 `#output`（`data-testid="output"`，初始内容为 `"idle"`）。

## Invariants

* [`helper-a.ts:getHelperMarker`](./helper-a.ts#L1-L3) 与 [`helper-b.ts:getHelperMarker`](./helper-b.ts#L1-L3) 无入参且分别恒定返回 `"doctor-marker-A"` 与 `"doctor-marker-B"`。
* [`sample.html`](./sample.html#L14-L21) 初始加载时 `#output` 文本为 `"idle"`；点击 `#apply-btn` 时，内联脚本将 `#snippet-input` 的当前 `value` 写入 `#output.textContent`，不触发表单提交或页面跳转。
* 上述源码与静态页面不依赖外部网络资源或额外运行时环境变量。

## Side Effects

* [`helper-a.ts:getHelperMarker`](./helper-a.ts#L1-L3) 与 [`helper-b.ts:getHelperMarker`](./helper-b.ts#L1-L3) 无任何副作用（无 I/O 与全局状态变更）。
* [`sample.html`](./sample.html#L15-L21) 在浏览器加载时会向 `#apply-btn` 注册 `click` 事件监听器，并在点击时变更 DOM 节点 `#output` 的 `textContent`。

## Verification

* Run: `pnpm test`
