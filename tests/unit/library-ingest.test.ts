import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import AdmZip from "adm-zip";
import { computeAssertHash } from "../../src/core/hash.ts";
import {
  ingestPackage,
  loadActiveLibraryCases,
  type LibraryProjectMeta,
  type TrialRunCaseOutcome,
} from "../../src/core/library.ts";
import { packCases, unpackPackage } from "../../src/core/packager.ts";
import type { ApprovalJson, CasePriority, CaseYaml, GovernanceYaml } from "../../src/core/schemas.ts";
import { readJson, readYamlWithFallback, writeJsonAtomic, writeYamlAtomicWithBak } from "../../src/core/yaml-io.ts";

const PROJECT = "crm";
const PW_VERSION = "1.65.2";

interface WorkspaceFixture {
  rootDir: string;
  libraryDir: string;
  resultsDir: string;
  sharedDir: string;
  governanceDir: string;
  processingDir: string;
  workspaceSeq: number;
}

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createFixture(): WorkspaceFixture {
  const rootDir = mkdtempSync(join(tmpdir(), "aitest-lib-ingest-"));
  tempRoots.push(rootDir);
  const sharedDir = join(rootDir, "shared");
  return {
    rootDir,
    libraryDir: join(sharedDir, "library"),
    resultsDir: join(sharedDir, "results"),
    sharedDir,
    governanceDir: join(sharedDir, "meta", "governance"),
    processingDir: join(sharedDir, "processing"),
    workspaceSeq: 0,
  };
}

interface BuildCaseOptions {
  id: string;
  owner: string;
  approver?: string;
  node?: string;
  title?: string;
  priority?: CasePriority;
  requirement?: string;
  commentSuffix?: string;
  specTestName?: string;
  snippets?: Record<string, string>;
  useHelperSnippet?: boolean;
}

function makeCaseYaml(opts: BuildCaseOptions): CaseYaml {
  return {
    schema_version: 1,
    id: opts.id,
    title: opts.title ?? `Title for ${opts.id}`,
    project: PROJECT,
    node: opts.node ?? "crm.users",
    method: "crud",
    automation: "auto",
    requirement: opts.requirement ?? "REQ-001",
    owner: opts.owner,
    priority: opts.priority ?? "P1",
    preconditions: ["Logged in as admin"],
    steps: [
      { no: "1", kind: "action", text: "Navigate to users list" },
      { no: "2", kind: "assert", text: "Verify page heading is visible" },
    ],
    expected: [
      { step: "2", target: "heading", matcher: "toBeVisible", value: true },
    ],
  };
}

function makeCaseSpec(opts: BuildCaseOptions): string {
  const helperImport = opts.useHelperSnippet
    ? `import { openUsersPage } from "#snippets/users-nav";\n`
    : "";
  const helperCall = opts.useHelperSnippet
    ? `await openUsersPage(page);`
    : `await page.goto("/users");`;
  const comment = opts.commentSuffix ? `// ${opts.commentSuffix}\n` : "";
  const testName = opts.specTestName ?? "users list flow";

  return `${helperImport}import { test, assertStep } from "@playwright/test";

${comment}test("${testName}", async ({ page }) => {
  await test.step("1", async () => {
    ${helperCall}
  });
  await test.step("2", async () => {
    await assertStep("2", page.locator("h1"));
  });
});
`;
}

