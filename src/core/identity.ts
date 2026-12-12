import type { SummaryJson } from "./schemas.ts";

export function caseKey(project: string, id: string): string {
  return encodeURIComponent(project) + "/" + encodeURIComponent(id);
}

export function isScheduledFull(run: SummaryJson): boolean {
  return run.run_type === "full" && run.trigger === "scheduled" && run.run_status === "completed";
}
