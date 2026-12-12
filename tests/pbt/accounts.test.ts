import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { groupCasesByAccountBatch, type AccountEntry } from "../../src/core/accounts.ts";
import type { CaseYaml } from "../../src/core/schemas.ts";
import { makeCase } from "../helpers/case-fixture.ts";

const ROLES = ["normal", "auditor"] as const;
const role = gen.constantFrom(...ROLES);
const project = gen.constantFrom("crm", "hr", "shared");

/** Up to four accounts with unique names; three `user` values make shared users common. */
const accountsGen = gen.array(gen.tuple(project, role, gen.int({ min: 0, max: 2 })), { maxLength: 4 })
  .map(entries => entries.map(([p, r, u], i): AccountEntry =>
    ({ name: "a" + i, project: p, role: r, user: "u" + u, password: "" })));

const casesGen = gen.array(
  gen.tuple(project, gen.option(role), gen.option(gen.uniqueArray(role, { minLength: 1, maxLength: 2 })),
    gen.constantFrom("auto", "auto", "manual")),
  { maxLength: 5 },
).map(fields => fields.map(([p, accountRole, extraRoles, automation], i) => makeCase({
  id: "c" + i, project: p, automation,
  ...(accountRole ? { account_role: accountRole } : {}),
  ...(extraRoles ? { extra_roles: extraRoles } : {}),
})));

const world = gen.tuple(accountsGen, casesGen, gen.constantFrom(...ROLES));

function ids(cases: ReadonlyArray<CaseYaml>): string[] {
  return cases.map(c => c.id).sort();
}

function requestedRoles(c: CaseYaml, defaultRole: string): string[] {
  return [c.account_role ?? defaultRole, ...(c.extra_roles ?? [])];
}

/** Accounts the scheduler matches for a role: the project's own first, then the shared pool. */
function pool(accounts: ReadonlyArray<AccountEntry>, project: string, role: string): AccountEntry[] {
  const matches = (a: AccountEntry) => a.role === role && (a.project === project || (a.project === "shared" && project !== "shared"));
  const own = accounts.filter(a => matches(a) && a.project === project);
  return [...own, ...accounts.filter(a => matches(a) && !own.includes(a))];
}

propTest("every automated case is scheduled exactly once or reported missing exactly once", property(world, ([accounts, cases, defaultRole], cx) => {
  const { batches, missing } = groupCasesByAccountBatch(cases, accounts, defaultRole);
  const automated = cases.filter(c => c.automation !== "manual");
  cx.collect(missing.length ? "has-missing" : "all-scheduled");
  assert.deepEqual(
    ids([...batches.flatMap(b => b.cases), ...missing.map(m => m.caseYaml)]),
    ids(automated),
    "each automated case id appears exactly once across batches and missing",
  );
  for (const { caseYaml, project, accountRole } of missing) {
    assert.equal(caseYaml.automation, "auto", "manual cases are dropped, never reported");
    assert.equal(project, caseYaml.project);
    assert.ok(requestedRoles(caseYaml, defaultRole).includes(accountRole), "the reported role was requested");
  }
}));

propTest("an ordinary batch runs one worker per matching account of its project or the shared pool", property(world, ([accounts, cases, defaultRole]) => {
  for (const batch of groupCasesByAccountBatch(cases, accounts, defaultRole).batches) {
    if (batch.caseAccounts) continue;
    assert.ok(batch.cases.length > 0, "a batch is only created for a case");
    assert.ok(batch.accounts.length > 0, "a batch always has at least one account");
    assert.equal(batch.workers, batch.accounts.length, "ordinary batches stay parallel");
    for (const account of batch.accounts) {
      assert.equal(account.role, batch.accountRole);
      assert.ok(account.project === batch.project || (account.project === "shared" && batch.project !== "shared"),
        "only accounts of the project or of the shared pool join");
    }
    for (const c of batch.cases) assert.equal(c.account_role ?? defaultRole, batch.accountRole);
  }
}));

