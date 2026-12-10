import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import ExcelJS from "exceljs";
import { stringify as stringifyYaml } from "yaml";
import { runCli } from "../../src/cli/index.ts";
import { discoverCasesFromDir } from "../../src/cli/commands/run.ts";
import { groupCasesByAccountBatch, type AccountEntry } from "../../src/core/accounts.ts";
import { classifyFailure } from "../../src/core/classifier.ts";
import { writeCasesExcel } from "../../src/core/excel.ts";
import type { ResolvedDefectMeta } from "../../src/core/overrides.ts";
import { writeRunArtifacts } from "../../src/core/reporter.ts";
import {
  assertValid,
  validateSummaryJson,
  type CaseYaml,
  type SummaryCaseResult,
  type SummaryJson,
} from "../../src/core/schemas.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const CLI_ENTRY_PATH = join(REPO_ROOT, "src", "cli", "index.ts");
const FIXTURES_ENTRY_PATH = join(REPO_ROOT, "src", "fixtures", "index.ts").replaceAll("\\", "/");

const EXPECTED_EXCEL_HEADERS = [
  "run_id",
  "case_id",
  "title",
  "project",
  "node",
  "method",
  "requirement",
  "priority",
  "preconditions",
  "steps",
  "expected",
  "automation",
  "owner",
  "result",
  "category",
];

function makeCaseYaml(overrides: Partial<CaseYaml> & { id: string }): CaseYaml {
  return {
    schema_version: 1,
    id: overrides.id,
    title: overrides.title ?? `Title for ${overrides.id}`,
    project: overrides.project ?? "crm",
    node: overrides.node ?? "crm.order_list",
    method: overrides.method ?? "crud",
    automation: overrides.automation ?? "auto",
    requirement: overrides.requirement ?? "REQ-100",
    owner: overrides.owner ?? "alice",
    priority: overrides.priority ?? "P1",
    ...(overrides.account_role ? { account_role: overrides.account_role } : {}),
    preconditions: overrides.preconditions ?? ["User is logged in"],
    ...(overrides.pict ? { pict: overrides.pict } : {}),
    steps: overrides.steps ?? [
      { no: "S1", kind: "action", text: "Open orders endpoint" },
      { no: "S2", kind: "assert", text: "Verify response code is 0" },
    ],
    expected: overrides.expected ?? [
      { step: "S2", target: "status", matcher: "toBe", value: 200 },
      { step: "S2", target: "json:$.code", matcher: "toBe", value: 0 },
    ],
  };
}

function makeApiSpecSource(endpointPath: string): string {
  return [
    `import { test } from ${JSON.stringify(FIXTURES_ENTRY_PATH)};`,
    "",
    `test("api case", async ({ request, assertStep }) => {`,
    `  const res = await test.step("S1", async () => {`,
    `    return await request.get(${JSON.stringify(endpointPath)});`,
    `  });`,
    `  await test.step("S2", async () => {`,
    `    await assertStep("S2", res);`,
    `  });`,
    `});`,
    "",
  ].join("\n");
}

function writeCaseFiles(
  rootDir: string,
  caseYaml: CaseYaml,
  specSource?: string,
): { yamlPath: string; specPath?: string } {
  const caseDir = join(rootDir, "cases", caseYaml.project);
  mkdirSync(caseDir, { recursive: true });
  const yamlPath = join(caseDir, `${caseYaml.id}.yaml`);
  writeFileSync(yamlPath, stringifyYaml(caseYaml), "utf8");
  if (specSource !== undefined) {
    const specPath = join(caseDir, `${caseYaml.id}.spec.ts`);
    writeFileSync(specPath, specSource, "utf8");
    return { yamlPath, specPath };
  }
  return { yamlPath };
}

