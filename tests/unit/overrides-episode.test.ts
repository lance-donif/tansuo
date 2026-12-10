import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  computeDefectCycles,
  mergeOverrides,
  type DefectCycleRecord,
} from "../../src/core/overrides.ts";
import {
  assertValid,
  validateOverridesYaml,
  type CasePriority,
  type FailureCategory,
  type OverridesYaml,
  type RunStatus,
  type RunTrigger,
  type RunType,
  type SummaryCaseResult,
  type SummaryJson,
} from "../../src/core/schemas.ts";

let tempDir = "";

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "overrides-episode-test-"));
});

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

function makeCaseResult(overrides: Partial<SummaryCaseResult> = {}): SummaryCaseResult {
  const result = overrides.result ?? "failed";
  const category: FailureCategory | undefined =
    result === "passed" ? undefined : (overrides.category ?? "suspected_bug");

  return {
    case_id: overrides.case_id ?? "case-001",
    project: overrides.project ?? "demo",
    node: overrides.node ?? "demo.login",
    title: overrides.title ?? "Login flow",
    method: overrides.method ?? "crud",
    priority: overrides.priority ?? "P1",
    owner: overrides.owner ?? "alice",
    assert_hash: overrides.assert_hash ?? "hash-v1",
    approved: overrides.approved ?? true,
    result,
    category,
    needs_confirm: overrides.needs_confirm,
    duration_ms: overrides.duration_ms ?? 120,
    navigations: overrides.navigations ?? [],
  };
}

function makeSummary(
  runId: string,
  startedAt: string,
  cases: SummaryCaseResult[],
  options: {
    run_type?: RunType;
    trigger?: RunTrigger;
    run_status?: RunStatus;
    projects?: string[];
  } = {},
): SummaryJson {
  const passed = cases.filter((c) => c.result === "passed").length;
  const failed = cases.length - passed;
  return {
    schema_version: 1,
    run_id: runId,
    run_type: options.run_type ?? "full",
    trigger: options.trigger ?? "scheduled",
    run_status: options.run_status ?? "completed",
    started_at: startedAt,
    finished_at: startedAt,
    duration_ms: 1000,
    projects: options.projects ?? ["demo"],
    stats: {
      total: cases.length,
      passed,
      failed,
      env_error: cases.filter((c) => c.category === "env_error").length,
      env_error_needs_confirm: 0,
      locator_drift: cases.filter((c) => c.category === "locator_drift").length,
      suspected_bug: cases.filter((c) => c.category === "suspected_bug").length,
      suspected_bug_needs_confirm: cases.filter(
        (c) => c.category === "suspected_bug" && c.needs_confirm,
      ).length,
      requirement_changed: cases.filter((c) => c.category === "requirement_changed").length,
    },
    cases,
  };
}

function writeAndLoadOverrides(fileName: string, doc: OverridesYaml): OverridesYaml {
  const filePath = join(tempDir, fileName);
  writeFileSync(filePath, stringifyYaml(doc), "utf-8");
  const parsed = parseYaml(readFileSync(filePath, "utf-8"));
  return assertValid(validateOverridesYaml, parsed, filePath);
}

