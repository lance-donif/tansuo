import { Ajv, type ErrorObject, type SchemaObject, type ValidateFunction } from "ajv";

export type CaseMethod = "crud" | "boundary" | "pairwise" | "state";
export type CaseAutomation = "auto" | "manual";
export type CasePriority = "P0" | "P1" | "P2";
export type CaseLifecycleStatus = "active" | "archived";
export type StepKind = "action" | "assert";

export interface CaseStep {
  no: string;
  kind: StepKind;
  text: string;
}

export interface CaseExpected {
  step: string;
  target?: string;
  matcher: string;
  value?: unknown;
  timeout_ms?: number;
}

export interface CasePictMeta {
  model: string;
  seed: number;
}

export interface CaseYaml {
  schema_version: 1;
  id: string;
  title: string;
  project: string;
  node: string;
  method: CaseMethod;
  automation: CaseAutomation;
  requirement: string;
  owner: string;
  priority: CasePriority;
  flow?: { mode: "ui" | "api" | "mixed"; timeout_ms: number };
  account_role?: string;
  extra_roles?: string[];
  preconditions: string[];
  pict?: CasePictMeta;
  status?: CaseLifecycleStatus;
  steps: CaseStep[];
  expected: CaseExpected[];
}

export interface ManifestJson {
  schema_version: 1;
  playwright_version: string;
  project: string;
  submitter: string;
  created_at?: string;
  cases?: string[];
  has_kb_delta?: boolean;
}

export interface ApprovalJson {
  schema_version: 1;
  case_id: string;
  project: string;
  assert_hash: string;
  approver: string;
  approved_at: string;
}

export interface NodeDefinition {
  id: string;
  name?: string;
  aliases?: string[];
  routes: string[];
}

export interface NodesYaml {
  schema_version: 1;
  nodes: NodeDefinition[];
  excluded_edges?: [string, string][];
}

export type DefectDecision = "confirmed_bug" | "false_positive" | "确认缺陷" | "误报";
export type RequirementDecision = "requirement_changed" | "需求变更";

export interface DefectOverrideEntry {
  case_id: string;
  assert_hash: string;
  cycle_start_run_id: string;
  decision?: DefectDecision;
  severity?: CasePriority;
  reason?: string;
  updated_by?: string;
  updated_at?: string;
}

export interface RequirementOverrideEntry {
  case_id: string;
  assert_hash: string;
  decision: RequirementDecision;
  reason?: string;
  updated_by?: string;
  updated_at?: string;
}

export interface OverridesYaml {
  schema_version: 1;
  project: string;
  defect_overrides?: DefectOverrideEntry[];
  requirement_overrides?: RequirementOverrideEntry[];
}

export interface GovernanceEntry {
  case_id: string;
  status?: CaseLifecycleStatus;
  owner?: string;
  approved_by: string;
  updated_at?: string;
  reason?: string;
}

export interface GovernanceYaml {
  schema_version: 1;
  project: string;
  entries: GovernanceEntry[];
}

export type RunTrigger = "scheduled" | "manual";
export type RunType = "full" | "rerun" | "package";
export type RunStatus = "completed" | "aborted";

export interface QueueJson {
  schema_version?: 1;
  project: string;
  case_ids: string[] | "all";
  workers?: number;
  trigger: RunTrigger;
  requested_at: string;
  requested_by?: string;
}

export type FailureCategory =
  | "suspected_bug"
  | "locator_drift"
  | "env_error"
  | "requirement_changed";

export interface SummaryStats {
  total: number;
  passed: number;
  failed: number;
  env_error: number;
  env_error_needs_confirm: number;
  locator_drift: number;
  suspected_bug: number;
  suspected_bug_needs_confirm: number;
  requirement_changed: number;
}

export interface SummaryCaseResult {
  case_id: string;
  project: string;
  node: string;
  title: string;
  method: CaseMethod;
  priority: CasePriority;
  owner: string;
  assert_hash: string;
  approved: boolean;
  result: "passed" | "failed";
  category?: FailureCategory;
  needs_confirm?: boolean;
  failed_step?: string;
  reason?: string;
  duration_ms: number;
  test_prefix?: string;
  trace_path?: string;
  screenshot_path?: string;
  snippets_used?: string[];
  broken_zip_path?: string;
  navigations: string[];
}

