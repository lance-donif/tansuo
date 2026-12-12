import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadConfig } from "../../core/config.ts";
import { syncSharedKbToLocal } from "../../core/kb-sync.ts";

/**
 * Executes `aitest sync`: pulls shared KB (`meta/kb/`) and `meta/nodes.yaml` read-only
 * into the local cache when `shared_dir` is configured; exits 0 in pure local mode.
 */
export async function runSyncCommand(args: string[], configPath: string): Promise<number> {
  let nodesPathOverride = "";
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--nodes") {
      nodesPathOverride = args[++i] ?? "";
    } else if (arg.startsWith("--nodes=")) {
      nodesPathOverride = arg.slice("--nodes=".length);
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: aitest sync [--nodes <local-nodes-path>]");
      return 0;
    } else {
      console.error(`[aitest sync] Unknown option: ${arg}`);
      return 1;
    }
  }

  if (!existsSync(configPath)) {
    console.error(`[aitest sync] Config file not found: ${configPath}`);
    return 1;
  }

  const config = loadConfig(configPath);
  const sharedDir = config.shared_dir.trim();
  if (!sharedDir) {
    console.log("[aitest sync] Pure local mode (shared_dir is not configured); nothing to sync.");
    return 0;
  }

  const resolvedSharedDir = resolve(sharedDir);
  if (!existsSync(resolvedSharedDir)) {
    console.error(`[aitest sync] Shared directory does not exist or is unreachable: ${resolvedSharedDir}`);
    return 1;
  }

  const localKbDir = resolve(config.kb_dir);
  const localNodesPath = nodesPathOverride
    ? resolve(nodesPathOverride)
    : join(dirname(localKbDir), "nodes.yaml");

  const result = syncSharedKbToLocal(resolvedSharedDir, localKbDir, localNodesPath);
  console.log(
    `[aitest sync] Synced ${result.filesCopied} KB file(s) across ${result.projectsSynced.length} project(s)` +
      `, indexed ${result.casesIndexed} team case(s)${result.nodesSynced ? ` and nodes.yaml -> ${localNodesPath}` : ""}.`,
  );
  return 0;
}
