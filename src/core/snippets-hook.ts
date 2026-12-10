import { existsSync } from "node:fs";
import { registerHooks, type ModuleHooks } from "node:module";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

export type SnippetsHookMode = "local" | "package" | "library";

export interface SnippetsModeContext {
  mode: SnippetsHookMode;
  kbDir?: string;
  packageDir?: string;
  libraryDir?: string;
  casesDir?: string;
}

export const SNIPPETS_PREFIX = "#snippets/";
export const SNIPPETS_MODE_ENV = "AITEST_SNIPPETS_MODE";
export const SNIPPETS_KB_DIR_ENV = "AITEST_SNIPPETS_KB_DIR";
export const SNIPPETS_PACKAGE_DIR_ENV = "AITEST_SNIPPETS_PACKAGE_DIR";
export const SNIPPETS_LIBRARY_DIR_ENV = "AITEST_SNIPPETS_LIBRARY_DIR";
export const SNIPPETS_CASES_DIR_ENV = "AITEST_SNIPPETS_CASES_DIR";

function normalizeSnippetFileName(rawName: string): string {
  const clean = rawName.replace(/^\/+/, "");
  if (clean.endsWith(".ts") || clean.endsWith(".mts") || clean.endsWith(".js") || clean.endsWith(".mjs")) {
    return clean;
  }
  return `${clean}.ts`;
}

function toFsPath(pathOrUrl: string): string {
  if (pathOrUrl.startsWith("file://")) {
    return fileURLToPath(pathOrUrl);
  }
  return pathOrUrl;
}

function inferProjectFromLocalPath(parentPath: string, modeCtx: SnippetsModeContext): string | null {
  const normalizedParent = resolve(parentPath);
  const casesRoot = modeCtx.casesDir ? resolve(modeCtx.casesDir) : null;
  const kbRoot = modeCtx.kbDir ? resolve(modeCtx.kbDir) : null;

  for (const root of [casesRoot, kbRoot]) {
    if (!root) continue;
    const prefix = root.endsWith("\\") || root.endsWith("/") ? root : `${root}${process.platform === "win32" ? "\\" : "/"}`;
    if (normalizedParent.toLowerCase().startsWith(prefix.toLowerCase())) {
      const rest = normalizedParent.slice(prefix.length);
      const parts = rest.split(/[/\\]/).filter(Boolean);
      if (parts.length >= 2) return parts[0];
    }
  }

  // Fallback: inspect segments around `cases/<project>/...` or `kb/<project>/snippets/...`
  const segments = normalizedParent.split(/[/\\]/).filter(Boolean);
  for (let i = segments.length - 2; i >= 0; i--) {
    if ((segments[i] === "cases" || segments[i] === "kb") && i + 1 < segments.length) {
      return segments[i + 1];
    }
  }

  // Fallback for `<project>/snippets/<file>.ts`
  const parentDir = dirname(normalizedParent);
  if (basename(parentDir) === "snippets") {
    return basename(dirname(parentDir));
  }
  return null;
}

function inferCaseDirForLibrary(parentPath: string): string {
  const parentDir = dirname(resolve(parentPath));
  if (basename(parentDir) === "snippets") {
    return dirname(parentDir);
  }
  return parentDir;
}

/**
 * Resolves a `#snippets/<name>` specifier per importer path/URL and execution mode.
 * Returns `null` if `specifier` does not start with `#snippets/`.
 */
export function resolveSnippetSpecifier(
  specifier: string,
  parentPathOrUrl: string,
  modeCtx: SnippetsModeContext,
): string | null {
  if (!specifier.startsWith(SNIPPETS_PREFIX)) {
    return null;
  }

  const rawName = specifier.slice(SNIPPETS_PREFIX.length);
  if (!rawName || rawName.includes("..") || isAbsolute(rawName)) {
    throw new Error(`Invalid snippet specifier "${specifier}".`);
  }

  const fileName = normalizeSnippetFileName(rawName);
  const parentFsPath = toFsPath(parentPathOrUrl);

  if (modeCtx.mode === "package") {
    const pkgBase = modeCtx.packageDir ? resolve(modeCtx.packageDir) : inferCaseDirForLibrary(parentFsPath);
    return join(pkgBase, "snippets", fileName);
  }

  if (modeCtx.mode === "library") {
    const caseDir = inferCaseDirForLibrary(parentFsPath);
    const candidate = join(caseDir, "snippets", fileName);
    if (existsSync(candidate) || !modeCtx.libraryDir) {
      return candidate;
    }
    return candidate;
  }

  // local mode: `<kbDir>/<project>/snippets/<name>.ts`
  // Also support isolated case-local snippets if caller is not under kb/cases (e.g. doctor-fixture)
  const kbDir = modeCtx.kbDir ? resolve(modeCtx.kbDir) : resolve("./kb");
  const project = inferProjectFromLocalPath(parentFsPath, modeCtx);
  if (project) {
    return join(kbDir, project, "snippets", fileName);
  }

  const siblingSnippets = join(inferCaseDirForLibrary(parentFsPath), "snippets", fileName);
  return siblingSnippets;
}

