import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { stringify as stringifyYaml } from "yaml";
import {
  buildBusinessGraph,
  matchNodeRoute,
  normalizeRouteUrl,
} from "../../src/core/graph-builder.ts";
import {
  assertValid,
  validateGraphJson,
  type CaseLifecycleStatus,
  type CaseYaml,
  type FailureCategory,
  type NodesYaml,
  type RunType,
  type SummaryCaseResult,
  type SummaryJson,
} from "../../src/core/schemas.ts";

const tempDirs: string[] = [];

function createTempDir(prefix = "aitest-graph-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface LibraryCaseInput {
  id: string;
  project: string;
  node: string;
  title?: string;
  status?: CaseLifecycleStatus;
  metaStatus?: CaseLifecycleStatus;
}

function writeLibraryCase(libraryDir: string, input: LibraryCaseInput): void {
  const caseDir = join(libraryDir, input.project, input.id);
  mkdirSync(caseDir, { recursive: true });

  const caseYaml: CaseYaml = {
    schema_version: 1,
    id: input.id,
    title: input.title ?? `Case ${input.id}`,
    project: input.project,
    node: input.node,
    method: "crud",
    automation: "auto",
    requirement: `REQ-${input.id}`,
    owner: "alice",
    priority: "P1",
    preconditions: [],
    ...(input.status ? { status: input.status } : {}),
    steps: [{ no: "1", kind: "action", text: "Open page" }],
    expected: [{ step: "1", matcher: "toBeVisible" }],
  };

  writeFileSync(join(caseDir, `${input.id}.yaml`), stringifyYaml(caseYaml), "utf8");
  writeFileSync(
    join(caseDir, `${input.id}.spec.ts`),
    "// minimal spec fixture for graph-builder unit tests\n",
    "utf8",
  );

  if (input.metaStatus) {
    const metaPath = join(libraryDir, input.project, "_meta.json");
    const meta: {
      schema_version: 1;
      project: string;
      cases: Record<string, unknown>;
    } = existsSync(metaPath)
      ? (JSON.parse(readFileSync(metaPath, "utf8")) as {
          schema_version: 1;
          project: string;
          cases: Record<string, unknown>;
        })
      : {
          schema_version: 1,
          project: input.project,
          cases: {},
        };
    meta.cases[input.id] = {
      case_id: input.id,
      owner: "alice",
      co_owners: [],
      status: input.metaStatus,
      assert_hash: "hash-a",
      content_hash: "hash-c",
      updated_at: "2026-12-10T00:00:00.000Z",
    };
    writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");
  }
}

function makeSummaryCase(overrides: {
  case_id: string;
  project: string;
  node: string;
  result: "passed" | "failed";
  category?: FailureCategory;
  navigations: string[];
}): SummaryCaseResult {
  return {
    case_id: overrides.case_id,
    project: overrides.project,
    node: overrides.node,
    title: `Case ${overrides.case_id}`,
    method: "crud",
    priority: "P1",
    owner: "alice",
    assert_hash: "assert-hash",
    approved: true,
    result: overrides.result,
    ...(overrides.category ? { category: overrides.category } : {}),
    duration_ms: 100,
    navigations: overrides.navigations,
  };
}

function makeSummary(
  runId: string,
  startedAt: string,
  cases: SummaryCaseResult[],
  runType: RunType = "full",
): SummaryJson {
  return {
    schema_version: 1,
    run_id: runId,
    run_type: runType,
    trigger: runType === "full" ? "scheduled" : "manual",
    run_status: "completed",
    started_at: startedAt,
    finished_at: startedAt,
    duration_ms: 1000,
    projects: Array.from(new Set(cases.map((c) => c.project))),
    stats: {
      total: cases.length,
      passed: cases.filter((c) => c.result === "passed").length,
      failed: cases.filter((c) => c.result === "failed").length,
      env_error: cases.filter((c) => c.category === "env_error").length,
      env_error_needs_confirm: 0,
      locator_drift: cases.filter((c) => c.category === "locator_drift").length,
      suspected_bug: cases.filter((c) => c.category === "suspected_bug").length,
      suspected_bug_needs_confirm: 0,
      requirement_changed: cases.filter((c) => c.category === "requirement_changed").length,
    },
    cases,
  };
}

