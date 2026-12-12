import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import AdmZip from "adm-zip";
import ts from "typescript";
import { checkCase, lintSnippetFile } from "./checker.ts";
import { collectTransitiveSnippets, collectTransitiveSnippetsFromNames, type CollectedSnippet } from "./snippet-dependencies.ts";
export { collectTransitiveSnippets, collectTransitiveSnippetsFromNames, type CollectedSnippet };
import {
  assertValid,
  validateApprovalJson,
  validateCaseYaml,
  validateManifestJson,
  type ApprovalJson,
  type CaseYaml,
  type ManifestJson,
} from "./schemas.ts";
import { readJson, readYamlWithFallback } from "./yaml-io.ts";

interface AuthSnippetOptions {
  authSnippets?: string[];
  authSnippetsDir?: string;
}

export interface PackOptions extends AuthSnippetOptions {
  rootDir?: string;
  casesDir?: string;
  approvalsDir?: string;
  kbDir?: string;
  snippetsDir?: string;
  project: string;
  submitter: string;
  outDir: string;
  caseIds?: string[];
  kbDeltaDir?: string;
  playwrightVersion?: string;
}

export interface PackResult {
  zipPath: string;
  fileName: string;
  manifest: ManifestJson;
  packedCaseIds: string[];
  skippedManualCount: number;
  snippetsIncluded: string[];
  hasKbDelta: boolean;
}

export interface UnpackResult {
  targetDir: string;
  manifest: ManifestJson;
  extractedFiles: string[];
}

export interface ExportBrokenCaseOptions extends AuthSnippetOptions {
  outputZipPath: string;
  project: string;
  caseId: string;
  submitter: string;
  yamlPath: string;
  specPath: string;
  snippetsDir: string;
  approvalPath?: string;
  playwrightVersion?: string;
  extraFiles?: Array<{ zipEntryPath: string; content: Buffer | string }>;
}

const require = createRequire(import.meta.url);

export function getInstalledPlaywrightVersion(): string {
  try {
    const pkg = require("@playwright/test/package.json") as { version?: string };
    if (typeof pkg.version === "string" && /^\d+\.\d+(?:\.\d+)?$/.test(pkg.version)) {
      return pkg.version;
    }
  } catch {
    // Fallback below if package.json cannot be resolved in custom environments
  }
  return "1.65.2";
}

