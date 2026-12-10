import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";
import AdmZip from "adm-zip";
import { runPackCommand } from "../../src/cli/commands/pack.ts";
import { runPollCommand } from "../../src/cli/commands/poll.ts";
import { runSyncCommand } from "../../src/cli/commands/sync.ts";
import { buildBusinessGraph } from "../../src/core/graph-builder.ts";
import { computeAssertHash } from "../../src/core/hash.ts";
import { searchKb } from "../../src/core/kb-search.ts";
import { syncSharedKbToLocal } from "../../src/core/kb-sync.ts";
import {
  ingestPackage,
  loadActiveLibraryCases,
  type LibraryProjectMeta,
  type TrialRunCaseOutcome,
} from "../../src/core/library.ts";
import {
  getInstalledPlaywrightVersion,
  packCases,
  unpackPackage,
} from "../../src/core/packager.ts";
import { enqueueTask } from "../../src/core/queue.ts";
import type {
  ApprovalJson,
  CaseYaml,
  GraphJson,
  NodesYaml,
  ReceiptJson,
  SummaryJson,
} from "../../src/core/schemas.ts";
import {
  readJson,
  readYamlWithFallback,
  writeJsonAtomic,
  writeYamlAtomicWithBak,
} from "../../src/core/yaml-io.ts";

const PROJECT = "crm";
const APPROVER = "lead-approver";
const FIXTURES_IMPORT_PATH = resolve(
  import.meta.dirname,
  "../../src/fixtures/index.ts",
).replaceAll("\\", "/");

const tempDirs: string[] = [];

function createTempDir(prefix = "aitest-pack-poll-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface LocalTestServer {
  server: Server;
  baseUrl: string;
  requestCounts: Record<string, number>;
  close: () => Promise<void>;
}

async function startMockAppServer(): Promise<LocalTestServer> {
  const requestCounts: Record<string, number> = {};
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
    requestCounts[urlPath] = (requestCounts[urlPath] ?? 0) + 1;

    if (urlPath === "/api/orders") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ code: 0, data: { total: 3, status: "pending" } }));
      return;
    }

    if (urlPath === "/api/items") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ code: 0, data: { items: ["A", "B"] } }));
      return;
    }

    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ code: 404 }));
  });

  await new Promise<void>((resolveReady, rejectReady) => {
    server.once("error", rejectReady);
    server.listen(0, "127.0.0.1", () => resolveReady());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind mock HTTP server on 127.0.0.1");
  }

  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    requestCounts,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      }),
  };
}

function writeTextFile(filePath: string, content: string): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function makeAutoOrdersCaseYaml(owner = "alice"): CaseYaml {
  return {
    schema_version: 1,
    id: "crm-order-api-001",
    title: "查询待审核订单接口",
    project: PROJECT,
    node: "crm.order_api",
    method: "crud",
    automation: "auto",
    requirement: "REQ-201",
    owner,
    priority: "P0",
    preconditions: ["已准备测试账号"],
    steps: [
      { no: "S1", kind: "action", text: "调用待审核订单列表接口" },
      { no: "S2", kind: "assert", text: "校验响应状态码与返回总数" },
    ],
    expected: [
      { step: "S2", target: "status", matcher: "toBe", value: 200 },
      { step: "S2", target: "json:$.code", matcher: "toBe", value: 0 },
      { step: "S2", target: "json:$.data.total", matcher: "toBe", value: 3 },
    ],
  };
}

function makeAutoOrdersSpecSource(): string {
  return `import { test } from ${JSON.stringify(FIXTURES_IMPORT_PATH)};
import { fetchPendingOrders } from "#snippets/order-client";

test("crm order api check", async ({ request, assertStep }) => {
  const response = await test.step("S1", async () => {
    return await fetchPendingOrders(request);
  });

  await test.step("S2", async () => {
    await assertStep("S2", response);
  });
});
`;
}

