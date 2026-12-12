import { existsSync } from "node:fs";
import { join } from "node:path";
import { caseKey } from "./identity.ts";
import type { CaseYaml, SummaryJson } from "./schemas.ts";
import { readYamlWithFallback } from "./yaml-io.ts";

interface Requirement {
  project: string;
  id: string;
  title: string;
  source: string;
}

export function readRequirements(metaDir: string): Requirement[] {
  const path = join(metaDir, "requirements.yaml");
  if (!existsSync(path)) return [];
  const rows = readYamlWithFallback<unknown>(path);
  if (!Array.isArray(rows)) throw new Error("requirements.yaml must be a list");
  const seen = new Set<string>();
  return rows.map((row, index) => {
    if (!row || !["project","id","title","source"].every(k => typeof row[k] === "string" && row[k].trim())) {
      throw new Error("Invalid requirements.yaml row " + (index + 1));
    }
    const {project, id, title, source} = row;
    const key = caseKey(project,id);
    if (seen.has(key)) throw new Error("Duplicate requirement: " + key);
    seen.add(key);
    return {project, id, title, source};
  });
}

/** Only selected cases are in scope. An empty selection is not proof that no test exists. */
export function coverageMatrix(requirements: Requirement[], cases: Iterable<CaseYaml>, run: SummaryJson) {
  const byRequirement = new Map<string, CaseYaml[]>();
  const results = new Map(run.cases.map(c => [caseKey(c.project,c.case_id), c]));
  for (const c of cases) {
    const key = caseKey(c.project,c.requirement);
    const group = byRequirement.get(key) ?? [];
    group.push(c);
    byRequirement.set(key,group);
  }
  return requirements.filter(r => run.projects.includes(r.project)).map(r => {
    const selected = byRequirement.get(caseKey(r.project,r.id)) ?? [];
    const outcomes = selected.map(c => results.get(caseKey(c.project,c.id)));
    const passed = outcomes.filter(c => c?.result === "passed").length;
    const verified = selected.length > 0 && run.run_status === "completed" &&
      selected.every((c,i) => c.expected.length > 0 && outcomes[i]?.approved && outcomes[i]?.result === "passed");
    return { ...r, cases: selected.map(c => c.id), passed, verified };
  });
}
