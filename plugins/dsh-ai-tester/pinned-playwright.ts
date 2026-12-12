import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export interface PinnedPlaywright {
  version: string;
  /** `@playwright/test` executable; it accepts the `cli` subcommand. */
  cliEntry: string;
  skillDir: string;
  skillFile: string;
}

interface PackageJson {
  name: string;
  version: string;
  bin?: Record<string, string>;
}

function packageNextTo(require: NodeJS.Require, name: string, parent: string) {
  const path = require.resolve(`${name}/package.json`);
  const json = JSON.parse(readFileSync(path, "utf8")) as PackageJson;
  if (json.version !== parent) throw new Error(`${name}@${json.version} does not match @playwright/test@${parent}`);
  return { path, json };
}

/**
 * Locates the CLI and the official `playwright-cli` skill of the `@playwright/test`
 * installed next to this plugin. The chain is walked from package to package so that
 * an unrelated Playwright install on the machine is never picked up.
 */
export function resolvePinnedPlaywright(from = import.meta.url): PinnedPlaywright {
  const require = createRequire(from);
  const testPath = require.resolve("@playwright/test/package.json");
  const test = JSON.parse(readFileSync(testPath, "utf8")) as PackageJson;
  const playwright = packageNextTo(createRequire(testPath), "playwright", test.version);
  const core = packageNextTo(createRequire(playwright.path), "playwright-core", test.version);
  const cliEntry = join(dirname(testPath), test.bin?.playwright ?? "");
  const skillDir = join(dirname(core.path), "lib", "tools", "skills", "playwright-cli");
  const skillFile = join(skillDir, "SKILL.md");
  if (!test.bin?.playwright || !existsSync(cliEntry) || !existsSync(skillFile)) {
    throw new Error(`@playwright/test@${test.version} does not provide the CLI and playwright-cli skill`);
  }
  return { version: test.version, cliEntry, skillDir, skillFile };
}