describe("computeDefectCycles", () => {
  it("groups consecutive suspected_bug failures, closes on pass, and opens a new cycle on regression", () => {
    const run1 = makeSummary("run-001", "2026-01-01T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h1", priority: "P1", needs_confirm: false }),
    ]);
    const run2 = makeSummary("run-002", "2026-01-02T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h1", priority: "P0", needs_confirm: true }),
    ]);
    const run3 = makeSummary("run-003", "2026-01-03T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h1", result: "passed" }),
    ]);
    const run4 = makeSummary("run-004", "2026-01-04T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h1", priority: "P2", needs_confirm: false }),
    ]);
    const run5 = makeSummary("run-005", "2026-01-05T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h1", priority: "P1", needs_confirm: false }),
    ]);

    // Pass summaries out of chronological order to verify deterministic sorting.
    const cycles = computeDefectCycles([run4, run2, run5, run1, run3]);

    assert.equal(cycles.length, 2);

    const [firstCycle, regressionCycle] = cycles;
    assert.deepEqual(firstCycle, {
      case_id: "case-001",
      project: "demo",
      assert_hash: "h1",
      cycle_start_run_id: "run-001",
      last_run_id: "run-002",
      priority: "P0",
      active: false,
      closed_in_run_id: "run-003",
      consecutive_failures: 2,
      needs_confirm: true,
    });

    assert.deepEqual(regressionCycle, {
      case_id: "case-001",
      project: "demo",
      assert_hash: "h1",
      cycle_start_run_id: "run-004",
      last_run_id: "run-005",
      priority: "P1",
      active: true,
      consecutive_failures: 2,
      needs_confirm: false,
    });
  });

  it("ignores non-full or aborted runs and non-suspected_bug failures", () => {
    const run1 = makeSummary("run-001", "2026-01-01T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h1" }),
    ]);
    const rerunPass = makeSummary(
      "run-002-rerun",
      "2026-01-02T00:00:00Z",
      [makeCaseResult({ case_id: "case-001", assert_hash: "h1", result: "passed" })],
      { run_type: "rerun", trigger: "manual" },
    );
    const packageFail = makeSummary(
      "run-002-pkg",
      "2026-01-02T01:00:00Z",
      [makeCaseResult({ case_id: "case-002", assert_hash: "h2" })],
      { run_type: "package" },
    );
    const abortedFull = makeSummary(
      "run-003-aborted",
      "2026-01-03T00:00:00Z",
      [makeCaseResult({ case_id: "case-001", assert_hash: "h1", result: "passed" })],
      { run_status: "aborted" },
    );
    const envAndDriftRun = makeSummary("run-004", "2026-01-04T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h1", category: "env_error" }),
      makeCaseResult({ case_id: "case-003", assert_hash: "h3", category: "locator_drift" }),
    ]);

    const cycles = computeDefectCycles([run1, rerunPass, packageFail, abortedFull, envAndDriftRun]);

    assert.equal(cycles.length, 1);
    assert.equal(cycles[0]?.case_id, "case-001");
    assert.equal(cycles[0]?.cycle_start_run_id, "run-001");
    assert.equal(cycles[0]?.active, true);
    assert.equal(cycles[0]?.consecutive_failures, 1);
  });

  it("closes an open cycle and starts a new one when assert_hash changes across failures", () => {
    const run1 = makeSummary("run-001", "2026-01-01T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h1" }),
    ]);
    const run2 = makeSummary("run-002", "2026-01-02T00:00:00Z", [
      makeCaseResult({ case_id: "case-001", assert_hash: "h2" }),
    ]);

    const cycles = computeDefectCycles([run1, run2]);

    assert.equal(cycles.length, 2);
    assert.equal(cycles[0]?.assert_hash, "h1");
    assert.equal(cycles[0]?.cycle_start_run_id, "run-001");
    assert.equal(cycles[0]?.active, false);
    assert.equal(cycles[0]?.closed_in_run_id, "run-002");

    assert.equal(cycles[1]?.assert_hash, "h2");
    assert.equal(cycles[1]?.cycle_start_run_id, "run-002");
    assert.equal(cycles[1]?.active, true);
    assert.equal(cycles[1]?.consecutive_failures, 1);
  });
});

