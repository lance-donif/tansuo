# src/cli

## Overview

`src/cli` 提供 `aitest` 命令行主入口、全局选项解析与 13 个子命令路由分发，本地与内网执行端共用该命令行前端。

## Interface

- [`index.ts:CliCommandHandler`](./index.ts)：统一的异步子命令处理器签名 `(args: string[], configPath: string) => Promise<number>`。
- [`index.ts:runCli`](./index.ts)：CLI 主入口函数，解析全局参数并分派至 `context`、`save`、`plan`、`sync`、`kb-search`、`check`、`approve`、`run`、`pack`、`poll`、`graph`、`serve`、`doctor`。
- 子命令实现契约：[./commands/README.md](./commands/README.md)。

## Invariants

- [`index.ts:parseGlobalArgs`](./index.ts)：全局参数 `--config` / `-h` / `-v` 仅在命令名之前解析；`--config` 默认解析为 `./aitest.config.yaml` 的绝对路径。
- [`index.ts:runCli`](./index.ts)：`--help` / `-h` 与 `--version` / `-v` 返回 `0`；缺少命令名、未知命令或未捕获异常返回 `1`；子命令返回的 `0`/`1`/`2` 退出码原样透传。

## Side Effects

- [`index.ts:isMainModule`](./index.ts)：作为主模块运行时调用 `runCli(process.argv.slice(2))` 并写入 `process.exitCode`；向 `stdout`/`stderr` 输出帮助、版本或错误，具体文件与进程副作用由 [./commands/README.md](./commands/README.md) 承担。

## Verification

- Run: `pnpm test`
