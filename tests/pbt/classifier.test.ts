import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { classifyFailure, isTimeoutFailure, type ClassifyInput } from "../../src/core/classifier.ts";
import type { FailureCategory, StepKind } from "../../src/core/schemas.ts";

interface Raw {
  status: ClassifyInput["status"];
  errorName: string | undefined;
  /** Indices into `FRAGMENTS`; the message is their texts joined by a space. */
  picks: number[];
  failedStepKind: StepKind | undefined;
  flags: Record<"env" | "crash" | "snippet" | "nav" | "api" | "countZero" | "bodyPassed", boolean>;
  apiStatus: number | undefined;
  afterEachError: string | undefined;
}

/** Message fragments and the lowest classification level each one triggers; `9` triggers none. */
const FRAGMENTS = [
  { text: "Target page, context or browser has been closed", level: 1 },
  { text: "page crashed", level: 1 },
  { text: "ECONNREFUSED 127.0.0.1:80", level: 2 },
  { text: "fetch failed", level: 2 },
  { text: "locator.click: Timeout 30000ms exceeded.", level: 9 },
  { text: "expect(received).toBeVisible()", level: 9 },
] as const;

const RUNTIME_NAMES = new Set(["ReferenceError", "TypeError", "SyntaxError", "RangeError", "URIError", "EvalError"]);

const rawGen = gen.record({
  status: gen.constantFrom<ClassifyInput["status"]>("passed", "failed", "timedOut", "interrupted"),
  errorName: gen.option(gen.constantFrom("Error", "TypeError", "EnvError", "ReferenceError"), { nil: undefined }),
  picks: gen.array(gen.int({ min: 0, max: FRAGMENTS.length - 1 }), { maxLength: 2 }),
  failedStepKind: gen.option(gen.constantFrom<StepKind>("action", "assert"), { nil: undefined }),
  flags: gen.record({
    env: gen.bool(), crash: gen.bool(), snippet: gen.bool(), nav: gen.bool(),
    api: gen.bool(), countZero: gen.bool(), bodyPassed: gen.bool(),
  }),
  apiStatus: gen.option(gen.int({ min: 200, max: 599 }), { nil: undefined }),
  afterEachError: gen.option(gen.constant("cleanup failed"), { nil: undefined }),
});

type Decision = Pick<ReturnType<typeof classifyFailure>, "category" | "needs_confirm" | "in_bugs_md" | "label">;

const decision = ({ category, needs_confirm, in_bugs_md, label }: ReturnType<typeof classifyFailure>): Decision =>
  ({ category, needs_confirm, in_bugs_md, label });

/** The six levels of `docs/designs/ai-tester.md`, highest priority first; index 0 is the cleanup-only pre-check. */
const DECISIONS: readonly Decision[] = [
  { category: "env_error", needs_confirm: false, in_bugs_md: false, label: "环境问题" },
  { category: "env_error", needs_confirm: true, in_bugs_md: false, label: "环境问题·待确认" },
  { category: "env_error", needs_confirm: false, in_bugs_md: false, label: "环境问题" },
  { category: "locator_drift", needs_confirm: false, in_bugs_md: false, label: "页面已变需重录" },
  { category: "suspected_bug", needs_confirm: true, in_bugs_md: true, label: "疑似缺陷·待确认" },
  { category: "suspected_bug", needs_confirm: false, in_bugs_md: true, label: "疑似缺陷" },
  { category: "env_error", needs_confirm: true, in_bugs_md: false, label: "环境问题·待确认" },
];

const toInput = (raw: Raw): ClassifyInput => ({
  status: raw.status,
  errorName: raw.errorName,
  errorMessage: raw.picks.map(i => FRAGMENTS[i].text).join(" "),
  failedStepKind: raw.failedStepKind,
  isEnvError: raw.flags.env,
  isBrowserCrash: raw.flags.crash,
  isSnippetRuntimeError: raw.flags.snippet,
  isMainNavigationOrCoreRequestFailure: raw.flags.nav,
  isApiConnectionFailure: raw.flags.api,
  diagnosticCountZero: raw.flags.countZero,
  bodyPassed: raw.flags.bodyPassed,
  apiStatus: raw.apiStatus,
  afterEachError: raw.afterEachError,
});

/**
 * `raw` with every trigger of level `k` or higher neutralized and exactly one trigger of level
 * `k` added, so no other trigger of that level can stand in for it. Triggers of lower levels
 * stay and must not change the verdict.
 */
