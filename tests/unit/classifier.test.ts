import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Frame, Page, Request, TestInfo } from "@playwright/test";
import { classifyFailure, isTimeoutFailure } from "../../src/core/classifier.ts";
import { attachNavTracker } from "../../src/fixtures/nav-tracker.ts";

interface FakeRequestOptions {
  url: string;
  errorText: string;
  isNavigationRequest?: boolean;
  isMainFrame?: boolean;
  method?: string;
  resourceType?: string;
}

function createMockNavHarness() {
  const emitter = new EventEmitter();
  const mainFrame = { url: () => "https://app.example.com/dashboard" } as unknown as Frame;
  const childFrame = { url: () => "https://third-party.example.net/embed" } as unknown as Frame;

  const attachments: Array<{ name: string; body: unknown }> = [];

  const page = {
    url: () => "https://app.example.com/dashboard",
    mainFrame: () => mainFrame,
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener);
      return page;
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.off(event, listener);
      return page;
    },
  } as unknown as Page;

  const testInfo = {
    attach: async (name: string, options?: { body?: Buffer | string }) => {
      const raw = options?.body ? options.body.toString("utf8") : "null";
      attachments.push({ name, body: JSON.parse(raw) as unknown });
    },
  } as unknown as TestInfo;

  function emitRequestFailed(opts: FakeRequestOptions): void {
    const req = {
      url: () => opts.url,
      method: () => opts.method ?? "GET",
      resourceType: () => opts.resourceType ?? (opts.isNavigationRequest ? "document" : "xhr"),
      failure: () => ({ errorText: opts.errorText }),
      isNavigationRequest: () => opts.isNavigationRequest ?? false,
      frame: () => (opts.isMainFrame === false ? childFrame : mainFrame),
    } as unknown as Request;
    emitter.emit("requestfailed", req);
  }

  return { page, testInfo, attachments, emitRequestFailed };
}

