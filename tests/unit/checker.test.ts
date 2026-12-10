import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { stringify as stringifyYaml } from "yaml";
import { checkCase, checkProjectCases } from "../../src/core/checker.ts";
import { computeAssertHash } from "../../src/core/hash.ts";
import type { ApprovalJson, CaseYaml } from "../../src/core/schemas.ts";

function makeUiCaseYaml(overrides: Partial<CaseYaml> = {}): CaseYaml {
  return {
    schema_version: 1,
    id: "crm-order-list-001",
    title: "Order list filter by pending status",
    project: "crm",
    node: "crm.order_list",
    method: "crud",
    automation: "auto",
    requirement: "REQ-101",
    owner: "alice",
    priority: "P0",
    preconditions: ["Logged in"],
    steps: [
      { no: "S1", kind: "action", text: "Open order list page" },
      { no: "S2", kind: "action", text: "Select pending status filter" },
      { no: "S3", kind: "assert", text: "List shows pending orders" },
    ],
    expected: [{ step: "S3", matcher: "toHaveCount", value: 3 }],
    ...overrides,
  };
}

function makeApiCaseYaml(overrides: Partial<CaseYaml> = {}): CaseYaml {
  return {
    schema_version: 1,
    id: "crm-order-api-001",
    title: "Query order API returns code 0 and items",
    project: "crm",
    node: "crm.order_api",
    method: "crud",
    automation: "auto",
    requirement: "REQ-102",
    owner: "alice",
    priority: "P1",
    preconditions: [],
    steps: [
      { no: "S1", kind: "action", text: "Send GET /api/orders" },
      { no: "S2", kind: "assert", text: "Verify status and JSON payload" },
    ],
    expected: [
      { step: "S2", target: "status", matcher: "toBe", value: 200 },
      { step: "S2", target: "json:$.code", matcher: "toBe", value: 0 },
      { step: "S2", target: "json:$.data.total", matcher: "toBe", value: 3 },
    ],
    ...overrides,
  };
}

function makeManualCaseYaml(overrides: Partial<CaseYaml> = {}): CaseYaml {
  return {
    schema_version: 1,
    id: "crm-manual-001",
    title: "Manual visual layout review",
    project: "crm",
    node: "crm.order_list",
    method: "boundary",
    automation: "manual",
    requirement: "REQ-103",
    owner: "bob",
    priority: "P2",
    preconditions: ["Test data seeded"],
    steps: [
      { no: "S1", kind: "action", text: "Open order detail drawer" },
      { no: "S2", kind: "assert", text: "Verify printed layout alignment" },
    ],
    expected: [{ step: "S2", matcher: "toBeVisible" }],
    ...overrides,
  };
}

