import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { createDefaultConfig, loadConfig, type AitestConfig } from "../../core/config.ts";
import { buildBusinessGraph } from "../../core/graph-builder.ts";
import {
  ingestPackage,
  loadActiveLibraryCases,
  type LibraryCaseRecord,
  type TrialRunCaseOutcome,
} from "../../core/library.ts";
import {
  acquirePollLock,
  claimNextQueueTasks,
  clearProcessingRetryState,
  completeQueueTask,
  enqueueTask,
  recoverProcessing,
  releasePollLock,
} from "../../core/queue.ts";
import {
  assertValid,
  validateGraphJson,
  validateReceiptJson,
  type ReceiptJson,
} from "../../core/schemas.ts";
import { writeJsonAtomic } from "../../core/yaml-io.ts";
import { loadFullSummariesFromDir, loadNodesRegistry, resolveConfiguredPaths } from "./graph.ts";
import { discoverCasesFromDir, executeCasesPipeline, type DiscoveredCase } from "./run.ts";

function toDiscoveredFromLibrary(rec: LibraryCaseRecord): DiscoveredCase {
  const canonicalApproval = join(rec.caseDir, "approval.json");
  const legacyApproval = join(rec.caseDir, `${rec.case_id}.approval.json`);
  const approvalPath = existsSync(canonicalApproval)
    ? canonicalApproval
    : existsSync(legacyApproval)
      ? legacyApproval
      : undefined;
  return {
    caseYaml: rec.yaml,
    yamlPath: rec.yamlPath,
    specPath: rec.specPath,
    specSource: rec.specSource,
    snippetsDir: rec.snippetsDir,
    approvalPath,
    assertHash: rec.assert_hash,
    approved: true,
  };
}

function collectIncomingZips(sharedDir: string): string[] {
  const dirs = [join(sharedDir, "incoming"), sharedDir];
  const found: string[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir, { withFileTypes: true })
      .filter(
        (e) =>
          e.isFile() &&
          extname(e.name).toLowerCase() === ".zip" &&
          !e.name.endsWith(".tmp"),
      )
      .map((e) => join(dir, e.name))
      .sort((a, b) => basename(a).localeCompare(basename(b)));
    found.push(...files);
  }
  return found;
}

function moveToDone(srcPath: string, doneSubDir: string): void {
  if (!existsSync(srcPath)) return;
  mkdirSync(doneSubDir, { recursive: true });
  const dstPath = join(doneSubDir, basename(srcPath));
  rmSync(dstPath, { recursive: true, force: true });
  renameSync(srcPath, dstPath);
}

function cleanupOldFullRunArtifacts(runsDir: string, retentionCount: number): void {
  if (!existsSync(runsDir) || retentionCount <= 0) {
    return;
  }

  const fullCompleted = loadFullSummariesFromDir(runsDir)
    .filter((s) => s.run_type === "full" && s.trigger === "scheduled" && s.run_status === "completed")
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));

  for (const oldSummary of fullCompleted.slice(retentionCount)) {
    const artifactsDir = join(runsDir, oldSummary.run_id, "artifacts");
    if (existsSync(artifactsDir)) {
      rmSync(artifactsDir, { recursive: true, force: true });
    }
  }
}

async function processPackageZip(
  zipPath: string,
  config: AitestConfig,
  paths: ReturnType<typeof resolveConfiguredPaths>,
  sharedDir: string,
  processingDir: string,
  donePackagesDir: string,
): Promise<void> {
  const zipName = basename(zipPath);
  const pkgName = zipName.toLowerCase().endsWith(".zip") ? zipName.slice(0, -4) : zipName;
  const governanceDir = join(sharedDir, "meta", "governance");

  const receipt = await ingestPackage(zipPath, {
    projectAuthSnippets: Object.fromEntries(Object.entries(config.projects).map(([project, cfg]) =>
      [project, [...new Set(Object.values(cfg.auth_snippets ?? {}))]])),
    libraryDir: paths.libraryDir,
    resultsDir: paths.resultsDir,
    sharedDir,
    approvers: config.approvers,
    governanceDir,
    processingDir,
    runTrial: async (ctx) => {
      const discovered = discoverCasesFromDir(ctx.workDir, config, {
        caseIdsFilter: new Set(ctx.caseIds),
        enforceApproverWhitelist: true,
      });
      if (discovered.length === 0) {
        return [];
      }

      const trialOutDir = join(paths.resultsDir, "packages", ctx.packageName, "trial-run");
      const runRes = await executeCasesPipeline({
        config,
        cases: discovered,
        runType: "package",
        trigger: "scheduled",
        outDir: trialOutDir,
        runId: ctx.runId,
        snippetsContext: {
          mode: "package",
          packageDir: ctx.workDir,
        },
        exportBrokenCases: false,
        overridesDir: join(paths.metaDir, "overrides"),
      });

      const outcomes: TrialRunCaseOutcome[] = runRes.summary.cases.map((c) => ({
        case_id: c.case_id,
        result: c.result,
        category: c.category,
        reason: c.reason,
        trace_path: c.trace_path,
        screenshot_path: c.screenshot_path,
      }));
      return outcomes;
    },
  });

  console.log(
    `[aitest poll] Ingested package "${pkgName}": status=${receipt.status}, kb_delta=${Boolean(receipt.kb_delta_merged)}`,
  );
  moveToDone(zipPath, donePackagesDir);
  clearProcessingRetryState(processingDir, pkgName);
}