export interface BrokenExportEntry {
  case_id: string;
  project: string;
  owner: string;
  zip_path: string;
}

export interface SummaryJson {
  schema_version: 1;
  run_id: string;
  run_type: RunType;
  trigger: RunTrigger;
  run_status: RunStatus;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  projects: string[];
  aborted_batches?: string[];
  leftover_prefixes?: string[];
  stats: SummaryStats;
  cases: SummaryCaseResult[];
  broken_exports?: BrokenExportEntry[];
}

export type ReceiptPackageStatus = "accepted" | "partial" | "rejected" | "interrupted";
export type ReceiptCaseStatus =
  | "executed"
  | "rejected_broken"
  | "duplicate"
  | "id_conflict"
  | "archived"
  | "version_unsupported"
  | "approval_invalid";

export interface ReceiptCaseItem {
  case_id: string;
  status: ReceiptCaseStatus;
  duplicate_of: string | null;
  result: "passed" | "failed" | "skipped" | null;
  category: FailureCategory | null;
  reason: string | null;
  broken_zip_path?: string;
}

export interface ReceiptJson {
  schema_version: 1;
  package_name: string;
  project: string;
  submitter: string;
  status: ReceiptPackageStatus;
  run_id: string;
  processed_at: string;
  kb_delta_merged?: boolean;
  cases: ReceiptCaseItem[];
}

export type GraphNodeStatus = "verified" | "pending" | "empty";
export type GraphEdgeStatus = "verified" | "pending" | "excluded";

export interface GraphCaseStatus {
  case_id: string;
  title: string;
  status: "verified" | "pending";
  has_failure_flag: boolean;
  last_result?: "passed" | "failed";
  last_category?: FailureCategory;
}

export interface GraphNode {
  id: string;
  project: string;
  registered: boolean;
  status: GraphNodeStatus;
  has_failure_flag: boolean;
  cases: GraphCaseStatus[];
}

export interface GraphEdge {
  from_node: string;
  to_node: string;
  status: GraphEdgeStatus;
  has_failure_flag: boolean;
  case_ids: string[];
}

export interface CandidateNode {
  url_pattern: string;
  project: string;
  seen_in_cases: string[];
}

export interface GraphCoverage {
  verified_nodes: number;
  total_registered_nodes: number;
  rate: number;
}

export interface GraphJson {
  schema_version: 1;
  generated_at: string;
  source_run_id: string | null;
  coverage: GraphCoverage;
  nodes: GraphNode[];
  edges: GraphEdge[];
  candidate_nodes: CandidateNode[];
}

const failureCategorySchema = {
  type: "string",
  enum: ["suspected_bug", "locator_drift", "env_error", "requirement_changed"],
} as const;

const prioritySchema = {
  type: "string",
  enum: ["P0", "P1", "P2"],
} as const;

const methodSchema = {
  type: "string",
  enum: ["crud", "boundary", "pairwise", "state"],
} as const;

export const caseYamlSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: [
    "schema_version",
    "id",
    "title",
    "project",
    "node",
    "method",
    "automation",
    "requirement",
    "owner",
    "priority",
    "preconditions",
    "steps",
    "expected",
  ],
  properties: {
    schema_version: { const: 1 },
    id: { type: "string", minLength: 1 },
    title: { type: "string", minLength: 1 },
    project: { type: "string", minLength: 1 },
    node: { type: "string", minLength: 1 },
    method: methodSchema,
    automation: { type: "string", enum: ["auto", "manual"] },
    requirement: { type: "string", minLength: 1 },
    owner: { type: "string", minLength: 1 },
    priority: prioritySchema,
    flow: {
      type: "object", additionalProperties: false, required: ["mode", "timeout_ms"],
      properties: {
        mode: { enum: ["ui", "api", "mixed"] },
        timeout_ms: { type: "integer", minimum: 100, maximum: 86_400_000 },
      },
    },
    account_role: { type: "string", minLength: 1 },
    extra_roles: {
      type: "array", minItems: 1, uniqueItems: true, items: { type: "string", minLength: 1 },
    },
    preconditions: {
      type: "array",
      items: { type: "string" },
    },
    pict: {
      type: "object",
      additionalProperties: false,
      required: ["model", "seed"],
      properties: {
        model: { type: "string", minLength: 1 },
        seed: { type: "integer" },
      },
    },
    status: { type: "string", enum: ["active", "archived"] },
    steps: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["no", "kind", "text"],
        properties: {
          no: { type: "string", minLength: 1 },
          kind: { type: "string", enum: ["action", "assert"] },
          text: { type: "string", minLength: 1 },
        },
      },
    },
    expected: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["step", "matcher"],
        properties: {
          step: { type: "string", minLength: 1 },
          target: { type: "string", minLength: 1 },
          matcher: { type: "string", minLength: 1 },
          value: {},
          timeout_ms: { type: "integer", minimum: 100, maximum: 120000 },
        },
      },
    },
  },
};

