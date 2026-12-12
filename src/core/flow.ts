import { setTimeout as delay } from "node:timers/promises";

export type Reply<T> =
  | { kind: "answer"; value: T }
  | { kind: "choice"; options: readonly string[] }
  | { kind: "question" };

export interface TurnOptions {
  answers?: readonly string[];
  maxFollowUps?: number;
}

export function nextInput(
  question: Exclude<Reply<unknown>, { kind: "answer" }>,
  answers: readonly string[],
  used: number,
): string {
  const input = question.kind === "choice" ? question.options[0] : answers[used];
  if (!input?.trim()) throw new Error("[待处理] 追问缺少首选项或预设答案");
  return input;
}

/** The caller binds a single conversation. Free text is never inferred from a prompt. */
export async function ask<T>(
  prompt: string,
  exchange: (input: string) => Promise<Reply<T>>,
  { answers = [], maxFollowUps = 8 }: TurnOptions = {},
): Promise<T> {
  if (!Number.isSafeInteger(maxFollowUps) || maxFollowUps < 0) throw new RangeError("Invalid maxFollowUps");
  let input = prompt;
  let used = 0;
  for (let round = 0; ; round++) {
    const reply = await exchange(input);
    if (reply.kind === "answer") return reply.value;
    if (round >= maxFollowUps) throw new Error("[待处理] 超过追问上限");
    input = nextInput(reply, answers, used);
    if (reply.kind === "question") used++;
  }
}

export type TaskStatus<T> =
  | { state: "pending" }
  | { state: "done"; value: T }
  | { state: "failed"; reason: string };

/** Reattach by passing an existing ID. Only the read operation is repeated. */
export async function waitForTask<T>(
  id: string,
  read: (id: string, remainingMs: number, signal: AbortSignal) => Promise<TaskStatus<T>>,
  { timeoutMs = 120_000, intervalMs = 1_000, signal }: {
    timeoutMs?: number; intervalMs?: number; signal?: AbortSignal;
  } = {},
): Promise<T> {
  if (!id.trim() || ![intervalMs, timeoutMs].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647)) {
    throw new RangeError("Invalid task ID or timing");
  }
  const deadline = performance.now() + timeoutMs;
  const controller = new AbortController();
  const expired = new Error("任务等待超时 " + id);
  const timer = setTimeout(() => controller.abort(expired), timeoutMs);
  const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let rejectStop!: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => { rejectStop = reject; });
  const abort = () => rejectStop(stop.reason);
  stop.addEventListener("abort", abort);
  async function poll(): Promise<T> {
    for (;;) {
      stop.throwIfAborted();
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) throw expired;
      const result = await read(id, remaining, stop);
      if (performance.now() >= deadline) throw expired;
      if (result.state === "done") return result.value;
      if (result.state === "failed") throw new Error(id + ": " + result.reason);
      await delay(intervalMs, undefined, { signal: stop });
    }
  }
  try {
    return await Promise.race([poll(), stopped]);
  } finally {
    clearTimeout(timer);
    stop.removeEventListener("abort", abort);
    controller.abort();
  }
}

export function keywords(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  if (!items.length || items.some(s => typeof s !== "string" || !s.trim())) {
    throw new TypeError("toContainKeywords requires non-empty strings");
  }
  return items;
}
