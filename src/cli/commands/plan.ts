import { resolve } from "node:path";
import { loadConfig } from "../../core/config.ts";
import { readRequirements } from "../../core/coverage.ts";
import { suggestScenarios } from "../../core/plan.ts";
import { resolveConfiguredPaths } from "./graph.ts";

export async function runPlanCommand(args: string[], configPath: string): Promise<number> {
  const [project, ...ids] = args;
  if (!project || project.startsWith("-")) throw new Error("Usage: aitest plan <project> [requirement-id ...]");
  const config = loadConfig(resolve(configPath));
  const requested = new Set(ids);
  const scope = readRequirements(resolveConfiguredPaths(config).metaDir)
    .filter(r => r.project === project && (!requested.size || requested.has(r.id)));
  if (requested.size && scope.length !== requested.size) throw new Error("Unknown requirement ID");
  const draft = await suggestScenarios(config.ai, scope);
  console.log(JSON.stringify(draft, null, 2));
  return 0;
}
