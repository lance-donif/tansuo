import { keywords } from "./flow.ts";
import { caseFiles } from "./catalog.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import ts from "typescript";
import { collectTransitiveSnippets } from "./snippet-dependencies.ts";
import { computeAssertHash } from "./hash.ts";
import {
  formatAjvErrors,
  validateApprovalJson,
  validateCaseYaml,
  type ApprovalJson,
  type CaseYaml,
  type StepKind,
} from "./schemas.ts";
import { readJson, readYamlWithFallback } from "./yaml-io.ts";

export interface CheckViolation {
  rule: string;
  message: string;
  stepNo?: string;
  line?: number;
  column?: number;
}

export interface CheckResult {
  ok: boolean;
  caseId: string;
  filePath?: string;
  assertHash?: string;
  violations: CheckViolation[];
}

export interface CheckCaseOptions {
  filePath?: string;
  approval?: ApprovalJson | null;
  requireApproval?: boolean;
}

export interface CheckProjectOptions {
  kbDir?: string;
  project?: string;
  requireApproval?: boolean;
}

const BANNED_LLM_PREFIXES = [
  "@ai-sdk/",
  "@anthropic-ai/",
  "@google/genai",
  "@google/generative-ai",
];

const BANNED_LLM_EXACT = new Set(["openai", "anthropic"]);

const LOCATOR_METHOD_NAMES = new Set([
  "locator",
  "frameLocator",
  "getByRole",
  "getByText",
  "getByLabel",
  "getByPlaceholder",
  "getByAltText",
  "getByTitle",
  "getByTestId",
]);

const EXPECT_ASSERT_MATCHERS = new Set([
  "toBe",
  "toEqual",
  "toStrictEqual",
  "toHaveCount",
  "toHaveText",
  "toContainText",
  "toHaveValue",
  "toHaveAttribute",
  "toMatch",
  "toContain",
]);

function isBannedLlmSpecifier(specifier: string): boolean {
  if (BANNED_LLM_EXACT.has(specifier)) return true;
  return BANNED_LLM_PREFIXES.some((prefix) => specifier.startsWith(prefix));
}

function getLocation(
  sourceFile: ts.SourceFile,
  node: ts.Node,
): { line: number; column: number } {
  const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { line: pos.line + 1, column: pos.character + 1 };
}

function getStaticString(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function isTestStepCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const expr = node.expression;
  return (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "test" &&
    expr.name.text === "step"
  );
}

function isTestAfterEachCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const expr = node.expression;
  return (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "test" &&
    expr.name.text === "afterEach"
  );
}

function isExpectCall(node: ts.CallExpression): boolean {
  const expr = node.expression;
  if (ts.isIdentifier(expr) && expr.text === "expect") return true;
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "expect"
  ) {
    return true;
  }
  return false;
}

function isAssertStepCall(node: ts.CallExpression): boolean {
  return ts.isIdentifier(node.expression) && node.expression.text === "assertStep";
}

function containsLocatorCall(node: ts.Node): boolean {
  let found = false;
  const scan = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      if (LOCATOR_METHOD_NAMES.has(n.expression.name.text)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, scan);
  };
  scan(node);
  return found;
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let curr = expr;
  while (ts.isAwaitExpression(curr) || ts.isParenthesizedExpression(curr)) {
    curr = curr.expression;
  }
  return curr;
}

function isLiteralValueNode(node: ts.Expression): boolean {
  if (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isRegularExpressionLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) {
    return true;
  }
  if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) {
    return true;
  }
  return false;
}

function getCallbackFunction(
  arg: ts.Expression | undefined,
): ts.ArrowFunction | ts.FunctionExpression | null {
  if (!arg) return null;
  if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
    return arg;
  }
  return null;
}

function actionStepReturnsLocator(stepCall: ts.CallExpression): boolean {
  const cb = getCallbackFunction(stepCall.arguments[1]);
  if (!cb) return false;
  if (!ts.isBlock(cb.body)) {
    return containsLocatorCall(cb.body);
  }
  let returnsLocator = false;
  const visitBody = (n: ts.Node): void => {
    if (returnsLocator) return;
    if (
      n !== cb &&
      (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n))
    ) {
      return;
    }
    if (ts.isReturnStatement(n) && n.expression && containsLocatorCall(n.expression)) {
      returnsLocator = true;
      return;
    }
    ts.forEachChild(n, visitBody);
  };
  visitBody(cb.body);
  return returnsLocator;
}

