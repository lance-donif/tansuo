import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  acquirePollLock,
  claimNextQueueTasks,
  clearProcessingRetryState,
  completeQueueTask,
  enqueueTask,
  recoverProcessing,
  releasePollLock,
} from "../../src/core/queue.ts";
import type { QueueJson } from "../../src/core/schemas.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aitest-queue-lock-"));
  tempDirs.push(dir);
  return dir;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("acquirePollLock and releasePollLock", () => {
  it("enforces exclusivity while current PID is live and releases cleanly", () => {
    const dir = createTempDir();
    const lockPath = join(dir, "locks", "poll.lock");

    const first = acquirePollLock(lockPath, 60_000);
    assert.equal(first.acquired, true);
    assert.equal(first.staleCleared, false);
    assert.equal(first.lock.pid, process.pid);
    assert.equal(first.lock.hostname, hostname());
    assert.ok(!Number.isNaN(Date.parse(first.lock.acquired_at)));
    assert.equal(existsSync(lockPath), true);

    const second = acquirePollLock(lockPath, 60_000);
    assert.equal(second.acquired, false);
    assert.equal(second.staleCleared, false);
    assert.equal(second.lock.pid, process.pid);
    assert.equal(second.lock.acquired_at, first.lock.acquired_at);

    releasePollLock(lockPath);
    assert.equal(existsSync(lockPath), false);

    const third = acquirePollLock(lockPath, 60_000);
    assert.equal(third.acquired, true);
    assert.equal(third.staleCleared, false);

    releasePollLock(lockPath);
  });

  it("does not release a lock owned by another PID on the same host unless forced", () => {
    const dir = createTempDir();
    const lockPath = join(dir, "poll.lock");
    const otherPid = process.pid === 12345 ? 12346 : 12345;

    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: otherPid,
        acquired_at: new Date().toISOString(),
        hostname: hostname(),
      }),
      "utf8",
    );

    releasePollLock(lockPath);
    assert.equal(existsSync(lockPath), true);

    releasePollLock(lockPath, true);
    assert.equal(existsSync(lockPath), false);

    // Safe no-op when lock file does not exist
    releasePollLock(lockPath);
  });

  it("clears stale lock when holder PID is dead on the same host", () => {
    const dir = createTempDir();
    const lockPath = join(dir, "poll.lock");
    const unreachablePid = 999_999_999;

    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: unreachablePid,
        acquired_at: new Date().toISOString(),
        hostname: hostname(),
      }),
      "utf8",
    );

    const result = acquirePollLock(lockPath, 60_000);
    assert.equal(result.acquired, true);
    assert.equal(result.staleCleared, true);
    assert.equal(result.lock.pid, process.pid);
    assert.equal(result.lock.hostname, hostname());
  });

  it("clears stale lock when age exceeds staleMs even if PID is live", () => {
    const dir = createTempDir();
    const lockPath = join(dir, "poll.lock");
    const expiredAt = new Date(Date.now() - 10_000).toISOString();

    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        acquired_at: expiredAt,
        hostname: hostname(),
      }),
      "utf8",
    );

    const result = acquirePollLock(lockPath, 5_000);
    assert.equal(result.acquired, true);
    assert.equal(result.staleCleared, true);
    assert.equal(result.lock.pid, process.pid);
    assert.notEqual(result.lock.acquired_at, expiredAt);
  });

  it("checks staleMs rather than local PID liveness for a different host lock", () => {
    const dir = createTempDir();
    const lockPath = join(dir, "poll.lock");

    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 999_999_999,
        acquired_at: new Date().toISOString(),
        hostname: "other-runner-host",
      }),
      "utf8",
    );

    const freshRemote = acquirePollLock(lockPath, 60_000);
    assert.equal(freshRemote.acquired, false);
    assert.equal(freshRemote.staleCleared, false);
    assert.equal(freshRemote.lock.hostname, "other-runner-host");

    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 999_999_999,
        acquired_at: new Date(Date.now() - 10_000).toISOString(),
        hostname: "other-runner-host",
      }),
      "utf8",
    );

    const expiredRemote = acquirePollLock(lockPath, 5_000);
    assert.equal(expiredRemote.acquired, true);
    assert.equal(expiredRemote.staleCleared, true);
    assert.equal(expiredRemote.lock.pid, process.pid);
  });

  it("clears corrupt lock files and acquires cleanly", () => {
    const dir = createTempDir();
    const lockPath = join(dir, "poll.lock");
    writeFileSync(lockPath, "{not-valid-json", "utf8");

    const result = acquirePollLock(lockPath, 60_000);
    assert.equal(result.acquired, true);
    assert.equal(result.staleCleared, true);
    assert.equal(result.lock.pid, process.pid);
  });
});

