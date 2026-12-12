import assert from "node:assert/strict";
import ts from "typescript";
import { gen, type Gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { computeAssertHash, computeContentHash } from "../../src/core/hash.ts";
import type { CaseExpected, CaseStep, CaseYaml, StepKind } from "../../src/core/schemas.ts";
import { makeCase } from "../helpers/case-fixture.ts";

const ROLES = ["admin", "auditor", "reader"] as const;
const TIMEOUTS = [100, 5000, 120000] as const;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const jsonValue: Gen<Json> = gen.recursive<Json>(
  gen.oneOf(gen.int({ min: 0, max: 9 }), gen.string({ maxLength: 6 }), gen.bool(), gen.constant(null)),
  self => gen.oneOf(
    gen.array(self, { maxLength: 3 }),
    gen.dictionary(gen.string({ minLength: 1, maxLength: 2 }), self, { maxLength: 3 }),
  ),
);

const entry = (assertNos: readonly string[]): Gen<CaseExpected> =>
  gen.tuple(
    gen.int({ min: 0, max: 9 }),
    gen.constantFrom("toHaveCount", "toHaveText", "toBeHidden", "toBe"),
    gen.option(gen.constantFrom("#total", "status"), { nil: undefined }),
    gen.option(jsonValue, { nil: undefined }),
    gen.option(gen.constantFrom(...TIMEOUTS), { nil: undefined }),
  ).map(([pick, matcher, target, value, timeout_ms]) => ({
    step: assertNos[pick % assertNos.length],
    matcher,
    ...(target === undefined ? {} : { target }),
    ...(value === undefined ? {} : { value }),
    ...(timeout_ms === undefined ? {} : { timeout_ms }),
  }));

/** Cases of one to three steps; expected entries hang on assert steps only. */
const caseGen: Gen<CaseYaml> = gen
  .array(gen.constantFrom<StepKind>("action", "assert"), { minLength: 1, maxLength: 3 })
  .flatMap(kinds => {
    const steps: CaseStep[] = kinds.map((kind, i) => ({ no: `S${i + 1}`, kind, text: `step ${i}` }));
    const assertNos = steps.filter(s => s.kind === "assert").map(s => s.no);
    const expected = assertNos.length
      ? gen.array(entry(assertNos), { maxLength: 3 })
      : gen.constant<CaseExpected[]>([]);
    const extraRoles = gen.option(
      gen.uniqueArray(gen.constantFrom(...ROLES), { minLength: 1, maxLength: 3 }),
      { nil: undefined },
    );
    return gen.tuple(expected, extraRoles).map(([expected, extra_roles]) => makeCase({
      id: "c0", project: "crm", steps, expected,
      ...(extra_roles === undefined ? {} : { extra_roles }),
    }));
  });

const ACTION_STATEMENTS = [
  'await page.goto("/orders");',
  'await page.locator("#search").fill("keyword");',
  'await page.getByRole("button", { name: "Save" }).click();',
  'const response = await request.get("/api/orders");',
] as const;

/** An assert statement and edits of it; a `spaceOnly` edit differs from `base` only inside a string. */
interface AssertForm {
  base: string;
  edits: readonly { code: string; spaceOnly?: true }[];
}
const ASSERT_FORMS: readonly AssertForm[] = [
  {
    base: 'await assertStep("<no>", page.locator("#a0"));',
    edits: [{ code: 'await assertStep("<no>", page.locator("#a1"));' }],
  },
  {
    base: 'await expect(page.locator("#a0")).toHaveText("hello world");',
    edits: [
      { code: 'await expect(page.locator("#a0")).toHaveText("hello world!");' },
      { code: 'await expect(page.locator("#a0")).toHaveValue("hello world");' },
      { code: 'await expect(page.locator("#a0")).toHaveText("hello  world");', spaceOnly: true },
    ],
  },
  {
    base: 'await expect(page.locator("#a0")).toHaveCount(2);',
    edits: [{ code: 'await expect(page.locator("#a0")).toHaveCount(3);' }],
  },
];

interface Plan { forms: readonly number[]; edits: readonly number[] }

function statement(step: CaseStep, form: number, edit: number): string {
  if (step.kind === "action") return ACTION_STATEMENTS[form % ACTION_STATEMENTS.length];
  const { base, edits } = ASSERT_FORMS[form % ASSERT_FORMS.length];
  return (edit === 0 ? base : edits[(edit - 1) % edits.length].code).replaceAll("<no>", step.no);
}

function tokenize(code: string): string[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, code);
  const tokens: string[] = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    tokens.push(scanner.getTokenText());
  }
  return tokens;
}

