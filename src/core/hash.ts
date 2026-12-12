import { createHash } from "node:crypto";
import ts from "typescript";
import type { CaseYaml } from "./schemas.ts";

export interface AssertStepBlock {
  stepNo: string;
  code: string;
}

export type TransitiveSnippetsInput =
  | Record<string, string>
  | Map<string, string>
  | ReadonlyArray<{ name: string; content: string }>;

/**
 * Strips comments (preserving string/template literals) and normalizes whitespace
 * so formatting differences do not affect assertion or content hashes.
 */
export function normalizeScript(code: string): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, code);
  const parts: string[] = [];
  let token = scanner.scan();

  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      parts.push(" ");
    } else if (
      token === ts.SyntaxKind.WhitespaceTrivia ||
      token === ts.SyntaxKind.NewLineTrivia
    ) {
      parts.push(" ");
    } else if (token === ts.SyntaxKind.ConflictMarkerTrivia) {
      // Ignore conflict markers if encountered
    } else {
      parts.push(scanner.getTokenText());
    }

    if (token === ts.SyntaxKind.CloseBraceToken) {
      // Check if we are inside a template expression? No, simple scan handles standard tokens;
      // use source-based comment stripping when template spans exist to avoid rescanning edge cases.
    }
    token = scanner.scan();
  }

  return parts.join("").replaceAll(/\s+/g, " ").trim();
}

function getStringLiteralValue(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function isTestStepCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const expr = node.expression;
  if (!ts.isPropertyAccessExpression(expr)) return false;
  return (
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "test" &&
    expr.name.text === "step"
  );
}

/**
 * Extracts and normalizes `test.step('<no>', ...)` code blocks corresponding to
 * `kind: assert` steps in `caseYaml`, ordered by `caseYaml.steps`.
 */
export function extractAssertStepBlocks(
  specSource: string,
  caseYaml: CaseYaml,
): AssertStepBlock[] {
  const assertStepNos = new Set(
    caseYaml.steps.filter((s) => s.kind === "assert").map((s) => s.no),
  );
  if (assertStepNos.size === 0) {
    return [];
  }

  const sourceFile = ts.createSourceFile(
    "case.spec.ts",
    specSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const found = new Map<string, string[]>();

  const visit = (node: ts.Node): void => {
    if (isTestStepCall(node)) {
      const stepNo = getStringLiteralValue(node.arguments[0]);
      if (stepNo !== null && assertStepNos.has(stepNo)) {
        const rawBlock = specSource.slice(node.getStart(sourceFile), node.getEnd());
        const normalized = normalizeScript(rawBlock);
        const list = found.get(stepNo) ?? [];
        list.push(normalized);
        found.set(stepNo, list);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  const blocks: AssertStepBlock[] = [];
  for (const step of caseYaml.steps) {
    if (step.kind !== "assert") continue;
    const codes = found.get(step.no) ?? [];
    for (const code of codes) {
      blocks.push({ stepNo: step.no, code });
    }
  }
  return blocks;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalizeValue(v);
      }
    }
    return out;
  }
  return value;
}

function sha256Hex(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalizeValue(payload)))
    .digest("hex");
}

/**
 * Computes the assertion hash over normalized `steps[].{no, kind}`, `expected`,
 * and `kind: assert` `test.step` code blocks. Changes to `kind: action` steps
 * do not alter this hash.
 */
export function computeAssertHash(caseYaml: CaseYaml, specSource: string): string {
  const normalizedSteps = caseYaml.steps.map((s) => ({
    no: s.no,
    kind: s.kind,
  }));

  const assertBlocks = extractAssertStepBlocks(specSource, caseYaml);

  return sha256Hex({
    steps: normalizedSteps,
    flow: caseYaml.flow,
    expected: normalizeExpected(caseYaml),
    assertBlocks,
  });
}

function normalizeExpected(caseYaml: CaseYaml) {
  return caseYaml.expected.map((e) => ({
    step: e.step, target: e.target ?? null, matcher: e.matcher,
    value: e.value === undefined ? null : canonicalizeValue(e.value),
    timeout_ms: e.timeout_ms,
  }));
}

function normalizeSnippetsList(
  transitiveSnippets: TransitiveSnippetsInput,
): Array<{ name: string; code: string }> {
  const entries: Array<[string, string]> = [];
  if (Array.isArray(transitiveSnippets)) {
    for (const item of transitiveSnippets) {
      entries.push([item.name, item.content]);
    }
  } else if (transitiveSnippets instanceof Map) {
    for (const [k, v] of transitiveSnippets.entries()) {
      entries.push([k, v]);
    }
  } else {
    for (const [k, v] of Object.entries(transitiveSnippets as Record<string, string>)) {
      entries.push([k, v]);
    }
  }

  return entries
    .map(([name, content]) => ({
      name,
      code: normalizeScript(content),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Computes the deduplication content hash for a case, excluding `id`, `owner`,
 * `title`, `requirement`, `priority`, and `status`, while including normalized
 * script and recursively referenced `#snippets/` content.
 */
export function computeContentHash(
  caseYaml: CaseYaml,
  specSource: string,
  transitiveSnippets: TransitiveSnippetsInput = {},
): string {
  return sha256Hex({
    project: caseYaml.project,
    node: caseYaml.node,
    method: caseYaml.method,
    automation: caseYaml.automation,
    account_role: caseYaml.account_role ?? null,
    extra_roles: caseYaml.extra_roles?.toSorted(),
    preconditions: caseYaml.preconditions,
    pict: caseYaml.pict ?? null,
    steps: caseYaml.steps,
    flow: caseYaml.flow,
    expected: normalizeExpected(caseYaml),
    spec: normalizeScript(specSource),
    snippets: normalizeSnippetsList(transitiveSnippets),
  });
}
