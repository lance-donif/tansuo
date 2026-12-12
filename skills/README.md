# Skills

## Overview

本目录汇集 AI 测试员 12 项核心技能（其中 6 项第三方技能依据 [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) 以 MIT 许可证引入并保留各自 `LICENSE`）。技能分为两类：含可执行辅助脚本/门禁代码并具备子目录契约的技能（2 项），以及纯 Markdown 规范技能（10 项）。

五项较长的技能把详细示例移到同目录的 GUIDE.md。DSH 只加载使用中的技能入口，按章节读取补充资料。

## Subdirectories & Boundaries

### Code-Bearing Skills

- [pict-test-designer/README.md](./pict-test-designer/README.md) — PICT 正交组合测试用例设计技能与 Python 模型/输出处理辅助脚本（[SKILL.md](./pict-test-designer/SKILL.md)）。
- [selector-drift-recovery/README.md](./selector-drift-recovery/README.md) — UI 重构后批量定位器漂移恢复技能与候选稳定性底线门禁脚本（[SKILL.md](./selector-drift-recovery/SKILL.md)）。

### Pure-Specification Skills

- [requirement-analysis](requirement-analysis/SKILL.md) 整理资料和独立需求清单。
- [system-mapping](system-mapping/SKILL.md) 建立系统地图及分模块计划。
- [coverage-analysis](coverage-analysis/SKILL.md) 对照执行证据分析覆盖缺口。

- [ai-tester/SKILL.md](./ai-tester/SKILL.md) — 本地 Web UI 与接口测试统筹入口：收集输入、串联用例设计与探索执行、产出报告与缺陷清单（只报问题、不放宽断言）。
- [case-design/SKILL.md](./case-design/SKILL.md) — 结构化用例设计规范：强制评估 CRUD、边界值、PICT 正交组合与状态联动，输出 `cases/<project>/<节点路径>/<case_id>.yaml` 真源。
- [knowledge/SKILL.md](./knowledge/SKILL.md) — 项目文件型知识库管理规范：维护 `kb/<project>/` 下的术语表、组件操作配方与可复用 Playwright 片段。
- [agentic-browser-testing/SKILL.md](./agentic-browser-testing/SKILL.md) — 目标驱动的浏览器代理探索测试规范：基于无障碍树探索、证据收集及向确定性 Playwright 脚本毕业。
- [playwright-automation/SKILL.md](./playwright-automation/SKILL.md) — 生产级 TypeScript Playwright 测试编写规范：POM、Fixture、自动等待、用户面向定位器及并行分片。
- [api-testing/SKILL.md](./api-testing/SKILL.md) — REST 与 GraphQL 接口测试规范：基于 Playwright `APIRequestContext` 等客户端执行 Zod/AJV 契约校验、鉴权与幂等测试。
- [ai-bug-triage/SKILL.md](./ai-bug-triage/SKILL.md) — 混合指纹去重与 LLM 严重性分级/缺陷单生成管线设计规范。
