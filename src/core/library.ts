import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { computeAssertHash, computeContentHash } from "./hash.ts";
import { mergeKbDelta } from "./kb-sync.ts";
import {
  collectTransitiveSnippets,
  exportBrokenCaseZip,
  getInstalledPlaywrightVersion,
  unpackPackage,
} from "./packager.ts";
import {
  assertValid,
  validateApprovalJson,
  validateCaseYaml,
  validateGovernanceYaml,
  validateReceiptJson,
  type ApprovalJson,
  type CaseLifecycleStatus,
  type CaseYaml,
  type FailureCategory,
  type GovernanceYaml,
  type ReceiptCaseItem,
  type ReceiptJson,
  type ReceiptPackageStatus,
} from "./schemas.ts";
import {
  readJson,
  readJsonWithFallback,
  readYamlWithFallback,
  writeJsonAtomic,
  writeYamlAtomicWithBak,
} from "./yaml-io.ts";

export interface LibraryProjectMetaCase {
  case_id: string;
  owner: string;
  co_owners: string[];
  status: CaseLifecycleStatus;
  assert_hash: string;
  content_hash: string;
  updated_at: string;
}

export interface LibraryProjectMeta {
  schema_version: 1;
  project: string;
  cases: Record<string, LibraryProjectMetaCase>;
}

export interface LibraryCaseRecord {
  case_id: string;
  project: string;
  caseDir: string;
  yamlPath: string;
  specPath: string;
  snippetsDir: string;
  yaml: CaseYaml;
  specSource: string;
  assert_hash: string;
  content_hash: string;
  effective_owner: string;
  co_owners: string[];
  status: CaseLifecycleStatus;
}

export interface TrialRunCaseOutcome {
  case_id: string;
  result: "passed" | "failed";
  category?: FailureCategory;
  reason?: string;
  trace_path?: string;
  screenshot_path?: string;
}

export interface TrialRunContext {
  packageName: string;
  project: string;
  workDir: string;
  caseIds: string[];
  runId: string;
}

export interface IngestDeps {
  projectAuthSnippets?: Record<string, string[]>;
  libraryDir: string;
  resultsDir: string;
  sharedDir: string;
  approvers: string[];
  expectedPlaywrightVersion?: string;
  governanceDir?: string;
  processingDir?: string;
  runId?: string;
  runTrial: (ctx: TrialRunContext) => Promise<TrialRunCaseOutcome[]> | TrialRunCaseOutcome[];
}

interface PackageCaseCandidate {
  caseId: string;
  yamlPath: string;
  specPath: string;
  approvalPath: string | null;
  caseYaml: CaseYaml;
  specSource: string;
  assertHash: string;
  contentHash: string;
  snippets: Array<{ name: string; fileName: string; content: string }>;
}

function getMajorMinor(version: string): string {
  const parts = version.trim().split(".");
  return `${parts[0] ?? "0"}.${parts[1] ?? "0"}`;
}

function loadProjectMeta(libraryDir: string, project: string): LibraryProjectMeta {
  const metaPath = join(libraryDir, project, "_meta.json");
  if (!existsSync(metaPath) && !existsSync(`${metaPath}.bak`)) {
    return { schema_version: 1, project, cases: {} };
  }
  const raw = readJsonWithFallback<Partial<LibraryProjectMeta>>(metaPath);
  return {
    schema_version: 1,
    project,
    cases: raw.cases && typeof raw.cases === "object" ? raw.cases : {},
  };
}

function saveProjectMeta(libraryDir: string, project: string, meta: LibraryProjectMeta): void {
  const metaPath = join(libraryDir, project, "_meta.json");
  writeJsonAtomic(metaPath, meta, { backup: true });
}

function readCaseFromDir(
  caseDir: string,
  caseId: string,
  metaCase?: LibraryProjectMetaCase,
): LibraryCaseRecord | null {
  const yamlPath = join(caseDir, `${caseId}.yaml`);
  const ymlPath = join(caseDir, `${caseId}.yml`);
  const resolvedYamlPath = existsSync(yamlPath) ? yamlPath : existsSync(ymlPath) ? ymlPath : null;
  const specPath = join(caseDir, `${caseId}.spec.ts`);
  if (!resolvedYamlPath || !existsSync(specPath)) {
    return null;
  }

  const rawYaml = readYamlWithFallback<unknown>(resolvedYamlPath);
  const yaml = assertValid(validateCaseYaml, rawYaml, resolvedYamlPath);
  const specSource = readFileSync(specPath, "utf8");
  const snippetsDir = join(caseDir, "snippets");
  const snippets = existsSync(snippetsDir) ? collectTransitiveSnippets(specPath, snippetsDir) : [];

  const status: CaseLifecycleStatus = metaCase?.status ?? yaml.status ?? "active";
  const effectiveOwner = metaCase?.owner ?? yaml.owner;
  const coOwners = metaCase?.co_owners ? [...metaCase.co_owners] : [];
  const assertHash = metaCase?.assert_hash ?? computeAssertHash(yaml, specSource);
  const contentHash = metaCase?.content_hash ?? computeContentHash(yaml, specSource, snippets);

  return {
    case_id: yaml.id,
    project: yaml.project,
    caseDir,
    yamlPath: resolvedYamlPath,
    specPath,
    snippetsDir,
    yaml,
    specSource,
    assert_hash: assertHash,
    content_hash: contentHash,
    effective_owner: effectiveOwner,
    co_owners: coOwners,
    status,
  };
}