export const manifestJsonSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "playwright_version", "project", "submitter"],
  properties: {
    schema_version: { const: 1 },
    playwright_version: { type: "string", pattern: "^\\d+\\.\\d+(?:\\.\\d+)?$" },
    project: { type: "string", minLength: 1 },
    submitter: { type: "string", minLength: 1 },
    created_at: { type: "string", minLength: 1 },
    cases: {
      type: "array",
      items: { type: "string", minLength: 1 },
    },
    has_kb_delta: { type: "boolean" },
  },
};

export const approvalJsonSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "case_id", "project", "assert_hash", "approver", "approved_at"],
  properties: {
    schema_version: { const: 1 },
    case_id: { type: "string", minLength: 1 },
    project: { type: "string", minLength: 1 },
    assert_hash: { type: "string", minLength: 1 },
    approver: { type: "string", minLength: 1 },
    approved_at: { type: "string", minLength: 1 },
  },
};

export const nodesYamlSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "nodes"],
  properties: {
    schema_version: { const: 1 },
    nodes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "routes"],
        properties: {
          id: { type: "string", pattern: "^[a-zA-Z0-9_-]+\\.[a-zA-Z0-9_.-]+$" },
          name: { type: "string" },
          aliases: {
            type: "array",
            items: { type: "string", minLength: 1 },
          },
          routes: {
            type: "array",
            items: { type: "string", minLength: 1 },
          },
        },
      },
    },
    excluded_edges: {
      type: "array",
      items: {
        type: "array",
        minItems: 2,
        maxItems: 2,
        items: { type: "string", minLength: 1 },
      },
    },
  },
};

export const overridesYamlSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "project"],
  properties: {
    schema_version: { const: 1 },
    project: { type: "string", minLength: 1 },
    defect_overrides: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["case_id", "assert_hash", "cycle_start_run_id"],
        properties: {
          case_id: { type: "string", minLength: 1 },
          assert_hash: { type: "string", minLength: 1 },
          cycle_start_run_id: { type: "string", minLength: 1 },
          decision: {
            type: "string",
            enum: ["confirmed_bug", "false_positive", "确认缺陷", "误报"],
          },
          severity: prioritySchema,
          reason: { type: "string" },
          updated_by: { type: "string" },
          updated_at: { type: "string" },
        },
      },
    },
    requirement_overrides: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["case_id", "assert_hash", "decision"],
        properties: {
          case_id: { type: "string", minLength: 1 },
          assert_hash: { type: "string", minLength: 1 },
          decision: {
            type: "string",
            enum: ["requirement_changed", "需求变更"],
          },
          reason: { type: "string" },
          updated_by: { type: "string" },
          updated_at: { type: "string" },
        },
      },
    },
  },
};

export const governanceYamlSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "project", "entries"],
  properties: {
    schema_version: { const: 1 },
    project: { type: "string", minLength: 1 },
    entries: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["case_id", "approved_by"],
        properties: {
          case_id: { type: "string", minLength: 1 },
          status: { type: "string", enum: ["active", "archived"] },
          owner: { type: "string", minLength: 1 },
          approved_by: { type: "string", minLength: 1 },
          updated_at: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
  },
};

export const queueJsonSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["project", "case_ids", "trigger", "requested_at"],
  properties: {
    schema_version: { const: 1 },
    project: { type: "string", minLength: 1 },
    case_ids: {
      oneOf: [
        { const: "all" },
        {
          type: "array",
          minItems: 1,
          items: { type: "string", minLength: 1 },
        },
      ],
    },
    workers: { type: "integer", minimum: 1, maximum: 64 },
    trigger: { type: "string", enum: ["scheduled", "manual"] },
    requested_at: { type: "string", minLength: 1 },
    requested_by: { type: "string" },
  },
};

