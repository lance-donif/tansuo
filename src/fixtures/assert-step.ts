import { keywords } from "../core/flow.ts";
import { expect, type APIResponse, type Locator, type TestInfo } from "@playwright/test";
import {
  assertValid,
  validateCaseYaml,
  type CaseExpected,
  type CaseYaml,
} from "../core/schemas.ts";
import { readYamlWithFallback } from "../core/yaml-io.ts";

export type AssertStepTarget = Locator | APIResponse;
export type AssertStepFn = (stepNo: string, target: AssertStepTarget) => Promise<void>;

export interface AssertStepDiagnosis {
  step: string;
  kind: "ui" | "api";
  passed: boolean;
  matcher?: string;
  target?: string;
  expected?: unknown;
  actual?: unknown;
  statusCode?: number;
  isServerError?: boolean;
  countZero?: boolean;
  suggestedCategory?: "suspected_bug";
  needsConfirm?: boolean;
  reason?: string;
}

const verifiedApiResponses = new WeakSet<APIResponse>();

/**
 * Registers a genuine Playwright `APIResponse` returned by the wrapped `request`
 * fixture so `assertStep` can verify it was not forged.
 */
export function registerApiResponse(res: APIResponse): APIResponse {
  verifiedApiResponses.add(res);
  return res;
}

/**
 * Checks whether `res` is a genuine `APIResponse` registered by the fixture wrapper.
 */
export function isVerifiedApiResponse(res: unknown): res is APIResponse {
  return typeof res === "object" && res !== null && verifiedApiResponses.has(res as APIResponse);
}

/**
 * Evaluates a JSONPath-like expression (e.g. `$.code`, `json:$.data.items[0].id`,
 * `$['meta']['total']`, `$.items.length`) against a parsed JSON value.
 */
export function evaluateJsonPath(data: unknown, path: string): unknown {
  let expr = path.trim();
  if (expr.startsWith("json:")) {
    expr = expr.slice(5).trim();
  }
  if (expr === "$" || expr === "") {
    return data;
  }
  if (expr.startsWith("$")) {
    expr = expr.slice(1);
  }

  const tokens: Array<string | number> = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (ch === ".") {
      i += 1;
      continue;
    }
    if (ch === "[") {
      const closeIdx = expr.indexOf("]", i + 1);
      if (closeIdx === -1) {
        return undefined;
      }
      const inner = expr.slice(i + 1, closeIdx).trim();
      if (
        (inner.startsWith("'") && inner.endsWith("'")) ||
        (inner.startsWith('"') && inner.endsWith('"'))
      ) {
        tokens.push(inner.slice(1, -1));
      } else {
        const index = Number(inner);
        if (Number.isInteger(index) && inner !== "") {
          tokens.push(index);
        } else {
          tokens.push(inner);
        }
      }
      i = closeIdx + 1;
      continue;
    }

    let end = i;
    while (end < expr.length && expr[end] !== "." && expr[end] !== "[") {
      end += 1;
    }
    const seg = expr.slice(i, end);
    if (seg.length > 0) {
      tokens.push(seg);
    }
    i = end;
  }

  let current: unknown = data;
  for (const token of tokens) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (typeof token === "number") {
      if (!Array.isArray(current)) {
        return undefined;
      }
      current = current[token];
      continue;
    }
    if (typeof current !== "object" && typeof current !== "string") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[token];
  }

  return current;
}

function substituteTestPrefix(value: unknown, testPrefix: string): unknown {
  if (typeof value === "string") {
    return value.replaceAll("{{testPrefix}}", testPrefix);
  }
  if (Array.isArray(value)) {
    return value.map((item) => substituteTestPrefix(item, testPrefix));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = substituteTestPrefix(v, testPrefix);
    }
    return out;
  }
  return value;
}

function isLocatorLike(target: unknown): target is Locator {
  if (typeof target !== "object" || target === null) {
    return false;
  }
  const candidate = target as Partial<Locator> & { status?: unknown; json?: unknown };
  return (
    typeof candidate.waitFor === "function" &&
    typeof candidate.count === "function" &&
    typeof candidate.status !== "function"
  );
}

function isNegativePresenceAssertion(matcher: string, resolvedValue: unknown): boolean {
  if (matcher === "toBeHidden" || matcher === "not.toBeVisible" || matcher === "not.toBeAttached") {
    return true;
  }
  if (matcher === "toHaveCount" && resolvedValue === 0) {
    return true;
  }
  if (
    matcher === "toBeAttached" &&
    resolvedValue !== null &&
    typeof resolvedValue === "object" &&
    (resolvedValue as { attached?: boolean }).attached === false
  ) {
    return true;
  }
  return false;
}

