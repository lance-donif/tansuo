import { existsSync, readFileSync } from "node:fs";
import { parseDocument } from "yaml";
import { Ajv, type SchemaObject } from "ajv";
import { formatAjvErrors } from "./schemas.ts";
import { readYamlWithFallback, writeAtomicWithBak, type FallbackReadOptions } from "./yaml-io.ts";

export interface ProjectConfig {
  base_url: string;
  auth_snippets?: Record<string, string>;
  login_url_pattern?: string;
}

export interface ServeConfig {
  host: string;
  port: number;
}

export interface MetricsConfig {
  minutes_per_case: number;
}

export interface DshConfig {
  max_tokens_per_explore: number;
  max_duration_ms: number;
}

export interface AiConfig {
  enabled: boolean;
  base_url: string;
  api_key: string;
  model: string;
  max_cases_per_run: number;
  max_tokens_per_run: number;
}

export interface AitestConfig {
  schema_version: 1;
  projects: Record<string, ProjectConfig>;
  results_dir: string;
  shared_dir: string;
  library_dir: string;
  kb_dir: string;
  accounts_file: string;
  account_pool_slice: string;
  headless: boolean;
  browser_executable_path: string;
  captcha_model_path: string;
  auth_ttl_ms: number;
  run_timeout_ms: number;
  retention_full_runs: number;
  approvers: string[];
  serve: ServeConfig;
  metrics: MetricsConfig;
  dsh: DshConfig;
  ai: AiConfig;
}

export function createDefaultConfig(): AitestConfig {
  return {
    schema_version: 1,
    projects: {},
    results_dir: "./out",
    shared_dir: "",
    library_dir: "./library",
    kb_dir: "./kb",
    accounts_file: "./accounts.yaml",
    account_pool_slice: "default",
    headless: false,
    browser_executable_path: "",
    captcha_model_path: "./models/captcha.onnx",
    auth_ttl_ms: 43_200_000,
    run_timeout_ms: 1_800_000,
    retention_full_runs: 30,
    approvers: [],
    serve: {
      host: "127.0.0.1",
      port: 3780,
    },
    metrics: {
      minutes_per_case: 5,
    },
    dsh: {
      max_tokens_per_explore: 100_000,
      max_duration_ms: 600_000,
    },
    ai: {
      enabled: false,
      base_url: "",
      api_key: "",
      model: "",
      max_cases_per_run: 10,
      max_tokens_per_run: 50_000,
    },
  };
}

export const aitestConfigSchema: SchemaObject = {
  type: "object",
  additionalProperties: false,
  required: ["schema_version"],
  properties: {
    schema_version: { const: 1 },
    projects: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        required: ["base_url"],
        properties: {
          base_url: { type: "string", minLength: 1 },
          auth_snippets: {
            type: "object",
            propertyNames: { type: "string", minLength: 1 },
            additionalProperties: { type: "string", minLength: 1 },
          },
          login_url_pattern: { type: "string", minLength: 1 },
        },
      },
    },
    results_dir: { type: "string", minLength: 1 },
    shared_dir: { type: "string" },
    library_dir: { type: "string", minLength: 1 },
    kb_dir: { type: "string", minLength: 1 },
    accounts_file: { type: "string", minLength: 1 },
    account_pool_slice: { type: "string", minLength: 1 },
    headless: { type: "boolean" },
    browser_executable_path: { type: "string" },
    captcha_model_path: { type: "string" },
    auth_ttl_ms: { type: "integer", minimum: 1 },
    run_timeout_ms: { type: "integer", minimum: 1 },
    retention_full_runs: { type: "integer", minimum: 1 },
    approvers: {
      type: "array",
      items: { type: "string", minLength: 1 },
    },
    serve: {
      type: "object",
      additionalProperties: false,
      properties: {
        host: { type: "string", minLength: 1 },
        port: { type: "integer", minimum: 1, maximum: 65535 },
      },
    },
    metrics: {
      type: "object",
      additionalProperties: false,
      properties: {
        minutes_per_case: { type: "number", exclusiveMinimum: 0 },
      },
    },
    dsh: {
      type: "object",
      additionalProperties: false,
      properties: {
        max_tokens_per_explore: { type: "integer", minimum: 0 },
        max_duration_ms: { type: "integer", minimum: 1 },
      },
    },
    ai: {
      type: "object",
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean" },
        base_url: { type: "string" },
        api_key: { type: "string" },
        model: { type: "string" },
        max_cases_per_run: { type: "integer", minimum: 0 },
        max_tokens_per_run: { type: "integer", minimum: 0 },
      },
    },
  },
};

