import { readRequirements } from "../core/coverage.ts";
import type { ReplayQueue } from "./replay.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadConfig, saveBrowserMode, type AitestConfig } from "../core/config.ts";
import { computeDefectCycles, mergeOverrides, type ResolvedDefectMeta } from "../core/overrides.ts";
import { enqueueTask } from "../core/queue.ts";
import {
  validateCaseYaml,
  validateGraphJson,
  validateNodesYaml,
  validateOverridesYaml,
  validateQueueJson,
  validateSummaryJson,
  type CandidateNode,
  type CaseAutomation,
  type CaseLifecycleStatus,
  type CaseMethod,
  type CasePriority,
  type CaseYaml,
  type FailureCategory,
  type GraphJson,
  type NodesYaml,
  type OverridesYaml,
  type QueueJson,
  type RunStatus,
  type RunTrigger,
  type RunType,
  type SummaryJson,
  type SummaryStats,
} from "../core/schemas.ts";
import { readJson, readYamlWithFallback } from "../core/yaml-io.ts";

export interface RerunRequestInput {
  project: string;
  case_ids: string[] | "all";
  requested_by?: string;
  workers?: number;
}

export interface RerunResult {
  accepted: boolean;
  mode: "server_queue" | "local_callback";
  queue_file?: string;
  run_id?: string;
  message: string;
}

export interface WebApiDeps {
  config: AitestConfig;
  configPath?: string;
  mode?: "local" | "server";
  resultsDir?: string;
  runsDir?: string;
  libraryDir?: string;
  casesDir?: string;
  metaDir?: string;
  queueDir?: string;
  graphPath?: string;
  replay?: ReplayQueue;
}

interface LoadedRunRecord {
  runDir: string;
  summary: SummaryJson;
}

interface LibraryMetaJson {
  cases?: Record<
    string,
    {
      owner?: string;
      co_owners?: string[];
      status?: CaseLifecycleStatus;
    }
  >;
}

export interface CaseCatalogEntry {
  case_id: string;
  project: string;
  node: string;
  title: string;
  method: CaseMethod;
  automation: CaseAutomation;
  flow?: CaseYaml["flow"];
  priority: CasePriority;
  requirement: string;
  owner: string;
  co_owners: string[];
  status: CaseLifecycleStatus;
  last_result?: "passed" | "failed";
  last_category?: FailureCategory;
  last_run_id?: string;
  approved?: boolean;
}

interface ResolvedPaths {
  mode: "local" | "server";
  resultsDir: string;
  runsDir: string;
  libraryDir: string;
  casesDir: string;
  metaDir: string;
  queueDir: string;
  graphPath: string;
}

const MAX_JSON_BODY_BYTES = 64 * 1024;


