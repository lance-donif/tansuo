# AI 测试员（AI Tester）

* **Author:** Lance
* **Date:** 2026-12-10

## Overview

本项目面向首批约 10 余名研发、测试与产品人员（后续扩展至多项目组），目标是在开发完成代码后先由 AI 在本地完成一轮测试，释放人工测试精力用于跨系统深度验证；测试与产品人员也可通过"URL + 账号 + 一句话"或需求文档触发测试。覆盖范围以 Web 端为主（App/PC 端低优先级），同时为领导演示提供可核验的质量证据。

核心契约如下：
- **单次运行必交产物**：Excel 测试用例、测试报告（`report.md`）、缺陷清单（`bugs.md`）。
- **只报告原则**：AI 测试员只输出证据与报告，不弱化断言或修改期望结果，修复决策归开发人员。
- **拟复用开源组件**：执行层拟复用 `e2e`（`e2e.tester.army`，TypeScript，基于 Playwright；概念文档标注许可证为 `"MIT?"`，需核实）；插件宿主与内置 Web UI 拟复用 DeepSeek Harness `dsh`（`github.com/deepseek-ai/deepseek-harness`，MIT，TypeScript，基于 Cordis，`npx @deepseek-ai/dsh web` 默认监听 `127.0.0.1:3080`，当前为 Developer Preview 且已公告破坏性变更）。
- **自建组件**：用例设计技能（CRUD、边界值、正交表、状态联动）、报告与缺陷生成器、业务图谱（"项目 → 页面节点 → 动作边"，借鉴淘宝 Graph One，因无法获取 Jev 先用通用 LLM）、非标准组件知识库（文档数据库 + 确定性组件适配器）、内部验证码模型封装技能、离线内网 zip 共享回放流程、本地/云端同界面无 AI 重跑页，以及默认关闭的平台 AI 诊断开关。
- **作者当前范围决定**：除平台云端部署视情况决定外，其余组件均计划在当前阶段建设。以下分析中，评审团对该范围提出的裁剪与分阶段意见均记为**评审建议**，不覆盖作者决定。

## Analysis

### 评审状态

本次概念评审由 7 个独立视角并行完成，均已产出完整报告；`scratch/prior_single_agent_analysis.md` 为非独立单代理前期分析，仅用于补充遗漏项，不计入评审共识。

| 评审视角 | 状态 |
| --- | --- |
| `egm-design`（rv-1） | 已完成 |
| `egm-codebase-details`（rv-2） | 已完成 |
| `egm-zoom-out`（rv-3） | 已完成 |
| `egm-comprehension`（rv-4） | 已完成 |
| `egm-implementation-readiness`（rv-5） | 已完成 |
| `egm-structural`（rv-6） | 已完成 |
| `egm-inventive-catalyst`（rv-7） | 已完成 |

### 分级汇总发现（去重后）

#### Blocking（阻塞）

