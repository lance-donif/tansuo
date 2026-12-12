import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, saveBrowserMode } from "../../src/core/config.ts";

test("browser display is opt-out per workspace and a broken config is never overwritten", t => {
  const root = mkdtempSync(join(tmpdir(), "browser-mode-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const first = join(root,"first.yaml");
  const second = join(root,"second.yaml");
  writeFileSync(first, "schema_version: 1\n# local machine\nresults_dir: ./reports\n");
  assert.equal(loadConfig(first).headless,false);
  saveBrowserMode(true,first);
  saveBrowserMode(false,second);
  assert.equal(loadConfig(first).headless,true);
  assert.equal(loadConfig(first).results_dir,"./reports");
  assert.match(readFileSync(first,"utf8"),/# local machine/);
  assert.equal(loadConfig(second).headless,false);
  const invalid = "schema_version: 1\nprojects: [";
  writeFileSync(first, invalid);
  assert.throws(() => saveBrowserMode(false,first));
  assert.equal(readFileSync(first,"utf8"),invalid);
});
