---
name: selector-drift-recovery
description: 页面改版后识别定位漂移，给出可复核的选择器修复建议。
license: MIT
metadata:
  author: kindlmann
  version: "2.1"
  category: automation
---

1. 按节点分组，取一个代表失败，核对角色、页面、业务前置和原始意图。登录失效、数据异常或功能消失需单列。
2. 比较新旧可访问性快照中目标附近的片段。优先选择可访问角色和名称，用稳定父区域限定，验证唯一性。
3. 只变更定位表达式，保留原断言和预期。回放原失败及相邻流程。无法证明语义等价时交由人工判断，禁止运行时自动放宽匹配。
4. 本地保存修复清单、依据和回放结果。复杂改版查 Quick Route、Workflow。

详细示例见 [GUIDE.md](GUIDE.md)。只读所需章节，项目规则以 ai-tester 为准。
