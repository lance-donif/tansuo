import { caseKey } from "./identity.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ResolvedDefectMeta } from "./overrides.ts";
import { assertValid, validateSummaryJson, type CaseYaml, type FailureCategory, type SummaryCaseResult, type SummaryJson } from "./schemas.ts";
import { writeAtomicWithBak, writeJsonAtomic } from "./yaml-io.ts";

export interface CleanupWarning {
  case_id: string;
  message: string;
  test_prefix?: string;
}

export interface WriteRunArtifactsOptions {
  cycleStartRunIds?: ReadonlyMap<string, string> | Record<string, string>;
  resolvedDefects?: ReadonlyArray<ResolvedDefectMeta>;
  cleanupWarnings?: ReadonlyArray<CleanupWarning>;
  environmentLabel?: string;
}

export interface WrittenRunArtifacts {
  summaryPath: string;
  reportPath: string;
  bugsPath: string;
}

function getCaseFromMap(
  casesMap: ReadonlyMap<string, CaseYaml> | Record<string, CaseYaml>,
  caseId: string,
): CaseYaml | undefined {
  if (casesMap instanceof Map) {
    return casesMap.get(caseId);
  }
  return (casesMap as Record<string, CaseYaml>)[caseId];
}

function getCycleStartRunId(
  caseId: string,
  runId: string,
  mapOrRecord?: ReadonlyMap<string, string> | Record<string, string>,
): string {
  if (!mapOrRecord) return runId;
  if (mapOrRecord instanceof Map) {
    return mapOrRecord.get(caseId) ?? runId;
  }
  return (mapOrRecord as Record<string, string>)[caseId] ?? runId;
}

function formatCategoryLabel(category: FailureCategory | undefined, needsConfirm?: boolean): string {
  if (category === "suspected_bug") {
    return needsConfirm ? "疑似缺陷·待确认" : "疑似缺陷";
  }
  if (category === "locator_drift") {
    return "页面已变需重录";
  }
  if (category === "requirement_changed") {
    return "需求变更";
  }
  return needsConfirm ? "环境问题·待确认" : "环境问题";
}

function nextActionForCategory(category: FailureCategory | undefined): string {
  switch (category) {
    case "suspected_bug":
      return "提交开发排查；若为预期变更请在本地更新 YAML 并重新确认，或通过 overrides 改判。";
    case "locator_drift":
      return "使用 selector-drift-recovery 修复 action 步骤定位器并重新验证后提交。";
    case "requirement_changed":
      return "在本地更新用例 YAML 预期并重新执行 `aitest approve` 与 `aitest pack`。";
    default:
      return "检查测试环境、被测服务连通性、账号池及验证码模型状态后重跑。";
  }
}