- **B1. 内网断网执行、默认回放自愈与 `--strict-cache` 语义冲突**
  - **来源视角**：`egm-design`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`
  - **问题**：`e2e` 默认在回放失配时回落到实时 agent 自愈并使结果变绿，仅 `--strict-cache` 会在 `REPLAY_STALE`（end-mismatch）时直接失败；同时，`agent.assert` 在回放时是否仍调用模型尚未证实。内网服务器无外网访问能力，既无法支撑实时回落，也无法在无内网模型端点的前提下运行"平台 AI 开关"或探索任务。此外，回放缓存命中只表示动作曾成功，不能等同于断言有效或业务正确。
  - **建议**：平台重跑与内网执行强制写死 `--strict-cache`（不作为可选开关），入库时校验 zip 包是否含完整 `.e2e/cache`，缺少缓存的步骤拒收；用例状态只由断言结果决定，缓存命中与否仅作为执行元数据记录；报告每步标明执行来源（`replay` / `live` / `stale`），任何自愈结果不计为 Pass 而记为"需人工确认"。开工前断网实测 `agent.assert`：若需模型，则共享用例强制使用精确定位器/确定性断言，或明确接入内网 OpenAI 兼容端点（`e2e` 通过 `@ai-sdk/openai-compatible` 支持自定义 `baseURL`）。在确认内网模型端点前，内网仅产出失败证据包（截图、DOM 快照、trace）并经既有导出/导入通道回到有模型一侧诊断。

- **B2. AI 修复用例与"只报告、不弱化断言"之间缺少强制隔离边界**
  - **来源视角**：`egm-inventive-catalyst`, `egm-codebase-details`, `egm-design`
  - **问题**：概念允许平台 AI 开关在用例失效时探索并生成修复选项，但未定义机器可改动与不可改动的边界，存在将真实缺陷通过修改期望值"修绿"的风险。
  - **建议**：将用例拆分为**意图层**（自然语言步骤、断言与期望值，不可变、仅允许人工修改）与**绑定层**（`.e2e/cache` 中的定位器与动作 JSON，可丢弃重建）。AI 诊断与修复仅能重建绑定层；若生成的 diff 触及意图层，直接拒绝应用，仅输出给人审阅的多选修复建议。
  - *前期单代理分析补充（非独立评审共识）*：建议为已确认的期望结果记录需求段落/人工确认出处，并对断言段做哈希锁定以供 diff 校验。

- **B3. 核心能力深度耦合预览版 `dsh`，且多入口并行造成重复抽象与无回退路径**
  - **来源视角**：`egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`（7/7 共识）
  - **问题**：因 `dsh` 处于上述预览变更期（见 Overview），且网传的 OTel 遥测插件包名未核实，当前将蜂群模式（hive）、本地 Web、云端 UI 与插件状态均绑定在 `dsh` 上，同时并行交付独立技能包与内网 zip 流程，既无单一主路径（新人不知先敲哪条命令），也会在 `dsh` 升级时导致领导演示页与测试核心同步失效且无法回退。
  - **建议**：确立唯一核心契约——自有"用例包 + 运行结果"文件格式与独立 CLI（`e2e` 封装 + 生成器），所有能力脱离 `dsh` 可独立运行；`e2e` 与 `dsh` 仅作薄适配层，核心代码不引用其内部类型，用例/图/结果不存入 `dsh` 插件状态。锁定 `dsh` 精确版本（版本不匹配拒载），蜂群看板事件与 worker 分配由本工具自写 JSONL 日志。面向新人只提供一条默认命令路径（例如 `<tool> test <url|需求文档>` → 单一产物目录）。

- **B4. 同一用例存在 4–5 份并行表示，需求快变下必然互相漂移**
  - **来源视角**：`egm-design`, `egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`（6/7 共识）
  - **问题**：Excel 用例、`e2e` 脚本/回放缓存、业务图边、共享 zip 包与平台"已通过列表"同时承载用例信息。由于用例由 AI 生成且需求频繁变动，多份表示很快会不一致，用户无法判断以哪份为准。
  - **建议**：指定唯一事实源（可执行用例包内的结构化定义 / 意图层文件 + manifest）。Excel、测试报告、缺陷清单、业务图与已通过列表全部作为单向只读导出物；文档明确禁止手改 Excel 回写（若后续确需支持人工修订 Excel，见"关键权衡"）。

- **B5. 面向首批约 10 人团队一次性全量建设违反 YAGNI 且缺乏可回退验证阶段**
  - **来源视角**：`egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-design`, `egm-structural`, `egm-inventive-catalyst`（6/7 共识）
  - **问题**：首批用户核心诉求是开发后本地 AI 测试、产出三类文件及领导可见证据。业务图谱、蜂群并行、离线内网服务器、平台 AI 自愈与全站巡检面向多项目组规模化阶段，当前缺少量化痛点支撑；一次性上线难以逐段验证与回退。
  - **建议（评审建议，供作者复核）**：拆分为可独立验证的阶段：先闭环 CLI + 技能包 + 三类产出 + 验证码能力，再按明确触发条件依次接入内网回放、派生图谱与 `dsh`/蜂群；具体分期见 `## Key Decisions & Staging for Next Steps`。

- **B6. 用例 zip 包缺少格式契约版本、工具版本锁定与密钥脱敏门禁**
  - **来源视角**：`egm-implementation-readiness`, `egm-codebase-details`
  - **问题**：`.e2e/cache` JSON 属于 `e2e` 内部格式而非稳定公开契约；提交端与内网服务器的 `e2e` 或组件适配器版本不一致会导致包无法读取或整批 `REPLAY_STALE`。同时，Playwright `trace.zip` 与截图会记录表单输入和网络请求，`e2e` 的脱敏是否覆盖 trace、cache JSON 与导出 zip 未经核实，直接进入共享目录存在凭据泄露风险。
  - **建议**：每个 zip 内置 `manifest.json`（含 `schema_version`、精确 `e2e` 版本与 lockfile 哈希、`project` 前缀、`submitter`、组件适配器版本）；服务器拒收不支持版本并给出原因，`e2e` 锁版本或 fork 并在升级前以基准通过包做回放回归。账号凭据仅通过环境变量注入、禁止写入用例包；打包前对 cache、trace、报告执行脱敏扫描，命中即拒绝打包。

