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
  const grouped = new Map<string, { project: string; accountRole: string; cases: CaseYaml[] }>();

  for (const c of cases) {
    if (c.automation === "manual") {
      continue;
    }
    const accountRole = c.account_role ?? defaultRole;
    const key = `${c.project}\0${accountRole}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.cases.push(c);
    } else {
      grouped.set(key, {
        project: c.project,
        accountRole,
        cases: [c],
      });
    }
  }

  const batches: AccountBatch[] = [];
  const missing: MissingAccountCase[] = [];

  for (const group of grouped.values()) {
    const projectAccounts = accounts.filter(
      (a) => a.project === group.project && a.role === group.accountRole,
    );
    const sharedAccounts = accounts.filter(
      (a) => a.project === "shared" && a.role === group.accountRole,
    );
    const matched = [...projectAccounts, ...sharedAccounts];

    if (matched.length === 0) {
      for (const caseYaml of group.cases) {
        missing.push({
          caseYaml,
          project: group.project,
          accountRole: group.accountRole,
          reason: `No available account for project="${group.project}", role="${group.accountRole}".`,
        });
      }
      continue;
    }

    batches.push({
      project: group.project,
      accountRole: group.accountRole,
      cases: group.cases,
      accounts: matched,
      workers: matched.length,
    });
  }

  return { batches, missing };
}