propTest("a multi-role batch is serial and gives each case distinct accounts with the requested roles", property(world, ([accounts, cases, defaultRole], cx) => {
  const batches = groupCasesByAccountBatch(cases, accounts, defaultRole).batches;
  cx.collect(batches.some(b => b.caseAccounts) ? "has-multi-role" : "no-multi-role");
  for (const batch of batches) {
    if (!batch.caseAccounts) continue;
    assert.equal(batch.workers, 1, "multi-role batches are serial");
    assert.deepEqual(Object.keys(batch.caseAccounts).sort(), ids(batch.cases));
    for (const c of batch.cases) {
      const assigned: { primary: AccountEntry; extras: Record<string, AccountEntry> } = batch.caseAccounts[c.id];
      const all: AccountEntry[] = [assigned.primary, ...Object.values(assigned.extras)];
      assert.equal(new Set(all.map(a => a.name)).size, all.length, "accounts differ by name");
      assert.equal(new Set(all.map(a => a.user)).size, all.length, "accounts differ by user");
      assert.deepEqual(Object.keys(assigned.extras), c.extra_roles);
      assert.equal(assigned.primary.role, c.account_role ?? defaultRole);
      for (const [r, account] of Object.entries(assigned.extras)) assert.equal(account.role, r);
      for (const account of all) assert.ok(batch.accounts.includes(account), "assigned accounts are listed on the batch");
    }
  }
}));

propTest("a case is missing only for a requested role, and never when every requested role has room", property(world, ([accounts, cases, defaultRole]) => {
  const { batches, missing } = groupCasesByAccountBatch(cases, accounts, defaultRole);
  const scheduled = new Set(batches.flatMap(b => b.cases.map(c => c.id)));
  for (const { caseYaml, accountRole } of missing) {
    assert.ok(!scheduled.has(caseYaml.id), "a missing case is not scheduled");
    assert.ok(requestedRoles(caseYaml, defaultRole).includes(accountRole));
  }
  const roomy = cases.every(c => c.automation === "manual" || requestedRoles(c, defaultRole).every(r =>
    new Set(pool(accounts, c.project, r).map(a => a.user)).size >= 1 + (c.extra_roles?.length ?? 0)));
  if (roomy) assert.deepEqual(missing, [], "enough distinct users in every requested pool means nobody is missing");
}));

const account = (name: string, project: string, role: string, user: string): AccountEntry =>
  ({ name, project, role, user, password: "" });

propTest("multi-role cases take their primary account round-robin from the role pool", property(world, ([accounts, cases, defaultRole]) => {
  const batches = groupCasesByAccountBatch(cases, accounts, defaultRole).batches;
  const extraRoles = new Set(cases.flatMap(c => c.extra_roles ?? []));
  const turn = new Map<string, number>();
  for (const c of cases) {
    if (c.automation === "manual" || !c.extra_roles || extraRoles.has(c.account_role ?? defaultRole)) continue;
    const role = c.account_role ?? defaultRole;
    const candidates = pool(accounts, c.project, role);
    if (!candidates.length) continue;
    const taken = turn.get(c.project + "\0" + role) ?? 0;
    turn.set(c.project + "\0" + role, taken + 1);
    const primary = batches.find(b => b.caseAccounts?.[c.id])?.caseAccounts?.[c.id].primary;
    if (primary) assert.equal(primary.name, candidates[taken % candidates.length].name);
  }
}).example([[
  [account("a0", "shared", "normal", "u0"), account("a1", "crm", "normal", "u0"), account("a2", "crm", "auditor", "u1")],
  [makeCase({ id: "c0", project: "crm", account_role: "normal", extra_roles: ["auditor"] })],
  "normal",
]]));

propTest("no batch lists the same account twice", property(world, ([accounts, cases, defaultRole]) => {
  for (const batch of groupCasesByAccountBatch(cases, accounts, defaultRole).batches) {
    assert.equal(new Set(batch.accounts.map(a => a.name)).size, batch.accounts.length);
  }
}));
