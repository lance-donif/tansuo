import type { DshConfig } from "../../src/core/config.ts";

export interface HiveTaskSpec {
  id: string;
  role: "explorer" | "designer" | "locator";
  prompt: string;
}

export interface HiveAgentOutcome {
  taskId: string;
  role: HiveTaskSpec["role"];
  status: "completed" | "skipped" | "failed";
  tokensUsed: number;
  durationMs: number;
  summary?: string;
  error?: string;
}

export interface HiveAgentDispatchInput {
  task: HiveTaskSpec;
  remainingTokens: number;
  remainingMs: number;
  signal: AbortSignal;
}

export interface HiveAgentDispatchOutput {
  tokensUsed: number;
  summary?: string;
}

export interface HiveHostBridge {
  runAgent(input: HiveAgentDispatchInput): Promise<HiveAgentDispatchOutput>;
}

export interface HiveExploreOptions {
  project: string;
  targetUrl: string;
  goal: string;
  tasks: HiveTaskSpec[];
  dshConfig: DshConfig;
  bridge: HiveHostBridge;
}

export interface HiveExploreResult {
  project: string;
  status: "completed" | "token_limit_reached" | "duration_limit_reached";
  tokensUsed: number;
  maxTokens: number;
  durationMs: number;
  maxDurationMs: number;
  outcomes: HiveAgentOutcome[];
}

/**
 * Orchestrates DSH hive exploration/case-design tasks while strictly enforcing
 * `dsh.max_tokens_per_explore` and `dsh.max_duration_ms` hard limits.
 */
export async function runHiveExploration(options: HiveExploreOptions): Promise<HiveExploreResult> {
  const { project, tasks, dshConfig, bridge } = options;
  const maxTokens = dshConfig.max_tokens_per_explore;
  const maxDurationMs = dshConfig.max_duration_ms;
  const startedAt = Date.now();

  let tokensUsed = 0;
  let stopReason: HiveExploreResult["status"] = "completed";
  const outcomes: HiveAgentOutcome[] = [];

  for (const task of tasks) {
    const elapsedMs = Date.now() - startedAt;
    const remainingMs = maxDurationMs - elapsedMs;
    if (remainingMs <= 0) {
      stopReason = "duration_limit_reached";
      outcomes.push({
        taskId: task.id,
        role: task.role,
        status: "skipped",
        tokensUsed: 0,
        durationMs: 0,
        error: `Skipped: DSH max_duration_ms (${maxDurationMs}ms) reached`,
      });
      continue;
    }

    const remainingTokens = maxTokens - tokensUsed;
    if (remainingTokens <= 0) {
      stopReason = "token_limit_reached";
      outcomes.push({
        taskId: task.id,
        role: task.role,
        status: "skipped",
        tokensUsed: 0,
        durationMs: 0,
        error: `Skipped: DSH max_tokens_per_explore (${maxTokens}) reached`,
      });
      continue;
    }

    const controller = new AbortController();
    const taskStartedAt = Date.now();
    const timer = setTimeout(() => {
      controller.abort(new Error(`DSH hive explore exceeded ${maxDurationMs}ms`));
    }, remainingMs);

    try {
      const result = await bridge.runAgent({
        task,
        remainingTokens,
        remainingMs,
        signal: controller.signal,
      });
      const taskDuration = Date.now() - taskStartedAt;
      const reportedTokens = Math.max(0, Math.floor(result.tokensUsed));
      tokensUsed += reportedTokens;

      outcomes.push({
        taskId: task.id,
        role: task.role,
        status: "completed",
        tokensUsed: reportedTokens,
        durationMs: taskDuration,
        summary: result.summary,
      });

      if (tokensUsed >= maxTokens) {
        stopReason = "token_limit_reached";
      } else if (Date.now() - startedAt >= maxDurationMs) {
        stopReason = "duration_limit_reached";
      }
    } catch (err) {
      const taskDuration = Date.now() - taskStartedAt;
      const message = err instanceof Error ? err.message : String(err);
      if (controller.signal.aborted || Date.now() - startedAt >= maxDurationMs) {
        stopReason = "duration_limit_reached";
      }
      outcomes.push({
        taskId: task.id,
        role: task.role,
        status: "failed",
        tokensUsed: 0,
        durationMs: taskDuration,
        error: message,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    project,
    status: stopReason,
    tokensUsed,
    maxTokens,
    durationMs: Date.now() - startedAt,
    maxDurationMs,
    outcomes,
  };
}
