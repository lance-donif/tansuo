import { existsSync } from "node:fs";
import { hostname } from "node:os";
import {
  test as base,
  expect,
  type APIRequestContext,
  type APIResponse,
  type TestInfo,
} from "@playwright/test";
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
        const picked = list[testInfo.workerIndex % list.length] ?? list[0];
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

function resolveCaseYamlPath(specFilePath: string): string {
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

  throw new EnvError(
    `Case YAML file not found for spec "${specFilePath}" (tried "${candidate}").`,
    "CASE_YAML_MISSING",
  );
}

const navTrackersByTestInfo = new WeakMap<TestInfo, NavTrackerHandle>();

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

  request: async ({ request }, use) => {
    await use(wrapApiRequestContext(request));
  },

  page: async ({ page, baseURL }, use, testInfo) => {
    wrapPageRequestInPlace(page.request);
    const expectedBaseUrl = process.env.AITEST_BASE_URL || baseURL || "";
    const tracker = attachNavTracker(page, expectedBaseUrl, testInfo);
    navTrackersByTestInfo.set(testInfo, tracker);

    try {
      await use(page);
    } finally {
      await tracker.flush();
    }
  },

  assertStep: async ({ testPrefix }, use, testInfo) => {
    let cached: AssertStepFn | undefined;
    const fn: AssertStepFn = async (stepNo: string, target: AssertStepTarget): Promise<void> => {
      if (!cached) {
        const yamlPath = resolveCaseYamlPath(testInfo.file);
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
      await use(navTrackersByTestInfo.get(testInfo));
      if (!navTrackersByTestInfo.has(testInfo)) {
        await testInfo.attach("aitest-navigations", {
          body: Buffer.from("[]", "utf8"),
          contentType: "application/json",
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
