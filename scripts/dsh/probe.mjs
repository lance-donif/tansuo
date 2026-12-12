import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const name = "aitest-check";
export const inject = ["skills", "commands", "tools", "agents", "agentPresets", "agentLoop", "sessionProjections"];

export function apply(ctx) {
  const timer = setTimeout(() => {
    void check(ctx).then(() => console.log("AITEST_CHECK_OK"), error => {
      console.error("AITEST_CHECK_FAILED", error.stack);
    });
  }, 1200);
  ctx.effect(() => () => clearTimeout(timer));
}

async function check(ctx) {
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
