# tear 测试体系切换：备选方案

> **BLUF:** 最终状态没有分歧——旧测试全部移除，属性测试跑在 `node --test`，模型测试跑在 `tear test`。需要你定的是四件事：旧测试何时删、真实浏览器链路怎么测、85% 覆盖率门禁怎么办、依赖时钟的模块能否为测试加注入口。我的建议是逐模块替换、调度逻辑用可注入的运行器做模型测试、覆盖率门禁改为对属性测试可度量的范围生效、只为时钟加最小注入口。

## A. 旧测试的移除时机

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| **A1 逐模块替换（推荐）** | 某模块的 tear 测试完成基线、植入 Bug 证明与回放后，同一轮删除它对应的旧测试文件 | 过渡期内新旧并存一段时间，但任何时刻都有测试兜底 |
| A2 先全部删除 | 第一步清空 `tests/`，再按风险逐个补 tear 测试 | 补齐前没有任何回归保护；在途的 Playwright CLI 改动会先失去全部验证 |

## B. 真实浏览器与多进程链路的测法

`run.ts` 的 `executeCasesPipeline` 会拉起 Playwright Test 子进程和真实 Chromium，单次 5–35 秒且含真实时钟，模型测试的“几百次运行、可精确回放”对它不成立。

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| **B1 调度逻辑用模型测试，真实链路用系统测试（推荐）** | 给 `executeCasesPipeline` 的 Playwright 子进程调用加一个可注入的运行器入口：模型测试用按用例返回脚本化结果的运行器，确定性地检验预热、剔除、重试优先级与账号锁定；另写少量 `*.system.ts` 用进程宿主跑真实 Chromium 冒烟 | 需要改一处生产代码签名；真实链路只保留冒烟级别的确定性保证 |
| B2 全部用系统测试 | 所有端到端场景写成 `*.system.ts`，低运行次数 | 竞态与重试分支无法被系统化探索，失去 tear 的主要价值 |
| B3 浏览器夹具交给 `@anomaly/tear-browser` | 用 `browser()` 宿主测 `fixtures/index.ts` | 再引入一个包，超出“仅 `@anomaly/tear`”的约束 |

## C. 85% 分支覆盖率门禁

已批准的登录态设计要求用 Node 的 `--experimental-test-coverage` 核验核心范围 ≥ 85%。模型测试在 Bun 里运行，Node 的覆盖率工具看不到；`fixtures/index.ts` 的代码只在 Playwright Test 子进程里执行。

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| **C1 分层度量（推荐）** | 属性测试覆盖的纯模块继续用 Node 覆盖率卡 85%；模型测试覆盖的有状态模块在 Bun 下用 `bun test --coverage` 同口径统计；只在子进程执行的夹具代码由系统测试配合 `NODE_V8_COVERAGE` 采集 | 需要写一个新的门禁脚本，三段数据按源码范围合并 |
| C2 只对属性测试范围卡 85% | 有状态模块不设覆盖率门禁 | `run.ts`、`queue.ts`、`library.ts` 等高风险模块没有量化门禁 |
| C3 取消覆盖率门禁 | 以植入 Bug 证明代替 | 失去对“未测分支”的量化约束，与原验收标准不一致 |

## D. 依赖时钟的模块如何做到可回放

tear 要求 `--twice` 回放不发散，而 `queue.ts` 的锁过期、`auth-pool.ts` 的 TTL 与 `invalidateBefore` 边界、`run.ts` 的 `batchStartedAt`、`library.ts` 的时间戳都直接读墙钟。

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| **D1 最小注入口（推荐）** | 这四处模块接受一个可选的 `now()`，默认仍是 `Date.now()`；行为对生产不变 | 生产代码多一个参数，属于测试驱动的接口调整 |
| D2 用 tear 的调度器 | 宿主提供 scheduler，由 tear 掌管任务顺序与时钟 | 现有代码没有可被调度的任务抽象，改造面更大 |
| D3 不测时间相关分支 | 模型测试只在 `--twice` 不校验的模式下跑 | 回放不可靠，违背选用 tear 的初衷 |

## E. tear 自身分层表与“彻底切换”的出入

tear 规范写明“单示例、校验、顺序 CRUD 用项目自带的单元测试”。旧测试里有相当一部分是这种单示例断言。统一到 tear 有两种落法：

| 方案 | 做法 |
| --- | --- |
| **E1 作为固定样例并入属性测试（推荐）** | 每条规则写成一个属性测试，旧的单示例断言转成该属性的 `.example([...])` 固定样例 |
| E2 丢弃单示例断言 | 只保留能表达成“对任意输入成立”的规则 |

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly scheduled.