describe("normalizeRouteUrl", () => {
  it("strips scheme, host, port, and non-whitelisted query parameters", () => {
    assert.equal(
      normalizeRouteUrl("https://crm.internal:8443/orders/list?tab=open&token=secret&sort=asc", [
        "sort",
        "tab",
      ]),
      "/orders/list?sort=asc&tab=open",
    );
    assert.equal(normalizeRouteUrl("http://localhost:3000/dashboard?foo=1&bar=2"), "/dashboard");
    assert.equal(normalizeRouteUrl("   "), "/");
  });

  it("normalizes numeric and UUID path segments to :id while preserving non-ID segments", () => {
    assert.equal(
      normalizeRouteUrl(
        "https://app.example.com/tenants/1024/orders/550e8400-e29b-41d4-a716-446655440000/items/99",
      ),
      "/tenants/:id/orders/:id/items/:id",
    );
    assert.equal(
      normalizeRouteUrl("/users/550E8400-E29B-41D4-A716-446655440000/v2/profile"),
      "/users/:id/v2/profile",
    );
  });

  it("preserves SPA hash routes and normalizes hash segments and hash query params", () => {
    assert.equal(
      normalizeRouteUrl("https://spa.example.com/#/customers/42/contacts?view=grid&ts=12345", [
        "view",
      ]),
      "/#/customers/:id/contacts?view=grid",
    );
    assert.equal(
      normalizeRouteUrl(
        "/app/#/orders/550e8400-e29b-41d4-a716-446655440000/detail?token=abc",
      ),
      "/app#/orders/:id/detail",
    );
    assert.equal(normalizeRouteUrl("https://spa.example.com/home#"), "/home");
  });
});

describe("matchNodeRoute", () => {
  it("prefers <project>.* over shared.* and prevents cross-project collision", () => {
    const nodesYaml: NodesYaml = {
      schema_version: 1,
      nodes: [
        {
          id: "shared.login",
          routes: ["/login"],
        },
        {
          id: "erp.orders",
          routes: ["/orders/:id", "/orders"],
        },
        {
          id: "crm.login",
          routes: ["/login"],
        },
        {
          id: "crm.orders",
          routes: ["/orders/:id"],
        },
      ],
    };

    const crmLogin = matchNodeRoute("crm", "https://crm.example.com/login?next=/home", nodesYaml);
    assert.equal(crmLogin?.id, "crm.login");

    const erpLogin = matchNodeRoute("erp", "https://erp.example.com/login", nodesYaml);
    assert.equal(erpLogin?.id, "shared.login");

    const billingOrders = matchNodeRoute("billing", "/orders/42", nodesYaml);
    assert.equal(billingOrders, null);

    const crmOrderUuid = matchNodeRoute(
      "crm",
      "https://crm.example.com/orders/550e8400-e29b-41d4-a716-446655440000",
      nodesYaml,
    );
    assert.equal(crmOrderUuid?.id, "crm.orders");
  });

  it("matches SPA hash templates and template query parameters", () => {
    const nodesYaml: NodesYaml = {
      schema_version: 1,
      nodes: [
        {
          id: "crm.customer_tab",
          routes: ["/#/customers/:id?tab=billing"],
        },
      ],
    };

    assert.equal(
      matchNodeRoute("crm", "https://crm.local/#/customers/88?tab=billing&noise=1", nodesYaml)?.id,
      "crm.customer_tab",
    );
    assert.equal(
      matchNodeRoute("crm", "https://crm.local/#/customers/88?tab=profile", nodesYaml),
      null,
    );
  });
});

