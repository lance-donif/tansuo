import { coverageMatrix, readRequirements } from "../../core/coverage.ts";
import { caseKey } from "../../core/identity.ts";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  groupCasesByAccountBatch,
  loadAccounts,
  type AccountBatch,
  type AccountEntry,
} from "../../core/accounts.ts";
import { diagnoseBrokenByNode, type BrokenCaseDiagnoseInput } from "../../core/ai-diagnose.ts";
import { ensureAccountAuthSnapshot } from "../../core/auth-pool.ts";
import { EnvError } from "../../fixtures/env-error.ts";
import { classifyFailure, isTimeoutFailure } from "../../core/classifier.ts";
import { createDefaultConfig, loadConfig, parseLoginUrlPattern, type AitestConfig } from "../../core/config.ts";
import { writeCasesExcel } from "../../core/excel.ts";
import { computeAssertHash } from "../../core/hash.ts";
import { computeDefectCycles, mergeOverrides } from "../../core/overrides.ts";
import { exportBrokenCaseZip, unpackPackage } from "../../core/packager.ts";
import { writeRunArtifacts, type CleanupWarning } from "../../core/reporter.ts";
import {
  assertValid,
  validateApprovalJson,
  validateCaseYaml,
  validateOverridesYaml,
  type BrokenExportEntry,
  type CaseYaml,
  type OverridesYaml,
  type RunStatus,
  type RunTrigger,
  type RunType,
  type StepKind,
  type SummaryCaseResult,
  type SummaryJson,
  type SummaryStats,
} from "../../core/schemas.ts";
import {
  buildSnippetsHookEnv,
  extractSnippetImports,
  type SnippetsModeContext,
} from "../../core/snippets-hook.ts";
import { readJson, readYamlWithFallback } from "../../core/yaml-io.ts";
import { loadFullSummariesFromDir, resolveConfiguredPaths } from "./graph.ts";

function specKeyFor(file: string): string {
  return process.platform === "win32" ? file.toLowerCase() : file;
}

export interface DiscoveredCase {
  caseYaml: CaseYaml;
  yamlPath: string;
  specPath: string;
  specSource: string;
  snippetsDir: string;
  approvalPath?: string;
  assertHash: string;
  approved: boolean;
}

export interface ExecutePipelineOptions {
  config: AitestConfig;
  cases: DiscoveredCase[];
  runType: RunType;
  trigger: RunTrigger;
  outDir: string;
  runId?: string;
  snippetsContext: SnippetsModeContext;
  exportBrokenCases?: boolean;
  brokenOutDir?: string;
  overridesDir?: string;
  historicalRunsDir?: string;
  submitterForBroken?: string;
  workers?: number;
  beforeBatch?: (finished: number) => Promise<boolean>;
  onWorkers?: (workers: number) => void;
}

export interface ExecutePipelineResult {
  summary: SummaryJson;
  exitCode: number;
  outDir: string;
}

interface PwAttachment {
  name?: string;
  contentType?: string;
  path?: string;
  body?: string;
}

interface PwStep {
  title?: string;
  error?: { message?: string; stack?: string };
  steps?: PwStep[];
}

interface PwResult {
  tracePath?: string;
  screenshotPath?: string;
  parallelIndex?: number;
  status?: "passed" | "failed" | "timedOut" | "skipped" | "interrupted";
  duration?: number;
  error?: { message?: string; stack?: string };
  errors?: Array<{ message?: string; stack?: string }>;
  steps?: PwStep[];
  attachments?: PwAttachment[];
}

interface PwTestEntry {
  results?: PwResult[];
}

interface PwSpecEntry {
  title?: string;
  file?: string;
  tests?: PwTestEntry[];
}

interface PwSuiteEntry {
  title?: string;
  file?: string;
  specs?: PwSpecEntry[];
  suites?: PwSuiteEntry[];
}

interface PwJsonReport {
  suites?: PwSuiteEntry[];
  errors?: Array<{ message?: string }>;
}

interface ParsedDiagnosisAttachment {
  step?: string;
  kind?: "ui" | "api";
  passed?: boolean;
  statusCode?: number;
  isServerError?: boolean;
  countZero?: boolean;
  reason?: string;
}

interface ParsedNavFailure {
  url?: string;
  errorText?: string;
  isMainFrameDocument?: boolean;
}

function resolvePackageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resolve(here, ".."), resolve(here, "..", ".."), resolve(here, "..", "..", ".."), process.cwd()];
  for (const dir of candidates) {
    if (existsSync(join(dir, "package.json"))) {
      return dir;
    }
  }
  return process.cwd();
}

function resolveSnippetsHookPath(pkgRoot: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "..", "..", "core", "snippets-hook.ts"),
    resolve(here, "..", "..", "core", "snippets-hook.js"),
    join(pkgRoot, "dist", "core", "snippets-hook.js"),
    join(pkgRoot, "src", "core", "snippets-hook.ts"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) {
      return c;
    }
  }
  throw new Error("Unable to locate snippets-hook module.");
}

function resolvePlaywrightCli(pkgRoot: string): string {
  const req = createRequire(join(pkgRoot, "package.json"));
  const pkgJsonPath = req.resolve("@playwright/test/package.json");
  return join(dirname(pkgJsonPath), "cli.js");
}

