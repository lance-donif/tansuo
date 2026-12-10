import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { stringify as stringifyYaml } from "yaml";
import { createDefaultConfig, type AitestConfig } from "../../src/core/config.ts";
import {
  validateQueueJson,
  type CaseYaml,
  type GraphJson,
  type NodesYaml,
  type OverridesYaml,
  type QueueJson,
  type SummaryCaseResult,
  type SummaryJson,
  type SummaryStats,
} from "../../src/core/schemas.ts";
import { startServeServer, type ServeHandle, type ServeServerOptions } from "../../src/web/server.ts";

interface TempWorkspace {
  root: string;
  resultsDir: string;
  runsDir: string;
  libraryDir: string;
  casesDir: string;
  metaDir: string;
  queueDir: string;
  graphPath: string;
}

const tempRoots: string[] = [];

function createWorkspace(): TempWorkspace {
  const root = mkdtempSync(join(tmpdir(), "aitest-serve-api-"));
  tempRoots.push(root);
  const resultsDir = join(root, "results");
  const runsDir = join(resultsDir, "runs");
  const libraryDir = join(root, "library");
  const casesDir = join(root, "cases");
  const metaDir = join(root, "meta");
  const queueDir = join(root, "queue");
  const graphPath = join(resultsDir, "graph.json");

  for (const dir of [resultsDir, runsDir, libraryDir, casesDir, metaDir, queueDir]) {
    mkdirSync(dir, { recursive: true });
  }

  return { root, resultsDir, runsDir, libraryDir, casesDir, metaDir, queueDir, graphPath };
}

function makeConfig(ws: TempWorkspace, mode: "local" | "server"): AitestConfig {
  const cfg = createDefaultConfig();
  cfg.serve.host = "127.0.0.1";
  cfg.serve.port = 0;
  cfg.metrics.minutes_per_case = 6;
  cfg.results_dir = ws.resultsDir;
  cfg.library_dir = ws.libraryDir;
  cfg.shared_dir = mode === "server" ? ws.root : "";
  return cfg;
}

function serverOptionsFromWs(
  ws: TempWorkspace,
  extra?: Partial<ServeServerOptions>,
): ServeServerOptions {
  return {
    resultsDir: ws.resultsDir,
    runsDir: ws.runsDir,
    libraryDir: ws.libraryDir,
    casesDir: ws.casesDir,
    metaDir: ws.metaDir,
    queueDir: ws.queueDir,
    graphPath: ws.graphPath,
    ...extra,
  };
}

function makeStats(cases: ReadonlyArray<SummaryCaseResult>): SummaryStats {
  const stats: SummaryStats = {
    total: cases.length,
    passed: 0,
    failed: 0,
    env_error: 0,
    env_error_needs_confirm: 0,
    locator_drift: 0,
    suspected_bug: 0,
    suspected_bug_needs_confirm: 0,
    requirement_changed: 0,
  };
  for (const c of cases) {
    if (c.result === "passed") {
      stats.passed += 1;
      continue;
    }
    stats.failed += 1;
    if (c.category === "env_error") {
      stats.env_error += 1;
      if (c.needs_confirm) stats.env_error_needs_confirm += 1;
    } else if (c.category === "locator_drift") {
      stats.locator_drift += 1;
    } else if (c.category === "suspected_bug") {
      stats.suspected_bug += 1;
      if (c.needs_confirm) stats.suspected_bug_needs_confirm += 1;
    } else if (c.category === "requirement_changed") {
      stats.requirement_changed += 1;
    }
  }
  return stats;
}

function makeCaseResult(overrides: Partial<SummaryCaseResult> = {}): SummaryCaseResult {
  const result = overrides.result ?? "passed";
  return {
    case_id: overrides.case_id ?? "crm-case-001",
    project: overrides.project ?? "crm",
    node: overrides.node ?? "crm.login",
    title: overrides.title ?? "Login succeeds",
    method: overrides.method ?? "crud",
    priority: overrides.priority ?? "P1",
    owner: overrides.owner ?? "alice",
    assert_hash: overrides.assert_hash ?? "hash-1",
    approved: overrides.approved ?? true,
    result,
    ...(result === "failed"
      ? { category: overrides.category ?? "suspected_bug" }
      : {}),
    ...(overrides.needs_confirm !== undefined ? { needs_confirm: overrides.needs_confirm } : {}),
    ...(overrides.failed_step ? { failed_step: overrides.failed_step } : {}),
    ...(overrides.reason ? { reason: overrides.reason } : {}),
    duration_ms: overrides.duration_ms ?? 150,
    ...(overrides.trace_path ? { trace_path: overrides.trace_path } : {}),
    ...(overrides.screenshot_path ? { screenshot_path: overrides.screenshot_path } : {}),
    ...(overrides.broken_zip_path ? { broken_zip_path: overrides.broken_zip_path } : {}),
    navigations: overrides.navigations ?? [],
  };
}