export const summaryJsonSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: [
    "schema_version",
    "run_id",
    "run_type",
    "trigger",
    "run_status",
    "started_at",
    "finished_at",
    "duration_ms",
    "projects",
    "stats",
    "cases",
  ],
  properties: {
    schema_version: { const: 1 },
    run_id: { type: "string", minLength: 1 },
    run_type: { type: "string", enum: ["full", "rerun", "package"] },
    trigger: { type: "string", enum: ["scheduled", "manual"] },
    run_status: { type: "string", enum: ["completed", "aborted"] },
    started_at: { type: "string", minLength: 1 },
    finished_at: { type: "string", minLength: 1 },
    duration_ms: { type: "number", minimum: 0 },
    projects: {
      type: "array",
      items: { type: "string", minLength: 1 },
    },
    aborted_batches: {
      type: "array",
      items: { type: "string" },
    },
    leftover_prefixes: {
      type: "array",
      items: { type: "string" },
    },
    stats: {
      type: "object",
      additionalProperties: false,
      required: [
        "total",
        "passed",
        "failed",
        "env_error",
        "env_error_needs_confirm",
        "locator_drift",
        "suspected_bug",
        "suspected_bug_needs_confirm",
        "requirement_changed",
      ],
      properties: {
        total: { type: "integer", minimum: 0 },
        passed: { type: "integer", minimum: 0 },
        failed: { type: "integer", minimum: 0 },
        env_error: { type: "integer", minimum: 0 },
        env_error_needs_confirm: { type: "integer", minimum: 0 },
        locator_drift: { type: "integer", minimum: 0 },
        suspected_bug: { type: "integer", minimum: 0 },
        suspected_bug_needs_confirm: { type: "integer", minimum: 0 },
        requirement_changed: { type: "integer", minimum: 0 },
      },
    },
    cases: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "case_id",
          "project",
          "node",
          "title",
          "method",
          "priority",
          "owner",
          "assert_hash",
          "approved",
          "result",
          "duration_ms",
          "navigations",
        ],
        properties: {
          case_id: { type: "string", minLength: 1 },
          project: { type: "string", minLength: 1 },
          node: { type: "string", minLength: 1 },
          title: { type: "string" },
          method: methodSchema,
          priority: prioritySchema,
          owner: { type: "string" },
          assert_hash: { type: "string" },
          approved: { type: "boolean" },
          result: { type: "string", enum: ["passed", "failed"] },
          category: failureCategorySchema,
          needs_confirm: { type: "boolean" },
          failed_step: { type: "string" },
          reason: { type: "string" },
          duration_ms: { type: "number", minimum: 0 },
          test_prefix: { type: "string" },
          trace_path: { type: "string" },
          screenshot_path: { type: "string" },
          snippets_used: {
            type: "array",
            items: { type: "string" },
          },
          broken_zip_path: { type: "string" },
          navigations: {
            type: "array",
            items: { type: "string" },
          },
        },
      },
    },
    broken_exports: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["case_id", "project", "owner", "zip_path"],
        properties: {
          case_id: { type: "string", minLength: 1 },
          project: { type: "string", minLength: 1 },
          owner: { type: "string", minLength: 1 },
          zip_path: { type: "string", minLength: 1 },
        },
      },
    },
  },
};

export const receiptJsonSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "package_name", "project", "submitter", "status", "run_id", "processed_at", "cases"],
  properties: {
    schema_version: { const: 1 },
    package_name: { type: "string", minLength: 1 },
    project: { type: "string", minLength: 1 },
    submitter: { type: "string", minLength: 1 },
    status: { type: "string", enum: ["accepted", "partial", "rejected", "interrupted"] },
    run_id: { type: "string", minLength: 1 },
    processed_at: { type: "string", minLength: 1 },
    kb_delta_merged: { type: "boolean" },
    cases: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["case_id", "status", "duplicate_of", "result", "category", "reason"],
        properties: {
          case_id: { type: "string", minLength: 1 },
          status: {
            type: "string",
            enum: [
              "executed",
              "rejected_broken",
              "duplicate",
              "id_conflict",
              "archived",
              "version_unsupported",
              "approval_invalid",
            ],
          },
          duplicate_of: { type: ["string", "null"] },
          result: { type: ["string", "null"], enum: ["passed", "failed", "skipped", null] },
          category: {
            type: ["string", "null"],
            enum: ["suspected_bug", "locator_drift", "env_error", "requirement_changed", null],
          },
          reason: { type: ["string", "null"] },
          broken_zip_path: { type: "string" },
        },
      },
    },
  },
};