function checkDeterministicNode(sourceFile: ts.SourceFile, node: ts.Node, violations: CheckViolation[]) {
  if (ts.isCallExpression(node)) {
    const expr = node.expression;
    const name = ts.isPropertyAccessExpression(expr) ? expr.name.text :
      ts.isElementAccessExpression(expr) ? getStaticString(expr.argumentExpression) : undefined;
    if (name === "waitForTimeout") {
      violations.push({ rule: "wait_for_timeout_forbidden", message: "Use a web-first assertion instead of waitForTimeout.",
        ...getLocation(sourceFile, node) });
    }
  }
  // 1. Banned LLM SDK imports
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    const mod = node.moduleSpecifier.text;
    if (isBannedLlmSpecifier(mod)) {
      violations.push({
        rule: "forbidden_llm_sdk",
        message: `Forbidden LLM SDK import "${mod}" in deterministic test script.`,
        ...getLocation(sourceFile, node),
      });
    }
  }

  if (
    ts.isCallExpression(node) &&
    ((ts.isIdentifier(node.expression) && node.expression.text === "require") ||
      node.expression.kind === ts.SyntaxKind.ImportKeyword)
  ) {
    const mod = getStaticString(node.arguments[0]);
    if (mod && isBannedLlmSpecifier(mod)) {
      violations.push({
        rule: "forbidden_llm_sdk",
        message: `Forbidden LLM SDK import "${mod}" in deterministic test script.`,
        ...getLocation(sourceFile, node),
      });
    }
  }

  // 2. Forbid absolute http:// or https:// URLs in string/template literals
  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    if (/https?:\/\//i.test(node.text)) {
      violations.push({
        rule: "absolute_url_forbidden",
        message: `Absolute URL "${node.text}" is forbidden; use relative paths with baseURL.`,
        ...getLocation(sourceFile, node),
      });
    }
  }

}