function checkApprovalValid(
  caseYaml: CaseYaml,
  assertHash: string,
  approvalPath: string | undefined,
  approversWhitelist: string[],
  enforceWhitelist: boolean,
): boolean {
  if (!approvalPath || !existsSync(approvalPath)) {
    return false;
  }
  try {
    const raw = readJson<unknown>(approvalPath);
    if (!validateApprovalJson(raw)) {
      return false;
    }
    if (
      raw.case_id !== caseYaml.id ||
      raw.project !== caseYaml.project ||
      raw.assert_hash !== assertHash
    ) {
      return false;
    }
    if (enforceWhitelist && approversWhitelist.length > 0 && !approversWhitelist.includes(raw.approver)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function discoverCasesFromDir(
  rootDir: string,
  config: AitestConfig,
  options?: {
    projectFilter?: string;
    caseIdsFilter?: Set<string>;
    enforceApproverWhitelist?: boolean;
  },
): DiscoveredCase[] {
  const resolvedRoot = resolve(rootDir);
  const casesRoot = existsSync(join(resolvedRoot, "cases"))
    ? join(resolvedRoot, "cases")
    : resolvedRoot;
  const approvalsRoot = join(resolvedRoot, "approvals");
  const discovered: DiscoveredCase[] = [];

  function walkDir(dir: string): void {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.name === "snippets" || entry.name === "node_modules") {
        continue;
      }
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walkDir(fullPath);
        continue;
      }
      if (!entry.isFile() || (!entry.name.endsWith(".yaml") && !entry.name.endsWith(".yml"))) {
        continue;
      }

      const rawYaml = readYamlWithFallback<unknown>(fullPath);
      if (!validateCaseYaml(rawYaml)) {
        continue;
      }
      const caseYaml = assertValid(validateCaseYaml, rawYaml, fullPath);
      if (options?.projectFilter && caseYaml.project !== options.projectFilter) {
        continue;
      }
      if (options?.caseIdsFilter && !options.caseIdsFilter.has(caseYaml.id)) {
        continue;
      }
      if (caseYaml.automation === "manual" || caseYaml.status === "archived") {
        continue;
      }

      const stem = basename(fullPath).replace(/\.ya?ml$/, "");
      const specPath = join(dirname(fullPath), `${stem}.spec.ts`);
      if (!existsSync(specPath)) {
        continue;
      }
      const specSource = readFileSync(specPath, "utf8");
      const assertHash = computeAssertHash(caseYaml, specSource);

      const approvalCandidate1 = join(approvalsRoot, caseYaml.project, `${caseYaml.id}.json`);
      const approvalCandidate2 = join(approvalsRoot, caseYaml.project, `${stem}.json`);
      const approvalPath = existsSync(approvalCandidate1)
        ? approvalCandidate1
        : existsSync(approvalCandidate2)
          ? approvalCandidate2
          : undefined;

      const approved = checkApprovalValid(
        caseYaml,
        assertHash,
        approvalPath,
        config.approvers,
        Boolean(options?.enforceApproverWhitelist),
      );

      const localSnippetsDir = join(dirname(fullPath), "snippets");
      const pkgSnippetsDir = join(resolvedRoot, "snippets");
      const kbSnippetsDir = join(resolve(config.kb_dir), caseYaml.project, "snippets");
      const snippetsDir = existsSync(localSnippetsDir)
        ? localSnippetsDir
        : existsSync(pkgSnippetsDir)
          ? pkgSnippetsDir
          : kbSnippetsDir;

      discovered.push({
        caseYaml,
        yamlPath: fullPath,
        specPath,
        specSource,
        snippetsDir,
        approvalPath,
        assertHash,
        approved,
      });
    }
  }

  walkDir(casesRoot);
  return discovered;
}