function buildAndPackCases(
  fixture: WorkspaceFixture,
  opts: {
    submitter: string;
    packageName?: string;
    playwrightVersion?: string;
    cases: BuildCaseOptions[];
    kbDeltaFiles?: {
      glossary?: Record<string, string>;
      snippets?: Record<string, string>;
    };
  },
): { zipPath: string; packageName: string } {
  fixture.workspaceSeq += 1;
  const localDir = join(fixture.rootDir, `local-${fixture.workspaceSeq}`);
  const casesDir = join(localDir, "cases", PROJECT);
  const approvalsDir = join(localDir, "approvals", PROJECT);
  const kbDir = join(localDir, "kb");
  const snippetsDir = join(kbDir, PROJECT, "snippets");
  const outDir = join(localDir, "out");
  mkdirSync(casesDir, { recursive: true });
  mkdirSync(approvalsDir, { recursive: true });
  mkdirSync(snippetsDir, { recursive: true });

  for (const c of opts.cases) {
    const yamlObj = makeCaseYaml(c);
    const specSource = makeCaseSpec(c);
    writeYamlAtomicWithBak(join(casesDir, `${c.id}.yaml`), yamlObj);
    writeFileSync(join(casesDir, `${c.id}.spec.ts`), specSource, "utf8");

    const approval: ApprovalJson = {
      schema_version: 1,
      case_id: c.id,
      project: PROJECT,
      assert_hash: computeAssertHash(yamlObj, specSource),
      approver: c.approver ?? "lead-approver",
      approved_at: "2026-12-10T00:00:00.000Z",
    };
    writeJsonAtomic(join(approvalsDir, `${c.id}.json`), approval);

    if (c.snippets) {
      for (const [fileName, content] of Object.entries(c.snippets)) {
        writeFileSync(join(snippetsDir, fileName), content, "utf8");
      }
    }
  }

  let kbDeltaDir: string | undefined;
  if (opts.kbDeltaFiles) {
    kbDeltaDir = join(localDir, "kb_delta");
    if (opts.kbDeltaFiles.glossary) {
      mkdirSync(join(kbDeltaDir, "glossary"), { recursive: true });
      for (const [name, content] of Object.entries(opts.kbDeltaFiles.glossary)) {
        writeFileSync(join(kbDeltaDir, "glossary", name), content, "utf8");
      }
    }
    if (opts.kbDeltaFiles.snippets) {
      mkdirSync(join(kbDeltaDir, "snippets"), { recursive: true });
      for (const [name, content] of Object.entries(opts.kbDeltaFiles.snippets)) {
        writeFileSync(join(kbDeltaDir, "snippets", name), content, "utf8");
      }
    }
  }

  const packed = packCases({
    rootDir: localDir,
    casesDir,
    approvalsDir,
    kbDir,
    snippetsDir,
    project: PROJECT,
    submitter: opts.submitter,
    outDir,
    kbDeltaDir,
    playwrightVersion: opts.playwrightVersion ?? PW_VERSION,
  });

  if (opts.packageName) {
    const renamedZipPath = join(outDir, `${opts.packageName}.zip`);
    const zip = new AdmZip(packed.zipPath);
    zip.writeZip(renamedZipPath);
    rmSync(packed.zipPath, { force: true });
    return { zipPath: renamedZipPath, packageName: opts.packageName };
  }

  return {
    zipPath: packed.zipPath,
    packageName: basename(packed.zipPath).replace(/\.zip$/i, ""),
  };
}

function readMeta(fixture: WorkspaceFixture): LibraryProjectMeta {
  return readJson<LibraryProjectMeta>(join(fixture.libraryDir, PROJECT, "_meta.json"));
}

function writeGovernance(
  fixture: WorkspaceFixture,
  entries: GovernanceYaml["entries"],
): void {
  const gov: GovernanceYaml = {
    schema_version: 1,
    project: PROJECT,
    entries,
  };
  writeYamlAtomicWithBak(join(fixture.governanceDir, `${PROJECT}.yaml`), gov);
}

