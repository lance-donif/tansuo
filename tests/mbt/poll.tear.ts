/**
 * 2.5 内网轮询（回退范围）。
 *
 * `aitest poll` 每次启动先调用 `recoverProcessing(processingDir, 2)` 扫描上次崩溃残留在
 * `processing/` 的包并累计中断次数，包处理完（成功或判为 `interrupted`）后调用
 * `clearProcessingRetryState` 清零。`poll.ts` 本身在 tear 的本地宿主（Bun 进程）里加载不了，
 * 所以这里直接驱动 `src/core/queue.ts` 的这两个导出，调用方式与 `runPollCommand` 一致。
 *
 * 崩溃残留只建模 zip 文件，即 poll 在解包前崩溃留下的形态；解包目录 `<pkg>_unpacked` 的残留
 * 不在范围内。`poll.lock` 与 `queue/` 任务的认领、完成由 2.1 覆盖，这里不重复。
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import AdmZip from "adm-zip";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import * as realQueue from "../../src/core/queue.ts";
import type { RecoveredProcessingItem } from "../../src/core/queue.ts";
import { readJson } from "../../src/core/yaml-io.ts";

type QueueModule = typeof realQueue;

/** Package names a poll pass may die on. */
const PACKAGES = ["a", "b"];
/** The limit `runPollCommand` passes to `recoverProcessing`. */
const RETRY_LIMIT = 2;

/** The planted defect, kept in the test: `interrupted` is flagged one pass early. */
const BUG = "retry-limit-off-by-one";
const ANCHOR = 'attempts > brokenRetryLimit ? "interrupted" : "retry"';
const MUTANT = 'attempts >= brokenRetryLimit ? "interrupted" : "retry"';

type Act =
  | { op: "crash"; pkg: string }
  | { op: "recover" }
  | { op: "finish"; pkg: string }
  | { op: "advance"; ms: number };
/** What the host carries out; `advance` moves the virtual clock and reaches no host. */
type PollAct = Exclude<Act, { op: "advance" }>;
type Recovered = { pkg: string; attempts: number; action: RecoveredProcessingItem["action"] };
type Reply =
  | { op: "crash"; pkg: string }
  | { op: "recover"; recovered: Recovered[] }
  | { op: "finish"; pkg: string; finished: boolean };
interface Snap {
  /** Packages whose zip is still in `processing/`. */
  residue: string[];
  /** What each `<pkg>.retry.json` in `processing/` says. */
  retry: Record<string, { attempts: number; last_started_at: string }>;
}
interface State {
  /** Recovery passes each leftover has been counted in since it appeared. */
  passes: Record<string, number>;
  /** Virtual time (ms) of the pass that last counted each leftover. */
  countedAt: Record<string, number>;
}

interface App {
  processingDir: string;
  donePackagesDir: string;
  queue: QueueModule;
}

/** A valid package zip; `recoverProcessing` only ever looks at its name. */
const PACKAGE = (() => {
  const zip = new AdmZip();
  zip.addFile(
    "manifest.json",
    Buffer.from(
      `${JSON.stringify(
        { schema_version: 1, playwright_version: "1.65.2", project: "crm", submitter: "alice", cases: [] },
        null,
        2,
      )}\n`,
    ),
  );
  return zip.toBuffer();
})();

/**
 * `src/core/queue.ts` with the anchor line replaced, written to the trial's data dir and
 * imported from there, so the file in `src/` is never modified.
 */
async function mutantQueue(dataDir: string): Promise<QueueModule> {
  const source = await readFile(new URL("../../src/core/queue.ts", import.meta.url), "utf8");
  if (source.split(ANCHOR).length !== 2) {
    throw new Error(`plant anchor not found exactly once in src/core/queue.ts: ${ANCHOR}`);
  }
  const coreUrl = new URL("../../src/core/", import.meta.url).href;
  const file = join(dataDir, "queue-mutant.ts");
  writeFileSync(file, source.replace(ANCHOR, MUTANT).replaceAll('from "./', `from "${coreUrl}`));
  return import(pathToFileURL(file).href);
}