describe("mergeOverrides — defect cycle overrides", () => {
  it("binds confirmed_bug/false_positive/severity strictly to (case_id, assert_hash, cycle_start_run_id)", () => {
    const cycles = computeDefectCycles([
      makeSummary("run-001", "2026-01-01T00:00:00Z", [
        makeCaseResult({ case_id: "case-bug-en", assert_hash: "h-bug-en", priority: "P1" }),
        makeCaseResult({ case_id: "case-bug-zh", assert_hash: "h-bug-zh", priority: "P2" }),
        makeCaseResult({ case_id: "case-fp-en", assert_hash: "h-fp-en", priority: "P1" }),
        makeCaseResult({ case_id: "case-fp-zh", assert_hash: "h-fp-zh", priority: "P0" }),
      ]),
      makeSummary("run-002", "2026-01-02T00:00:00Z", [
        makeCaseResult({ case_id: "case-bug-en", assert_hash: "h-bug-en", result: "passed" }),
        makeCaseResult({ case_id: "case-bug-zh", assert_hash: "h-bug-zh", result: "passed" }),
        makeCaseResult({ case_id: "case-fp-en", assert_hash: "h-fp-en", result: "passed" }),
        makeCaseResult({ case_id: "case-fp-zh", assert_hash: "h-fp-zh", result: "passed" }),
      ]),
      makeSummary("run-003", "2026-01-03T00:00:00Z", [
        makeCaseResult({ case_id: "case-bug-en", assert_hash: "h-bug-en", priority: "P1" }),
        makeCaseResult({ case_id: "case-bug-zh", assert_hash: "h-bug-zh", priority: "P2" }),
        makeCaseResult({ case_id: "case-fp-en", assert_hash: "h-fp-en", priority: "P1" }),
        makeCaseResult({ case_id: "case-fp-zh", assert_hash: "h-fp-zh", priority: "P0" }),
      ]),
    ]);

    const overrides = writeAndLoadOverrides("demo.yaml", {
      schema_version: 1,
      project: "demo",
      defect_overrides: [
        {
          case_id: "case-bug-en",
          assert_hash: "h-bug-en",
          cycle_start_run_id: "run-001",
          decision: "confirmed_bug",
          severity: "P0",
          reason: "Verified payment bug",
        },
        {
          case_id: "case-bug-zh",
          assert_hash: "h-bug-zh",
          cycle_start_run_id: "run-001",
          decision: "确认缺陷",
          severity: "P1",
          reason: "已提单追踪",
        },
        {
          case_id: "case-fp-en",
          assert_hash: "h-fp-en",
          cycle_start_run_id: "run-001",
          decision: "false_positive",
          reason: "Transient seed collision",
        },
        {
          case_id: "case-fp-zh",
          assert_hash: "h-fp-zh",
          cycle_start_run_id: "run-001",
          decision: "误报",
          reason: "环境数据抖动",
        },
      ],
    });

    const resolved = mergeOverrides("demo", overrides, cycles);

    const byKey = new Map(
      resolved.map((r) => [`${r.case_id}:${r.cycle_start_run_id}`, r] as const),
    );

    // Historical closed cycles retain confirmed/false-positive counts and severity overrides.
    const oldConfirmed = resolved.filter((r) => !r.active && r.decision === "confirmed_bug");
    const oldFalsePositive = resolved.filter((r) => !r.active && r.decision === "false_positive");
    assert.equal(oldConfirmed.length, 2);
    assert.equal(oldFalsePositive.length, 2);

    assert.equal(byKey.get("case-bug-en:run-001")?.effective_severity, "P0");
    assert.equal(byKey.get("case-bug-en:run-001")?.reason, "Verified payment bug");
    assert.equal(byKey.get("case-bug-zh:run-001")?.effective_severity, "P1");
    assert.equal(byKey.get("case-bug-zh:run-001")?.reason, "已提单追踪");
    assert.equal(byKey.get("case-fp-en:run-001")?.effective_severity, "P1");
    assert.equal(byKey.get("case-fp-zh:run-001")?.effective_severity, "P0");

    // New regression cycles must NOT inherit old decisions, severity, or reason.
    for (const [caseId, expectedPriority] of [
      ["case-bug-en", "P1"],
      ["case-bug-zh", "P2"],
      ["case-fp-en", "P1"],
      ["case-fp-zh", "P0"],
    ] as ReadonlyArray<readonly [string, CasePriority]>) {
      const reg = byKey.get(`${caseId}:run-003`);
      assert.ok(reg, `expected regression cycle for ${caseId}`);
      assert.equal(reg.active, true);
      assert.equal(reg.decision, undefined);
      assert.equal(reg.effective_severity, expectedPriority);
      assert.equal(reg.reason, undefined);
    }
  });

  it("does not apply defect overrides when assert_hash, cycle_start_run_id, or project mismatches", () => {
    const cycles: DefectCycleRecord[] = [
      {
        case_id: "case-001",
        project: "demo",
        assert_hash: "hash-actual",
        cycle_start_run_id: "run-001",
        last_run_id: "run-001",
        priority: "P2",
        active: true,
        consecutive_failures: 1,
        needs_confirm: false,
      },
      {
        case_id: "case-002",
        project: "other-project",
        assert_hash: "hash-other",
        cycle_start_run_id: "run-001",
        last_run_id: "run-001",
        priority: "P1",
        active: true,
        consecutive_failures: 1,
        needs_confirm: false,
      },
    ];

    const overrides: OverridesYaml = {
      schema_version: 1,
      project: "demo",
      defect_overrides: [
        {
          case_id: "case-001",
          assert_hash: "hash-stale",
          cycle_start_run_id: "run-001",
          decision: "confirmed_bug",
          severity: "P0",
          reason: "Wrong hash",
        },
        {
          case_id: "case-001",
          assert_hash: "hash-actual",
          cycle_start_run_id: "run-999",
          decision: "false_positive",
          severity: "P0",
          reason: "Wrong cycle",
        },
      ],
    };

    const resolvedDemo = mergeOverrides("demo", overrides, cycles);
    assert.equal(resolvedDemo.length, 1);
    assert.equal(resolvedDemo[0]?.decision, undefined);
    assert.equal(resolvedDemo[0]?.effective_severity, "P2");
    assert.equal(resolvedDemo[0]?.reason, undefined);

    // Overrides belonging to "demo" must not leak into "other-project".
    const mismatchedOverrides: OverridesYaml = {
      schema_version: 1,
      project: "demo",
      defect_overrides: [
        {
          case_id: "case-002",
          assert_hash: "hash-other",
          cycle_start_run_id: "run-001",
          decision: "confirmed_bug",
          severity: "P0",
        },
      ],
    };
    const resolvedOther = mergeOverrides("other-project", mismatchedOverrides, cycles);
    assert.equal(resolvedOther.length, 1);
    assert.equal(resolvedOther[0]?.decision, undefined);
    assert.equal(resolvedOther[0]?.effective_severity, "P1");
  });

  it("supports severity-only defect overrides and rejects schema entries missing cycle_start_run_id", () => {
    const cycles = computeDefectCycles([
      makeSummary("run-001", "2026-01-01T00:00:00Z", [
        makeCaseResult({ case_id: "case-sev", assert_hash: "h-sev", priority: "P2" }),
      ]),
    ]);

    const overrides = writeAndLoadOverrides("demo.yaml", {
      schema_version: 1,
      project: "demo",
      defect_overrides: [
        {
          case_id: "case-sev",
          assert_hash: "h-sev",
          cycle_start_run_id: "run-001",
          severity: "P0",
          reason: "Escalated by QA",
        },
      ],
    });

    const resolved = mergeOverrides("demo", overrides, cycles);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]?.decision, undefined);
    assert.equal(resolved[0]?.effective_severity, "P0");
    assert.equal(resolved[0]?.reason, "Escalated by QA");

    // Schema enforces cycle_start_run_id on every defect_overrides entry.
    const invalidDoc = {
      schema_version: 1,
      project: "demo",
      defect_overrides: [
        {
          case_id: "case-sev",
          assert_hash: "h-sev",
          decision: "confirmed_bug",
        },
      ],
    };
    assert.equal(validateOverridesYaml(invalidDoc), false);
  });
});

