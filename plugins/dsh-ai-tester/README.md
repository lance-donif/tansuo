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

测试在临时 DSH_HOME 安装并启动 Web profile，创建 standard 会话，检查技能、命令、工作台、原生 Todo 完整写入、重复内容拒绝、完成状态回读和退出清理。测试不向模型发请求。
