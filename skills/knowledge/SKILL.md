---
name: knowledge
description: >-
  Manage the project file-based knowledge base under kb/<project>/ (Markdown
  glossary & component recipes with YAML frontmatter, plus #snippets/*.ts)
  indexed offline with minisearch and Node 26 Intl.Segmenter.
user-invocable: true
---

# 项目文件型知识库技能（Knowledge Base）

本技能管理各被测项目的内部知识沉淀，解决内部页面写法特殊、专有名词多、AI 每次重头摸索的问题。**用户不需要事先提供任何代码或文档**，缺失信息向用户询问后沉淀进本知识库。

## 文件组织（纯文本真源，不放 SQLite 到共享盘）

每个项目在本地 `kb/<项目>/`（共享目录权威副本在 `meta/kb/<项目>/`）采用以下文件结构：

```text
kb/<项目>/
├── glossary/              # 专有名词（一词条或一主题一个 Markdown，含 YAML Frontmatter）
│   └── <term>.md          # 字段：id, term, aliases[], meaning, module, updated_at
├── cases_index.json       # sync 从团队库生成的只读用例索引
├── components/            # 内部非标 UI 组件操作配方
│   └── <component>.md     # 字段：id, component, selector_pattern, snippet_ref, caveats
└── snippets/              # 可复用 Playwright 确定性步骤片段
    └── <name>.ts          # 标准 TypeScript 函数，供脚本通过 #snippets/<name> 引用
```

## 读取与检索规则

1. **探索前先同步与检索**：
   * 先运行 `aitest sync` 将 `meta/kb/<项目>/` 只读拉取到本地 `kb/<项目>/`。
   * 检索内部专有名词、组件操作方法与已有片段时，优先调用 `aitest kb-search <项目> "<关键词>" --include-cases --node <node_id>`（底层使用 `minisearch` + Node 26 `Intl.Segmenter('zh-CN')` + 内部词表优先匹配，全内存毫秒级检索，离线零依赖），再按返回路径直接读取对应 `.md` 或 `.ts` 文件。
2. **优先复用已有片段**：命中现成组件配方或步骤片段时，在 `.spec.ts` 中通过 `#snippets/<name>` 直接引用，不重复手写脆弱选择器。

## 写入与团队同步规则

*   **本地可写，共享目录禁止直写**：AI 只能写入本地 `kb/<项目>/`（写完可立即被 `aitest kb-search` 检索）。
*   **单点合入共享库**：新沉淀或修复过的词条、组件配方与 `snippets/*.ts` 通过 `aitest pack` 打入用例包的 `kb_delta/`，仅当包内至少有一条自动化用例通过白名单校验与试跑门禁后，由 `aitest poll` 持 `poll.lock` 原子合入 `meta/kb/<项目>/`（写前留 `.bak`）。
*   **过期片段更新**：当 `report.md` 指出某条“页面已变需重录”的用例引用了某个片段时，探索修复后同步更新本地 `kb/<项目>/snippets/<name>.ts` 与 `components/*.md`，随下次 `aitest pack` 闭环更新。

## 登录与造数片段契约

- 登录片段统一导出 `export async function run(ctx: AuthSnippetContext): Promise<void>`。从 `ai-tester/fixtures` 导入该类型。`ctx` 提供 `baseUrl`、`account`、`context`、`page`、`request` 和 `captcha`。优先使用接口登录，在网页存储令牌前先 `await ctx.page.goto('/')`。
- 造数片段按业务命名，例如 `export async function seedItem(request: APIRequestContext, testPrefix: string): Promise<string>`，返回新增记录 ID。将清理方法与造数方法放在同一片段，供用例的 `test.afterEach` 调用。
- 首段 JSDoc 写明模块、角色、用途、输入和返回值。例如 `/** 商品列表：创建带前缀的私有书目，返回 bookId，供编辑和权限用例使用。 */`。同节点用例命中的 `snippets_used` 可用于定位已有片段。
- 更新共有片段时同步 `kb/<project>/snippets/` 和 `kb/<project>/kb_delta/snippets/`。配置的登录片段及依赖会自动进入 `kb_delta/snippets/`，显式提交的同名增量优先。