describe("classifier", () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "aitest-classifier-"));
  });

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  describe("Priority 1: browser crash & non-Playwright runtime exceptions", () => {
    it("classifies explicit browser crash flag as env_error with needs_confirm=true", () => {
      const result = classifyFailure({
        status: "failed",
        isBrowserCrash: true,
        failedStepNo: "S1",
        failedStepKind: "action",
        errorMessage: "Process exited unexpectedly",
      });

      assert.equal(result.category, "env_error");
      assert.equal(result.needs_confirm, true);
      assert.equal(result.in_bugs_md, false);
      assert.equal(result.label, "环境问题·待确认");
    });

    it("detects Playwright browser/page closed crash message as env_error with needs_confirm=true", () => {
      const result = classifyFailure({
        status: "failed",
        failedStepNo: "S2",
        failedStepKind: "assert",
        errorMessage: "locator.click: Target page, context or browser has been closed",
      });

      assert.equal(result.category, "env_error");
      assert.equal(result.needs_confirm, true);
      assert.equal(result.in_bugs_md, false);
    });

    it("classifies non-Playwright ReferenceError and TypeError as env_error with needs_confirm=true", () => {
      const refResult = classifyFailure({
        status: "failed",
        errorName: "ReferenceError",
        errorMessage: "foo is not defined",
        failedStepNo: "S1",
        failedStepKind: "action",
      });

      assert.equal(refResult.category, "env_error");
      assert.equal(refResult.needs_confirm, true);
      assert.equal(refResult.in_bugs_md, false);

      const typeResult = classifyFailure({
        status: "failed",
        errorName: "TypeError",
        errorMessage: "Cannot read properties of undefined (reading 'click')",
        failedStepNo: "S2",
        failedStepKind: "assert",
        diagnosticCountZero: true,
      });

      assert.equal(typeResult.category, "env_error");
      assert.equal(typeResult.needs_confirm, true);
      assert.equal(typeResult.in_bugs_md, false);
    });

    it("prioritizes Priority 1 snippet runtime error over Priority 2 EnvError and Priority 3 action", () => {
      const result = classifyFailure({
        status: "failed",
        isSnippetRuntimeError: true,
        isEnvError: true,
        failedStepKind: "action",
        errorMessage: "Snippet threw unexpected error",
      });

      assert.equal(result.category, "env_error");
      assert.equal(result.needs_confirm, true);
      assert.equal(result.in_bugs_md, false);
    });
  });

  describe("Priority 2: EnvError, main navigation/core request failure, API connection failure", () => {
    it("classifies EnvError (by flag or errorName) as env_error with needs_confirm=false", () => {
      const byFlag = classifyFailure({
        status: "failed",
        isEnvError: true,
        errorMessage: "Captcha solve exhausted after 2 attempts",
        failedStepKind: "action",
      });
      assert.equal(byFlag.category, "env_error");
      assert.equal(byFlag.needs_confirm, false);
      assert.equal(byFlag.in_bugs_md, false);
      assert.equal(byFlag.label, "环境问题");

      const byName = classifyFailure({
        status: "failed",
        errorName: "EnvError",
        errorMessage: "No matching account for role admin",
      });
      assert.equal(byName.category, "env_error");
      assert.equal(byName.needs_confirm, false);
      assert.equal(byName.in_bugs_md, false);
    });

    it("classifies core domain / main-document navigation failure and API connection errors as env_error with needs_confirm=false", () => {
      const navFailure = classifyFailure({
        status: "failed",
        isMainNavigationOrCoreRequestFailure: true,
        failedStepNo: "S1",
        failedStepKind: "action",
        errorMessage: "page.goto: net::ERR_CONNECTION_REFUSED at https://app.example.com/",
      });
      assert.equal(navFailure.category, "env_error");
      assert.equal(navFailure.needs_confirm, false);
      assert.equal(navFailure.in_bugs_md, false);

      const apiConnFlag = classifyFailure({
        status: "failed",
        isApiConnectionFailure: true,
        failedStepNo: "S3",
        failedStepKind: "assert",
      });
      assert.equal(apiConnFlag.category, "env_error");
      assert.equal(apiConnFlag.needs_confirm, false);

      const apiConnMsg = classifyFailure({
        status: "failed",
        failedStepNo: "S3",
        failedStepKind: "assert",
        errorMessage: "apiRequestContext.get: connect ECONNREFUSED 127.0.0.1:8080",
      });
      assert.equal(apiConnMsg.category, "env_error");
      assert.equal(apiConnMsg.needs_confirm, false);
    });

    it("ignores net::ERR_ABORTED and third-party external request failures in nav tracker before classification", async () => {
      const harness = createMockNavHarness();
      const tracker = attachNavTracker(
        harness.page,
        "https://app.example.com",
        harness.testInfo,
      );

      // Ignored: aborted navigation
      harness.emitRequestFailed({
        url: "https://app.example.com/orders",
        errorText: "net::ERR_ABORTED",
        isNavigationRequest: true,
        isMainFrame: true,
      });

      // Ignored: third-party analytics/CDN script failure
      harness.emitRequestFailed({
        url: "https://cdn.third-party.example.net/tracker.js",
        errorText: "net::ERR_CONNECTION_TIMED_OUT",
        isNavigationRequest: false,
        isMainFrame: false,
        resourceType: "script",
      });

      assert.equal(tracker.getFailedRequests().length, 0);

      // With ignored failures filtered out, an action step failure classifies as locator_drift
      const withoutCoreNavFailure = classifyFailure({
        status: "failed",
        failedStepNo: "S2",
        failedStepKind: "action",
        isMainNavigationOrCoreRequestFailure: tracker.getFailedRequests().length > 0,
        errorMessage: "locator.click: Timeout 5000ms exceeded.",
      });
      assert.equal(withoutCoreNavFailure.category, "locator_drift");
      assert.equal(withoutCoreNavFailure.needs_confirm, false);

      // Recorded: same-origin main-frame document failure triggers Priority 2 env_error
      harness.emitRequestFailed({
        url: "https://app.example.com/orders",
        errorText: "net::ERR_CONNECTION_RESET",
        isNavigationRequest: true,
        isMainFrame: true,
      });

      assert.equal(tracker.getFailedRequests().length, 1);
      assert.equal(tracker.getFailedRequests()[0]?.isMainFrameDocument, true);

      await tracker.flush();
      assert.ok(harness.attachments.some((a) => a.name === "aitest-nav-failures"));

      const withCoreNavFailure = classifyFailure({
        status: "failed",
        failedStepNo: "S2",
        failedStepKind: "action",
        isMainNavigationOrCoreRequestFailure: tracker.getFailedRequests().length > 0,
        errorMessage: "page.goto: net::ERR_CONNECTION_RESET",
      });
      assert.equal(withCoreNavFailure.category, "env_error");
      assert.equal(withCoreNavFailure.needs_confirm, false);
      assert.equal(withCoreNavFailure.in_bugs_md, false);
    });
  });

  describe("Priority 3: kind=action step failure", () => {
    it("classifies action step failure as locator_drift and not in bugs.md", () => {
      const result = classifyFailure({
        status: "failed",
        failedStepNo: "S2",
        failedStepKind: "action",
        errorMessage: "locator.click: Timeout 10000ms exceeded. waiting for getByRole('button', { name: 'Submit' })",
      });

      assert.equal(result.category, "locator_drift");
      assert.equal(result.needs_confirm, false);
      assert.equal(result.in_bugs_md, false);
      assert.equal(result.label, "页面已变需重录");
    });
  });

  describe("Priority 4: kind=assert positive count()===0 or API 5xx", () => {
    it("classifies positive UI assertion with diagnosticCountZero=true as suspected_bug with needs_confirm=true", () => {
      const result = classifyFailure({
        status: "failed",
        failedStepNo: "S3",
        failedStepKind: "assert",
        diagnosticCountZero: true,
        errorMessage: "Timed out 5000ms waiting for expect(locator).toBeVisible()",
      });

      assert.equal(result.category, "suspected_bug");
      assert.equal(result.needs_confirm, true);
      assert.equal(result.in_bugs_md, true);
      assert.equal(result.label, "疑似缺陷·待确认");
    });

    it("classifies API 5xx response as suspected_bug with needs_confirm=true", () => {
      const result500 = classifyFailure({
        status: "failed",
        failedStepNo: "S4",
        failedStepKind: "assert",
        apiStatus: 500,
      });

      assert.equal(result500.category, "suspected_bug");
      assert.equal(result500.needs_confirm, true);
      assert.equal(result500.in_bugs_md, true);
      assert.match(result500.reason, /500/);

      const result503 = classifyFailure({
        status: "failed",
        failedStepNo: "S4",
        failedStepKind: "assert",
        apiStatus: 503,
        errorMessage: "Step S4: API returned HTTP 503 (>= 500)",
      });

      assert.equal(result503.category, "suspected_bug");
      assert.equal(result503.needs_confirm, true);
      assert.equal(result503.in_bugs_md, true);
    });
  });

  describe("Priority 5: remaining kind=assert failures / API status or JSON mismatch", () => {
    it("classifies UI assertion mismatch with count > 0 as suspected_bug with needs_confirm=false", () => {
      const result = classifyFailure({
        status: "failed",
        failedStepNo: "S3",
        failedStepKind: "assert",
        diagnosticCountZero: false,
        errorMessage: "expect(locator).toHaveText('Approved') failed; received 'Pending'",
      });

      assert.equal(result.category, "suspected_bug");
      assert.equal(result.needs_confirm, false);
      assert.equal(result.in_bugs_md, true);
      assert.equal(result.label, "疑似缺陷");
    });

    it("classifies API non-5xx status mismatch or JSON field mismatch as suspected_bug with needs_confirm=false", () => {
      const statusMismatch = classifyFailure({
        status: "failed",
        failedStepNo: "S4",
        failedStepKind: "assert",
        apiStatus: 400,
        errorMessage: "expect(400).toBe(200)",
      });

      assert.equal(statusMismatch.category, "suspected_bug");
      assert.equal(statusMismatch.needs_confirm, false);
      assert.equal(statusMismatch.in_bugs_md, true);

      const jsonMismatch = classifyFailure({
        status: "failed",
        failedStepNo: "S5",
        failedStepKind: "assert",
        apiStatus: 200,
        errorMessage: "expect(received).toBe(expected) for json:$.data.status",
      });

      assert.equal(jsonMismatch.category, "suspected_bug");
      assert.equal(jsonMismatch.needs_confirm, false);
      assert.equal(jsonMismatch.in_bugs_md, true);
    });
  });

  describe("Priority 6: afterEach cleanup precedence & unclassified fallback", () => {
    it("preserves body failure classification and attaches after_each_warning when both body and afterEach fail", () => {
      const actionPlusAfterEach = classifyFailure({
        status: "failed",
        failedStepNo: "S2",
        failedStepKind: "action",
        errorMessage: "locator.click failed",
        bodyPassed: false,
        afterEachError: "DELETE /api/orders/123 returned 500",
      });

      assert.equal(actionPlusAfterEach.category, "locator_drift");
      assert.equal(actionPlusAfterEach.needs_confirm, false);
      assert.equal(actionPlusAfterEach.in_bugs_md, false);
      assert.equal(
        actionPlusAfterEach.after_each_warning,
        "afterEach cleanup failed: DELETE /api/orders/123 returned 500",
      );

      const assertPlusAfterEach = classifyFailure({
        status: "failed",
        failedStepNo: "S3",
        failedStepKind: "assert",
        diagnosticCountZero: true,
        errorMessage: "expect(locator).toBeVisible() failed",
        bodyPassed: false,
        afterEachError: "cleanup timeout",
      });

      assert.equal(assertPlusAfterEach.category, "suspected_bug");
      assert.equal(assertPlusAfterEach.needs_confirm, true);
      assert.equal(assertPlusAfterEach.in_bugs_md, true);
      assert.equal(assertPlusAfterEach.after_each_warning, "afterEach cleanup failed: cleanup timeout");
    });

    it("classifies bodyPassed=true with afterEachError as env_error with needs_confirm=false", () => {
      const result = classifyFailure({
        status: "failed",
        bodyPassed: true,
        afterEachError: "Failed to delete test record",
      });

      assert.equal(result.category, "env_error");
      assert.equal(result.needs_confirm, false);
      assert.equal(result.in_bugs_md, false);
      assert.equal(result.label, "环境问题");
      assert.equal(result.after_each_warning, "afterEach cleanup failed: Failed to delete test record");
      assert.match(result.reason, /Failed to delete test record/);
    });

    it("classifies unclassified failures as env_error with needs_confirm=true", () => {
      const result = classifyFailure({
        status: "failed",
        errorMessage: "Unknown failure outside tracked steps",
      });

      assert.equal(result.category, "env_error");
      assert.equal(result.needs_confirm, true);
      assert.equal(result.in_bugs_md, false);
      assert.equal(result.label, "环境问题·待确认");
    });
  });

  describe("isTimeoutFailure helper", () => {
    it("returns true for status='timedOut'", () => {
      assert.equal(isTimeoutFailure({ status: "timedOut" }), true);
    });

    it("returns true when errorMessage matches timeout patterns", () => {
      assert.equal(
        isTimeoutFailure({
          status: "failed",
          errorMessage: "locator.click: Timeout 30000ms exceeded.",
        }),
        true,
      );
      assert.equal(
        isTimeoutFailure({
          status: "failed",
          errorMessage: "page.goto: Navigation timed out after 15000ms",
        }),
        true,
      );
    });

    it("returns false for non-timeout failures and passed runs", () => {
      assert.equal(
        isTimeoutFailure({
          status: "failed",
          errorMessage: "expect(received).toBe(expected)",
        }),
        false,
      );
      assert.equal(isTimeoutFailure({ status: "passed" }), false);
    });
  });
});
