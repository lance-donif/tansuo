import { isScheduledFull } from "../../core/identity.ts";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createDefaultConfig, loadConfig, type AitestConfig } from "../../core/config.ts";
import { buildBusinessGraph } from "../../core/graph-builder.ts";
import {
  assertValid,
  validateGraphJson,
  validateNodesYaml,
  validateSummaryJson,
  type NodesYaml,
  type SummaryJson,
} from "../../core/schemas.ts";
import { readJson, readYamlWithFallback, writeJsonAtomic } from "../../core/yaml-io.ts";

export function resolveConfiguredPaths(config: AitestConfig): {
  isServer: boolean;
  resultsDir: string;
  runsDir: string;
  libraryDir: string;
  metaDir: string;
  queueDir: string;
  graphPath: string;
} {
  const shared = config.shared_dir.trim();
  const isServer = shared.length > 0;
  const resultsDir = resolve(
    isServer && config.results_dir === "./out" ? join(shared, "results") : config.results_dir,
  );
  const runsDir = resolve(isServer ? join(resultsDir, "runs") : resultsDir);
  const libraryDir = resolve(
    isServer && config.library_dir === "./library" ? join(shared, "library") : config.library_dir,
  );
  const metaDir = resolve(isServer ? join(shared, "meta") : "./meta");
  const queueDir = resolve(isServer ? join(shared, "queue") : "./queue");
  const graphPath = resolve(join(resultsDir, "graph.json"));
  return { isServer, resultsDir, runsDir, libraryDir, metaDir, queueDir, graphPath };
}

export function loadFullSummariesFromDir(runsDir: string): SummaryJson[] {
  if (!existsSync(runsDir)) {
    return [];
  }

  const summaries: SummaryJson[] = [];
  const entries = readdirSync(runsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dir of entries) {
    const summaryPath = join(runsDir, dir.name, "summary.json");
    if (!existsSync(summaryPath)) {
      continue;
    }
    try {
      const raw = readJson<unknown>(summaryPath);
      if (validateSummaryJson(raw) && isScheduledFull(raw)) {
        summaries.push(raw);
      }
    } catch {
      // Skip malformed historical summary
    }
  }
  return summaries;
}

export function loadNodesRegistry(config: AitestConfig, explicitPath?: string): NodesYaml {
  const candidates = explicitPath
    ? [resolve(explicitPath)]
    : [
        ...(config.shared_dir.trim() ? [join(resolve(config.shared_dir), "meta", "nodes.yaml")] : []),
        join(dirname(resolve(config.kb_dir)), "nodes.yaml"),
        resolve("./meta/nodes.yaml"),
        resolve("./nodes.yaml"),
      ];

  for (const candidate of candidates) {
    if (existsSync(candidate) || existsSync(`${candidate}.bak`)) {
      const raw = readYamlWithFallback<unknown>(candidate);
      return assertValid(validateNodesYaml, raw, candidate);
    }
  }

  return { schema_version: 1, nodes: [] };
}

/**
 * Executes `aitest graph`: rebuilds `graph.json` from `library/` active cases
 * and historical `full` `summary.json` runs.
 */
export async function runGraphCommand(args: string[], configPath: string): Promise<number> {
  let libraryOverride = "";
  let runsOverride = "";
  let nodesOverride = "";
  let outOverride = "";
  let sourceRunId: string | null = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--library") {
      libraryOverride = args[++i] ?? "";
    } else if (arg.startsWith("--library=")) {
      libraryOverride = arg.slice("--library=".length);
    } else if (arg === "--runs") {
      runsOverride = args[++i] ?? "";
    } else if (arg.startsWith("--runs=")) {
      runsOverride = arg.slice("--runs=".length);
    } else if (arg === "--nodes") {
      nodesOverride = args[++i] ?? "";
    } else if (arg.startsWith("--nodes=")) {
      nodesOverride = arg.slice("--nodes=".length);
    } else if (arg === "--out") {
      outOverride = args[++i] ?? "";
    } else if (arg.startsWith("--out=")) {
      outOverride = arg.slice("--out=".length);
    } else if (arg === "--source-run") {
      sourceRunId = args[++i] ?? null;
    } else if (arg.startsWith("--source-run=")) {
      sourceRunId = arg.slice("--source-run=".length) || null;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: aitest graph [--library <dir>] [--runs <dir>] [--nodes <path>] [--out <graph.json>] [--source-run <run_id>]",
      );
      return 0;
    } else {
      console.error(`[aitest graph] Unknown option: ${arg}`);
      return 1;
    }
  }

  const config = existsSync(configPath) ? loadConfig(configPath) : createDefaultConfig();
  const paths = resolveConfiguredPaths(config);
  const libraryDir = libraryOverride ? resolve(libraryOverride) : paths.libraryDir;
  const runsDir = runsOverride ? resolve(runsOverride) : paths.runsDir;
  const outPath = outOverride ? resolve(outOverride) : paths.graphPath;

  const nodesYaml = loadNodesRegistry(config, nodesOverride || undefined);
  const fullSummaries = loadFullSummariesFromDir(runsDir);
  const graph = buildBusinessGraph(libraryDir, fullSummaries, nodesYaml, sourceRunId);
  assertValid(validateGraphJson, graph, "graph.json");
  writeJsonAtomic(outPath, graph, { backup: true });

  console.log(
    `[aitest graph] Wrote ${outPath} (nodes=${graph.nodes.length}, edges=${graph.edges.length}, ` +
      `coverage=${graph.coverage.verified_nodes}/${graph.coverage.total_registered_nodes} ` +
      `(${(graph.coverage.rate * 100).toFixed(1)}%), candidates=${graph.candidate_nodes.length}).`,
  );
  return 0;
}