function makeAutoItemsCaseYaml(owner = "alice"): CaseYaml {
  return {
    schema_version: 1,
    id: "crm-item-api-002",
    title: "查询订单明细接口",
    project: PROJECT,
    node: "crm.item_api",
    method: "crud",
    automation: "auto",
    requirement: "REQ-202",
    owner,
    priority: "P1",
    preconditions: [],
    steps: [
      { no: "S1", kind: "action", text: "请求订单明细接口" },
      { no: "S2", kind: "assert", text: "校验明细返回列表长度" },
    ],
    expected: [
      { step: "S2", target: "status", matcher: "toBe", value: 200 },
      { step: "S2", target: "json:$.data.items.length", matcher: "toBe", value: 2 },
    ],
  };
}

function makeAutoItemsSpecSource(): string {
  return `import { test } from ${JSON.stringify(FIXTURES_IMPORT_PATH)};

test("crm item api check", async ({ request, assertStep }) => {
  const response = await test.step("S1", async () => {
    return await request.get("/api/items");
  });

  await test.step("S2", async () => {
    await assertStep("S2", response);
  });
});
`;
}

function makeManualCaseYaml(owner = "bob"): CaseYaml {
  return {
    schema_version: 1,
    id: "crm-manual-003",
    title: "手工核对导出的对账单版式",
    project: PROJECT,
    node: "crm.order_api",
    method: "boundary",
    automation: "manual",
    requirement: "REQ-203",
    owner,
    priority: "P2",
    preconditions: ["本地已生成 PDF"],
    steps: [
      { no: "S1", kind: "action", text: "人工打开导出的对账单" },
      { no: "S2", kind: "assert", text: "目视检查页眉对齐" },
    ],
    expected: [{ step: "S2", matcher: "toBeVisible" }],
  };
}

function createWorkspaceCasesAndKbDelta(workspaceDir: string, owner = "alice"): {
  casesDir: string;
  approvalsDir: string;
  kbDir: string;
  snippetsDir: string;
  kbDeltaDir: string;
  snippetFiles: Record<string, string>;
  kbDeltaContent: {
    glossaryFile: string;
    glossaryText: string;
    componentFile: string;
    componentText: string;
    snippetFile: string;
    snippetText: string;
  };
} {
  const casesDir = join(workspaceDir, "cases", PROJECT);
  const approvalsDir = join(workspaceDir, "approvals", PROJECT);
  const kbDir = join(workspaceDir, "kb");
  const snippetsDir = join(kbDir, PROJECT, "snippets");
  const kbDeltaDir = join(workspaceDir, "kb_delta");

  mkdirSync(casesDir, { recursive: true });
  mkdirSync(approvalsDir, { recursive: true });
  mkdirSync(snippetsDir, { recursive: true });

  const snippetFiles = {
    "auth-token.ts": `/** 构造测试请求认证头 */\nexport function buildAuthHeaders(): Record<string, string> {\n  return { "x-aitest-role": "normal" };\n}\n`,
    "order-client.ts": `import { buildAuthHeaders } from "#snippets/auth-token";\n\nexport async function fetchPendingOrders(request: { get: (url: string, opts?: { headers?: Record<string, string> }) => Promise<unknown> }): Promise<unknown> {\n  return await request.get("/api/orders", { headers: buildAuthHeaders() });\n}\n`,
  };
  for (const [name, content] of Object.entries(snippetFiles)) {
    writeTextFile(join(snippetsDir, name), content);
  }

  const orderYaml = makeAutoOrdersCaseYaml(owner);
  const orderSpec = makeAutoOrdersSpecSource();
  writeYamlAtomicWithBak(join(casesDir, `${orderYaml.id}.yaml`), orderYaml);
  writeTextFile(join(casesDir, `${orderYaml.id}.spec.ts`), orderSpec);
  const orderApproval: ApprovalJson = {
    schema_version: 1,
    case_id: orderYaml.id,
    project: PROJECT,
    assert_hash: computeAssertHash(orderYaml, orderSpec),
    approver: APPROVER,
    approved_at: "2026-12-10T01:00:00.000Z",
  };
  writeJsonAtomic(join(approvalsDir, `${orderYaml.id}.json`), orderApproval);

  const itemYaml = makeAutoItemsCaseYaml(owner);
  const itemSpec = makeAutoItemsSpecSource();
  writeYamlAtomicWithBak(join(casesDir, `${itemYaml.id}.yaml`), itemYaml);
  writeTextFile(join(casesDir, `${itemYaml.id}.spec.ts`), itemSpec);
  const itemApproval: ApprovalJson = {
    schema_version: 1,
    case_id: itemYaml.id,
    project: PROJECT,
    assert_hash: computeAssertHash(itemYaml, itemSpec),
    approver: APPROVER,
    approved_at: "2026-12-10T01:00:00.000Z",
  };
  writeJsonAtomic(join(approvalsDir, `${itemYaml.id}.json`), itemApproval);

  // Manual case without .spec.ts or approval.json
  const manualYaml = makeManualCaseYaml();
  writeYamlAtomicWithBak(join(casesDir, `${manualYaml.id}.yaml`), manualYaml);

  const glossaryFile = "ar-writeoff.md";
  const glossaryText = [
    "---",
    "term: 应收账款核销",
    "aliases:",
    "  - 核销单",
    "  - AR核销",
    "tags:",
    "  - 财务结算",
    "---",
    "# 应收账款核销",
    "",
    "用于将回款流水与待审核订单应收金额进行自动或手工核销。",
    "",
  ].join("\n");

  const componentFile = "filter-drawer.md";
  const componentText = [
    "---",
    "title: 高级筛选抽屉",
    "tags:",
    "  - 查询组件",
    "---",
    "# 高级筛选抽屉",
    "",
    "点击列表右上角筛选按钮后从右侧滑出，支持按核销单状态过滤。",
    "",
  ].join("\n");

  const snippetFile = "order-client.ts";
  const snippetText = `import { buildAuthHeaders } from "#snippets/auth-token";\n\n/**\n * 订单列表查询片段：自动附带认证头并请求待审核订单接口\n */\nexport async function fetchPendingOrders(request: { get: (url: string, opts?: { headers?: Record<string, string> }) => Promise<unknown> }): Promise<unknown> {\n  return await request.get("/api/orders", { headers: buildAuthHeaders() });\n}\n`;

  writeTextFile(join(kbDeltaDir, "glossary", glossaryFile), glossaryText);
  writeTextFile(join(kbDeltaDir, "components", componentFile), componentText);
  writeTextFile(join(kbDeltaDir, "snippets", snippetFile), snippetText);

  return {
    casesDir,
    approvalsDir,
    kbDir,
    snippetsDir,
    kbDeltaDir,
    snippetFiles,
    kbDeltaContent: {
      glossaryFile,
      glossaryText,
      componentFile,
      componentText,
      snippetFile,
      snippetText,
    },
  };
}