function makeValidUiSpec(): string {
  return `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("order list filter", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });

  await test.step("S2", async () => {
    const statusSelect = page.getByLabel("Status");
    await statusSelect.selectOption("pending");
  });

  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;
}

function makeValidApiSpec(): string {
  return `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("order api query", async ({ request }) => {
  const response = await test.step("S1", async () => {
    return await request.get("/api/orders?status=pending");
  });

  await test.step("S2", async () => {
    await assertStep("S2", response);
  });
});
`;
}

function makeApproval(caseYaml: CaseYaml, specSource: string, assertHashOverride?: string): ApprovalJson {
  return {
    schema_version: 1,
    case_id: caseYaml.id,
    project: caseYaml.project,
    assert_hash: assertHashOverride ?? computeAssertHash(caseYaml, specSource),
    approver: "reviewer",
    approved_at: "2026-12-10T10:00:00Z",
  };
}

const tempDirs: string[] = [];

function createTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "aitest-checker-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("checkCase - valid cases", () => {
  it("accepts a valid UI case with relative paths and direct assertStep locator", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = makeValidUiSpec();

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, true);
    assert.deepEqual(result.violations, []);
    assert.equal(result.caseId, caseYaml.id);
    assert.equal(result.assertHash, computeAssertHash(caseYaml, spec));
  });

  it("accepts a valid API case passing const response from action step and multiple expected entries", () => {
    const caseYaml = makeApiCaseYaml();
    const spec = makeValidApiSpec();

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, true);
    assert.deepEqual(result.violations, []);
    assert.equal(result.caseId, caseYaml.id);
    assert.equal(result.assertHash, computeAssertHash(caseYaml, spec));
  });

  it("allows mutable let declarations inside test.step and inside test.afterEach", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test.afterEach(async ({ request }) => {
  let retries = 0;
  retries += 1;
  if (retries > 0) {
    await request.delete("/api/orders/cleanup");
  }
});

test("order list filter", async ({ page }) => {
  await test.step("S1", async () => {
    let attempts = 0;
    attempts += 1;
    await page.goto("/orders");
  });

  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });

  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, true);
    assert.deepEqual(result.violations, []);
  });
});

describe("checkCase - step mapping and order", () => {
  it("rejects missing test.step in spec", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("missing S2", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(
      result.violations.some((v) => v.rule === "missing_step_in_spec" && v.stepNo === "S2"),
      `Expected missing_step_in_spec for S2, got: ${JSON.stringify(result.violations)}`,
    );
  });

  it("rejects unknown or duplicate test.step in spec", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("duplicate and unknown steps", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S1", async () => {
    await page.reload();
  });
  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });
  await test.step("S99", async () => {
    await page.waitForLoadState("networkidle");
  });
  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(result.violations.some((v) => v.rule === "duplicate_step_in_spec" && v.stepNo === "S1"));
    assert.ok(result.violations.some((v) => v.rule === "unknown_step_in_spec" && v.stepNo === "S99"));
  });

  it("rejects mismatched step order between YAML steps and test.step calls", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("out of order steps", async ({ page }) => {
  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(
      result.ok,
      false,
      "Expected checkCase to reject .spec.ts whose test.step order (S2, S1, S3) mismatches YAML steps (S1, S2, S3)",
    );
    assert.ok(result.violations.length > 0);
  });
});

describe("checkCase - assert step and expected constraints", () => {
  it("rejects kind: assert step without any matching expected entry in YAML", () => {
    const caseYaml = makeUiCaseYaml({ expected: [] });
    const spec = makeValidUiSpec();

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(
      result.violations.some((v) => v.rule === "missing_expected_for_assert" && v.stepNo === "S3"),
    );
  });

  it("rejects expected entry targeting kind: action or unknown step", () => {
    const caseYaml = makeUiCaseYaml({
      expected: [
        { step: "S1", matcher: "toBeVisible" },
        { step: "S3", matcher: "toHaveCount", value: 3 },
        { step: "S404", matcher: "toBe", value: 1 },
      ],
    });
    const spec = makeValidUiSpec();

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(
      result.violations.some((v) => v.rule === "expected_on_action_step" && v.stepNo === "S1"),
    );
    assert.ok(
      result.violations.some((v) => v.rule === "expected_unknown_step" && v.stepNo === "S404"),
    );
  });

  it("rejects kind: assert step with 0 assertStep() calls", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";

test("missing assertStep call", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });
  await test.step("S3", async () => {
    await page.locator(".order-row").waitFor();
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(
      result.violations.some((v) => v.rule === "missing_assert_step_call" && v.stepNo === "S3"),
    );
  });

  it("rejects kind: assert step with more than 1 assertStep() call", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("multiple assertStep calls", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });
  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
    await assertStep("S3", page.locator(".order-badge"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(
      result.violations.some((v) => v.rule === "multiple_assert_step_calls" && v.stepNo === "S3"),
    );
  });

  it("rejects assertStep() whose stepNo argument does not match enclosing test.step", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("mismatched assertStep stepNo", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });
  await test.step("S3", async () => {
    await assertStep("S2", page.locator(".order-row"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(
      result.violations.some((v) => v.rule === "assert_step_number_mismatch" && v.stepNo === "S3"),
    );
  });
});

describe("checkCase - outer mutable variables and forbidden expect/assertStep placement", () => {
  it("rejects let and var declarations outside test.step", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("outer let and var", async ({ page }) => {
  let sharedOrderId = "";
  var legacyFlag = false;

  await test.step("S1", async () => {
    sharedOrderId = "ORD-1";
    await page.goto("/orders");
  });
  await test.step("S2", async () => {
    legacyFlag = Boolean(sharedOrderId);
    if (legacyFlag) {
      await page.getByLabel("Status").selectOption("pending");
    }
  });
  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    const mutableViolations = result.violations.filter((v) => v.rule === "cross_step_mutable_var");
    assert.equal(mutableViolations.length, 2);
  });

  it("rejects expect and assertStep called inside kind: action or outside test.step", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { expect, test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("expect and assertStep misplaced", async ({ page }) => {
  await expect(page.locator(".header")).toBeVisible();
  await assertStep("S3", page.locator(".header"));

  await test.step("S1", async () => {
    await page.goto("/orders");
    await expect(page.locator(".order-row")).toBeVisible();
  });
  await test.step("S2", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    const expectViolations = result.violations.filter((v) => v.rule === "expect_outside_assert_step");
    const assertStepViolations = result.violations.filter(
      (v) => v.rule === "assert_step_outside_assert",
    );
    assert.equal(expectViolations.length, 2);
    assert.equal(assertStepViolations.length, 2);
  });
});

describe("checkCase - UI locator source, literals, URLs, and banned LLM SDKs", () => {
  it("rejects UI locator returned from kind: action and passed to assertStep", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("locator from action", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  const rows = await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
    return page.locator(".order-row");
  });
  await test.step("S3", async () => {
    await assertStep("S3", rows);
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(
      result.violations.some((v) => v.rule === "locator_from_action_step" && v.stepNo === "S2"),
    );
    assert.ok(
      result.violations.some((v) => v.rule === "locator_from_outside_or_action" && v.stepNo === "S3"),
    );
  });

  it("rejects UI locator declared outside test.step and passed to assertStep", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("locator declared outside", async ({ page }) => {
  const rows = page.getByTestId("order-row");
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });
  await test.step("S3", async () => {
    await assertStep("S3", rows);
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    assert.ok(
      result.violations.some((v) => v.rule === "locator_from_outside_or_action" && v.stepNo === "S3"),
    );
  });

  it("rejects literal assertion values in expect matchers and extra assertStep arguments", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import { expect, test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("literal assertion values", async ({ page }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });
  await test.step("S3", async () => {
    await expect(page.locator(".order-row")).toHaveCount(3);
    await expect(page.locator(".title")).toHaveText("Pending");
    await assertStep("S3", page.locator(".order-row"), "literal-arg");
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    const literalViolations = result.violations.filter((v) => v.rule === "literal_expected_in_script");
    assert.equal(literalViolations.length, 3);
  });

  it("rejects absolute http:// and https:// URLs in strings and template literals", () => {
    const caseYaml = makeApiCaseYaml();
    const spec = `
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("absolute urls", async ({ page, request }) => {
  const response = await test.step("S1", async () => {
    const env = "staging";
    await page.goto(\`https://\${env}.example.com/orders\`);
    return await request.get("http://127.0.0.1:8080/api/orders");
  });
  await test.step("S2", async () => {
    await assertStep("S2", response);
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    const urlViolations = result.violations.filter((v) => v.rule === "absolute_url_forbidden");
    assert.equal(urlViolations.length, 2);
  });

  it("rejects banned LLM SDK imports across openai, @ai-sdk/*, @anthropic-ai/sdk, and @google/genai", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = `
import OpenAI from "openai";
import { generateText } from "@ai-sdk/openai";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import { test } from "@playwright/test";
import { assertStep } from "../fixtures";

test("banned llm imports", async ({ page }) => {
  void OpenAI;
  void generateText;
  void Anthropic;
  void GoogleGenAI;

  await test.step("S1", async () => {
    await page.goto("/orders");
  });
  await test.step("S2", async () => {
    await page.getByLabel("Status").selectOption("pending");
  });
  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;

    const result = checkCase(caseYaml, spec);

    assert.equal(result.ok, false);
    const sdkViolations = result.violations.filter((v) => v.rule === "forbidden_llm_sdk");
    assert.equal(sdkViolations.length, 4);
    assert.ok(sdkViolations.some((v) => v.message.includes("openai")));
    assert.ok(sdkViolations.some((v) => v.message.includes("@ai-sdk/openai")));
    assert.ok(sdkViolations.some((v) => v.message.includes("@anthropic-ai/sdk")));
    assert.ok(sdkViolations.some((v) => v.message.includes("@google/genai")));
  });
});

describe("checkCase & checkProjectCases - approval hash and manual cases", () => {
  it("verifies approval hash when requireApproval is true", () => {
    const caseYaml = makeUiCaseYaml();
    const spec = makeValidUiSpec();

    const missingResult = checkCase(caseYaml, spec, {
      requireApproval: true,
      approval: null,
    });
    assert.equal(missingResult.ok, false);
    assert.ok(missingResult.violations.some((v) => v.rule === "missing_approval"));

    const validApproval = makeApproval(caseYaml, spec);
    const okResult = checkCase(caseYaml, spec, {
      requireApproval: true,
      approval: validApproval,
    });
    assert.equal(okResult.ok, true);
    assert.deepEqual(okResult.violations, []);

    const mismatchApproval = makeApproval(caseYaml, spec, "0".repeat(64));
    const mismatchResult = checkCase(caseYaml, spec, {
      requireApproval: true,
      approval: mismatchApproval,
    });
    assert.equal(mismatchResult.ok, false);
    assert.ok(mismatchResult.violations.some((v) => v.rule === "approval_hash_mismatch"));

    // Modifying an action step preserves assert_hash; modifying expected invalidates it
    const editedActionSpec = spec.replace(
      'selectOption("pending")',
      'selectOption("awaiting_review")',
    );
    const afterActionEdit = checkCase(caseYaml, editedActionSpec, {
      requireApproval: true,
      approval: validApproval,
    });
    assert.equal(afterActionEdit.ok, true);

    const editedExpectedYaml = makeUiCaseYaml({
      expected: [{ step: "S3", matcher: "toHaveCount", value: 5 }],
    });
    const afterExpectedEdit = checkCase(editedExpectedYaml, spec, {
      requireApproval: true,
      approval: validApproval,
    });
    assert.equal(afterExpectedEdit.ok, false);
    assert.ok(afterExpectedEdit.violations.some((v) => v.rule === "approval_hash_mismatch"));
  });

  it("skips automation: manual cases cleanly in checkProjectCases without requiring .spec.ts or approval", () => {
    const rootDir = createTempRoot();
    const casesDir = join(rootDir, "cases", "crm");
    const approvalsDir = join(rootDir, "approvals", "crm");
    mkdirSync(casesDir, { recursive: true });
    mkdirSync(approvalsDir, { recursive: true });

    const autoYaml = makeUiCaseYaml();
    const autoSpec = makeValidUiSpec();
    const autoApproval = makeApproval(autoYaml, autoSpec);

    const manualYaml = makeManualCaseYaml();

    writeFileSync(join(casesDir, `${autoYaml.id}.yaml`), stringifyYaml(autoYaml), "utf8");
    writeFileSync(join(casesDir, `${autoYaml.id}.spec.ts`), autoSpec, "utf8");
    writeFileSync(
      join(approvalsDir, `${autoYaml.id}.json`),
      JSON.stringify(autoApproval, null, 2),
      "utf8",
    );

    // Intentionally write only YAML for manual case (no .spec.ts and no approval JSON)
    writeFileSync(join(casesDir, `${manualYaml.id}.yaml`), stringifyYaml(manualYaml), "utf8");

    const results = checkProjectCases(rootDir, { project: "crm", requireApproval: true });

    assert.equal(results.length, 2);

    const manualResult = results.find((r) => r.caseId === manualYaml.id);
    assert.ok(manualResult, "Expected manual case result to be returned");
    assert.equal(manualResult.ok, true);
    assert.deepEqual(manualResult.violations, []);
    assert.equal(manualResult.assertHash, undefined);

    const autoResult = results.find((r) => r.caseId === autoYaml.id);
    assert.ok(autoResult, "Expected auto case result to be returned");
    assert.equal(autoResult.ok, true);
    assert.deepEqual(autoResult.violations, []);
    assert.equal(autoResult.assertHash, autoApproval.assert_hash);
  });
});
