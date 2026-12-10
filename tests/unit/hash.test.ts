import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeAssertHash,
  computeContentHash,
  extractAssertStepBlocks,
  normalizeScript,
} from "../../src/core/hash.ts";
import type { CaseYaml } from "../../src/core/schemas.ts";

function makeBaseCase(overrides: Partial<CaseYaml> = {}): CaseYaml {
  return {
    schema_version: 1,
    id: "crm-order-list-001",
    title: "订单列表按状态筛选",
    project: "crm",
    node: "crm.order_list",
    method: "crud",
    automation: "auto",
    requirement: "REQ-101",
    owner: "zhangsan",
    priority: "P1",
    account_role: "normal",
    preconditions: ["已登录", "存在 3 条待审核订单"],
    steps: [
      { no: "S1", kind: "action", text: "打开订单列表" },
      { no: "S2", kind: "action", text: "筛选待审核订单" },
      { no: "S3", kind: "assert", text: "列表展示 3 条待审核订单" },
    ],
    expected: [
      { step: "S3", matcher: "toHaveCount", value: 3 },
    ],
    ...overrides,
  };
}

const BASE_SPEC = `
import { test } from "../../src/fixtures/index.ts";

test("order list filter", async ({ page, assertStep }) => {
  await test.step("S1", async () => {
    await page.goto("/orders");
  });

  await test.step("S2", async () => {
    await page.getByLabel("状态").selectOption("pending");
  });

  await test.step("S3", async () => {
    await assertStep("S3", page.locator(".order-row"));
  });
});
`;

