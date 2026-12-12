import { findCase } from "../../core/catalog.ts";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createDefaultConfig, loadConfig } from "../../core/config.ts";
import { checkCase, checkReferencedSnippets, checkProjectCases, type CheckResult } from "../../core/checker.ts";
import { formatAjvErrors, validateApprovalJson, type ApprovalJson, type CaseYaml } from "../../core/schemas.ts";
import { readJson, readYamlWithFallback } from "../../core/yaml-io.ts";

function loadSingleCheckTarget(
  target: string,
  rootDir: string,
  requireApproval: boolean,
  kbDir: string,
): CheckResult {
  let yamlPath: string;
  let projectHint: string | undefined;

  if (target.endsWith(".yaml") || target.endsWith(".yml")) {
    yamlPath = resolve(target);
  } else if (target.includes("/")) {
    const [proj, caseId] = target.split("/", 2);
    projectHint = proj;
    yamlPath = findCase(rootDir, proj, caseId);
  } else {
    console.error(`[aitest check] Target "${target}" must be <project>/<case_id> or path to .yaml.`);
    return {
      ok: false,
      caseId: target,
      violations: [{ rule: "invalid_target", message: `Invalid target "${target}"` }],
    };
  }

  if (!existsSync(yamlPath)) {
    return {
      ok: false,
      caseId: basename(yamlPath).replace(/\.ya?ml$/, ""),
      filePath: yamlPath,
      violations: [{ rule: "file_not_found", message: `Case YAML not found: ${yamlPath}` }],
    };
  }

  const caseYaml = readYamlWithFallback<CaseYaml>(yamlPath);
  const stem = basename(yamlPath).replace(/\.ya?ml$/, "");
  const specPath = join(dirname(yamlPath), `${stem}.spec.ts`);
  const specSource = existsSync(specPath) ? readFileSync(specPath, "utf8") : "";

  const projectName = projectHint ?? caseYaml.project;
  const approvalPath = join(rootDir, "approvals", projectName, `${caseYaml.id || stem}.json`);
  let approval: ApprovalJson | null = null;
  if (existsSync(approvalPath)) {
    const parsed = readJson<unknown>(approvalPath);
    if (!validateApprovalJson(parsed)) {
      return {
        ok: false,
        caseId: caseYaml.id || stem,
        filePath: yamlPath,
        violations: [
          {
            rule: "invalid_approval_json",
            message: formatAjvErrors(validateApprovalJson.errors),
          },
        ],
      };
    }
    approval = parsed;
  }

  const result = checkCase(caseYaml, specSource, {
    filePath: yamlPath,
    approval,
    requireApproval,
  });
  return caseYaml.automation === "manual" ? result :
    checkReferencedSnippets(result, specPath, join(kbDir, projectName, "snippets"));
}

/**
 * Executes `aitest check` for a single case (`<project>/<case_id>` or `.yaml`) or all cases.
 */
export async function runCheckCommand(args: string[], configPath: string): Promise<number> {
  let rootDir = process.cwd();
  let project: string | undefined;
  let requireApproval = false;
  let jsonOutput = false;
  let target = "";

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--root") {
      rootDir = resolve(args[++i] ?? ".");
    } else if (arg.startsWith("--root=")) {
      rootDir = resolve(arg.slice("--root=".length));
    } else if (arg === "--project") {
      project = args[++i];
    } else if (arg.startsWith("--project=")) {
      project = arg.slice("--project=".length);
    } else if (arg === "--require-approval") {
      requireApproval = true;
    } else if (arg === "--json") {
      jsonOutput = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: aitest check [<project>/<case_id> | <case.yaml>] [--project <name>] [--root <dir>] [--require-approval] [--json]",
      );
      return 0;
    } else if (arg.startsWith("-")) {
      console.error(`[aitest check] Unknown option: ${arg}`);
      return 1;
    } else {
      target = arg;
    }
  }

  const localConfig = join(rootDir, "aitest.config.yaml");
  const file = existsSync(configPath) ? configPath : localConfig;
  const config = existsSync(file) ? loadConfig(file) : createDefaultConfig();
  const kbDir = resolve(rootDir, config.kb_dir);
  const results: CheckResult[] = target
    ? [loadSingleCheckTarget(target, rootDir, requireApproval, kbDir)]
    : checkProjectCases(rootDir, { project, requireApproval, kbDir });

  if (jsonOutput) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const res of results) {
      const status = res.ok ? "PASS" : "FAIL";
      const hashNote = res.assertHash ? ` (assert_hash=${res.assertHash.slice(0, 12)})` : "";
      console.log(`[${status}] ${res.caseId}${hashNote}`);
      for (const v of res.violations) {
        const loc =
          v.line !== undefined
            ? `:${v.line}${v.column !== undefined ? `:${v.column}` : ""}`
            : "";
        const step = v.stepNo ? ` [${v.stepNo}]` : "";
        console.log(`  - ${v.rule}${step}${loc}: ${v.message}`);
      }
    }
  }

  if (results.length === 0) {
    console.error("[aitest check] No cases found to check.");
    return 1;
  }

  return results.every((r) => r.ok) ? 0 : 1;
}
