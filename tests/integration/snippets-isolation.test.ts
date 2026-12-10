import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { loadKbEntries } from "../../src/core/kb-search.ts";
import { collectTransitiveSnippets } from "../../src/core/packager.ts";
import {
  buildSnippetsHookEnv,
  extractSnippetImports,
  readSnippetsContextFromEnv,
  resolveSnippetSpecifier,
  type SnippetsModeContext,
} from "../../src/core/snippets-hook.ts";

const HOOK_MODULE_URL = pathToFileURL(
  resolve(import.meta.dirname, "../../src/core/snippets-hook.ts"),
).href;

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix = "aitest-snippets-iso-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function writeTextFile(filePath: string, content: string): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function runNodeWithSnippetsHook(
  entryScriptPath: string,
  modeCtx: SnippetsModeContext,
): Record<string, unknown> {
  const hookEnv = buildSnippetsHookEnv(modeCtx);
  const proc = spawnSync(
    process.execPath,
    ["--import", HOOK_MODULE_URL, entryScriptPath],
    {
      env: { ...process.env, ...hookEnv },
      encoding: "utf8",
    },
  );

  assert.equal(
    proc.status,
    0,
    `Child Node process failed (status=${String(proc.status)}):\nstdout:\n${proc.stdout}\nstderr:\n${proc.stderr}`,
  );

  const lines = proc.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const lastLine = lines.at(-1);
  assert.ok(lastLine, `Expected JSON output on stdout, got:\n${proc.stdout}`);
  return JSON.parse(lastLine) as Record<string, unknown>;
}

/**
 * Performs transitive BFS using `extractSnippetImports` from an entry `.spec.ts`
 * within a single isolated `snippetsDir`.
 */
function scanTransitiveSnippetNames(entrySpecPath: string, snippetsDir: string): string[] {
  const queue = extractSnippetImports(readFileSync(entrySpecPath, "utf8"));
  const visited = new Set<string>();

  while (queue.length > 0) {
    const name = queue.shift()!;
    if (visited.has(name)) continue;
    visited.add(name);
    const snippetSource = readFileSync(join(snippetsDir, `${name}.ts`), "utf8");
    for (const nested of extractSnippetImports(snippetSource)) {
      if (!visited.has(nested)) {
        queue.push(nested);
      }
    }
  }

  return [...visited].sort((a, b) => a.localeCompare(b));
}