describe("enqueueTask, claimNextQueueTasks, and completeQueueTask", () => {
  it("runs atomic FIFO lifecycle from queueDir to .processing to doneDir", async () => {
    const dir = createTempDir();
    const queueDir = join(dir, "queue");
    const doneDir = join(dir, "done");

    assert.deepEqual(claimNextQueueTasks(queueDir), []);

    const task1: QueueJson = {
      schema_version: 1,
      project: "crm",
      case_ids: ["TC-001"],
      trigger: "manual",
      requested_at: "2026-12-10T10:00:00.000Z",
      requested_by: "alice",
    };
    const task2: QueueJson = {
      project: "erp",
      case_ids: ["TC-002", "TC-003"],
      trigger: "scheduled",
      requested_at: "2026-12-10T10:00:01.000Z",
    };
    const task3: QueueJson = {
      project: "all",
      case_ids: "all",
      trigger: "scheduled",
      requested_at: "2026-12-10T10:00:02.000Z",
    };

    const file1 = enqueueTask(queueDir, task1);
    await sleepMs(20);
    const file2 = enqueueTask(queueDir, task2);
    await sleepMs(20);
    const file3 = enqueueTask(queueDir, task3);

    for (const filePath of [file1, file2, file3]) {
      assert.equal(existsSync(filePath), true);
      assert.match(basename(filePath), /^\d{14}_[0-9a-f]{8}\.json$/);
    }

    // Non-JSON files in queueDir should be ignored
    writeFileSync(join(queueDir, "README.txt"), "ignore me", "utf8");
    const queueEntries = readdirSync(queueDir);
    assert.equal(queueEntries.some((name) => name.endsWith(".tmp")), false);

    const claimed = claimNextQueueTasks(queueDir);
    assert.equal(claimed.length, 3);
    assert.deepEqual(
      claimed.map((c) => c.task),
      [task1, task2, task3],
    );
    assert.deepEqual(
      claimed.map((c) => c.fileName),
      [basename(file1), basename(file2), basename(file3)],
    );

    // Original files moved atomically into .processing/
    for (const orig of [file1, file2, file3]) {
      assert.equal(existsSync(orig), false);
    }
    for (const item of claimed) {
      assert.equal(item.filePath, join(queueDir, ".processing", item.fileName));
      assert.equal(existsSync(item.filePath), true);
    }

    // Subsequent claim returns empty while tasks are in .processing/
    assert.deepEqual(claimNextQueueTasks(queueDir), []);

    // Complete each claimed task into doneDir
    for (const item of claimed) {
      const completedPath = completeQueueTask(item.filePath, doneDir);
      assert.equal(completedPath, join(doneDir, item.fileName));
      assert.equal(existsSync(item.filePath), false);
      assert.equal(existsSync(completedPath), true);
      const persisted = JSON.parse(readFileSync(completedPath, "utf8")) as QueueJson;
      assert.deepEqual(persisted, item.task);
    }
  });

  it("rejects invalid QueueJson payloads on enqueueTask", () => {
    const dir = createTempDir();
    const queueDir = join(dir, "queue");

    const invalidTask = {
      project: "crm",
      case_ids: [],
      trigger: "manual",
      requested_at: "2026-12-10T10:00:00.000Z",
    } as unknown as QueueJson;

    assert.throws(() => enqueueTask(queueDir, invalidTask), /Invalid queue\.json/);
    assert.equal(existsSync(queueDir), false);
  });
});

