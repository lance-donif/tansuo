import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");
const dsh = process.env.DSH_BIN || "dsh";

test("DSH Web profile loads skills, /aitest and native todo_write", {timeout: 90000}, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "aitest-dsh-"));
  const env = {...process.env, DSH_HOME:join(cwd,".dsh"), HOME:cwd};
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  const run = (...args) => execFileSync(dsh, args, {cwd, env, encoding:"utf8", timeout:45000});
  t.diagnostic(run("--version").trim());
  run("plugin", "--profile", "web", "add", root);
  copyFileSync(join(import.meta.dirname, "dsh/probe.mjs"), join(cwd, "probe.mjs"));
  const patch = join(cwd, "probe.yml");
  writeFileSync(patch, "- insert:\n    - id: aitest-check\n      name: ./probe.mjs\n");
  const child = spawn(dsh, ["--profile","web","--patch",patch,"--no-open","--host","127.0.0.1","--port","0"], {cwd,env});
  const closed = once(child, "close");
  let output = "";
  try {
    await new Promise((ok,fail) => {
      const timeout = setTimeout(() => fail(new Error("DSH probe timed out")), 35000);
      const collect = chunk => {
        output += chunk;
        if (/AITEST_CHECK_FAILED|did not activate/.test(output)) fail(new Error("DSH activation or probe failed"));
        if (output.includes("AITEST_CHECK_OK")) ok();
      };
      child.stdout.on("data",collect);
      child.stderr.on("data",collect);
      void closed.then(() => {
        clearTimeout(timeout);
        fail(new Error("DSH exited early"));
      },fail);
    });
  } catch (error) {
    t.diagnostic(output.replace(/token=[^\s]+/g,"token=...").slice(-1800));
    throw error;
  } finally {
    child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await closed;
    clearTimeout(timer);
  }
  const url = readFileSync(join(cwd,"workbench.url"),"utf8");
  await assert.rejects(fetch(url, {signal:AbortSignal.timeout(2000)}));
});