/**
 * Extracts all `#snippets/<name>` imports (static `import` and dynamic `import()`)
 * from TypeScript source code, returning deduplicated snippet names without the `#snippets/` prefix.
 */
export function extractSnippetImports(source: string): string[] {
  const sourceFile = ts.createSourceFile(
    "snippet-scan.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found = new Set<string>();

  const record = (specifier: string): void => {
    if (specifier.startsWith(SNIPPETS_PREFIX)) {
      const name = specifier.slice(SNIPPETS_PREFIX.length).replace(/\.tsx?$/, "");
      if (name) {
        found.add(name);
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      record(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      record(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return [...found];
}

export function readSnippetsContextFromEnv(env: NodeJS.ProcessEnv = process.env): SnippetsModeContext | null {
  const mode = env[SNIPPETS_MODE_ENV];
  if (mode !== "local" && mode !== "package" && mode !== "library") {
    return null;
  }
  return {
    mode,
    kbDir: env[SNIPPETS_KB_DIR_ENV],
    packageDir: env[SNIPPETS_PACKAGE_DIR_ENV],
    libraryDir: env[SNIPPETS_LIBRARY_DIR_ENV],
    casesDir: env[SNIPPETS_CASES_DIR_ENV],
  };
}

export function buildSnippetsHookEnv(modeCtx: SnippetsModeContext): Record<string, string> {
  const env: Record<string, string> = {
    [SNIPPETS_MODE_ENV]: modeCtx.mode,
  };
  if (modeCtx.kbDir) env[SNIPPETS_KB_DIR_ENV] = resolve(modeCtx.kbDir);
  if (modeCtx.packageDir) env[SNIPPETS_PACKAGE_DIR_ENV] = resolve(modeCtx.packageDir);
  if (modeCtx.libraryDir) env[SNIPPETS_LIBRARY_DIR_ENV] = resolve(modeCtx.libraryDir);
  if (modeCtx.casesDir) env[SNIPPETS_CASES_DIR_ENV] = resolve(modeCtx.casesDir);
  return env;
}

const AI_TESTER_FIXTURES_SPECIFIER = "ai-tester/fixtures";

function resolvePackageFixturesFile(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "fixtures", "index.js"),
    resolve(here, "..", "fixtures", "index.js"),
    resolve(here, "..", "..", "dist", "fixtures", "index.js"),
    resolve(here, "..", "fixtures", "index.ts"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Registers synchronous Node `module.registerHooks` to resolve `#snippets/<name>`
 * per importer file (and `ai-tester/fixtures` to the bundled runtime fixtures)
 * across ESM and CJS loaders.
 */
export function registerSnippetsHook(modeCtx?: SnippetsModeContext): ModuleHooks {
  const resolvedCtx = modeCtx ?? readSnippetsContextFromEnv() ?? { mode: "local" };

  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === AI_TESTER_FIXTURES_SPECIFIER) {
        const fixturesFsPath = resolvePackageFixturesFile();
        if (fixturesFsPath) {
          if (context.conditions?.includes("require")) {
            return nextResolve(fixturesFsPath, context);
          }
          return nextResolve(pathToFileURL(fixturesFsPath).href, context);
        }
      }
      if (specifier.startsWith(SNIPPETS_PREFIX) && context.parentURL) {
        const targetFsPath = resolveSnippetSpecifier(specifier, context.parentURL, resolvedCtx);
        if (targetFsPath) {
          if (context.conditions?.includes("require")) {
            return nextResolve(targetFsPath, context);
          }
          return nextResolve(pathToFileURL(targetFsPath).href, context);
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

// Auto-register when loaded via `node --import` with AITEST_SNIPPETS_MODE set
const envCtx = readSnippetsContextFromEnv();
if (envCtx) {
  registerSnippetsHook(envCtx);
}