describe("recoverProcessing and clearProcessingRetryState", () => {
  it("increments retry count and marks items interrupted after more than 2 crash recoveries", () => {
    const dir = createTempDir();
    const processingDir = join(dir, "processing");

    assert.deepEqual(recoverProcessing(processingDir), []);

    mkdirSync(processingDir, { recursive: true });
    const zipPath = join(processingDir, "alice_20261210.zip");
    const pkgDirPath = join(processingDir, "bob_20261210");
    writeFileSync(zipPath, "fake-zip-bytes", "utf8");
    mkdirSync(pkgDirPath, { recursive: true });
    // Ignored auxiliary files
    writeFileSync(join(processingDir, "scratch.tmp"), "temp", "utf8");
    writeFileSync(join(processingDir, "notes.txt"), "note", "utf8");

    const attempt1 = recoverProcessing(processingDir);
    assert.deepEqual(attempt1, [
      {
        packageName: "alice_20261210",
        path: zipPath,
        attempts: 1,
        action: "retry",
      },
      {
        packageName: "bob_20261210",
        path: pkgDirPath,
        attempts: 1,
        action: "retry",
      },
    ]);

    const aliceRetry = JSON.parse(
      readFileSync(join(processingDir, "alice_20261210.retry.json"), "utf8"),
    ) as { attempts: number; last_started_at: string };
    assert.equal(aliceRetry.attempts, 1);
    assert.ok(!Number.isNaN(Date.parse(aliceRetry.last_started_at)));

    const attempt2 = recoverProcessing(processingDir);
    assert.deepEqual(
      attempt2.map((item) => ({ packageName: item.packageName, attempts: item.attempts, action: item.action })),
      [
        { packageName: "alice_20261210", attempts: 2, action: "retry" },
        { packageName: "bob_20261210", attempts: 2, action: "retry" },
      ],
    );

    const attempt3 = recoverProcessing(processingDir);
    assert.deepEqual(
      attempt3.map((item) => ({ packageName: item.packageName, attempts: item.attempts, action: item.action })),
      [
        { packageName: "alice_20261210", attempts: 3, action: "interrupted" },
        { packageName: "bob_20261210", attempts: 3, action: "interrupted" },
      ],
    );
  });

  it("resets retry counter via clearProcessingRetryState on success", () => {
    const dir = createTempDir();
    const processingDir = join(dir, "processing");
    mkdirSync(processingDir, { recursive: true });

    const zipPath = join(processingDir, "alice_pkg.zip");
    const otherDirPath = join(processingDir, "carol_pkg");
    writeFileSync(zipPath, "fake-zip", "utf8");
    mkdirSync(otherDirPath, { recursive: true });

    recoverProcessing(processingDir);
    recoverProcessing(processingDir);
    const beforeClear = recoverProcessing(processingDir);
    assert.equal(beforeClear[0]?.attempts, 3);
    assert.equal(beforeClear[0]?.action, "interrupted");

    clearProcessingRetryState(processingDir, "alice_pkg");
    assert.equal(existsSync(join(processingDir, "alice_pkg.retry.json")), false);
    assert.equal(existsSync(join(processingDir, "carol_pkg.retry.json")), true);

    // Safe no-op if already cleared
    clearProcessingRetryState(processingDir, "alice_pkg");

    const afterClear = recoverProcessing(processingDir);
    assert.deepEqual(
      afterClear.map((item) => ({ packageName: item.packageName, attempts: item.attempts, action: item.action })),
      [
        { packageName: "alice_pkg", attempts: 1, action: "retry" },
        { packageName: "carol_pkg", attempts: 4, action: "interrupted" },
      ],
    );
  });

  it("respects custom brokenRetryLimit parameter", () => {
    const dir = createTempDir();
    const processingDir = join(dir, "processing");
    mkdirSync(processingDir, { recursive: true });
    writeFileSync(join(processingDir, "custom_pkg.zip"), "zip", "utf8");

    const first = recoverProcessing(processingDir, 1);
    assert.equal(first[0]?.attempts, 1);
    assert.equal(first[0]?.action, "retry");

    const second = recoverProcessing(processingDir, 1);
    assert.equal(second[0]?.attempts, 2);
    assert.equal(second[0]?.action, "interrupted");
  });
});