export function lintSnippetFile(filePath: string, source = readFileSync(filePath, "utf8")): CheckViolation[] {
  const ast = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations: CheckViolation[] = [];
  function visit(node: ts.Node) {
    checkDeterministicNode(ast, node, violations);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return violations.map(v => ({ ...v, message: filePath + ": " + v.message }));
}

export function checkReferencedSnippets(result: CheckResult, specPath: string, snippetsDir: string): CheckResult {
  if (existsSync(specPath)) {
    try {
      for (const snippet of collectTransitiveSnippets(specPath, snippetsDir)) {
        result.violations.push(...lintSnippetFile(snippet.filePath, snippet.content));
      }
    } catch (error) {
      result.violations.push({ rule: "snippet_resolution", message: String(error) });
    }
  }
  return { ...result, ok: result.violations.length === 0 };
}

/**
 * Performs shallow AST and structural validation on a single case YAML + `.spec.ts` pair.
 */
export function checkCase(
  caseYaml: CaseYaml,
  specSource: string,
  options?: CheckCaseOptions,
): CheckResult {
  const violations: CheckViolation[] = [];
  const caseId =
    typeof (caseYaml as { id?: unknown })?.id === "string"
      ? (caseYaml as { id: string }).id
      : "<unknown>";

  if (!validateCaseYaml(caseYaml)) {
    violations.push({
      rule: "invalid_case_yaml",
      message: `Case YAML schema invalid: ${formatAjvErrors(validateCaseYaml.errors)}`,
    });
    return { ok: false, caseId, filePath: options?.filePath, violations };
  }

  // Validate YAML step uniqueness and expected mappings
  const stepMap = new Map<string, StepKind>();
  for (const step of caseYaml.steps) {
    if (stepMap.has(step.no)) {
      violations.push({
        rule: "duplicate_yaml_step",
        stepNo: step.no,
        message: `Duplicate step number "${step.no}" in YAML steps.`,
      });
    }
    stepMap.set(step.no, step.kind);
  }

  const expectedCountByStep = new Map<string, number>();
  for (const exp of caseYaml.expected) {
    if (exp.matcher === "toContainKeywords") {
      try {
        keywords(exp.value);
      } catch {
        violations.push({ rule: "invalid_keywords", stepNo: exp.step, message: "Expected non-empty keywords" });
      }
    }
    const kind = stepMap.get(exp.step);
    if (!kind) {
      violations.push({
        rule: "expected_unknown_step",
        stepNo: exp.step,
        message: `Expected entry references unknown step "${exp.step}".`,
      });
    } else if (kind !== "assert") {
      violations.push({
        rule: "expected_on_action_step",
        stepNo: exp.step,
        message: `Expected entry references step "${exp.step}" which has kind "${kind}" instead of "assert".`,
      });
    }
    expectedCountByStep.set(exp.step, (expectedCountByStep.get(exp.step) ?? 0) + 1);
  }

  for (const step of caseYaml.steps) {
    if (step.kind === "assert" && (expectedCountByStep.get(step.no) ?? 0) === 0) {
      violations.push({
        rule: "missing_expected_for_assert",
        stepNo: step.no,
        message: `Assert step "${step.no}" must have at least one matching entry in YAML expected.`,
      });
    }
  }

  if (caseYaml.automation === "manual") {
    return {
      ok: violations.length === 0,
      caseId: caseYaml.id,
      filePath: options?.filePath,
      violations,
    };
  }

  if (!specSource.trim()) {
    violations.push({
      rule: "missing_spec_source",
      message: `Automated case "${caseYaml.id}" is missing .spec.ts source.`,
    });
    return { ok: false, caseId: caseYaml.id, filePath: options?.filePath, violations };
  }

  const sourceFile = ts.createSourceFile(
    options?.filePath ?? `${caseYaml.id}.spec.ts`,
    specSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const seenSpecSteps = new Set<string>();
  const seenStepOrder: Array<{ stepNo: string; line: number; column: number }> = [];
  const assertStepCallCounts = new Map<string, number>();
  const outerLocatorVars = new Set<string>();

  interface TraversalContext {
    stepNo: string | null;
    stepKind: StepKind | null;
    inAfterEach: boolean;
  }

  const visit = (node: ts.Node, ctx: TraversalContext): void => {
    checkDeterministicNode(sourceFile, node, violations);

    // 3. Forbid cross-step let/var outside test.step (and outside afterEach)
    if (ts.isVariableStatement(node)) {
      const flags = node.declarationList.flags;
      const isConst = (flags & ts.NodeFlags.Const) !== 0;
      if (!isConst && ctx.stepNo === null && !ctx.inAfterEach) {
        violations.push({
          rule: "cross_step_mutable_var",
          message: "Do not declare mutable `let`/`var` variables outside `test.step`.",
          ...getLocation(sourceFile, node),
        });
      }

      if (ctx.stepNo === null) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.initializer) {
            const initExpr = unwrapExpression(decl.initializer);
            if (isTestStepCall(initExpr)) {
              const stepTitle = getStaticString(initExpr.arguments[0]);
              if (stepTitle && stepMap.get(stepTitle) === "action" && actionStepReturnsLocator(initExpr)) {
                outerLocatorVars.add(decl.name.text);
              }
            } else if (containsLocatorCall(initExpr)) {
              outerLocatorVars.add(decl.name.text);
            }
          }
        }
      }
    }

    // 4. Track test.afterEach
    if (isTestAfterEachCall(node)) {
      for (const arg of node.arguments) {
        visit(arg, { ...ctx, inAfterEach: true });
      }
      return;
    }

    // 5. Handle test.step('<no>', ...)
    if (isTestStepCall(node)) {
      const stepNo = getStaticString(node.arguments[0]);
      if (stepNo === null) {
        violations.push({
          rule: "dynamic_step_title",
          message: "`test.step` first argument must be a static step number string.",
          ...getLocation(sourceFile, node),
        });
        return;
      }

      const kind = stepMap.get(stepNo);
      if (!kind) {
        violations.push({
          rule: "unknown_step_in_spec",
          stepNo,
          message: `Step "${stepNo}" in .spec.ts does not exist in YAML steps.`,
          ...getLocation(sourceFile, node),
        });
      } else if (seenSpecSteps.has(stepNo)) {
        violations.push({
          rule: "duplicate_step_in_spec",
          stepNo,
          message: `Duplicate \`test.step("${stepNo}", ...)\` in .spec.ts.`,
          ...getLocation(sourceFile, node),
        });
      } else {
        seenSpecSteps.add(stepNo);
        seenStepOrder.push({ stepNo, ...getLocation(sourceFile, node) });
      }

      if (kind === "action" && actionStepReturnsLocator(node)) {
        violations.push({
          rule: "locator_from_action_step",
          stepNo,
          message: `\`kind: action\` step "${stepNo}" must not return a Playwright locator.`,
          ...getLocation(sourceFile, node),
        });
      }

      const nextCtx: TraversalContext = {
        stepNo,
        stepKind: kind ?? null,
        inAfterEach: ctx.inAfterEach,
      };
      for (const arg of node.arguments) {
        visit(arg, nextCtx);
      }
      return;
    }

    // 6. Inspect expect(...) and assertStep(...) calls
    if (ts.isCallExpression(node)) {
      if (isExpectCall(node)) {
        if (ctx.stepKind !== "assert") {
          violations.push({
            rule: "expect_outside_assert_step",
            stepNo: ctx.stepNo ?? undefined,
            message: "`expect(...)` is forbidden outside a `kind: assert` `test.step`.",
            ...getLocation(sourceFile, node),
          });
        }
      }

      if (
        ts.isPropertyAccessExpression(node.expression) &&
        EXPECT_ASSERT_MATCHERS.has(node.expression.name.text) &&
        node.arguments.some((arg) => isLiteralValueNode(arg))
      ) {
        // Check if chained on expect(...)
        let root: ts.Expression = node.expression.expression;
        while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root)) {
          if (ts.isCallExpression(root)) {
            if (isExpectCall(root)) {
              violations.push({
                rule: "literal_expected_in_script",
                stepNo: ctx.stepNo ?? undefined,
                message: `Literal expected value in \`.${node.expression.name.text}(...)\` is forbidden; expected values must live in YAML.`,
                ...getLocation(sourceFile, node),
              });
              break;
            }
            root = root.expression;
          } else {
            root = root.expression;
          }
        }
      }

      if (isAssertStepCall(node)) {
        if (ctx.stepKind !== "assert" || !ctx.stepNo) {
          violations.push({
            rule: "assert_step_outside_assert",
            stepNo: ctx.stepNo ?? undefined,
            message: "`assertStep(...)` may only be called inside a `kind: assert` `test.step`.",
            ...getLocation(sourceFile, node),
          });
        } else {
          assertStepCallCounts.set(ctx.stepNo, (assertStepCallCounts.get(ctx.stepNo) ?? 0) + 1);
          const arg0 = getStaticString(node.arguments[0]);
          if (arg0 !== ctx.stepNo) {
            violations.push({
              rule: "assert_step_number_mismatch",
              stepNo: ctx.stepNo,
              message: `\`assertStep\` first argument must be "${ctx.stepNo}".`,
              ...getLocation(sourceFile, node),
            });
          }
          if (node.arguments.length !== 2) {
            violations.push({
              rule: "literal_expected_in_script",
              stepNo: ctx.stepNo,
              message: "`assertStep` must take exactly 2 arguments `(stepNo, target)` with no inline expected literals.",
              ...getLocation(sourceFile, node),
            });
          }
          const targetArg = node.arguments[1];
          if (targetArg && ts.isIdentifier(targetArg) && outerLocatorVars.has(targetArg.text)) {
            violations.push({
              rule: "locator_from_outside_or_action",
              stepNo: ctx.stepNo,
              message: `UI locator "${targetArg.text}" must be constructed directly inside \`kind: assert\`, not returned from \`kind: action\` or declared outside.`,
              ...getLocation(sourceFile, targetArg),
            });
          }
        }
      }
    }

    ts.forEachChild(node, (child) => visit(child, ctx));
  };

  visit(sourceFile, { stepNo: null, stepKind: null, inAfterEach: false });

  // Verify every YAML step appears in .spec.ts and every assert step has exactly 1 assertStep call
  for (const step of caseYaml.steps) {
    if (!seenSpecSteps.has(step.no)) {
      violations.push({
        rule: "missing_step_in_spec",
        stepNo: step.no,
        message: `YAML step "${step.no}" is missing from .spec.ts \`test.step\`.`,
      });
    }
    if (step.kind === "assert") {
      const count = assertStepCallCounts.get(step.no) ?? 0;
      if (count === 0) {
        violations.push({
          rule: "missing_assert_step_call",
          stepNo: step.no,
          message: `\`kind: assert\` step "${step.no}" must call \`assertStep("${step.no}", ...)\` once.`,
        });
      } else if (count > 1) {
        violations.push({
          rule: "multiple_assert_step_calls",
          stepNo: step.no,
          message: `\`kind: assert\` step "${step.no}" must call \`assertStep\` exactly once (found ${count}).`,
        });
      }
    }
  }

  // Verify test.step appearance order matches YAML steps order
  const yamlIndexByStep = new Map(caseYaml.steps.map((s, idx) => [s.no, idx]));
  let maxSeenYamlIdx = -1;
  for (const seen of seenStepOrder) {
    const yamlIdx = yamlIndexByStep.get(seen.stepNo);
    if (yamlIdx === undefined) continue;
    if (yamlIdx < maxSeenYamlIdx) {
      violations.push({
        rule: "step_order_mismatch",
        stepNo: seen.stepNo,
        line: seen.line,
        column: seen.column,
        message: `Step "${seen.stepNo}" in .spec.ts is out of order relative to YAML steps (${caseYaml.steps.map((s) => s.no).join(" -> ")}).`,
      });
    } else {
      maxSeenYamlIdx = yamlIdx;
    }
  }

  const assertHash = computeAssertHash(caseYaml, specSource);

  if (options?.requireApproval && !options.approval) {
    violations.push({
      rule: "missing_approval",
      message: `Case "${caseYaml.id}" has no approval record.`,
    });
  } else if (options?.approval && options.approval.assert_hash !== assertHash) {
    violations.push({
      rule: "approval_hash_mismatch",
      message: `Approval assert_hash mismatch for "${caseYaml.id}": expected ${assertHash}, got ${options.approval.assert_hash}.`,
    });
  }

  return {
    ok: violations.length === 0,
    caseId: caseYaml.id,
    filePath: options?.filePath,
    assertHash,
    violations,
  };
}