function writeSummaryRun(
  ws: TempWorkspace,
  summary: Omit<SummaryJson, "schema_version" | "stats"> & { stats?: SummaryStats },
): string {
  const runDir = join(ws.runsDir, summary.run_id);
  mkdirSync(runDir, { recursive: true });
  const payload: SummaryJson = {
    schema_version: 1,
    ...summary,
    stats: summary.stats ?? makeStats(summary.cases),
  };
  writeFileSync(join(runDir, "summary.json"), JSON.stringify(payload, null, 2), "utf8");
  return runDir;
}

function writeCaseYaml(dir: string, data: Partial<CaseYaml> & Pick<CaseYaml, "id" | "project" | "node">): void {
  mkdirSync(dir, { recursive: true });
  const doc: CaseYaml = {
    schema_version: 1,
    id: data.id,
    title: data.title ?? `Title for ${data.id}`,
    project: data.project,
    node: data.node,
    method: data.method ?? "crud",
    automation: data.automation ?? "auto",
    requirement: data.requirement ?? "REQ-1",
    owner: data.owner ?? "alice",
    priority: data.priority ?? "P1",
    preconditions: data.preconditions ?? [],
    status: data.status ?? "active",
    steps: data.steps ?? [{ no: "1", kind: "action", text: "Open page" }],
    expected: data.expected ?? [{ step: "1", matcher: "toBeVisible" }],
  };
  writeFileSync(join(dir, `${data.id}.yaml`), stringifyYaml(doc), "utf8");
}

function rawHttpGet(baseUrl: string, rawPath: string): Promise<{ status: number; body: string }> {
  const parsed = new URL(baseUrl);
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        method: "GET",
        path: rawPath,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", rejectPromise);
    req.end();
  });
}

