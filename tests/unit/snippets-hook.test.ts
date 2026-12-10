import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { resolveSnippetSpecifier } from "../../src/core/snippets-hook.ts";

const repoRoot = resolve(import.meta.dirname, "..", "..");

describe("snippets-hook cross-workspace resolution", () => {
  it("infers project from cases/<project> even when casesDir points directly to cases/<project>", () => {
    const ws = resolve(tmpdir(), "aitest-hook-case");
    const resolved = resolveSnippetSpecifier(
      "#snippets/admin",
      join(ws, "cases", "likeshop", "likeshop-auth-001.spec.ts"),
      {
        mode: "local",
        casesDir: join(ws, "cases", "likeshop"),
        kbDir: join(ws, "kb"),
      },
    );
    assert.equal(resolved, join(ws, "kb", "likeshop", "snippets", "admin.ts"));
  });

  it("resolves ai-tester/fixtures via compiled dist/core/snippets-hook.js without local node_modules", () => {
    const extDir = mkdtempSync(join(tmpdir(), "aitest-no-nm-"));
    try {
      const hookUrl = pathToFileURL(resolve(repoRoot, "dist/core/snippets-hook.js")).href;
      const out = execFileSync(
        process.execPath,
        [
          "--import",
          hookUrl,
          "--input-type=module",
          "-e",
          'import { test, expect } from "ai-tester/fixtures"; console.log(typeof test, typeof expect);',
        ],
        {
          cwd: extDir,
          encoding: "utf8",
          env: { ...process.env, AITEST_SNIPPETS_MODE: "local" },
        },
      ).trim();
      assert.equal(out, "function function");
    } finally {
      rmSync(extDir, { recursive: true, force: true });
    }
  });
});