export function resolveWebPaths(deps: WebApiDeps): ResolvedPaths {
  const mode: "local" | "server" = deps.mode ?? (deps.config.shared_dir ? "server" : "local");
  const resultsDir = resolve(
    deps.resultsDir ??
      (deps.config.shared_dir && deps.config.results_dir === "./out"
        ? join(deps.config.shared_dir, "results")
        : deps.config.results_dir),
  );
  const runsDir = resolve(
    deps.runsDir ?? (mode === "server" ? join(resultsDir, "runs") : resultsDir),
  );
  const libraryDir = resolve(
    deps.libraryDir ??
      (deps.config.shared_dir && deps.config.library_dir === "./library"
        ? join(deps.config.shared_dir, "library")
        : deps.config.library_dir),
  );
  const casesDir = resolve(deps.casesDir ?? "./cases");
  const metaDir = resolve(
    deps.metaDir ?? (deps.config.shared_dir ? join(deps.config.shared_dir, "meta") : "./meta"),
  );
  const queueDir = resolve(
    deps.queueDir ?? (deps.config.shared_dir ? join(deps.config.shared_dir, "queue") : "./queue"),
  );
  const graphPath = resolve(deps.graphPath ?? join(resultsDir, "graph.json"));

  return { mode, resultsDir, runsDir, libraryDir, casesDir, metaDir, queueDir, graphPath };
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

function collectSummaryRecords(paths: ResolvedPaths): LoadedRunRecord[] {
  const candidateDirs = new Set<string>([paths.runsDir]);
  const nestedRuns = join(paths.resultsDir, "runs");
  if (existsSync(nestedRuns)) {
    candidateDirs.add(resolve(nestedRuns));
  }
  if (existsSync(paths.resultsDir)) {
    candidateDirs.add(paths.resultsDir);
  }

  const byRunId = new Map<string, LoadedRunRecord>();

  for (const baseDir of candidateDirs) {
    if (!existsSync(baseDir)) {
      continue;
    }
    let entries;
    try {
      entries = readdirSync(baseDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === "runs" || entry.name === "packages") {
        continue;
      }
      const runDir = join(baseDir, entry.name);
      const summaryFile = join(runDir, "summary.json");
      if (!existsSync(summaryFile)) {
        continue;
      }
      try {
        const raw = readJson<unknown>(summaryFile);
        if (!validateSummaryJson(raw)) {
          continue;
        }
        if (!byRunId.has(raw.run_id)) {
          byRunId.set(raw.run_id, { runDir, summary: raw });
        }
      } catch {
        // Ignore unreadable or corrupted summary.json files
      }
    }
  }

  return [...byRunId.values()].sort(
    (a, b) =>
      a.summary.started_at.localeCompare(b.summary.started_at) ||
      a.summary.run_id.localeCompare(b.summary.run_id),
  );
}

function loadOverridesForProject(metaDir: string, project: string): OverridesYaml | null {
  const filePath = join(metaDir, "overrides", `${project}.yaml`);
  if (!existsSync(filePath) && !existsSync(`${filePath}.bak`)) {
    return null;
  }
  try {
    const raw = readYamlWithFallback<unknown>(filePath);
    if (validateOverridesYaml(raw)) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

function loadNodesYaml(metaDir: string): NodesYaml | null {
  const candidates = [join(metaDir, "nodes.yaml"), resolve("./nodes.yaml")];
  for (const filePath of candidates) {
    if (!existsSync(filePath) && !existsSync(`${filePath}.bak`)) {
      continue;
    }
    try {
      const raw = readYamlWithFallback<unknown>(filePath);
      if (validateNodesYaml(raw)) {
        return raw;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function loadGraphJson(paths: ResolvedPaths): GraphJson | null {
  const candidates = [paths.graphPath, resolve("./graph.json")];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) {
      continue;
    }
    try {
      const raw = readJson<unknown>(filePath);
      if (validateGraphJson(raw)) {
        return raw;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function readLibraryMeta(projectDir: string): LibraryMetaJson {
  const metaPath = join(projectDir, "_meta.json");
  if (!existsSync(metaPath)) {
    return {};
  }
  try {
    return readJson<LibraryMetaJson>(metaPath);
  } catch {
    return {};
  }
}

function scanYamlFilesInDir(dir: string): CaseYaml[] {
  const found: CaseYaml[] = [];
  if (!existsSync(dir)) {
    return found;
  }

  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...scanYamlFilesInDir(fullPath));
    } else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
      try {
        const parsed = readYamlWithFallback<unknown>(fullPath);
        if (validateCaseYaml(parsed)) {
          found.push(parsed);
        }
      } catch {
        // Ignore invalid YAML files
      }
    }
  }
  return found;
}

function loadCaseCatalog(
  paths: ResolvedPaths,
  scheduledFullRuns: ReadonlyArray<SummaryJson>,
): CaseCatalogEntry[] {
  const latestByCaseId = new Map<
    string,
    {
      result: "passed" | "failed";
      category?: FailureCategory;
      run_id: string;
      approved: boolean;
    }
  >();

  for (const summary of scheduledFullRuns.slice(-1)) {
    for (const c of summary.cases) {
      latestByCaseId.set(`${c.project}\0${c.case_id}`, {
        result: c.result,
        category: c.category,
        run_id: summary.run_id,
        approved: c.approved,
      });
    }
  }

  const byKey = new Map<string, CaseCatalogEntry>();
  const roots = [paths.mode === "server" ? paths.libraryDir : paths.casesDir];

  for (const root of roots) {
    if (!existsSync(root)) {
      continue;
    }
    let projectDirs;
    try {
      projectDirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      continue;
    }

    for (const projDir of projectDirs) {
      const fullProjDir = join(root, projDir.name);
      const libMeta = readLibraryMeta(fullProjDir);
      const yamls = scanYamlFilesInDir(fullProjDir);

      for (const y of yamls) {
        const key = `${y.project}\0${y.id}`;
        if (byKey.has(key)) {
          continue;
        }
        const metaEntry = libMeta.cases?.[y.id];
        const latest = latestByCaseId.get(key);
        byKey.set(key, {
          case_id: y.id,
          project: y.project,
          node: y.node,
          title: y.title,
          method: y.method,
          automation: y.automation,
          flow: y.flow,
          priority: y.priority,
          requirement: y.requirement,
          owner: metaEntry?.owner ?? y.owner,
          co_owners: metaEntry?.co_owners ?? [],
          status: metaEntry?.status ?? y.status ?? "active",
          ...(latest
            ? {
                last_result: latest.result,
                ...(latest.category ? { last_category: latest.category } : {}),
                last_run_id: latest.run_id,
                approved: latest.approved,
              }
            : {}),
        });
      }
    }
  }

  return [...byKey.values()].sort(
    (a, b) => a.project.localeCompare(b.project) || a.case_id.localeCompare(b.case_id),
  );
}

function toArtifactUrl(rawPath: string | undefined, runDir: string, resultsDir: string): string | undefined {
  if (!rawPath) {
    return undefined;
  }
  const candidate = isAbsolute(rawPath)
    ? resolve(rawPath)
    : existsSync(resolve(runDir, rawPath))
      ? resolve(runDir, rawPath)
      : resolve(resultsDir, rawPath);

  const rel = relative(resultsDir, candidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return undefined;
  }
  const parts = rel.split(sep).filter((p) => p.length > 0);
  return `/artifacts/${parts.map((p) => encodeURIComponent(p)).join("/")}`;
}

function buildOverviewPayload(deps: WebApiDeps, paths: ResolvedPaths) {
  const allRecords = collectSummaryRecords(paths);
  const allSummaries = allRecords.map((r) => r.summary);

  const scheduledFullRuns = allSummaries.filter(
    (s) => s.run_type === "full" && s.trigger === "scheduled" && s.run_status === "completed",
  );
  const rerunSummaries = allSummaries
    .filter((s) => s.run_type === "rerun" || s.trigger === "manual")
    .sort(
      (a, b) =>
        b.started_at.localeCompare(a.started_at) || b.run_id.localeCompare(a.run_id),
    );

  const latestFull = scheduledFullRuns[scheduledFullRuns.length - 1] ?? null;

  const catalog = loadCaseCatalog(paths, scheduledFullRuns);
  const activeAutoCases = catalog.filter(
    (c) => c.automation === "auto" && c.status === "active",
  );
  const manualCases = catalog.filter((c) => c.automation === "manual");

  const byProject: Record<string, number> = {};
  const byNode: Record<string, number> = {};
  const byMethod: Record<CaseMethod, number> = {
    crud: 0,
    boundary: 0,
    pairwise: 0,
    state: 0,
  };

  for (const c of activeAutoCases) {
    byProject[c.project] = (byProject[c.project] ?? 0) + 1;
    byNode[c.node] = (byNode[c.node] ?? 0) + 1;
    byMethod[c.method] = (byMethod[c.method] ?? 0) + 1;
  }

  const recentFull30 = scheduledFullRuns.slice(-30);
  const trends = recentFull30.map((s) => ({
    run_id: s.run_id,
    started_at: s.started_at,
    total: s.stats.total,
    passed: s.stats.passed,
    failed: s.stats.failed,
    pass_rate: s.stats.total > 0 ? s.stats.passed / s.stats.total : 0,
    suspected_bug: s.stats.suspected_bug,
    suspected_bug_needs_confirm: s.stats.suspected_bug_needs_confirm,
    locator_drift: s.stats.locator_drift,
    env_error: s.stats.env_error,
    env_error_needs_confirm: s.stats.env_error_needs_confirm,
    requirement_changed: s.stats.requirement_changed,
  }));

  const totalExecutions = scheduledFullRuns.reduce((sum, s) => sum + s.stats.total, 0);
  const minutesPerCase = deps.config.metrics.minutes_per_case;
  const savedHours = Number(((totalExecutions * minutesPerCase) / 60).toFixed(2));

  // Compute deduplicated defect cycles across all completed scheduled full runs
  const rawCycles = computeDefectCycles(scheduledFullRuns);
  const mergedCycles: ResolvedDefectMeta[] = [];
  for (const [project, cycles] of Map.groupBy(rawCycles, c => c.project)) {
    const overrides = loadOverridesForProject(paths.metaDir, project);
    for (const cycle of mergeOverrides(project, overrides, cycles)) mergedCycles.push(cycle);
  }

  let confirmedBugCount = 0;
  let falsePositiveCount = 0;
  let requirementChangedCount = 0;
  let pendingTriageCount = 0;
  let activeCyclesCount = 0;
  const bySeverity: Record<CasePriority, number> = { P0: 0, P1: 0, P2: 0 };

  for (const cycle of mergedCycles) {
    if (cycle.active) {
      activeCyclesCount += 1;
    }
    if (cycle.decision === "confirmed_bug") {
      confirmedBugCount += 1;
    } else if (cycle.decision === "false_positive") {
      falsePositiveCount += 1;
    } else if (cycle.decision === "requirement_changed") {
      requirementChangedCount += 1;
    } else {
      pendingTriageCount += 1;
    }

    if (cycle.decision !== "false_positive") {
      bySeverity[cycle.effective_severity] += 1;
    }
  }

  const graph = loadGraphJson(paths);
  const nodesYaml = graph ? null : loadNodesYaml(paths.metaDir);
  const totalRegisteredNodes = graph
    ? graph.coverage.total_registered_nodes
    : (nodesYaml?.nodes.length ?? 0);
  const verifiedNodes = graph ? graph.coverage.verified_nodes : 0;
  const coverageRate = graph
    ? graph.coverage.rate
    : totalRegisteredNodes > 0
      ? verifiedNodes / totalRegisteredNodes
      : 0;
  const candidateNodes: CandidateNode[] = graph ? graph.candidate_nodes : [];

  return {
    mode: paths.mode,
    generated_at: new Date().toISOString(),
    metrics_scope: {
      run_type: "full" as const,
      trigger: "scheduled" as const,
      run_status: "completed" as const,
      total_scheduled_full_runs: scheduledFullRuns.length,
    },
    latest_full_run: latestFull
      ? {
          run_id: latestFull.run_id,
          started_at: latestFull.started_at,
          finished_at: latestFull.finished_at,
          duration_ms: latestFull.duration_ms,
          total: latestFull.stats.total,
          passed: latestFull.stats.passed,
          failed: latestFull.stats.failed,
          pass_rate: latestFull.stats.total > 0 ? latestFull.stats.passed / latestFull.stats.total : 0,
          stats: latestFull.stats,
        }
      : null,
    case_scale: {
      total_active_auto: activeAutoCases.length > 0 ? activeAutoCases.length : (latestFull?.stats.total ?? 0),
      total_manual: manualCases.length,
      by_project: byProject,
      by_node: byNode,
      by_method: byMethod,
      growth_trend: trends.map((t) => ({
        run_id: t.run_id,
        started_at: t.started_at,
        total: t.total,
        passed: t.passed,
        failed: t.failed,
      })),
    },
    saved_hours: {
      total_executions: totalExecutions,
      minutes_per_case: minutesPerCase,
      hours: savedHours,
    },
    defects: {
      total_cycles: mergedCycles.length,
      active_cycles: activeCyclesCount,
      confirmed_bug: confirmedBugCount,
      false_positive: falsePositiveCount,
      requirement_changed: requirementChangedCount,
      pending_triage: pendingTriageCount,
      by_severity: bySeverity,
      cycles: mergedCycles.sort((a, b) =>
        Number(b.active) - Number(a.active) || b.last_run_id.localeCompare(a.last_run_id),
      ),
    },
    coverage: {
      verified_nodes: verifiedNodes,
      total_registered_nodes: totalRegisteredNodes,
      rate: coverageRate,
      candidate_nodes: candidateNodes,
    },
    trends,
    reruns: rerunSummaries.map((s) => ({
      run_id: s.run_id,
      run_type: s.run_type as RunType,
      trigger: s.trigger as RunTrigger,
      run_status: s.run_status as RunStatus,
      started_at: s.started_at,
      finished_at: s.finished_at,
      duration_ms: s.duration_ms,
      projects: s.projects,
      stats: s.stats as SummaryStats,
    })),
  };
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        rejectPromise(new Error("PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        const rawText = Buffer.concat(chunks).toString("utf8").trim();
        if (!rawText) {
          resolvePromise({});
          return;
        }
        resolvePromise(JSON.parse(rawText));
      } catch {
        rejectPromise(new Error("INVALID_JSON"));
      }
    });

    req.on("error", (err) => {
      rejectPromise(err);
    });
  });
}

function readOptionalText(filePath: string): string | undefined {
  if (!existsSync(filePath)) {
    return undefined;
  }
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

// Workbench, CLI and chat can be separate processes in the same workspace.
function refreshBrowserMode(deps: WebApiDeps): void {
  const path = deps.configPath ?? "./aitest.config.yaml";
  if (existsSync(path)) deps.config.headless = loadConfig(path).headless;
}

/**
 * Handles all `/api/*` HTTP routes for `aitest serve`.
 */
export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebApiDeps,
): Promise<boolean> {
  const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
  const pathname = urlObj.pathname;
  if (!pathname.startsWith("/api/")) {
    return false;
  }

  const method = (req.method ?? "GET").toUpperCase();
  const paths = resolveWebPaths(deps);

  if (method === "GET" && pathname === "/api/overview") {
    const overview = buildOverviewPayload(deps, paths);
    sendJson(res, 200, overview);
    return true;
  }

  if (method === "GET" && pathname === "/api/runs") {
    const filterType = urlObj.searchParams.get("run_type");
    const filterTrigger = urlObj.searchParams.get("trigger");
    const limitParam = Number(urlObj.searchParams.get("limit") ?? "100");
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 500) : 100;

    const records = collectSummaryRecords(paths)
      .map((r) => r.summary)
      .filter((s) => (!filterType || s.run_type === filterType) && (!filterTrigger || s.trigger === filterTrigger))
      .sort((a, b) => b.started_at.localeCompare(a.started_at) || b.run_id.localeCompare(a.run_id))
      .slice(0, limit);

    sendJson(res, 200, {
      mode: paths.mode,
      total: records.length,
      runs: records.map((s) => ({
        run_id: s.run_id,
        run_type: s.run_type,
        trigger: s.trigger,
        run_status: s.run_status,
        started_at: s.started_at,
        finished_at: s.finished_at,
        duration_ms: s.duration_ms,
        projects: s.projects,
        stats: s.stats,
      })),
    });
    return true;
  }

  if (method === "GET" && pathname.startsWith("/api/runs/")) {
    const runId = decodeURIComponent(pathname.slice("/api/runs/".length));
    if (!runId || runId.includes("/")) {
      sendJson(res, 400, { error: "Invalid run_id" });
      return true;
    }

    const records = collectSummaryRecords(paths);
    const match = records.find((r) => r.summary.run_id === runId);
    if (!match) {
      sendJson(res, 404, { error: `Run "${runId}" not found` });
      return true;
    }

    const scheduledFullRuns = records
      .map((r) => r.summary)
      .filter((s) => s.run_type === "full" && s.trigger === "scheduled" && s.run_status === "completed");
    const cycles = computeDefectCycles(scheduledFullRuns);
    const cycleMap = new Map<string, string>();
    for (const c of cycles) {
      if (c.last_run_id === runId || c.cycle_start_run_id === runId || c.active) {
        cycleMap.set(`${c.project}\0${c.case_id}\0${c.assert_hash}`, c.cycle_start_run_id);
      }
    }

    const casesWithLinks = match.summary.cases.map((c) => ({
      ...c,
      cycle_start_run_id:
        cycleMap.get(`${c.project}\0${c.case_id}\0${c.assert_hash}`) ??
        (c.category === "suspected_bug" ? runId : undefined),
      trace_url: toArtifactUrl(c.trace_path, match.runDir, paths.resultsDir),
      screenshot_url: toArtifactUrl(c.screenshot_path, match.runDir, paths.resultsDir),
      broken_zip_url: toArtifactUrl(c.broken_zip_path, match.runDir, paths.resultsDir),
    }));

    const coveragePath = join(match.runDir, "coverage.json");
    const reportMd = readOptionalText(join(match.runDir, "report.md"));
    const bugsMd = readOptionalText(join(match.runDir, "bugs.md"));
    const xlsxName = `cases_${runId}.xlsx`;
    const xlsxUrl = existsSync(join(match.runDir, xlsxName))
      ? toArtifactUrl(xlsxName, match.runDir, paths.resultsDir)
      : undefined;

    sendJson(res, 200, {
      ...match.summary,
      cases: casesWithLinks,
      coverage_matrix: existsSync(coveragePath) ? readJson(coveragePath) : [],
      report_md: reportMd,
      bugs_md: bugsMd,
      excel_url: xlsxUrl,
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/cases") {
    const projectFilter = urlObj.searchParams.get("project");
    const nodeFilter = urlObj.searchParams.get("node");
    const methodFilter = urlObj.searchParams.get("method");
    const statusFilter = urlObj.searchParams.get("status");

    const scheduledFullRuns = collectSummaryRecords(paths)
      .map((r) => r.summary)
      .filter((s) => s.run_type === "full" && s.trigger === "scheduled" && s.run_status === "completed");

    const cases = loadCaseCatalog(paths, scheduledFullRuns).filter((c) => {
      if (projectFilter && c.project !== projectFilter) return false;
      if (nodeFilter && c.node !== nodeFilter) return false;
      if (methodFilter && c.method !== methodFilter) return false;
      if (statusFilter && c.status !== statusFilter) return false;
      return true;
    });

    sendJson(res, 200, {
      total: cases.length,
      requirements: readRequirements(paths.metaDir),
      cases,
    });
    return true;
  }

  if (method === "GET" && pathname === "/api/graph") {
    const graph = loadGraphJson(paths);
    if (graph) {
      sendJson(res, 200, graph);
      return true;
    }
    const nodesYaml = loadNodesYaml(paths.metaDir);
    const emptyGraph: GraphJson = {
      schema_version: 1,
      generated_at: new Date().toISOString(),
      source_run_id: null,
      coverage: {
        verified_nodes: 0,
        total_registered_nodes: nodesYaml?.nodes.length ?? 0,
        rate: 0,
      },
      nodes: (nodesYaml?.nodes ?? []).map((n) => ({
        id: n.id,
        project: n.id.split(".")[0] ?? "shared",
        registered: true,
        status: "empty",
        has_failure_flag: false,
        cases: [],
      })),
      edges: [],
      candidate_nodes: [],
    };
    sendJson(res, 200, emptyGraph);
    return true;
  }

  if (method === "POST" && (req.headers.origin && req.headers.origin !== "http://" + req.headers.host ||
      !req.headers["content-type"]?.startsWith("application/json"))) {
    sendJson(res, 403, { error: "Expected same-origin JSON" });
    return true;
  }
  if (pathname === "/api/settings" && (method === "GET" || method === "POST")) {
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) {
      sendJson(res, 403, { error: "请在本机工作台设置浏览器模式" });
      return true;
    }
    if (method === "POST") {
      const body: unknown = await readJsonBody(req).catch(() => null);
      if (!body || typeof body !== "object" || !("headless" in body) || typeof body.headless !== "boolean") {
        sendJson(res, 400, { error: "无头模式需要布尔值" });
        return true;
      }
      try {
        saveBrowserMode(body.headless, deps.configPath);
        deps.config.headless = body.headless;
      } catch {
        sendJson(res, 500, { error: "无法保存浏览器模式，请检查项目配置及写入权限" });
        return true;
      }
    }
    if (method === "GET") refreshBrowserMode(deps);
    sendJson(res, 200, { headless: deps.config.headless });
    return true;
  }
  if (method === "GET" && pathname === "/api/jobs") {
    sendJson(res, 200, { jobs: deps.replay?.jobs ?? [] });
    return true;
  }
  const action = /^\/api\/jobs\/([\w-]+)\/(pause|resume|stop)$/.exec(pathname);
  if (method === "POST" && action && deps.replay) {
    const ok = deps.replay.control(action[1], action[2]);
    sendJson(res, ok ? 200 : 409, ok ? { ok } : { error: "任务状态已变化" });
    return true;
  }

  if (method === "POST" && pathname === "/api/rerun") {
    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "INVALID_BODY";
      sendJson(res, msg === "PAYLOAD_TOO_LARGE" ? 413 : 400, { error: msg });
      return true;
    }

    const bodyObj = (rawBody && typeof rawBody === "object" ? rawBody : {}) as Record<string, unknown>;
    const queueCandidate: QueueJson = {
      schema_version: 1,
      project: typeof bodyObj.project === "string" ? bodyObj.project : "",
      case_ids: bodyObj.case_ids as QueueJson["case_ids"],
      workers: bodyObj.workers as number | undefined,
      trigger: "manual",
      requested_at: new Date().toISOString(),
      ...(typeof bodyObj.requested_by === "string" && bodyObj.requested_by
        ? { requested_by: bodyObj.requested_by }
        : {}),
    };

    if (!validateQueueJson(queueCandidate)) {
      sendJson(res, 400, {
        error: "Invalid rerun payload: expected { project: string, case_ids: 'all' | string[] }",
      });
      return true;
    }

    const rerunInput: RerunRequestInput = {
      project: queueCandidate.project,
      case_ids: queueCandidate.case_ids,
      workers: queueCandidate.workers,
      ...(queueCandidate.requested_by ? { requested_by: queueCandidate.requested_by } : {}),
    };

    if (paths.mode === "server") {
      const queueFilePath = enqueueTask(paths.queueDir, queueCandidate);
      const result: RerunResult = {
        accepted: true,
        mode: "server_queue",
        queue_file: basename(queueFilePath),
        message: "Manual rerun task queued for serial execution by aitest poll.",
      };
      sendJson(res, 202, result);
      return true;
    }

    if (!deps.replay) {
      sendJson(res, 503, { error: "Local replay unavailable" });
      return true;
    }
    refreshBrowserMode(deps);
    const id = deps.replay.enqueue(deps.config, rerunInput);
    sendJson(res, 202, { accepted: true, mode: "local", run_id: id, message: "已加入本地回放队列" });
    return true;
  }

  sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
  return true;
}
