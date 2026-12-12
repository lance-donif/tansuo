import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { validateCaseYaml } from "../../src/core/schemas.ts";
import { makeCase } from "../helpers/case-fixture.ts";

const validCases = gen.record({
  id: gen.string({ minLength: 1, maxLength: 16 }),
  project: gen.constantFrom("crm", "hr", "billing"),
  roles: gen.uniqueArray(gen.constantFrom("normal", "auditor", "admin"), { minLength: 1, maxLength: 3 }),
}).map(({ id, project, roles }) => makeCase({
  id,
  project,
  extra_roles: roles,
  expected: [{ step: "S1", matcher: "toBeVisible", timeout_ms: 100 + (id.length % 120_000) }],
}));

propTest("a structurally valid generated case always passes schema validation", property(validCases, caseYaml => {
  assert.equal(validateCaseYaml(caseYaml), true, JSON.stringify(validateCaseYaml.errors));
}));

const mutations = gen.tuple(validCases, gen.int({ min: 0, max: 2 }));

propTest("a single invalid field mutation is rejected with a path to that field", property(mutations, ([source, mutation]) => {
  const broken: Record<string, unknown> = { ...structuredClone(source) };
  if (mutation === 0) {
    (broken.expected as Array<Record<string, unknown>>)[0].timeout_ms = 99;
  } else if (mutation === 1) {
    broken.extra_roles = ["normal", "normal"];
  } else {
    broken.priority = 1;
  }

  assert.equal(validateCaseYaml(broken), false);
  const errors = validateCaseYaml.errors ?? [];
  const expectedFragment = mutation === 0 ? "/expected/0/timeout_ms"
    : mutation === 1 ? "/extra_roles" : "/priority";
  assert.ok(errors.some(error => error.instancePath === expectedFragment),
    `expected validation error at ${expectedFragment}, got ${JSON.stringify(errors)}`);
}));