async function attachDiagnosis(testInfo: TestInfo, diagnosis: AssertStepDiagnosis): Promise<void> {
  await testInfo.attach("aitest-assert-diagnosis", {
    body: Buffer.from(JSON.stringify(diagnosis), "utf8"),
    contentType: "application/json",
  });
}

function resolveMatcherTarget(
  expectResult: unknown,
  matcher: string,
): { fn: (...args: unknown[]) => unknown; owner: unknown } {
  const isNegated = matcher.startsWith("not.");
  const methodName = isNegated ? matcher.slice(4) : matcher;
  const owner = isNegated
    ? (expectResult as { not: Record<string, unknown> }).not
    : (expectResult as Record<string, unknown>);

  const fn = owner?.[methodName];
  if (typeof fn !== "function") {
    throw new Error(`Unsupported assertion matcher "${matcher}".`);
  }
  return { fn: fn as (...args: unknown[]) => unknown, owner };
}

function buildMatcherArgs(matcher: string, resolvedValue: unknown): unknown[] {
  if (resolvedValue === undefined) {
    return [];
  }
  const baseName = matcher.startsWith("not.") ? matcher.slice(4) : matcher;
  if (
    (baseName === "toHaveAttribute" || baseName === "toHaveCSS" || baseName === "toHaveJSProperty") &&
    Array.isArray(resolvedValue)
  ) {
    return resolvedValue;
  }
  if (
    (baseName === "toHaveAttribute" || baseName === "toHaveCSS" || baseName === "toHaveJSProperty") &&
    resolvedValue !== null &&
    typeof resolvedValue === "object" &&
    "name" in resolvedValue &&
    "value" in resolvedValue
  ) {
    const pair = resolvedValue as { name: unknown; value: unknown };
    return [pair.name, pair.value];
  }
  return [resolvedValue];
}

const optionsOnlyMatchers = new Set([
  "toBeVisible", "toBeHidden", "toBeAttached", "toBeEnabled", "toBeDisabled",
  "toBeChecked", "toBeEditable", "toBeEmpty", "toBeFocused", "toBeInViewport",
]);

function isTitleMatcher(matcher: string): boolean {
  return matcher === "toHaveTitle" || matcher === "not.toHaveTitle";
}

async function runUiExpected(
  locator: Locator,
  item: CaseExpected,
  testPrefix: string,
): Promise<void> {
  if (isTitleMatcher(item.matcher) && item.target) {
    throw new Error("toHaveTitle checks the page title and does not accept a selector target.");
  }
  const targetLocator =
    item.target && !item.target.startsWith("json:") && item.target !== "status"
      ? locator.locator(item.target)
      : locator;
  const resolvedValue = substituteTestPrefix(item.value, testPrefix);
  if (item.matcher === "toContainKeywords") {
    const words = keywords(resolvedValue);
    await expect.poll(async () => {
      const text = await targetLocator.innerText({ timeout: item.timeout_ms ?? 5000 });
      return words.filter(word => !text.includes(word));
    }, { timeout: item.timeout_ms ?? 5000, message: "缺少关键词" }).toEqual([]);
    return;
  }
  const args = buildMatcherArgs(item.matcher, resolvedValue);
  let matcher = item.matcher;
  if (item.timeout_ms !== undefined) {
    const name = matcher.replace(/^not\./, "");
    const optionsOnly = optionsOnlyMatchers.has(name);
    if (optionsOnly && resolvedValue === false) {
      matcher = matcher.startsWith("not.") ? name : `not.${name}`;
    }
    const index = optionsOnly ? 0 : ["toHaveAttribute", "toHaveCSS", "toHaveJSProperty"].includes(name) ? 2 : 1;
    const options = args[index];
    args[index] = { ...(typeof options === "object" ? options : {}), timeout: item.timeout_ms };
  }
  // Playwright excludes head/title from locator text matching.
  const subject = isTitleMatcher(matcher) ? targetLocator.page() : targetLocator;
  const { fn, owner } = resolveMatcherTarget(expect(subject), matcher);
  await (fn.apply(owner, args) as Promise<void>);
}

function runValueExpected(
  actual: unknown,
  item: CaseExpected,
  testPrefix: string,
): void {
  const resolvedValue = substituteTestPrefix(item.value, testPrefix);
  if (item.matcher === "toContainKeywords") {
    expect(typeof actual).toBe("string");
    for (const word of keywords(resolvedValue)) expect(actual).toContain(word);
    return;
  }
  const { fn, owner } = resolveMatcherTarget(expect(actual), item.matcher);
  const args = buildMatcherArgs(item.matcher, resolvedValue);
  fn.apply(owner, args);
}