function seedRealisticWorkspace(ws: TempWorkspace): void {
  // Library cases + _meta.json
  const crmLibDir = join(ws.libraryDir, "crm");
  writeCaseYaml(crmLibDir, {
    id: "crm-001",
    project: "crm",
    node: "crm.login",
    title: "CRM login flow",
    method: "crud",
    priority: "P0",
    owner: "alice",
  });
  writeCaseYaml(crmLibDir, {
    id: "crm-002",
    project: "crm",
    node: "crm.orders",
    title: "Create order boundary",
    method: "boundary",
    priority: "P1",
    owner: "bob",
  });
  writeCaseYaml(crmLibDir, {
    id: "crm-003",
    project: "crm",
    node: "crm.orders",
    title: "Order state transition",
    method: "state",
    priority: "P2",
    owner: "carol",
  });
  writeCaseYaml(crmLibDir, {
    id: "crm-manual-001",
    project: "crm",
    node: "crm.settings",
    title: "Manual payment verification",
    method: "pairwise",
    automation: "manual",
    priority: "P1",
    owner: "dave",
  });
  writeFileSync(
    join(crmLibDir, "_meta.json"),
    JSON.stringify(
      {
        cases: {
          "crm-001": { owner: "alice-lead", co_owners: ["bob"], status: "active" },
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  // Run 1: scheduled full completed — crm-001 fails (starts cycle 1), crm-002 fails (false positive), crm-003 passes
  writeSummaryRun(ws, {
    run_id: "run-full-001",
    run_type: "full",
    trigger: "scheduled",
    run_status: "completed",
    started_at: "2026-12-01T01:00:00.000Z",
    finished_at: "2026-12-01T01:05:00.000Z",
    duration_ms: 300_000,
    projects: ["crm"],
    cases: [
      makeCaseResult({
        case_id: "crm-001",
        node: "crm.login",
        priority: "P1",
        assert_hash: "h-001",
        result: "failed",
        category: "suspected_bug",
      }),
      makeCaseResult({
        case_id: "crm-002",
        node: "crm.orders",
        priority: "P1",
        assert_hash: "h-002",
        result: "failed",
        category: "suspected_bug",
      }),
      makeCaseResult({
        case_id: "crm-003",
        node: "crm.orders",
        priority: "P2",
        assert_hash: "h-003",
        result: "passed",
      }),
    ],
  });

  // Run 2: scheduled full completed — crm-001 continues same cycle, crm-002 passes (closes cycle), crm-003 fails (pending triage)
  const run2Dir = writeSummaryRun(ws, {
    run_id: "run-full-002",
    run_type: "full",
    trigger: "scheduled",
    run_status: "completed",
    started_at: "2026-12-02T01:00:00.000Z",
    finished_at: "2026-12-02T01:05:00.000Z",
    duration_ms: 300_000,
    projects: ["crm"],
    cases: [
      makeCaseResult({
        case_id: "crm-001",
        node: "crm.login",
        priority: "P1",
        assert_hash: "h-001",
        result: "failed",
        category: "suspected_bug",
        trace_path: "traces/crm-001-trace.zip",
        screenshot_path: "screenshots/crm-001-fail.png",
        broken_zip_path: "broken/crm-001.zip",
      }),
      makeCaseResult({
        case_id: "crm-002",
        node: "crm.orders",
        priority: "P1",
        assert_hash: "h-002",
        result: "passed",
      }),
      makeCaseResult({
        case_id: "crm-003",
        node: "crm.orders",
        priority: "P2",
        assert_hash: "h-003",
        result: "failed",
        category: "suspected_bug",
        needs_confirm: true,
      }),
    ],
  });

  // Artifacts for run-full-002
  mkdirSync(join(run2Dir, "traces"), { recursive: true });
  mkdirSync(join(run2Dir, "screenshots"), { recursive: true });
  mkdirSync(join(run2Dir, "broken"), { recursive: true });
  writeFileSync(join(run2Dir, "traces", "crm-001-trace.zip"), "PK-TRACE-DATA", "utf8");
  writeFileSync(join(run2Dir, "screenshots", "crm-001-fail.png"), "PNG-BINARY-STUB", "utf8");
  writeFileSync(join(run2Dir, "broken", "crm-001.zip"), "PK-BROKEN-DATA", "utf8");
  writeFileSync(join(run2Dir, "report.md"), "# Run 2 Report\nSummary body\n", "utf8");
  writeFileSync(join(run2Dir, "bugs.md"), "# Bugs\n- crm-001\n", "utf8");
  writeFileSync(join(run2Dir, "cases_run-full-002.xlsx"), "XLSX-STUB", "utf8");

  // Run 3: scheduled full ABORTED — must be excluded from overview metrics & defect cycles & case catalog latest
  writeSummaryRun(ws, {
    run_id: "run-full-003-aborted",
    run_type: "full",
    trigger: "scheduled",
    run_status: "aborted",
    started_at: "2026-12-03T01:00:00.000Z",
    finished_at: "2026-12-03T01:01:00.000Z",
    duration_ms: 60_000,
    projects: ["crm"],
    aborted_batches: ["crm:normal"],
    cases: [
      makeCaseResult({
        case_id: "crm-001",
        node: "crm.login",
        priority: "P1",
        assert_hash: "h-001",
        result: "passed",
      }),
      makeCaseResult({
        case_id: "crm-002",
        node: "crm.orders",
        priority: "P1",
        assert_hash: "h-002",
        result: "passed",
      }),
      makeCaseResult({
        case_id: "crm-003",
        node: "crm.orders",
        priority: "P2",
        assert_hash: "h-003",
        result: "passed",
      }),
    ],
  });

  // Run 4: manual rerun — must be excluded from primary pass rate/saved_hours/defect cycles, surfaced in overview.reruns
  writeSummaryRun(ws, {
    run_id: "run-rerun-004",
    run_type: "rerun",
    trigger: "manual",
    run_status: "completed",
    started_at: "2026-12-04T02:00:00.000Z",
    finished_at: "2026-12-04T02:00:30.000Z",
    duration_ms: 30_000,
    projects: ["crm"],
    cases: [
      makeCaseResult({
        case_id: "crm-001",
        node: "crm.login",
        priority: "P1",
        assert_hash: "h-001",
        result: "passed",
      }),
    ],
  });

  // Overrides: crm-001 cycle (started run-full-001) -> confirmed_bug with severity P0;
  // crm-002 cycle (started run-full-001) -> false_positive;
  // crm-003 cycle (started run-full-002) has no override -> pending_triage with P2.
  const overridesDir = join(ws.metaDir, "overrides");
  mkdirSync(overridesDir, { recursive: true });
  const overridesDoc: OverridesYaml = {
    schema_version: 1,
    project: "crm",
    defect_overrides: [
      {
        case_id: "crm-001",
        assert_hash: "h-001",
        cycle_start_run_id: "run-full-001",
        decision: "confirmed_bug",
        severity: "P0",
        reason: "Verified regression on login",
        updated_by: "qa-lead",
      },
      {
        case_id: "crm-002",
        assert_hash: "h-002",
        cycle_start_run_id: "run-full-001",
        decision: "false_positive",
        reason: "Transient data collision",
        updated_by: "qa-lead",
      },
    ],
  };
  writeFileSync(join(overridesDir, "crm.yaml"), stringifyYaml(overridesDoc), "utf8");

  // graph.json with registered coverage + candidate node
  const graphDoc: GraphJson = {
    schema_version: 1,
    generated_at: "2026-12-02T01:06:00.000Z",
    source_run_id: "run-full-002",
    coverage: {
      verified_nodes: 2,
      total_registered_nodes: 4,
      rate: 0.5,
    },
    nodes: [
      {
        id: "crm.login",
        project: "crm",
        registered: true,
        status: "pending",
        has_failure_flag: true,
        cases: [
          {
            case_id: "crm-001",
            title: "CRM login flow",
            status: "pending",
            has_failure_flag: true,
            last_result: "failed",
            last_category: "suspected_bug",
          },
        ],
      },
      {
        id: "crm.orders",
        project: "crm",
        registered: true,
        status: "verified",
        has_failure_flag: false,
        cases: [],
      },
    ],
    edges: [
      {
        from_node: "crm.login",
        to_node: "crm.orders",
        status: "verified",
        has_failure_flag: false,
        case_ids: ["crm-002"],
      },
    ],
    candidate_nodes: [
      {
        url_pattern: "/crm/promo-popup",
        project: "crm",
        seen_in_cases: ["crm-002"],
      },
    ],
  };
  writeFileSync(ws.graphPath, JSON.stringify(graphDoc, null, 2), "utf8");
}

describe("serve API & HTTP server integration", () => {
  let ws: TempWorkspace;

  beforeEach(() => {
    ws = createWorkspace();
  });

  afterEach(() => {
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("serves static HTML, app.js, and style.css with proper headers", async () => {
    const server: ServeHandle = await startServeServer(
      makeConfig(ws, "server"),
      serverOptionsFromWs(ws, { mode: "server" }),
    );
    try {
      const htmlRes = await fetch(`${server.url}/`);
      assert.equal(htmlRes.status, 200);
      assert.match(htmlRes.headers.get("content-type") ?? "", /text\/html/);
      const htmlText = await htmlRes.text();
      assert.ok(htmlText.includes("AI Tester"));

      const jsRes = await fetch(`${server.url}/app.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get("content-type") ?? "", /application\/javascript/);
      const jsText = await jsRes.text();
      assert.ok(jsText.length > 0);

      const cssRes = await fetch(`${server.url}/style.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get("content-type") ?? "", /text\/css/);
      const cssText = await cssRes.text();
      assert.ok(cssText.length > 0);
    } finally {
      await server.close();
    }
  });

  it("GET /api/overview excludes rerun & aborted from primary metrics, applies overrides, and uses graph coverage", async () => {
    seedRealisticWorkspace(ws);
    const server = await startServeServer(
      makeConfig(ws, "server"),
      serverOptionsFromWs(ws, { mode: "server" }),
    );
    try {
      const res = await fetch(`${server.url}/api/overview`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");

      const data = (await res.json()) as {
        mode: string;
        metrics_scope: {
          run_type: string;
          trigger: string;
          run_status: string;
          total_scheduled_full_runs: number;
        };
        latest_full_run: {
          run_id: string;
          total: number;
          passed: number;
          failed: number;
          pass_rate: number;
        } | null;
        case_scale: {
          total_active_auto: number;
          total_manual: number;
          by_project: Record<string, number>;
          by_method: Record<string, number>;
        };
        saved_hours: {
          total_executions: number;
          minutes_per_case: number;
          hours: number;
        };
        defects: {
          total_cycles: number;
          active_cycles: number;
          confirmed_bug: number;
          false_positive: number;
          requirement_changed: number;
          pending_triage: number;
          by_severity: Record<string, number>;
          cycles: Array<{
            case_id: string;
            cycle_start_run_id: string;
            consecutive_failures: number;
            effective_severity: string;
            decision?: string;
            active: boolean;
          }>;
        };
        coverage: {
          verified_nodes: number;
          total_registered_nodes: number;
          rate: number;
          candidate_nodes: Array<{ url_pattern: string }>;
        };
        trends: Array<{ run_id: string }>;
        reruns: Array<{ run_id: string; run_type: string; trigger: string }>;
      };

      assert.equal(data.mode, "server");
      assert.deepEqual(data.metrics_scope, {
        run_type: "full",
        trigger: "scheduled",
        run_status: "completed",
        total_scheduled_full_runs: 2,
      });

      // Latest completed scheduled full run is run-full-002 (1 passed / 3 total), NOT aborted run-full-003 or rerun-004
      assert.ok(data.latest_full_run);
      assert.equal(data.latest_full_run.run_id, "run-full-002");
      assert.equal(data.latest_full_run.total, 3);
      assert.equal(data.latest_full_run.passed, 1);
      assert.equal(data.latest_full_run.failed, 2);
      assert.ok(Math.abs(data.latest_full_run.pass_rate - 1 / 3) < 1e-9);

      // Saved hours: only the 2 completed scheduled full runs (3 + 3 = 6 executions * 6 min / 60 = 0.6 hours)
      assert.equal(data.saved_hours.total_executions, 6);
      assert.equal(data.saved_hours.minutes_per_case, 6);
      assert.equal(data.saved_hours.hours, 0.6);

      // Case scale from library
      assert.equal(data.case_scale.total_active_auto, 3);
      assert.equal(data.case_scale.total_manual, 1);
      assert.equal(data.case_scale.by_project.crm, 3);
      assert.equal(data.case_scale.by_method.crud, 1);
      assert.equal(data.case_scale.by_method.boundary, 1);
      assert.equal(data.case_scale.by_method.state, 1);

      // Defect cycles + overrides:
      // - crm-001 (run-full-001..run-full-002, consecutive=2): active, confirmed_bug, severity overridden to P0
      // - crm-002 (run-full-001, closed in run-full-002): inactive, false_positive (excluded from by_severity)
      // - crm-003 (run-full-002): active, pending_triage, P2
      assert.equal(data.defects.total_cycles, 3);
      assert.equal(data.defects.active_cycles, 2);
      assert.equal(data.defects.confirmed_bug, 1);
      assert.equal(data.defects.false_positive, 1);
      assert.equal(data.defects.requirement_changed, 0);
      assert.equal(data.defects.pending_triage, 1);
      assert.deepEqual(data.defects.by_severity, { P0: 1, P1: 0, P2: 1 });

      const crm1Cycle = data.defects.cycles.find((c) => c.case_id === "crm-001");
      assert.ok(crm1Cycle);
      assert.equal(crm1Cycle.cycle_start_run_id, "run-full-001");
      assert.equal(crm1Cycle.consecutive_failures, 2);
      assert.equal(crm1Cycle.effective_severity, "P0");
      assert.equal(crm1Cycle.decision, "confirmed_bug");

      // Coverage from graph.json (candidate_nodes separate, registered denominator = 4)
      assert.equal(data.coverage.verified_nodes, 2);
      assert.equal(data.coverage.total_registered_nodes, 4);
      assert.equal(data.coverage.rate, 0.5);
      assert.equal(data.coverage.candidate_nodes.length, 1);
      assert.equal(data.coverage.candidate_nodes[0]?.url_pattern, "/crm/promo-popup");

      // Trends only include completed scheduled full runs
      assert.deepEqual(
        data.trends.map((t) => t.run_id),
        ["run-full-001", "run-full-002"],
      );

      // Reruns surfaced separately
      assert.equal(data.reruns.length, 1);
      assert.equal(data.reruns[0]?.run_id, "run-rerun-004");
      assert.equal(data.reruns[0]?.run_type, "rerun");
      assert.equal(data.reruns[0]?.trigger, "manual");
    } finally {
      await server.close();
    }
  });

  it("GET /api/runs and GET /api/runs/:id return runs, filters, artifact links, and error codes", async () => {
    seedRealisticWorkspace(ws);
    const server = await startServeServer(
      makeConfig(ws, "server"),
      serverOptionsFromWs(ws, { mode: "server" }),
    );
    try {
      const allRes = await fetch(`${server.url}/api/runs`);
      assert.equal(allRes.status, 200);
      const allData = (await allRes.json()) as {
        total: number;
        runs: Array<{ run_id: string; run_status: string }>;
      };
      assert.equal(allData.total, 4);
      assert.deepEqual(
        allData.runs.map((r) => r.run_id),
        ["run-rerun-004", "run-full-003-aborted", "run-full-002", "run-full-001"],
      );

      const filteredRes = await fetch(`${server.url}/api/runs?run_type=full&limit=2`);
      assert.equal(filteredRes.status, 200);
      const filteredData = (await filteredRes.json()) as {
        total: number;
        runs: Array<{ run_id: string }>;
      };
      assert.equal(filteredData.total, 2);
      assert.deepEqual(
        filteredData.runs.map((r) => r.run_id),
        ["run-full-003-aborted", "run-full-002"],
      );

      const detailRes = await fetch(`${server.url}/api/runs/run-full-002`);
      assert.equal(detailRes.status, 200);
      const detail = (await detailRes.json()) as {
        run_id: string;
        report_md?: string;
        bugs_md?: string;
        excel_url?: string;
        cases: Array<{
          case_id: string;
          cycle_start_run_id?: string;
          trace_url?: string;
          screenshot_url?: string;
          broken_zip_url?: string;
        }>;
      };
      assert.equal(detail.run_id, "run-full-002");
      assert.match(detail.report_md ?? "", /Run 2 Report/);
      assert.match(detail.bugs_md ?? "", /crm-001/);
      assert.equal(detail.excel_url, "/artifacts/runs/run-full-002/cases_run-full-002.xlsx");

      const crm1 = detail.cases.find((c) => c.case_id === "crm-001");
      assert.ok(crm1);
      assert.equal(crm1.cycle_start_run_id, "run-full-001");
      assert.equal(crm1.trace_url, "/artifacts/runs/run-full-002/traces/crm-001-trace.zip");
      assert.equal(crm1.screenshot_url, "/artifacts/runs/run-full-002/screenshots/crm-001-fail.png");
      assert.equal(crm1.broken_zip_url, "/artifacts/runs/run-full-002/broken/crm-001.zip");

      // Verify returned artifact URLs actually fetch
      const traceRes = await fetch(`${server.url}${crm1.trace_url}`);
      assert.equal(traceRes.status, 200);
      assert.equal(await traceRes.text(), "PK-TRACE-DATA");

      const notFoundRes = await fetch(`${server.url}/api/runs/nonexistent-run`);
      assert.equal(notFoundRes.status, 404);

      const badIdRes = await fetch(`${server.url}/api/runs/bad%2Fid`);
      assert.equal(badIdRes.status, 400);
    } finally {
      await server.close();
    }
  });

  it("GET /api/cases merges catalog metadata with latest scheduled full results and filters cleanly", async () => {
    seedRealisticWorkspace(ws);
    const server = await startServeServer(
      makeConfig(ws, "server"),
      serverOptionsFromWs(ws, { mode: "server" }),
    );
    try {
      const res = await fetch(`${server.url}/api/cases?project=crm`);
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        total: number;
        cases: Array<{
          case_id: string;
          owner: string;
          co_owners: string[];
          last_result?: string;
          last_category?: string;
          last_run_id?: string;
        }>;
      };
      assert.equal(data.total, 4);

      const crm1 = data.cases.find((c) => c.case_id === "crm-001");
      assert.ok(crm1);
      assert.equal(crm1.owner, "alice-lead");
      assert.deepEqual(crm1.co_owners, ["bob"]);
      // Must reflect run-full-002 (failed), NOT aborted run-003 or manual rerun-004 (passed)
      assert.equal(crm1.last_result, "failed");
      assert.equal(crm1.last_category, "suspected_bug");
      assert.equal(crm1.last_run_id, "run-full-002");

      const methodFiltered = await fetch(`${server.url}/api/cases?method=boundary`);
      assert.equal(methodFiltered.status, 200);
      const boundaryData = (await methodFiltered.json()) as {
        total: number;
        cases: Array<{ case_id: string }>;
      };
      assert.equal(boundaryData.total, 1);
      assert.equal(boundaryData.cases[0]?.case_id, "crm-002");
    } finally {
      await server.close();
    }
  });

  it("GET /api/graph returns graph.json when present and falls back to nodes.yaml when missing", async () => {
    seedRealisticWorkspace(ws);
    const server1 = await startServeServer(
      makeConfig(ws, "server"),
      serverOptionsFromWs(ws, { mode: "server" }),
    );
    try {
      const res = await fetch(`${server1.url}/api/graph`);
      assert.equal(res.status, 200);
      const graph = (await res.json()) as GraphJson;
      assert.equal(graph.source_run_id, "run-full-002");
      assert.equal(graph.coverage.verified_nodes, 2);
      assert.equal(graph.coverage.total_registered_nodes, 4);
      assert.equal(graph.edges.length, 1);
      assert.equal(graph.candidate_nodes.length, 1);
    } finally {
      await server1.close();
    }

    // Remove graph.json and verify fallback to meta/nodes.yaml
    rmSync(ws.graphPath, { force: true });
    const nodesDoc: NodesYaml = {
      schema_version: 1,
      nodes: [
        { id: "crm.login", routes: ["/login"] },
        { id: "crm.orders", routes: ["/orders"] },
      ],
    };
    writeFileSync(join(ws.metaDir, "nodes.yaml"), stringifyYaml(nodesDoc), "utf8");

    const server2 = await startServeServer(
      makeConfig(ws, "local"),
      serverOptionsFromWs(ws, { mode: "local" }),
    );
    try {
      const res = await fetch(`${server2.url}/api/graph`);
      assert.equal(res.status, 200);
      const fallback = (await res.json()) as GraphJson;
      assert.equal(fallback.source_run_id, null);
      assert.equal(fallback.coverage.verified_nodes, 0);
      assert.equal(fallback.coverage.total_registered_nodes, 2);
      assert.equal(fallback.coverage.rate, 0);
      assert.deepEqual(
        fallback.nodes.map((n) => ({ id: n.id, status: n.status })),
        [
          { id: "crm.login", status: "empty" },
          { id: "crm.orders", status: "empty" },
        ],
      );
    } finally {
      await server2.close();
    }
  });

  it("enforces path-traversal, null-byte, and extension restrictions on /artifacts/", async () => {
    seedRealisticWorkspace(ws);
    writeFileSync(join(ws.root, "secret.txt"), "TOP-SECRET", "utf8");
    writeFileSync(join(ws.resultsDir, "secret.yaml"), "secret: true\n", "utf8");

    const server = await startServeServer(
      makeConfig(ws, "server"),
      serverOptionsFromWs(ws, { mode: "server" }),
    );
    try {
      // Valid artifact returns 200 with nosniff header
      const okRes = await fetch(
        `${server.url}/artifacts/runs/run-full-002/screenshots/crm-001-fail.png`,
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(await okRes.text(), "PNG-BINARY-STUB");

      // Traversal attempts that a non-normalizing HTTP client (e.g. curl --path-as-is) can send
      for (const rawPath of [
        "/artifacts/../secret.txt",
        "/artifacts/runs/../../secret.txt",
        "/artifacts/%2e%2e/secret.txt",
        "/artifacts/runs/%2e%2e/%2e%2e/secret.txt",
      ]) {
        const rawRes = await rawHttpGet(server.url, rawPath);
        assert.equal(rawRes.status, 403, `Expected 403 for raw ${rawPath}, got ${rawRes.status}`);
      }

      // Encoded slash/backslash traversal attempts via fetch
      for (const badPath of [
        "/artifacts/..%2fsecret.txt",
        "/artifacts/runs/..%5c..%5csecret.txt",
      ]) {
        const res = await fetch(`${server.url}${badPath}`);
        assert.equal(res.status, 403, `Expected 403 for ${badPath}, got ${res.status}`);
      }

      // Null byte -> 400
      const nullRes = await fetch(`${server.url}/artifacts/runs/run-full-002%00.png`);
      assert.equal(nullRes.status, 400);

      // Disallowed extension inside resultsDir -> 403
      const extRes = await fetch(`${server.url}/artifacts/secret.yaml`);
      assert.equal(extRes.status, 403);
    } finally {
      await server.close();
    }
  });

  it("POST /api/rerun creates atomic queue JSON in server mode and triggers callback in local mode", async () => {
    // 1. Server mode: writes validated atomic queue JSON with trigger: "manual"
    const serverModeHandle = await startServeServer(
      makeConfig(ws, "server"),
      serverOptionsFromWs(ws, { mode: "server" }),
    );
    try {
      const badRes = await fetch(`${serverModeHandle.url}/api/rerun`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: "", case_ids: [] }),
      });
      assert.equal(badRes.status, 400);

      const res = await fetch(`${serverModeHandle.url}/api/rerun`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: "crm",
          case_ids: ["crm-001", "crm-003"],
          requested_by: "leader-1",
        }),
      });
      assert.equal(res.status, 202);
      const body = (await res.json()) as {
        accepted: boolean;
        mode: string;
        queue_file?: string;
      };
      assert.equal(body.accepted, true);
      assert.equal(body.mode, "server_queue");
      assert.ok(body.queue_file && body.queue_file.endsWith(".json"));

      const queueFiles = readdirSync(ws.queueDir);
      assert.deepEqual(queueFiles, [body.queue_file]);
      assert.equal(existsSync(join(ws.queueDir, `${body.queue_file}.tmp`)), false);

      const queued = JSON.parse(
        readFileSync(join(ws.queueDir, body.queue_file), "utf8"),
      ) as QueueJson;
      assert.equal(validateQueueJson(queued), true);
      assert.equal(queued.project, "crm");
      assert.deepEqual(queued.case_ids, ["crm-001", "crm-003"]);
      assert.equal(queued.trigger, "manual");
      assert.equal(queued.requested_by, "leader-1");
    } finally {
      await serverModeHandle.close();
    }

    // 2. Local mode without callback -> 501
    const localWs = createWorkspace();
    const localNoCb = await startServeServer(
      makeConfig(localWs, "local"),
      serverOptionsFromWs(localWs, { mode: "local" }),
    );
    try {
      const res501 = await fetch(`${localNoCb.url}/api/rerun`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: "crm", case_ids: "all" }),
      });
      assert.equal(res501.status, 501);
    } finally {
      await localNoCb.close();
    }

    // 3. Local mode with callback -> invokes callback & returns 202
    const receivedInputs: Array<{ project: string; case_ids: string[] | "all"; requested_by?: string }> = [];
    const localWithCb = await startServeServer(
      makeConfig(localWs, "local"),
      serverOptionsFromWs(localWs, {
        mode: "local",
        onLocalRerun: async (input) => {
          receivedInputs.push(input);
          return {
            accepted: true,
            mode: "local_callback",
            run_id: "local-run-99",
            message: "Local run started",
          };
        },
      }),
    );
    try {
      const res202 = await fetch(`${localWithCb.url}/api/rerun`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: "crm",
          case_ids: "all",
          requested_by: "dev-local",
        }),
      });
      assert.equal(res202.status, 202);
      const body = (await res202.json()) as {
        accepted: boolean;
        mode: string;
        run_id?: string;
      };
      assert.equal(body.accepted, true);
      assert.equal(body.mode, "local_callback");
      assert.equal(body.run_id, "local-run-99");
      assert.deepEqual(receivedInputs, [
        { project: "crm", case_ids: "all", requested_by: "dev-local" },
      ]);
      // Local mode must not drop files in queueDir
      assert.equal(readdirSync(localWs.queueDir).length, 0);
    } finally {
      await localWithCb.close();
    }
  });
});
