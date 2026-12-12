import type { coverageMatrix } from "./coverage.ts";
import { caseKey } from "./identity.ts";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import ExcelJS from "exceljs";
import type { CaseYaml, SummaryCaseResult, SummaryJson } from "./schemas.ts";

function getCaseFromMap(
  casesMap: ReadonlyMap<string, CaseYaml> | Record<string, CaseYaml>,
  caseId: string,
): CaseYaml | undefined {
  if (casesMap instanceof Map) {
    return casesMap.get(caseId);
  }
  return (casesMap as Record<string, CaseYaml>)[caseId];
}

function getAllCases(
  casesMap: ReadonlyMap<string, CaseYaml> | Record<string, CaseYaml>,
): CaseYaml[] {
  if (casesMap instanceof Map) {
    return [...casesMap.values()];
  }
  return Object.values(casesMap as Record<string, CaseYaml>);
}

function formatSteps(caseYaml: CaseYaml | undefined): string {
  if (!caseYaml) return "";
  return caseYaml.steps.map((s) => `${s.no} [${s.kind}] ${s.text}`).join("\n");
}

function formatExpected(caseYaml: CaseYaml | undefined): string {
  if (!caseYaml) return "";
  return caseYaml.expected
    .map((e) => `${e.step}: ${e.target ? `${e.target} ` : ""}${e.matcher}(${JSON.stringify(e.value ?? null)})`)
    .join("\n");
}

function formatCategory(res: SummaryCaseResult): string {
  if (res.result === "passed") return "passed";
  switch (res.category) {
    case "suspected_bug":
      return res.needs_confirm ? "疑似缺陷·待确认" : "疑似缺陷";
    case "locator_drift":
      return "页面已变需重录";
    case "requirement_changed":
      return "需求变更";
    default:
      return res.needs_confirm ? "环境问题·待确认" : "环境问题";
  }
}

/**
 * Exports a read-only `cases_<run_id>.xlsx` workbook containing:
 * - `Cases`: 15 columns (`run_id`, `case_id`, `title`, `project`, `node`, `method`,
 *   `requirement`, `priority`, `preconditions`, `steps`, `expected`, `automation`,
 *   `owner`, `result`, `category`)
 * - `Meta`: run metadata and pairwise PICT model/seed mappings.
 */
export async function writeCasesExcel(
  filePath: string,
  summary: SummaryJson,
  casesMap: ReadonlyMap<string, CaseYaml> | Record<string, CaseYaml>,
  matrix: ReturnType<typeof coverageMatrix> = [],
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const casesSheet = workbook.addWorksheet("Cases");

  casesSheet.columns = [
    { header: "run_id", key: "run_id", width: 22 },
    { header: "case_id", key: "case_id", width: 24 },
    { header: "title", key: "title", width: 32 },
    { header: "project", key: "project", width: 14 },
    { header: "node", key: "node", width: 22 },
    { header: "method", key: "method", width: 12 },
    { header: "requirement", key: "requirement", width: 16 },
    { header: "priority", key: "priority", width: 10 },
    { header: "preconditions", key: "preconditions", width: 28 },
    { header: "steps", key: "steps", width: 42 },
    { header: "expected", key: "expected", width: 38 },
    { header: "automation", key: "automation", width: 12 },
    { header: "owner", key: "owner", width: 14 },
    { header: "result", key: "result", width: 14 },
    { header: "category", key: "category", width: 18 },
  ];

  const seenCaseIds = new Set<string>();
  for (const res of summary.cases) {
    seenCaseIds.add(caseKey(res.project, res.case_id));
    const yaml = getCaseFromMap(casesMap, caseKey(res.project, res.case_id));
    casesSheet.addRow({
      run_id: summary.run_id,
      case_id: res.case_id,
      title: res.title,
      project: res.project,
      node: res.node,
      method: res.method,
      requirement: yaml?.requirement ?? "-",
      priority: res.priority,
      preconditions: yaml ? yaml.preconditions.join("; ") : "",
      steps: formatSteps(yaml),
      expected: formatExpected(yaml),
      automation: yaml?.automation ?? "auto",
      owner: res.owner,
      result: res.approved ? res.result : `${res.result} (预期未确认)`,
      category: formatCategory(res),
    });
  }

  for (const yaml of getAllCases(casesMap)) {
    if (seenCaseIds.has(caseKey(yaml.project, yaml.id))) continue;
    casesSheet.addRow({
      run_id: summary.run_id,
      case_id: yaml.id,
      title: yaml.title,
      project: yaml.project,
      node: yaml.node,
      method: yaml.method,
      requirement: yaml.requirement,
      priority: yaml.priority,
      preconditions: yaml.preconditions.join("; "),
      steps: formatSteps(yaml),
      expected: formatExpected(yaml),
      automation: yaml.automation,
      owner: yaml.owner,
      result: yaml.automation === "manual" ? "manual" : "not_run",
      category: "-",
    });
  }

  if (matrix.length) {
    const sheet = workbook.addWorksheet("需求覆盖矩阵");
    sheet.addRow(["项目", "需求编号", "需求", "来源", "本批用例", "通过数", "本批已确认且全部通过"]);
    for (const item of matrix) {
      sheet.addRow([item.project, item.id, item.title, item.source, item.cases.join(", ") || "本批无用例",
        item.passed, item.verified ? "是" : "否"]);
    }
    sheet.columns.forEach(column => { column.width = 24; });
    sheet.views = [{state:"frozen", ySplit:1}];
  }

  const metaSheet = workbook.addWorksheet("Meta");
  metaSheet.columns = [
    { header: "key", key: "key", width: 24 },
    { header: "value", key: "value", width: 40 },
    { header: "extra", key: "extra", width: 24 },
  ];
  metaSheet.addRow({ key: "run_id", value: summary.run_id, extra: "" });
  metaSheet.addRow({ key: "run_type", value: summary.run_type, extra: "" });
  metaSheet.addRow({ key: "trigger", value: summary.trigger, extra: "" });
  metaSheet.addRow({ key: "executed_at", value: summary.started_at, extra: "" });

  for (const yaml of getAllCases(casesMap)) {
    if (yaml.pict) {
      metaSheet.addRow({
        key: `pict:${yaml.id}`,
        value: yaml.pict.model,
        extra: String(yaml.pict.seed),
      });
    }
  }

  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  await workbook.xlsx.writeFile(tmpPath);
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}
