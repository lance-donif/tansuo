import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { basename } from "node:path";
import {
  test as base,
  expect,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { buildStorageInitScript, readAuthSnapshot, type AuthSessionSnapshot } from "../core/auth-pool.ts";
import type { AccountBatch } from "../core/accounts.ts";
import { readYamlWithFallback } from "../core/yaml-io.ts";
export type { AuthSnippetContext } from "../core/auth-pool.ts";
import {
  createAssertStep,
  evaluateJsonPath,
  isVerifiedApiResponse,
  registerApiResponse,
  type AssertStepFn,
  type AssertStepTarget,
} from "./assert-step.ts";
import { recognizeCaptcha, type CaptchaOptions } from "./captcha-onnx.ts";
import { EnvError, isEnvError } from "./env-error.ts";
import {
  attachNavTracker,
  type NavFailedRequest,
  type NavTrackerHandle,
} from "./nav-tracker.ts";

export interface AccountFixture {
  readonly name: string;
  readonly project: string;
  readonly role: string;
  readonly user: string;
  readonly password: string;
}

export interface CaptchaFixture {
  recognize(imageBuffer: Buffer | Uint8Array, options?: CaptchaOptions): Promise<string>;
}

export type AitestFixtures = {
  testPrefix: string;
  account: AccountFixture;
  authEnv: { useContext(role: string): Promise<{ context: BrowserContext; page: Page; request: APIRequestContext; account: AccountFixture }> };
  request: APIRequestContext;
  assertStep: AssertStepFn;
  captcha: CaptchaFixture;
  navTracker: NavTrackerHandle | undefined;
};

const REQUEST_RESPONSE_METHODS = new Set([
  "get",
  "post",
  "put",
  "delete",
  "patch",
  "head",
  "fetch",
]);

function wrapPageRequestInPlace(ctx: APIRequestContext): void {
  const rec = ctx as unknown as Record<string, unknown>;
  for (const method of REQUEST_RESPONSE_METHODS) {
    const orig = rec[method];
    if (typeof orig === "function") {
      try {
        rec[method] = async (...args: unknown[]): Promise<APIResponse> => {
          const response = (await (orig as (...a: unknown[]) => Promise<APIResponse>).apply(
            ctx,
            args,
          )) as APIResponse;
          return registerApiResponse(response);
        };
      } catch {
        // Ignore if non-writable
      }
    }
  }
}

function wrapApiRequestContext(ctx: APIRequestContext): APIRequestContext {
  return new Proxy(ctx, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof prop === "string" && REQUEST_RESPONSE_METHODS.has(prop) && typeof value === "function") {
        return async (...args: unknown[]): Promise<APIResponse> => {
          const response = (await (value as (...a: unknown[]) => Promise<APIResponse>).apply(
            target,
            args,
          )) as APIResponse;
          return registerApiResponse(response);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function resolveWorkerAccount(testInfo: TestInfo): AccountFixture {
  const assigned = caseAccountAssignment(testInfo)?.primary;
  if (assigned) return Object.freeze({ ...assigned });
  const singleJson = process.env.AITEST_ACCOUNT_JSON;
  if (singleJson) {
    try {
      const parsed = JSON.parse(singleJson) as AccountFixture;
      if (parsed && typeof parsed.user === "string") {
        return Object.freeze({ ...parsed });
      }
    } catch (err) {
      throw new EnvError("Invalid AITEST_ACCOUNT_JSON payload.", "ACCOUNT_INVALID", { cause: err });
    }
  }

  const listJson = process.env.AITEST_ACCOUNTS_JSON;
  if (listJson) {
    try {
      const list = JSON.parse(listJson) as AccountFixture[];
      if (Array.isArray(list) && list.length > 0) {
        const picked = list[testInfo.parallelIndex % list.length] ?? list[0];
        if (picked && typeof picked.user === "string") {
          return Object.freeze({ ...picked });
        }
      }
    } catch (err) {
      throw new EnvError("Invalid AITEST_ACCOUNTS_JSON payload.", "ACCOUNT_INVALID", { cause: err });
    }
  }

  const envUser = process.env.AITEST_ACCOUNT_USER;
  if (envUser) {
    return Object.freeze({
      name: process.env.AITEST_ACCOUNT_NAME ?? envUser,
      project: process.env.AITEST_PROJECT ?? "default",
      role: process.env.AITEST_ACCOUNT_ROLE ?? "normal",
      user: envUser,
      password: process.env.AITEST_ACCOUNT_PASSWORD ?? "",
    });
  }

  throw new EnvError(
    "No account injected for current worker (expected AITEST_ACCOUNT_JSON / AITEST_ACCOUNTS_JSON / AITEST_ACCOUNT_USER).",
    "ACCOUNT_MISSING",
  );
}

function resolveCaseYamlPath(specFilePath: string): string | undefined {
  const fromEnv = process.env.AITEST_CASE_YAML;
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }

  const candidate = specFilePath.replace(/\.spec\.(ts|mts|cts|js|mjs|cjs)$/i, ".yaml");
  if (candidate !== specFilePath && existsSync(candidate)) {
    return candidate;
  }

  const fallback = specFilePath.replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, ".yaml");
  if (existsSync(fallback)) {
    return fallback;
  }

  return undefined;
}

function caseAccountAssignment(testInfo: TestInfo) {
  const payload = process.env.AITEST_CASE_ACCOUNTS_JSON;
  if (!payload) return undefined;
  const yaml = resolveCaseYamlPath(testInfo.file);
  const id = yaml ? readYamlWithFallback<{ id: string }>(yaml).id : basename(testInfo.file).replace(/\.spec\.[^.]+$/, "");
  try {
    return (JSON.parse(payload) as NonNullable<AccountBatch["caseAccounts"]>)[id];
  } catch (cause) {
    throw new EnvError("Invalid AITEST_CASE_ACCOUNTS_JSON payload.", "ACCOUNT_INVALID", { cause });
  }
}

function snapshotFor(account: AccountFixture, baseUrl: string) {
  const rootDir = process.env.AITEST_AUTH_ROOT_DIR;
  if (!rootDir) return undefined;
  const roles: string[] | undefined = process.env.AITEST_AUTH_ROLES_JSON && JSON.parse(process.env.AITEST_AUTH_ROLES_JSON);
  if (roles && !roles.includes("*") && !roles.includes(account.role)) return undefined;
  return readAuthSnapshot({ rootDir, project: process.env.AITEST_PROJECT ?? account.project,
    accountName: account.name, baseUrl }, Infinity);
}

async function hydrate(context: BrowserContext, snapshot: AuthSessionSnapshot) {
  await context.addCookies(snapshot.storage_state.cookies);
  await context.addInitScript(buildStorageInitScript(snapshot.storage_state.origins, snapshot.session_storage));
}

const navTrackersByTestInfo = new WeakMap<TestInfo, NavTrackerHandle>();
const extraNavTrackersByTestInfo = new WeakMap<TestInfo, NavTrackerHandle[]>();

export const test = base.extend<AitestFixtures>({
  // oxlint-disable-next-line no-empty-pattern
  testPrefix: async ({}, use, testInfo) => {
    const rawHost = hostname().replaceAll(/[^a-zA-Z0-9_-]/g, "_") || "host";
    const prefix = `aitest_${rawHost}_${testInfo.workerIndex}_${Date.now()}`;
    await use(prefix);
  },

  // oxlint-disable-next-line no-empty-pattern
  account: async ({}, use, testInfo) => {
    const acc = resolveWorkerAccount(testInfo);
    await use(acc);
  },

  context: async ({ context, baseURL }, use, testInfo) => {
    if (process.env.AITEST_AUTH_ROOT_DIR) {
      const snapshot = snapshotFor(resolveWorkerAccount(testInfo), process.env.AITEST_BASE_URL || baseURL || "");
      if (snapshot) await hydrate(context, snapshot);
    }
    await use(context);
  },

  request: async ({ request, playwright, baseURL }, use, testInfo) => {
    const url = process.env.AITEST_BASE_URL || baseURL;
    const snapshot = process.env.AITEST_AUTH_ROOT_DIR && snapshotFor(resolveWorkerAccount(testInfo), url || "");
    if (!snapshot) return use(wrapApiRequestContext(request));
    const authenticated = await playwright.request.newContext({
      baseURL: url, storageState: { cookies: snapshot.storage_state.cookies, origins: [] },
    });
    try {
      await use(wrapApiRequestContext(authenticated));
    } finally {
      await authenticated.dispose();
    }
  },

  page: async ({ page, baseURL }, use, testInfo) => {
    wrapPageRequestInPlace(page.request);
    const expectedBaseUrl = process.env.AITEST_BASE_URL || baseURL || "";
    const tracker = attachNavTracker(page, expectedBaseUrl, testInfo);
    navTrackersByTestInfo.set(testInfo, tracker);

    try {
      await use(page);
    } finally {
      tracker.dispose();
    }
  },

  authEnv: async ({ browser, baseURL, trace }, use, testInfo) => {
    const assignment = caseAccountAssignment(testInfo);
    const url = process.env.AITEST_BASE_URL || baseURL;
    const trackers: NavTrackerHandle[] = [];
    extraNavTrackersByTestInfo.set(testInfo, trackers);
    const contexts: BrowserContext[] = [];
    const opened = new Map<string, ReturnType<AitestFixtures["authEnv"]["useContext"]>>();
    const mode = typeof trace === "object" ? trace.mode : trace;
    const nativeTrace = mode === "on" || mode === "retain-on-failure" || mode === "retain-on-failure-and-retries" ||
      (mode === "retain-on-first-failure" && testInfo.retry === 0) ||
      (mode === "on-first-retry" && testInfo.retry === 1) || (mode === "on-all-retries" && testInfo.retry > 0);
    const open = async (role: string) => {
      const account = assignment?.extras[role];
      if (!account) throw new EnvError(`No extra account assigned for role "${role}".`, "ACCOUNT_MISSING");
      const context = await browser.newContext({ baseURL: url });
      contexts.push(context);
      if (!nativeTrace) await context.tracing.start({ screenshots: true, snapshots: true });
      const snapshot = snapshotFor(account, url || "");
      if (snapshot) await hydrate(context, snapshot);
      wrapPageRequestInPlace(context.request);
      context.on("page", page => trackers.push(attachNavTracker(page, url || "", testInfo)));
      return { context, page: await context.newPage(), request: wrapApiRequestContext(context.request), account };
    };
    try {
      await use({ useContext(role) {
        const result = opened.get(role) ?? open(role);
        opened.set(role, result);
        return result;
      } });
    } finally {
      try {
        await Promise.all(contexts.map(async (context, index) => {
          if (testInfo.status === testInfo.expectedStatus) return;
          const label = `auth-${index + 1}`;
          const path = testInfo.outputPath(`${label}-trace.zip`);
          await Promise.all([
            (async () => {
              if (nativeTrace) {
                await context.tracing.stopChunk({ path });
                await context.tracing.startChunk();
              } else {
                await context.tracing.stop({ path });
              }
              await testInfo.attach(`${label}-trace`, { path, contentType: "application/zip" });
            })(),
            ...context.pages().map(async (page, i) => {
              await testInfo.attach(`${label}-screenshot-${i + 1}`, {
                body: await page.screenshot({ timeout: 5000 }), contentType: "image/png",
              });
            }),
          ]);
        }));
      } finally {
        for (const tracker of trackers) tracker.dispose();
        await Promise.all(contexts.map(context => context.close()));
      }
    }
  },

  assertStep: async ({ testPrefix }, use, testInfo) => {
    let cached: AssertStepFn | undefined;
    const fn: AssertStepFn = async (stepNo: string, target: AssertStepTarget): Promise<void> => {
      if (!cached) {
        const yamlPath = resolveCaseYamlPath(testInfo.file);
        if (!yamlPath) throw new EnvError(`Case YAML file not found for spec "${testInfo.file}".`, "CASE_YAML_MISSING");
        cached = createAssertStep(yamlPath, testInfo, testPrefix);
      }
      await cached(stepNo, target);
    };
    await use(fn);
  },

  // oxlint-disable-next-line no-empty-pattern
  captcha: async ({}, use) => {
    const defaultModelPath = process.env.AITEST_CAPTCHA_MODEL_PATH ?? "./models/captcha.onnx";
    await use({
      recognize: (imageBuffer: Buffer | Uint8Array, options?: CaptchaOptions) => {
        const modelPath = options?.modelPath ?? defaultModelPath;
        return recognizeCaptcha(imageBuffer, modelPath, options);
      },
    });
  },

  navTracker: [
    // oxlint-disable-next-line no-empty-pattern
    async ({}, use, testInfo) => {
      const path = resolveCaseYamlPath(testInfo.file);
      if (path) {
        const { flow } = readYamlWithFallback<{flow?: {timeout_ms:number}}>(path);
        if (flow) testInfo.setTimeout(Math.min(flow.timeout_ms, testInfo.timeout));
      }
      try {
        await use(navTrackersByTestInfo.get(testInfo));
      } finally {
        const trackers = [...(extraNavTrackersByTestInfo.get(testInfo) ?? [])];
        const primary = navTrackersByTestInfo.get(testInfo);
        if (primary) trackers.unshift(primary);
        const urls = [...new Set(trackers.flatMap(t => t.getNavigations()))];
        const failures = trackers.flatMap(t => t.getFailedRequests());
        const unique = new Map(failures.map(f => [JSON.stringify(f), f]));
        await testInfo.attach("aitest-navigations", { body: JSON.stringify(urls), contentType: "application/json" });
        if (unique.size) await testInfo.attach("aitest-nav-failures", {
          body: JSON.stringify([...unique.values()]), contentType: "application/json",
        });
      }
    },
    { auto: true },
  ],
});

export {
  expect,
  EnvError,
  isEnvError,
  registerApiResponse,
  isVerifiedApiResponse,
  evaluateJsonPath,
  createAssertStep,
  recognizeCaptcha,
  attachNavTracker,
  type AssertStepFn,
  type AssertStepTarget,
  type CaptchaOptions,
  type NavFailedRequest,
  type NavTrackerHandle,
};

export { flow } from "./flow.ts";
export type { Reply, TaskStatus, TurnOptions } from "../core/flow.ts";
