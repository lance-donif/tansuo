import type { CaseYaml } from "../../src/core/schemas.ts";

/**
 * A structurally valid case document. Everything except the fields passed in is a constant
 * placeholder, so tests of pure rules can describe inputs by the fields those rules read.
 */
export function makeCase(
  fields: Pick<CaseYaml, "id" | "project"> & Partial<CaseYaml>,
): CaseYaml {
  return {
    schema_version: 1,
    title: fields.id,
    node: fields.id,
    method: "state",
    automation: "auto",
    requirement: fields.id,
    owner: "qa",
    priority: "P1",
    preconditions: [],
    steps: [{ no: "S1", kind: "action", text: "open" }],
    expected: [],
    ...fields,
  };
}