/** The spec of a case: every step wrapped in `test.step`, as a flat list of tokens. */
function tokens(caseYaml: CaseYaml, plan: Plan): string[] {
  const out = tokenize('import { test, expect } from "ai-tester/fixtures";\ntest("c0", async ({ page, assertStep }) => {');
  caseYaml.steps.forEach((step, i) => out.push(
    ...tokenize(`await test.step("${step.no}", async () => {`),
    ...tokenize(statement(step, plan.forms[i], plan.edits[i])),
    ...tokenize("});"),
  ));
  out.push(...tokenize("});"));
  return out;
}

const planOf = (caseYaml: CaseYaml, forms: readonly number[]): Plan =>
  ({ forms, edits: caseYaml.steps.map(() => 0) });

/** Whitespace and comments that may sit between two tokens; index 0 is no separator at all. */
const TRIVIA = ["", " ", "\n", "\t ", "/* c */", "// note\n", " /* a\nb */ ", "\r\n"] as const;
/** Trivia without a line terminator, for the one gap a line break would change the program. */
const INLINE = ["", " ", "\t ", "/* c */", " /* c */ "] as const;

const WORD_CHAR = /[\w$]/;
/** Two tokens written with nothing between them join into one only where word characters touch. */
const joinsTokens = (left: string | undefined, right: string): boolean =>
  WORD_CHAR.test(left?.at(-1) ?? "") && WORD_CHAR.test(right);

type Gap = "mandatory" | "inline" | "free";

/** Gap i precedes token i; the last gap follows the final token. */
function gapKind(tokens: readonly string[], i: number): Gap {
  const previous: string | undefined = tokens[i - 1];
  if (previous === undefined) return "free";
  if (joinsTokens(previous, tokens[i])) return "mandatory";
  // A line break between `async` and `(` turns the arrow function into something else.
  return previous === "async" && tokens[i] === "(" ? "inline" : "free";
}

const trivia = (kind: Gap, choice: number): string => {
  if (kind === "mandatory") return TRIVIA[choice === 0 ? 1 : choice];
  return kind === "inline" ? INLINE[choice % INLINE.length] : TRIVIA[choice];
};
const separated = (kind: Gap, choice: number): boolean =>
  kind === "mandatory" || (kind === "inline" ? choice % INLINE.length > 0 : choice > 0);

function render(tokens: readonly string[], laid: readonly number[]): string {
  const body = tokens.map((token, i) => trivia(gapKind(tokens, i), laid[i]) + token);
  return body.join("") + trivia("free", laid[tokens.length]);
}

/** Rewrites every separator to other trivia (rotation `by`); where there was a separator one remains. */
function relayout(tokens: readonly string[], laid: readonly number[], by: number): number[] {
  const rotate = (value: number, size: number, offset: number): number =>
    value === 0 ? 0 : 1 + ((value - 1 + offset) % size);
  return laid.map((choice, i) => {
    const kind = gapKind(tokens, i);
    if (kind === "mandatory") return rotate(choice === 0 ? 1 : choice, TRIVIA.length - 1, by);
    if (kind === "inline") return rotate(choice % INLINE.length, INLINE.length - 1, ((by - 1) % (INLINE.length - 2)) + 1);
    return rotate(choice, TRIVIA.length - 1, by);
  });
}