const poll = host<App, PollAct, Reply, Snap>({
  clock: "virtual",
  async open(ctx) {
    const shared = join(ctx.dataDir, "shared");
    const donePackagesDir = join(shared, "done", "packages");
    mkdirSync(donePackagesDir, { recursive: true });
    return {
      processingDir: join(shared, "processing"),
      donePackagesDir,
      queue: ctx.bug === BUG ? await mutantQueue(ctx.dataDir) : realQueue,
    };
  },
  act(app, a): Reply {
    switch (a.op) {
      case "crash": {
        // The pass died after the zip was renamed into processing/ and before it was unpacked.
        mkdirSync(app.processingDir, { recursive: true });
        const target = join(app.processingDir, `${a.pkg}.zip`);
        if (!existsSync(target)) {
          writeFileSync(target, PACKAGE);
        }
        return { op: "crash", pkg: a.pkg };
      }
      case "recover":
        return {
          op: "recover",
          recovered: app.queue
            .recoverProcessing(app.processingDir, RETRY_LIMIT)
            .map(({ packageName, attempts, action }) => ({ pkg: packageName, attempts, action })),
        };
      case "finish": {
        // What runPollCommand does once a package is done: moveToDone, then clear the retry state.
        const source = join(app.processingDir, `${a.pkg}.zip`);
        const finished = existsSync(source);
        if (finished) {
          renameSync(source, join(app.donePackagesDir, `${a.pkg}.zip`));
          app.queue.clearProcessingRetryState(app.processingDir, a.pkg);
        }
        return { op: "finish", pkg: a.pkg, finished };
      }
    }
  },
  observe(app): Snap {
    // Before the first crash there is no processing/ dir at all, as on a fresh shared dir.
    const names = existsSync(app.processingDir) ? readdirSync(app.processingDir) : [];
    const retry: Snap["retry"] = {};
    for (const name of names) {
      if (name.endsWith(".retry.json")) {
        retry[name.slice(0, -".retry.json".length)] = readJson<{
          attempts: number;
          last_started_at: string;
        }>(join(app.processingDir, name));
      }
    }
    return {
      residue: names.filter((name) => name.endsWith(".zip")).map((name) => name.slice(0, -4)).sort(),
      retry,
    };
  },
  close(app) {
    rmSync(join(app.processingDir, ".."), { recursive: true, force: true });
  },
});

const nowMs = (w: { readonly nowNs: bigint }): number => Number(w.nowNs / 1_000_000n);

export default test<Act, State, { poll: typeof poll }>({
  id: "poll-processing-retry",
  bug: BUG,
  maxSteps: 10,
  hosts: { poll },
  state: (): State => ({ passes: {}, countedAt: {} }),
  choices(): Choice<Act>[] {
    return [
      ...PACKAGES.map((pkg) => choice<Act>({ op: "crash", pkg })),
      choice<Act>({ op: "recover" }, 2),
      ...PACKAGES.map((pkg) => choice<Act>({ op: "finish", pkg })),
      choice<Act>({ op: "advance", ms: 60_000 }),
    ];
  },
  act(w, a) {
    if (a.op === "advance") {
      w.env.advance(a.ms);
      return;
    }
    if (a.op === "crash" && w.state.passes[a.pkg] === undefined) {
      w.state.passes[a.pkg] = 0;
    }
    w.hosts.poll.send(a);
  },
  reply(w, sent, reply) {
    const a = sent.action;
    if (a.op === "recover") {
      const { recovered } = reply as Extract<Reply, { op: "recover" }>;
      // Every leftover exactly once per pass, and nothing else (state files, temp files).
      expect(
        recovered.map((item) => item.pkg),
        "recovery-sees-every-leftover-once",
      ).toEqual(w.snapshots.poll.residue);
      for (const item of recovered) {
        const passes = (w.state.passes[item.pkg] ?? 0) + 1;
        expect(item.attempts, "attempt-count-is-one-per-pass").toEqual(passes);
        expect(item.action, "retry-verdict-follows-limit").toEqual(
          passes > RETRY_LIMIT ? "interrupted" : "retry",
        );
        w.state.passes[item.pkg] = passes;
        w.state.countedAt[item.pkg] = nowMs(w);
      }
    } else if (a.op === "finish" && (reply as Extract<Reply, { op: "finish" }>).finished) {
      delete w.state.passes[a.pkg];
      delete w.state.countedAt[a.pkg];
    }
  },
  check(w) {
    const { retry } = w.snapshots.poll;
    const counted = Object.keys(w.state.passes).filter((pkg) => w.state.passes[pkg] > 0).sort();
    // A finished package leaves no retry state behind, so its next crash starts from 1.
    expect(Object.keys(retry).sort(), "retry-state-only-for-counted-leftovers").toEqual(counted);
    for (const pkg of counted) {
      const state = retry[pkg];
      expect(state?.attempts, "retry-count-persisted").toEqual(w.state.passes[pkg]);
      expect(state?.last_started_at, "retry-time-persisted").toEqual(
        new Date(w.state.countedAt[pkg] ?? 0).toISOString(),
      );
    }
  },
});