- **B7. 业务图谱节点身份、变更判定信号与版本迁移规则未定义**
  - **来源视角**：`egm-structural`, `egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-implementation-readiness`, `egm-inventive-catalyst`（6/7 共识）
  - **问题**：SPA 路由、弹窗、带参 URL 与同站多项目会导致页面节点漂移；多人共写节点注册表易产生 ID 冲突或等价节点重复，页面改版/改名后旧边与证据成为孤儿。同时，业务图边状态（Verified / Pending）与 `e2e` 回放缓存职责重叠；唯一现成的变更信号 `REPLAY_STALE` 在页面加载慢、CPU 争用或并行度过高时会出现误报（见 `e2e` issue），直接用于撤销 Verified 会导致误撤销。
  - **建议**：v1 业务图谱不作为手写权威库或执行引擎，仅作为只读汇总索引（可随时重建）。节点身份采用两步机制以兼顾低维护与防漂移：由每次运行的 trace 与 cache 自动投影出候选页面节点（按规范化路由模板），再由节点注册表统一分配并确认稳定节点 ID（带项目前缀、不随 URL 或标题变更，改名仅增 `alias`、旧 ID 永不复用；两者取舍见"关键权衡"）。以 `REPLAY_STALE` 作为唯一页面变更信号（不另造 DOM diff），撤销 Verified 前先在单 worker 下以 `--strict-cache` 复测一次，仍失配再撤销，并在边上记录撤销原因、cache 键与被测版本。
  - *前期单代理分析补充（非独立评审共识）*：需同步定义跨项目共用页面（如统一登录/SSO 页）的节点归属规则。

- **B8. 状态词汇、状态机与跨产物排障关联 ID 不统一**
  - **来源视角**：`egm-comprehension`, `egm-structural`, `egm-codebase-details`
  - **问题**：`REPLAY_STALE`、`--strict-cache` 失败、图边撤销为 Pending、平台判用例损坏、验证码失败等 5 类信号分散在不同组件，且边状态、运行状态、修复候选各自维护状态机；同时缺乏串联"Excel 行 → 运行批次 → worker/账号 → trace → 缺陷条"的关联 ID，出错后用户既不知下一步动作也难以定位原因。
  - **建议**：全系统只维护一张用例状态表，对用户统一暴露 4 类结果（**通过 / 失败-疑似缺陷 / 失效-页面已变需重录 / 环境问题-账号或验证码**），每种配固定下一步操作写入 `report.md`；仅"疑似缺陷"进入 `bugs.md`，图边状态由用例状态派生，修复候选仅作失败附加建议不构成独立状态。所有产物（Excel、`report.md`、`bugs.md`、junit/json、`trace.zip`、cache 条目）统一携带 `run_id`、`case_id`、`worker_id`、`account_id`、被测版本与 cache 哈希，报告复用 `e2e` 原生 JSON/junit.xml 与 Playwright trace，不自建查看器。

#### Major（主要）

- **M1. 共享目录定时轮询缺少原子写入、稳定去重规则与反馈闭环**
  - **来源视角**：`egm-design`, `egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`
  - **问题**：直接向共享目录写 zip 会导致服务器读到半成品；内容哈希因缓存时间戳、坐标、字段顺序波动而无法准确去重；提交人无法得知包是否被接收、去重或失败；服务器在无模型状态下执行跨命名空间图合并也易产生冲突。此外，自制共享目录轮询在已有 Git/CI 的团队中属于重复建设。
  - **建议**：若内网可用 Git + CI，优先改用独立用例仓 + 内网 CI 定时 `--strict-cache` 执行（见"关键权衡"）。若保留共享目录方案：写入采用临时文件名 + 原子 rename；去重改按 `manifest` 中的稳定用例 ID 覆盖，或仅对规范化后的用例定义（排除 cache 与证据、规则绑定 `schema_version`）计算哈希；服务器将回执与结果写回同共享目录 `results/<用例ID>/`（记录已接收/重复/执行结果/失败导出路径）；图汇总在提交端或离线只读构建阶段完成，不在执行服务器现场合并。

- **M2. 蜂群三档并发逻辑脆弱、多机抢占账号池且中断后易留脏数据**
  - **来源视角**：`egm-design`, `egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`（6/7 共识）
  - **问题**："单账号读写分离（只读探索并行、写操作串行）"缺乏可靠的页面写副作用判定机制；多开发者本地并行运行会跨机争抢同一批测试账号导致互顶登录；仅靠运行结束时清理，在 worker 崩溃时会遗留脏数据；用户也看不到为何被降级为串行。同时，回放阶段零模型调用，Playwright 自带 workers 即可并行，引入多角色 hive 编排属于重复抽象。
  - **建议**：启动时打印一行说明（`检测到 N 个账号 → 并行 N / 串行`）及账号池配置路径，不新增独立并行度开关。回放并行直接使用 Playwright workers + "一账号一 worker"分片，单账号统一串行（加带超时自动释放的写锁）；hive 编排仅用于需要模型的探索/用例设计阶段。跨机共享账号采用带 TTL 的租约文件或服务端发放；数据清理改为幂等对账扫除器，按 `worker-id+时间戳` 前缀在运行前先清残留并定期清超时孤儿数据，清理失败写入报告。

