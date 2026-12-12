import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { apply } from "../dist/plugins/dsh-ai-tester/index.js";

const root = resolve(import.meta.dirname, "..");
const executablePath = process.env.CHROMIUM_PATH ?? (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : chromium.executablePath());
const hasDisplay = process.platform !== "linux" || Boolean(process.env.DISPLAY);

function verifyChatBrowser(workspace, headless) {
  const launcher = join(root, "dist/plugins/dsh-ai-tester/playwright-cli.js");
  const env = {...process.env, XDG_CACHE_HOME:join(workspace,"cache")};
  mkdirSync(env.XDG_CACHE_HOME, {recursive:true});
  const run = (...args) => execFileSync(process.execPath,
    [launcher, "--run", "workbench", "--role", "normal", ...args],
    {encoding:"utf8",env,timeout:15000});
  try {
    run("open", "about:blank");
    const ua = run("eval", "navigator.userAgent");
    assert.match(ua, /Chrome\//);
    assert.equal(ua.includes("HeadlessChrome"), headless);
  } finally {
    run("close");
  }
}

const panel = String.raw`<!DOCTYPE html><meta charset="utf-8"><title>  Test
  panel </title><input><button id="send">send</button><main></main>
<script>
let turn = 0;
const add = html => document.querySelector('main').insertAdjacentHTML("beforeend", "<article>"+html+"</article>");
document.querySelector("#send").onclick = () => {
  if (!turn++) add('<button onclick="add(\'第一项已选\')">第一</button><button onclick="add(\'错误\')">第二</button>');
  else add('报告完成 ' + document.querySelector("input").value);
};
</script>`;

test("plugin → catalog → concurrent UI, API and mixed replay → downloadable report", {timeout:150_000}, async t => {
  const workspace = mkdtempSync(join(tmpdir(), "aitest-workbench-"));
  const old = process.cwd();
  process.chdir(workspace);
  t.after(() => { process.chdir(old); rmSync(workspace, {recursive:true,force:true}); });
  mkdirSync("meta");
  writeFileSync("meta/requirements.yaml",JSON.stringify(["REQ-1","REQ-2"].map(id=>({project:"demo",id,title:id,source:"spec"}))));
  mkdirSync("node_modules");
  symlinkSync(root, "node_modules/ai-tester", "junction");
  writeFileSync("package.json", '{"type":"module"}');
  const accounts = new Set();
  let reads = 0;
  let opens = 0;
  const waiters = [];
  const modes = [];
  const service = createServer((req,res) => {
    if (req.url === "/") modes.push(req.headers["user-agent"].includes("HeadlessChrome"));
    if (req.url === "/task") return res.end(JSON.stringify({ done: ++reads > 1, text:"报告完成 42" }));
    if (req.url.startsWith("/start/")) {
      accounts.add(req.url);
      opens++;
      if (opens <= 2) {
        waiters.push(res);
        if (waiters.length === 2) for (const pending of waiters) pending.end('{"id":"42"}');
        return;
      }
      return res.end('{"id":"42"}');
    }
    res.setHeader("Content-Type","text/html;charset=utf-8");
    res.end(panel);
  });
  await new Promise(done => service.listen(0,"127.0.0.1",done));
  t.after(() => service.close());
  writeFileSync("aitest.config.yaml", "# user settings\n"+JSON.stringify({
    schema_version:1, projects:{demo:{base_url:"http://127.0.0.1:"+service.address().port}},
    browser_executable_path:executablePath,run_timeout_ms:45000,
  }));
  writeFileSync("accounts.yaml", JSON.stringify({schema_version:1,slices:{default:["a","b"].map(name => ({
    project:"demo",role:"normal",name,user:name,password:"",
  }))}}));
  const cli = (...args) => execFileSync(process.execPath,[join(root,"dist/cli/index.js"),...args],{encoding:"utf8"});
  for (const mode of ["api","mixed","ui"]) {
    const api = mode === "api";
    const ui = mode === "ui";
    writeFileSync(mode+".yaml", JSON.stringify({
      schema_version:1,project:"demo",id:mode,title:mode,node:"demo.reports.chat",automation:"auto",
      requirement:"REQ-1",owner:"qa",priority:"P1",method:"state",flow:{mode,timeout_ms:30000},
      preconditions:[],steps:[{no:"S1",kind:"action",text:"开始"},{no:"S2",kind:"assert",text:"核对结果"}],
      expected:[...(api ? [] : [{step:"S2",matcher:"toHaveTitle",value:"Test panel",timeout_ms:3000}]),
        {step:"S2",matcher:"toContainKeywords",value:["报告完成","42"],...(api?{target:"json:$.text"}:{})}],
    }));
    const start = ui ? 'const id = "42";' : 'const {id} = await (await request.get("/start/" + account.name)).json();';
    const actions = api ? `
      return flow.waitForTask(id, async (_id, timeout) => {
        const response = await request.get("/task",{timeout});
        if ((await response.json()).done) return {state:"done",value:response};
        await response.dispose();
        return {state:"pending"};
      },{intervalMs:30});` : `
      await page.goto("/");
      const chat = {input:page.locator("input"),send:page.locator("#send"),replies:page.locator("article"),choices:"button",timeoutMs:4000};
      const first = await flow.askUI(chat,"生成报告");
      if (await first.innerText() !== "第一项已选") throw new Error("wrong reply");
      return flow.askUI(chat, id);`;
    writeFileSync(mode+".spec.ts",`import {test, flow} from "ai-tester/fixtures";
      test("flow",async ({${api?"":"page,"}${ui?"":"request, account,"}assertStep})=>{
        const result = await test.step("S1", async () => { ${start} ${actions} });
        await test.step("S2", async () => { await assertStep("S2", result); });
      });`);
    cli("save",mode+".yaml");
    assert.ok(existsSync("cases/demo/reports/chat/"+mode+".spec.ts"));
  }
  cli("check","--project","demo");
  let command, provider;
  const cleanup = [];
  t.after(async () => { for (const dispose of cleanup.reverse()) await dispose(); });
  apply({
    skills:{registerProvider(factory){provider=factory({});}},
    inject(keys,setup) {
      if (keys[0] === "tokenMeter") return;
      assert.deepEqual(keys,["commands","workingDirectory"]);
      setup({
        effect(init){ cleanup.push(init()); },
        workingDirectory:{get:() => workspace},
        commands:{register(def){command=def;return () => {};}},
      });
    },
  });
  assert.equal(command.name,"aitest");
  const invoke = () => command.handler({agent:{session:{}},rawInput:""});
  const [one,two] = await Promise.all([invoke(),invoke()]);
  assert.equal(one.kind,"success",one.text);
  assert.deepEqual(one,two);
  const url = one.text.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const {candidates} = await provider.list({});
  assert.equal(candidates.filter(c => c.source === "bundled").length,12);
  assert.ok(candidates.some(c => c.name === "ai-tester"));
  const browser = await chromium.launch({executablePath});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror",e => { console.error(e.message); errors.push(e.message); });
  page.setDefaultTimeout(6000);
  await page.goto(url);
  const toggle = page.locator("#headless:enabled");
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(),false);
  assert.deepEqual(await (await fetch(url+"/api/settings")).json(),{headless:false});
  const invalid = await fetch(url+"/api/settings",{method:"POST",headers:{"Content-Type":"application/json"},body:'{"headless":"false"}'});
  assert.equal(invalid.status,400);
  async function setMode(headless) {
    await toggle.setChecked(headless);
    await page.locator("#headless:enabled"+(headless?":checked":":not(:checked)")).waitFor();
    await page.reload();
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(),headless);
    assert.match(readFileSync("aitest.config.yaml","utf8"),/# user settings/);
  }
  if (hasDisplay) verifyChatBrowser(workspace, false);
  else await setMode(true);
  await page.getByRole("button",{name:"质量看板"}).click();
  await page.getByText(/1 项待补充/).waitFor();
  await page.getByRole("button",{name:"业务图"}).click();
  await page.locator("#graph-svg-wrap [data-node]").click();
  await page.locator(".folder").filter({hasText:"reports"}).click();
  await page.locator(".folder").filter({hasText:"chat"}).click();
  await page.locator("#page-all").check();
  await page.locator("#workers").fill("2");
  await page.locator("#run-picked").click();
  await page.waitForFunction(() => document.querySelector(".job")?.innerText.match(/已完成|未通过/),null,{timeout:60000});
  const {jobs:[job]} = await (await fetch(url+"/api/jobs")).json();
  const report = await (await fetch(url+"/api/runs/"+job.id)).json();
  assert.equal(job.phase,"completed",JSON.stringify([job,report.cases?.map(c=>c.reason)]));
  assert.equal(report.stats.passed,3);
  assert.equal(report.coverage_matrix.length,2);
  assert.deepEqual(report.coverage_matrix[1].cases,[]);
  assert.equal(report.coverage_matrix[0].verified,false);
  assert.equal(accounts.size,2);
  assert.equal(reads,2);
  await page.getByRole("button",{name:"查看报告"}).click();
  await page.getByText("下载 Excel").waitFor();
  assert.ok((await fetch(url+report.excel_url)).ok);
  assert.deepEqual(modes, [!hasDisplay,!hasDisplay]);
  if (hasDisplay) await setMode(true);
  verifyChatBrowser(workspace,true);
  await page.getByRole("button",{name:"用例库"}).click();
  await page.locator("#case-mode").selectOption("ui");
  await page.locator("#page-all").check();
  await page.locator("#run-picked").click();
  await page.waitForFunction(() => document.querySelectorAll(".job").length === 2 &&
    document.querySelector(".job").innerText.match(/已完成|未通过/),null,{timeout:60000});
  const {jobs:[second]} = await (await fetch(url+"/api/jobs")).json();
  assert.equal(second.phase,"completed",JSON.stringify(second));
  assert.equal(second.total,1);
  assert.deepEqual(modes,[!hasDisplay,!hasDisplay,true]);
  await setMode(false);
  assert.deepEqual(errors,[]);
});
