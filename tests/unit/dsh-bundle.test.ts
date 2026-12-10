import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { parse as parseYaml } from "yaml";
import type { CordisSkillProvider } from "../../plugins/dsh-ai-tester/index.ts";

const repoRoot = resolve(import.meta.dirname, "..", "..");

describe("DSH bundle manifest & Cordis plugin entry", () => {
  it("declares valid dsh.bundle.patch and compiled main/exports in root package.json", () => {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
      name: string;
      main?: string;
      exports?: Record<string, string>;
      engines?: Record<string, string>;
      dsh?: { manifestVersion?: number; bundle?: { patch?: string } };
    };

    assert.equal(pkg.name, "ai-tester");
    assert.equal(pkg.dsh?.manifestVersion, 1);
    assert.equal(pkg.dsh?.bundle?.patch, "./cordis.patch.yml");
    assert.ok(pkg.engines?.dsh);
    assert.equal(pkg.main, "./dist/plugins/dsh-ai-tester/index.js");
    assert.equal(pkg.exports?.["."], "./dist/plugins/dsh-ai-tester/index.js");
    assert.equal(pkg.exports?.["./cordis.patch.yml"], "./cordis.patch.yml");

    const patchPath = resolve(repoRoot, pkg.dsh.bundle.patch);
    assert.equal(existsSync(patchPath), true);
    const patchEntries = parseYaml(readFileSync(patchPath, "utf8")) as Array<{
      insert?: Array<{ id: string; name: string }>;
    }>;
    assert.ok(Array.isArray(patchEntries));
    assert.equal(patchEntries[0]?.insert?.[0]?.name, "ai-tester");
  });

  it("loads compiled dist/plugins/dsh-ai-tester/index.js via Cordis apply(ctx) and serves all 9 skills", async () => {
    const compiledEntry = resolve(repoRoot, "dist/plugins/dsh-ai-tester/index.js");
    assert.equal(existsSync(compiledEntry), true);

    const mod = (await import(pathToFileURL(compiledEntry).href)) as {
      name: string;
      inject: readonly string[];
      apply: (ctx: {
        skills: { registerProvider: (factory: () => CordisSkillProvider) => void };
      }) => void;
    };

    assert.equal(mod.name, "ai-tester");
    assert.deepEqual([...mod.inject], ["skills"]);

    let registered: CordisSkillProvider | null = null;
    mod.apply({
      skills: {
        registerProvider(factory) {
          registered = factory();
        },
      },
    });

    assert.ok(registered);
    const provider: CordisSkillProvider = registered;
    const listed = await provider.list({});
    assert.equal(listed.complete, true);
    assert.equal(listed.candidates.length, 9);

    const names = listed.candidates.map((c) => c.name).sort();
    assert.deepEqual(names, [
      "agentic-browser-testing",
      "ai-bug-triage",
      "ai-tester",
      "api-testing",
      "case-design",
      "knowledge",
      "pict-test-designer",
      "playwright-automation",
      "selector-drift-recovery",
    ]);

    const aiTesterCandidate = listed.candidates.find((c) => c.name === "ai-tester");
    assert.ok(aiTesterCandidate);
    assert.equal(aiTesterCandidate.invocation.userInvocable, true);
    const loaded = await provider.get(aiTesterCandidate, {});
    assert.ok(loaded);
    assert.match(loaded.content, /AI 测试员|ai-tester/);
  });

  it("registers headless playwright MCP with absolute file paths and dedicated output dir", async () => {
    const compiledEntry = resolve(repoRoot, "dist/plugins/dsh-ai-tester/index.js");
    const mod = (await import(pathToFileURL(compiledEntry).href)) as {
      apply: (ctx: {
        skills: { registerProvider: (factory: () => CordisSkillProvider) => void };
        inject: (
          deps: readonly string[],
          cb: (scope: {
            mcpManager?: {
              register: (
                name: string,
                entry: { transport: string; command?: string; args?: string[]; toolLoading?: string },
              ) => () => void;
            };
          }) => void,
        ) => void;
      }) => void;
    };

    const registeredMcps: Array<{ name: string; args?: string[] }> = [];
    mod.apply({
      skills: { registerProvider: () => {} },
      inject(deps, cb) {
        if (deps.includes("mcpManager")) {
          cb({
            mcpManager: {
              register(name, entry) {
                registeredMcps.push({ name, args: entry.args });
                return () => {};
              },
            },
          });
        }
      },
    });

    const pwMcp = registeredMcps.find((m) => m.name === "playwright");
    assert.ok(pwMcp, "expected playwright MCP to be registered");
    const args = pwMcp.args ?? [];
    assert.ok(args.includes("--headless"));
    assert.ok(args.includes("--isolated"));
    const fpIdx = args.indexOf("--file-paths");
    assert.ok(fpIdx >= 0 && args[fpIdx + 1] === "absolute");
    const outIdx = args.indexOf("--output-dir");
    assert.ok(outIdx >= 0 && typeof args[outIdx + 1] === "string" && args[outIdx + 1].length > 0);
  });
});
