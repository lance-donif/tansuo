import type { FailureCategory, StepKind } from "./schemas.ts";

export interface ClassifyInput {
  status: "passed" | "failed" | "timedOut" | "interrupted";
  errorName?: string;
  errorMessage?: string;
  failedStepNo?: string;
  failedStepKind?: StepKind;
  isEnvError?: boolean;
  isBrowserCrash?: boolean;
  isSnippetRuntimeError?: boolean;
  isMainNavigationOrCoreRequestFailure?: boolean;
  isApiConnectionFailure?: boolean;
  diagnosticCountZero?: boolean;
  apiStatus?: number;
  bodyPassed?: boolean;
  afterEachError?: string;
}

export interface ClassifiedResult {
  category: FailureCategory;
  needs_confirm: boolean;
  in_bugs_md: boolean;
  label: string;
  reason: string;
  after_each_warning?: string;
}

const RUNTIME_JS_ERROR_NAMES = new Set([
  "ReferenceError",
  "TypeError",
  "SyntaxError",
  "RangeError",
  "URIError",
  "EvalError",
]);

const BROWSER_CRASH_PATTERN =
  /target page, context or browser has been closed|browser has been closed|page crashed|browser crashed|crashed/i;

const API_CONNECTION_PATTERN =
  /ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|fetch failed|socket hang up/i;

const TIMEOUT_PATTERN = /timed out|timeout \d+ms exceeded/i;

/**
 * Returns true if the run result represents a Playwright or step timeout failure.
 */
export function isTimeoutFailure(input: Pick<ClassifyInput, "status" | "errorMessage">): boolean {
  if (input.status === "timedOut") {
    return true;
  }
  if (input.errorMessage && TIMEOUT_PATTERN.test(input.errorMessage)) {
    return true;
  }
  return false;
}

/**
 * Classifies a failed case strictly according to the 6-level priority rules
 * in `docs/designs/ai-tester.md` (lines 215-224). Test body failure always takes
 * precedence over `test.afterEach` cleanup failure.
 */
export function classifyFailure(input: ClassifyInput): ClassifiedResult {
  const msg = input.errorMessage ?? "";
  const errName = input.errorName ?? "";
  const afterEachWarning = input.afterEachError
    ? `afterEach cleanup failed: ${input.afterEachError}`
    : undefined;

  // Level 6 pre-check: test body passed, only test.afterEach cleanup failed
  if (input.bodyPassed === true && input.afterEachError) {
    return {
      category: "env_error",
      needs_confirm: false,
      in_bugs_md: false,
      label: "环境问题",
      reason: `Test body passed, cleanup failed: ${input.afterEachError}`,
      after_each_warning: afterEachWarning,
    };
  }

  // Level 1: browser/page crash or non-Playwright runtime JS exception
  if (
    input.isBrowserCrash ||
    input.isSnippetRuntimeError ||
    BROWSER_CRASH_PATTERN.test(msg) ||
    RUNTIME_JS_ERROR_NAMES.has(errName)
  ) {
    return {
      category: "env_error",
      needs_confirm: true,
      in_bugs_md: false,
      label: "环境问题·待确认",
      reason: msg || `${errName || "Crash"} occurred during test execution`,
      after_each_warning: afterEachWarning,
    };
  }

  // Level 2: EnvError, main navigation / core request failure, or API connection failure
  if (
    input.isEnvError ||
    errName === "EnvError" ||
    input.isMainNavigationOrCoreRequestFailure ||
    input.isApiConnectionFailure ||
    API_CONNECTION_PATTERN.test(msg)
  ) {
    return {
      category: "env_error",
      needs_confirm: false,
      in_bugs_md: false,
      label: "环境问题",
      reason: msg || "Environment or network prerequisite failed",
      after_each_warning: afterEachWarning,
    };
  }

  // Level 3: YAML step kind === 'action' failed
  if (input.failedStepKind === "action") {
    return {
      category: "locator_drift",
      needs_confirm: false,
      in_bugs_md: false,
      label: "页面已变需重录",
      reason: msg || `Action step ${input.failedStepNo ?? ""} failed`.trim(),
      after_each_warning: afterEachWarning,
    };
  }

  // Level 4: kind === 'assert' positive assertion failed with count() === 0 diagnosis, or API >= 500
  if (
    (input.failedStepKind === "assert" && input.diagnosticCountZero === true) ||
    (input.apiStatus !== undefined && input.apiStatus >= 500)
  ) {
    return {
      category: "suspected_bug",
      needs_confirm: true,
      in_bugs_md: true,
      label: "疑似缺陷·待确认",
      reason:
        msg ||
        (input.apiStatus !== undefined && input.apiStatus >= 500
          ? `API returned HTTP ${input.apiStatus}`
          : `Assertion step ${input.failedStepNo ?? ""} target element count was 0`),
      after_each_warning: afterEachWarning,
    };
  }

  // Level 5: remaining kind === 'assert' failures (UI or API status/field mismatch)
  if (input.failedStepKind === "assert") {
    return {
      category: "suspected_bug",
      needs_confirm: false,
      in_bugs_md: true,
      label: "疑似缺陷",
      reason: msg || `Assertion step ${input.failedStepNo ?? ""} failed`.trim(),
      after_each_warning: afterEachWarning,
    };
  }

  // Level 6 fallback: unclassified failures
  return {
    category: "env_error",
    needs_confirm: true,
    in_bugs_md: false,
    label: "环境问题·待确认",
    reason: msg || "Unclassified execution failure",
    after_each_warning: afterEachWarning,
  };
}