function writeTestConfigAndAccounts(
  rootDir: string,
  baseUrl: string,
  accounts: AccountEntry[],
): { configPath: string; accountsPath: string } {
  const accountsPath = join(rootDir, "accounts.yaml");
  writeFileSync(
    accountsPath,
    stringifyYaml({
      schema_version: 1,
      slices: {
        default: accounts,
      },
    }),
    "utf8",
  );

  const configPath = join(rootDir, "aitest.config.yaml");
  writeFileSync(
    configPath,
    stringifyYaml({
      schema_version: 1,
      projects: {
        crm: { base_url: baseUrl },
      },
      results_dir: join(rootDir, "out"),
      shared_dir: "",
      library_dir: join(rootDir, "library"),
      kb_dir: join(rootDir, "kb"),
      accounts_file: accountsPath,
      account_pool_slice: "default",
      run_timeout_ms: 60_000,
    }),
    "utf8",
  );

  return { configPath, accountsPath };
}

function startLocalApiServer(): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolveReady, rejectReady) => {
    const server = createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/ok") {
        res.statusCode = 200;
        res.end(JSON.stringify({ code: 0, status: "ok" }));
        return;
      }
      if (req.url === "/bug") {
        res.statusCode = 200;
        res.end(JSON.stringify({ code: 99, status: "broken" }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ code: 404 }));
    });

    server.on("error", rejectReady);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        rejectReady(new Error("Failed to bind local test server"));
        return;
      }
      resolveReady({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolveDone) => {
    server.close(() => resolveDone());
  });
}

function readRowValues(row: ExcelJS.Row, columnCount: number): unknown[] {
  const values: unknown[] = [];
  for (let col = 1; col <= columnCount; col += 1) {
    values.push(row.getCell(col).value);
  }
  return values;
}

