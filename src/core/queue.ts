import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { assertValid, validateQueueJson, type QueueJson } from "./schemas.ts";
import { readJson, writeJsonAtomic } from "./yaml-io.ts";

export interface PollLockInfo {
  pid: number;
  acquired_at: string;
  hostname?: string;
}

export interface AcquirePollLockResult {
  acquired: boolean;
  lock: PollLockInfo;
  staleCleared: boolean;
}

export interface ClaimedQueueTask {
  fileName: string;
  filePath: string;
  task: QueueJson;
}

export interface RecoveredProcessingItem {
  packageName: string;
  path: string;
  attempts: number;
  action: "retry" | "interrupted";
}

interface ProcessingRetryState {
  attempts: number;
  last_started_at: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM") {
      return true;
    }
    return false;
  }
}

function isLockStale(info: PollLockInfo, staleMs: number): boolean {
  const currentHost = hostname();
  const sameHost = !info.hostname || info.hostname === currentHost;
  if (sameHost && !isPidAlive(info.pid)) {
    return true;
  }
  const acquiredAtMs = Date.parse(info.acquired_at);
  if (Number.isNaN(acquiredAtMs)) {
    return true;
  }
  return Date.now() - acquiredAtMs > staleMs;
}

function tryReadLockInfo(lockPath: string): PollLockInfo | null {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<PollLockInfo>;
    if (typeof parsed.pid !== "number" || typeof parsed.acquired_at !== "string") {
      return null;
    }
    return {
      pid: parsed.pid,
      acquired_at: parsed.acquired_at,
      ...(typeof parsed.hostname === "string" ? { hostname: parsed.hostname } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Acquires `poll.lock` exclusively. Checks `process.kill(pid, 0)` on the same host
 * and removes stale locks whose holder is dead or older than `staleMs` (typically
 * `2 * run_timeout_ms`).
 */
export function acquirePollLock(lockPath: string, staleMs: number): AcquirePollLockResult {
  mkdirSync(dirname(lockPath), { recursive: true });
  const ourInfo: PollLockInfo = {
    pid: process.pid,
    acquired_at: new Date().toISOString(),
    hostname: hostname(),
  };

  let staleCleared = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockPath, `${JSON.stringify(ourInfo, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
      });
      return { acquired: true, lock: ourInfo, staleCleared };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
        throw err;
      }

      const existing = tryReadLockInfo(lockPath);
      if (existing !== null && !isLockStale(existing, staleMs)) {
        return { acquired: false, lock: existing, staleCleared };
      }

      // Stale or corrupt lock file: clear once and retry exclusive creation.
      rmSync(lockPath, { force: true });
      staleCleared = true;
    }
  }

  const finalHolder = tryReadLockInfo(lockPath);
  return {
    acquired: false,
    lock: finalHolder ?? ourInfo,
    staleCleared,
  };
}

/**
 * Releases `poll.lock` if owned by the current process (or unconditionally when `force` is true).
 */
export function releasePollLock(lockPath: string, force = false): void {
  if (!existsSync(lockPath)) {
    return;
  }
  if (!force) {
    const existing = tryReadLockInfo(lockPath);
    if (existing && existing.pid !== process.pid && (!existing.hostname || existing.hostname === hostname())) {
      return;
    }
  }
  rmSync(lockPath, { force: true });
}

/**
 * Atomically enqueues a run request into `queue/<timestamp>_<rand>.json` via `.tmp` + rename.
 */
export function enqueueTask(queueDir: string, task: QueueJson): string {
  const validated = assertValid(validateQueueJson, task, "queue.json");
  mkdirSync(queueDir, { recursive: true });

  const ts = Date.now().toString().padStart(14, "0");
  const rand = randomBytes(4).toString("hex");
  const filePath = join(queueDir, `${ts}_${rand}.json`);
  writeJsonAtomic(filePath, validated, { backup: false });
  return filePath;
}

/**
 * Atomically claims pending `*.json` tasks in `queueDir` (oldest first) by moving them
 * into `<queueDir>/.processing/`.
 */
export function claimNextQueueTasks(queueDir: string): ClaimedQueueTask[] {
  if (!existsSync(queueDir)) {
    return [];
  }

  const files = readdirSync(queueDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === ".json")
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  if (files.length === 0) {
    return [];
  }

  const processingSubDir = join(queueDir, ".processing");
  mkdirSync(processingSubDir, { recursive: true });

  const claimed: ClaimedQueueTask[] = [];
  for (const fileName of files) {
    const srcPath = join(queueDir, fileName);
    const dstPath = join(processingSubDir, fileName);
    try {
      renameSync(srcPath, dstPath);
    } catch {
      continue;
    }

    const raw = readJson<unknown>(dstPath);
    const task = assertValid(validateQueueJson, raw, `queue/${fileName}`);
    claimed.push({ fileName, filePath: dstPath, task });
  }

  return claimed;
}

/**
 * Moves a claimed queue task file into `doneDir` after execution completes.
 */
export function completeQueueTask(claimedFilePath: string, doneDir: string): string {
  mkdirSync(doneDir, { recursive: true });
  const dstPath = join(doneDir, basename(claimedFilePath));
  renameSync(claimedFilePath, dstPath);
  return dstPath;
}

function getRetryStatePath(processingDir: string, packageName: string): string {
  return join(processingDir, `${packageName}.retry.json`);
}

function stripZipExt(name: string): string {
  return name.toLowerCase().endsWith(".zip") ? name.slice(0, -4) : name;
}

/**
 * Scans `processingDir` for leftover package artifacts from prior crashes.
 * Increments each package's crash counter and marks items exceeding `brokenRetryLimit`
 * (default 2) as `"interrupted"`.
 */
export function recoverProcessing(
  processingDir: string,
  brokenRetryLimit = 2,
): RecoveredProcessingItem[] {
  if (!existsSync(processingDir)) {
    return [];
  }

  const entries = readdirSync(processingDir, { withFileTypes: true })
    .filter((entry) => {
      if (entry.name.endsWith(".retry.json") || entry.name.endsWith(".tmp")) {
        return false;
      }
      return entry.isDirectory() || (entry.isFile() && extname(entry.name).toLowerCase() === ".zip");
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const recovered: RecoveredProcessingItem[] = [];
  for (const entry of entries) {
    const packageName = stripZipExt(entry.name);
    const retryPath = getRetryStatePath(processingDir, packageName);
    let prevAttempts = 0;
    if (existsSync(retryPath)) {
      try {
        const state = readJson<Partial<ProcessingRetryState>>(retryPath);
        if (typeof state.attempts === "number" && Number.isFinite(state.attempts)) {
          prevAttempts = state.attempts;
        }
      } catch {
        prevAttempts = 0;
      }
    }

    const attempts = prevAttempts + 1;
    writeJsonAtomic(
      retryPath,
      { attempts, last_started_at: new Date().toISOString() },
      { backup: false },
    );

    recovered.push({
      packageName,
      path: join(processingDir, entry.name),
      attempts,
      action: attempts > brokenRetryLimit ? "interrupted" : "retry",
    });
  }

  return recovered;
}

/**
 * Removes the crash retry state file once a package finishes processing.
 */
export function clearProcessingRetryState(processingDir: string, packageName: string): void {
  rmSync(getRetryStatePath(processingDir, packageName), { force: true });
}