function readAttachmentJson<T>(att: PwAttachment): T | null {
  try {
    if (att.path && existsSync(att.path)) {
      return JSON.parse(readFileSync(att.path, "utf8")) as T;
    }
    if (typeof att.body === "string") {
      const decoded = Buffer.from(att.body, "base64").toString("utf8");
      try {
        return JSON.parse(decoded) as T;
      } catch {
        return JSON.parse(att.body) as T;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function collectSpecResultsFromReport(
  report: PwJsonReport,
  testDir: string,
): Map<string, { spec: PwSpecEntry; result: PwResult }> {
  const byFile = new Map<string, { spec: PwSpecEntry; result: PwResult }>();

  function walkSuite(suite: PwSuiteEntry, inheritedFile?: string): void {
    const suiteFile = suite.file ?? inheritedFile;
    for (const spec of suite.specs ?? []) {
      const rawFile = spec.file || suiteFile || "";
      const file = rawFile
        ? isAbsolute(rawFile)
          ? resolve(rawFile)
          : resolve(testDir, rawFile)
        : "";
      const firstTest = spec.tests?.[0];
      const latestResult = firstTest?.results?.[firstTest.results.length - 1];
      if (file && latestResult) {
        byFile.set(specKeyFor(file), { spec, result: latestResult });
      }
    }
    for (const child of suite.suites ?? []) {
      walkSuite(child, suiteFile);
    }
  }

  for (const suite of report.suites ?? []) {
    walkSuite(suite);
  }
  return byFile;
}

function attachmentEntries<T>(result: PwResult, name: string): T[] {
  return (result.attachments ?? []).flatMap(att => {
    if (att.name !== name) return [];
    const entries = readAttachmentJson<T[]>(att);
    return Array.isArray(entries) ? entries : [];
  });
}

function matchesLogin(result: PwResult, pattern: string | undefined): boolean {
  if (!pattern || result.status === "passed") return false;
  const match = parseLoginUrlPattern(pattern);
  return attachmentEntries<string>(result, "aitest-navigations").some(url =>
    typeof match === "string" ? url.includes(match) : match.test(url));
}

function findFailedStepInfo(
  steps: PwStep[] | undefined,
  caseYaml: CaseYaml,
): { failedStepNo?: string; failedStepKind?: StepKind; afterEachError?: string } {
  const stepKindMap = new Map<string, StepKind>(caseYaml.steps.map((s) => [s.no, s.kind]));
  let failedStepNo: string | undefined;
  let failedStepKind: StepKind | undefined;
  let afterEachError: string | undefined;

  function walk(list: PwStep[] | undefined): void {
    for (const s of list ?? []) {
      const title = s.title ?? "";
      if (title.toLowerCase().includes("after each") && s.error?.message) {
        afterEachError = s.error.message;
      }
      if (s.error && stepKindMap.has(title) && !failedStepNo) {
        failedStepNo = title;
        failedStepKind = stepKindMap.get(title);
      }
      walk(s.steps);
    }
  }

  walk(steps);
  return { failedStepNo, failedStepKind, afterEachError };
}

function extractErrorName(message: string): string | undefined {
  if (/EnvError/i.test(message)) {
    return "EnvError";
  }
  const match = message.match(/\b(ReferenceError|TypeError|SyntaxError|RangeError|URIError|EvalError)\b/);
  return match ? match[1] : undefined;
}

function copyCaseEvidence(
  attachments: PwAttachment[] | undefined,
  outDir: string,
  caseId: string,
): { tracePath?: string; screenshotPath?: string } {
  let tracePath: string | undefined;
  let screenshotPath: string | undefined;
  const evidenceDir = join(outDir, "artifacts", caseId);

  for (const att of attachments ?? []) {
    const name = (att.name ?? "").toLowerCase();
    const trace = name === "trace" || /^auth-\d+-trace$/.test(name);
    const screenshot = name === "screenshot" || att.contentType?.startsWith("image/");
    if ((!trace && !screenshot) || (!att.path && !att.body)) continue;
    mkdirSync(evidenceDir, { recursive: true });
    const file = att.path ? basename(att.path) : `${basename(name)}.png`;
    const dest = join(evidenceDir, file);
    if (att.path) cpSync(att.path, dest);
    else writeFileSync(dest, Buffer.from(att.body!, "base64"));
    const rel = `artifacts/${caseId}/${file}`;
    if (trace && (!tracePath || name === "trace")) tracePath = rel;
    if (screenshot && (!screenshotPath || name === "screenshot")) screenshotPath = rel;
  }

  return { tracePath, screenshotPath };
}

async function runPlaywrightProcess(
  pkgRoot: string,
  workDir: string,
  configPath: string,
  env: Record<string, string | undefined>,
  timeoutMs: number,
): Promise<{ timedOut: boolean; exitCode: number; stderr: string }> {
  const pwCli = resolvePlaywrightCli(pkgRoot);
  return new Promise((resolveDone) => {
    const child = spawn(process.execPath, [pwCli, "test", "--config", configPath], {
      cwd: workDir,
      env: env as NodeJS.ProcessEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });

    let stderr = "";
    let timedOut = false;
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, 3_000).unref();
    }, Math.max(1000, timeoutMs));

    child.on("close", (code) => {
      clearTimeout(timer);
      resolveDone({ timedOut, exitCode: code ?? 1, stderr });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      stderr += `\n${err.message}`;
      resolveDone({ timedOut, exitCode: 1, stderr });
    });
  });
}

function findCommonParentDir(filePaths: string[]): string {
  const dirs = filePaths.map((p) => resolve(dirname(p)));
  if (dirs.length === 0) return process.cwd();
  let common = dirs[0];
  for (let i = 1; i < dirs.length; i += 1) {
    const target = dirs[i];
    while (common) {
      const rel = relative(common, target);
      if (!rel.startsWith("..") && !isAbsolute(rel)) {
        break;
      }
      const parent = dirname(common);
      if (parent === common) {
        return dirs[0];
      }
      common = parent;
    }
  }
  return common;
}

async function runPlaywrightBatch(options: {
  pkgRoot: string;
  config: AitestConfig;
  batch: AccountBatch;
  casesBySpec: Map<string, DiscoveredCase>;
  snippetsContext: SnippetsModeContext;
  timeoutMs: number;
  outDir: string;
  workersOverride?: number;
}): Promise<{
  timedOut: boolean;
  resultsBySpec: Map<string, PwResult>;
  stderr: string;
}> {
  const { pkgRoot, config, batch, casesBySpec, snippetsContext, timeoutMs, workersOverride } =
    options;
  const baseURL = config.projects[batch.project]?.base_url ?? "";
  const tmpWorkDir = mkdtempSync(join(tmpdir(), "aitest-pw-batch-"));
  const testTimeout = Math.min(timeoutMs, Math.max(...Array.from(casesBySpec.values(), ({ caseYaml }) =>
    caseYaml.flow?.timeout_ms ?? Math.max(120_000, 30_000 +
      caseYaml.expected.reduce((sum, item) => sum + (item.timeout_ms ?? 0), 0)))));

  try {
    const repoNodeModules = join(pkgRoot, "node_modules");
    if (existsSync(repoNodeModules)) {
      const linkType = process.platform === "win32" ? "junction" : "dir";
      symlinkSync(repoNodeModules, join(tmpWorkDir, "node_modules"), linkType);
    }

    const reportPath = join(tmpWorkDir, "pw-report.json");
    const artifactsDir = join(tmpWorkDir, "pw-artifacts");
    const specPaths = Array.from(casesBySpec.keys());
    const testDir = findCommonParentDir(specPaths);
    const relativeMatches = specPaths.map((p) => relative(testDir, p).replaceAll("\\", "/"));
    const pwConfigPath = join(tmpWorkDir, "playwright.config.mjs");

    const launchOptions = config.browser_executable_path
      ? { executablePath: resolve(config.browser_executable_path) }
      : undefined;

    writeFileSync(
      pwConfigPath,
      [
        "export default {",
        `  testDir: ${JSON.stringify(testDir)},`,
        `  workers: ${workersOverride ?? batch.workers},`,
        `  timeout: ${testTimeout},`,
        "  retries: 0,",
        `  outputDir: ${JSON.stringify(artifactsDir)},`,
        `  reporter: [["json", { outputFile: ${JSON.stringify(reportPath)} }]],`,
        "  use: {",
        `    baseURL: ${JSON.stringify(baseURL)},`,
        `    headless: ${config.headless},`,
        '    trace: "retain-on-failure",',
        '    screenshot: "only-on-failure",',
        ...(launchOptions ? [`    launchOptions: ${JSON.stringify(launchOptions)},`] : []),
        "  },",
        `  testMatch: ${JSON.stringify(relativeMatches)},`,
        "};",
        "",
      ].join("\n"),
      "utf8",
    );

    const hookPath = resolveSnippetsHookPath(pkgRoot);
    const hookImportFlag = `--import ${pathToFileURL(hookPath).href}`;
    const existingNodeOpts = process.env.NODE_OPTIONS?.trim();
    const mergedNodeOpts = existingNodeOpts ? `${existingNodeOpts} ${hookImportFlag}` : hookImportFlag;

    const snippetsEnv = buildSnippetsHookEnv(snippetsContext);
    const procRes = await runPlaywrightProcess(
      pkgRoot,
      tmpWorkDir,
      pwConfigPath,
      {
        ...process.env,
        ...snippetsEnv,
        NODE_OPTIONS: mergedNodeOpts,
        AITEST_ACCOUNTS_JSON: JSON.stringify(batch.accounts),
        AITEST_CASE_ACCOUNTS_JSON: JSON.stringify(batch.caseAccounts ?? {}),
        AITEST_AUTH_ROOT_DIR: process.cwd(),
        AITEST_AUTH_ROLES_JSON: JSON.stringify(Object.keys(config.projects[batch.project]?.auth_snippets ?? {})),
        AITEST_BASE_URL: baseURL,
        AITEST_CAPTCHA_MODEL_PATH: config.captcha_model_path
          ? resolve(config.captcha_model_path)
          : "",
        AITEST_PROJECT: batch.project,
      },
      timeoutMs,
    );

    const resultsBySpec = new Map<string, PwResult>();
    let stderr = procRes.stderr;
    if (existsSync(reportPath)) {
      const report = readJson<PwJsonReport>(reportPath);
      for (const error of report.errors ?? []) stderr += `\n${error.message ?? ""}`;
      const indexed = new Map(Array.from(casesBySpec, ([path, dc]) => [specKeyFor(path), dc]));
      for (const [specKey, entry] of collectSpecResultsFromReport(report, testDir).entries()) {
        const dc = indexed.get(specKey);
        if (dc) Object.assign(entry.result, copyCaseEvidence(entry.result.attachments, options.outDir, caseKey(dc.caseYaml.project, dc.caseYaml.id)));
        resultsBySpec.set(specKey, entry.result);
      }
    }

    return { timedOut: procRes.timedOut, resultsBySpec, stderr };
  } finally {
    rmSync(tmpWorkDir, { recursive: true, force: true });
  }
}

function buildSummaryStats(results: SummaryCaseResult[]): SummaryStats {
  const stats: SummaryStats = {
    total: results.length,
    passed: 0,
    failed: 0,
    env_error: 0,
    env_error_needs_confirm: 0,
    locator_drift: 0,
    suspected_bug: 0,
    suspected_bug_needs_confirm: 0,
    requirement_changed: 0,
  };

  for (const item of results) {
    if (item.result === "passed") {
      stats.passed += 1;
      continue;
    }
    stats.failed += 1;
    switch (item.category) {
      case "env_error":
        stats.env_error += 1;
        if (item.needs_confirm) stats.env_error_needs_confirm += 1;
        break;
      case "locator_drift":
        stats.locator_drift += 1;
        break;
      case "suspected_bug":
        stats.suspected_bug += 1;
        if (item.needs_confirm) stats.suspected_bug_needs_confirm += 1;
        break;
      case "requirement_changed":
        stats.requirement_changed += 1;
        break;
    }
  }
  return stats;
}

function loadProjectOverrides(overridesDir: string | undefined, project: string): OverridesYaml | null {
  if (!overridesDir) return null;
  const path = join(overridesDir, `${project}.yaml`);
  if (!existsSync(path) && !existsSync(`${path}.bak`)) {
    return null;
  }
  try {
    const raw = readYamlWithFallback<unknown>(path);
    return assertValid(validateOverridesYaml, raw, path);
  } catch {
    return null;
  }
}

/**
 * Executes a set of discovered automated cases in `(project, account_role)` batches,
 * classifies failures (with single-worker timeout retry), writes `summary.json`, `report.md`,
 * `bugs.md`, `cases_<run_id>.xlsx`, and optional broken case zips.
 */
export async function executeCasesPipeline(
  options: ExecutePipelineOptions,
): Promise<ExecutePipelineResult> {
  const pkgRoot = resolvePackageRoot();
  const bundledBrowsers = join(pkgRoot, "browsers");
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(bundledBrowsers)) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = bundledBrowsers;
  }

  const requirements = readRequirements(resolveConfiguredPaths(options.config).metaDir);
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const runId =
    options.runId ??
    `run_${startedAt.replaceAll(/[:.]/g, "-")}_${Math.random().toString(36).slice(2, 6)}`;

  mkdirSync(options.outDir, { recursive: true });

  const casesMap = new Map<string, CaseYaml>();
  const discoveredById = new Map<string, DiscoveredCase>();
  for (const item of options.cases) {
    const key = caseKey(item.caseYaml.project, item.caseYaml.id);
    if (casesMap.has(key)) throw new Error("Duplicate case: " + key);
    casesMap.set(key, item.caseYaml);
    discoveredById.set(key, item);
  }

  let accounts: AccountEntry[] = [];
  if (options.config.accounts_file && existsSync(options.config.accounts_file)) {
    try {
      accounts = loadAccounts(options.config.accounts_file, options.config.account_pool_slice);
    } catch (err) {
      console.warn(
        `[aitest run] Failed to load accounts slice "${options.config.account_pool_slice}": ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      accounts = [];
    }
  }

  const batchResult = groupCasesByAccountBatch(
    options.cases.map((c) => c.caseYaml),
    accounts,
  );

  const summaryCases: SummaryCaseResult[] = [];
  const cleanupWarnings: CleanupWarning[] = [];
  const brokenExports: BrokenExportEntry[] = [];
  const abortedBatches: string[] = [];
  const brokenDiagnoseInputs: BrokenCaseDiagnoseInput[] = [];
  let runStatus: RunStatus = "completed";

  function recordEnvFailure(cy: CaseYaml, reason: string) {
    const dc = discoveredById.get(caseKey(cy.project, cy.id))!;
    summaryCases.push({
      case_id: dc.caseYaml.id,
      project: dc.caseYaml.project,
      node: dc.caseYaml.node,
      title: dc.caseYaml.title,
      method: dc.caseYaml.method,
      priority: dc.caseYaml.priority,
      owner: dc.caseYaml.owner,
      assert_hash: dc.assertHash,
      approved: dc.approved,
      result: "failed",
      category: "env_error",
      needs_confirm: false,
      reason,
      duration_ms: 0,
      snippets_used: extractSnippetImports(dc.specSource),
      navigations: [],
    });
  }
  for (const miss of batchResult.missing) recordEnvFailure(miss.caseYaml, miss.reason);

  for (const batch of batchResult.batches) {
    if (options.beforeBatch && !await options.beforeBatch(summaryCases.length)) {
      runStatus = "aborted";
      break;
    }
    const projectConfig = options.config.projects[batch.project];
    const baseURL = projectConfig?.base_url;
    if (!baseURL) {
      for (const cy of batch.cases) {
        recordEnvFailure(cy, `Missing projects.${batch.project}.base_url in aitest.config.yaml`);
      }
      continue;
    }

    const budget = () => options.config.run_timeout_ms - (Date.now() - startedAtMs);
    const { snippetsContext, config } = options;
    const sharedSnippets = join(snippetsContext.kbDir ?? join(config.shared_dir, "meta", "kb"), batch.project, "snippets");
    const authSnippetsDir = snippetsContext.mode === "package" ? join(snippetsContext.packageDir!, "snippets")
      : snippetsContext.mode === "library" && existsSync(sharedSnippets) ? sharedSnippets
      : join(resolve(config.kb_dir), batch.project, "snippets");
    const mappings = projectConfig.auth_snippets ?? {};
    const snippetFor = (account: AccountEntry) => mappings[account.role] ?? mappings["*"];
    async function prewarm(account: AccountEntry, invalidateBefore?: number) {
      const snippetName = snippetFor(account);
      if (snippetName) await ensureAccountAuthSnapshot({
        rootDir: process.cwd(), project: batch.project, baseUrl: baseURL, account,
        snippetName, snippetsDir: authSnippetsDir, ttlMs: config.auth_ttl_ms, invalidateBefore,
        headless: config.headless,
        browserExecutablePath: config.browser_executable_path && resolve(config.browser_executable_path),
        captchaModelPath: config.captcha_model_path && resolve(config.captcha_model_path),
      });
    }
    if (budget() <= 0) {
      runStatus = "aborted";
      abortedBatches.push(`${batch.project}:${batch.accountRole}`);
      continue;
    }

    const failures = new Map<AccountEntry, string>();
    for (const account of batch.accounts) {
      try {
        await prewarm(account);
      } catch (error) {
        if (!(error instanceof EnvError)) throw error;
        failures.set(account, error.message);
      }
    }
    batch.accounts = batch.accounts.filter(account => !failures.has(account));
    batch.workers = Math.min(batch.workers, batch.accounts.length, options.workers ?? Infinity);
    const casesBySpec = new Map<string, DiscoveredCase>();
    for (const cy of batch.cases) {
      const assigned = batch.caseAccounts?.[cy.id];
      const failed = assigned && [assigned.primary, ...Object.values(assigned.extras)].find(a => failures.has(a));
      if (failed || batch.accounts.length === 0) {
        recordEnvFailure(cy, failures.get(failed!) ?? [...failures.values()].join(", "));
        continue;
      }
      const dc = discoveredById.get(caseKey(cy.project, cy.id))!;
      casesBySpec.set(resolve(dc.specPath), dc);
    }
    if (!casesBySpec.size) continue;
    console.log(`[aitest run] Batch project=${batch.project} role=${batch.accountRole}: ` +
      `${batch.accounts.length} account(s) -> workers=${batch.workers}, cases=${casesBySpec.size}`);
    const batchStartedAt = Date.now();
    const remainingMs = budget();
    if (remainingMs <= 0) {
      runStatus = "aborted";
      abortedBatches.push(`${batch.project}:${batch.accountRole}`);
      for (const dc of casesBySpec.values()) recordEnvFailure(dc.caseYaml, "Prewarm exceeded run_timeout_ms");
      continue;
    }
    options.onWorkers?.(Math.min(batch.workers, casesBySpec.size));
    const pwRun = await runPlaywrightBatch({
      pkgRoot,
      config: options.config,
      batch,
      casesBySpec,
      snippetsContext: options.snippetsContext,
      timeoutMs: remainingMs,
      outDir: options.outDir,
    });

    if (pwRun.timedOut) {
      runStatus = "aborted";
      abortedBatches.push(`${batch.project}:${batch.accountRole}`);
    }

    for (const [specPath, dc] of casesBySpec.entries()) {
      let pwResult = pwRun.resultsBySpec.get(specKeyFor(specPath));

      let expired = false;
      if (!dc.caseYaml.flow && pwResult && pwResult.status !== "passed") {
        const assignment = batch.caseAccounts?.[dc.caseYaml.id] ?? {
          primary: batch.accounts[(pwResult.parallelIndex ?? 0) % batch.accounts.length], extras: {},
        };
        const assigned = [assignment.primary, ...Object.values(assignment.extras)];
        const pattern = assigned.some(snippetFor) ? projectConfig.login_url_pattern : undefined;
        let retry = false;
        if (matchesLogin(pwResult, pattern)) {
          expired = true;
          try {
            for (const account of assigned) await prewarm(account, batchStartedAt);
            retry = true;
          } catch (error) {
            if (!(error instanceof EnvError)) throw error;
            recordEnvFailure(dc.caseYaml, error.message);
            continue;
          }
        } else if (isTimeoutFailure({
          status: pwResult.status === "skipped" || !pwResult.status ? "interrupted" : pwResult.status,
          errorMessage: pwResult.error?.message,
        })) {
          retry = true;
        }
        if (retry && budget() > 0) {
          const retryRun = await runPlaywrightBatch({
            pkgRoot, config, snippetsContext, outDir: options.outDir, workersOverride: 1, timeoutMs: budget(),
            casesBySpec: new Map([[specPath, dc]]),
            batch: { ...batch, cases: [dc.caseYaml], accounts: assigned, caseAccounts: { [dc.caseYaml.id]: assignment } },
          });
          const retried = retryRun.resultsBySpec.get(specKeyFor(specPath));
          if (!retried) {
            recordEnvFailure(dc.caseYaml, retryRun.stderr.trim() || "Playwright retry did not produce a result");
            continue;
          }
          pwResult = retried;
          expired = matchesLogin(retried, pattern);
        }
      }

      const snippetsUsed = extractSnippetImports(dc.specSource);
      if (!pwResult) {
        summaryCases.push({
          case_id: dc.caseYaml.id,
          project: dc.caseYaml.project,
          node: dc.caseYaml.node,
          title: dc.caseYaml.title,
          method: dc.caseYaml.method,
          priority: dc.caseYaml.priority,
          owner: dc.caseYaml.owner,
          assert_hash: dc.assertHash,
          approved: dc.approved,
          result: "failed",
          category: "env_error",
          needs_confirm: true,
          reason: pwRun.timedOut
            ? "Batch aborted due to run_timeout_ms limit"
            : pwRun.stderr.trim() || "Playwright did not produce a result for this spec",
          duration_ms: 0,
          snippets_used: snippetsUsed,
          navigations: [],
        });
        continue;
      }

      const attachments = pwResult.attachments ?? [];
      const navigations = [...new Set(attachmentEntries<string>(pwResult, "aitest-navigations"))];
      const navFailures = attachmentEntries<ParsedNavFailure>(pwResult, "aitest-nav-failures");
      let failedDiagnosis: ParsedDiagnosisAttachment | undefined;

      for (const att of attachments) {
        if (att.name === "aitest-assert-diagnosis") {
          const diag = readAttachmentJson<ParsedDiagnosisAttachment>(att);
          if (diag && diag.passed === false) {
            failedDiagnosis = diag;
          }
        }
      }

      const { tracePath, screenshotPath } = pwResult;

      if (pwResult.status === "passed") {
        summaryCases.push({
          case_id: dc.caseYaml.id,
          project: dc.caseYaml.project,
          node: dc.caseYaml.node,
          title: dc.caseYaml.title,
          method: dc.caseYaml.method,
          priority: dc.caseYaml.priority,
          owner: dc.caseYaml.owner,
          assert_hash: dc.assertHash,
          approved: dc.approved,
          result: "passed",
          duration_ms: pwResult.duration ?? 0,
          trace_path: tracePath,
          screenshot_path: screenshotPath,
          snippets_used: snippetsUsed,
          navigations,
        });
        continue;
      }

      const stepInfo = findFailedStepInfo(pwResult.steps, dc.caseYaml);
      const errMessage =
        pwResult.error?.message ??
        pwResult.errors?.[0]?.message ??
        failedDiagnosis?.reason ??
        "Test failed";
      const errName = extractErrorName(errMessage);
      const isSnippetRuntime = snippetsUsed.length > 0 && errName !== undefined && errName !== "EnvError";
      const hasMainNavFailure = navFailures.some((f) => f.isMainFrameDocument) || navFailures.length > 0;

      const rawStatus = pwResult.status;
      const classifyStatus: "passed" | "failed" | "timedOut" | "interrupted" =
        rawStatus === "skipped" || rawStatus === undefined ? "interrupted" : rawStatus;

      const hasBodyErrorOutsideStep =
        Boolean(failedDiagnosis) ||
        (pwResult.errors?.length ?? 0) > 1 ||
        Boolean(
          pwResult.error?.message &&
            stepInfo.afterEachError &&
            pwResult.error.message !== stepInfo.afterEachError,
        );
      const bodyPassed =
        !stepInfo.failedStepNo && Boolean(stepInfo.afterEachError) && !hasBodyErrorOutsideStep;

      const classified = classifyFailure({
        status: classifyStatus,
        errorName: errName,
        errorMessage: errMessage,
        failedStepNo: failedDiagnosis?.step ?? stepInfo.failedStepNo,
        failedStepKind: failedDiagnosis ? "assert" : stepInfo.failedStepKind,
        isEnvError: expired || errName === "EnvError" || errMessage.includes("[待处理]"),
        isSnippetRuntimeError: !expired && isSnippetRuntime,
        isMainNavigationOrCoreRequestFailure: hasMainNavFailure,
        diagnosticCountZero: failedDiagnosis?.countZero,
        apiStatus: failedDiagnosis?.statusCode,
        bodyPassed,
        afterEachError: stepInfo.afterEachError,
      });

      if (classified.after_each_warning) {
        cleanupWarnings.push({
          case_id: dc.caseYaml.id,
          message: classified.after_each_warning,
        });
      }

      let brokenZipPath: string | undefined;
      if (classified.category === "locator_drift" && options.exportBrokenCases) {
        const brokenRoot = options.brokenOutDir ?? join(options.outDir, "broken");
        const zipOut = join(brokenRoot, dc.caseYaml.project, dc.caseYaml.owner, `${dc.caseYaml.id}.zip`);
        exportBrokenCaseZip({
          outputZipPath: zipOut,
          project: dc.caseYaml.project,
          caseId: dc.caseYaml.id,
          submitter: options.submitterForBroken ?? dc.caseYaml.owner,
          yamlPath: dc.yamlPath,
          specPath: dc.specPath,
          snippetsDir: dc.snippetsDir,
          authSnippetsDir,
          authSnippets: [...new Set(Object.values(mappings))],
          approvalPath: dc.approvalPath,
        });
        brokenZipPath = zipOut;
        brokenExports.push({
          case_id: dc.caseYaml.id,
          project: dc.caseYaml.project,
          owner: dc.caseYaml.owner,
          zip_path: zipOut,
        });
        brokenDiagnoseInputs.push({
          caseYaml: dc.caseYaml,
          specSource: dc.specSource,
          assertHash: dc.assertHash,
          failedStep: stepInfo.failedStepNo,
          reason: classified.reason,
        });
      }

      summaryCases.push({
        case_id: dc.caseYaml.id,
        project: dc.caseYaml.project,
        node: dc.caseYaml.node,
        title: dc.caseYaml.title,
        method: dc.caseYaml.method,
        priority: dc.caseYaml.priority,
        owner: dc.caseYaml.owner,
        assert_hash: dc.assertHash,
        approved: dc.approved,
        result: "failed",
        category: classified.category,
        needs_confirm: classified.needs_confirm,
        failed_step: failedDiagnosis?.step ?? stepInfo.failedStepNo,
        reason: classified.reason,
        duration_ms: pwResult.duration ?? 0,
        trace_path: tracePath,
        screenshot_path: screenshotPath,
        snippets_used: snippetsUsed,
        broken_zip_path: brokenZipPath,
        navigations,
      });
    }
  }

  if (options.runType !== "rerun" && options.config.ai.enabled && brokenDiagnoseInputs.length > 0) {
    try {
      const diagRes = await diagnoseBrokenByNode(brokenDiagnoseInputs, options.config);
      writeFileSync(
        join(options.outDir, "ai-diagnose.json"),
        `${JSON.stringify(diagRes, null, 2)}\n`,
        "utf8",
      );
    } catch (err) {
      console.warn(
        `[aitest run] AI diagnosis failed cleanly: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const finishedAtMs = Date.now();
  const projects = Array.from(new Set(options.cases.map((c) => c.caseYaml.project))).sort();
  const stats = buildSummaryStats(summaryCases);

  const summary: SummaryJson = {
    schema_version: 1,
    run_id: runId,
    run_type: options.runType,
    trigger: options.trigger,
    run_status: runStatus,
    started_at: startedAt,
    finished_at: new Date(finishedAtMs).toISOString(),
    duration_ms: Math.max(0, finishedAtMs - startedAtMs),
    projects,
    ...(abortedBatches.length > 0 ? { aborted_batches: abortedBatches } : {}),
    stats,
    cases: summaryCases,
    ...(brokenExports.length > 0 ? { broken_exports: brokenExports } : {}),
  };

  const fullSummaries = options.historicalRunsDir
    ? loadFullSummariesFromDir(options.historicalRunsDir)
    : [];
  const cycles = computeDefectCycles([...fullSummaries, summary]);
  const cycleStartRunIds = new Map<string, string>();
  const resolvedDefects = [];
  for (const cycle of cycles) {
    cycleStartRunIds.set(caseKey(cycle.project, cycle.case_id), cycle.cycle_start_run_id);
  }
  for (const proj of projects) {
    const ov = loadProjectOverrides(options.overridesDir, proj);
    resolvedDefects.push(...mergeOverrides(proj, ov, cycles));
  }

  writeRunArtifacts(options.outDir, summary, casesMap, {
    cycleStartRunIds,
    resolvedDefects,
    cleanupWarnings,
  });

  const matrix = coverageMatrix(requirements, casesMap.values(), summary);
  if (matrix.length) writeFileSync(join(options.outDir, "coverage.json"), JSON.stringify(matrix, null, 2));
  await writeCasesExcel(join(options.outDir, `cases_${runId}.xlsx`), summary, casesMap, matrix);

  const exitCode = stats.suspected_bug > 0 ? 2 : stats.failed > 0 || runStatus === "aborted" ? 1 : 0;
  return { summary, exitCode, outDir: options.outDir };
}

/**
 * Executes `aitest run [<dir|pkg.zip>]`.
 * Exit codes: 0 (all passed), 1 (error or non-bug failures), 2 (contains suspected_bug).
 */
export async function runRunCommand(args: string[], configPath: string): Promise<number> {
  let target = "";
  let projectFilter = "";
  let workers: number | undefined;
  let caseIdsFilter: Set<string> | undefined;
  let runType: RunType = "rerun";
  let trigger: RunTrigger = "manual";
  let outOverride = "";

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--workers") {
      workers = Number(args[++i]);
      if (!Number.isInteger(workers) || workers < 1 || workers > 64) throw new Error("--workers must be 1..64");
    } else if (arg === "--project") {
      projectFilter = args[++i] ?? "";
    } else if (arg.startsWith("--project=")) {
      projectFilter = arg.slice("--project=".length);
    } else if (arg === "--cases") {
      const ids = (args[++i] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      caseIdsFilter = new Set(ids);
    } else if (arg.startsWith("--cases=")) {
      const ids = arg
        .slice("--cases=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      caseIdsFilter = new Set(ids);
    } else if (arg === "--run-type") {
      const v = args[++i];
      if (v !== "full" && v !== "rerun" && v !== "package") {
        console.error(`[aitest run] Invalid --run-type "${v}".`);
        return 1;
      }
      runType = v;
    } else if (arg.startsWith("--run-type=")) {
      const v = arg.slice("--run-type=".length);
      if (v !== "full" && v !== "rerun" && v !== "package") {
        console.error(`[aitest run] Invalid --run-type "${v}".`);
        return 1;
      }
      runType = v;
    } else if (arg === "--trigger") {
      const v = args[++i];
      if (v !== "scheduled" && v !== "manual") {
        console.error(`[aitest run] Invalid --trigger "${v}".`);
        return 1;
      }
      trigger = v;
    } else if (arg.startsWith("--trigger=")) {
      const v = arg.slice("--trigger=".length);
      if (v !== "scheduled" && v !== "manual") {
        console.error(`[aitest run] Invalid --trigger "${v}".`);
        return 1;
      }
      trigger = v;
    } else if (arg === "--out") {
      outOverride = args[++i] ?? "";
    } else if (arg.startsWith("--out=")) {
      outOverride = arg.slice("--out=".length);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: aitest run [<dir|package.zip>] [--project <name>] [--cases <id1,id2>] [--run-type full|rerun|package] [--trigger scheduled|manual] [--out <dir>]",
      );
      return 0;
    } else if (arg.startsWith("-")) {
      console.error(`[aitest run] Unknown option: ${arg}`);
      return 1;
    } else if (!target) {
      target = arg;
    } else {
      console.error(`[aitest run] Unexpected positional argument: ${arg}`);
      return 1;
    }
  }

  const config = existsSync(configPath) ? loadConfig(configPath) : createDefaultConfig();
  const paths = resolveConfiguredPaths(config);
  const resolvedTarget = target ? resolve(target) : process.cwd();

  let unpackTmpDir = "";
  try {
    let casesRootDir = resolvedTarget;
    let snippetsContext: SnippetsModeContext = {
      mode: "local",
      kbDir: resolve(config.kb_dir),
      casesDir: existsSync(join(resolvedTarget, "cases"))
        ? join(resolvedTarget, "cases")
        : basename(dirname(resolvedTarget)) === "cases"
          ? dirname(resolvedTarget)
          : resolvedTarget,
    };

    if (resolvedTarget.toLowerCase().endsWith(".zip")) {
      if (!existsSync(resolvedTarget)) {
        console.error(`[aitest run] Package file not found: ${resolvedTarget}`);
        return 1;
      }
      unpackTmpDir = mkdtempSync(join(tmpdir(), "aitest-run-pkg-"));
      unpackPackage(resolvedTarget, unpackTmpDir);
      casesRootDir = unpackTmpDir;
      snippetsContext = {
        mode: "package",
        packageDir: unpackTmpDir,
      };
      if (runType === "rerun") {
        runType = "package";
      }
    }

    const discovered = discoverCasesFromDir(casesRootDir, config, {
      projectFilter: projectFilter || undefined,
      caseIdsFilter,
    });

    if (discovered.length === 0) {
      console.error(`[aitest run] No automated cases found under "${casesRootDir}".`);
      return 1;
    }

    const runId = `run_${new Date().toISOString().replaceAll(/[:.]/g, "-")}_${Math.random().toString(36).slice(2, 6)}`;
    const outDir = outOverride
      ? resolve(outOverride)
      : join(paths.runsDir, runId);

    const res = await executeCasesPipeline({
      config,
      cases: discovered,
      workers,
      runType,
      trigger,
      outDir,
      runId,
      snippetsContext,
      exportBrokenCases: true,
      overridesDir: join(paths.metaDir, "overrides"),
      historicalRunsDir: paths.runsDir,
    });

    console.log(
      `[aitest run] Completed ${res.summary.run_id}: total=${res.summary.stats.total}, ` +
        `passed=${res.summary.stats.passed}, failed=${res.summary.stats.failed}, ` +
        `suspected_bug=${res.summary.stats.suspected_bug} -> ${res.outDir}`,
    );
    return res.exitCode;
  } finally {
    if (unpackTmpDir) {
      rmSync(unpackTmpDir, { recursive: true, force: true });
    }
  }
}
