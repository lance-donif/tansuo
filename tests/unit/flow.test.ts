import { test } from "node:test";
import assert from "node:assert/strict";
import { ask, keywords, waitForTask } from "../../src/core/flow.ts";
import { createAssertStep, registerApiResponse } from "../../src/fixtures/assert-step.ts";
import type { APIResponse, TestInfo } from "@playwright/test";
import { makeCase } from "../helpers/case-fixture.ts";

test("multiple options do not consume a free-text answer", async () => {
  const transcript: string[] = [];
  const result = await ask<string>("统计", async input => {
    transcript.push(input);
    if (transcript.length === 1) return { kind: "choice", options: ["华东", "华北"] };
    if (transcript.length === 2) return { kind: "question" };
    return { kind: "answer", value: "完成" };
  }, { answers: ["2026"] });
  assert.deepEqual(transcript, ["统计", "华东", "2026"]);
  assert.equal(result, "完成");
  await assert.rejects(ask("?", async () => ({ kind: "question" })), /待处理/);
  await assert.rejects(ask("?", async () => ({ kind: "choice", options: ["首项"] })), /上限/);
});

test("poll an existing ID, stop on terminal failure, deadline or cancellation", async () => {
  let calls = 0;
  assert.equal(await waitForTask("existing", async id => ++calls < 2 ?
    { state: "pending" } : { state: "done", value: id }, { intervalMs: 1 }), "existing");
  assert.equal(calls, 2);
  await assert.rejects(waitForTask("id", async () => ({ state: "failed", reason: "rejected" })), /rejected/);
  await assert.rejects(waitForTask("id", () => new Promise(() => {}), {timeoutMs: 25}), /超时/);
  await assert.rejects(waitForTask("id", async () => ({ state: "pending" }), { signal: AbortSignal.abort() }), /aborted/);
});

test("an API answer must contain every keyword; empty rules cannot pass", async () => {
  const yaml = makeCase({ project: "demo", id: "a", steps:[{ no:"S1", kind:"assert", text:"check" }],
    expected: [{step:"S1", matcher:"toContainKeywords", value:["订单", "完成"], target:"text"}] });
  const check = createAssertStep(yaml, { attach: async () => {} } as unknown as TestInfo, "");
  const response = (text: string) => registerApiResponse({ status: () => 200, text: async () => text } as APIResponse);
  await check("S1", response("订单已完成"));
  await assert.rejects(check("S1", response("订单已提交")), /完成/);
  for (const bad of ["", [], [" "], [false]]) assert.throws(() => keywords(bad));
});
