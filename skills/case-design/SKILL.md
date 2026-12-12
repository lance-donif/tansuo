---
name: case-design
description: >-
  Design structured test cases covering CRUD, boundary values, orthogonal arrays
  (via pict-test-designer and PICT), and state linkage, outputting canonical
  YAML case files under cases/<project>/<node path>/<case_id>.yaml.
user-invocable: true
---

# 用例设计技能（Case Design）

本技能负责把需求文档或测试目标拆解为结构化测试用例，并写入唯一真源 `cases/<项目>/<节点路径>/<用例ID>.yaml`。**禁止将 Excel 作为真源**（Excel 由 `aitest run` 单向只读生成）。

## 必选覆盖的四种设计方法

每次需求或功能点拆解必须显式评估以下四类方法（并在 YAML 的 `method` 字段准确标注）：

1. **增删改查（`crud`）**：新增、查询（空/多条件/分页）、编辑（部分/全字段）、删除（含关联校验与二次确认）及异常反向输入。
2. **边界值（`boundary`）**：数值极值（min-1、min、min+1、max-1、max、max+1）、字符串长度边界、日期跨度、空值/特殊字符。
3. **正交组合（`pairwise`）**：
   * 遇到多条件筛选、多状态表单组合时，调用 `pict-test-designer` 分析参数、等价类取值与约束规则。
   * 生成 PICT 模型文件保存于 `cases/<项目>/pict/<模型名>.txt`，使用本机 PICT CLI 生成组合，并将 `{model, seed}` 写入每条生成用例的 YAML `pict` 字段以保证可复现。
   * 禁止手写正交算法。
4. **状态联动（`state`）**：覆盖业务状态机流转（例如 待提交 → 待审核 → 已通过/已驳回）、联动禁用/显隐控件、多角色权限差异（在 YAML 中标注 `account_role`）。

## YAML 真源规范（`schema_version: 1`）

```yaml
schema_version: 1
id: <project>-<module>-<seq>      # 由项目+模块+序号组成，避免与同事冲突
title: 清晰的中文用例标题
project: crm
node: crm.order_list              # 优先从 meta/nodes.yaml 选已有节点 ID
method: crud | boundary | pairwise | state
automation: auto | manual         # 无法自动化的深度跨系统用例标 manual
requirement: REQ-123              # 需求编号或 "URL+一句话" 摘要
owner: <当前提交人>
priority: P0 | P1 | P2
flow: {mode: ui, timeout_ms: 120000}
account_role: normal              # 可选，匹配 accounts.yaml 中的 role
extra_roles: [auditor]            # 仅跨账号用例声明，角色列表非空且唯一
preconditions: [已登录]
pict: {model: pict/order_filter.txt, seed: 42}   # 仅 method: pairwise 时填写
steps:
  - {no: S1, kind: action, text: 打开订单列表页}
  - {no: S2, kind: action, text: 状态选择"待审核"}
  - {no: S3, kind: assert, text: 列表只显示 3 条待审核订单}
expected:
  - {step: S3, matcher: toHaveCount, value: 3}
```

## 约束与禁区

*   每条 `expected` 必须明确 `step`（指向 `kind: assert` 步骤）、`matcher` 与精确 `value`（严禁写“显示正常”“提示友好”等模糊描述）。
*   涉及动态造数断言时，在 `expected.value` 中使用 `{{testPrefix}}` 占位符。
*   `automation: manual` 的用例不写 `.spec.ts`，仅进入本地 Excel 评审文档，不参与打包入库。

## 独立前置与流式对话

编辑用例在 S1（action）调用 `#snippets/seed-*`，以 `testPrefix` 造数并取得 ID，结束后在 `test.afterEach` 用接口清理。需要另一身份验权时，主账号由 `account_role` 指定，附加账号由 `extra_roles` 指定，使用 `authEnv.useContext(role)` 打开隔离页面。

流式对话用三个步骤区分提交失败、思考失败和正文不符。S2 可向 `assertStep` 传入对话容器，使用相对选择器检查完成标识和错误提示。

```yaml
steps:
  - {no: S1, kind: action, text: 提交问题}
  - {no: S2, kind: assert, text: 思考完成且无错误提示}
  - {no: S3, kind: assert, text: 校验回答正文}
expected:
  - {step: S2, target: ".thinking-done", matcher: toBeVisible, timeout_ms: 45000}
  - {step: S2, target: ".error", matcher: toBeHidden}
  - {step: S3, matcher: toContainText, value: "已完成"}
```
