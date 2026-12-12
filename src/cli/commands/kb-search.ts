import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createDefaultConfig, loadConfig } from "../../core/config.ts";
import { searchKb } from "../../core/kb-search.ts";

/**
 * Executes `aitest kb-search <project> <query> [--limit <n>]` and prints JSON hits.
 */
export async function runKbSearchCommand(args: string[], configPath: string): Promise<number> {
  let limit = 10;
  let includeCases = false;
  let nodeFilter: string | undefined;
  const usage = "Usage: aitest kb-search <project> <query> [--limit <n>] [--include-cases] [--node <node_id>]";
  const positional: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--include-cases") {
      includeCases = true;
    } else if (arg === "--node" || arg.startsWith("--node=")) {
      nodeFilter = arg === "--node" ? args[++i] : arg.slice("--node=".length);
      if (!nodeFilter || nodeFilter.startsWith("--")) {
        console.error("[aitest kb-search] --node requires a node id.");
        return 1;
      }
    } else if (arg === "--limit") {
      const parsed = Number.parseInt(args[++i] ?? "", 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        console.error("[aitest kb-search] --limit must be a positive integer.");
        return 1;
      }
      limit = parsed;
    } else if (arg.startsWith("--limit=")) {
      const parsed = Number.parseInt(arg.slice("--limit=".length), 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        console.error("[aitest kb-search] --limit must be a positive integer.");
        return 1;
      }
      limit = parsed;
    } else if (arg === "--help" || arg === "-h") {
      console.log(usage);
      return 0;
    } else if (arg.startsWith("-")) {
      console.error(`[aitest kb-search] Unknown option: ${arg}`);
      return 1;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length < 2) {
    console.error(usage);
    return 1;
  }

  const project = positional[0];
  const query = positional.slice(1).join(" ");
  const config = existsSync(configPath) ? loadConfig(configPath) : createDefaultConfig();
  const kbDir = resolve(config.kb_dir);
  const hits = searchKb(kbDir, project, query, limit, {
    includeCases, nodeFilter, casesDir: join(dirname(kbDir), "cases"),
  });
  console.log(JSON.stringify(hits, null, 2));
  return 0;
}
