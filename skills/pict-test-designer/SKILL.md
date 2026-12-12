---
name: pict-test-designer
description: 将多参数约束转为成对组合测试，明确有效组合和遗漏。
license: MIT
---

1. 从需求提取参数、等价类、边界值和业务约束。先列必须单独覆盖的关键路径和异常，再对合法组合做成对选择。
2. 生成 PICT 模型并检查约束，记录生成方式、种子和结果文件。生成工具不可用时注明未验证，不宣称完整覆盖。
3. 核对可行参数对和未覆盖项，保留模型及结果表在本地。向对话返回数量、关键例外和文件位置。交由 case-design 逐批转为有预期的用例。
4. 需要语法或输出格式时查 Workflow、PICT Model、Output Format。

详细示例见 [GUIDE.md](GUIDE.md)。只读所需章节，项目规则以 ai-tester 为准。