describe("mergeOverrides — requirement overrides", () => {
  it("persists requirement_changed / 需求变更 across regression cycles until assert_hash changes", () => {
    const cycles = computeDefectCycles([
      // Cycle 1 with assert_hash = hash-v1
      makeSummary("run-001", "2026-01-01T00:00:00Z", [
        makeCaseResult({ case_id: "case-req-en", assert_hash: "hash-v1", priority: "P1" }),
        makeCaseResult({ case_id: "case-req-zh", assert_hash: "hash-zh-v1", priority: "P1" }),
      ]),
      // Pass closes Cycle 1
      makeSummary("run-002", "2026-01-02T00:00:00Z", [
        makeCaseResult({ case_id: "case-req-en", assert_hash: "hash-v1", result: "passed" }),
        makeCaseResult({ case_id: "case-req-zh", assert_hash: "hash-zh-v1", result: "passed" }),
      ]),
      // Cycle 2 regression with SAME assert_hash
      makeSummary("run-003", "2026-01-03T00:00:00Z", [
        makeCaseResult({ case_id: "case-req-en", assert_hash: "hash-v1", priority: "P1" }),
        makeCaseResult({ case_id: "case-req-zh", assert_hash: "hash-zh-v1", priority: "P1" }),
      ]),
      // Pass closes Cycle 2
      makeSummary("run-004", "2026-01-04T00:00:00Z", [
        makeCaseResult({ case_id: "case-req-en", assert_hash: "hash-v1", result: "passed" }),
        makeCaseResult({ case_id: "case-req-zh", assert_hash: "hash-zh-v1", result: "passed" }),
      ]),
      // Cycle 3 failure after assertion YAML/script updated -> NEW assert_hash
      makeSummary("run-005", "2026-01-05T00:00:00Z", [
        makeCaseResult({ case_id: "case-req-en", assert_hash: "hash-v2", priority: "P1" }),
        makeCaseResult({ case_id: "case-req-zh", assert_hash: "hash-zh-v2", priority: "P1" }),
      ]),
    ]);

    const overrides = writeAndLoadOverrides("demo.yaml", {
      schema_version: 1,
      project: "demo",
      requirement_overrides: [
        {
          case_id: "case-req-en",
          assert_hash: "hash-v1",
          decision: "requirement_changed",
          reason: "Copy updated in PRD-42",
        },
        {
          case_id: "case-req-zh",
          assert_hash: "hash-zh-v1",
          decision: "需求变更",
          reason: "需求文档已调整按钮文案",
        },
      ],
    });

    const resolved = mergeOverrides("demo", overrides, cycles);
    const byKey = new Map(
      resolved.map((r) => [`${r.case_id}:${r.cycle_start_run_id}`, r] as const),
    );

    // Cycle 1 & Cycle 2 (same assert_hash) both receive requirement_changed.
    assert.equal(byKey.get("case-req-en:run-001")?.decision, "requirement_changed");
    assert.equal(byKey.get("case-req-en:run-001")?.reason, "Copy updated in PRD-42");
    assert.equal(byKey.get("case-req-en:run-003")?.decision, "requirement_changed");
    assert.equal(byKey.get("case-req-en:run-003")?.reason, "Copy updated in PRD-42");

    assert.equal(byKey.get("case-req-zh:run-001")?.decision, "requirement_changed");
    assert.equal(byKey.get("case-req-zh:run-001")?.reason, "需求文档已调整按钮文案");
    assert.equal(byKey.get("case-req-zh:run-003")?.decision, "requirement_changed");
    assert.equal(byKey.get("case-req-zh:run-003")?.reason, "需求文档已调整按钮文案");

    // Cycle 3 (assert_hash changed to v2) no longer matches the old requirement override.
    assert.equal(byKey.get("case-req-en:run-005")?.decision, undefined);
    assert.equal(byKey.get("case-req-en:run-005")?.reason, undefined);
    assert.equal(byKey.get("case-req-zh:run-005")?.decision, undefined);
    assert.equal(byKey.get("case-req-zh:run-005")?.reason, undefined);
  });

  it("lets cycle-specific defect decision take precedence over requirement_override for that cycle only", () => {
    const cycles = computeDefectCycles([
      makeSummary("run-001", "2026-01-01T00:00:00Z", [
        makeCaseResult({ case_id: "case-both", assert_hash: "hash-v1", priority: "P2" }),
      ]),
      makeSummary("run-002", "2026-01-02T00:00:00Z", [
        makeCaseResult({ case_id: "case-both", assert_hash: "hash-v1", result: "passed" }),
      ]),
      makeSummary("run-003", "2026-01-03T00:00:00Z", [
        makeCaseResult({ case_id: "case-both", assert_hash: "hash-v1", priority: "P2" }),
      ]),
    ]);

    const overrides = writeAndLoadOverrides("demo.yaml", {
      schema_version: 1,
      project: "demo",
      defect_overrides: [
        {
          case_id: "case-both",
          assert_hash: "hash-v1",
          cycle_start_run_id: "run-001",
          decision: "false_positive",
          severity: "P0",
          reason: "Cycle 1 triaged as false positive",
        },
      ],
      requirement_overrides: [
        {
          case_id: "case-both",
          assert_hash: "hash-v1",
          decision: "requirement_changed",
          reason: "Pending spec update",
        },
      ],
    });

    const resolved = mergeOverrides("demo", overrides, cycles);
    assert.equal(resolved.length, 2);

    // Cycle 1 uses its specific defect_override.
    assert.equal(resolved[0]?.cycle_start_run_id, "run-001");
    assert.equal(resolved[0]?.decision, "false_positive");
    assert.equal(resolved[0]?.effective_severity, "P0");
    assert.equal(resolved[0]?.reason, "Cycle 1 triaged as false positive");

    // Cycle 2 has no defect_override, so requirement_override still applies until assert_hash changes.
    assert.equal(resolved[1]?.cycle_start_run_id, "run-003");
    assert.equal(resolved[1]?.decision, "requirement_changed");
    assert.equal(resolved[1]?.effective_severity, "P2");
    assert.equal(resolved[1]?.reason, "Pending spec update");
  });
});
