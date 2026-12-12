# tansuo · AI 测试工作台

在本地整理需求、探索业务流程、保存 YAML 用例，并通过 Playwright 回放 UI、接口和混合流程。默认使用文件存储。测试设计可以使用宿主模型，手动回放不需要测试侧模型。

## 开发与运行

使用 Node.js 24.15+（24.x）或 26.13.1+、pnpm 11。Bun 随开发依赖安装，供 Tear 模型测试使用。Linux CPU 环境可以设置 `ONNXRUNTIME_NODE_INSTALL=skip` 跳过可选 CUDA 下载。

```sh
pnpm install --frozen-lockfile
pnpm run build
node dist/cli/index.js --help
node dist/cli/index.js serve --mode local
```

从工作区根目录启动。默认只监听本机 3780 端口。[安装到 DSH Web](plugins/dsh-ai-tester/README.md) 后输入 `/aitest` 获取当前本地工作区的工作台链接。只回放可信的本地脚本。

按 [配置示例](aitest.config.example.yaml) 和 [账号示例](accounts.example.yaml) 创建本机配置，填入测试项目和授权的测试账号。没有登录前置的项目省略 auth_snippets。指定已安装的 Chromium 路径，或运行 `pnpm exec playwright install chromium`。运行 `node dist/cli/index.js doctor` 验证浏览器、ONNX 和并发片段隔离。

## 浏览器窗口

默认有头。插件工作台顶部的「无头模式」开关会保存到当前项目本机的 `aitest.config.yaml`（默认 `headless: false`）。AI 对话探索、工作台和命令行回放、登录预热及 doctor 共用此设置。新会话生效，已启动的窗口不变。纯接口流程无需打开页面。共享执行端使用自己机器的配置。

没有桌面的执行机请显式配置 `headless: true`，或使用虚拟显示器。工具不会自动切换为无头模式。

## DSH 对话测试

输入 `/ai-tester 测试本项目的报表流程`。插件按模型窗口和当前用量提示分批读取需求，支持 128K、256K 和 1M。执行阶段在本地保留计划、游标和证据，压缩后先核对进度。详见[读取预算与接续方式](plugins/dsh-ai-tester/README.md#长对话)。

## 从一次测试开始

1. 入口技能 [ai-tester](skills/ai-tester/SKILL.md) 根据任务选择其余 11 项技能。可提供整批需求资料，也可只测试指定模块。没有独立需求清单时，系统无法计算整个产品的需求覆盖率。
2. 依据 [Flow 示例](docs/designs/ai-tester.md) 编写同名 YAML 和 spec 草稿。执行 `node dist/cli/index.js save drafts/C01.yaml`，文件按项目和点分节点归档，重复编号会被拒绝。已有用例直接编辑原文件。
3. 工作台的「用例库」支持展开目录、搜索、勾选和设置并发上限。也可执行 `node dist/cli/index.js run --project demo --cases C01,C02 --workers 2`。每条流程内部有序，批内并发受账号数量限制。
4. 在「执行中心」查看进度，在「测试报告」读取详情和下载 Excel。在「业务图」点击节点进入对应目录。结果保存在 `out/<run_id>/`，包含 summary.json、report.md、bugs.md、Excel 以及失败证据。
5. 共享交付时由人工在终端执行 approve 确认预期，之后用 pack 打包。内网执行端通过 poll 接收入库，poll --full 执行全库回放。手工回放与定时全库指标分开。

### 修复后复测

对话冒烟默认包含归档、校验和本地回放。探索记录、回放通过、人工确认分别记录。全站任务先列出入口和页面，另列已验证的交互。失败后保留首次运行目录，核对证据并修正脚本或插件，先执行以下命令复测原用例，再继续剩余项。

```sh
node dist/cli/index.js check demo/C01
node dist/cli/index.js run --project demo --cases C01 --workers 1
```

页面标题断言写作 `{step: S2, matcher: toHaveTitle, value: "Web form"}`，脚本传入 `await assertStep("S2", page.locator("html"))`。它核对所在页面的标题，不接受子选择器。对第三方站点无法修复的问题，保留失败结果及复现步骤。

## 验证

| 命令 | 验证范围 |
|---|---|
| `pnpm run lint` | Oxlint 和 TypeScript |
| `pnpm test` | Node 单元测试及 Tear 属性测试 |
| `pnpm run test:tear` | Bun 宿主的 Tear 模型测试，每项 200 轮 |
| `pnpm run test:all` | 以上两类测试 |
| `pnpm run test:dsh` | 使用 DSH_BIN 或 PATH 中的 dsh 测试真实 Web profile、工作台、Todo 和三种窗口下的长对话压缩 |
| `pnpm run test:workbench` | 构建后用模拟 Cordis 宿主、真实 Chromium、临时工作区及回环站点检查完整回放。可通过 CHROMIUM_PATH 指定浏览器 |

参阅 [设计索引](docs/designs/SITEMAP.md)、[技能目录](skills/README.md)、[测试清单](egm_lite_checklist.md)。
