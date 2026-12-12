---
name: ai-bug-triage
description: 根据回放证据复核失败、去重并生成缺陷报告。
license: MIT
metadata:
  author: kindlmann
  version: "2.0"
  category: ai-qa
---

1. 先读本批统计，只取失败的项目、用例、步骤、断言、原因和证据位置。不要把整个 trace 或完整日志放进对话。
2. 对照原始需求区分环境阻塞、定位漂移、预期变化与疑似缺陷。单次偶发不计为稳定复现，不能把环境问题算成通过。
3. 按项目、业务流程、失败断言和故障表现聚类。每类给出最小复现步骤、脱敏实际结果、预期、风险、受影响用例和本地证据路径。未经授权不要对外提交。
4. 需要分级、模板或去重细则时分别查 Severity/Priority Matrix、Bug Report Template、Deduplication Patterns。

详细示例见 [GUIDE.md](GUIDE.md)。只读所需章节，项目规则以 ai-tester 为准。