type RawAitestConfig = Partial<Omit<AitestConfig, "serve" | "metrics" | "dsh" | "ai">> & {
  schema_version: 1;
  serve?: Partial<ServeConfig>;
  metrics?: Partial<MetricsConfig>;
  dsh?: Partial<DshConfig>;
  ai?: Partial<AiConfig>;
};

const ajv = new Ajv({ allErrors: true });
const validateRawConfig = ajv.compile<RawAitestConfig>(aitestConfigSchema);

function assertHttpUrl(value: string, fieldName: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid aitest config: ${fieldName} must be a valid URL, got "${value}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid aitest config: ${fieldName} must use http:// or https://, got "${value}"`,
    );
  }
}

/** Slash-delimited patterns are regexes. Other values match URL substrings. */
export function parseLoginUrlPattern(pattern: string): RegExp | string {
  const literal = /^\/(.*)\/([a-z]*)$/i.exec(pattern);
  if (!literal) return pattern;
  try {
    return new RegExp(literal[1], literal[2]);
  } catch (cause) {
    throw new Error(`Invalid login_url_pattern: ${pattern}`, { cause });
  }
}

export function resolveConfigDefaults(raw: unknown): AitestConfig {
  if (!validateRawConfig(raw)) {
    throw new Error(`Invalid aitest config: ${formatAjvErrors(validateRawConfig.errors)}`);
  }

  const defaults = createDefaultConfig();
  const projects: Record<string, ProjectConfig> = {};
  if (raw.projects) {
    for (const [projectName, projectCfg] of Object.entries(raw.projects)) {
      assertHttpUrl(projectCfg.base_url, `projects.${projectName}.base_url`);
      if (projectCfg.login_url_pattern) parseLoginUrlPattern(projectCfg.login_url_pattern);
      projects[projectName] = { ...projectCfg };
      if (projectCfg.auth_snippets) {
        projects[projectName].auth_snippets = Object.fromEntries(
          Object.entries(projectCfg.auth_snippets).map(([role, specifier]) => {
            const name = specifier.replace(/^#snippets\//, "");
            if (!name) throw new Error(`Empty auth snippet for ${projectName}/${role}`);
            return [role, name];
          }),
        );
      }
    }
  }

  const resolved: AitestConfig = {
    schema_version: 1,
    projects,
    results_dir: raw.results_dir ?? defaults.results_dir,
    shared_dir: raw.shared_dir ?? defaults.shared_dir,
    library_dir: raw.library_dir ?? defaults.library_dir,
    kb_dir: raw.kb_dir ?? defaults.kb_dir,
    accounts_file: raw.accounts_file ?? defaults.accounts_file,
    account_pool_slice: raw.account_pool_slice ?? defaults.account_pool_slice,
    headless: raw.headless ?? defaults.headless,
    browser_executable_path: raw.browser_executable_path ?? defaults.browser_executable_path,
    captcha_model_path: raw.captcha_model_path ?? defaults.captcha_model_path,
    auth_ttl_ms: raw.auth_ttl_ms ?? defaults.auth_ttl_ms,
    run_timeout_ms: raw.run_timeout_ms ?? defaults.run_timeout_ms,
    retention_full_runs: raw.retention_full_runs ?? defaults.retention_full_runs,
    approvers: raw.approvers ? [...raw.approvers] : defaults.approvers,
    serve: {
      ...defaults.serve,
      ...raw.serve,
    },
    metrics: {
      ...defaults.metrics,
      ...raw.metrics,
    },
    dsh: {
      ...defaults.dsh,
      ...raw.dsh,
    },
    ai: {
      ...defaults.ai,
      ...raw.ai,
    },
  };

  if (resolved.ai.base_url) {
    assertHttpUrl(resolved.ai.base_url, "ai.base_url");
  }

  return resolved;
}

/**
 * Loads `aitest.config.yaml` (falling back to `.bak` on YAML syntax errors),
 * validates schema & URLs, and returns a normalized `AitestConfig`.
 */
export function loadConfig(
  configPath = "./aitest.config.yaml",
  options?: FallbackReadOptions,
): AitestConfig {
  const raw = readYamlWithFallback<unknown>(configPath, options);
  return resolveConfigDefaults(raw);
}

/** Edit the on-disk document, preserving comments and avoiding normalized defaults. */
export function saveBrowserMode(headless: boolean, path = "./aitest.config.yaml"): void {
  const source = existsSync(path) ? readFileSync(path, "utf8") : "schema_version: 1\nprojects: {}\n";
  const doc = parseDocument(source);
  if (doc.errors.length) throw doc.errors[0];
  doc.set("headless", headless);
  resolveConfigDefaults(doc.toJS());
  writeAtomicWithBak(path, doc.toString(), 0o600);
}
