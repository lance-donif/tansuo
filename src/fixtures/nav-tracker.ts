import type { Frame, Page, Request, TestInfo } from "@playwright/test";

export interface NavFailedRequest {
  url: string;
  method: string;
  resourceType: string;
  errorText: string;
  isMainFrameDocument: boolean;
  timestamp: string;
}

export interface NavTrackerHandle {
  flush(): Promise<void>;
  getNavigations(): string[];
  getFailedRequests(): NavFailedRequest[];
  dispose(): void;
}

function tryGetOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Attaches main-frame navigation tracking and same-origin failed-request monitoring
 * (excluding `net::ERR_ABORTED` and third-party external URLs) to a Playwright `Page`.
 */
export function attachNavTracker(
  page: Page,
  expectedBaseUrl: string,
  testInfo: TestInfo,
): NavTrackerHandle {
  const expectedOrigin = expectedBaseUrl ? tryGetOrigin(expectedBaseUrl) : null;
  const navigations: string[] = [];
  const failedRequests: NavFailedRequest[] = [];
  let flushed = false;
  let disposed = false;

  const initialUrl = page.url();
  if (initialUrl && initialUrl !== "about:blank") {
    navigations.push(initialUrl);
  }

  const onFrameNavigated = (frame: Frame): void => {
    if (frame !== page.mainFrame()) {
      return;
    }
    const url = frame.url();
    if (!url || url === "about:blank") {
      return;
    }
    if (navigations[navigations.length - 1] !== url) {
      navigations.push(url);
    }
  };

  const onRequestFailed = (request: Request): void => {
    const errorText = request.failure()?.errorText ?? "";
    if (!errorText || errorText === "net::ERR_ABORTED" || errorText.includes("ERR_ABORTED")) {
      return;
    }

    const reqUrl = request.url();
    const reqOrigin = tryGetOrigin(reqUrl);
    if (expectedOrigin && reqOrigin && reqOrigin !== expectedOrigin) {
      return;
    }
    if (!expectedOrigin && !request.isNavigationRequest()) {
      return;
    }

    let isMainFrameDocument = false;
    try {
      isMainFrameDocument = request.isNavigationRequest() && request.frame() === page.mainFrame();
    } catch {
      isMainFrameDocument = false;
    }

    failedRequests.push({
      url: reqUrl,
      method: request.method(),
      resourceType: request.resourceType(),
      errorText,
      isMainFrameDocument,
      timestamp: new Date().toISOString(),
    });
  };

  page.on("framenavigated", onFrameNavigated);
  page.on("requestfailed", onRequestFailed);

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    page.off("framenavigated", onFrameNavigated);
    page.off("requestfailed", onRequestFailed);
  };

  const flush = async (): Promise<void> => {
    dispose();
    if (flushed) {
      return;
    }
    flushed = true;

    await testInfo.attach("aitest-navigations", {
      body: Buffer.from(JSON.stringify(navigations), "utf8"),
      contentType: "application/json",
    });

    if (failedRequests.length > 0) {
      await testInfo.attach("aitest-nav-failures", {
        body: Buffer.from(JSON.stringify(failedRequests), "utf8"),
        contentType: "application/json",
      });
    }
  };

  return {
    flush,
    getNavigations: () => [...navigations],
    getFailedRequests: () => failedRequests.map((entry) => ({ ...entry })),
    dispose,
  };
}