/**
 * Checks all cases under `<rootDir>/cases/` (or a specific `<project>` subdirectory).
 */
export function checkProjectCases(
  rootDir: string,
  options?: CheckProjectOptions,
): CheckResult[] {
  const casesRoot = join(rootDir, "cases");
  if (!existsSync(casesRoot)) {
    return [];
  }

  const projectDirs = options?.project
    ? [options.project]
    : readdirSync(casesRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);

  const results: CheckResult[] = [];

  for (const projectName of projectDirs) {
    const projDir = join(casesRoot, projectName);
    if (!existsSync(projDir)) continue;

    for (const yamlPath of caseFiles(projDir)) {
      const stem = basename(yamlPath).replace(/\.ya?ml$/, "");
      const specPath = join(dirname(yamlPath), `${stem}.spec.ts`);
      const approvalPath = join(rootDir, "approvals", projectName, `${stem}.json`);

      let caseYaml: CaseYaml;
      try {
        caseYaml = readYamlWithFallback<CaseYaml>(yamlPath);
      } catch (err) {
        results.push({
          ok: false,
          caseId: stem,
          filePath: yamlPath,
          violations: [
            {
              rule: "yaml_parse_error",
              message: err instanceof Error ? err.message : String(err),
            },
          ],
        });
        continue;
      }

      let specSource = "";
      if (existsSync(specPath)) {
        specSource = readFileSync(specPath, "utf8");
      }

      let approval: ApprovalJson | null = null;
      if (existsSync(approvalPath)) {
        try {
          const parsedApproval = readJson<unknown>(approvalPath);
          if (validateApprovalJson(parsedApproval)) {
            approval = parsedApproval;
          } else {
            results.push({
              ok: false,
              caseId: caseYaml.id ?? stem,
              filePath: yamlPath,
              violations: [
                {
                  rule: "invalid_approval_json",
                  message: formatAjvErrors(validateApprovalJson.errors),
                },
              ],
            });
            continue;
          }
        } catch (err) {
          results.push({
            ok: false,
            caseId: caseYaml.id ?? stem,
            filePath: yamlPath,
            violations: [
              {
                rule: "approval_read_error",
                message: err instanceof Error ? err.message : String(err),
              },
            ],
          });
          continue;
        }
      }

      const result = checkCase(caseYaml, specSource, {
        filePath: yamlPath, approval, requireApproval: options?.requireApproval,
      });
      results.push(options?.kbDir && caseYaml.automation !== "manual"
        ? checkReferencedSnippets(result, specPath, join(options.kbDir, projectName, "snippets")) : result);
    }
  }

  return results;
}