/** A case, a choice of statements and a layout: everything a spec is built from. */
const specs = caseGen.flatMap(caseYaml => {
  const forms = gen.array(gen.int({ min: 0, max: 9 }), { minLength: caseYaml.steps.length, maxLength: caseYaml.steps.length });
  return forms.flatMap(chosen => {
    const gaps = tokens(caseYaml, planOf(caseYaml, chosen)).length + 1;
    const layout = gen.array(gen.int({ min: 0, max: TRIVIA.length - 1 }), { minLength: gaps, maxLength: gaps });
    return layout.map(laid => ({ caseYaml, forms: chosen, laid }));
  });
});

/** One spec under two layouts: the second changes whitespace and comments, adds trivia at both ends, and keeps every separator. */
const reformats: Gen<{ caseYaml: CaseYaml; first: string; second: string }> = specs.flatMap(({ caseYaml, forms, laid }) =>
  gen.tuple(gen.int({ min: 1, max: TRIVIA.length - 2 }), gen.int({ min: 0, max: TRIVIA.length - 1 }), gen.int({ min: 0, max: TRIVIA.length - 1 }))
    .map(([by, lead, trail]) => {
      const spec = tokens(caseYaml, planOf(caseYaml, forms));
      return {
        caseYaml,
        first: render(spec, laid),
        second: TRIVIA[lead] + render(spec, relayout(spec, laid, by)) + TRIVIA[trail],
      };
    }));

const BOTH_HASHES = [computeAssertHash, computeContentHash] as const;

const ONE_ASSERT_STEP = makeCase({
  id: "c0", project: "crm",
  steps: [{ no: "S1", kind: "assert", text: "total" }],
  expected: [{ step: "S1", matcher: "toHaveText", value: "hello world" }],
});

function assertReformatKeepsHashes({ caseYaml, first, second }: { caseYaml: CaseYaml; first: string; second: string }): void {
  for (const hash of BOTH_HASHES) {
    assert.equal(hash(caseYaml, second), hash(caseYaml, first), `${hash.name} changed although only whitespace and comments differ`);
  }
  const asSnippet = [{ name: "helper", content: first }];
  assert.equal(
    computeContentHash(caseYaml, 'import { helper } from "#snippets/helper";', [{ name: "helper", content: second }]),
    computeContentHash(caseYaml, 'import { helper } from "#snippets/helper";', asSnippet),
    "computeContentHash changed although the snippet differs only in whitespace and comments",
  );
}

propTest("reformatting a spec or a snippet never changes either hash", property(reformats, assertReformatKeepsHashes).xfailExample([{
  // Known defect A: whitespace tokens are dropped instead of normalized, so a separator that is
  // added between two tokens (`import{` -> `import {`) changes the content hash.
  caseYaml: ONE_ASSERT_STEP,
  first: 'import{test}from "ai-tester/fixtures";',
  second: 'import {test}from "ai-tester/fixtures";',
}]));

type What = "timeout_ms" | "an expected value" | "an assert block";
interface Change {
  what: What;
  before: readonly [CaseYaml, string];
  after: readonly [CaseYaml, string];
  spaceOnly: boolean;
}

function applyChange(caseYaml: CaseYaml, forms: readonly number[], laid: readonly number[], kind: number, p: number, q: number): Change {
  const spec = tokens(caseYaml, planOf(caseYaml, forms));
  const before: Change["before"] = [caseYaml, render(spec, laid)];
  const assertSteps = caseYaml.steps.flatMap((step, i) => (step.kind === "assert" ? [i] : []));
  if (kind === 2 && assertSteps.length) {
    const step = assertSteps[p % assertSteps.length];
    const { edits } = ASSERT_FORMS[forms[step] % ASSERT_FORMS.length];
    const edit = edits[q % edits.length];
    const editsPlan = caseYaml.steps.map((_, i) => (i === step ? edits.indexOf(edit) + 1 : 0));
    return {
      what: "an assert block",
      before,
      after: [caseYaml, render(tokens(caseYaml, { forms, edits: editsPlan }), laid)],
      spaceOnly: Boolean(edit.spaceOnly),
    };
  }
  // Nothing to edit on the expected list: a new entry is added instead of patching one.
  const index = p % Math.max(1, caseYaml.expected.length);
  const patched = (fields: Partial<CaseExpected>): CaseExpected[] => caseYaml.expected.length
    ? caseYaml.expected.map((e, i) => (i === index ? { ...e, ...fields } : e))
    : [{ step: caseYaml.steps[0].no, matcher: "toBe", ...fields }];
  if (kind === 0) {
    const current = caseYaml.expected[index]?.timeout_ms;
    const timeout_ms = TIMEOUTS[(q + (current === TIMEOUTS[q % TIMEOUTS.length] ? 1 : 0)) % TIMEOUTS.length];
    return { what: "timeout_ms", before, after: [{ ...caseYaml, expected: patched({ timeout_ms }) }, before[1]], spaceOnly: false };
  }
  const old: Json = (caseYaml.expected[index]?.value ?? "x") as Json;
  const value: Json = q % 2 ? [old] : { v: old };
  return { what: "an expected value", before, after: [{ ...caseYaml, expected: patched({ value }) }, before[1]], spaceOnly: false };
}

