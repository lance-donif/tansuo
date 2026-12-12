import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { discoverCasesFromDir, executeCasesPipeline } from "../cli/commands/run.ts";
import { resolveConfiguredPaths } from "../cli/commands/graph.ts";
import type { AitestConfig } from "../core/config.ts";
import type { RerunRequestInput } from "./api.ts";

type Phase = "queued" | "running" | "paused" | "stopping" | "cancelled" | "completed" | "failed";
interface Job {
  id: string;
  project: string;
  phase: Phase;
  total: number;
  finished: number;
  workers?: number;
  message?: string;
  report?: string;
}

/** One local account pool. Playwright owns parallelism inside each batch. */
export class ReplayQueue {
  readonly jobs: Job[] = [];
  private tail = Promise.resolve();
  private resume?: () => void;
  private closed = false;

  enqueue(config: AitestConfig, input: RerunRequestInput) {
    if (this.closed) throw new Error("Replay queue closed");
    const job: Job = {
      id: "rerun_" + randomUUID(), project: input.project, phase: "queued",
      total: input.case_ids === "all" ? 0 : input.case_ids.length, finished: 0,
    };
    this.jobs.unshift(job);
    this.tail = this.tail.then(async () => {
      if (job.phase === "cancelled") return;
      job.phase = "running";
      const paths = resolveConfiguredPaths(config);
      const ids = input.case_ids === "all" ? undefined : new Set(input.case_ids);
      const cases = discoverCasesFromDir(resolve("cases"), config, {
        projectFilter: job.project === "all" ? undefined : job.project,
        caseIdsFilter: ids,
      });
      const found = new Set(cases.map(c => c.caseYaml.id));
      if (!cases.length || (ids && [...ids].some(id => !found.has(id)))) {
        throw new Error("未找到选中的自动化用例，请刷新用例库并检查脚本");
      }
      job.total = cases.length;
      const result = await executeCasesPipeline({
        config, cases, workers: input.workers, runType: "rerun", trigger: "manual",
        runId: job.id, outDir: join(paths.runsDir, job.id),
        snippetsContext: { mode: "local", casesDir: resolve("cases"), kbDir: resolve(config.kb_dir) },
        exportBrokenCases: true, historicalRunsDir: paths.runsDir, overridesDir: join(paths.metaDir, "overrides"),
        beforeBatch: async finished => {
          job.finished = finished;
          if (job.phase === "paused") await new Promise<void>(done => { this.resume = done; });
          return job.phase !== "stopping";
        },
        onWorkers: n => { job.workers = n; },
      });
      job.report = job.id;
      job.finished = result.summary.cases.length;
      job.phase = this.isStopping(job) ? "cancelled" : result.exitCode ? "failed" : "completed";
      job.message = result.summary.stats.passed + " 通过 · " + result.summary.stats.failed + " 失败";
    }).catch((error: unknown) => {
      job.phase = "failed";
      job.message = error instanceof Error ? error.message : String(error);
    }).finally(() => {
      this.resume = undefined;
      this.jobs.splice(Math.max(30, this.jobs.indexOf(job) + 1));
    });
    return job.id;
  }

  private isStopping(job: Job) { return job.phase === "stopping"; }

  control(id: string, action: string): boolean {
    const job = this.jobs.find(j => j.id === id);
    if (!job) return false;
    if (action === "pause" && job.phase === "running") job.phase = "paused";
    else if (action === "stop" && job.phase === "queued") job.phase = "cancelled";
    else if ((action === "resume" && job.phase === "paused") ||
             (action === "stop" && ["paused", "running"].includes(job.phase))) {
      job.phase = action === "stop" ? "stopping" : "running";
      this.resume?.();
    } else return false;
    return true;
  }

  close() {
    this.closed = true;
    for (const job of this.jobs) this.control(job.id, "stop");
    return this.tail;
  }
}
