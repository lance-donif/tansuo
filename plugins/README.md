# plugins

## Overview

`plugins` 目录汇总 AI Tester 面向外部宿主平台的插件适配包。当前仅包含 DeepSeek Harness（DSH）薄壳插件包 `dsh-ai-tester`，负责将核心配置与技能目录桥接到宿主环境，同时不复制核心执行引擎逻辑。

## Subdirectories & Boundaries

- [dsh-ai-tester](./dsh-ai-tester/README.md)：DSH 薄壳插件包，暴露插件注册入口与受 Token/时长硬上限约束的 Hive 探索编排器。
  - **对内边界**：依赖仓库核心配置加载与默认配置构造（[../src/core/config.ts](../src/core/config.ts)）以及仓库根目录下的技能目录（默认解析为 `../skills`）。
  - **对外边界**：通过 `DshHostContext`、`DshSkillsRegistry`、`DshUiHost` 与 `HiveHostBridge` 接口与 DSH 宿主解耦，不直接持有或修改核心测试执行器状态。