function ensureInsideDir(baseDir: string, targetPath: string, label: string): void {
  const rel = relative(resolve(baseDir), resolve(targetPath));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Path traversal rejected for ${label}: "${targetPath}"`);
  }
}

function guardAuthPath(path: string) {
  if (path.split(/[/\\]/).some(seg => seg.toLowerCase() === ".auth")) {
    throw new Error("Cannot package an .auth path: " + path);
  }
}

function addPackageFile(zip: AdmZip, entry: string, content: Buffer, sourcePath?: string) {
  guardAuthPath(entry);
  if (sourcePath) {
    guardAuthPath(sourcePath);
    guardAuthPath(realpathSync(sourcePath));
  }
  if (/\.(?:[cm]?[jt]sx?)$/i.test(entry)) {
    const ast = ts.createSourceFile(entry, content.toString("utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    function visit(node: ts.Node) {
      if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
          && /(?:^|[/\\])\.auth(?:[/\\]|$)/i.test(node.text)) {
        throw new Error("Cannot package a source reference to .auth in " + entry);
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  zip.addFile(entry, content);
}

function validateSnippet(file: string, source: string) {
  const errors = lintSnippetFile(file, source);
  if (errors.length) throw new Error(errors.map(v => "[" + v.rule + "] " + v.message).join("\\n"));
}

function writeZipAtomic(zip: AdmZip, finalZipPath: string): void {
  const dir = dirname(finalZipPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${finalZipPath}.tmp`;
  try {
    zip.writeZip(tmpPath);
    renameSync(tmpPath, finalZipPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function collectKbDeltaFiles(deltaDir: string): Array<{ relPath: string; fullPath: string }> {
  if (!existsSync(deltaDir)) {
    return [];
  }
  const results: Array<{ relPath: string; fullPath: string }> = [];
  const subDirs = [
    { name: "glossary", ext: ".md" },
    { name: "components", ext: ".md" },
    { name: "snippets", ext: ".ts" },
  ] as const;

  for (const { name, ext } of subDirs) {
    const subPath = join(deltaDir, name);
    if (!existsSync(subPath)) continue;
    const files = readdirSync(subPath, { withFileTypes: true })
      .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === ext)
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of files) {
      results.push({
        relPath: `kb_delta/${name}/${fileName}`,
        fullPath: join(subPath, fileName),
      });
    }
  }

  return results;
}

/**
 * Validates automated cases (via `checkCase` and `approvals/` hash matching), skips
 * `automation: "manual"` cases (recording `skippedManualCount`), collects recursive
 * `#snippets/` and optional `kb_delta/`, and atomically writes `<submitter>_<ts>.zip`.
 */
export function packCases(options: PackOptions): PackResult {
  const rootDir = options.rootDir ?? ".";
  const projectCasesDir = options.casesDir ?? join(rootDir, "cases", options.project);
  const projectApprovalsDir = options.approvalsDir ?? join(rootDir, "approvals", options.project);
  const kbDir = options.kbDir ?? join(rootDir, "kb");
  const snippetsDir = options.snippetsDir ?? join(kbDir, options.project, "snippets");

  if (!existsSync(projectCasesDir)) {
    throw new Error(`Project cases directory not found: "${projectCasesDir}"`);
  }

  const caseFilter = options.caseIds ? new Set(options.caseIds) : null;
  const yamlFiles = readdirSync(projectCasesDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && (entry.name.endsWith(".yaml") || entry.name.endsWith(".yml")))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const zip = new AdmZip();
  const packedCaseIds: string[] = [];
  const allSnippets = new Map<string, CollectedSnippet>();
  let skippedManualCount = 0;

  for (const yamlFile of yamlFiles) {
    const yamlPath = join(projectCasesDir, yamlFile);
    const stem = basename(yamlFile).replace(/\.ya?ml$/, "");
    const rawYaml = readYamlWithFallback<unknown>(yamlPath);
    const caseYaml = assertValid(validateCaseYaml, rawYaml, yamlPath) as CaseYaml;

    if (caseFilter && !caseFilter.has(caseYaml.id) && !caseFilter.has(stem)) {
      continue;
    }

    if (caseYaml.project !== options.project) {
      throw new Error(
        `Case "${caseYaml.id}" belongs to project "${caseYaml.project}", expected "${options.project}"`,
      );
    }

    if (caseYaml.automation === "manual") {
      skippedManualCount += 1;
      continue;
    }

    const specByStem = join(projectCasesDir, `${stem}.spec.ts`);
    const specById = join(projectCasesDir, `${caseYaml.id}.spec.ts`);
    const specPath = existsSync(specByStem) ? specByStem : specById;
    if (!existsSync(specPath)) {
      throw new Error(`Missing Playwright spec file for automated case "${caseYaml.id}": "${specByStem}"`);
    }

    const approvalById = join(projectApprovalsDir, `${caseYaml.id}.json`);
    const approvalByStem = join(projectApprovalsDir, `${stem}.json`);
    const approvalPath = existsSync(approvalById) ? approvalById : approvalByStem;
    if (!existsSync(approvalPath)) {
      throw new Error(`Missing approval file for case "${caseYaml.id}": "${approvalById}"`);
    }

    const rawApproval = readJson<unknown>(approvalPath);
    const approval = assertValid(validateApprovalJson, rawApproval, approvalPath) as ApprovalJson;
    const specSource = readFileSync(specPath, "utf8");

    const checkResult = checkCase(caseYaml, specSource, {
      filePath: yamlPath,
      approval,
      requireApproval: true,
    });
    if (!checkResult.ok) {
      const details = checkResult.violations
        .map((v) => `[${v.rule}] ${v.message}`)
        .join("; ");
      throw new Error(`Case "${caseYaml.id}" failed aitest check: ${details}`);
    }

    const snippets = collectTransitiveSnippets(specPath, snippetsDir);
    for (const snip of snippets) {
      allSnippets.set(snip.fileName, snip);
    }

    addPackageFile(zip, `cases/${options.project}/${caseYaml.id}.yaml`, readFileSync(yamlPath), yamlPath);
    addPackageFile(zip, `cases/${options.project}/${caseYaml.id}.spec.ts`, Buffer.from(specSource), specPath);
    addPackageFile(zip, `approvals/${options.project}/${caseYaml.id}.json`, readFileSync(approvalPath), approvalPath);
    packedCaseIds.push(caseYaml.id);
  }

  if (packedCaseIds.length === 0) {
    throw new Error(
      `No automated cases found to pack for project "${options.project}" (skipped manual: ${skippedManualCount})`,
    );
  }

  const auth = collectTransitiveSnippetsFromNames(options.authSnippets ?? [], options.authSnippetsDir ?? snippetsDir);
  for (const snippet of auth) allSnippets.set(snippet.fileName, snippet);
  for (const snippet of allSnippets.values()) {
    validateSnippet(snippet.filePath, snippet.content);
    addPackageFile(zip, `snippets/${snippet.fileName}`, Buffer.from(snippet.content), snippet.filePath);
  }

  const kbDeltaFiles = options.kbDeltaDir ? collectKbDeltaFiles(options.kbDeltaDir) : [];
  const explicit = new Set(kbDeltaFiles.map(file => file.relPath));
  for (const file of kbDeltaFiles) {
    const content = readFileSync(file.fullPath);
    if (file.relPath.startsWith("kb_delta/snippets/")) validateSnippet(file.fullPath, content.toString("utf8"));
    addPackageFile(zip, file.relPath, content, file.fullPath);
  }
  for (const snippet of auth) {
    const entry = `kb_delta/snippets/${snippet.fileName}`;
    if (!explicit.has(entry)) addPackageFile(zip, entry, Buffer.from(snippet.content), snippet.filePath);
  }
  const hasKbDelta = kbDeltaFiles.length > 0 || auth.length > 0;
  const manifest: ManifestJson = {
    schema_version: 1,
    playwright_version: options.playwrightVersion ?? getInstalledPlaywrightVersion(),
    project: options.project,
    submitter: options.submitter,
    created_at: new Date().toISOString(),
    cases: packedCaseIds,
    has_kb_delta: hasKbDelta,
  };
  assertValid(validateManifestJson, manifest, "manifest.json");
  zip.addFile("manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"));

  const safeSubmitter = options.submitter.replaceAll(/[^a-zA-Z0-9._-]/g, "_");
  const ts = Date.now();
  const fileName = `${safeSubmitter}_${ts}.zip`;
  const zipPath = join(options.outDir, fileName);
  writeZipAtomic(zip, zipPath);

  return {
    zipPath,
    fileName,
    manifest,
    packedCaseIds,
    skippedManualCount,
    snippetsIncluded: Array.from(allSnippets.keys()).sort((a, b) => a.localeCompare(b)),
    hasKbDelta,
  };
}

