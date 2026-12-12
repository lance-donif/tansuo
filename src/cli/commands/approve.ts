import { findCase } from "../../core/catalog.ts";
import { existsSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { checkCase } from "../../core/checker.ts";
import { computeAssertHash, extractAssertStepBlocks } from "../../core/hash.ts";
import {
  assertValid,
  validateApprovalJson,
  validateCaseYaml,
  type ApprovalJson,
  type CaseYaml,
} from "../../core/schemas.ts";
import { readJson, readYamlWithFallback, writeJsonAtomic } from "../../core/yaml-io.ts";

/**
 * Executes `aitest approve <project>/<case_id>` in an interactive TTY terminal.
 * Non-interactive execution is rejected with exit code 1.
 */
export async function runApproveCommand(args: string[], _configPath: string): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: aitest approve <project>/<case_id> [--root <dir>]");
    return 0;
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(
      "[aitest approve] Interactive TTY (stdin && stdout) is required. Non-interactive approval is forbidden.",
    );
    return 1;
  }

  let rootDir = process.cwd();
  let target = "";
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--root") {
      rootDir = resolve(args[++i] ?? ".");
    } else if (arg.startsWith("--root=")) {
      rootDir = resolve(arg.slice("--root=".length));
    } else if (arg.startsWith("-")) {
      console.error(`[aitest approve] Unknown option: ${arg}`);
      return 1;
    } else {
      target = arg;
    }
  }

  if (!target) {
    console.error("Usage: aitest approve <project>/<case_id> [--root <dir>]");
    return 1;
  }

  let yamlPath: string;
  if (target.endsWith(".yaml") || target.endsWith(".yml")) {
    yamlPath = resolve(target);
  } else if (target.includes("/")) {
    const [proj, caseId] = target.split("/", 2);
    yamlPath = findCase(rootDir, proj, caseId);
  } else {
    console.error(`[aitest approve] Target must be <project>/<case_id> or path to .yaml.`);
    return 1;
  }

  if (!existsSync(yamlPath)) {
    console.error(`[aitest approve] Case YAML not found: ${yamlPath}`);
    return 1;
  }

  const rawCase = readYamlWithFallback<unknown>(yamlPath);
  const caseYaml: CaseYaml = assertValid(validateCaseYaml, rawCase, yamlPath);
  const stem = basename(yamlPath).replace(/\.ya?ml$/, "");
  const specPath = join(dirname(yamlPath), `${stem}.spec.ts`);

  if (caseYaml.automation === "manual") {
    console.error(`[aitest approve] Case "${caseYaml.id}" is automation=manual and does not require approval.`);
    return 1;
  }

  if (!existsSync(specPath)) {
    console.error(`[aitest approve] Spec file not found: ${specPath}`);
    return 1;
  }

  const specSource = readFileSync(specPath, "utf8");
  const checkResult = checkCase(caseYaml, specSource, { filePath: yamlPath });
  if (!checkResult.ok) {
    console.error(`[aitest approve] Case "${caseYaml.id}" failed check:`);
    for (const v of checkResult.violations) {
      console.error(`  - ${v.rule}: ${v.message}`);
    }
    return 1;
  }

  const assertHash = computeAssertHash(caseYaml, specSource);
  const assertBlocks = extractAssertStepBlocks(specSource, caseYaml);
  const approvalPath = join(rootDir, "approvals", caseYaml.project, `${caseYaml.id}.json`);

  let previousApproval: ApprovalJson | null = null;
  if (existsSync(approvalPath)) {
    try {
      const rawPrev = readJson<unknown>(approvalPath);
      if (validateApprovalJson(rawPrev)) {
        previousApproval = rawPrev;
      }
    } catch {
      previousApproval = null;
    }
  }

  console.log(`\n=== Case Approval Review: ${caseYaml.project}/${caseYaml.id} ===`);
  console.log(`Title       : ${caseYaml.title}`);
  console.log(`Assert Hash : ${assertHash}`);
  if (previousApproval) {
    console.log(
      `Previous    : ${previousApproval.assert_hash} (by ${previousApproval.approver} at ${previousApproval.approved_at})`,
    );
  } else {
    console.log("Previous    : <none>");
  }

  console.log("\n--- Expected (YAML) ---");
  for (const exp of caseYaml.expected) {
    const targetPart = exp.target ? ` target=${exp.target}` : "";
    const valPart = exp.value !== undefined ? ` value=${JSON.stringify(exp.value)}` : "";
    console.log(`  [${exp.step}]${targetPart} ${exp.matcher}${valPart}`);
  }

  console.log("\n--- Assert Blocks (.spec.ts) ---");
  if (assertBlocks.length === 0) {
    console.log("  <none>");
  } else {
    for (const block of assertBlocks) {
      console.log(`  [${block.stepNo}] ${block.code}`);
    }
  }
  console.log("");

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let answer = "";
  try {
    answer = await rl.question('Type "yes" to confirm and record approval: ');
  } finally {
    rl.close();
  }

  if (answer.trim() !== "yes") {
    console.log("[aitest approve] Cancelled (input was not 'yes').");
    return 1;
  }

  const approver = userInfo().username;
  const approval: ApprovalJson = {
    schema_version: 1,
    case_id: caseYaml.id,
    project: caseYaml.project,
    assert_hash: assertHash,
    approver,
    approved_at: new Date().toISOString(),
  };

  assertValid(validateApprovalJson, approval, approvalPath);
  writeJsonAtomic(approvalPath, approval, { backup: true });
  console.log(`[aitest approve] Wrote approval to ${approvalPath} (approver=${approver}).`);
  return 0;
}
