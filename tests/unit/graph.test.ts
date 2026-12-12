import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildBusinessGraph } from "../../src/core/graph-builder.ts";
import { makeCase } from "../helpers/case-fixture.ts";
import type { SummaryCaseResult, SummaryJson } from "../../src/core/schemas.ts";

test("identical IDs across projects stay isolated regardless of result order or later invalid runs", t => {
  const root = mkdtempSync(join(tmpdir(), "graph-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const projects = ["a","b"];
  const cases = projects.map((project, i): SummaryCaseResult => {
    const dir = join(root,project,"C01");
    mkdirSync(dir,{recursive:true});
    const yaml = makeCase({id:"C01", project, node:project+".orders"});
    writeFileSync(join(dir,"C01.yaml"),JSON.stringify(yaml));
    writeFileSync(join(dir,"C01.spec.ts"),"");
    return {...yaml, case_id:yaml.id, approved:true, assert_hash:"h", navigations:[],
      duration_ms:1,...(i ? {result:"passed"} : {result:"failed",category:"suspected_bug"})};
  });
  const nodes = projects.map(p => ({id:p+".orders",routes:["/orders"]}));
  const run: SummaryJson = {schema_version:1,run_id:"r1",run_type:"full",trigger:"scheduled",run_status:"completed",
    projects,cases,started_at:"2026-01-01",finished_at:"2026-01-01",duration_ms:2,
    stats:{total:2,passed:1,failed:1,env_error:0,env_error_needs_confirm:0,locator_drift:0,
      suspected_bug:1,suspected_bug_needs_confirm:0,requirement_changed:0}};
  assert.equal(buildBusinessGraph(root, [{...run,run_status:"aborted"}],
    {schema_version:1,nodes},run.run_id).source_run_id,null);
  for (const order of [cases,cases.toReversed()]) {
    const graph = buildBusinessGraph(root,[{...run,cases:order},
      {...run,run_id:"r2",started_at:"2026-01-02",run_status:"aborted",cases:[]},
      {...run,run_id:"r3",started_at:"2026-01-03",trigger:"manual",cases:[]}],
      {schema_version:1,nodes},"r2");
    assert.equal(graph.source_run_id,"r1");
    assert.equal(graph.coverage.rate,0.5);
    assert.deepEqual(graph.nodes.map(n => n.status), ["pending","verified"]);
  }
});
