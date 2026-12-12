import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { createDefaultConfig, parseLoginUrlPattern, resolveConfigDefaults, type AitestConfig } from "../../src/core/config.ts";

const LEAVES = {
  results_dir: "./out2", shared_dir: "share", library_dir: "./lib", kb_dir: "./kb2",
  headless: true, accounts_file: "./a.yaml", account_pool_slice: "night", browser_executable_path: "C:/browsers/chrome.exe",
  captcha_model_path: "./m.onnx", auth_ttl_ms: 1000, run_timeout_ms: 2000, retention_full_runs: 3,
  approvers: ["qa", "dev"],
} as const;

const SECTIONS = {
  serve: { host: "0.0.0.0", port: 65535 },
  metrics: { minutes_per_case: 2.5 },
  dsh: { max_tokens_per_explore: 0, max_duration_ms: 5 },
  ai: { enabled: true, base_url: "http://ai.internal/v1", api_key: "k", model: "m", max_cases_per_run: 0, max_tokens_per_run: 7 },
} as const;

const PROJECT = { base_url: "http://crm.local", login_url_pattern: "/login", auth_snippets: { normal: "auth-login", auditor: "#snippets/auth-auditor" } };

/** A valid raw config holding exactly the fields the bits select; the last two bits are the project and its auth snippets. */
function build(bits: readonly boolean[]): Record<string, unknown> {
  const raw: Record<string, unknown> = { schema_version: 1 };
  let i = 0;
  for (const key of Object.keys(LEAVES) as (keyof typeof LEAVES)[]) if (bits[i++]) raw[key] = structuredClone(LEAVES[key]);
  for (const [section, fields] of Object.entries(SECTIONS)) {
    const chosen = Object.fromEntries(Object.entries(fields).filter(() => bits[i++]));
    if (Object.keys(chosen).length) raw[section] = chosen;
  }
  if (bits[i++]) {
    raw.projects = { crm: bits[i] ? PROJECT : { base_url: PROJECT.base_url } };
  }
  return raw;
}

const WIDTH = Object.keys(LEAVES).length + Object.values(SECTIONS).reduce((n, fields) => n + Object.keys(fields).length, 0) + 2;
const configs = gen.array(gen.bool(), { minLength: WIDTH, maxLength: WIDTH }).map(build);