function atLevel(raw: Raw, level: number, variant: number): ClassifyInput {
  const k = level + 1;
  const limit = k >= 3 ? 3 : k >= 2 ? 2 : 1;
  const pick = (index: number) => [FRAGMENTS[index].text];
  const input: ClassifyInput = {
    ...toInput(raw),
    errorMessage: raw.picks.filter(i => FRAGMENTS[i].level >= limit).map(i => FRAGMENTS[i].text).join(" "),
    isBrowserCrash: k >= 2 ? false : raw.flags.crash,
    isSnippetRuntimeError: k >= 2 ? false : raw.flags.snippet,
    isEnvError: k >= 3 ? false : raw.flags.env,
    isMainNavigationOrCoreRequestFailure: k >= 3 ? false : raw.flags.nav,
    isApiConnectionFailure: k >= 3 ? false : raw.flags.api,
    diagnosticCountZero: k >= 5 ? false : raw.flags.countZero,
    bodyPassed: k >= 1 ? false : raw.flags.bodyPassed,
    failedStepKind: k >= 6 ? undefined : k >= 4 && raw.failedStepKind === "action" ? "assert" : raw.failedStepKind,
    apiStatus: k >= 5 && (raw.apiStatus ?? 0) >= 500 ? 404 : raw.apiStatus,
  };
  const name = raw.errorName;
  if (name !== undefined) {
    input.errorName = k >= 3 && (name === "EnvError" || RUNTIME_NAMES.has(name)) ? "Error"
      : k >= 2 && RUNTIME_NAMES.has(name) ? "Error" : name;
  }
  switch (level) {
    case 0: input.bodyPassed = true; input.afterEachError = "cleanup failed"; break;
    case 1:
      if (variant % 4 === 0) input.isBrowserCrash = true;
      else if (variant % 4 === 1) input.isSnippetRuntimeError = true;
      else if (variant % 4 === 2) input.errorName = "TypeError";
      else input.errorMessage = pick(0).join(" ");
      break;
    case 2:
      if (variant % 5 === 0) input.isEnvError = true;
      else if (variant % 5 === 1) input.errorName = "EnvError";
      else if (variant % 5 === 2) input.isMainNavigationOrCoreRequestFailure = true;
      else if (variant % 5 === 3) input.isApiConnectionFailure = true;
      else input.errorMessage = pick(2).join(" ");
      break;
    case 3: input.failedStepKind = "action"; break;
    case 4:
      if (variant % 2) { input.failedStepKind = "assert"; input.diagnosticCountZero = true; }
      else input.apiStatus = 500 + variant;
      break;
    case 5: input.failedStepKind = "assert"; break;
  }
  return input;
}

const CATEGORIES: readonly FailureCategory[] = ["env_error", "locator_drift", "suspected_bug"];

/** A run with no trigger at all: every trigger the property adds is the only one of its level. */
const QUIET: Raw = {
  status: "failed", errorName: undefined, picks: [5], failedStepKind: undefined,
  flags: { env: false, crash: false, snippet: false, nav: false, api: false, countZero: false, bodyPassed: false },
  apiStatus: undefined, afterEachError: undefined,
};

propTest("a failed run is classified exactly by its highest triggered level, whatever else is set", property(
  gen.tuple(rawGen, gen.int({ min: 0, max: 6 }), gen.int({ min: 0, max: 5 })),
  ([raw, k, variant]) => {
    const result = classifyFailure(atLevel(raw, k, variant));
    assert.deepEqual(decision(classifyFailure(atLevel(raw, k, variant))), DECISIONS[k]);
  },
).example([[QUIET, 2, 1]]));

propTest("any run maps to one category whose flags agree with it", property(
  gen.tuple(rawGen, gen.string({ maxLength: 24 }), gen.string({ maxLength: 12 })),
  ([raw, message, afterEach]) => {
    const result = classifyFailure({ ...toInput(raw), errorMessage: message, afterEachError: afterEach });
    assert.ok(CATEGORIES.includes(result.category), "category is one of the three known ones");
    assert.equal(result.in_bugs_md, result.category === "suspected_bug", "only suspected bugs reach bugs.md");
    assert.equal(result.needs_confirm, result.label.endsWith("待确认"), "the label says whether a human must confirm");
    assert.equal(result.after_each_warning, afterEach ? `afterEach cleanup failed: ${afterEach}` : undefined);
    assert.ok(result.reason.length > 0, "a reason is always given");
  },
));

const TIMEOUT_FRAGMENTS = [
  "Timed out ", "timeout 5000ms exceeded", "TIMEOUT 30ms exceeded", "Timeout 12ms exceed",
  "waiting for navigation", "timed  out", "timeout 1ms exceeded.", "",
] as const;

propTest("a run is a timeout by status or by a timeout message, nothing else", property(
  gen.tuple(
    gen.constantFrom<ClassifyInput["status"]>("passed", "failed", "timedOut", "interrupted"),
    gen.array(gen.int({ min: 0, max: TIMEOUT_FRAGMENTS.length - 1 }), { maxLength: 2 }),
  ),
  ([status, picks]) => {
    const message = picks.map(i => TIMEOUT_FRAGMENTS[i]).join(" ");
    const byMessage = /timed out/i.test(message) || /timeout \d+ms exceeded/i.test(message);
    assert.equal(isTimeoutFailure({ status, errorMessage: message }), status === "timedOut" || byMessage);
  },
));
