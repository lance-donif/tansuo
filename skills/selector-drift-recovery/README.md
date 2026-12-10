# Selector Drift Recovery

## Overview

`selector-drift-recovery`（MIT 许可，上游源自 `petrkindlmann/qa-skills`）面向 UI 重构或改版后的批量定位器漂移恢复场景（假设 Playwright >= 1.50）。技能通过新旧 DOM `ariaSnapshot` 对比、失败尝试盘点与意图核验、基于 0–5 稳定性评分阶梯（优先 `data-testid`、`getByRole` + 可访问名称、`getByLabel` 及区域限定）生成候选，在全量回归验证后输出按文件分组、附带置信度分数与截图证据的单个 PR。

## Subdirectories & Boundaries

- [SKILL.md](./SKILL.md) — 技能主规范文档：定义六阶段恢复工作流（旧/新 DOM 快照、失败盘点、候选生成、定向源码应用与全套回归、PR 交付）、0–5 评分规则、反模式与核验命令。
- [references/README.md](./references/README.md) — 参考实现子目录契约：记录 [`score-candidates.mjs`](./references/score-candidates.mjs) 稳定性底线门禁脚本的输入模式、唯一性约束、退出码及只读边界。
