import { Ajv, type SchemaObject } from "ajv";
import { formatAjvErrors, type CaseYaml } from "./schemas.ts";
import { readYamlWithFallback, type FallbackReadOptions } from "./yaml-io.ts";

export interface AccountEntry {
  name: string;
  project: string;
  role: string;
  user: string;
  password: string;
}

export interface AccountsFile {
  schema_version: 1;
  slices: Record<string, AccountEntry[]>;
}

export interface AccountBatch {
  project: string;
  accountRole: string;
  cases: CaseYaml[];
  accounts: AccountEntry[];
  workers: number;
  caseAccounts?: Record<string, { primary: AccountEntry; extras: Record<string, AccountEntry> }>;
}

export interface MissingAccountCase {
  caseYaml: CaseYaml;
  project: string;
  accountRole: string;
  reason: string;
}

export interface AccountBatchResult {
  batches: AccountBatch[];
  missing: MissingAccountCase[];
}

const accountEntrySchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["name", "project", "role", "user", "password"],
  properties: {
    name: { type: "string", minLength: 1 },
    project: { type: "string", minLength: 1 },
    role: { type: "string", minLength: 1 },
    user: { type: "string", minLength: 1 },
    password: { type: "string" },
  },
};

const accountsFileSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "slices"],
  properties: {
    schema_version: { const: 1 },
    slices: {
      type: "object",
      additionalProperties: {
        type: "array",
        items: accountEntrySchema,
      },
    },
  },
};

const ajv = new Ajv({ allErrors: true });
const validateAccountsFile = ajv.compile<AccountsFile>(accountsFileSchema);

/**
 * Loads the account list for `sliceName` from `accounts.yaml` (with `.bak` fallback).
 */
export function loadAccounts(
  filePath: string,
  sliceName = "default",
  options?: FallbackReadOptions,
): AccountEntry[] {
  const raw = readYamlWithFallback<unknown>(filePath, options);
  if (!validateAccountsFile(raw)) {
    throw new Error(`Invalid accounts file "${filePath}": ${formatAjvErrors(validateAccountsFile.errors)}`);
  }

  const entries = raw.slices[sliceName];
  if (!entries) {
    throw new Error(`Account slice "${sliceName}" not found in "${filePath}".`);
  }
  return entries.map((entry) => ({ ...entry }));
}

/**
 * Groups automated cases by `(project, account_role)`, matching project-specific
 * or `shared` accounts. Each batch's `workers` equals the number of matched accounts.
 * Cases without any matching account are returned in `missing`.
 */
export function groupCasesByAccountBatch(
  cases: ReadonlyArray<CaseYaml>,
  accounts: ReadonlyArray<AccountEntry>,
  defaultRole = "normal",
): AccountBatchResult {
  const groups = new Map<string, AccountBatch>();
  const missing: MissingAccountCase[] = [];
  const cursors = new Map<string, number>();
  function pool(project: string, role: string): AccountEntry[] {
    return [...accounts.filter(a => a.project === project && a.role === role),
      ...accounts.filter(a => a.project === "shared" && project !== "shared" && a.role === role)];
  }

  for (const caseYaml of cases) {
    if (caseYaml.automation === "manual") continue;
    const { project, extra_roles } = caseYaml;
    const primaryRole = caseYaml.account_role ?? defaultRole;
    const selected: AccountEntry[] = [];
    let candidates: AccountEntry[] = [];
    for (const role of [primaryRole, ...(extra_roles ?? [])]) {
      candidates = pool(project, role);
      const cursorKey = `${project}\0${role}`;
      const start = cursors.get(cursorKey) ?? 0;
      const ordered = candidates.slice(start).concat(candidates.slice(0, start));
      const next = ordered.find(a => !selected.some(other => other.name === a.name || other.user === a.user));
      if (!next) {
        missing.push({ caseYaml, project, accountRole: role,
          reason: `No available account for project="${project}", role="${role}".` });
        break;
      }
      selected.push(next);
      if (extra_roles) cursors.set(cursorKey, (candidates.indexOf(next) + 1) % candidates.length);
    }
    if (selected.length !== 1 + (extra_roles?.length ?? 0)) continue;
    const key = JSON.stringify([project, extra_roles ? null : primaryRole]);
    const group: AccountBatch = groups.get(key) ?? {
      project, accountRole: extra_roles ? "multi-role" : primaryRole, cases: [],
      accounts: extra_roles ? [] : candidates, workers: extra_roles ? 1 : candidates.length,
      ...(extra_roles ? { caseAccounts: Object.create(null) } : {}),
    };
    if (extra_roles && group.caseAccounts) {
      group.caseAccounts[caseYaml.id] = { primary: selected[0],
        extras: Object.fromEntries(extra_roles.map((role, index) => [role, selected[index + 1]])) };
      for (const account of selected) if (!group.accounts.includes(account)) group.accounts.push(account);
    }
    group.cases.push(caseYaml);
    groups.set(key, group);
  }

  return { batches: [...groups.values()], missing };
}