/**
 * Safely extracts a `.zip` package into `targetDir`, guarding against path traversal
 * and validating `manifest.json`.
 */
export function unpackPackage(zipPath: string, targetDir: string): UnpackResult {
  const zip = new AdmZip(zipPath);
  const resolvedTarget = resolve(targetDir);
  mkdirSync(resolvedTarget, { recursive: true });

  const extractedFiles: string[] = [];
  for (const entry of zip.getEntries()) {
    guardAuthPath(entry.entryName);
    const cleanEntry = normalize(entry.entryName).replaceAll("\\", "/").replace(/^\/+/, "");
    if (!cleanEntry || cleanEntry.includes("..") || isAbsolute(cleanEntry)) {
      throw new Error(`Unsafe zip entry path rejected: "${entry.entryName}"`);
    }
    const destPath = resolve(resolvedTarget, cleanEntry);
    ensureInsideDir(resolvedTarget, destPath, `zip entry "${entry.entryName}"`);

    if (entry.isDirectory) {
      mkdirSync(destPath, { recursive: true });
      continue;
    }

    mkdirSync(dirname(destPath), { recursive: true });
    const data = entry.getData();
    // Write extracted file atomically via adm-zip buffer
    zip.extractEntryTo(entry, dirname(destPath), false, true, false, basename(destPath));
    // Ensure content length matches if needed
    if (data.length === 0 && !existsSync(destPath)) {
      mkdirSync(dirname(destPath), { recursive: true });
    }
    extractedFiles.push(cleanEntry);
  }

  const manifestPath = join(resolvedTarget, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Package "${zipPath}" is missing manifest.json`);
  }
  const rawManifest = readJson<unknown>(manifestPath);
  const manifest = assertValid(validateManifestJson, rawManifest, "manifest.json");

  return {
    targetDir: resolvedTarget,
    manifest,
    extractedFiles,
  };
}

/**
 * Exports a single broken case (with its own isolated `./snippets/` dependency closure)
 * into a standard runnable package `.zip`.
 */
export function exportBrokenCaseZip(opts: ExportBrokenCaseOptions): string {
  const zip = new AdmZip();
  const yamlContent = readFileSync(opts.yamlPath, "utf8");
  const specContent = readFileSync(opts.specPath, "utf8");
  const snippets = collectTransitiveSnippets(opts.specPath, opts.snippetsDir);
  const auth = collectTransitiveSnippetsFromNames(opts.authSnippets ?? [], opts.authSnippetsDir ?? opts.snippetsDir);
  addPackageFile(zip, `cases/${opts.project}/${opts.caseId}.yaml`, Buffer.from(yamlContent), opts.yamlPath);
  addPackageFile(zip, `cases/${opts.project}/${opts.caseId}.spec.ts`, Buffer.from(specContent), opts.specPath);
  if (opts.approvalPath && existsSync(opts.approvalPath)) {
    addPackageFile(zip, `approvals/${opts.project}/${opts.caseId}.json`, readFileSync(opts.approvalPath), opts.approvalPath);
  }
  for (const snip of [...snippets, ...auth]) {
    addPackageFile(zip, `snippets/${snip.fileName}`, Buffer.from(snip.content), snip.filePath);
  }

  for (const extra of opts.extraFiles ?? []) {
    const cleanPath = extra.zipEntryPath.replaceAll("\\", "/").replace(/^\/+/, "");
    if (cleanPath.includes("..") || isAbsolute(cleanPath)) {
      throw new Error(`Invalid extra file zip path "${extra.zipEntryPath}"`);
    }
    const buf = typeof extra.content === "string" ? Buffer.from(extra.content, "utf8") : extra.content;
    addPackageFile(zip, cleanPath, buf);
  }

  const manifest: ManifestJson = {
    schema_version: 1,
    playwright_version: opts.playwrightVersion ?? getInstalledPlaywrightVersion(),
    project: opts.project,
    submitter: opts.submitter,
    created_at: new Date().toISOString(),
    cases: [opts.caseId],
    has_kb_delta: false,
  };
  assertValid(validateManifestJson, manifest, "manifest.json");
  zip.addFile("manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"));

  writeZipAtomic(zip, opts.outputZipPath);
  return opts.outputZipPath;
}