function assertHashesSeeChange({ what, before, after }: Change): void {
  for (const hash of BOTH_HASHES) {
    assert.notEqual(hash(after[0], after[1]), hash(before[0], before[1]), `${hash.name} ignored a changed ${what}`);
  }
}

const changes = specs.flatMap(({ caseYaml, forms, laid }) =>
  gen.tuple(gen.int({ min: 0, max: 2 }), gen.int({ min: 0, max: 9 }), gen.int({ min: 0, max: 9 }))
    .map(([kind, p, q]) => applyChange(caseYaml, forms, laid, kind, p, q)));

propTest("a changed timeout, expected value or assert block is visible in both hashes", property(changes, (change, cx) => {
  // Known defect B is left out of the random range and pinned by the expected-failure example below.
  cx.assume(!change.spaceOnly);
  assertHashesSeeChange(change);
}).xfailExample([{
  // Known defect B: the whitespace collapse runs over string literals too, so an expected string
  // that gains a space inside an assert block keeps its approval hash.
  what: "an assert block",
  before: [ONE_ASSERT_STEP, 'await test.step("S1", async () => { await expect(page.locator("#name")).toHaveText("hello world"); });'],
  after: [ONE_ASSERT_STEP, 'await test.step("S1", async () => { await expect(page.locator("#name")).toHaveText("hello  world"); });'],
  spaceOnly: true,
}]));

propTest("the order of extra roles never changes the content hash, a different role set does", property(
  gen.tuple(gen.uniqueArray(gen.constantFrom(...ROLES), { minLength: 1 }), gen.int({ min: 0, max: 2 })),
  ([roles, shift]) => {
    const split = shift % roles.length;
    const base = makeCase({ id: "c0", project: "crm", extra_roles: [...roles] });
    const rotated = [...roles.slice(split), ...roles.slice(0, split)];
    assert.equal(computeContentHash({ ...base, extra_roles: rotated }), computeContentHash(base));
    const outsider = ROLES.find(role => !roles.includes(role));
    const changed = outsider ? [...roles, outsider] : roles.slice(0, -1);
    assert.notEqual(computeContentHash({ ...base, extra_roles: changed }), computeContentHash(base), "another role set is another case");
  },
));

const snippetNames = gen.uniqueArray(gen.int({ min: 0, max: 4 }).map(i => "s" + i), { maxLength: 3 });

propTest("snippet order and container shape never change the content hash", property(
  snippetNames.flatMap(names =>
    gen.array(gen.string({ maxLength: 12 }), { minLength: names.length, maxLength: names.length })
      .map(contents => names.map((name, i) => [name, contents[i]] as const))),
  snippets => {
    const kase = makeCase({ id: "c0", project: "crm" });
    const asArray = snippets.map(([name, content]) => ({ name, content }));
    const expected = computeContentHash(kase, 'import { s } from "#snippets/s0";', asArray);
    assert.equal(computeContentHash(kase, 'import { s } from "#snippets/s0";', [...asArray].reverse()), expected);
    assert.equal(computeContentHash(kase, 'import { s } from "#snippets/s0";', new Map(snippets)), expected);
    assert.equal(computeContentHash(kase, 'import { s } from "#snippets/s0";', Object.fromEntries(snippets)), expected);
  },
));