function buildReportMarkdown(
  summary: SummaryJson,
  options?: WriteRunArtifactsOptions,
): string {
  const passRate =
    summary.stats.total > 0
      ? ((summary.stats.passed / summary.stats.total) * 100).toFixed(1)
      : "0.0";

  const lines: string[] = [
    `# AI Tester 运行报告（${summary.run_id}）`,
    "",
    "## 1. 运行概要",
    "",
    `- **run_id**: \`${summary.run_id}\``,
    `- **run_type**: \`${summary.run_type}\``,
    `- **trigger**: \`${summary.trigger}\``,
    `- **run_status**: \`${summary.run_status}\``,
    `- **总条数**: ${summary.stats.total}（通过 ${summary.stats.passed} / 失败 ${summary.stats.failed}）`,
    `- **通过率**: ${passRate}%`,
    `- **耗时**: ${(summary.duration_ms / 1000).toFixed(2)}s`,
  ];

  if (summary.aborted_batches && summary.aborted_batches.length > 0) {
    lines.push(`- **异常终止批次告警**: ${summary.aborted_batches.join(", ")}`);
  }
  if (summary.leftover_prefixes && summary.leftover_prefixes.length > 0) {
    lines.push(`- **残留数据前缀告警**: ${summary.leftover_prefixes.join(", ")}`);
  }
  if (options?.cleanupWarnings && options.cleanupWarnings.length > 0) {
    lines.push("- **清理失败告警（不覆盖主体失败归类）**:");
    for (const warn of options.cleanupWarnings) {
      const prefixInfo = warn.test_prefix ? ` [prefix: \`${warn.test_prefix}\`]` : "";
      lines.push(`  - \`${warn.case_id}\`${prefixInfo}: ${warn.message}`);
    }
  }

  lines.push(
    "",
    "## 2. 四类失败统计",
    "",
    "| 归类 | 数量 | 其中待确认 |",
    "| :--- | ---: | ---: |",
    `| 疑似缺陷 | ${summary.stats.suspected_bug} | ${summary.stats.suspected_bug_needs_confirm} |`,
    `| 页面已变需重录 | ${summary.stats.locator_drift} | 0 |`,
    `| 环境问题 | ${summary.stats.env_error} | ${summary.stats.env_error_needs_confirm} |`,
    `| 需求变更 | ${summary.stats.requirement_changed} | 0 |`,
  );

  const failedCases = summary.cases.filter((c) => c.result === "failed");
  const pendingItems = summary.cases.filter(
    (c) => (c.result === "failed" && c.needs_confirm) || !c.approved,
  );

  lines.push("", "## 3. 待确认清单", "");
  if (pendingItems.length === 0) {
    lines.push("无待确认项。");
  } else {
    for (const c of pendingItems) {
      const cycleId = getCycleStartRunId(caseKey(c.project, c.case_id), summary.run_id, options?.cycleStartRunIds);
      const snippets = c.snippets_used && c.snippets_used.length > 0 ? c.snippets_used.join(", ") : "无";
      const flags: string[] = [];
      if (!c.approved) flags.push("预期未确认");
      if (c.needs_confirm) flags.push(formatCategoryLabel(c.category, true));
      lines.push(
        `- \`${c.case_id}\` (${flags.join(" / ")}) | \`cycle_start_run_id\`: \`${cycleId}\` | 涉及知识库片段: ${snippets}`,
      );
    }
  }

  lines.push("", "## 4. 失败详情", "");
  if (failedCases.length === 0) {
    lines.push("本次运行无失败用例。");
  } else {
    for (const c of failedCases) {
      const cycleId = getCycleStartRunId(caseKey(c.project, c.case_id), summary.run_id, options?.cycleStartRunIds);
      const label = formatCategoryLabel(c.category, c.needs_confirm);
      const unconfirmedTag = c.approved ? "" : " [预期未确认]";
      const snippets = c.snippets_used && c.snippets_used.length > 0 ? c.snippets_used.join(", ") : "无";
      lines.push(
        `### ${c.case_id} — ${label}${unconfirmedTag}`,
        "",
        `- **run_id**: \`${summary.run_id}\``,
        `- **cycle_start_run_id**: \`${cycleId}\``,
        `- **项目 / 节点**: ${c.project} / \`${c.node}\``,
        `- **步骤号**: ${c.failed_step ?? "-"}`,
        `- **原因**: ${c.reason ?? "-"}`,
        `- **涉及知识库片段**: ${snippets}`,
        `- **证据**: trace=\`${c.trace_path ?? "-"}\`, screenshot=\`${c.screenshot_path ?? "-"}\``,
        `- **下一步动作**: ${nextActionForCategory(c.category)}`,
        "",
      );
    }
  }

  if (summary.broken_exports && summary.broken_exports.length > 0) {
    lines.push("## 5. 坏用例导出索引", "");
    for (const exp of summary.broken_exports) {
      lines.push(`- \`${exp.case_id}\` (${exp.project} / ${exp.owner}): \`${exp.zip_path}\``);
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function renderBugEntry(
  c: SummaryCaseResult,
  summary: SummaryJson,
  caseYaml: CaseYaml | undefined,
  options?: WriteRunArtifactsOptions,
): string[] {
  const cycleId = getCycleStartRunId(caseKey(c.project, c.case_id), summary.run_id, options?.cycleStartRunIds);
  const resolved = options?.resolvedDefects?.find(
    (d) =>
      d.project === c.project && d.case_id === c.case_id &&
      d.assert_hash === c.assert_hash &&
      d.cycle_start_run_id === cycleId,
  );
  const severity = resolved?.effective_severity ?? c.priority;
  const reproSteps = caseYaml
    ? caseYaml.steps.map((s) => `${s.no}[${s.kind}]: ${s.text}`).join(" -> ")
    : c.failed_step ?? "-";
  const expectedText = caseYaml
    ? caseYaml.expected
        .map((e) => `${e.step}:${e.target ?? "ui"}.${e.matcher}(${JSON.stringify(e.value ?? null)})`)
        .join("; ")
    : "-";
  const evidenceParts = [
    c.screenshot_path ? `screenshot: ${c.screenshot_path}` : null,
    c.trace_path ? `trace: ${c.trace_path}` : null,
  ].filter(Boolean);
  const evidence = evidenceParts.length > 0 ? evidenceParts.join(", ") : "-";
  const env = options?.environmentLabel ?? `project=${c.project}, node=${c.node}`;
  const unconfirmedFlag = c.approved ? "已确认" : "预期未确认";

  return [
    `### ${c.case_id} (${c.title})`,
    "",
    `- **case_id**: \`${c.case_id}\``,
    `- **run_id**: \`${summary.run_id}\``,
    `- **cycle_start_run_id**: \`${cycleId}\``,
    `- **severity**: ${severity}`,
    `- **env**: ${env}`,
    `- **repro_steps**: ${reproSteps}`,
    `- **expected**: ${expectedText}`,
    `- **actual**: ${c.reason ?? "Assertion failed"}`,
    `- **evidence**: ${evidence}`,
    `- **unconfirmed_flag**: ${unconfirmedFlag}`,
    "",
  ];
}

function buildBugsMarkdown(
  summary: SummaryJson,
  casesMap: ReadonlyMap<string, CaseYaml> | Record<string, CaseYaml>,
  options?: WriteRunArtifactsOptions,
): string {
  const suspected = summary.cases.filter(
    (c) => c.result === "failed" && c.category === "suspected_bug",
  );
  const directBugs = suspected.filter((c) => !c.needs_confirm);
  const confirmBugs = suspected.filter((c) => c.needs_confirm);

  const lines: string[] = [
    `# 缺陷清单 bugs.md（${summary.run_id}）`,
    "",
    `仅收录“疑似缺陷”（共 ${suspected.length} 条，其中待确认 ${confirmBugs.length} 条）。`,
    "",
    "## 疑似缺陷",
    "",
  ];

  if (directBugs.length === 0) {
    lines.push("无。", "");
  } else {
    for (const c of directBugs) {
      lines.push(...renderBugEntry(c, summary, getCaseFromMap(casesMap, caseKey(c.project, c.case_id)), options));
    }
  }

  lines.push("## 疑似缺陷·待确认", "");
  if (confirmBugs.length === 0) {
    lines.push("无。", "");
  } else {
    for (const c of confirmBugs) {
      lines.push(...renderBugEntry(c, summary, getCaseFromMap(casesMap, caseKey(c.project, c.case_id)), options));
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Validates and writes `summary.json`, `report.md`, and `bugs.md` into `outDir`.
 */
export function writeRunArtifacts(
  outDir: string,
  summary: SummaryJson,
  casesMap: ReadonlyMap<string, CaseYaml> | Record<string, CaseYaml>,
  options?: WriteRunArtifactsOptions,
): WrittenRunArtifacts {
  assertValid(validateSummaryJson, summary, "summary.json");
  mkdirSync(outDir, { recursive: true });

  const summaryPath = join(outDir, "summary.json");
  const reportPath = join(outDir, "report.md");
  const bugsPath = join(outDir, "bugs.md");

  writeJsonAtomic(summaryPath, summary);
  writeAtomicWithBak(reportPath, buildReportMarkdown(summary, options));
  writeAtomicWithBak(bugsPath, buildBugsMarkdown(summary, casesMap, options));

  return { summaryPath, reportPath, bugsPath };
}
