# Design Documents Sitemap

| Document | Date | Author | Components | Description |
| :-- | :-- | :-- | :-- | :-- |
| [AI 测试员（AI Tester）设计文档](./ai-tester.md) | 2026-12-10 | Lance | 技能包、`aitest` CLI、Playwright Test、DSH 插件、离线发行包 | 完整技术方案、风险缓解、备选方案与详细实施计划（历经 5 轮 4 视角 Goldfish 审阅） |
| [AI 测试员概念简报](./concepts_brief.md) | 2026-12-10 | Lance | 头脑风暴与 7 视角评审 | 上游概念评审简报（经 7 视角独立评审与复核） |
| [多账号登录态环境池、二次复用与流式对话断言（auth-pool-and-setup-reuse）](./auth-pool-and-setup-reuse.md) | 2026-12-11 | Lance | auth-pool、accounts、fixtures/authEnv、assert-step、run/poll、checker、packager/library、web/server、kb-sync、kb-search、skills | .auth/ 多账号会话池、单用例 authEnv 秒切验权、#snippets/ 接口前置造数、AI 流式 timeout_ms 断言与二次任务同节点复用规范（历经 5 轮 5 视角 Goldfish 评审） |