function readLatestRuns(runsDir: string): Array<{ runDir: string; summary: SummaryJson }> {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join(runsDir, e.name))
    .filter((dir) => existsSync(join(dir, "summary.json")))
    .map((runDir) => ({
      runDir,
      summary: readJson<SummaryJson>(join(runDir, "summary.json")),
    }))
    .sort((a, b) => Date.parse(a.summary.started_at) - Date.parse(b.summary.started_at));
}

describe("integration/pack-and-poll offline exchange loop", () => {
  it("packs approved auto cases (skipping manual) with transitive #snippets and kb_delta, runs poll + kb sync/search + graph + queue rerun", async () => {
    const mockApp = await startMockAppServer();
    try {
      const root = createTempDir("aitest-e2e-loop-");
      const localWorkspace = join(root, "local");
      const sharedDir = join(root, "shared");
      const localSyncKbDir = join(root, "local-sync-kb");
      const localSyncNodesPath = join(root, "local-nodes.yaml");
      const accountsPath = join(root, "accounts.yaml");
      const localConfigPath = join(localWorkspace, "aitest.config.yaml");
      const serverConfigPath = join(root, "server.aitest.config.yaml");

      const setup = createWorkspaceCasesAndKbDelta(localWorkspace, "alice");

      // Register nodes in shared meta/nodes.yaml
      const nodesYaml: NodesYaml = {
        schema_version: 1,
        nodes: [
          {
            id: "crm.order_api",
            name: "待审核订单接口",
            routes: ["/api/orders"],
          },
          {
            id: "crm.item_api",
            name: "订单明细接口",
            routes: ["/api/items"],
          },
        ],
      };
      writeYamlAtomicWithBak(join(sharedDir, "meta", "nodes.yaml"), nodesYaml);

      // Accounts pool for server execution
      writeYamlAtomicWithBak(accountsPath, {
        schema_version: 1,
        slices: {
          intranet: [
            {
              name: "crm_normal_1",
              project: PROJECT,
              role: "normal",
              user: "tester01",
              password: "secret",
            },
          ],
        },
      });

      // Local pack config pointing shared_dir so `runPackCommand` drops zip into shared/incoming
      writeYamlAtomicWithBak(localConfigPath, {
        schema_version: 1,
        projects: {
          [PROJECT]: { base_url: mockApp.baseUrl },
        },
        shared_dir: sharedDir,
        kb_dir: setup.kbDir,
      });

      // Server poll config
      writeYamlAtomicWithBak(serverConfigPath, {
        schema_version: 1,
        projects: {
          [PROJECT]: { base_url: mockApp.baseUrl },
        },
        shared_dir: sharedDir,
        results_dir: join(sharedDir, "results"),
        library_dir: join(sharedDir, "library"),
        kb_dir: localSyncKbDir,
        accounts_file: accountsPath,
        account_pool_slice: "intranet",
        approvers: [APPROVER],
        run_timeout_ms: 120_000,
        retention_full_runs: 30,
      });

      // 1. Run packCases directly to verify return structure, manual skip, transitive snippets & kb_delta
      const directOutDir = join(root, "direct-pack-out");
      const packRes = packCases({
        rootDir: localWorkspace,
        casesDir: setup.casesDir,
        approvalsDir: setup.approvalsDir,
        kbDir: setup.kbDir,
        snippetsDir: setup.snippetsDir,
        project: PROJECT,
        submitter: "alice",
        outDir: directOutDir,
        kbDeltaDir: setup.kbDeltaDir,
      });

      assert.equal(packRes.skippedManualCount, 1);
      assert.deepEqual(packRes.packedCaseIds, ["crm-item-api-002", "crm-order-api-001"]);
      assert.deepEqual(packRes.snippetsIncluded, ["auth-token.ts", "order-client.ts"]);
      assert.equal(packRes.hasKbDelta, true);
      assert.equal(packRes.manifest.project, PROJECT);
      assert.equal(packRes.manifest.submitter, "alice");
      assert.equal(packRes.manifest.has_kb_delta, true);
      assert.deepEqual(packRes.manifest.cases, ["crm-item-api-002", "crm-order-api-001"]);

      // Inspect zip contents via unpackPackage + AdmZip
      const zip = new AdmZip(packRes.zipPath);
      const entryNames = zip.getEntries().map((e) => e.entryName).sort();
      assert.ok(entryNames.includes("manifest.json"));
      assert.ok(entryNames.includes(`cases/${PROJECT}/crm-order-api-001.yaml`));
      assert.ok(entryNames.includes(`cases/${PROJECT}/crm-order-api-001.spec.ts`));
      assert.ok(entryNames.includes(`approvals/${PROJECT}/crm-order-api-001.json`));
      assert.ok(entryNames.includes(`cases/${PROJECT}/crm-item-api-002.yaml`));
      assert.ok(entryNames.includes(`cases/${PROJECT}/crm-item-api-002.spec.ts`));
      assert.ok(entryNames.includes(`approvals/${PROJECT}/crm-item-api-002.json`));
      assert.ok(entryNames.includes("snippets/auth-token.ts"));
      assert.ok(entryNames.includes("snippets/order-client.ts"));
      assert.ok(entryNames.includes(`kb_delta/glossary/${setup.kbDeltaContent.glossaryFile}`));
      assert.ok(entryNames.includes(`kb_delta/components/${setup.kbDeltaContent.componentFile}`));
      assert.ok(entryNames.includes(`kb_delta/snippets/${setup.kbDeltaContent.snippetFile}`));
      assert.equal(
        entryNames.some((n) => n.includes("crm-manual-003")),
        false,
        "Manual case must never be packed into zip",
      );

      const unpackedVerify = unpackPackage(packRes.zipPath, join(root, "unpacked-verify"));
      assert.deepEqual(unpackedVerify.manifest.cases, ["crm-item-api-002", "crm-order-api-001"]);

      // 2. Also exercise CLI `runPackCommand` putting package into <sharedDir>/incoming/
      const packExitCode = await runPackCommand(
        [
          "--project",
          PROJECT,
          "--submitter",
          "alice",
          "--root",
          localWorkspace,
          "--kb-delta",
          setup.kbDeltaDir,
        ],
        localConfigPath,
      );
      assert.equal(packExitCode, 0);

      const incomingDir = join(sharedDir, "incoming");
      const incomingZips = readdirSync(incomingDir).filter((n) => n.endsWith(".zip"));
      assert.equal(incomingZips.length, 1);
      const incomingPkgName = incomingZips[0]!.replace(/\.zip$/i, "");

      // 3. Run high-frequency `aitest poll` (ingests package, runs real Playwright trial gate, merges kb_delta)
      const pollExitCode = await runPollCommand([], serverConfigPath);
      assert.equal(pollExitCode, 0);

      // Incoming zip moved to done/packages/
      assert.equal(readdirSync(incomingDir).filter((n) => n.endsWith(".zip")).length, 0);
      assert.equal(
        existsSync(join(sharedDir, "done", "packages", `${incomingPkgName}.zip`)),
        true,
      );
      assert.equal(existsSync(join(sharedDir, "poll.lock")), false);

      // Verify receipt.json
      const receiptPath = join(sharedDir, "results", "packages", incomingPkgName, "receipt.json");
      assert.equal(existsSync(receiptPath), true);
      const receipt = readJson<ReceiptJson>(receiptPath);
      assert.equal(receipt.status, "accepted");
      assert.equal(receipt.kb_delta_merged, true);
      assert.equal(receipt.cases.length, 2);
      for (const item of receipt.cases) {
        assert.equal(item.status, "executed", JSON.stringify(item));
        assert.equal(item.result, "passed", JSON.stringify(item));
        assert.equal(item.duplicate_of, null);
      }

      // Verify library/<project>/<case_id>/ isolation including transitive private snippets
      const libraryDir = join(sharedDir, "library");
      const activeCases = loadActiveLibraryCases(libraryDir);
      assert.deepEqual(
        activeCases.map((c) => c.case_id),
        ["crm-item-api-002", "crm-order-api-001"],
      );
      assert.equal(existsSync(join(libraryDir, PROJECT, "crm-manual-003")), false);

      const orderLibDir = join(libraryDir, PROJECT, "crm-order-api-001");
      assert.equal(existsSync(join(orderLibDir, "crm-order-api-001.yaml")), true);
      assert.equal(existsSync(join(orderLibDir, "crm-order-api-001.spec.ts")), true);
      assert.equal(existsSync(join(orderLibDir, "approval.json")), true);
      assert.equal(
        readFileSync(join(orderLibDir, "snippets", "order-client.ts"), "utf8"),
        setup.snippetFiles["order-client.ts"],
      );
      assert.equal(
        readFileSync(join(orderLibDir, "snippets", "auth-token.ts"), "utf8"),
        setup.snippetFiles["auth-token.ts"],
      );

      const meta = readJson<LibraryProjectMeta>(join(libraryDir, PROJECT, "_meta.json"));
      assert.equal(meta.cases["crm-order-api-001"]?.owner, "alice");
      assert.equal(meta.cases["crm-order-api-001"]?.status, "active");

      // Verify kb_delta merged into sharedDir/meta/kb/<project>/
      const sharedProjectKb = join(sharedDir, "meta", "kb", PROJECT);
      assert.equal(
        readFileSync(join(sharedProjectKb, "glossary", setup.kbDeltaContent.glossaryFile), "utf8"),
        setup.kbDeltaContent.glossaryText,
      );
      assert.equal(
        readFileSync(
          join(sharedProjectKb, "components", setup.kbDeltaContent.componentFile),
          "utf8",
        ),
        setup.kbDeltaContent.componentText,
      );
      assert.equal(
        readFileSync(join(sharedProjectKb, "snippets", setup.kbDeltaContent.snippetFile), "utf8"),
        setup.kbDeltaContent.snippetText,
      );

      // 4. Verify syncSharedKbToLocal (and CLI `runSyncCommand`) + searchKb Chinese retrieval
      const syncResult = syncSharedKbToLocal(sharedDir, localSyncKbDir, localSyncNodesPath);
      assert.deepEqual(syncResult.projectsSynced, [PROJECT]);
      assert.equal(syncResult.filesCopied, 3);
      assert.equal(syncResult.nodesSynced, true);
      assert.equal(existsSync(localSyncNodesPath), true);

      const syncCliExit = await runSyncCommand(
        ["--nodes", localSyncNodesPath],
        serverConfigPath,
      );
      assert.equal(syncCliExit, 0);

      // Chinese glossary proper noun retrieval
      const glossaryHits = searchKb(localSyncKbDir, PROJECT, "应收账款核销");
      assert.ok(glossaryHits.length >= 1);
      assert.equal(glossaryHits[0]?.id, "glossary/ar-writeoff");
      assert.equal(glossaryHits[0]?.kind, "glossary");

      // Alias + segmented Chinese phrase retrieval
      const aliasHits = searchKb(localSyncKbDir, PROJECT, "核销单怎么对账");
      assert.ok(aliasHits.some((hit) => hit.id === "glossary/ar-writeoff"));

      // Chinese component retrieval
      const componentHits = searchKb(localSyncKbDir, PROJECT, "高级筛选抽屉");
      assert.ok(componentHits.length >= 1);
      assert.equal(componentHits[0]?.id, "components/filter-drawer");
      assert.equal(componentHits[0]?.kind, "component");

      // Chinese snippet JSDoc retrieval
      const snippetHits = searchKb(localSyncKbDir, PROJECT, "自动附带认证头");
      assert.ok(snippetHits.some((hit) => hit.id === "snippets/order-client" && hit.kind === "snippet"));

      // 5. Verify `aitest poll --full` produces full summary + refreshes graph.json
      const fullPollExit = await runPollCommand(["--full"], serverConfigPath);
      assert.equal(fullPollExit, 0);

      const runsDir = join(sharedDir, "results", "runs");
      const runsAfterFull = readLatestRuns(runsDir);
      assert.equal(runsAfterFull.length, 1);
      const fullSummary = runsAfterFull[0]!.summary;
      assert.equal(fullSummary.run_type, "full");
      assert.equal(fullSummary.trigger, "scheduled");
      assert.equal(fullSummary.run_status, "completed");
      assert.equal(fullSummary.stats.total, 2);
      assert.equal(fullSummary.stats.passed, 2);
      assert.equal(fullSummary.stats.failed, 0);
      assert.equal(existsSync(join(runsAfterFull[0]!.runDir, "report.md")), true);
      assert.equal(existsSync(join(runsAfterFull[0]!.runDir, "bugs.md")), true);
      assert.equal(
        existsSync(join(runsAfterFull[0]!.runDir, `cases_${fullSummary.run_id}.xlsx`)),
        true,
      );

      const graphPath = join(sharedDir, "results", "graph.json");
      assert.equal(existsSync(graphPath), true);
      const graphJson = readJson<GraphJson>(graphPath);
      assert.equal(graphJson.source_run_id, fullSummary.run_id);
      assert.equal(graphJson.coverage.verified_nodes, 2);
      assert.equal(graphJson.coverage.total_registered_nodes, 2);
      assert.equal(graphJson.coverage.rate, 1);
      assert.deepEqual(
        graphJson.nodes.map((n) => ({ id: n.id, status: n.status })),
        [
          { id: "crm.order_api", status: "verified" },
          { id: "crm.item_api", status: "verified" },
        ],
      );

      // 6. Enqueue a manual rerun via `enqueueTask` and consume it via `aitest poll`
      const queueDir = join(sharedDir, "queue");
      const queuedPath = enqueueTask(queueDir, {
        schema_version: 1,
        project: PROJECT,
        case_ids: ["crm-order-api-001"],
        trigger: "manual",
        requested_at: new Date().toISOString(),
        requested_by: "qa-lead",
      });
      assert.equal(existsSync(queuedPath), true);

      const reqCountBeforeRerun = mockApp.requestCounts["/api/orders"] ?? 0;
      const itemCountBeforeRerun = mockApp.requestCounts["/api/items"] ?? 0;

      const rerunPollExit = await runPollCommand([], serverConfigPath);
      assert.equal(rerunPollExit, 0);

      // Queue file moved into done/queue/
      assert.equal(existsSync(queuedPath), false);
      assert.equal(existsSync(join(sharedDir, "done", "queue", basename(queuedPath))), true);

      const runsAfterRerun = readLatestRuns(runsDir);
      assert.equal(runsAfterRerun.length, 2);
      const rerunSummary = runsAfterRerun[1]!.summary;
      assert.equal(rerunSummary.run_type, "rerun");
      assert.equal(rerunSummary.trigger, "manual");
      assert.equal(rerunSummary.run_status, "completed");
      assert.equal(rerunSummary.stats.total, 1);
      assert.equal(rerunSummary.stats.passed, 1);
      assert.equal(rerunSummary.cases[0]?.case_id, "crm-order-api-001");

      // Only the requested case hit the backend during rerun
      assert.equal(mockApp.requestCounts["/api/orders"], reqCountBeforeRerun + 1);
      assert.equal(mockApp.requestCounts["/api/items"], itemCountBeforeRerun);

      // Rebuilding business graph with both full & rerun summaries excludes rerun from graph source
      const rebuiltGraph = buildBusinessGraph(
        libraryDir,
        [fullSummary, rerunSummary],
        nodesYaml,
      );
      assert.equal(rebuiltGraph.source_run_id, fullSummary.run_id);
      assert.equal(rebuiltGraph.coverage.verified_nodes, 2);
      assert.equal(rebuiltGraph.coverage.rate, 1);
    } finally {
      await mockApp.close();
    }
  });

  it("keeps meta/kb untouched when all cases in a package are rejected by admission or trial gate, and merges only once a case passes", async () => {
    const root = createTempDir("aitest-kb-gate-");
    const sharedDir = join(root, "shared");
    const libraryDir = join(sharedDir, "library");
    const resultsDir = join(sharedDir, "results");
    const localSyncKbDir = join(root, "local-sync-kb");
    const localSyncNodesPath = join(root, "local-nodes.yaml");
    const pwVersion = getInstalledPlaywrightVersion();

    // Seed an existing KB entry to verify it is NOT overwritten by a rejected package
    const existingGlossaryPath = join(sharedDir, "meta", "kb", PROJECT, "glossary", "existing.md");
    writeTextFile(existingGlossaryPath, "---\nterm: 已有词条\n---\n原始说明\n");

    // Package A: valid approved auto case + kb_delta (overwriting existing.md and adding new.md),
    // but trial gate rejects with locator_drift -> kb_delta MUST stay untouched.
    const wsRejected = join(root, "ws-rejected");
    const setupA = createWorkspaceCasesAndKbDelta(wsRejected, "alice");
    writeTextFile(
      join(setupA.kbDeltaDir, "glossary", "existing.md"),
      "---\nterm: 已有词条\n---\n被拒绝包不应该覆盖的内容\n",
    );

    const packedA = packCases({
      rootDir: wsRejected,
      casesDir: setupA.casesDir,
      approvalsDir: setupA.approvalsDir,
      kbDir: setupA.kbDir,
      snippetsDir: setupA.snippetsDir,
      project: PROJECT,
      submitter: "alice",
      outDir: join(root, "out-a"),
      kbDeltaDir: setupA.kbDeltaDir,
      playwrightVersion: pwVersion,
    });
    assert.equal(packedA.hasKbDelta, true);

    const receiptA = await ingestPackage(packedA.zipPath, {
      libraryDir,
      resultsDir,
      sharedDir,
      approvers: [APPROVER],
      expectedPlaywrightVersion: pwVersion,
      runTrial: (ctx) =>
        ctx.caseIds.map(
          (id): TrialRunCaseOutcome => ({
            case_id: id,
            result: "failed",
            category: "locator_drift",
            reason: "Element selector changed",
          }),
        ),
    });

    assert.equal(receiptA.status, "rejected");
    assert.equal(receiptA.kb_delta_merged, false);
    assert.equal(loadActiveLibraryCases(libraryDir).length, 0);
    assert.equal(readFileSync(existingGlossaryPath, "utf8"), "---\nterm: 已有词条\n---\n原始说明\n");
    assert.equal(
      existsSync(join(sharedDir, "meta", "kb", PROJECT, "glossary", setupA.kbDeltaContent.glossaryFile)),
      false,
    );
    assert.equal(
      existsSync(join(sharedDir, "meta", "kb", PROJECT, "components", setupA.kbDeltaContent.componentFile)),
      false,
    );

    // Package B: all cases rejected at Step 1 (approver not in whitelist) -> trial gate never runs, kb_delta untouched
    const wsBadApprover = join(root, "ws-bad-approver");
    const setupB = createWorkspaceCasesAndKbDelta(wsBadApprover, "bob");
    const packedB = packCases({
      rootDir: wsBadApprover,
      casesDir: setupB.casesDir,
      approvalsDir: setupB.approvalsDir,
      kbDir: setupB.kbDir,
      snippetsDir: setupB.snippetsDir,
      project: PROJECT,
      submitter: "bob",
      outDir: join(root, "out-b"),
      kbDeltaDir: setupB.kbDeltaDir,
      playwrightVersion: pwVersion,
    });

    let trialInvoked = false;
    const receiptB = await ingestPackage(packedB.zipPath, {
      libraryDir,
      resultsDir,
      sharedDir,
      approvers: ["strict-other-approver"],
      expectedPlaywrightVersion: pwVersion,
      runTrial: () => {
        trialInvoked = true;
        return [];
      },
    });

    assert.equal(trialInvoked, false);
    assert.equal(receiptB.status, "rejected");
    assert.equal(receiptB.kb_delta_merged, false);
    assert.ok(receiptB.cases.every((c) => c.status === "approval_invalid"));
    assert.equal(
      existsSync(join(sharedDir, "meta", "kb", PROJECT, "glossary", setupB.kbDeltaContent.glossaryFile)),
      false,
    );

    // Package C: partial acceptance (1 passed + 1 locator_drift) -> kb_delta MUST merge & create .bak on overwrite
    const receiptC = await ingestPackage(packedA.zipPath, {
      libraryDir,
      resultsDir,
      sharedDir,
      approvers: [APPROVER],
      expectedPlaywrightVersion: pwVersion,
      runTrial: (ctx) =>
        ctx.caseIds.map((id): TrialRunCaseOutcome => {
          if (id === "crm-order-api-001") {
            return { case_id: id, result: "passed" };
          }
          return {
            case_id: id,
            result: "failed",
            category: "locator_drift",
            reason: "Second case drifted",
          };
        }),
    });

    assert.equal(receiptC.status, "partial");
    assert.equal(receiptC.kb_delta_merged, true);
    assert.deepEqual(
      loadActiveLibraryCases(libraryDir).map((c) => c.case_id),
      ["crm-order-api-001"],
    );
    assert.equal(
      readFileSync(existingGlossaryPath, "utf8"),
      "---\nterm: 已有词条\n---\n被拒绝包不应该覆盖的内容\n",
    );
    assert.equal(
      readFileSync(`${existingGlossaryPath}.bak`, "utf8"),
      "---\nterm: 已有词条\n---\n原始说明\n",
    );
    assert.equal(
      existsSync(join(sharedDir, "meta", "kb", PROJECT, "glossary", setupA.kbDeltaContent.glossaryFile)),
      true,
    );

    // Sync to local and verify Chinese retrieval works on merged KB
    const syncRes = syncSharedKbToLocal(sharedDir, localSyncKbDir, localSyncNodesPath);
    assert.equal(syncRes.filesCopied, 4);
    const hits = searchKb(localSyncKbDir, PROJECT, "应收账款核销");
    assert.equal(hits[0]?.id, "glossary/ar-writeoff");

    // Verify reading YAML with readYamlWithFallback works cleanly for stored library case
    const storedYaml = readYamlWithFallback<CaseYaml>(
      join(libraryDir, PROJECT, "crm-order-api-001", "crm-order-api-001.yaml"),
    );
    assert.equal(storedYaml.id, "crm-order-api-001");
  });
});
