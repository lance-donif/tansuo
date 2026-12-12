import assert from "node:assert/strict";
import { test } from "node:test";
import { createDefaultConfig } from "../../src/core/config.ts";
import { suggestScenarios } from "../../src/core/plan.ts";

test("optional Jev-compatible gateway receives only selected IDs and titles; incomplete replies fail", async () => {
  const scope = [{project:"demo", id:"R-1",title:"生成报表",source:"private.docx"}];
  const ai = {...createDefaultConfig().ai, base_url:"http://localhost/v1",model:"jev"};
  await assert.rejects(suggestScenarios(ai,scope), /Configure/);
  ai.enabled = true;
  const result = await suggestScenarios(ai,scope, async (url, init) => {
    assert.equal(url,"http://localhost/v1/chat/completions");
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.model,"jev");
    assert.deepEqual(JSON.parse(payload.messages[1].content), [{id:"R-1",title:"生成报表"}]);
    return Response.json({choices:[{message:{content:'[{"id":"R-1","scenarios":["空报表"]}]'}}]});
  });
  assert.deepEqual(result[0].scenarios, ["空报表"]);
  await assert.rejects(suggestScenarios(ai,scope,async () =>
    Response.json({choices:[{message:{content:"[]"}}]})),/Incomplete/);
});
