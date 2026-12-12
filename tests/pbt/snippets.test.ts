import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { collectTransitiveSnippetsFromNames } from "../../src/core/snippet-dependencies.ts";
import {
  extractSnippetImports,
  normalizeSnippetFileName,
  resolveSnippetSpecifier,
} from "../../src/core/snippets-hook.ts";

interface Ref {
  name: string;
  form: number;
  ext: boolean;
  noise: boolean;
}

const nameGen = gen.int({ min: 0, max: 3 }).map(i => "s" + i);
const refsGen = gen.array(
  gen.record({ name: nameGen, form: gen.int({ min: 0, max: 2 }), ext: gen.bool(), noise: gen.bool() }),
  { maxLength: 6 },
);

/** Source text that mentions snippets the way a spec or another snippet does. */
function buildSource(refs: ReadonlyArray<Ref>): string {
  const lines: string[] = [];
  for (const ref of refs) {
    if (ref.noise) {
      lines.push(
        'import { readFileSync } from "node:fs";',
        'import { helper } from "./helper.ts";',
        '// import "#snippets/ghost";',
        '/* export * from "#snippets/ghost"; */',
        'const sample = "#snippets/ghost";',
        'const picked = pick("#snippets/ghost");',
      );
    }
    const specifier = `#snippets/${ref.name}${ref.ext ? ".ts" : ""}`;
    if (ref.form === 0) lines.push(`import { value } from "${specifier}";`);
    else if (ref.form === 1) lines.push(`const load = () => import("${specifier}");`);
    else lines.push(`export * from "${specifier}";`);
  }
  return lines.join("\n");
}

propTest("snippet references are extracted once per name in first-seen order, noise ignored", property(refsGen, refs => {
  const expected: string[] = [];
  for (const ref of refs) if (!expected.includes(ref.name)) expected.push(ref.name);
  assert.deepEqual(extractSnippetImports(buildSource(refs)), expected);
}));

propTest("a non-snippet specifier resolves to nothing", property(gen.string({ maxLength: 8 }), text => {
  const ctx = { mode: "package" as const, packageDir: tmpdir() };
  const prefixless = text.replaceAll("#snippets/", "");
  assert.equal(resolveSnippetSpecifier(prefixless, "C:/work/cases/shop/a.spec.ts", ctx), null);
}));

const SNIPPETS_DIR = resolve(tmpdir(), "aitest-snippets");

const PIECES = ["a", "b-1", "..", ".", "/", "\\", ":", "C:", ".ts", ""];

/** A specifier is rejected exactly when it is empty, escapes with `..`, is absolute, or contains `\` or `:`. */
function escapes(name: string): boolean {
  return name === "" || name.includes("..") || isAbsolute(name) || /[\\:]/.test(name);
}

const EXTENSIONS = [".ts", ".mts", ".js", ".mjs"];

const badNameGen = gen.array(gen.constantFrom(...PIECES), { minLength: 1, maxLength: 3 }).map(pieces => pieces.join(""));

propTest("snippet specifiers that escape the snippets directory are rejected and named", property(badNameGen, name => {
  if (escapes(name)) {
    assert.throws(
      () => normalizeSnippetFileName(name),
      err => err instanceof Error && err.message === `Invalid snippet specifier "#snippets/${name}"`,
    );
    return;
  }
  const fileName = normalizeSnippetFileName(name);
  assert.equal(fileName, EXTENSIONS.some(ext => name.endsWith(ext)) ? name : `${name}.ts`);
  const below = relative(SNIPPETS_DIR, join(SNIPPETS_DIR, fileName)).split(sep);
  assert.ok(below.every(segment => segment !== ".."), "an accepted name stays inside the snippets directory");
}));

interface Graph {
  names: string[];
  deps: number[][];
  roots: number[];
  /** Per node: whether its root specifier is written with the `.ts` extension. */
  rootExt: boolean[];
  missing: number | null;
}

/** A snippet graph over `s0..s(n-1)`, the nodes to start from, and optionally one file left out. */
const graphGen = gen
  .tuple(
    gen.int({ min: 1, max: 5 }),
    gen.array(gen.array(gen.int({ min: 0, max: 4 }), { maxLength: 3 }), { minLength: 5, maxLength: 5 }),
    gen.uniqueArray(gen.int({ min: 0, max: 4 }), { minLength: 1 }),
    gen.array(gen.bool(), { minLength: 5, maxLength: 5 }),
    gen.option(gen.int({ min: 0, max: 4 })),
  )
  .map(([size, depsAll, rootsAll, extAll, missing]): Graph => {
    const inside = (i: number) => i < size;
    const roots = rootsAll.filter(inside);
    return {
      names: Array.from({ length: size }, (_, i) => "s" + i),
      deps: depsAll.slice(0, size).map(list => list.filter(inside)),
      roots: roots.length ? roots : [0],
      rootExt: extAll.slice(0, size),
      missing: missing !== null && inside(missing) ? missing : null,
    };
  });

/** Writes one file per node except the missing one; returns the content by node index. */
function writeGraph(dir: string, graph: Graph): string[] {
  return graph.names.map((name, i) => {
    const lines = graph.deps[i].map((dep, k) => {
      const specifier = `#snippets/${graph.names[dep]}${(dep + k) % 2 ? ".ts" : ""}`;
      if (k % 3 === 0) return `import { value } from "${specifier}";`;
      if (k % 3 === 1) return `const load = () => import("${specifier}");`;
      return `export * from "${specifier}";`;
    });
    const content = ['import { readFileSync } from "node:fs";', ...lines].join("\n");
    if (graph.missing !== i) writeFileSync(join(dir, `${name}.ts`), content);
    return content;
  });
}

function reachableFrom(graph: Graph): Set<number> {
  const seen = new Set<number>();
  const queue = [...graph.roots];
  for (const node of queue) {
    if (seen.has(node)) continue;
    seen.add(node);
    queue.push(...graph.deps[node]);
  }
  return seen;
}

propTest("the collected closure is exactly the reachable snippets, and a reachable gap is named", property(graphGen, graph => {
  const dir = mkdtempSync(join(tmpdir(), "aitest-pbt-snippets-"));
  try {
    const contents = writeGraph(dir, graph);
    const roots = graph.roots.map(node => `s${node}${graph.rootExt[node] ? ".ts" : ""}`);
    const reach = reachableFrom(graph);
    if (graph.missing !== null && reach.has(graph.missing)) {
      assert.throws(
        () => collectTransitiveSnippetsFromNames(roots, dir),
        err => err instanceof Error &&
          err.message.startsWith(`Missing referenced snippet "#snippets/s${graph.missing}`),
        "a missing file on a reachable path is reported by name",
      );
      return;
    }
    const collected = collectTransitiveSnippetsFromNames(roots, dir);
    assert.deepEqual(collected.map(s => s.name.replace(/\.ts$/, "")), [...reach].map(node => `s${node}`).sort());
    for (const snippet of collected) {
      const node = Number(snippet.name.slice(1, 2));
      assert.equal(snippet.content, contents[node]);
      assert.equal(snippet.filePath, join(dir, `s${node}.ts`));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}).example([{ names: ["s0", "s1"], deps: [[1], [0]], roots: [0], rootExt: [false, false], missing: null }]));