describe("local-run integration", () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "aitest-local-run-"));
  });

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  describe("1. local batching & reporting flow", () => {
    it("groups automated cases by (project, account_role), includes shared accounts, collects missing, and omits manual cases", () => {
      const cases: CaseYaml[] = [
        makeCaseYaml({ id: "crm-normal-1", project: "crm", account_role: "normal" }),
        makeCaseYaml({ id: "crm-normal-2", project: "crm" }), // defaults to "normal"
        makeCaseYaml({ id: "crm-admin-1", project: "crm", account_role: "admin" }),
        makeCaseYaml({ id: "erp-missing-1", project: "erp", account_role: "auditor" }),
        makeCaseYaml({
          id: "crm-manual-1",
          project: "crm",
          automation: "manual",
          account_role: "auditor",
        }),
      ];

      const accounts: AccountEntry[] = [
        { name: "crm-u1", project: "crm", role: "normal", user: "u1", password: "p1" },
        { name: "shared-u1", project: "shared", role: "normal", user: "s1", password: "ps1" },
        { name: "crm-adm", project: "crm", role: "admin", user: "a1", password: "pa1" },
      ];

      const result = groupCasesByAccountBatch(cases, accounts);

      assert.equal(result.batches.length, 2);
      const normalBatch = result.batches.find(
        (b) => b.project === "crm" && b.accountRole === "normal",
      );
      assert.ok(normalBatch);
      assert.deepEqual(
        normalBatch.cases.map((c) => c.id),
        ["crm-normal-1", "crm-normal-2"],
      );
      assert.equal(normalBatch.workers, 2);
      assert.deepEqual(
        normalBatch.accounts.map((a) => a.name),
        ["crm-u1", "shared-u1"],
      );

      const adminBatch = result.batches.find(
        (b) => b.project === "crm" && b.accountRole === "admin",
      );
      assert.ok(adminBatch);
      assert.equal(adminBatch.workers, 1);
      assert.deepEqual(
        adminBatch.cases.map((c) => c.id),
        ["crm-admin-1"],
      );

      assert.equal(result.missing.length, 1);
      assert.equal(result.missing[0].caseYaml.id, "erp-missing-1");
      assert.equal(result.missing[0].accountRole, "auditor");

      // Manual case must not appear in either batches or missing
      const batchedIds = result.batches.flatMap((b) => b.cases.map((c) => c.id));
      const missingIds = result.missing.map((m) => m.caseYaml.id);
      assert.equal(batchedIds.includes("crm-manual-1"), false);
      assert.equal(missingIds.includes("crm-manual-1"), false);
    });

    it("classifies failures, writes report.md/bugs.md/summary.json, and exports cases_<run_id>.xlsx", async () => {
      const runId = "run_local_20261210_01";
      const outDir = join(tempDir, "out", runId);

      const casePassUnconfirmed = makeCaseYaml({
        id: "crm-pass-unconfirmed",
        title: "Pass but unapproved",
        priority: "P2",
      });
      const caseBugDirect = makeCaseYaml({
        id: "crm-bug-direct",
        title: "Order status mismatch",
        priority: "P1",
      });
      const caseBugConfirm = makeCaseYaml({
        id: "crm-bug-confirm",
        title: "Server 502 on submit",
        priority: "P2",
      });
      const caseDrift = makeCaseYaml({
        id: "crm-action-drift",
        title: "Button locator changed",
        priority: "P1",
      });
      const caseEnv = makeCaseYaml({
        id: "crm-env-error",
        title: "Login fixture EnvError",
        priority: "P0",
      });
      const casePairwiseManual = makeCaseYaml({
        id: "crm-pairwise-manual",
        title: "Manual pairwise review matrix",
        method: "pairwise",
        automation: "manual",
        priority: "P1",
        pict: { model: "pict/order_filter.txt", seed: 42 },
      });

      const casesMap = new Map<string, CaseYaml>([
        [casePassUnconfirmed.id, casePassUnconfirmed],
        [caseBugDirect.id, caseBugDirect],
        [caseBugConfirm.id, caseBugConfirm],
        [caseDrift.id, caseDrift],
        [caseEnv.id, caseEnv],
        [casePairwiseManual.id, casePairwiseManual],
      ]);

      const bugDirectCls = classifyFailure({
        status: "failed",
        failedStepNo: "S2",
        failedStepKind: "assert",
        diagnosticCountZero: false,
        errorMessage: "Expected code 0, received 1",
      });
      assert.equal(bugDirectCls.category, "suspected_bug");
      assert.equal(bugDirectCls.needs_confirm, false);
      assert.equal(bugDirectCls.in_bugs_md, true);

      const bugConfirmCls = classifyFailure({
        status: "failed",
        failedStepNo: "S2",
        failedStepKind: "assert",
        apiStatus: 502,
      });
      assert.equal(bugConfirmCls.category, "suspected_bug");
      assert.equal(bugConfirmCls.needs_confirm, true);
      assert.equal(bugConfirmCls.in_bugs_md, true);

      const driftCls = classifyFailure({
        status: "failed",
        failedStepNo: "S1",
        failedStepKind: "action",
        errorMessage: "locator.click: Timeout 5000ms exceeded",
        bodyPassed: false,
        afterEachError: "cleanup DELETE failed",
      });
      assert.equal(driftCls.category, "locator_drift");
      assert.equal(driftCls.in_bugs_md, false);
      assert.match(driftCls.after_each_warning ?? "", /cleanup DELETE failed/);

      const envCls = classifyFailure({
        status: "failed",
        isEnvError: true,
        failedStepNo: "S1",
        failedStepKind: "action",
        errorMessage: "EnvError: captcha service unavailable",
      });
      assert.equal(envCls.category, "env_error");
      assert.equal(envCls.needs_confirm, false);
      assert.equal(envCls.in_bugs_md, false);

      const summaryCases: SummaryCaseResult[] = [
        {
          case_id: casePassUnconfirmed.id,
          project: casePassUnconfirmed.project,
          node: casePassUnconfirmed.node,
          title: casePassUnconfirmed.title,
          method: casePassUnconfirmed.method,
          priority: casePassUnconfirmed.priority,
          owner: casePassUnconfirmed.owner,
          assert_hash: "hash-pass-1",
          approved: false,
          result: "passed",
          duration_ms: 120,
          snippets_used: ["login"],
          navigations: ["/orders"],
        },
        {
          case_id: caseBugDirect.id,
          project: caseBugDirect.project,
          node: caseBugDirect.node,
          title: caseBugDirect.title,
          method: caseBugDirect.method,
          priority: caseBugDirect.priority,
          owner: caseBugDirect.owner,
          assert_hash: "hash-bug-direct",
          approved: true,
          result: "failed",
          category: bugDirectCls.category,
          needs_confirm: bugDirectCls.needs_confirm,
          failed_step: "S2",
          reason: bugDirectCls.reason,
          duration_ms: 210,
          trace_path: `artifacts/${caseBugDirect.id}/trace.zip`,
          screenshot_path: `artifacts/${caseBugDirect.id}/fail.png`,
          snippets_used: ["login", "order_helpers"],
          navigations: ["/orders"],
        },
        {
          case_id: caseBugConfirm.id,
          project: caseBugConfirm.project,
          node: caseBugConfirm.node,
          title: caseBugConfirm.title,
          method: caseBugConfirm.method,
          priority: caseBugConfirm.priority,
          owner: caseBugConfirm.owner,
          assert_hash: "hash-bug-confirm",
          approved: false,
          result: "failed",
          category: bugConfirmCls.category,
          needs_confirm: bugConfirmCls.needs_confirm,
          failed_step: "S2",
          reason: bugConfirmCls.reason,
          duration_ms: 190,
          snippets_used: [],
          navigations: [],
        },
        {
          case_id: caseDrift.id,
          project: caseDrift.project,
          node: caseDrift.node,
          title: caseDrift.title,
          method: caseDrift.method,
          priority: caseDrift.priority,
          owner: caseDrift.owner,
          assert_hash: "hash-drift",
          approved: true,
          result: "failed",
          category: driftCls.category,
          needs_confirm: driftCls.needs_confirm,
          failed_step: "S1",
          reason: driftCls.reason,
          duration_ms: 300,
          snippets_used: [],
          navigations: [],
        },
        {
          case_id: caseEnv.id,
          project: caseEnv.project,
          node: caseEnv.node,
          title: caseEnv.title,
          method: caseEnv.method,
          priority: caseEnv.priority,
          owner: caseEnv.owner,
          assert_hash: "hash-env",
          approved: true,
          result: "failed",
          category: envCls.category,
          needs_confirm: envCls.needs_confirm,
          failed_step: "S1",
          reason: envCls.reason,
          duration_ms: 80,
          snippets_used: [],
          navigations: [],
        },
      ];

      const summary: SummaryJson = {
        schema_version: 1,
        run_id: runId,
        run_type: "rerun",
        trigger: "manual",
        run_status: "completed",
        started_at: "2026-12-10T10:00:00.000Z",
        finished_at: "2026-12-10T10:00:05.000Z",
        duration_ms: 5000,
        projects: ["crm"],
        stats: {
          total: 5,
          passed: 1,
          failed: 4,
          env_error: 1,
          env_error_needs_confirm: 0,
          locator_drift: 1,
          suspected_bug: 2,
          suspected_bug_needs_confirm: 1,
          requirement_changed: 0,
        },
        cases: summaryCases,
      };

      const cycleStartRunIds = new Map<string, string>([
        [caseBugDirect.id, "run_cycle_start_001"],
        [caseBugConfirm.id, runId],
      ]);

      const resolvedDefects: ResolvedDefectMeta[] = [
        {
          case_id: caseBugDirect.id,
          project: "crm",
          assert_hash: "hash-bug-direct",
          cycle_start_run_id: "run_cycle_start_001",
          last_run_id: runId,
          active: true,
          effective_severity: "P0",
          decision: "confirmed_bug",
        },
      ];

      const written = writeRunArtifacts(outDir, summary, casesMap, {
        cycleStartRunIds,
        resolvedDefects,
        cleanupWarnings: [
          {
            case_id: caseDrift.id,
            message: driftCls.after_each_warning ?? "cleanup failed",
          },
        ],
      });

      const xlsxPath = join(outDir, `cases_${runId}.xlsx`);
      await writeCasesExcel(xlsxPath, summary, casesMap);

      // Verify summary.json
      const parsedSummary = assertValid(
        validateSummaryJson,
        JSON.parse(readFileSync(written.summaryPath, "utf8")) as unknown,
        written.summaryPath,
      );
      assert.equal(parsedSummary.run_id, runId);
      assert.equal(parsedSummary.stats.suspected_bug, 2);

      // Verify report.md
      const reportMd = readFileSync(written.reportPath, "utf8");
      assert.match(reportMd, new RegExp(runId));
      assert.match(reportMd, /## 2\. 四类失败统计/);
      assert.match(reportMd, /## 3\. 待确认清单/);
      assert.match(reportMd, /## 4\. 失败详情/);
      assert.match(reportMd, new RegExp(`${casePassUnconfirmed.id}.*预期未确认`));
      assert.match(reportMd, new RegExp(`${caseBugConfirm.id}.*预期未确认`));
      assert.match(reportMd, new RegExp(`### ${caseBugConfirm.id}.*\\[预期未确认\\]`));
      assert.match(reportMd, /run_cycle_start_001/);
      assert.match(reportMd, /清理失败告警/);

      // Verify bugs.md only contains suspected bugs with cycle_start_run_id
      const bugsMd = readFileSync(written.bugsPath, "utf8");
      assert.match(bugsMd, /## 疑似缺陷/);
      assert.match(bugsMd, /## 疑似缺陷·待确认/);
      assert.match(bugsMd, new RegExp(`### ${caseBugDirect.id}`));
      assert.match(bugsMd, new RegExp(`### ${caseBugConfirm.id}`));
      assert.match(bugsMd, /\*\*cycle_start_run_id\*\*: `run_cycle_start_001`/);
      assert.match(bugsMd, new RegExp(`\\*\\*cycle_start_run_id\\*\\*: \`${runId}\``));
      assert.match(bugsMd, /\*\*severity\*\*: P0/);
      assert.match(bugsMd, /\*\*unconfirmed_flag\*\*: 已确认/);
      assert.match(bugsMd, /\*\*unconfirmed_flag\*\*: 预期未确认/);

      assert.equal(bugsMd.includes(casePassUnconfirmed.id), false);
      assert.equal(bugsMd.includes(caseDrift.id), false);
      assert.equal(bugsMd.includes(caseEnv.id), false);
      assert.equal(bugsMd.includes(casePairwiseManual.id), false);

      // Verify cases_<run_id>.xlsx via exceljs
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(xlsxPath);

      assert.deepEqual(
        workbook.worksheets.map((s) => s.name),
        ["Cases", "Meta"],
      );

      const casesSheet = workbook.getWorksheet("Cases");
      assert.ok(casesSheet);
      assert.equal(casesSheet.columnCount, 15);
      const headerRow = readRowValues(casesSheet.getRow(1), 15);
      assert.deepEqual(headerRow, EXPECTED_EXCEL_HEADERS);

      // 1 header + 5 executed + 1 manual case in casesMap = 7 rows
      assert.equal(casesSheet.rowCount, 7);

      const rowsByCaseId = new Map<string, unknown[]>();
      for (let r = 2; r <= casesSheet.rowCount; r += 1) {
        const rowVals = readRowValues(casesSheet.getRow(r), 15);
        rowsByCaseId.set(String(rowVals[1]), rowVals);
      }

      const passUnconfirmedRow = rowsByCaseId.get(casePassUnconfirmed.id);
      assert.ok(passUnconfirmedRow);
      assert.equal(passUnconfirmedRow[0], runId);
      assert.equal(passUnconfirmedRow[13], "passed (预期未确认)");
      assert.equal(passUnconfirmedRow[14], "passed");

      const bugConfirmRow = rowsByCaseId.get(caseBugConfirm.id);
      assert.ok(bugConfirmRow);
      assert.equal(bugConfirmRow[13], "failed (预期未确认)");
      assert.equal(bugConfirmRow[14], "疑似缺陷·待确认");

      const manualRow = rowsByCaseId.get(casePairwiseManual.id);
      assert.ok(manualRow);
      assert.equal(manualRow[11], "manual");
      assert.equal(manualRow[13], "manual");
      assert.equal(manualRow[14], "-");

      const metaSheet = workbook.getWorksheet("Meta");
      assert.ok(metaSheet);
      const metaEntries = new Map<string, { value: unknown; extra: unknown }>();
      for (let r = 2; r <= metaSheet.rowCount; r += 1) {
        const row = metaSheet.getRow(r);
        metaEntries.set(String(row.getCell(1).value), {
          value: row.getCell(2).value,
          extra: row.getCell(3).value,
        });
      }

      assert.equal(metaEntries.get("run_id")?.value, runId);
      assert.equal(metaEntries.get("run_type")?.value, "rerun");
      assert.equal(metaEntries.get("trigger")?.value, "manual");
      assert.equal(metaEntries.get("executed_at")?.value, summary.started_at);
      assert.equal(metaEntries.get(`pict:${casePairwiseManual.id}`)?.value, "pict/order_filter.txt");
      assert.equal(metaEntries.get(`pict:${casePairwiseManual.id}`)?.extra, "42");
    });
  });

  describe("2. non-TTY aitest approve rejection", () => {
    it("rejects non-TTY execution via CLI process with exit code 1 and writes no approval file", () => {
      const caseYaml = makeCaseYaml({ id: "crm-approve-001" });
      writeCaseFiles(tempDir, caseYaml, makeApiSpecSource("/ok"));

      const child = spawnSync(
        process.execPath,
        [CLI_ENTRY_PATH, "approve", "crm/crm-approve-001", "--root", tempDir],
        {
          cwd: tempDir,
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
          input: "yes\n",
        },
      );

      assert.equal(child.status, 1);
      assert.match(child.stderr, /Interactive TTY/);
      assert.equal(
        existsSync(join(tempDir, "approvals", "crm", "crm-approve-001.json")),
        false,
      );
    });

    it("rejects programmatically via runCli when stdin/stdout are non-TTY", async () => {
      const caseYaml = makeCaseYaml({ id: "crm-approve-002" });
      writeCaseFiles(tempDir, caseYaml, makeApiSpecSource("/ok"));

      const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
      const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
      Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
      Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });

      try {
        const code = await runCli(["approve", "crm/crm-approve-002", "--root", tempDir]);
        assert.equal(code, 1);
        assert.equal(
          existsSync(join(tempDir, "approvals", "crm", "crm-approve-002.json")),
          false,
        );
      } finally {
        if (stdinDesc) {
          Object.defineProperty(process.stdin, "isTTY", stdinDesc);
        } else {
          delete (process.stdin as { isTTY?: boolean }).isTTY;
        }
        if (stdoutDesc) {
          Object.defineProperty(process.stdout, "isTTY", stdoutDesc);
        } else {
          delete (process.stdout as { isTTY?: boolean }).isTTY;
        }
      }
    });
  });

  describe("3. exit code 0 / 1 / 2 semantics and manual case omission", () => {
    it("omits automation=manual cases from discoverCasesFromDir and returns exit code 1 when only manual cases exist", async () => {
      const { configPath } = writeTestConfigAndAccounts(tempDir, "http://127.0.0.1:1", [
        { name: "acc-1", project: "crm", role: "normal", user: "u1", password: "p1" },
      ]);

      const manualWithoutSpec = makeCaseYaml({
        id: "crm-manual-only-1",
        automation: "manual",
      });
      const manualEvenWithSpec = makeCaseYaml({
        id: "crm-manual-only-2",
        automation: "manual",
      });
      writeCaseFiles(tempDir, manualWithoutSpec);
      writeCaseFiles(tempDir, manualEvenWithSpec, makeApiSpecSource("/ok"));

      const discovered = discoverCasesFromDir(tempDir, {
        schema_version: 1,
        projects: { crm: { base_url: "http://127.0.0.1:1" } },
        results_dir: join(tempDir, "out"),
        shared_dir: "",
        library_dir: join(tempDir, "library"),
        kb_dir: join(tempDir, "kb"),
        accounts_file: join(tempDir, "accounts.yaml"),
        account_pool_slice: "default",
        browser_executable_path: "",
        captcha_model_path: "",
        run_timeout_ms: 60_000,
        retention_full_runs: 30,
        approvers: [],
        serve: { host: "127.0.0.1", port: 3780 },
        metrics: { minutes_per_case: 5 },
        dsh: { max_tokens_per_explore: 100_000, max_duration_ms: 600_000 },
        ai: {
          enabled: false,
          base_url: "",
          api_key: "",
          model: "",
          max_cases_per_run: 10,
          max_tokens_per_run: 50_000,
        },
      });
      assert.equal(discovered.length, 0);

      const exitCode = await runCli(["--config", configPath, "run", tempDir]);
      assert.equal(exitCode, 1);
    });

    it("returns exit code 0 when automated cases pass while omitting manual cases from execution", async () => {
      const { server, baseUrl } = await startLocalApiServer();
      try {
        const { configPath } = writeTestConfigAndAccounts(tempDir, baseUrl, [
          { name: "acc-1", project: "crm", role: "normal", user: "u1", password: "p1" },
        ]);

        writeCaseFiles(tempDir, makeCaseYaml({ id: "crm-auto-pass" }), makeApiSpecSource("/ok"));
        writeCaseFiles(
          tempDir,
          makeCaseYaml({ id: "crm-manual-skip", automation: "manual" }),
          makeApiSpecSource("/bug"),
        );

        const outDir = join(tempDir, "out-pass");
        const exitCode = await runCli([
          "--config",
          configPath,
          "run",
          tempDir,
          "--out",
          outDir,
        ]);

        assert.equal(exitCode, 0);
        const summary = JSON.parse(
          readFileSync(join(outDir, "summary.json"), "utf8"),
        ) as SummaryJson;
        assert.equal(summary.stats.total, 1);
        assert.equal(summary.stats.passed, 1);
        assert.equal(summary.stats.failed, 0);
        assert.deepEqual(
          summary.cases.map((c) => c.case_id),
          ["crm-auto-pass"],
        );
        assert.equal(existsSync(join(outDir, `cases_${summary.run_id}.xlsx`)), true);
        assert.equal(existsSync(join(outDir, "report.md")), true);
        assert.equal(existsSync(join(outDir, "bugs.md")), true);
      } finally {
        await closeServer(server);
      }
    });

    it("returns exit code 1 when run has non-bug failures (missing account env_error)", async () => {
      const { configPath } = writeTestConfigAndAccounts(tempDir, "http://127.0.0.1:1", [
        { name: "acc-1", project: "crm", role: "normal", user: "u1", password: "p1" },
      ]);

      writeCaseFiles(
        tempDir,
        makeCaseYaml({ id: "crm-missing-role", account_role: "superadmin" }),
        makeApiSpecSource("/ok"),
      );

      const outDir = join(tempDir, "out-env-fail");
      const exitCode = await runCli([
        "--config",
        configPath,
        "run",
        tempDir,
        "--out",
        outDir,
      ]);

      assert.equal(exitCode, 1);
      const summary = JSON.parse(
        readFileSync(join(outDir, "summary.json"), "utf8"),
      ) as SummaryJson;
      assert.equal(summary.stats.total, 1);
      assert.equal(summary.stats.failed, 1);
      assert.equal(summary.stats.env_error, 1);
      assert.equal(summary.stats.suspected_bug, 0);

      const bugsMd = readFileSync(join(outDir, "bugs.md"), "utf8");
      assert.equal(bugsMd.includes("crm-missing-role"), false);
    });

    it("returns exit code 2 when an assertion failure is classified as suspected_bug", async () => {
      const { server, baseUrl } = await startLocalApiServer();
      try {
        const { configPath } = writeTestConfigAndAccounts(tempDir, baseUrl, [
          { name: "acc-1", project: "crm", role: "normal", user: "u1", password: "p1" },
        ]);

        writeCaseFiles(tempDir, makeCaseYaml({ id: "crm-auto-bug" }), makeApiSpecSource("/bug"));

        const outDir = join(tempDir, "out-bug");
        const exitCode = await runCli([
          "--config",
          configPath,
          "run",
          tempDir,
          "--out",
          outDir,
        ]);

        assert.equal(exitCode, 2);
        const summary = JSON.parse(
          readFileSync(join(outDir, "summary.json"), "utf8"),
        ) as SummaryJson;
        assert.equal(summary.stats.total, 1);
        assert.equal(summary.stats.failed, 1);
        assert.equal(summary.stats.suspected_bug, 1);
        assert.equal(summary.cases[0]?.category, "suspected_bug");

        const reportMd = readFileSync(join(outDir, "report.md"), "utf8");
        assert.match(reportMd, /crm-auto-bug/);
        assert.match(reportMd, /预期未确认/);

        const bugsMd = readFileSync(join(outDir, "bugs.md"), "utf8");
        assert.match(bugsMd, /### crm-auto-bug/);
        assert.match(bugsMd, new RegExp(`\\*\\*cycle_start_run_id\\*\\*: \`${summary.run_id}\``));
      } finally {
        await closeServer(server);
      }
    });
  });
});
