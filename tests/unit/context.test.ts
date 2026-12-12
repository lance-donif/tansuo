import assert from "node:assert/strict";
import { test } from "node:test";
import { requirementPage } from "../../src/cli/commands/context.ts";
import { pageBudget, registerContext, SKILL_MARKER, type ContextScope } from "../../plugins/dsh-ai-tester/context.ts";

test("context budget adapts before host pressure and does not assume an unknown model is large", () => {
  for (const [window, size] of [[128000,4096],[131072,4096],[256000,8192],[262144,8192],[1000000,16384],[1048576,16384]]) {
    assert.equal(pageBudget(window,0),size);
    assert.equal(pageBudget(window,Math.ceil(window*.55)),2048);
    assert.equal(pageBudget(window,Math.ceil(window*.70)),0);
    assert.equal(pageBudget(window,window*2),0);
  }
  assert.equal(pageBudget(undefined,0),4096);
  assert.equal(pageBudget(128000,NaN),0);
});

test("a cursor cannot silently skip requirements after a plan change", () => {
  const rows = [{project:"a",id:"1",source:"x",title:"字".repeat(2000)}];
  const {next} = JSON.parse(requirementPage(rows,2048));
  assert.throws(() => requirementPage([{...rows[0],project:"b"}],2048,next), /stale/);
  assert.throws(() => requirementPage([],2048,next), /stale/);
  assert.throws(() => requirementPage(rows,999999));
  assert.equal(JSON.parse(requirementPage([],2048)).next,null);
});

test("only the active session receives a reminder, once per pressure band and successful compaction", async () => {
  const session = {};
  const other = {};
  const route = {provider:"fixture",model:"large"};
  let used = 0;
  let event!: (session: object, event:object) => void;
  let before!: Parameters<ContextScope["on"]>[1];
  registerContext({
    on(name:string, fn:unknown) {
      if (name === "session/event") event = fn as typeof event;
      else before = fn as typeof before;
    },
    tokenMeter: {
      contextPressure: () => ({contextWindow:1000000}),
      measure: () => ({totalTokens:used}),
      estimateMessage: () => 200,
    },
  });
  const step = async (s = session, modelSelection = route, signal = new AbortController().signal) => {
    const result = await before({agent:{session:s},modelSelection,signal},async () => ({kind:"enter",messages:[]}));
    assert.equal(result.kind,"enter");
    return result.messages[0]?.content[0].text ?? "";
  };
  const skill = {role:"tool",source:{kind:"tool"},content:[{type:"text", text:'<skill_content name="ai-tester">\n'+SKILL_MARKER}]};
  event(session,{type:"request/context",data:route});
  event(session,{type:"tool/result",data:{message:{...skill,isError:true}}});
  assert.equal(await step(),"");
  event(session,{type:"tool/result",data:{message:skill}});
  assert.equal(await step(other),"");
  assert.equal(await step(session,route,AbortSignal.abort()),"");
  const initial = await step();
  assert.match(initial,/16384/);
  assert.match(initial,/单例复测.*summary\.json/);
  assert.equal(await step(),"");
  event(session,{type:"compaction/end",data:{error:"cancelled"}});
  assert.equal(await step(),"");
  event(session,{type:"compaction/end",data:{}});
  const resumed = await step();
  assert.match(resumed,/已压缩/);
  assert.match(resumed,/归档、校验、回放/);
  assert.equal(await step(),"");
  assert.match(await step(session,{...route,model:"unknown"}),/4096/);
  used = 560000;
  assert.match(await step(),/2048/);
  used = 750000;
  assert.match(await step(),/保存/);
  used = 999999;
  event(session,{type:"compaction/end",data:{}});
  assert.equal(await step(),"");
  used = 0;
  assert.match(await step(),/已压缩/);
  event(session,{type:"workspace-root/change"});
  assert.equal(await step(),"");
  event(session,{type:"tool/result",data:{message:skill}});
  const user = async (text: string) => {
    event(session,{type:"turn/end"});
    event(session,{type:"turn/start"});
    const result = await before({agent:{session},modelSelection:route,signal:new AbortController().signal},
      async () => ({kind:"enter",messages:[{role:"user",source:{kind:"user"},content:[{type:"text",text}]}]}));
    assert.equal(result.kind,"enter");
    return result.messages[1]?.content[0].text ?? "";
  };
  assert.match(await user("继续"), /test-plan/);
  assert.equal(await user("查询天气"), "");
  assert.equal(await user("继续"), "");
});