propTest("a config keeps what it states and fills the rest from the defaults", property(configs, raw => {
  const defaults = createDefaultConfig();
  const original = structuredClone(raw);
  const resolved = resolveConfigDefaults(raw);
  for (const key of Object.keys(LEAVES) as (keyof typeof LEAVES)[]) {
    assert.deepEqual(resolved[key as keyof AitestConfig], key in raw ? LEAVES[key] : defaults[key as keyof AitestConfig], key);
  }
  for (const [section, fields] of Object.entries(SECTIONS)) {
    for (const field of Object.keys(fields)) {
      const stated = (raw[section] as Record<string, unknown> | undefined)?.[field];
      assert.deepEqual(Reflect.get(resolved[section as keyof typeof SECTIONS], field), stated ?? Reflect.get(defaults[section as keyof typeof SECTIONS], field), `${section}.${field}`);
    }
  }
  const rawCrm = Reflect.get(Reflect.get(raw, "projects") ?? {}, "crm") as Record<string, unknown> | undefined;
  const crm = resolved.projects.crm;
  if (rawCrm) {
    assert.equal(crm?.base_url, rawCrm.base_url);
    assert.equal(crm?.login_url_pattern, rawCrm.login_url_pattern);
    const snippets = rawCrm.auth_snippets as Record<string, string> | undefined;
    assert.deepEqual(crm?.auth_snippets, snippets && Object.fromEntries(
      Object.entries(snippets).map(([role, specifier]) => [role, specifier.replace(/^#snippets\//, "")]),
    ));
  } else {
    assert.deepEqual(resolved.projects, {}, "no project is invented");
  }
  // Resolving is normalizing: a resolved config is already in the shape a raw config must have.
  assert.deepEqual(resolveConfigDefaults(structuredClone(resolved)), resolved, "resolving twice changes nothing");
  assert.deepEqual(raw, original, "the input document is not rewritten");
}));

propTest("the auth snippet prefix is stripped from the front and only there", property(
  gen.tuple(gen.bool(), gen.int({ min: 1, max: 40 }), gen.int({ min: 0, max: 2 })),
  ([prefixed, length, where]) => {
    const name = "a".repeat(length);
    const specifier = (prefixed ? "#snippets/" : "") + name;
    const role = ["normal", "auditor", "*"][where];
    const resolved = resolveConfigDefaults({
      schema_version: 1,
      projects: { crm: { base_url: "http://crm.local", auth_snippets: { [role]: specifier } } },
    });
    assert.deepEqual(Reflect.get(Reflect.get(resolved.projects, "crm"), "auth_snippets"), { [role]: name });
  },
));

const URLS = {
  valid: ["http://a.b", "https://a.b/c?d=1", "http://127.0.0.1:8080/x"],
  invalid: ["a.b", "ftp://a.b", "://x", "http://", "mailto:x@y.z"],
} as const;

propTest("a project base url must be an http or https URL, and the error names the field", property(
  gen.tuple(gen.constantFrom("crm", "hr"), gen.bool(), gen.int({ min: 0, max: 4 })),
  ([project, valid, pick]) => {
    const url = (valid ? URLS.valid : URLS.invalid)[pick % (valid ? URLS.valid.length : URLS.invalid.length)];
    const raw = { schema_version: 1, projects: { [project]: { base_url: url } } };
    if (valid) {
      assert.equal(Reflect.get(Reflect.get(resolveConfigDefaults(raw).projects, project), "base_url"), url);
      return;
    }
    assert.throws(() => resolveConfigDefaults(raw),
      err => err instanceof Error && err.message.includes(`projects.${project}.base_url`));
  },
));

const REGEX_PIECES = ["a", "b", ".", "*", "+", "?", "[a-z]", "(", ")", "x|y", "^", "$"] as const;
const FLAGS = ["g", "i", "m", "s", "u", "y", "d"];

/** A slash-delimited pattern compiles exactly when JavaScript compiles it, with the same source and flags. */
propTest("a slash-delimited login pattern compiles like the JavaScript it denotes", property(
  gen.tuple(
    gen.array(gen.int({ min: 0, max: REGEX_PIECES.length - 1 }), { maxLength: 4 }),
    gen.array(gen.bool(), { minLength: FLAGS.length, maxLength: FLAGS.length }),
  ),
  ([picks, bits]) => {
    const body = picks.map(i => REGEX_PIECES[i]).join("");
    const flags = FLAGS.filter((_, i) => bits[i]).join("");
    const pattern = `/${body}/${flags}`;
    let native: RegExp | undefined;
    try { native = new RegExp(body, flags); } catch { native = undefined; }
    if (!native) {
      assert.throws(() => parseLoginUrlPattern(pattern),
        err => err instanceof Error && err.message.startsWith("Invalid login_url_pattern: "));
      return;
    }
    const parsed = parseLoginUrlPattern(pattern);
    assert.ok(parsed instanceof RegExp, "a slash-delimited pattern becomes a RegExp");
    assert.equal(parsed.source, native.source);
    assert.equal(parsed.flags, native.flags);
  },
));

propTest("any other login pattern is handed back unchanged", property(gen.string({ maxLength: 10 }), text => {
  if (/^\/(.*)\/([a-z]*)$/i.test(text)) return;
  assert.equal(parseLoginUrlPattern(text), text);
}));

propTest("a login pattern JavaScript rejects is reported with its field name", property(
  gen.tuple(gen.int({ min: 0, max: 4 }), gen.string({ maxLength: 6 })),
  ([pick, text]) => {
    const broken = ["/(/", "/a[/", "/*/", "/+/", "/\\/"][pick];
    const project = { base_url: "http://crm.local", login_url_pattern: broken };
    assert.throws(() => resolveConfigDefaults({ schema_version: 1, projects: { crm: project, [text || "hr"]: { base_url: "http://hr.local" } } }),
      err => err instanceof Error && err.message.includes("login_url_pattern"));
  },
));
