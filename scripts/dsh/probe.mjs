import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const name = "aitest-check";
export const inject = ["llm", "skills", "commands", "tools", "agents", "agentPresets", "agentLoop", "sessionProjections"];

export function apply(ctx) {
  const timer = setTimeout(() => {
    void check(ctx).then(() => console.log("AITEST_CHECK_OK"), error => {
      console.error("AITEST_CHECK_FAILED", error.stack);
    });
  }, 1200);
  ctx.effect(() => () => clearTimeout(timer));
}

async function check(ctx) {
  await checkConversations(ctx);
  const cwd = process.cwd();
  const catalog = await ctx.skills.list({ cwd });
  const skills = catalog.filter(s => s.provider === "ai-tester");
  assert.equal(skills.filter(s => s.source === "bundled").length, 12);
  assert.ok(skills.some(s => s.name === "playwright-cli"));
  const main = await ctx.skills.get("ai-tester", { cwd });
  assert.match(main.content, /todo_write/);

  // A Web session receives its native tools from the standard preset. No model request is made.
  const handle = await ctx.agents.create({
    sessionId: "aitest-" + randomUUID(),
    meta: { cwd, agentPreset: "standard" },
    setup: async scope => { await ctx.agentPresets.mount(scope, "standard"); },
    agentOptions: { provider: "deepseek", model: "deepseek-chat" },
  });
  const { agent } = handle;
  try {
    const { result } = await ctx.commands.execute(agent, "/aitest", [], AbortSignal.timeout(15000));
    assert.equal(result.kind, "success", result.text);
    const url = result.text.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    writeFileSync(join(cwd, "workbench.url"), url);
    assert.match(await (await fetch(url)).text(), /测试工作台/);
    assert.deepEqual(await (await fetch(url + "/api/settings")).json(), { headless: false });

    // Exercise the host waterfall with synthetic capacities and no provider request.
    const selection = {provider:"mock",model:"context-fixture"};
    const skill = {id:randomUUID(),role:"user",source:{kind:"user"},
      content:[{type:"text",text:"/ai-tester 验证报表"}]};
    async function step(messages) {
      const decision = await ctx.waterfall("agent/pre-step", {
        agent, turn:1,step:2,messages,modelSelection:selection,signal:AbortSignal.timeout(5000),
      }, async () => ({kind:"enter",messages}));
      return decision.messages.filter(m => m.source.kind === "plugin:ai-tester");
    }
    assert.equal((await step([])).length,0);
    for (const [contextWindow, budget] of [[128000,4096],[256000,8192],[1000000,16384],[128000,4096]]) {
      agent.session.append("request/context",{...selection,contextWindow});
      const notes = await step([skill]);
      assert.equal(notes.length,1);
      assert.ok(notes[0].content[0].text.includes(String(budget)), notes[0].content[0].text);
      assert.equal((await step([])).length,0);
      // The host estimates text at four characters per token. Include pending input.
      for (const [ratio, expected] of [[0.58,"2048"],[0.73,"保存"],[1.01,null]]) {
        const input = {...skill,id:randomUUID(),content:[{type:"text",text:"x".repeat(Math.ceil(4*ratio*contextWindow))}]};
        const notes = await step([input]);
        if (expected === null) assert.equal(notes.length,0);
        else assert.ok(notes[0].content[0].text.includes(expected));
      }
    }
    const { todos } = JSON.parse(main.content.match(/```json\s*(\{"todos":.*?\})\s*```/s)[1]);
    const write = async items => {
      const batch = await ctx.tools.execute({
        agent, signal: AbortSignal.timeout(10000),
        calls: [{ type: "tool-call", id: randomUUID(), name: "todo_write", arguments: JSON.stringify({todos: items}) }],
      });
      return batch.results[0].result;
    };
    const read = () => ctx.sessionProjections.snapshot(agent.session).values.todos;
    assert.equal((await write(todos)).isError, false);
    assert.deepEqual(read(), todos);
    assert.equal((await write([todos[0], todos[0]])).isError, true);
    assert.deepEqual(read(), todos);
    const done = todos.map(t => ({...t, status:"completed"}));
    assert.equal((await write(done)).isError, false);
    assert.deepEqual(read(), done);
  } finally {
    await handle.dispose();
  }
}

// The host drives the whole agent loop. The adapter only supplies deterministic replies.
async function checkConversations(ctx) {
  const entry = createRequire(process.argv[1]).resolve("@deepseek-ai/dsh-llm");
  const { LlmAdapter, createUserMessage } = await import(pathToFileURL(entry).href);
  const calls = [];
  let compacted = false;
  const provider = "aitest-fixture";
  class Fixture extends LlmAdapter {
    async resolveModel(provider, model) {
      return {provider, id:model, name:model, context:{contextWindow:Number(model)}, defaultMaxTokens:4096};
    }
    async *stream({messages,purpose,model}) {
      if (purpose === "compaction") compacted = true;
      if (!purpose) calls.push(messages);
      const first = !purpose && calls.length === 2;
      const id = randomUUID();
      if (first) {
        const args = JSON.stringify({name:"ai-tester"});
        yield {type:"block-start",index:0,blockType:"tool-call"};
        yield {type:"tool-call-delta",index:0,id,name:"skill",argumentsDelta:args};
        yield {type:"block-end",index:0,block:{type:"tool-call",id,name:"skill",arguments:args}};
      } else {
        yield {type:"block-start",index:0,blockType:"text"};
        yield {type:"text-delta",index:0,text:"ok"};
        yield {type:"block-end",index:0,block:{type:"text",text:"ok"}};
      }
      yield {type:"usage",usage:{inputTokens:first ? Math.floor(Number(model)*0.86) : 12000,outputTokens:20}};
      yield {type:"finish",reason:{kind:first?"tool-calls":"stop"}};
    }
  }
  ctx.llm.registerAdapter([provider],new Fixture());
  for (const [model,budget] of [["128000",4096],["256000",8192],["1000000",16384]]) {
    calls.length = 0;
    compacted = false;
    const handle = await ctx.agents.create({
      sessionId:"aitest-"+randomUUID(), meta:{cwd:process.cwd(),agentPreset:"standard"},
      setup: async scope => {await ctx.agentPresets.mount(scope,"standard");},
      agentOptions:{provider,model},
    });
    const agent = handle.agent;
    try {
      async function send(text) {
        const idle = new Promise((resolve,reject) => {
          const timer = setTimeout(() => reject(new Error("Agent failed to settle")),10000);
          const off = ctx.on("agent/status", ({agent:current,status}) => {
            if (current === agent && status === "idle") {clearTimeout(timer);off();resolve();}
          });
        });
        agent.followup(createUserMessage({source:{kind:"user"},content:[{type:"text",text}]}));
        await idle;
      }
      // Put the old document and the current task in separate turns. DSH keeps the recent suffix.
      await send("x".repeat(Number(model)*2));
      await send("测试订单列表"+"y".repeat(Number(model)));
      assert.equal(calls.length,3, "unexpected request count on " + model);
      const notes = calls[2].filter(m => m.source?.kind === "plugin:ai-tester");
      assert.ok(compacted, "host compaction was not triggered on "+model);
      assert.equal(notes.length,1,"missing context after skill tool on " + model);
      assert.match(notes[0].content[0].text,/已压缩/);
      assert.ok(notes[0].content[0].text.includes(String(budget)),notes[0].content[0].text);
    } finally {
      await handle.dispose();
    }
  }
}