function loadProjectLibraryCases(libraryDir: string, project: string): LibraryCaseRecord[] {
  const projectDir = join(libraryDir, project);
  if (!existsSync(projectDir)) {
    return [];
  }

  const meta = loadProjectMeta(libraryDir, project);
  const entries = readdirSync(projectDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const records: LibraryCaseRecord[] = [];
  for (const caseId of entries) {
    const rec = readCaseFromDir(join(projectDir, caseId), caseId, meta.cases[caseId]);
    if (rec) {
      records.push(rec);
    }
  }
  return records;
}

/**
 * Loads all `status: active` automated cases from `library/<project>/<case_id>/`,
 * merging effective `owner`, `co_owners`, and `status` from `_meta.json`.
 */
export function loadActiveLibraryCases(libraryDir: string): LibraryCaseRecord[] {
  if (!existsSync(libraryDir)) {
    return [];
  }

  const projects = readdirSync(libraryDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const active: LibraryCaseRecord[] = [];
  for (const project of projects) {
    for (const rec of loadProjectLibraryCases(libraryDir, project)) {
      if (rec.status === "active" && rec.yaml.automation === "auto") {
        active.push(rec);
      }
    }
  }
  return active;
}

function syncGovernanceToMeta(
  libraryDir: string,
  governanceDir: string,
  project: string,
  approvers: string[],
  meta: LibraryProjectMeta,
): void {
  const govPath = join(governanceDir, `${project}.yaml`);
  if (!existsSync(govPath) && !existsSync(`${govPath}.bak`)) {
    return;
  }

  const rawGov = readYamlWithFallback<unknown>(govPath);
  const gov = assertValid(validateGovernanceYaml, rawGov, govPath) as GovernanceYaml;
  const approverSet = new Set(approvers);

  for (const entry of gov.entries) {
    if (!approverSet.has(entry.approved_by)) {
      console.warn(
        `[aitest] Ignoring governance entry for "${entry.case_id}": approver "${entry.approved_by}" is not in approvers whitelist.`,
      );
      continue;
    }

    const existing = meta.cases[entry.case_id];
    if (!existing) {
      const diskRecord = readCaseFromDir(join(libraryDir, project, entry.case_id), entry.case_id);
      if (!diskRecord) {
        continue;
      }
      meta.cases[entry.case_id] = {
        case_id: entry.case_id,
        owner: entry.owner ?? diskRecord.effective_owner,
        co_owners: diskRecord.co_owners,
        status: entry.status ?? diskRecord.status,
        assert_hash: diskRecord.assert_hash,
        content_hash: diskRecord.content_hash,
        updated_at: entry.updated_at ?? new Date().toISOString(),
      };
    } else {
      if (entry.owner) {
        existing.owner = entry.owner;
      }
      if (entry.status) {
        existing.status = entry.status;
      }
      existing.updated_at = entry.updated_at ?? new Date().toISOString();
    }
  }
}

function commitCaseToLibrary(
  libraryDir: string,
  project: string,
  candidate: PackageCaseCandidate,
  submitter: string,
  meta: LibraryProjectMeta,
): void {
  const caseDir = join(libraryDir, project, candidate.caseId);
  const snippetsDir = join(caseDir, "snippets");

  // Rebuild private snippets cleanly so stale removed snippets don't linger
  rmSync(snippetsDir, { recursive: true, force: true });
  mkdirSync(snippetsDir, { recursive: true });
  for (const snip of candidate.snippets) {
    writeFileSync(join(snippetsDir, snip.fileName), snip.content, "utf8");
  }

  const existingMeta = meta.cases[candidate.caseId];
  const preservedOwner = existingMeta?.owner ?? candidate.caseYaml.owner;
  const preservedCoOwners = existingMeta?.co_owners ? [...existingMeta.co_owners] : [];
  if (
    existingMeta &&
    submitter !== preservedOwner &&
    !preservedCoOwners.includes(submitter)
  ) {
    preservedCoOwners.push(submitter);
  }

  // Ensure owner in stored YAML does not get silently overwritten by a co_owner
  const storedYaml: CaseYaml = {
    ...candidate.caseYaml,
    owner: preservedOwner,
    status: "active",
  };
  writeYamlAtomicWithBak(join(caseDir, `${candidate.caseId}.yaml`), storedYaml);
  writeFileSync(join(caseDir, `${candidate.caseId}.spec.ts`), candidate.specSource, "utf8");

  if (candidate.approvalPath && existsSync(candidate.approvalPath)) {
    writeFileSync(
      join(caseDir, "approval.json"),
      readFileSync(candidate.approvalPath, "utf8"),
      "utf8",
    );
  }

  meta.cases[candidate.caseId] = {
    case_id: candidate.caseId,
    owner: preservedOwner,
    co_owners: preservedCoOwners,
    status: "active",
    assert_hash: candidate.assertHash,
    content_hash: candidate.contentHash,
    updated_at: new Date().toISOString(),
  };
}

/**
 * Executes the 4-step package ingestion gate:
 * 1) Playwright version & approver whitelist + assert hash check
 * 2) Sync `meta/governance/<project>.yaml` and check owner/co_owners/archived (co_owners cannot overwrite owner)
 * 3) Content deduplication against active cases in same `(project, node)` with different `case_id`
 * 4) Trial run in `processing/`: `passed`/`suspected_bug`/`env_error` -> commit to `library/`;
 *    `locator_drift` -> reject (`rejected_broken`) and export isolated broken zip.
 * Writes `_meta.json` (single-writer) and two-layer `receipt.json`.
 */
export async function ingestPackage(zipPath: string, deps: IngestDeps): Promise<ReceiptJson> {
  const packageName = basename(zipPath).replace(/\.zip$/i, "");
  const processingDir = deps.processingDir ?? join(deps.sharedDir, "processing");
  const governanceDir = deps.governanceDir ?? join(deps.sharedDir, "meta", "governance");
  const runId = deps.runId ?? `pkg_${packageName}_${Date.now()}`;

  const workDir = join(processingDir, `${packageName}_unpacked`);
  rmSync(workDir, { recursive: true, force: true });

  const { manifest } = unpackPackage(zipPath, workDir);
  const project = manifest.project;
  const submitter = manifest.submitter;
  const expectedPwVersion = deps.expectedPlaywrightVersion ?? getInstalledPlaywrightVersion();

  const casesProjectDir = join(workDir, "cases", project);
  const approvalsProjectDir = join(workDir, "approvals", project);
  const pkgSnippetsDir = join(workDir, "snippets");

  const yamlFiles = existsSync(casesProjectDir)
    ? readdirSync(casesProjectDir, { withFileTypes: true })
        .filter((e) => e.isFile() && (e.name.endsWith(".yaml") || e.name.endsWith(".yml")))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b))
    : [];

  // Load & sync governance into _meta.json before checking ownership/archived
  const meta = loadProjectMeta(deps.libraryDir, project);
  syncGovernanceToMeta(deps.libraryDir, governanceDir, project, deps.approvers, meta);
  const existingCases = loadProjectLibraryCases(deps.libraryDir, project);
  const existingById = new Map(existingCases.map((c) => [c.case_id, c]));

  const approverWhitelist = new Set(deps.approvers);
  const versionMatched =
    getMajorMinor(manifest.playwright_version) === getMajorMinor(expectedPwVersion);

  const receiptItems: ReceiptCaseItem[] = [];
  const trialCandidates: PackageCaseCandidate[] = [];
  const activeDedupIndex = new Map<string, { caseId: string; node: string; contentHash: string }>();

  for (const existing of existingCases) {
    const effectiveStatus = meta.cases[existing.case_id]?.status ?? existing.status;
    if (effectiveStatus === "active" && existing.yaml.automation === "auto") {
      activeDedupIndex.set(existing.case_id, {
        caseId: existing.case_id,
        node: existing.yaml.node,
        contentHash: existing.content_hash,
      });
    }
  }

  for (const yamlFile of yamlFiles) {
    const yamlPath = join(casesProjectDir, yamlFile);
    const stem = basename(yamlFile).replace(/\.ya?ml$/, "");
    const rawYaml = readYamlWithFallback<unknown>(yamlPath);
    const caseYaml = assertValid(validateCaseYaml, rawYaml, yamlPath) as CaseYaml;

    if (caseYaml.automation === "manual") {
      continue;
    }

    const caseId = caseYaml.id;
    const specByStem = join(casesProjectDir, `${stem}.spec.ts`);
    const specById = join(casesProjectDir, `${caseId}.spec.ts`);
    const specPath = existsSync(specByStem) ? specByStem : specById;
    const specSource = existsSync(specPath) ? readFileSync(specPath, "utf8") : "";

    // Step 1: Version & approval whitelist check
    if (!versionMatched) {
      receiptItems.push({
        case_id: caseId,
        status: "version_unsupported",
        duplicate_of: null,
        result: "skipped",
        category: null,
        reason: `Playwright version ${manifest.playwright_version} does not match ${expectedPwVersion}`,
      });
      continue;
    }

    const approvalById = join(approvalsProjectDir, `${caseId}.json`);
    const approvalByStem = join(approvalsProjectDir, `${stem}.json`);
    const approvalPath = existsSync(approvalById)
      ? approvalById
      : existsSync(approvalByStem)
        ? approvalByStem
        : null;

    if (!approvalPath || !specSource) {
      receiptItems.push({
        case_id: caseId,
        status: "approval_invalid",
        duplicate_of: null,
        result: "skipped",
        category: null,
        reason: !specSource ? "Missing spec file in package" : "Missing approval file in package",
      });
      continue;
    }

    let approval: ApprovalJson;
    try {
      approval = assertValid(
        validateApprovalJson,
        readJson<unknown>(approvalPath),
        `approvals/${project}/${caseId}.json`,
      );
    } catch (err) {
      receiptItems.push({
        case_id: caseId,
        status: "approval_invalid",
        duplicate_of: null,
        result: "skipped",
        category: null,
        reason: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const assertHash = computeAssertHash(caseYaml, specSource);
    if (
      approval.case_id !== caseId ||
      approval.project !== project ||
      approval.assert_hash !== assertHash ||
      !approverWhitelist.has(approval.approver)
    ) {
      receiptItems.push({
        case_id: caseId,
        status: "approval_invalid",
        duplicate_of: null,
        result: "skipped",
        category: null,
        reason: !approverWhitelist.has(approval.approver)
          ? `Approver "${approval.approver}" is not in approvers whitelist`
          : "Approval assert_hash or identity mismatch",
      });
      continue;
    }

    // Step 2: ID conflict & archived check
    const existingMeta = meta.cases[caseId];
    const existingDisk = existingById.get(caseId);
    if (existingMeta || existingDisk) {
      const effectiveStatus = existingMeta?.status ?? existingDisk?.status ?? "active";
      if (effectiveStatus === "archived") {
        receiptItems.push({
          case_id: caseId,
          status: "archived",
          duplicate_of: null,
          result: "skipped",
          category: null,
          reason: `Case "${caseId}" is archived in governance/library`,
        });
        continue;
      }

      const effectiveOwner = existingMeta?.owner ?? existingDisk?.effective_owner ?? "";
      const coOwners = existingMeta?.co_owners ?? existingDisk?.co_owners ?? [];
      if (submitter !== effectiveOwner && !coOwners.includes(submitter)) {
        receiptItems.push({
          case_id: caseId,
          status: "id_conflict",
          duplicate_of: null,
          result: "skipped",
          category: null,
          reason: `Submitter "${submitter}" is not owner "${effectiveOwner}" or co-owner of "${caseId}"`,
        });
        continue;
      }
    }

    // Step 3: Content deduplication (only against OTHER case_ids under same (project, node) & status: active)
    const snippets = existsSync(pkgSnippetsDir)
      ? collectTransitiveSnippets(specPath, pkgSnippetsDir)
      : [];
    const contentHash = computeContentHash(caseYaml, specSource, snippets);

    let duplicateOf: string | null = null;
    for (const other of activeDedupIndex.values()) {
      if (
        other.caseId !== caseId &&
        other.node === caseYaml.node &&
        other.contentHash === contentHash
      ) {
        duplicateOf = other.caseId;
        break;
      }
    }

    if (duplicateOf !== null) {
      // Record submitter as co_owner on the canonical case without overwriting original owner
      const canonicalMeta = meta.cases[duplicateOf];
      const canonicalDisk = existingById.get(duplicateOf);
      if (canonicalMeta) {
        if (submitter !== canonicalMeta.owner && !canonicalMeta.co_owners.includes(submitter)) {
          canonicalMeta.co_owners.push(submitter);
          canonicalMeta.updated_at = new Date().toISOString();
        }
      } else if (canonicalDisk) {
        const coOwners = [...canonicalDisk.co_owners];
        if (submitter !== canonicalDisk.effective_owner && !coOwners.includes(submitter)) {
          coOwners.push(submitter);
        }
        meta.cases[duplicateOf] = {
          case_id: duplicateOf,
          owner: canonicalDisk.effective_owner,
          co_owners: coOwners,
          status: "active",
          assert_hash: canonicalDisk.assert_hash,
          content_hash: canonicalDisk.content_hash,
          updated_at: new Date().toISOString(),
        };
      }

      receiptItems.push({
        case_id: caseId,
        status: "duplicate",
        duplicate_of: duplicateOf,
        result: "skipped",
        category: null,
        reason: `Content duplicate of active case "${duplicateOf}" on node "${caseYaml.node}"`,
      });
      continue;
    }

    trialCandidates.push({
      caseId,
      yamlPath,
      specPath,
      approvalPath,
      caseYaml,
      specSource,
      assertHash,
      contentHash,
      snippets,
    });
    activeDedupIndex.set(caseId, {
      caseId,
      node: caseYaml.node,
      contentHash,
    });
  }

  // Step 4: Trial run gate in processing/
  let executedCount = 0;
  if (trialCandidates.length > 0) {
    const outcomes = await deps.runTrial({
      packageName,
      project,
      workDir,
      caseIds: trialCandidates.map((c) => c.caseId),
      runId,
    });
    const outcomeById = new Map(outcomes.map((o) => [o.case_id, o]));

    for (const candidate of trialCandidates) {
      const outcome = outcomeById.get(candidate.caseId);
      if (!outcome) {
        receiptItems.push({
          case_id: candidate.caseId,
          status: "rejected_broken",
          duplicate_of: null,
          result: "failed",
          category: "env_error",
          reason: "Trial runner did not return an outcome for this case",
        });
        continue;
      }

      if (outcome.result === "failed" && outcome.category === "locator_drift") {
        const brokenZipPath = join(
          deps.resultsDir,
          "packages",
          packageName,
          "broken",
          `${candidate.caseId}.zip`,
        );
        exportBrokenCaseZip({
          outputZipPath: brokenZipPath,
          project,
          caseId: candidate.caseId,
          submitter,
          yamlPath: candidate.yamlPath,
          specPath: candidate.specPath,
          snippetsDir: pkgSnippetsDir,
          authSnippets: deps.projectAuthSnippets?.[project],
          authSnippetsDir: pkgSnippetsDir,
          approvalPath: candidate.approvalPath ?? undefined,
          playwrightVersion: manifest.playwright_version,
        });

        receiptItems.push({
          case_id: candidate.caseId,
          status: "rejected_broken",
          duplicate_of: null,
          result: "failed",
          category: "locator_drift",
          reason: outcome.reason ?? "Locator drift detected during trial run",
          broken_zip_path: brokenZipPath,
        });
        continue;
      }

      commitCaseToLibrary(deps.libraryDir, project, candidate, submitter, meta);
      executedCount += 1;
      receiptItems.push({
        case_id: candidate.caseId,
        status: "executed",
        duplicate_of: null,
        result: outcome.result,
        category: outcome.category ?? null,
        reason: outcome.reason ?? null,
      });
    }
  }

  saveProjectMeta(deps.libraryDir, project, meta);

  // Merge kb_delta only if at least 1 automated case passed whitelist & trial gate
  let kbDeltaMerged = false;
  const deltaDir = join(workDir, "kb_delta");
  if (executedCount > 0 && existsSync(deltaDir)) {
    const mergeRes = mergeKbDelta(deps.sharedDir, project, deltaDir);
    kbDeltaMerged = mergeRes.mergedFiles.length > 0;
  }

  const acceptedCount = receiptItems.filter(
    (item) => item.status === "executed" || item.status === "duplicate",
  ).length;
  let packageStatus: ReceiptPackageStatus = "rejected";
  if (receiptItems.length > 0 && acceptedCount === receiptItems.length) {
    packageStatus = "accepted";
  } else if (acceptedCount > 0) {
    packageStatus = "partial";
  }

  const receipt: ReceiptJson = {
    schema_version: 1,
    package_name: packageName,
    project,
    submitter,
    status: packageStatus,
    run_id: runId,
    processed_at: new Date().toISOString(),
    kb_delta_merged: kbDeltaMerged,
    cases: receiptItems,
  };

  assertValid(validateReceiptJson, receipt, "receipt.json");
  const receiptPath = join(deps.resultsDir, "packages", packageName, "receipt.json");
  writeJsonAtomic(receiptPath, receipt, { backup: false });

  rmSync(workDir, { recursive: true, force: true });
  return receipt;
}