describe("integration/snippets-isolation", () => {
  describe("resolveSnippetSpecifier direct resolver calls", () => {
    it("isolates per-project snippets in local mode from cases/, kb/, URLs, and fallback layouts", () => {
      const root = createTempDir();
      const kbDir = join(root, "kb");
      const casesDir = join(root, "cases");
      const ctx: SnippetsModeContext = { mode: "local", kbDir, casesDir };

      const caseA = join(casesDir, "proj-a", "order.spec.ts");
      const caseB = join(casesDir, "proj-b", "order.spec.ts");
      const kbSnippetA = join(kbDir, "proj-a", "snippets", "helper.ts");

      assert.equal(
        resolveSnippetSpecifier("#snippets/helper", caseA, ctx),
        join(kbDir, "proj-a", "snippets", "helper.ts"),
      );
      assert.equal(
        resolveSnippetSpecifier("#snippets/helper", pathToFileURL(caseB).href, ctx),
        join(kbDir, "proj-b", "snippets", "helper.ts"),
      );
      assert.equal(
        resolveSnippetSpecifier("#snippets/leaf", kbSnippetA, ctx),
        join(kbDir, "proj-a", "snippets", "leaf.ts"),
      );

      // Without explicit casesDir, segment fallback detects cases/<project>/...
      const fallbackCtx: SnippetsModeContext = { mode: "local", kbDir };
      assert.equal(
        resolveSnippetSpecifier("#snippets/helper", caseB, fallbackCtx),
        join(kbDir, "proj-b", "snippets", "helper.ts"),
      );

      // Isolated fixture outside cases/ and kb/ falls back to sibling snippets/
      const standaloneSpec = join(root, "doctor-fixture", "case-a.spec.ts");
      assert.equal(
        resolveSnippetSpecifier("#snippets/helper", standaloneSpec, ctx),
        join(root, "doctor-fixture", "snippets", "helper.ts"),
      );
    });

    it("resolves all importers in package mode to packageDir/snippets/ (or sibling fallback)", () => {
      const root = createTempDir();
      const packageDir = join(root, "unpacked-pkg");
      const ctx: SnippetsModeContext = { mode: "package", packageDir };

      const specInNested = join(packageDir, "cases", "crm", "case-001.spec.ts");
      const snippetFile = join(packageDir, "snippets", "helper.ts");

      assert.equal(
        resolveSnippetSpecifier("#snippets/helper", specInNested, ctx),
        join(packageDir, "snippets", "helper.ts"),
      );
      assert.equal(
        resolveSnippetSpecifier("#snippets/nested/sub.mts", snippetFile, ctx),
        join(packageDir, "snippets", "nested", "sub.mts"),
      );

      // Without packageDir, resolves relative to the importer's case directory
      const noPkgDirCtx: SnippetsModeContext = { mode: "package" };
      assert.equal(
        resolveSnippetSpecifier("#snippets/helper", join(root, "pkg-a", "a.spec.ts"), noPkgDirCtx),
        join(root, "pkg-a", "snippets", "helper.ts"),
      );
    });

    it("isolates per-importer snippets in library mode including transitive snippet imports", () => {
      const root = createTempDir();
      const libraryDir = join(root, "library");
      const ctx: SnippetsModeContext = { mode: "library", libraryDir };

      const specA = join(libraryDir, "proj", "case-a", "case-a.spec.ts");
      const specB = join(libraryDir, "proj", "case-b", "case-b.spec.ts");
      const snippetA = join(libraryDir, "proj", "case-a", "snippets", "helper.ts");
      const snippetB = join(libraryDir, "proj", "case-b", "snippets", "helper.ts");

      writeTextFile(snippetA, 'export const id = "A";\n');
      writeTextFile(snippetB, 'export const id = "B";\n');

      const resolvedA = resolveSnippetSpecifier("#snippets/helper", specA, ctx);
      const resolvedB = resolveSnippetSpecifier("#snippets/helper", specB, ctx);
      assert.equal(resolvedA, snippetA);
      assert.equal(resolvedB, snippetB);
      assert.notEqual(resolvedA, resolvedB);

      // Transitive import inside case-a/snippets/helper.ts stays in case-a/snippets/
      assert.equal(
        resolveSnippetSpecifier("#snippets/leaf", pathToFileURL(snippetA).href, ctx),
        join(libraryDir, "proj", "case-a", "snippets", "leaf.ts"),
      );
      assert.equal(
        resolveSnippetSpecifier("#snippets/leaf", pathToFileURL(snippetB).href, ctx),
        join(libraryDir, "proj", "case-b", "snippets", "leaf.ts"),
      );
    });

    it("returns null for non-snippet specifiers and rejects invalid or traversing specifiers", () => {
      const root = createTempDir();
      const ctx: SnippetsModeContext = { mode: "library", libraryDir: join(root, "library") };
      const importer = join(root, "library", "proj", "case-a", "case-a.spec.ts");

      assert.equal(resolveSnippetSpecifier("@playwright/test", importer, ctx), null);
      assert.equal(resolveSnippetSpecifier("./local-helper.ts", importer, ctx), null);

      assert.throws(() => resolveSnippetSpecifier("#snippets/", importer, ctx), /Invalid snippet specifier/);
      assert.throws(() => resolveSnippetSpecifier("#snippets/../secret", importer, ctx), /Invalid snippet specifier/);
      assert.throws(() => resolveSnippetSpecifier("#snippets//abs", importer, ctx), /Invalid snippet specifier/);
    });
  });

  describe("real Node child process --import snippets-hook execution", () => {
    it("isolates library/proj/case-a and library/proj/case-b importing #snippets/helper in the SAME Node runtime", () => {
      const root = createTempDir();
      const libraryDir = join(root, "library");
      const caseADir = join(libraryDir, "proj", "case-a");
      const caseBDir = join(libraryDir, "proj", "case-b");

      writeTextFile(
        join(caseADir, "snippets", "leaf.ts"),
        `export function getLeafTag(): string { return "leaf-A"; }\n`,
      );
      writeTextFile(
        join(caseADir, "snippets", "helper.ts"),
        `import { getLeafTag } from "#snippets/leaf";\nexport function getHelperMarker(): string { return "doctor-marker-A:" + getLeafTag(); }\n`,
      );
      writeTextFile(
        join(caseADir, "case-a.spec.ts"),
        `import { getHelperMarker } from "#snippets/helper";\nexport function runCase(): string { return getHelperMarker(); }\n`,
      );

      writeTextFile(
        join(caseBDir, "snippets", "leaf.ts"),
        `export function getLeafTag(): string { return "leaf-B"; }\n`,
      );
      writeTextFile(
        join(caseBDir, "snippets", "helper.ts"),
        `import { getLeafTag } from "#snippets/leaf";\nexport function getHelperMarker(): string { return "doctor-marker-B:" + getLeafTag(); }\n`,
      );
      writeTextFile(
        join(caseBDir, "case-b.spec.ts"),
        `import { getHelperMarker } from "#snippets/helper";\nexport function runCase(): string { return getHelperMarker(); }\n`,
      );

      const urlA = pathToFileURL(join(caseADir, "case-a.spec.ts")).href;
      const urlB = pathToFileURL(join(caseBDir, "case-b.spec.ts")).href;

      // Single Node process loads both specs sequentially AND concurrently via Promise.all
      const runnerPath = join(root, "run-both.ts");
      writeTextFile(
        runnerPath,
        `
        const modASeq = await import(${JSON.stringify(urlA)});
        const modBSeq = await import(${JSON.stringify(urlB)});
        const [modAConc, modBConc] = await Promise.all([
          import(${JSON.stringify(`${urlA}?concurrent=1`)}),
          import(${JSON.stringify(`${urlB}?concurrent=1`)}),
        ]);
        console.log(JSON.stringify({
          seqA: modASeq.runCase(),
          seqB: modBSeq.runCase(),
          concA: modAConc.runCase(),
          concB: modBConc.runCase(),
        }));
        `,
      );

      const modeCtx: SnippetsModeContext = { mode: "library", libraryDir };
      const parsedEnv = readSnippetsContextFromEnv(buildSnippetsHookEnv(modeCtx));
      assert.deepEqual(parsedEnv, {
        mode: "library",
        kbDir: undefined,
        packageDir: undefined,
        libraryDir: resolve(libraryDir),
        casesDir: undefined,
      });

      const output = runNodeWithSnippetsHook(runnerPath, modeCtx);
      assert.equal(output.seqA, "doctor-marker-A:leaf-A");
      assert.equal(output.seqB, "doctor-marker-B:leaf-B");
      assert.equal(output.concA, "doctor-marker-A:leaf-A");
      assert.equal(output.concB, "doctor-marker-B:leaf-B");
    });

    it("routes #snippets/helper per project in local mode and aligns with kb-search snippet directory", () => {
      const root = createTempDir();
      const kbDir = join(root, "kb");
      const casesDir = join(root, "cases");

      writeTextFile(
        join(kbDir, "proj-a", "snippets", "helper.ts"),
        `/** Project A login helper */\nexport function getMarker(): string { return "kb-proj-A"; }\n`,
      );
      writeTextFile(
        join(kbDir, "proj-b", "snippets", "helper.ts"),
        `/** Project B login helper */\nexport function getMarker(): string { return "kb-proj-B"; }\n`,
      );

      const specAPath = join(casesDir, "proj-a", "case-a.spec.ts");
      const specBPath = join(casesDir, "proj-b", "case-b.spec.ts");
      writeTextFile(
        specAPath,
        `import { getMarker } from "#snippets/helper";\nexport function run(): string { return getMarker(); }\n`,
      );
      writeTextFile(
        specBPath,
        `import { getMarker } from "#snippets/helper";\nexport function run(): string { return getMarker(); }\n`,
      );

      const kbEntriesA = loadKbEntries(kbDir, "proj-a");
      const kbEntriesB = loadKbEntries(kbDir, "proj-b");
      assert.equal(kbEntriesA.find((e) => e.id === "snippets/helper")?.path, join(kbDir, "proj-a", "snippets", "helper.ts"));
      assert.equal(kbEntriesB.find((e) => e.id === "snippets/helper")?.path, join(kbDir, "proj-b", "snippets", "helper.ts"));

      const runnerPath = join(root, "run-local.ts");
      writeTextFile(
        runnerPath,
        `
        const [a, b] = await Promise.all([
          import(${JSON.stringify(pathToFileURL(specAPath).href)}),
          import(${JSON.stringify(pathToFileURL(specBPath).href)}),
        ]);
        console.log(JSON.stringify({ a: a.run(), b: b.run() }));
        `,
      );

      const output = runNodeWithSnippetsHook(runnerPath, {
        mode: "local",
        kbDir,
        casesDir,
      });
      assert.equal(output.a, "kb-proj-A");
      assert.equal(output.b, "kb-proj-B");
    });

    it("routes #snippets/helper to packageDir/snippets in package mode child process", () => {
      const root = createTempDir();
      const packageDir = join(root, "pkg");

      writeTextFile(
        join(packageDir, "snippets", "helper.ts"),
        `export function getMarker(): string { return "package-marker"; }\n`,
      );
      const specPath = join(packageDir, "cases", "crm", "pkg.spec.ts");
      writeTextFile(
        specPath,
        `import { getMarker } from "#snippets/helper";\nexport function run(): string { return getMarker(); }\n`,
      );

      const runnerPath = join(root, "run-pkg.ts");
      writeTextFile(
        runnerPath,
        `
        const mod = await import(${JSON.stringify(pathToFileURL(specPath).href)});
        console.log(JSON.stringify({ marker: mod.run() }));
        `,
      );

      const output = runNodeWithSnippetsHook(runnerPath, {
        mode: "package",
        packageDir,
      });
      assert.equal(output.marker, "package-marker");
    });
  });

  describe("extractSnippetImports and transitive scanning", () => {
    it("extracts static, re-export, and dynamic #snippets imports while deduplicating and stripping .ts/.tsx", () => {
      const source = `
        import { expect } from "@playwright/test";
        import { login } from "#snippets/auth.ts";
        import { fillForm } from "#snippets/form";
        import type { Foo } from "#snippets/auth";
        export { helper } from "#snippets/reexported.tsx";
        const ignoredText = "import '#snippets/not-an-import'";
        // import { x } from "#snippets/commented";

        async function run() {
          const mod = await import("#snippets/lazy-step.ts");
          const dyn = await import(dynamicName);
          return { login, fillForm, mod, dyn, ignoredText };
        }
      `;

      const imports = extractSnippetImports(source);
      assert.deepEqual(imports, ["auth", "form", "reexported", "lazy-step"]);
    });

    it("transitively scans nested snippet dependencies including cycles without cross-case mixing", () => {
      const root = createTempDir();
      const caseASnippets = join(root, "library", "proj", "case-a", "snippets");
      const caseBSnippets = join(root, "library", "proj", "case-b", "snippets");

      const specAPath = join(root, "library", "proj", "case-a", "case-a.spec.ts");
      writeTextFile(
        specAPath,
        `
        import { stepA } from "#snippets/helper";
        export function run() { return stepA(); }
        `,
      );
      writeTextFile(
        join(caseASnippets, "helper.ts"),
        `
        import { mid } from "#snippets/shared/mid";
        export function stepA() { return mid(); }
        `,
      );
      writeTextFile(
        join(caseASnippets, "shared", "mid.ts"),
        `
        export async function mid() {
          const leaf = await import("#snippets/leaf");
          return leaf.val();
        }
        `,
      );
      writeTextFile(
        join(caseASnippets, "leaf.ts"),
        `
        import "#snippets/helper"; // cycle back to helper
        export function val() { return "A-leaf"; }
        `,
      );

      // Case B has the same #snippets/helper specifier but with different transitive deps
      const specBPath = join(root, "library", "proj", "case-b", "case-b.spec.ts");
      writeTextFile(
        specBPath,
        `
        import { stepB } from "#snippets/helper";
        export function run() { return stepB(); }
        `,
      );
      writeTextFile(
        join(caseBSnippets, "helper.ts"),
        `export function stepB() { return "B-only"; }\n`,
      );

      const scannedA = scanTransitiveSnippetNames(specAPath, caseASnippets);
      const scannedB = scanTransitiveSnippetNames(specBPath, caseBSnippets);
      assert.deepEqual(scannedA, ["helper", "leaf", "shared/mid"]);
      assert.deepEqual(scannedB, ["helper"]);

      const collectedA = collectTransitiveSnippets(specAPath, caseASnippets);
      const collectedB = collectTransitiveSnippets(specBPath, caseBSnippets);
      assert.deepEqual(
        collectedA.map((s) => s.name),
        ["helper", "leaf", "shared/mid"],
      );
      assert.deepEqual(
        collectedB.map((s) => s.name),
        ["helper"],
      );
      assert.match(collectedA.find((s) => s.name === "helper")!.content, /shared\/mid/);
      assert.match(collectedB.find((s) => s.name === "helper")!.content, /B-only/);
    });
  });
});