- **M3. 自建 Web 页面（本地/云端双模式）与 `e2e` 现有能力重复**
  - **来源视角**：`egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`
  - **问题**：`e2e run --strict-cache` 已实现无 AI 重跑，`e2e` HTML 报告已提供已通过用例与证据；在预览版 `dsh` 上再造带 local/cloud 切换的可写状态页面，会引入双套数据路径并增加演示故障面。
  - **建议**：用 `e2e` 原生 HTML 报告加一个只读静态汇总页（读取同一用例包与结果契约）满足通过列表与领导演示，重跑直接调用 CLI，去掉 local/cloud 状态切换开关。

- **M4. 知识库引入文档数据库属于过早增加运维组件与离线同步负担**
  - **来源视角**：`egm-design`, `egm-zoom-out`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`
  - **问题**：10 人规模下专有名词与非标准组件操作方法仅数十至数百条，且组件适配器本身是 TypeScript 代码；单独部署文档数据库增加维护成本，还会造成内网服务器拿不到与用例包匹配的适配器版本。
  - **建议**：专有名词词表存为仓库内 Markdown/JSON 文件；非标准组件适配函数写成 `e2e` 的 `defineTool` 确定性代码，与用例同仓版本管理并在 `manifest.json` 声明依赖版本；知识库仅在本地 AI 编写用例时读取，内网回放不依赖数据库。

- **M5. Token 消耗与运行时长缺少硬上限**
  - **来源视角**：`egm-design`
  - **问题**：蜂群多 worker、explore/bug-bash、主 agent 图规划及后续全站巡检的调用量均随规模线性或超线性放大，扩至多项目组后费用不可控。
  - **建议**：为每次运行和每个 worker 设置 token 与时长硬上限，触达即停止并写入报告；报告固定记录缓存命中率、模型调用次数与估算费用（同时作为效率证据）；全站巡检不纳入当前范围。

- **M6. 验证码模型准确率未实测，破坏回放确定性并污染缺陷清单**
  - **来源视角**：`egm-design`, `egm-codebase-details`, `egm-structural`, `egm-inventive-catalyst`
  - **问题**：验证码识别率低于 100% 时会引入随机失败，污染"已通过列表"与领导演示数据，且易被误报为被测系统缺陷。
  - **建议**：首选在测试环境为测试账号配置验证码白名单或固定码（确保仅测试环境生效），从根源消除不确定性；若必须调用验证码模型，先实测识别率、限制重试次数，仅优先用于探索阶段，回放识别失败一律归类为"环境问题"并在报告中单独记录模型版本与成功率。
  - *前期单代理分析补充（非独立评审共识）*：每次运行验证码值不同、不可进入 `.e2e/cache`，该步骤必须作为确定性工具调用执行。

- **M7. `e2e` 许可证核验结果与概念文档不符，且缺少上游依赖应急预案**
  - **来源视角**：`egm-codebase-details`, `egm-design`, `egm-implementation-readiness`
  - **问题**：概念文档将 `e2e` 许可证标为 `"MIT?"`；网页检索显示 `github.com/tester-army/e2e` 实为 `Apache-2.0`（待锁定提交后核对 `LICENSE` 源码），`dsh` 已确认为 `MIT`。此外 `e2e` 是执行层单一外部依赖，未核实维护活跃度。
  - **建议**：按 Apache-2.0 合规要求处理（保留 `NOTICE`，修改文件注明变更）；锁定提交版本并准备内部 fork 预案。

- **M8. 面向测试/产品读者的术语与最小入口输入格式未定义**
  - **来源视角**：`egm-comprehension`
  - **问题**：概念中混用内部实现词（Graph One、Jev、Cordis、hive、决策模型、节点注册表、组件适配器），且"URL + 账号 + 一句话"未定义账号传参方式、密钥文件位置与描述粒度。
  - **建议**：用户文档移除 Graph One、Jev、Cordis 等背景词，"hive"改称"并行执行"，其余术语整理为一页术语表（一句话定义 + 示例）；补充三行输入示例、密钥文件位置及脱敏说明。

#### Minor（次要）

- **N1. 正交与状态联动组合工具未选定**
  - **来源视角**：`egm-codebase-details`, `egm-zoom-out`
  - **问题**：Microsoft PICT（C++ CLI，支持约束、子模型、随机种子）与 `allpairspy`（纯 Python，约束表达弱）均非 TypeScript，概念未定选型且不可手写正交算法。
  - **建议**：仅选用 PICT（满足"状态联动"约束需求），不同时接入两个工具；将 PICT 模型文件与种子写入 Excel 元数据页以保证组合用例可复现。

#### 前期单代理分析补充（非独立评审共识）

以下 3 项未在 7 位独立评审中完整提出，来源于 `scratch/prior_single_agent_analysis.md`，供开工核验参考：
- **S1. 回放缓存跨环境/跨数据可移植性未验证**：`.e2e/cache` 在切换内网域名（`baseURL`）、不同账号及 `worker-id+时间戳` 前缀数据后能否直接命中尚未核实；若不可参数化，共享交付应改为显式定位器脚本（首次探索通过后将缓存固化为定位器代码 + 适配函数）。
- **S2. 离线安装与外部 LLM 数据合规**：内网断网服务器需预先解决私有 npm 源与 Playwright 浏览器二进制离线分发；本地运行时若将内部页面截图或 DOM 发送给外部 LLM，需确认公司数据合规边界。
- **S3. 领导质量度量口径与缺陷清单固定字段**：领导演示建议以"开发确认缺陷数、提测前拦截缺陷数、误报率"替代原始用例数或通过率；`bugs.md` 固定字段（复现步骤、期望、实际、证据、环境、用例 ID、AI 建议级别、人工定级）。

### 核心矛盾与目录模式解法（Inventive Analysis）

依据 `egm-inventive-catalyst` 视角，本概念存在 6 组不能靠折中解决的工程矛盾，可按目录模式拆解（对应问题背景见上文编号，不重复展开）：

| 编号 | 工程矛盾 | 采用模式 | 解法要点 | 已知副作用 |
| --- | --- | --- | --- | --- |
| C1 | AI 修复失效用例 vs 不弱化断言（B2） | **分离** | 拆为不可变意图层与可重建绑定层；AI 仅重建绑定层，diff 碰意图层即拒并转人工选择 | 需维护两层 schema 与 diff 校验 |
| C2 | 内网断网无模型 vs 平台 AI 诊断开关（B1） | **分离 + 中介** | 内网仅 `--strict-cache` 回放并产出失败包；经既有 zip 通道回传有模型侧生成修复选项 | 修复多一跳延迟；需控制失败包体积与脱敏 |
| C3 | 单一清晰路径 vs 四种交付形态（B3） | **分段** | 仅"用例包格式 + CLI"为核心，skill 包与 `dsh` 插件作薄壳；先稳 CLI 再接插件 | 多一层适配，较少使用 `dsh` 原生特性 |
| C4 | 并行执行速度 vs 蜂群编排复杂度（M2） | **动态** | 零模型回放按账号数动态分片给 Playwright workers；hive 仅留给需模型的探索/设计 | 探索与回放两套并行机制，但各自职责单一 |
| C5 | 业务图多人合并 vs 快速变化下的维护成本（B7） | **自服务（对账循环）** | 图不手写，由运行 trace/cache 自动投影候选节点并由注册表确认稳定 ID，证据过期自动降级 Pending | 必须先定路由归一化与注册表确认规则，否则同页裂为多节点 |
| C6 | 验证码识别 vs 回放确定性（M6） | **预先行动** | 首选测试环境白名单/固定码消除验证码；模型仅用于探索，回放失败单独标环境问题 | 需被测系统配合，且严控仅在测试环境生效 |

### 关键权衡

1. **Excel 严格只读 vs 受控单向导入**：`egm-zoom-out`、`egm-comprehension`、`egm-implementation-readiness`、`egm-structural` 主张 Excel 严格只读不回写，以消除双真源；`egm-inventive-catalyst` 提出若测试人员必须修改 Excel，可通过校验器将其导入转化为意图层变更再重新生成（绝不双向同步）。后者增加一个导入校验器维护面，换取非研发编辑便利。
2. **用例去重键（稳定 ID 覆盖 vs 规范化内容哈希）**：`egm-design` 建议按 `manifest` 中的稳定用例 ID + 版本覆盖，避免哈希漂移；`egm-implementation-readiness` 建议对排除 cache 与证据后的规范化定义计算哈希并绑定 `schema_version`。前者要求提交端维护稳定 ID，后者能发现跨提交人的实质重复但需维护规范化规则。
3. **离线共享传输（独立 Git 仓 + 内网 CI vs 共享目录 zip 轮询）**：`egm-zoom-out` 指出团队若已有内网 Git 与 CI（Jenkins/GitLab CI），用独立用例仓 + CI 定时 `--strict-cache` 可省去自制轮询、去重与回传；若内网确无 Git/CI，则采用 `egm-design` / `egm-comprehension` / `egm-implementation-readiness` / `egm-structural` 的原子写入 + `manifest.json` + 同目录回执方案。
4. **内网断言策略（纯确定性断言 vs 内网模型端点）**：若实测证实 `agent.assert` 回放需调模型（B1），必须在"共享用例禁用自然语言断言（仅用确定性定位器/字段比对）"与"内网接入 OpenAI 兼容模型端点"中二选一，避免两套半成品并行。
5. **范围策略（一次性全量建设 vs 分阶段交付）**：作者决定当前阶段除云端部署外全部建设，换取端到端形态一次齐备；多数评审（B5，6/7）建议按阶段交付，换取早期闭环验证与可回退边界。
6. **业务图节点身份来源（自动投影 vs 注册表人工确认）**：`egm-inventive-catalyst` 主张节点由 trace/cache 按规范化 URL 路由自动投影以压低维护成本；`egm-implementation-readiness` 与 `egm-structural` 主张节点 ID 由注册表统一分配、人工确认且不随 URL 改变，以防止页面改版或 SPA 路由导致的节点漂移与孤儿边。合并方案为自动投影候选节点、首次纳入时由注册表确认稳定 ID（改名只增 alias）。

### 理想最终结果（Ideal Final Result）

开发者在本地一条命令完成测试与三类产物生成；内网服务器零模型调用、仅做确定性回放；页面变动时仅自动重建绑定层，断言自始至终不被机器改动；Excel、测试报告、缺陷清单与业务图全部从同一份意图文件单向生成；相比现有测试基础设施，新增独立运维组件为零。

## Goals vs. Non-Goals

### In-Scope Goals

- **核心闭环目标（作者决定与评审共识一致）**：
  - 复用 `e2e`（Playwright 底座）实现本地 Web 端 AI 辅助测试与 `--strict-cache` 零模型确定性回放。
  - 交付独立技能包路径，支持从开发完成代码后本地触发、"URL + 账号 + 一句话"或需求文档触发测试。
  - 每次运行产出三类固定文档：Excel 测试用例（覆盖 CRUD、边界值、正交表、状态联动）、`report.md`、`bugs.md`。
  - 封装现有内部验证码模型技能，以及针对非标准 UI 组件的确定性组件适配函数。
- **评审建议补充的工程落地细化（非作者原文显式指定）**：
  - 组合用例生成选用 Microsoft PICT 并在 Excel 元数据页记录模型与种子；跨产物统一写入四类用户状态表与全链路关联 ID；将组件适配函数统一接入 `e2e` 的 `defineTool`。
- **作者当前纳入范围、评审建议调整或按条件后置的项**：
  - 基于文档数据库的知识库（专有名词 + 非标准组件操作配方；评审建议改为仓库内 Markdown/JSON 文件 + `defineTool` 代码，不建文档库）。
  - `dsh` 插件封装、蜂群并行（hive 模式）与本地/云端同界面无 AI 重跑 Web 页（评审建议解耦为 CLI 薄壳并待 `dsh` 稳定或出现性能瓶颈后启用）。
  - 业务图谱合并多项目用例（评审建议先作为只读派生索引，待跨项目复用出现后再深化）。
  - 离线内网共享目录 zip 回放与导出回传流程（评审建议先核实内网是否已有 Git/CI）。
  - 默认关闭的平台 AI 失效诊断多选开关（评审建议待确认内网模型源或回传有模型侧方案后启用）。

### Out-of-Scope Non-Goals

- **不自动修改业务代码，不自动弱化或改写断言/期望值**：发现差异仅输出证据与人工选项，不静默放宽通过标准。
- **不将 App / PC 端作为当前主要支持目标**：概念已明确以 Web 为主，App/PC 属低优先级。
- **v1 不做用例语义合并**：共享与聚合不依赖语义级自动融合。
- **v1 不纳入全站页面与接口巡检**：概念已明确属后续阶段，且无成本上限前风险过高。
- **不自建底层浏览器执行引擎**：执行层直接复用 `e2e`（基于 Playwright）。

## Alternatives Weighed

以下备选方案均基于 7 份独立评审的反对理由汇总：

1. **允许 AI 在用例失效（`REPLAY_STALE`）时自动改写含期望值的用例并重跑，或平台重跑使用非 `--strict-cache` 默认模式**
   - 评审建议否决：违反"只报告、不弱化断言"核心约束，会把真实业务缺陷静默改绿，且在内网无外网环境下因尝试调用模型导致不可控失败。（来源：`egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-structural`, `egm-inventive-catalyst`）
2. **以 `dsh` 插件与蜂群模式作为主路径或唯一路径，并将用例、图与运行状态存入 `dsh` 插件内部（含将 `dsh` 遥测插件作为唯一运行日志）**
   - 评审建议否决：`dsh` 存在前述预览期破坏性变更风险（见 Overview），同时维护 skill 包与 `dsh` 插件两套逻辑会产生重复抽象；核心状态绑在预览宿主上缺乏回退与排障依据。（来源：`egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`）
3. **先自建业务图谱作为权威存储与规划执行引擎（复刻 Graph One 主模型规划 + 小模型执行）**
   - 评审建议否决：无法获取 Jev 小模型，节点身份与变更信号尚未建立，在缺少运行数据前图谱只是空壳，且与 `e2e` 回放缓存形成第二套重复执行栈。（来源：`egm-design`, `egm-zoom-out`, `egm-structural`, `egm-inventive-catalyst`）
4. **允许用户在 Excel 中直接编辑用例并双向回写执行，或用文档数据库/中心库存储知识库与用例**
   - 评审建议否决：Excel 回写会制造第二个事实源导致需求变更后漂移；10 人规模下引入文档数据库增加额外运维组件且割裂与 `defineTool` 适配代码的版本同步。（来源：`egm-design`, `egm-zoom-out`, `egm-comprehension`, `egm-structural`）
5. **自建独立 HTML 报告/trace 查看器，或分别维护本地 Web 与云平台两套可写 UI（含通过 local/cloud 开关切换状态路径）**
   - 评审建议否决：`e2e` 已提供 HTML 报告与 JSON/junit 输出，Playwright 已有 trace viewer；另建双套 UI 与可写状态路径会放大维护与出错面，且增加新人理解成本。（来源：`egm-codebase-details`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`）
