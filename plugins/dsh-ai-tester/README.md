# DSH Web 安装与验证

在仓库根目录执行，确保 Node 24.15+、pnpm 和 dsh 可用。

```sh
pnpm install --frozen-lockfile
pnpm run build
dsh plugin --profile web add .
dsh --profile web
```

安装目标为整个 `ai-tester` 组合包。根目录的 package.json 声明 dsh.bundle.patch 和 engines.dsh。Cordis 按 cordis.patch.yml 插入插件。修改本地链接的源码后重新构建并重启 DSH。卸载使用 `dsh plugin --profile web remove ai-tester`。

## 使用

- 在 DSH Web 选中本机工作区，输入 `/aitest` 获取工作台链接。工作台仅监听 127.0.0.1，浏览器须能访问 DSH 所在机器的本机端口。命令不消耗模型调用。
- [入口](./index.ts) 注册 12 个内置技能和依赖提供的 playwright-cli。通过 Cordis 动态注入 commands 和 workingDirectory。没有这两个服务的宿主只注册技能。
- [工作台命令](./workbench.ts) 每个本地项目复用同一进程和回放队列。子进程以项目为当前目录。关闭 DSH 时释放服务。远端工作区不启动本机工作台。无头模式默认关闭，改动保存在对应项目配置中。
- [主技能](../../skills/ai-tester/SKILL.md) 指导执行阶段调用原生 `todo_write`，每次提交整个列表。新一轮从本地计划和执行证据继续。技能指令由宿主模型执行，并非自动同步回放队列。
- `ai-tester/hive` 是独立的编程接口，需要调用方提供桥接。插件没有向宿主注册 Hive 命令。

## 验证

2026-12-12 在 Linux 上实测 npm latest 的 `0.2.2-rc.5` 和主分支对应的 `0.3.0-alpha.1`。声明范围从前者开始，到 0.4 预发布之前，范围内其他版本未逐一测试。

```sh
DSH_BIN=/absolute/path/to/dsh pnpm run test:dsh
```

测试在临时 DSH_HOME 安装并启动 Web profile，创建 standard 会话，检查技能、命令、工作台、原生 Todo 完整写入、重复内容拒绝、完成状态回读和退出清理。测试使用本地脚本模型，不向外部模型发请求。

## 长对话

输入 `/ai-tester 测试报表导出` 或在对话中让模型调用 ai-tester 技能。DSH 提供 tokenMeter 时，插件结合已提交历史与即将发送的消息估算压力。在同一会话中，紧接测试任务回复“继续”会提示核对进度。切换工作区、开始无关任务或重启宿主后，请重新指定测试目标。

| DSH 报告的窗口 | 正常读取一页的上限 |
|---|---|
| 128K | 4096 字节 |
| 256K | 8192 字节 |
| 1M | 16384 字节 |

未知容量和切换模型后尚未确认容量时按 128K 估算。占用达到 55% 时建议每页 2048 字节，达到 70% 时提示保存进度、暂停大段读取。余量容不下提示时跳过。插件只在进入测试、预算变化、明确接续或压缩成功后补充简短提示。阈值是插件的读取策略。压缩时机、输出预留、工具结果裁剪与图片卸载由宿主控制。

### 文件与进度

```sh
node dist/cli/index.js context demo 4096
```

命令按项目读取 `meta/requirements.yaml`，输出一页含换行在内不超过指定字节的 JSON。将 next 作为下一次的最后一个参数，直到 next 为空值。超长单条使用 fragment 和 final 表示该行 JSON 的连续片段。清单内容或顺序改变会使旧游标失效。页面限制只约束此命令的输出，不能限制用户输入或其他工具的返回量。每次运行仍需解析清单文件。

主技能要求执行期间按任务更新 `meta/test-plan.md` 中的游标、业务任务 ID、证据和未完成事项。恢复时须核对工作区与用户目标，避免重复提交。插件不会将本地文件内容自动广播给其他对话，也不会在进程中断后自动重跑。任务进度落盘依赖执行模型遵循技能指令。

### 对照实现和验证范围

- [DSH 分词计量](https://github.com/deepseek-ai/deepseek-harness/tree/741a7ae1/packages/llm/token-meter)、[自动压缩](https://github.com/deepseek-ai/deepseek-harness/tree/741a7ae1/packages/compaction/compaction-basic) 与 [Todo 提醒](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1/packages/todo/tool-todo/src/reminder.ts) 提供宿主计量、压缩和步骤钩子。
- 对照 [dsh-engram](https://github.com/kenz1117/dsh-engram/blob/6300e8d/src/index.ts) 的压缩后去重提醒、[dsh-context-panel](https://github.com/aloscha-elk/dsh-context-panel/blob/a76839a/client.js) 的占用展示和 [dsh-quick-compact](https://github.com/FrontierMindLab/dsh-quick-compact/tree/ba25ffe/plugins/dsh-quick-compact) 的原生命令调用。没有引入这些插件作为依赖。
- `test:dsh` 在两版真实 DSH 的 standard 预设中使用本地脚本模型，构造长文档与工具调用，触发原生压缩，检查下一次请求的恢复提示。另测窗口切换、临界压力、重复提醒与普通输入。测试不衡量远程提供商的实际分词、计费或模型遵循率。