describe("buildBusinessGraph", () => {
  it("derives node statuses, bug/env rollback with has_failure_flag, and coverage denominator", () => {
    const libDir = createTempDir();
    const nodesYaml: NodesYaml = {
      schema_version: 1,
      nodes: [
        { id: "crm.verified_page", routes: ["/verified"] },
        { id: "crm.buggy_page", aliases: ["crm.legacy_buggy"], routes: ["/buggy"] },
        { id: "crm.drift_page", routes: ["/drift"] },
        { id: "crm.new_page", routes: ["/new"] },
        { id: "crm.empty_page", routes: ["/empty"] },
      ],
    };

    writeLibraryCase(libDir, { id: "C1", project: "crm", node: "crm.verified_page" });
    writeLibraryCase(libDir, { id: "C2", project: "crm", node: "crm.legacy_buggy" });
    writeLibraryCase(libDir, { id: "C3", project: "crm", node: "crm.drift_page" });
    writeLibraryCase(libDir, { id: "C4", project: "crm", node: "crm.drift_page" });
    writeLibraryCase(libDir, { id: "C5", project: "crm", node: "crm.new_page" });

    const run1 = makeSummary("run-1", "2026-12-09T01:00:00.000Z", [
      makeSummaryCase({
        case_id: "C1",
        project: "crm",
        node: "crm.verified_page",
        result: "passed",
        navigations: ["/verified"],
      }),
      makeSummaryCase({
        case_id: "C2",
        project: "crm",
        node: "crm.buggy_page",
        result: "passed",
        navigations: ["/buggy"],
      }),
      makeSummaryCase({
        case_id: "C3",
        project: "crm",
        node: "crm.drift_page",
        result: "failed",
        category: "locator_drift",
        navigations: ["/drift"],
      }),
      makeSummaryCase({
        case_id: "C4",
        project: "crm",
        node: "crm.drift_page",
        result: "passed",
        navigations: ["/drift"],
      }),
    ]);

    const run2 = makeSummary("run-2", "2026-12-10T01:00:00.000Z", [
      makeSummaryCase({
        case_id: "C1",
        project: "crm",
        node: "crm.verified_page",
        result: "passed",
        navigations: ["/verified", "https://crm.local/unregistered/77?x=1"],
      }),
      makeSummaryCase({
        case_id: "C2",
        project: "crm",
        node: "crm.buggy_page",
        result: "failed",
        category: "suspected_bug",
        navigations: ["/buggy"],
      }),
      makeSummaryCase({
        case_id: "C3",
        project: "crm",
        node: "crm.drift_page",
        result: "failed",
        category: "env_error",
        navigations: ["/drift"],
      }),
      makeSummaryCase({
        case_id: "C4",
        project: "crm",
        node: "crm.drift_page",
        result: "failed",
        category: "requirement_changed",
        navigations: ["/drift"],
      }),
    ]);

    // Rerun should be ignored by buildBusinessGraph
    const rerunIgnored = makeSummary(
      "rerun-3",
      "2026-12-10T05:00:00.000Z",
      [
        makeSummaryCase({
          case_id: "C2",
          project: "crm",
          node: "crm.buggy_page",
          result: "passed",
          navigations: ["/buggy"],
        }),
      ],
      "rerun",
    );

    const graph = buildBusinessGraph(libDir, [run2, rerunIgnored, run1], nodesYaml);
    assertValid(validateGraphJson, graph, "graph.json");

    assert.equal(graph.source_run_id, "run-2");
    assert.deepEqual(graph.coverage, {
      verified_nodes: 1,
      total_registered_nodes: 5,
      rate: 1 / 5,
    });

    const byId = new Map(graph.nodes.map((n) => [n.id, n]));

    assert.equal(byId.get("crm.verified_page")?.status, "verified");
    assert.equal(byId.get("crm.verified_page")?.has_failure_flag, false);

    // Case C2 passed in run-1 then suspected_bug in run-2 -> case rolls back to verified + failure flag,
    // while node status requires all active cases passed in latest full run -> pending + failure flag.
    const buggyNode = byId.get("crm.buggy_page");
    assert.equal(buggyNode?.status, "pending");
    assert.equal(buggyNode?.has_failure_flag, true);
    assert.equal(buggyNode?.cases[0]?.case_id, "C2");
    assert.equal(buggyNode?.cases[0]?.status, "verified");
    assert.equal(buggyNode?.cases[0]?.has_failure_flag, true);
    assert.equal(buggyNode?.cases[0]?.last_category, "suspected_bug");

    // C3 had locator_drift in run-1 then env_error in run-2 -> rolls back to pending + has_failure_flag.
    // C4 had requirement_changed in run-2 -> pending + has_failure_flag: false.
    const driftNode = byId.get("crm.drift_page");
    assert.equal(driftNode?.status, "pending");
    assert.equal(driftNode?.has_failure_flag, true);
    assert.deepEqual(
      driftNode?.cases.map((c) => ({
        id: c.case_id,
        status: c.status,
        flag: c.has_failure_flag,
      })),
      [
        { id: "C3", status: "pending", flag: true },
        { id: "C4", status: "pending", flag: false },
      ],
    );

    // Newly added case C5 with no full results -> pending, no failure flag
    assert.equal(byId.get("crm.new_page")?.status, "pending");
    assert.equal(byId.get("crm.new_page")?.cases[0]?.status, "pending");
    assert.equal(byId.get("crm.new_page")?.cases[0]?.has_failure_flag, false);

    // No mounted cases -> empty
    assert.equal(byId.get("crm.empty_page")?.status, "empty");
    assert.equal(byId.get("crm.empty_page")?.has_failure_flag, false);

    // Unmatched route emitted to candidate_nodes and excluded from coverage denominator
    assert.deepEqual(graph.candidate_nodes, [
      {
        url_pattern: "/unregistered/:id",
        project: "crm",
        seen_in_cases: ["C1"],
      },
    ]);
  });

  it("excludes self-loops when consecutive navigations match the same node", () => {
    const libDir = createTempDir();
    const nodesYaml: NodesYaml = {
      schema_version: 1,
      nodes: [
        { id: "shared.login", routes: ["/login"] },
        { id: "crm.orders", routes: ["/orders/:id", "/orders"] },
        { id: "crm.checkout", routes: ["/checkout"] },
      ],
    };

    writeLibraryCase(libDir, { id: "C1", project: "crm", node: "crm.orders" });

    const run1 = makeSummary("run-1", "2026-12-10T01:00:00.000Z", [
      makeSummaryCase({
        case_id: "C1",
        project: "crm",
        node: "crm.orders",
        result: "passed",
        navigations: ["/login", "/orders", "/orders/100", "/orders/200", "/checkout"],
      }),
    ]);

    const graph = buildBusinessGraph(libDir, [run1], nodesYaml);
    assertValid(validateGraphJson, graph, "graph.json");

    assert.deepEqual(
      graph.edges.map((e) => `${e.from_node}->${e.to_node}`),
      ["crm.orders->crm.checkout", "shared.login->crm.orders"],
    );
  });

  it("associates active edges from latest passed + current full runs, unbinds stale/archived cases, removes orphans, and honors excluded_edges", () => {
    const libDir = createTempDir();
    const nodesYaml: NodesYaml = {
      schema_version: 1,
      nodes: [
        { id: "crm.a", routes: ["/a"] },
        { id: "crm.b", routes: ["/b"] },
        { id: "crm.c", routes: ["/c"] },
        { id: "crm.d", routes: ["/d"] },
      ],
      excluded_edges: [["crm.a", "crm.d"]],
    };

    // C_REROUTED: passed run-0 (a->b), passed run-1 (a->c), passed run-2 (a->c) => unbound from a->b!
    writeLibraryCase(libDir, { id: "C_REROUTED", project: "crm", node: "crm.a" });
    // C_ARCHIVED: passed run-0 (b->d), archived in YAML => unbound and b->d orphan edge removed!
    writeLibraryCase(libDir, {
      id: "C_ARCHIVED",
      project: "crm",
      node: "crm.b",
      status: "archived",
    });
    // C_DRIFT: passed run-1 (b->c), failed locator_drift run-2 before reaching c ([/b]) => edge kept as pending
    writeLibraryCase(libDir, { id: "C_DRIFT", project: "crm", node: "crm.b" });
    // C_BUG: passed run-1 (c->d), failed suspected_bug run-2 before reaching d ([/c]) => edge verified + has_failure_flag
    writeLibraryCase(libDir, { id: "C_BUG", project: "crm", node: "crm.c" });
    // C_EXCLUDED: traversed excluded edge a->d and failed locator_drift => still status: "excluded", has_failure_flag: false
    writeLibraryCase(libDir, { id: "C_EXCLUDED", project: "crm", node: "crm.a" });

    const run0 = makeSummary("run-0", "2026-12-08T01:00:00.000Z", [
      makeSummaryCase({
        case_id: "C_REROUTED",
        project: "crm",
        node: "crm.a",
        result: "passed",
        navigations: ["/a", "/b"],
      }),
      makeSummaryCase({
        case_id: "C_ARCHIVED",
        project: "crm",
        node: "crm.b",
        result: "passed",
        navigations: ["/b", "/d"],
      }),
    ]);

    const run1 = makeSummary("run-1", "2026-12-09T01:00:00.000Z", [
      makeSummaryCase({
        case_id: "C_REROUTED",
        project: "crm",
        node: "crm.a",
        result: "passed",
        navigations: ["/a", "/c"],
      }),
      makeSummaryCase({
        case_id: "C_DRIFT",
        project: "crm",
        node: "crm.b",
        result: "passed",
        navigations: ["/b", "/c"],
      }),
      makeSummaryCase({
        case_id: "C_BUG",
        project: "crm",
        node: "crm.c",
        result: "passed",
        navigations: ["/c", "/d"],
      }),
      makeSummaryCase({
        case_id: "C_EXCLUDED",
        project: "crm",
        node: "crm.a",
        result: "passed",
        navigations: ["/a", "/d"],
      }),
    ]);

    const run2 = makeSummary("run-2", "2026-12-10T01:00:00.000Z", [
      makeSummaryCase({
        case_id: "C_REROUTED",
        project: "crm",
        node: "crm.a",
        result: "passed",
        navigations: ["/a", "/c"],
      }),
      makeSummaryCase({
        case_id: "C_DRIFT",
        project: "crm",
        node: "crm.b",
        result: "failed",
        category: "locator_drift",
        navigations: ["/b"],
      }),
      makeSummaryCase({
        case_id: "C_BUG",
        project: "crm",
        node: "crm.c",
        result: "failed",
        category: "suspected_bug",
        navigations: ["/c"],
      }),
      makeSummaryCase({
        case_id: "C_EXCLUDED",
        project: "crm",
        node: "crm.a",
        result: "failed",
        category: "locator_drift",
        navigations: ["/a"],
      }),
    ]);

    const graph = buildBusinessGraph(libDir, [run0, run1, run2], nodesYaml);
    assertValid(validateGraphJson, graph, "graph.json");

    assert.deepEqual(graph.edges, [
      {
        from_node: "crm.a",
        to_node: "crm.c",
        status: "verified",
        has_failure_flag: false,
        case_ids: ["C_REROUTED"],
      },
      {
        from_node: "crm.a",
        to_node: "crm.d",
        status: "excluded",
        has_failure_flag: false,
        case_ids: ["C_EXCLUDED"],
      },
      {
        from_node: "crm.b",
        to_node: "crm.c",
        status: "pending",
        has_failure_flag: false,
        case_ids: ["C_DRIFT"],
      },
      {
        from_node: "crm.c",
        to_node: "crm.d",
        status: "verified",
        has_failure_flag: true,
        case_ids: ["C_BUG"],
      },
    ]);
  });

  it("unbinds edges when a case is archived via _meta.json", () => {
    const libDir = createTempDir();
    const nodesYaml: NodesYaml = {
      schema_version: 1,
      nodes: [
        { id: "crm.a", routes: ["/a"] },
        { id: "crm.b", routes: ["/b"] },
      ],
    };

    writeLibraryCase(libDir, {
      id: "C_META_ARCHIVED",
      project: "crm",
      node: "crm.a",
      metaStatus: "archived",
    });

    const run1 = makeSummary("run-1", "2026-12-10T01:00:00.000Z", [
      makeSummaryCase({
        case_id: "C_META_ARCHIVED",
        project: "crm",
        node: "crm.a",
        result: "passed",
        navigations: ["/a", "/b"],
      }),
    ]);

    const graph = buildBusinessGraph(libDir, [run1], nodesYaml);
    assertValid(validateGraphJson, graph, "graph.json");

    assert.deepEqual(graph.edges, []);
    assert.equal(graph.nodes[0]?.status, "empty");
    assert.equal(graph.coverage.rate, 0);
  });
});
