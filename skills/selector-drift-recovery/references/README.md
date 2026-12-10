# Selector Drift Recovery References

## Overview

本目录存放 `selector-drift-recovery` 技能的参考资料与稳定性评分门禁脚本 [`score-candidates.mjs`](./score-candidates.mjs)（Node.js ESM）。[`score-candidates.mjs`](./score-candidates.mjs) 读取恢复流程产出的 `candidates.json`，校验候选记录模式并统计已应用（`applied: true`）选择器的平均分及低于稳定性底线（`FLOOR = 3`）的数量，用作开启 PR 前的 CI 门禁。

## Interface

CLI 入口：`node score-candidates.mjs [candidates.json]`

- 可选位置参数 `candidates.json`：默认路径为 `.drift-recovery/candidates.json`；多于 1 个参数（`process.argv.length > 3`）视为非法用法。
- 输入 JSON 数组元素契约：每个元素须为非空普通对象，包含：
  - `applied: boolean`
  - `score: integer`（闭区间 `0..5`）
  - `file: string`（去除首尾空白后非空）
  - `line: integer`（`>= 1`）
  - 当 `applied === true` 时，`selector: string` 必须非空。
- 标准输出（`stdout`）：依次打印 `applied candidates`、`average applied score`（保留两位小数）、`applied with score < 3`、`unapplied candidates` 及作用域声明（仅校验已记录分数底线）。
- 退出码：`0`（所有 `applied` 候选均 `>= 3`）；`1`（存在 `score < 3` 的 `applied` 候选，向 `stderr` 打印最多前 20 条违规项及省略条数）；`2`（参数错误、文件读取失败、超限、UTF-8/JSON 解析失败、模式校验失败或无任何 `applied` 候选）。

## Invariants

- 候选文件大小上限为 `1 MiB`（`1024 * 1024` 字节），且必须为严格 UTF-8 编码的非空数组（`Array.isArray(candidates) && candidates.length > 0`）。
- 同一解析后的源码位置 `[path.resolve(row.file), row.line]` 不允许出现多条 `applied: true` 的候选记录。
- 必须至少存在一条 `applied: true` 的记录，否则视为不可评分并退出码 `2`。
- `FLOOR = 3` 仅校验已记录分数字段，不验证实际源码改动、定位器语义、截图证据或测试执行结果。

## Side Effects

- 仅以只读方式读取输入 JSON 文件，向 `stdout` / `stderr` 输出文本并设置进程退出码；不修改工作区文件、不执行浏览器或测试命令。

## Verification

- Run: `node --check skills/selector-drift-recovery/references/score-candidates.mjs`