async function executeFullLibraryCycle(
  config: AitestConfig,
  paths: ReturnType<typeof resolveConfiguredPaths>,
  sharedDir: string,
): Promise<void> {
  const activeCases = loadActiveLibraryCases(paths.libraryDir).map(toDiscoveredFromLibrary);
  const runId = `full_${new Date().toISOString().replaceAll(/[:.]/g, "-")}_${Math.random().toString(36).slice(2, 6)}`;
  const outDir = join(paths.runsDir, runId);

  const res = await executeCasesPipeline({
    config,
    cases: activeCases,
    runType: "full",
    trigger: "scheduled",
    outDir,
    runId,
    snippetsContext: {
      mode: "library",
      kbDir: join(sharedDir, "meta", "kb"),
      libraryDir: paths.libraryDir,
    },
    exportBrokenCases: true,
    overridesDir: join(paths.metaDir, "overrides"),
    historicalRunsDir: paths.runsDir,
  });

  const nodesYaml = loadNodesRegistry(config);
  const fullSummaries = loadFullSummariesFromDir(paths.runsDir);
  const graph = buildBusinessGraph(paths.libraryDir, fullSummaries, nodesYaml, res.summary.run_id);
  assertValid(validateGraphJson, graph, "graph.json");
  writeJsonAtomic(paths.graphPath, graph, { backup: true });

  cleanupOldFullRunArtifacts(paths.runsDir, config.retention_full_runs);
  console.log(
    `[aitest poll] Full run ${res.summary.run_id} finished (total=${res.summary.stats.total}, ` +
      `passed=${res.summary.stats.passed}, failed=${res.summary.stats.failed}); refreshed ${paths.graphPath} (shared=${sharedDir}).`,
  );
}

/**
 * Executes `aitest poll`:
 * - Default high-frequency single pass: crash recovery in `processing/`, incoming package
 *   ingestion + trial gate + `kb_delta` merge, and `queue/` consumption; exits immediately if idle.
 * - `--full`: if lock is held by an active PID, atomically enqueues `{project:"all", case_ids:"all", trigger:"scheduled"}`;
 *   otherwise runs full active library replay, rebuilds `graph.json`, and enforces `retention_full_runs`.
 */
