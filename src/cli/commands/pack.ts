import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { createDefaultConfig, loadConfig } from "../../core/config.ts";
import { packCases } from "../../core/packager.ts";

/**
 * Executes `aitest pack`: validates automated cases (with approval hash check),
 * skips manual cases (reporting skipped count), collects transitive `#snippets/`
 * and optional `kb_delta/`, and writes `<submitter>_<ts>.zip` atomically.
 */
export async function runPackCommand(args: string[], configPath: string): Promise<number> {
  let rootDir = process.cwd();
  let project = "";
  let submitter = "";
  let outDir = "";
  let kbDeltaDir = "";
  let caseIds: string[] | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--project") {
      project = args[++i] ?? "";
    } else if (arg.startsWith("--project=")) {
      project = arg.slice("--project=".length);
    } else if (arg === "--submitter") {
      submitter = args[++i] ?? "";
    } else if (arg.startsWith("--submitter=")) {
      submitter = arg.slice("--submitter=".length);
    } else if (arg === "--out") {
      outDir = args[++i] ?? "";
    } else if (arg.startsWith("--out=")) {
      outDir = arg.slice("--out=".length);
    } else if (arg === "--root") {
      rootDir = resolve(args[++i] ?? ".");
    } else if (arg.startsWith("--root=")) {
      rootDir = resolve(arg.slice("--root=".length));
    } else if (arg === "--kb-delta") {
      kbDeltaDir = args[++i] ?? "";
    } else if (arg.startsWith("--kb-delta=")) {
      kbDeltaDir = arg.slice("--kb-delta=".length);
    } else if (arg === "--cases") {
      const raw = args[++i] ?? "";
      caseIds = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith("--cases=")) {
      const raw = arg.slice("--cases=".length);
      caseIds = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: aitest pack [--project <name>] [--submitter <user>] [--out <dir>] [--cases <id1,id2>] [--kb-delta <dir>] [--root <dir>]",
      );
      return 0;
    } else if (arg.startsWith("-")) {
      console.error(`[aitest pack] Unknown option: ${arg}`);
      return 1;
    } else if (!project) {
      project = arg;
    } else {
      console.error(`[aitest pack] Unexpected positional argument: ${arg}`);
      return 1;
    }
  }

  const config = existsSync(configPath) ? loadConfig(configPath) : createDefaultConfig();

  if (!project) {
    const configuredProjects = Object.keys(config.projects);
    if (configuredProjects.length === 1) {
      project = configuredProjects[0];
    } else {
      console.error("[aitest pack] --project <name> is required.");
      return 1;
    }
  }

  const resolvedSubmitter = submitter.trim() || userInfo().username;
  const resolvedOutDir = outDir
    ? resolve(outDir)
    : config.shared_dir.trim()
      ? join(resolve(config.shared_dir), "incoming")
      : resolve(rootDir, "packages");

  const defaultKbDelta = join(resolve(config.kb_dir), project, "kb_delta");
  const resolvedKbDelta = kbDeltaDir
    ? resolve(kbDeltaDir)
    : existsSync(defaultKbDelta)
      ? defaultKbDelta
      : undefined;

  const result = packCases({
    rootDir,
    kbDir: resolve(config.kb_dir),
    authSnippets: [...new Set(Object.values(config.projects[project]?.auth_snippets ?? {}))],
    authSnippetsDir: join(resolve(config.kb_dir), project, "snippets"),
    project,
    submitter: resolvedSubmitter,
    outDir: resolvedOutDir,
    caseIds,
    kbDeltaDir: resolvedKbDelta,
  });

  console.log(`[aitest pack] Skipped manual cases: ${result.skippedManualCount}`);
  console.log(
    `[aitest pack] Packed ${result.packedCaseIds.length} case(s) ` +
      `(snippets=${result.snippetsIncluded.length}, kb_delta=${result.hasKbDelta}) -> ${result.zipPath}`,
  );
  return 0;
}