describe("core/hash", () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "aitest-hash-test-"));
  });

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  describe("normalizeScript", () => {
    it("strips single-line and multi-line comments and normalizes whitespace", () => {
      const messy = `
        // leading comment
        const  a   =   1 ; /* inline
        multiline comment */
        const\tb\t=\n\t2; // trailing comment
      `;
      const clean = `const a = 1 ; const b = 2;`;

      assert.equal(normalizeScript(messy), clean);
      assert.equal(normalizeScript("   \n\t  // only comment\n /* block */  "), "");
    });

    it("preserves comment-like syntax inside string and template literals", () => {
      const a = `const s1 = "keep // this and /* that */"; const s2 = 'keep /* also */'; const s3 = \`tpl // keep\`;`;
      const b = `
        // outer comment
        const   s1 = "keep // this and /* that */";
        const s2 = 'keep /* also */';
        /* outer block */
        const s3 = \`tpl // keep\`;
      `;

      assert.equal(normalizeScript(a), normalizeScript(b));
      assert.match(normalizeScript(a), /"keep \/\/ this and \/\* that \*\/"/);
      assert.match(normalizeScript(a), /'keep \/\* also \*\/'/);
      assert.match(normalizeScript(a), /`tpl \/\/ keep`/);
    });
  });

  describe("extractAssertStepBlocks", () => {
    it("extracts only kind: assert test.step blocks in caseYaml.steps order and normalizes them", () => {
      const caseYaml = makeBaseCase({
        steps: [
          { no: "S1", kind: "action", text: "打开页面" },
          { no: "S4", kind: "assert", text: "后置断言先写在 YAML" },
          { no: "S2", kind: "action", text: "操作" },
          { no: "S3", kind: "assert", text: "主断言" },
        ],
      });

      const spec = `
        test("multi assert", async ({ page, assertStep }) => {
          await test.step("S1", async () => {
            await page.goto("/orders");
          });
          await test.step("S3", async () => {
            // comment inside S3
            await assertStep("S3", page.locator(".row"));
          });
          await test.step(\`S4\`, async () => {
            await assertStep("S4", page.locator(".badge"));
          });
          await helper.step("S3", async () => {});
        });
      `;

      const blocks = extractAssertStepBlocks(spec, caseYaml);
      assert.equal(blocks.length, 2);
      assert.equal(blocks[0]?.stepNo, "S4");
      assert.equal(
        blocks[0]?.code,
        'test.step(`S4`, async () => { await assertStep("S4", page.locator(".badge")); })',
      );
      assert.equal(blocks[1]?.stepNo, "S3");
      assert.equal(
        blocks[1]?.code,
        'test.step("S3", async () => { await assertStep("S3", page.locator(".row")); })',
      );
    });

    it("returns an empty array when caseYaml has no assert steps", () => {
      const caseYaml = makeBaseCase({
        steps: [{ no: "S1", kind: "action", text: "仅操作" }],
        expected: [],
      });

      assert.deepEqual(extractAssertStepBlocks(BASE_SPEC, caseYaml), []);
    });
  });

  describe("computeAssertHash", () => {
    it("stays identical across comments, whitespace, action code changes, step text, and metadata changes", () => {
      const baseCase = makeBaseCase();
      const baseHash = computeAssertHash(baseCase, BASE_SPEC);
      assert.match(baseHash, /^[0-9a-f]{64}$/);

      const formattedAndActionChangedSpec = `
        import { test } from "../../src/fixtures/index.ts";

        test("order list filter", async ({ page, assertStep }) => {
          // rewritten action S1
          await test.step("S1", async () => {
            await page.goto("/orders?tab=all");
            await page.waitForLoadState("networkidle");
          });

          await test.step("S2", async () => {
            /* changed locator in action step */
            await page.getByTestId("status-select").click();
            await page.getByRole("option", { name: "待审核" }).click();
          });

          await   test.step("S3",   async () => {
            // comment added inside assert block
            /* multiline comment
               inside assert block */
            await   assertStep("S3",   page.locator(".order-row"));
          });
        });
      `;

      const metadataAndStepTextChangedCase = makeBaseCase({
        id: "crm-order-list-999",
        title: "修改后的标题",
        owner: "lisi",
        requirement: "REQ-999",
        priority: "P0",
        preconditions: ["不同的前置条件"],
        steps: [
          { no: "S1", kind: "action", text: "修改后的动作描述" },
          { no: "S2", kind: "action", text: "另一段动作描述" },
          { no: "S3", kind: "assert", text: "修改后的断言描述" },
        ],
      });

      assert.equal(computeAssertHash(baseCase, formattedAndActionChangedSpec), baseHash);
      assert.equal(computeAssertHash(metadataAndStepTextChangedCase, BASE_SPEC), baseHash);
    });

    it("canonicalizes object key order in expected.value", () => {
      const caseA = makeBaseCase({
        expected: [
          { step: "S3", target: "json:$.meta", matcher: "toEqual", value: { b: 2, a: { y: 1, x: 0 } } },
        ],
      });
      const caseB = makeBaseCase({
        expected: [
          { step: "S3", target: "json:$.meta", matcher: "toEqual", value: { a: { x: 0, y: 1 }, b: 2 } },
        ],
      });

      assert.equal(computeAssertHash(caseA, BASE_SPEC), computeAssertHash(caseB, BASE_SPEC));
    });

    it("changes when expected changes", () => {
      const baseCase = makeBaseCase();
      const baseHash = computeAssertHash(baseCase, BASE_SPEC);

      const changedValue = makeBaseCase({
        expected: [{ step: "S3", matcher: "toHaveCount", value: 5 }],
      });
      const changedMatcher = makeBaseCase({
        expected: [{ step: "S3", matcher: "toBeVisible", value: 3 }],
      });
      const changedTarget = makeBaseCase({
        expected: [{ step: "S3", target: "json:$.total", matcher: "toHaveCount", value: 3 }],
      });

      assert.notEqual(computeAssertHash(changedValue, BASE_SPEC), baseHash);
      assert.notEqual(computeAssertHash(changedMatcher, BASE_SPEC), baseHash);
      assert.notEqual(computeAssertHash(changedTarget, BASE_SPEC), baseHash);
    });

    it("changes when kind: assert test.step code changes", () => {
      const baseCase = makeBaseCase();
      const baseHash = computeAssertHash(baseCase, BASE_SPEC);

      const changedAssertSpec = BASE_SPEC.replace(
        'page.locator(".order-row")',
        'page.locator(".order-item")',
      );

      assert.notEqual(computeAssertHash(baseCase, changedAssertSpec), baseHash);
    });

    it("changes when steps[].no or steps[].kind changes", () => {
      const baseCase = makeBaseCase();
      const baseHash = computeAssertHash(baseCase, BASE_SPEC);

      const renamedStepNo = makeBaseCase({
        steps: [
          { no: "S1", kind: "action", text: "打开订单列表" },
          { no: "S2", kind: "action", text: "筛选待审核订单" },
          { no: "S4", kind: "assert", text: "列表展示 3 条待审核订单" },
        ],
      });
      const changedStepKind = makeBaseCase({
        steps: [
          { no: "S1", kind: "action", text: "打开订单列表" },
          { no: "S2", kind: "assert", text: "筛选待审核订单" },
          { no: "S3", kind: "assert", text: "列表展示 3 条待审核订单" },
        ],
      });

      assert.notEqual(computeAssertHash(renamedStepNo, BASE_SPEC), baseHash);
      assert.notEqual(computeAssertHash(changedStepKind, BASE_SPEC), baseHash);
    });
  });

  describe("computeContentHash", () => {
    const snippets = {
      login: `
        // login helper
        export async function login(page) {
          await page.goto("/login");
        }
      `,
      seedOrder: `export async function seedOrder() { return 1; }`,
    };

    it("ignores id, owner, title, requirement, priority, and status metadata", () => {
      const baseCase = makeBaseCase();
      const baseHash = computeContentHash(baseCase, BASE_SPEC, snippets);
      assert.match(baseHash, /^[0-9a-f]{64}$/);

      const differentMeta = makeBaseCase({
        id: "crm-order-list-777",
        owner: "wangwu",
        title: "完全不同的标题",
        requirement: "REQ-777",
        priority: "P2",
        status: "archived",
      });

      assert.equal(computeContentHash(differentMeta, BASE_SPEC, snippets), baseHash);
    });

    it("ignores comments/whitespace in spec and snippets and normalizes snippet container order", () => {
      const baseCase = makeBaseCase();
      const hashFromRecord = computeContentHash(baseCase, BASE_SPEC, snippets);

      const formattedSpec = `
        // top comment
        import { test } from "../../src/fixtures/index.ts";
        test("order list filter", async ({ page, assertStep }) => {
          await test.step("S1", async () => { await page.goto("/orders"); });
          await test.step("S2", async () => { await page.getByLabel("状态").selectOption("pending"); });
          await test.step("S3", async () => { await assertStep("S3", page.locator(".order-row")); });
        });
      `;

      const mapSnippets = new Map<string, string>([
        ["seedOrder", `/* formatted */ export async function seedOrder() {   return 1; }`],
        ["login", `export async function login(page) { await page.goto("/login"); }`],
      ]);

      const arraySnippets = [
        { name: "seedOrder", content: "export async function seedOrder() { return 1; }" },
        { name: "login", content: 'export async function login(page) { await page.goto("/login"); }' },
      ];

      assert.equal(computeContentHash(baseCase, formattedSpec, mapSnippets), hashFromRecord);
      assert.equal(computeContentHash(baseCase, BASE_SPEC, arraySnippets), hashFromRecord);
    });

    it("changes when steps, expected, preconditions, spec script, or transitive snippets change", () => {
      const baseCase = makeBaseCase();
      const baseHash = computeContentHash(baseCase, BASE_SPEC, snippets);

      const changedSteps = makeBaseCase({
        steps: [
          { no: "S1", kind: "action", text: "打开订单管理列表" },
          { no: "S2", kind: "action", text: "筛选待审核订单" },
          { no: "S3", kind: "assert", text: "列表展示 3 条待审核订单" },
        ],
      });
      const changedExpected = makeBaseCase({
        expected: [{ step: "S3", matcher: "toHaveCount", value: 4 }],
      });
      const changedPreconditions = makeBaseCase({
        preconditions: ["已登录", "存在 4 条待审核订单"],
      });
      const changedActionScript = BASE_SPEC.replace("/orders", "/orders/v2");
      const changedSnippetContent = {
        ...snippets,
        login: `export async function login(page) { await page.goto("/sso-login"); }`,
      };
      const addedSnippet = {
        ...snippets,
        extra: `export const x = 1;`,
      };

      assert.notEqual(computeContentHash(changedSteps, BASE_SPEC, snippets), baseHash);
      assert.notEqual(computeContentHash(changedExpected, BASE_SPEC, snippets), baseHash);
      assert.notEqual(computeContentHash(changedPreconditions, BASE_SPEC, snippets), baseHash);
      assert.notEqual(computeContentHash(baseCase, changedActionScript, snippets), baseHash);
      assert.notEqual(computeContentHash(baseCase, BASE_SPEC, changedSnippetContent), baseHash);
      assert.notEqual(computeContentHash(baseCase, BASE_SPEC, addedSnippet), baseHash);
    });
  });
});
