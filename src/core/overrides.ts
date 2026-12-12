import { caseKey, isScheduledFull } from "./identity.ts";
import type { CasePriority, OverridesYaml, SummaryJson } from "./schemas.ts";

export interface DefectCycleRecord {
  case_id: string;
  project: string;
  assert_hash: string;
  cycle_start_run_id: string;
  last_run_id: string;
  priority: CasePriority;
  active: boolean;
  closed_in_run_id?: string;
  consecutive_failures: number;
  needs_confirm: boolean;
}

export interface ResolvedDefectMeta {
  case_id: string;
  project: string;
  assert_hash: string;
  cycle_start_run_id: string;
  last_run_id: string;
  active: boolean;
  consecutive_failures: number;
  needs_confirm: boolean;
  effective_severity: CasePriority;
  decision?: "confirmed_bug" | "false_positive" | "requirement_changed";
  reason?: string;
}

function normalizeDefectDecision(
  raw: string | undefined,
): "confirmed_bug" | "false_positive" | undefined {
  if (!raw) return undefined;
  if (raw === "confirmed_bug" || raw === "确认缺陷") return "confirmed_bug";
  if (raw === "false_positive" || raw === "误报") return "false_positive";
  return undefined;
}

/**
 * Computes consecutive failure cycles across chronological `run_type === "full"`
 * (and completed) summaries.
 * Passing closes an open cycle; a subsequent failure opens a new cycle with a new
 * `cycle_start_run_id`, preserving historical cycle records permanently.
 */
export function computeDefectCycles(fullSummaries: ReadonlyArray<SummaryJson>): DefectCycleRecord[] {
  const ordered = [...fullSummaries]
    .filter(isScheduledFull)
    .sort((a, b) => a.started_at.localeCompare(b.started_at) || a.run_id.localeCompare(b.run_id));

  const allCycles: DefectCycleRecord[] = [];
  const openByCaseId = new Map<string, DefectCycleRecord>();

  for (const summary of ordered) {
    for (const c of summary.cases) {
      const existingOpen = openByCaseId.get(caseKey(c.project, c.case_id));

      if (c.result === "passed") {
        if (existingOpen) {
          existingOpen.active = false;
          existingOpen.closed_in_run_id = summary.run_id;
          openByCaseId.delete(caseKey(c.project, c.case_id));
        }
        continue;
      }

      if (c.category === "suspected_bug") {
        if (existingOpen && existingOpen.assert_hash === c.assert_hash) {
          existingOpen.last_run_id = summary.run_id;
          existingOpen.priority = c.priority;
          existingOpen.consecutive_failures += 1;
          existingOpen.needs_confirm = Boolean(c.needs_confirm);
        } else {
          if (existingOpen) {
            existingOpen.active = false;
            existingOpen.closed_in_run_id = summary.run_id;
          }
          const newCycle: DefectCycleRecord = {
            case_id: c.case_id,
            project: c.project,
            assert_hash: c.assert_hash,
            cycle_start_run_id: summary.run_id,
            last_run_id: summary.run_id,
            priority: c.priority,
            active: true,
            consecutive_failures: 1,
            needs_confirm: Boolean(c.needs_confirm),
          };
          allCycles.push(newCycle);
          openByCaseId.set(caseKey(c.project, c.case_id), newCycle);
        }
      }
    }
  }

  return allCycles;
}

/**
 * Merges `meta/overrides/<project>.yaml` with computed defect cycles.
 * - Defect-cycle overrides (`confirmed_bug` / `false_positive` / `severity`) match strictly by
 *   `(case_id, assert_hash, cycle_start_run_id)`.
 * - Requirement-level overrides (`requirement_changed`) match by `(case_id, assert_hash)`.
 */
export function mergeOverrides(
  project: string,
  overridesYaml: OverridesYaml | null | undefined,
  cycles: ReadonlyArray<DefectCycleRecord>,
): ResolvedDefectMeta[] {
  const projectCycles = cycles.filter((cycle) => cycle.project === project);
  const defectMap = new Map<
    string,
    NonNullable<OverridesYaml["defect_overrides"]>[number]
  >();
  const reqMap = new Map<
    string,
    NonNullable<OverridesYaml["requirement_overrides"]>[number]
  >();

  if (overridesYaml && overridesYaml.project === project) {
    for (const d of overridesYaml.defect_overrides ?? []) {
      defectMap.set(`${d.case_id}\0${d.assert_hash}\0${d.cycle_start_run_id}`, d);
    }
    for (const r of overridesYaml.requirement_overrides ?? []) {
      reqMap.set(`${r.case_id}\0${r.assert_hash}`, r);
    }
  }

  return projectCycles.map((cycle) => {
    const defectOverride = defectMap.get(
      `${cycle.case_id}\0${cycle.assert_hash}\0${cycle.cycle_start_run_id}`,
    );
    const reqOverride = reqMap.get(`${cycle.case_id}\0${cycle.assert_hash}`);

    const defectDecision = normalizeDefectDecision(defectOverride?.decision);
    const decision = defectDecision ?? (reqOverride ? "requirement_changed" : undefined);

    return {
      case_id: cycle.case_id,
      project: cycle.project,
      assert_hash: cycle.assert_hash,
      cycle_start_run_id: cycle.cycle_start_run_id,
      last_run_id: cycle.last_run_id,
      active: cycle.active,
      consecutive_failures: cycle.consecutive_failures,
      needs_confirm: cycle.needs_confirm,
      effective_severity: defectOverride?.severity ?? cycle.priority,
      decision,
      reason: defectOverride?.reason ?? reqOverride?.reason,
    };
  });
}