6. **在 v1 即引入用例语义合并、为并行执行新增独立 worker 数/串行策略开关，或一次性全量上线不设独立验证阶段**
   - 评审建议否决：在 manifest 版本、稳定哈希与节点身份未稳固前，语义合并无法审计或回退；账号池已决定并行度，叠加开关只会制造矛盾配置；无分阶段上线缺少失败回退边界。（来源：`egm-design`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`）
7. **未验证本地闭环前先部署 `dsh` 云平台作为统一执行端**
   - 评审建议否决：同时叠加预览版宿主变更与内网无外网两类不稳定因素，排查成本过高。（来源：`egm-design`）

## Key Decisions & Staging for Next Steps

### 作者当前范围决定 vs 评审建议

- **作者当前决定**：除平台云端部署视情况决定外，概念文档所列组件均纳入当前建设范围。
- **评审架构建议（无论是否分期，均建议作为硬约束落盘）**：
  1. **单一核心与薄壳适配**：先定自有"用例包（`manifest.json` + 意图层 + 绑定层）+ 运行结果（JSONL/JSON）"契约与独立 CLI；skill 包与 `dsh` 插件仅作薄壳调用 CLI。
  2. **硬规则 `--strict-cache`**：所有平台重跑与内网执行锁定 `--strict-cache`，绝不暴露为关闭项；区分"通过 / 失败-疑似缺陷 / 失效-页面已变需重录 / 环境问题"四类状态。
  3. **唯一事实源与单向导出**：以结构化用例文件为真源，Excel、`report.md`、`bugs.md`、静态通过列表与只读业务图全部单向生成。
  4. **成本与清理护栏**：内置单次/单 worker 的 token 与时长硬上限；清理逻辑幂等且执行前先扫残留。

### 评审建议的分阶段推进顺序（推荐方案，供作者决策）

若作者采纳分阶段验证以降低一次性返工风险，评审团建议按以下 4 个可独立验证与回退的阶段推进：

1. **阶段一（本地单机闭环）**：锁定 `e2e` 版本 + CLI 与单一 skill 包 + PICT 组合用例 + 三类必交产物（含关联 ID 与四类状态表）+ 验证码免验/封装 + 仓库内词表与 `defineTool` 适配器；单 agent 串行跑通并形成领导演示证据（复用 `e2e` HTML 报告 + 静态汇总页）。
2. **阶段二（离线确定性共享回放）**：优先复用内网 Git + CI；若无条件则落地原子写入 zip + `manifest.json` + 脱敏门禁 + 内网 `--strict-cache` 轮询执行 + 同目录回执与失败包导出回传。
3. **阶段三（只读派生业务图谱）**：由运行 trace/cache 自动投影候选页面节点，并在节点注册表（`项目前缀 + 规范化路由模板`，只增 alias 不复用旧 ID）中确认稳定 ID，生成只读图谱；以"单 worker strict 复测确认的 `REPLAY_STALE`"驱动 Verified 撤销。
4. **阶段四（并行扩展与 `dsh` 外壳）**：在出现实测耗时瓶颈后，回放用 Playwright workers + 账号租约并行；待 `dsh` 稳定或锁定可丢弃版本后接入薄壳插件、探索阶段蜂群及（在确认内网模型端点后）绑定层 AI 诊断多选开关。

## 开工前待核实事项

动工写代码前，必须逐项完成以下实测与核对，并把结论写入设计契约：

1. **`agent.assert` 离线回放行为（阻断，`egm-codebase-details` / 前期分析亦有提及）**：在锁定版本的 `e2e` 上断网执行 `--strict-cache` 回放，确认自然语言断言是否调用模型；据此在"共享用例仅用确定性断言"与"接入内网 OpenAI 兼容模型端点"中定死唯一路线。
2. **内网基础设施现状（阻断，`egm-design`, `egm-zoom-out`, `egm-implementation-readiness`, `egm-inventive-catalyst`）**：核实内网服务器（a）有无可用内部 LLM 端点；（b）有无内网 Git 与 CI（Jenkins/GitLab CI）；（c）私有 npm 源与 Playwright 浏览器二进制的离线安装方式*（前期单代理分析补充）*。
3. **`e2e` 许可证、源码契约与维护活跃度（主要，`egm-codebase-details`, `egm-design`, `egm-implementation-readiness`）**：在锁定提交上核对 `github.com/tester-army/e2e` 的 `LICENSE`（确认是 `Apache-2.0` 而非概念标注的 `"MIT?"`）与 `NOTICE`，确认提交活跃度及内部 fork 方案。
4. **脱敏覆盖范围与缓存可移植性（主要，`egm-codebase-details`；可移植性为前期单代理分析补充）**：实测 `e2e` 的 secret redaction 是否覆盖 `trace.zip`、截图、`.e2e/cache` JSON；实测 `.e2e/cache` 在更换 `baseURL`、测试账号与带前缀测试数据时能否直接回放命中。
5. **测试环境验证码免验可行性与模型实测准确率（主要，`egm-design`, `egm-codebase-details`, `egm-structural`, `egm-inventive-catalyst`）**：先向被测系统确认能否为测试账号开白名单或固定码；若必须用验证码模型，在真实测试页抽样实测识别准确率与失败分布。
6. **业务图路由归一化与共享页面规则（主要，`egm-structural`, `egm-implementation-readiness`, `egm-inventive-catalyst`；跨项目共享页规则为前期单代理分析补充）**：针对首批被测 Web 项目，抽查 SPA 路由、带参 URL、弹窗及跨项目共享登录页，书面定死节点 ID 生成、归一化与注册表确认规则。
7. **`dsh` 版本锁定与内部 LLM 数据合规（主要，`egm-codebase-details`；合规为前期单代理分析补充）**：记录可运行的 `dsh` 精确版本/commit；确认本地探索将内部页面 DOM/截图发送至外部 LLM 是否符合安全合规要求。

## 有意未纳入的内容

为控制错误面与维护成本，以下区分**概念文档已排除/后置项**与**评审建议裁剪、待作者确认项**（每项附未来重新评估的触发条件）：

### 概念文档已明确排除或后置

| 未纳入项 | 原因 | 未来触发条件 |
| --- | --- | --- |
| 用例语义自动合并 | 概念明确 v1 不做；缺稳定版本与节点契约时不可审计、不可回退 | 用例包契约与节点注册表稳定运行且目录/哈希去重出现高频人工冲突 |
| 面向全站的页面与接口自动巡检 | 概念明确属后续阶段；且模型与时长成本不可控 | 本地闭环与单项目定时回放稳定且已上线成本配额控制 |
| App / PC 端适配 | 概念已定低优先级，当前聚焦 Web 端 | Web 端闭环稳定且出现明确的 App/PC 验收需求 |
| 自动修复业务代码或修改断言/期望值 | 概念硬约束为只报告、不弱化断言 | 永不纳入（修复与改断言由人决定） |

### 评审建议从当前实现中移除或避免新增（待作者确认）

| 建议未纳入项 | 评审建议理由 | 未来触发条件 |
| --- | --- | --- |
| 独立文档数据库（知识库） | 10 人规模条目少且割裂适配器代码版本，改用仓库内文件 + `defineTool` | 条目跨团队超千条且出现多人并发在线检索编辑需求 |
| 自建 HTML 报告与 trace 查看器 | `e2e` HTML 报告与 Playwright trace viewer 已覆盖 | 现有报告格式无法满足固定审计字段且静态聚合页不足以解决 |
| 本地/云端双模式可写 UI 状态切换 | 制造两套数据路径与配置旋钮，改用统一只读视图读同一包格式 | 正式立项多人在线协作编辑用例平台 |
| 独立并行度 / 串行策略配置开关 | 账号池数量已隐式决定并行度，新增开关易产生矛盾配置 | 出现单账号池内按业务域限流的实测需求 |
| 单账号"只读并行、写串行"自动判定 | 页面操作是否产生写副作用难以可靠静态识别 | 具备服务端只读接口白名单或测试环境快照回滚能力 |
| 面向用户文档中的背景实现术语（Graph One、Jev、Cordis） | 增加非研发用户理解负担，无助于上手操作 | 仅保留在架构设计参考文档中，不进用户手册 |
| `allpairspy` 组合库（与 PICT 并行接入） | 约束表达弱于 PICT，同时接入两套工具增加维护面 | PICT 无法在目标操作系统或构建链路中运行 |