export async function runPollCommand(args: string[], configPath: string): Promise<number> {
  let fullMode = false;
  for (const arg of args) {
    if (arg === "--full") {
      fullMode = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: aitest poll [--full]");
      return 0;
    } else {
      console.error(`[aitest poll] Unknown option: ${arg}`);
      return 1;
    }
  }

  if (!existsSync(configPath)) {
    console.error(`[aitest poll] Config file not found: ${configPath}`);
    return 1;
  }

  const config = loadConfig(configPath);
  const sharedDirRaw = config.shared_dir.trim();
  if (!sharedDirRaw) {
    console.error("[aitest poll] shared_dir must be configured to run aitest poll.");
    return 1;
  }

  const sharedDir = resolve(sharedDirRaw);
  const paths = resolveConfiguredPaths(config);
  const lockPath = join(sharedDir, "poll.lock");
  const processingDir = join(sharedDir, "processing");
  const doneDir = join(sharedDir, "done");
  const donePackagesDir = join(doneDir, "packages");
  const doneQueueDir = join(doneDir, "queue");
  const staleMs = config.run_timeout_ms * 2;

  const lockResult = acquirePollLock(lockPath, staleMs);
  if (!lockResult.acquired) {
    if (fullMode) {
      const queuedPath = enqueueTask(paths.queueDir, {
        schema_version: 1,
        project: "all",
        case_ids: "all",
        trigger: "scheduled",
        requested_at: new Date().toISOString(),
        requested_by: "poll --full",
      });
      console.log(
        `[aitest poll] Lock held by active PID ${lockResult.lock.pid}; enqueued scheduled full task -> ${queuedPath}`,
      );
      return 0;
    }
    console.log(`[aitest poll] Lock held by active PID ${lockResult.lock.pid}; exiting.`);
    return 0;
  }

  try {
    // 1. Recover interrupted items in processing/
    const recovered = recoverProcessing(processingDir, 2);
    const recoveredZips = new Set(
      recovered.filter((r) => r.path.toLowerCase().endsWith(".zip")).map((r) => r.packageName),
    );

    for (const item of recovered) {
      if (item.action === "interrupted") {
        if (!item.path.toLowerCase().endsWith(".zip") && recoveredZips.has(item.packageName)) {
          rmSync(item.path, { recursive: true, force: true });
          continue;
        }
        const receipt: ReceiptJson = {
          schema_version: 1,
          package_name: item.packageName,
          project: "unknown",
          submitter: "unknown",
          status: "interrupted",
          run_id: `interrupted_${Date.now()}`,
          processed_at: new Date().toISOString(),
          cases: [],
        };
        assertValid(validateReceiptJson, receipt, "receipt.json");
        writeJsonAtomic(
          join(paths.resultsDir, "packages", item.packageName, "receipt.json"),
          receipt,
          { backup: false },
        );
        moveToDone(item.path, donePackagesDir);
        clearProcessingRetryState(processingDir, item.packageName);
      } else if (item.path.toLowerCase().endsWith(".zip")) {
        const leftoverWorkDir = join(processingDir, item.packageName);
        if (existsSync(leftoverWorkDir)) {
          rmSync(leftoverWorkDir, { recursive: true, force: true });
        }
        await processPackageZip(
          item.path,
          config,
          paths,
          sharedDir,
          processingDir,
          donePackagesDir,
        );
      }
    }

    // 2. Receive and ingest incoming zip packages
    mkdirSync(processingDir, { recursive: true });
    for (const incomingZip of collectIncomingZips(sharedDir)) {
      const targetProcessingZip = join(processingDir, basename(incomingZip));
      renameSync(incomingZip, targetProcessingZip);
      await processPackageZip(
        targetProcessingZip,
        config,
        paths,
        sharedDir,
        processingDir,
        donePackagesDir,
      );
    }

    // 3. Consume queued run tasks
    const queuedTasks = claimNextQueueTasks(paths.queueDir);
    for (const claimed of queuedTasks) {
      const { task } = claimed;
      if (
        task.project === "all" &&
        task.case_ids === "all" &&
        task.trigger === "scheduled"
      ) {
        await executeFullLibraryCycle(config, paths, sharedDir);
      } else {
        const allActive = loadActiveLibraryCases(paths.libraryDir);
        const caseIdFilter =
          task.case_ids === "all" ? null : new Set<string>(task.case_ids);
        const selected = allActive
          .filter((rec) => {
            if (task.project !== "all" && rec.project !== task.project) return false;
            if (caseIdFilter && !caseIdFilter.has(rec.case_id)) return false;
            return true;
          })
          .map(toDiscoveredFromLibrary);

        const runId = `rerun_${new Date().toISOString().replaceAll(/[:.]/g, "-")}_${Math.random().toString(36).slice(2, 6)}`;
        await executeCasesPipeline({
          config,
          cases: selected,
          workers: task.workers,
          runType: "rerun",
          trigger: task.trigger,
          outDir: join(paths.runsDir, runId),
          runId,
          snippetsContext: {
            mode: "library",
            kbDir: join(sharedDir, "meta", "kb"),
            libraryDir: paths.libraryDir,
          },
          exportBrokenCases: true,
          overridesDir: join(paths.metaDir, "overrides"),
          historicalRunsDir: paths.runsDir,
        });
      }
      completeQueueTask(claimed.filePath, doneQueueDir);
    }

    // 4. Scheduled full library replay
    if (fullMode) {
      await executeFullLibraryCycle(config, paths, sharedDir);
    }

    return 0;
  } finally {
    releasePollLock(lockPath);
  }
}

export { createDefaultConfig };