export const graphJsonSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "generated_at", "source_run_id", "coverage", "nodes", "edges", "candidate_nodes"],
  properties: {
    schema_version: { const: 1 },
    generated_at: { type: "string", minLength: 1 },
    source_run_id: { type: ["string", "null"] },
    coverage: {
      type: "object",
      additionalProperties: false,
      required: ["verified_nodes", "total_registered_nodes", "rate"],
      properties: {
        verified_nodes: { type: "integer", minimum: 0 },
        total_registered_nodes: { type: "integer", minimum: 0 },
        rate: { type: "number", minimum: 0, maximum: 1 },
      },
    },
    nodes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "project", "registered", "status", "has_failure_flag", "cases"],
        properties: {
          id: { type: "string", minLength: 1 },
          project: { type: "string", minLength: 1 },
          registered: { type: "boolean" },
          status: { type: "string", enum: ["verified", "pending", "empty"] },
          has_failure_flag: { type: "boolean" },
          cases: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["case_id", "title", "status", "has_failure_flag"],
              properties: {
                case_id: { type: "string", minLength: 1 },
                title: { type: "string" },
                status: { type: "string", enum: ["verified", "pending"] },
                has_failure_flag: { type: "boolean" },
                last_result: { type: "string", enum: ["passed", "failed"] },
                last_category: failureCategorySchema,
              },
            },
          },
        },
      },
    },
    edges: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from_node", "to_node", "status", "has_failure_flag", "case_ids"],
        properties: {
          from_node: { type: "string", minLength: 1 },
          to_node: { type: "string", minLength: 1 },
          status: { type: "string", enum: ["verified", "pending", "excluded"] },
          has_failure_flag: { type: "boolean" },
          case_ids: {
            type: "array",
            items: { type: "string", minLength: 1 },
          },
        },
      },
    },
    candidate_nodes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["url_pattern", "project", "seen_in_cases"],
        properties: {
          url_pattern: { type: "string", minLength: 1 },
          project: { type: "string", minLength: 1 },
          seen_in_cases: {
            type: "array",
            items: { type: "string", minLength: 1 },
          },
        },
      },
    },
  },
};

const ajv = new Ajv({ allErrors: true });

export const validateCaseYaml: ValidateFunction<CaseYaml> = ajv.compile<CaseYaml>(caseYamlSchema);
export const validateManifestJson: ValidateFunction<ManifestJson> = ajv.compile<ManifestJson>(manifestJsonSchema);
export const validateApprovalJson: ValidateFunction<ApprovalJson> = ajv.compile<ApprovalJson>(approvalJsonSchema);
export const validateNodesYaml: ValidateFunction<NodesYaml> = ajv.compile<NodesYaml>(nodesYamlSchema);
export const validateOverridesYaml: ValidateFunction<OverridesYaml> = ajv.compile<OverridesYaml>(overridesYamlSchema);
export const validateGovernanceYaml: ValidateFunction<GovernanceYaml> = ajv.compile<GovernanceYaml>(governanceYamlSchema);
export const validateQueueJson: ValidateFunction<QueueJson> = ajv.compile<QueueJson>(queueJsonSchema);
export const validateSummaryJson: ValidateFunction<SummaryJson> = ajv.compile<SummaryJson>(summaryJsonSchema);
export const validateReceiptJson: ValidateFunction<ReceiptJson> = ajv.compile<ReceiptJson>(receiptJsonSchema);
export const validateGraphJson: ValidateFunction<GraphJson> = ajv.compile<GraphJson>(graphJsonSchema);

export function formatAjvErrors(errors: ErrorObject[] | null | undefined): string {
  if (!errors || errors.length === 0) {
    return "unknown schema validation error";
  }
  return errors
    .map((err) => {
      const path = err.instancePath || "/";
      return `${path} ${err.message ?? "invalid"}`.trim();
    })
    .join("; ");
}

export function assertValid<T>(
  validator: ValidateFunction<T>,
  data: unknown,
  label: string,
): T {
  if (!validator(data)) {
    throw new Error(`Invalid ${label}: ${formatAjvErrors(validator.errors)}`);
  }
  return data;
}