function loadCaseYaml(caseYamlPathOrDoc: CaseYaml | string): CaseYaml {
  if (typeof caseYamlPathOrDoc !== "string") {
    return assertValid(validateCaseYaml, caseYamlPathOrDoc, "case.yaml");
  }
  const parsed = readYamlWithFallback<unknown>(caseYamlPathOrDoc);
  return assertValid(validateCaseYaml, parsed, `case.yaml (${caseYamlPathOrDoc})`);
}

/**
 * Creates the `assertStep(stepNo, target)` execution-time assertion helper bound
 * to a case YAML document, Playwright `TestInfo`, and `testPrefix`.
 */
export function createAssertStep(
  caseYamlPathOrDoc: CaseYaml | string,
  testInfo: TestInfo,
  testPrefix: string,
): AssertStepFn {
  const caseYaml = loadCaseYaml(caseYamlPathOrDoc);

  return async (stepNo: string, target: AssertStepTarget): Promise<void> => {
    const stepDef = caseYaml.steps.find((s) => s.no === stepNo);
    if (!stepDef || stepDef.kind !== "assert") {
      throw new Error(
        `[assertStep] Step "${stepNo}" in case "${caseYaml.id}" is not a "kind: assert" step.`,
      );
    }

    const expectedItems = caseYaml.expected.filter((entry) => entry.step === stepNo);
    if (expectedItems.length === 0) {
      throw new Error(
        `[assertStep] No expected entries found for step "${stepNo}" in case "${caseYaml.id}".`,
      );
    }

    if (isVerifiedApiResponse(target)) {
      const statusCode = target.status();
      if (statusCode >= 500) {
        const reason = `Step ${stepNo}: API returned HTTP ${statusCode} (>= 500)`;
        await attachDiagnosis(testInfo, {
          step: stepNo,
          kind: "api",
          passed: false,
          statusCode,
          isServerError: true,
          suggestedCategory: "suspected_bug",
          needsConfirm: true,
          reason,
        });
        throw new Error(`[assertStep] ${reason}`);
      }

      let parsedJson: unknown;
      let jsonLoaded = false;
      let rawText: string | undefined;

      for (const item of expectedItems) {
        const resolvedExpected = substituteTestPrefix(item.value, testPrefix);
        const targetExpr = item.target ?? "status";

        try {
          let actualValue: unknown;
          if (targetExpr === "status") {
            actualValue = statusCode;
          } else if (targetExpr === "text") {
            if (rawText === undefined) {
              rawText = await target.text();
            }
            actualValue = rawText;
          } else if (targetExpr.startsWith("header:")) {
            const headerName = targetExpr.slice(7).trim().toLowerCase();
            actualValue = target.headers()[headerName];
          } else if (targetExpr.startsWith("json:") || targetExpr.startsWith("$")) {
            if (!jsonLoaded) {
              parsedJson = await target.json();
              jsonLoaded = true;
            }
            actualValue = evaluateJsonPath(parsedJson, targetExpr);
          } else {
            throw new Error(`Unsupported API assertion target "${targetExpr}".`);
          }

          runValueExpected(actualValue, item, testPrefix);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          await attachDiagnosis(testInfo, {
            step: stepNo,
            kind: "api",
            passed: false,
            matcher: item.matcher,
            target: targetExpr,
            expected: resolvedExpected,
            statusCode,
            isServerError: false,
            suggestedCategory: "suspected_bug",
            needsConfirm: false,
            reason,
          });
          throw err;
        }
      }

      await attachDiagnosis(testInfo, {
        step: stepNo,
        kind: "api",
        passed: true,
        statusCode,
      });
      return;
    }

    if (!isLocatorLike(target)) {
      throw new Error(
        `[assertStep] Step "${stepNo}": APIResponse must originate from fixture request (WeakSet verification failed) or be a Playwright Locator.`,
      );
    }

    for (const item of expectedItems) {
      const resolvedExpected = substituteTestPrefix(item.value, testPrefix);
      try {
        await runUiExpected(target, item, testPrefix);
      } catch (err) {
        let countZero = false;
        const negative = isNegativePresenceAssertion(item.matcher, resolvedExpected);
        if (!negative && !isTitleMatcher(item.matcher)) {
          try {
            const targetLocator =
              item.target && !item.target.startsWith("json:") && item.target !== "status"
                ? target.locator(item.target)
                : target;
            countZero = (await targetLocator.count()) === 0;
          } catch {
            countZero = false;
          }
        }

        const reason = err instanceof Error ? err.message : String(err);
        await attachDiagnosis(testInfo, {
          step: stepNo,
          kind: "ui",
          passed: false,
          matcher: item.matcher,
          target: item.target,
          expected: resolvedExpected,
          countZero,
          suggestedCategory: "suspected_bug",
          needsConfirm: countZero,
          reason,
        });
        throw err;
      }
    }

    await attachDiagnosis(testInfo, {
      step: stepNo,
      kind: "ui",
      passed: true,
    });
  };
}
