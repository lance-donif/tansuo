# src/fixtures

## Overview

`src/fixtures` 提供 Playwright 测试运行时夹具：执行型断言 `assertStep`、真实 `APIResponse` `WeakSet` 防伪校验、只读 `testPrefix`/`account` 注入、主框架导航追踪与 ONNX 离线验证码识别。

## Interface

- [`index.ts:test`](./index.ts)、[`index.ts:expect`](./index.ts)、`AitestFixtures`、`AccountFixture`、`CaptchaFixture`：扩展 `@playwright/test` 注入只读 `testPrefix`、`account`、包装后的 `request`/`page`、`assertStep`、`captcha` 与自动 `navTracker`。
- [`assert-step.ts:createAssertStep`](./assert-step.ts)、`registerApiResponse`、`isVerifiedApiResponse`、`evaluateJsonPath`、`AssertStepFn`、`AssertStepTarget`、`AssertStepDiagnosis`：执行 YAML 驱动的 UI/API 断言与 `WeakSet` 防伪校验。
- [`captcha-onnx.ts:recognizeCaptcha`](./captcha-onnx.ts)、`clearCaptchaSessionCache`、`CaptchaOptions`、`CaptchaPreprocessedInput`：基于 `onnxruntime-node` 离线识别验证码图像。
- [`env-error.ts:EnvError`](./env-error.ts)、`isEnvError`：标识环境/账号/验证码/前置条件类错误。
- [`nav-tracker.ts:attachNavTracker`](./nav-tracker.ts)、`NavTrackerHandle`、`NavFailedRequest`：追踪主框架导航路径与同源失败请求。

## Invariants

- [`index.ts:test`](./index.ts)：`testPrefix` 固定为 `aitest_<host>_<workerIndex>_<timestamp>`；`account` 优先读取 `AITEST_CASE_ACCOUNTS_JSON[caseId].primary`，其余按 `AITEST_ACCOUNT_JSON` -> `AITEST_ACCOUNTS_JSON[workerIndex % len]` -> `AITEST_ACCOUNT_USER` 顺序解析并 `Object.freeze` 冻结，缺失或格式非法抛 `EnvError`。
- [`assert-step.ts:createAssertStep`](./assert-step.ts)：仅允许对应 YAML `kind: 'assert'` 且存在至少 1 条 `expected` 的步骤调用；`APIResponse` 必须通过模块私有 `WeakSet` 校验；`status >= 500` 立即附诊断并抛错；UI 断言禁止预检 `count()`，仅非反向断言失败后在 `catch` 中诊断 `count() === 0`；支持 `{{testPrefix}}` 递归替换。
- [`nav-tracker.ts:attachNavTracker`](./nav-tracker.ts)：仅记录主框架非 `about:blank` 的去重导航序列；过滤 `net::ERR_ABORTED` 及非 `expectedOrigin` 的第三方外链失败请求。
- [`captcha-onnx.ts:recognizeCaptcha`](./captcha-onnx.ts)：空图像、模型不存在、`onnxruntime-node` 加载/推理失败或空解码输出均抛出 `EnvError`；默认按解析后模型路径复用会话缓存。

## 登录态夹具

托管 `context` 通过 `addCookies` 与 `addInitScript` 水合主账号，保留原生 trace 和 screenshot。独立 `request` 仅从快照装入 cookie 并在结束时释放，纯接口用例无需启动浏览器。`page.request` 与页面共享运行期 cookie。

`await authEnv.useContext(role)` 返回该角色的 `{ context, page, request, account }`，同一测试重复调用复用该角色。辅助页面和请求均支持 `assertStep`。失败时 `authEnv` 自身收集辅助 trace 和截图，解绑追踪并关闭上下文。自动 `navTracker` 使用 `getNavigations()` 和 `getFailedRequests()` 合并主、辅记录，每类只附加一份，失败请求为空时省略该附件。

`expected[].timeout_ms` 进入 UI matcher 的选项对象。属性断言在值之后接收选项，状态断言直接接收选项，API 值断言保持同步。

## Side Effects

- [`index.ts:test`](./index.ts)、[`nav-tracker.ts:attachNavTracker`](./nav-tracker.ts) 与 [`assert-step.ts:createAssertStep`](./assert-step.ts)：读取环境变量与用例 YAML，原地包装 `page.request` 方法，并向 `TestInfo` 附加 `aitest-navigations`、`aitest-nav-failures` 与 `aitest-assert-diagnosis` 附件。
- [`captcha-onnx.ts:recognizeCaptcha`](./captcha-onnx.ts)：动态导入 `onnxruntime-node`、读取磁盘 `.onnx` 模型文件并写入模块级 `sessionCache`。

## Verification

- Run: `pnpm test`