describe("library ingest 4-step admission gate", () => {
  describe("Step 1: Playwright version & approval whitelist", () => {
    it("rejects version_unsupported on major.minor mismatch and admits matching major.minor with different patch", async () => {
      const fixture = createFixture();
      const mismatchPkg = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_ver_mismatch",
        playwrightVersion: "1.64.2",
        cases: [{ id: "case-ver-1", owner: "alice" }],
      });

      let trialCalled = false;
      const mismatchReceipt = await ingestPackage(mismatchPkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: () => {
          trialCalled = true;
          return [];
        },
      });

      assert.equal(trialCalled, false);
      assert.equal(mismatchReceipt.status, "rejected");
      assert.equal(mismatchReceipt.cases.length, 1);
      assert.equal(mismatchReceipt.cases[0]?.case_id, "case-ver-1");
      assert.equal(mismatchReceipt.cases[0]?.status, "version_unsupported");
      assert.equal(mismatchReceipt.cases[0]?.result, "skipped");
      assert.equal(loadActiveLibraryCases(fixture.libraryDir).length, 0);

      // Same major.minor (1.65.0 vs 1.65.2) should pass Step 1 and reach trial run
      const patchPkg = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_ver_patch",
        playwrightVersion: "1.65.0",
        cases: [{ id: "case-ver-2", owner: "alice" }],
      });

      const patchReceipt = await ingestPackage(patchPkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) =>
          ctx.caseIds.map((id): TrialRunCaseOutcome => ({ case_id: id, result: "passed" })),
      });

      assert.equal(patchReceipt.status, "accepted");
      assert.equal(patchReceipt.cases[0]?.status, "executed");
      assert.equal(loadActiveLibraryCases(fixture.libraryDir).length, 1);
    });

    it("rejects approval_invalid for missing approval, tampered spec/bad approval, and unapproved approver", async () => {
      const fixture = createFixture();
      const packed = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_bad_approvals",
        cases: [
          { id: "case-missing-app", owner: "alice", approver: "lead-approver" },
          { id: "case-tampered-spec", owner: "alice", approver: "lead-approver" },
          { id: "case-malformed-app", owner: "alice", approver: "lead-approver" },
          { id: "case-unapproved", owner: "alice", approver: "rogue-approver" },
        ],
      });

      // Mutate zip entries to exercise missing approval, tampered assert block, and malformed approval JSON
      const zip = new AdmZip(packed.zipPath);
      zip.deleteFile(`approvals/${PROJECT}/case-missing-app.json`);

      const tamperedSpecEntry = zip.getEntry(`cases/${PROJECT}/case-tampered-spec.spec.ts`);
      assert.ok(tamperedSpecEntry);
      const tamperedSpec = tamperedSpecEntry
        .getData()
        .toString("utf8")
        .replace('page.locator("h1")', 'page.locator("h2")');
      zip.updateFile(tamperedSpecEntry.entryName, Buffer.from(tamperedSpec, "utf8"));

      zip.updateFile(
        `approvals/${PROJECT}/case-malformed-app.json`,
        Buffer.from("{ invalid json", "utf8"),
      );
      zip.writeZip(packed.zipPath);

      let trialCalled = false;
      const receipt = await ingestPackage(packed.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: () => {
          trialCalled = true;
          return [];
        },
      });

      assert.equal(trialCalled, false);
      assert.equal(receipt.status, "rejected");
      assert.equal(receipt.cases.length, 4);

      const byId = new Map(receipt.cases.map((c) => [c.case_id, c]));
      for (const id of [
        "case-missing-app",
        "case-tampered-spec",
        "case-malformed-app",
        "case-unapproved",
      ]) {
        const item = byId.get(id);
        assert.ok(item, `Missing receipt item for ${id}`);
        assert.equal(item.status, "approval_invalid");
        assert.equal(item.result, "skipped");
      }
      assert.equal(loadActiveLibraryCases(fixture.libraryDir).length, 0);
    });
  });

  describe("Step 2: ID conflict, governance owner transfer & archived blocking", () => {
    it("rejects id_conflict for non-owner/non-co-owner, supports governance owner transfer, and blocks archived cases", async () => {
      const fixture = createFixture();

      // Alice seeds case-gov-1
      const seedPkg = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_seed_alice",
        cases: [{ id: "case-gov-1", owner: "alice", title: "Original title" }],
      });
      const seedReceipt = await ingestPackage(seedPkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) => ctx.caseIds.map((id) => ({ case_id: id, result: "passed" })),
      });
      assert.equal(seedReceipt.status, "accepted");

      // Bob (neither owner nor co-owner) submits same case_id -> id_conflict
      const bobConflictPkg = buildAndPackCases(fixture, {
        submitter: "bob",
        packageName: "pkg_bob_conflict",
        cases: [{ id: "case-gov-1", owner: "bob", title: "Hijacked title" }],
      });
      const conflictReceipt = await ingestPackage(bobConflictPkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: () => {
          throw new Error("Trial run must not execute on id_conflict");
        },
      });
      assert.equal(conflictReceipt.status, "rejected");
      assert.equal(conflictReceipt.cases[0]?.status, "id_conflict");
      assert.equal(conflictReceipt.cases[0]?.result, "skipped");
      assert.equal(
        loadActiveLibraryCases(fixture.libraryDir)[0]?.yaml.title,
        "Original title",
      );

      // Unapproved governance entry must be ignored
      writeGovernance(fixture, [
        {
          case_id: "case-gov-1",
          owner: "bob",
          approved_by: "untrusted-user",
        },
      ]);
      const stillConflictReceipt = await ingestPackage(bobConflictPkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: () => [],
      });
      assert.equal(stillConflictReceipt.cases[0]?.status, "id_conflict");

      // Approved governance transfer to bob allows bob to update
      writeGovernance(fixture, [
        {
          case_id: "case-gov-1",
          owner: "bob",
          approved_by: "lead-approver",
        },
      ]);
      const bobUpdatePkg = buildAndPackCases(fixture, {
        submitter: "bob",
        packageName: "pkg_bob_transferred",
        cases: [{ id: "case-gov-1", owner: "bob", title: "Transferred title" }],
      });
      const transferredReceipt = await ingestPackage(bobUpdatePkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) => ctx.caseIds.map((id) => ({ case_id: id, result: "passed" })),
      });
      assert.equal(transferredReceipt.status, "accepted");
      assert.equal(transferredReceipt.cases[0]?.status, "executed");
      assert.equal(readMeta(fixture).cases["case-gov-1"]?.owner, "bob");
      assert.equal(
        loadActiveLibraryCases(fixture.libraryDir)[0]?.yaml.title,
        "Transferred title",
      );

      // Governance archives case-gov-1 -> even owner bob is blocked with status: archived
      writeGovernance(fixture, [
        {
          case_id: "case-gov-1",
          owner: "bob",
          status: "archived",
          approved_by: "lead-approver",
        },
      ]);
      const archivedPkg = buildAndPackCases(fixture, {
        submitter: "bob",
        packageName: "pkg_bob_archived",
        cases: [{ id: "case-gov-1", owner: "bob", title: "Should be blocked" }],
      });
      const archivedReceipt = await ingestPackage(archivedPkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: () => {
          throw new Error("Trial run must not execute on archived case");
        },
      });
      assert.equal(archivedReceipt.status, "rejected");
      assert.equal(archivedReceipt.cases[0]?.status, "archived");
      assert.equal(archivedReceipt.cases[0]?.result, "skipped");
      assert.equal(loadActiveLibraryCases(fixture.libraryDir).length, 0);
    });

    it("preserves original owner in _meta.json and stored YAML when a co_owner overwrites the case", async () => {
      const fixture = createFixture();

      // Alice owns canonical case-co-1
      const pkgAlice = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_co_seed",
        cases: [{ id: "case-co-1", owner: "alice", title: "Alice initial" }],
      });
      await ingestPackage(pkgAlice.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) => ctx.caseIds.map((id) => ({ case_id: id, result: "passed" })),
      });

      // Bob submits duplicate content with another ID -> bob becomes co_owner of case-co-1
      const pkgBobDup = buildAndPackCases(fixture, {
        submitter: "bob",
        packageName: "pkg_co_dup",
        cases: [{ id: "case-co-dup", owner: "bob", title: "Bob dup" }],
      });
      const dupReceipt = await ingestPackage(pkgBobDup.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: () => [],
      });
      assert.equal(dupReceipt.cases[0]?.status, "duplicate");
      assert.deepEqual(readMeta(fixture).cases["case-co-1"]?.co_owners, ["bob"]);

      // Bob (now co_owner) submits an update to case-co-1 claiming owner: "bob"
      const pkgBobUpdate = buildAndPackCases(fixture, {
        submitter: "bob",
        packageName: "pkg_co_overwrite",
        cases: [
          {
            id: "case-co-1",
            owner: "bob",
            title: "Bob updated title",
            priority: "P0",
          },
        ],
      });
      const updateReceipt = await ingestPackage(pkgBobUpdate.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) => ctx.caseIds.map((id) => ({ case_id: id, result: "passed" })),
      });

      assert.equal(updateReceipt.status, "accepted");
      assert.equal(updateReceipt.cases[0]?.status, "executed");

      const metaEntry = readMeta(fixture).cases["case-co-1"];
      assert.equal(metaEntry?.owner, "alice");
      assert.deepEqual(metaEntry?.co_owners, ["bob"]);

      const storedYaml = readYamlWithFallback<CaseYaml>(
        join(fixture.libraryDir, PROJECT, "case-co-1", "case-co-1.yaml"),
      );
      assert.equal(storedYaml.owner, "alice");
      assert.equal(storedYaml.title, "Bob updated title");
      assert.equal(storedYaml.priority, "P0");
    });
  });

  describe("Step 3: Content deduplication", () => {
    it("marks different case_id in same (project, node) with matching content as duplicate and adds submitter to co_owners, while same case_id title/priority update is not flagged duplicate", async () => {
      const fixture = createFixture();

      // 1. Alice submits canonical case
      const pkg1 = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_dedup_1",
        cases: [
          {
            id: "case-canon",
            owner: "alice",
            node: "crm.users",
            title: "Canonical title",
            priority: "P1",
            requirement: "REQ-1",
            commentSuffix: "initial comment",
          },
        ],
      });
      await ingestPackage(pkg1.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) => ctx.caseIds.map((id) => ({ case_id: id, result: "passed" })),
      });

      // 2. Bob submits OTHER case_id on same (project, node) with different title/priority/requirement/comments
      const pkg2 = buildAndPackCases(fixture, {
        submitter: "bob",
        packageName: "pkg_dedup_2",
        cases: [
          {
            id: "case-other-id",
            owner: "bob",
            node: "crm.users",
            title: "Completely different title",
            priority: "P0",
            requirement: "REQ-999",
            commentSuffix: "different comment should be normalized away",
          },
        ],
      });

      let pkg2TrialCalled = false;
      const receipt2 = await ingestPackage(pkg2.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: () => {
          pkg2TrialCalled = true;
          return [];
        },
      });

      assert.equal(pkg2TrialCalled, false);
      assert.equal(receipt2.status, "accepted");
      assert.equal(receipt2.cases[0]?.case_id, "case-other-id");
      assert.equal(receipt2.cases[0]?.status, "duplicate");
      assert.equal(receipt2.cases[0]?.duplicate_of, "case-canon");
      assert.equal(receipt2.cases[0]?.result, "skipped");
      assert.equal(
        existsSync(join(fixture.libraryDir, PROJECT, "case-other-id")),
        false,
      );

      const metaAfterDup = readMeta(fixture);
      assert.equal(metaAfterDup.cases["case-canon"]?.owner, "alice");
      assert.deepEqual(metaAfterDup.cases["case-canon"]?.co_owners, ["bob"]);

      // 3. Alice updates SAME case_id changing only title & priority -> must NOT be flagged duplicate
      const pkg3 = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_dedup_same_id",
        cases: [
          {
            id: "case-canon",
            owner: "alice",
            node: "crm.users",
            title: "Updated canonical title",
            priority: "P0",
            requirement: "REQ-1",
            commentSuffix: "initial comment",
          },
        ],
      });

      const trialIdsPkg3: string[] = [];
      const receipt3 = await ingestPackage(pkg3.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) => {
          trialIdsPkg3.push(...ctx.caseIds);
          return ctx.caseIds.map((id) => ({ case_id: id, result: "passed" }));
        },
      });

      assert.deepEqual(trialIdsPkg3, ["case-canon"]);
      assert.equal(receipt3.status, "accepted");
      assert.equal(receipt3.cases[0]?.status, "executed");
      assert.equal(receipt3.cases[0]?.duplicate_of, null);

      const updatedYaml = readYamlWithFallback<CaseYaml>(
        join(fixture.libraryDir, PROJECT, "case-canon", "case-canon.yaml"),
      );
      assert.equal(updatedYaml.title, "Updated canonical title");
      assert.equal(updatedYaml.priority, "P0");

      // 4. Different node with identical content hash must NOT be flagged duplicate
      const pkg4 = buildAndPackCases(fixture, {
        submitter: "carol",
        packageName: "pkg_dedup_diff_node",
        cases: [
          {
            id: "case-diff-node",
            owner: "carol",
            node: "crm.orders",
            title: "Orders view",
          },
        ],
      });
      const receipt4 = await ingestPackage(pkg4.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) => ctx.caseIds.map((id) => ({ case_id: id, result: "passed" })),
      });
      assert.equal(receipt4.cases[0]?.status, "executed");
    });
  });

  describe("Step 4: Trial-run gate, private snippets/approval & broken zip export", () => {
    it("admits passed, suspected_bug, and env_error as executed with private snippets & approval.json, and merges kb_delta", async () => {
      const fixture = createFixture();
      const snippets = {
        "users-nav.ts": `import { waitReady } from "#snippets/common-wait";\nexport async function openUsersPage(page: any) { await waitReady(page); await page.goto("/users"); }\n`,
        "common-wait.ts": `export async function waitReady(page: any) { await page.waitForLoadState("networkidle"); }\n`,
      };

      const pkg = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_trial_admit",
        cases: [
          {
            id: "case-pass",
            owner: "alice",
            node: "crm.users",
            useHelperSnippet: true,
            snippets,
          },
          {
            id: "case-bug",
            owner: "alice",
            node: "crm.orders",
          },
          {
            id: "case-env",
            owner: "alice",
            node: "crm.settings",
          },
        ],
        kbDeltaFiles: {
          glossary: { "crm.md": "# CRM Glossary\n" },
          snippets: { "users-nav.ts": snippets["users-nav.ts"] },
        },
      });

      const receipt = await ingestPackage(pkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) =>
          ctx.caseIds.map((id): TrialRunCaseOutcome => {
            if (id === "case-pass") return { case_id: id, result: "passed" };
            if (id === "case-bug") {
              return {
                case_id: id,
                result: "failed",
                category: "suspected_bug",
                reason: "Assertion mismatch on API response",
              };
            }
            return {
              case_id: id,
              result: "failed",
              category: "env_error",
              reason: "HTTP 502 upstream timeout",
            };
          }),
      });

      assert.equal(receipt.status, "accepted");
      assert.equal(receipt.kb_delta_merged, true);
      assert.equal(receipt.cases.length, 3);

      const byId = new Map(receipt.cases.map((c) => [c.case_id, c]));
      assert.equal(byId.get("case-pass")?.status, "executed");
      assert.equal(byId.get("case-pass")?.result, "passed");
      assert.equal(byId.get("case-bug")?.status, "executed");
      assert.equal(byId.get("case-bug")?.result, "failed");
      assert.equal(byId.get("case-bug")?.category, "suspected_bug");
      assert.equal(byId.get("case-env")?.status, "executed");
      assert.equal(byId.get("case-env")?.result, "failed");
      assert.equal(byId.get("case-env")?.category, "env_error");

      // Private transitive snippets and approval.json stored per case
      const passDir = join(fixture.libraryDir, PROJECT, "case-pass");
      assert.equal(existsSync(join(passDir, "case-pass.yaml")), true);
      assert.equal(existsSync(join(passDir, "case-pass.spec.ts")), true);
      assert.equal(existsSync(join(passDir, "approval.json")), true);
      assert.equal(
        readFileSync(join(passDir, "snippets", "users-nav.ts"), "utf8"),
        snippets["users-nav.ts"],
      );
      assert.equal(
        readFileSync(join(passDir, "snippets", "common-wait.ts"), "utf8"),
        snippets["common-wait.ts"],
      );
      assert.equal(existsSync(join(fixture.libraryDir, PROJECT, "case-bug", "approval.json")), true);
      assert.equal(existsSync(join(fixture.libraryDir, PROJECT, "case-env", "approval.json")), true);

      // kb_delta merged into sharedDir/meta/kb/<project>/
      assert.equal(
        readFileSync(join(fixture.sharedDir, "meta", "kb", PROJECT, "glossary", "crm.md"), "utf8"),
        "# CRM Glossary\n",
      );

      // Receipt written to resultsDir/packages/<packageName>/receipt.json
      const receiptPath = join(
        fixture.resultsDir,
        "packages",
        pkg.packageName,
        "receipt.json",
      );
      assert.equal(existsSync(receiptPath), true);
    });

    it("rejects locator_drift as rejected_broken, exports broken/<case_id>.zip with snippets, does not overwrite library, and skips kb_delta when 0 executed", async () => {
      const fixture = createFixture();
      const v1Snippets = {
        "users-nav.ts": `import { waitReady } from "#snippets/common-wait";\nexport async function openUsersPage(page: any) { await waitReady(page); await page.goto("/users-v1"); }\n`,
        "common-wait.ts": `export async function waitReady(page: any) { await page.waitForLoadState("domcontentloaded"); }\n`,
      };

      // Seed existing library case-drift-existing at v1
      const seedPkg = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_drift_seed",
        cases: [
          {
            id: "case-drift-existing",
            owner: "alice",
            title: "V1 working title",
            useHelperSnippet: true,
            snippets: v1Snippets,
          },
        ],
      });
      await ingestPackage(seedPkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) => ctx.caseIds.map((id) => ({ case_id: id, result: "passed" })),
      });

      // Now submit an update to case-drift-existing + a brand new case-drift-new, both failing with locator_drift
      const v2Snippets = {
        "users-nav.ts": `import { waitReady } from "#snippets/common-wait";\nexport async function openUsersPage(page: any) { await waitReady(page); await page.goto("/users-v2-broken"); }\n`,
        "common-wait.ts": `export async function waitReady(page: any) { await page.waitForLoadState("load"); }\n`,
      };

      const driftPkg = buildAndPackCases(fixture, {
        submitter: "alice",
        packageName: "pkg_drift_fail",
        cases: [
          {
            id: "case-drift-existing",
            owner: "alice",
            node: "crm.users",
            title: "V2 broken title",
            useHelperSnippet: true,
            snippets: v2Snippets,
          },
          {
            id: "case-drift-new",
            owner: "alice",
            node: "crm.orders",
            title: "Brand new broken case",
            useHelperSnippet: true,
            snippets: v2Snippets,
          },
        ],
        kbDeltaFiles: {
          glossary: { "broken.md": "# Should not merge\n" },
        },
      });

      const receipt = await ingestPackage(driftPkg.zipPath, {
        libraryDir: fixture.libraryDir,
        resultsDir: fixture.resultsDir,
        sharedDir: fixture.sharedDir,
        approvers: ["lead-approver"],
        expectedPlaywrightVersion: PW_VERSION,
        runTrial: (ctx) =>
          ctx.caseIds.map(
            (id): TrialRunCaseOutcome => ({
              case_id: id,
              result: "failed",
              category: "locator_drift",
              reason: "Locator not found during trial",
            }),
          ),
      });

      assert.equal(receipt.status, "rejected");
      assert.equal(receipt.kb_delta_merged, false);
      assert.equal(
        existsSync(join(fixture.sharedDir, "meta", "kb", PROJECT, "glossary", "broken.md")),
        false,
      );

      for (const id of ["case-drift-existing", "case-drift-new"]) {
        const item = receipt.cases.find((c) => c.case_id === id);
        assert.ok(item);
        assert.equal(item.status, "rejected_broken");
        assert.equal(item.result, "failed");
        assert.equal(item.category, "locator_drift");

        const expectedBrokenZip = join(
          fixture.resultsDir,
          "packages",
          driftPkg.packageName,
          "broken",
          `${id}.zip`,
        );
        assert.equal(item.broken_zip_path, expectedBrokenZip);
        assert.equal(existsSync(expectedBrokenZip), true);

        // Verify broken zip is a self-contained runnable package with its private snippets
        const unpackedBrokenDir = join(fixture.rootDir, `unpacked-broken-${id}`);
        const unpacked = unpackPackage(expectedBrokenZip, unpackedBrokenDir);
        assert.deepEqual(unpacked.manifest.cases, [id]);
        assert.equal(
          existsSync(join(unpackedBrokenDir, "cases", PROJECT, `${id}.yaml`)),
          true,
        );
        assert.equal(
          existsSync(join(unpackedBrokenDir, "cases", PROJECT, `${id}.spec.ts`)),
          true,
        );
        assert.equal(
          existsSync(join(unpackedBrokenDir, "approvals", PROJECT, `${id}.json`)),
          true,
        );
        assert.equal(
          readFileSync(join(unpackedBrokenDir, "snippets", "users-nav.ts"), "utf8"),
          v2Snippets["users-nav.ts"],
        );
        assert.equal(
          readFileSync(join(unpackedBrokenDir, "snippets", "common-wait.ts"), "utf8"),
          v2Snippets["common-wait.ts"],
        );
      }

      // Brand new broken case must NOT be created in library/
      assert.equal(
        existsSync(join(fixture.libraryDir, PROJECT, "case-drift-new")),
        false,
      );

      // Existing library case must NOT be overwritten (retains V1 title and V1 snippets)
      const existingYaml = readYamlWithFallback<CaseYaml>(
        join(fixture.libraryDir, PROJECT, "case-drift-existing", "case-drift-existing.yaml"),
      );
      assert.equal(existingYaml.title, "V1 working title");
      assert.equal(
        readFileSync(
          join(fixture.libraryDir, PROJECT, "case-drift-existing", "snippets", "users-nav.ts"),
          "utf8",
        ),
        v1Snippets["users-nav.ts"],
      );
    });
  });
});
