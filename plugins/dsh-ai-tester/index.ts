import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { createDefaultConfig, loadConfig, type AitestConfig } from "../../src/core/config.ts";
import {
  runHiveExploration,
  type HiveExploreOptions,
  type HiveExploreResult,
  type HiveHostBridge,
  type HiveTaskSpec,
} from "./hive.ts";

export const EXPECTED_DSH_VERSION = "0.1.0";
const BUNDLED_SKILL_RANK = 600;
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface CordisSkillProviderControl {
  invalidate(): void;
}

export interface CordisSkillCandidate {
  path?: string;
  name: string;
  description: string;
  whenToUse?: string;
  invocation: {
    modelInvocable: boolean;
    userInvocable: boolean;
  };
  source: string;
  provider: string;
  resourceBase?: { kind: "directory"; path: string };
  rank: number;
  locator: string;
  metadata?: Record<string, unknown>;
}

export interface CordisSkillDefinition {
  path?: string;
  name: string;
  description: string;
  whenToUse?: string;
  invocation: {
    modelInvocable: boolean;
    userInvocable: boolean;
  };
  source: string;
  provider: string;
  resourceBase?: { kind: "directory"; path: string };
  metadata?: Record<string, unknown>;
  content: string;
}

export interface CordisSkillProvider {
  name: string;
  list(options: { signal?: AbortSignal }): Promise<{ candidates: CordisSkillCandidate[]; complete: boolean }>;
  get(candidate: CordisSkillCandidate, options: { signal?: AbortSignal }): Promise<CordisSkillDefinition | undefined>;
}

export interface CordisSkillsService {
  registerProvider(factory: (control: CordisSkillProviderControl) => CordisSkillProvider): unknown;
}

export interface CordisMcpManager {
  register(
    name: string,
    entry: {
      transport: "stdio" | "streamable-http";
      command?: string;
      args?: string[];
      toolLoading?: "eager" | "on-demand";
    },
  ): () => void;
}

export interface CordisContext {
  skills: CordisSkillsService;
  logger?: {
    warn(message: string): void;
  };
  inject?: (
    deps: readonly string[],
    callback: (scope: { mcpManager?: CordisMcpManager }) => void,
  ) => void;
}

export interface DshPluginConfig {
  expectedDshVersion?: string;
  configPath?: string;
  skillsDir?: string;
  serveUrl?: string;
}

export interface DshSkillsRegistry {
  registerDirectory(dirPath: string): void;
}

export interface DshWebViewDescriptor {
  id: string;
  title: string;
  url: string;
}

export interface DshUiHost {
  registerWebView(view: DshWebViewDescriptor): void;
}

export interface DshHostContext {
  dshVersion: string;
  skills: DshSkillsRegistry;
  ui?: DshUiHost;
  hive?: HiveHostBridge;
  registerCommand?: (name: string, handler: (args: Record<string, unknown>) => Promise<unknown>) => void;
}

export interface RegisteredDshPlugin {
  name: string;
  version: string;
  dshVersion: string;
  skillsDir: string;
  serveUrl: string;
  runHiveExplore(
    project: string,
    targetUrl: string,
    goal: string,
    tasks: HiveTaskSpec[],
  ): Promise<HiveExploreResult>;
}

function resolvePackageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "..", ".."),
    resolve(here, "..", "..", ".."),
    resolve(process.cwd()),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "skills")) && existsSync(join(dir, "package.json"))) {
      return dir;
    }
  }
  return candidates[0];
}

function resolveDefaultSkillsDir(): string {
  return join(resolvePackageRoot(), "skills");
}

function parseSkillFrontmatter(raw: string): {
  name: string;
  description: string;
  whenToUse?: string;
  modelInvocable: boolean;
  userInvocable: boolean;
  metadata?: Record<string, unknown>;
  body: string;
} | null {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return null;
  }
  const parsed = parseYaml(match[1]) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const data = parsed as Record<string, unknown>;
  const skillName = typeof data.name === "string" ? data.name.trim() : "";
  const description = typeof data.description === "string" ? data.description.trim() : "";
  if (!SKILL_NAME_RE.test(skillName) || description.length === 0) {
    return null;
  }
  const disableModel = data["disable-model-invocation"] === true;
  const userInvocable = data["user-invocable"] !== false;
  const whenToUse =
    typeof data.whenToUse === "string" && data.whenToUse.trim().length > 0
      ? data.whenToUse.trim()
      : undefined;
  const metadata =
    data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
      ? (data.metadata as Record<string, unknown>)
      : undefined;

  return {
    name: skillName,
    description,
    ...(whenToUse ? { whenToUse } : {}),
    modelInvocable: !disableModel,
    userInvocable,
    ...(metadata ? { metadata } : {}),
    body: raw.slice(match[0].length).trim(),
  };
}

function loadPluginAitestConfig(configPath?: string): AitestConfig {
  const target = configPath ?? "./aitest.config.yaml";
  if (existsSync(target)) {
    return loadConfig(target);
  }
  return createDefaultConfig();
}

/**
 * Cordis plugin identity & required service injection for DSH bundle loading.
 */
export const name = "ai-tester";
export const inject = ["skills"] as const;

/**
 * Cordis plugin entry invoked by DeepSeek Harness when loading the `ai-tester` bundle.
 * Registers all flat `<kebab-case>/SKILL.md` directories under `skills/` into `ctx.skills`.
 */
export function apply(ctx: CordisContext): void {
  const skillsDir = resolveDefaultSkillsDir();
  if (!existsSync(skillsDir)) {
    ctx.logger?.warn(`[ai-tester] Skills directory not found: ${skillsDir}`);
    return;
  }

  ctx.skills.registerProvider(() => ({
    name: "ai-tester",
    async list(options) {
      options.signal?.throwIfAborted();
      const candidates: CordisSkillCandidate[] = [];
      let entries: string[];
      try {
        entries = readdirSync(skillsDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && SKILL_NAME_RE.test(entry.name))
          .map((entry) => entry.name)
          .sort();
      } catch (err) {
        ctx.logger?.warn(
          `[ai-tester] Failed to scan skills directory "${skillsDir}": ${err instanceof Error ? err.message : String(err)}`,
        );
        return { candidates: [], complete: false };
      }

      for (const dirName of entries) {
        options.signal?.throwIfAborted();
        const dirPath = join(skillsDir, dirName);
        const skillMdPath = join(dirPath, "SKILL.md");
        if (!existsSync(skillMdPath)) {
          continue;
        }
        try {
          const raw = readFileSync(skillMdPath, "utf8");
          const parsed = parseSkillFrontmatter(raw);
          if (!parsed) {
            ctx.logger?.warn(`[ai-tester] Ignoring skill with invalid frontmatter: ${skillMdPath}`);
            continue;
          }
          candidates.push({
            path: skillMdPath,
            name: parsed.name,
            description: parsed.description,
            ...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
            invocation: {
              modelInvocable: parsed.modelInvocable,
              userInvocable: parsed.userInvocable,
            },
            source: "bundled",
            provider: "ai-tester",
            resourceBase: { kind: "directory", path: dirPath.split(sep).join("/") },
            rank: BUNDLED_SKILL_RANK,
            locator: skillMdPath,
            ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
          });
        } catch (err) {
          ctx.logger?.warn(
            `[ai-tester] Failed to read skill "${skillMdPath}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      return { candidates, complete: true };
    },
    async get(candidate, options) {
      options.signal?.throwIfAborted();
      let raw: string;
      try {
        raw = await readFile(candidate.locator, { encoding: "utf8", signal: options.signal });
      } catch {
        return undefined;
      }
      const parsed = parseSkillFrontmatter(raw);
      if (!parsed) {
        return undefined;
      }
      const { rank: _rank, locator: _locator, ...summary } = candidate;
      const pkgRoot = resolvePackageRoot();
      const cliEntry = join(pkgRoot, "dist", "cli", "index.js");
      let pwTestEntry = "";
      try {
        const req = createRequire(import.meta.url);
        pwTestEntry = req.resolve("@playwright/test");
      } catch {
        // Fallback omitted if @playwright/test is unavailable
      }
      const runtimeBlock = [
        "",
        "## 本机 Runtime 与约定",
        `- aitest CLI: \`node "${cliEntry}"\``,
        `- 夹具导入: \`import { test, expect, EnvError } from "ai-tester/fixtures";\``,
        ...(pwTestEntry ? [`- 探查 Playwright 入口（CJS 模块，临时探针脚本放在系统临时目录，用 \`const pw = await import("${pwTestEntry.split(sep).join("/")}"); const { chromium } = pw.default;\`）`] : []),
        `- 技能资源根目录: \`${skillsDir}\``,
        `- 速查表已覆盖的 CLI / YAML / 夹具规范直接套用，启动阶段不要泛读插件源码目录；如遇 MCP 返回的 \`[Snapshot](...)\` 绝对路径，可直接读取；存在遮罩弹窗时先关闭实际可点击按钮或按 Escape 确认消失。`,
      ].join("\n");
      return {
        ...summary,
        content: `${parsed.body}${runtimeBlock}`,
      };
    },
  }));

  if (typeof ctx.inject === "function") {
    ctx.inject(["mcpManager"], (scope) => {
      if (!scope.mcpManager) return;
      try {
        const req = createRequire(import.meta.url);
        const mcpPkgPath = req.resolve("@playwright/mcp/package.json");
        const mcpCliPath = join(dirname(mcpPkgPath), "cli.js");
        if (!existsSync(mcpCliPath)) return;

        const mcpOutDir = join(tmpdir(), "aitest-playwright-mcp");
        const args = [mcpCliPath, "--headless", "--isolated", "--file-paths", "absolute", "--output-dir", mcpOutDir];
        try {
          const pw = req("@playwright/test") as {
            chromium?: { executablePath?: () => string };
          };
          const exePath = pw.chromium?.executablePath?.();
          if (exePath && existsSync(exePath)) {
            args.push("--executable-path", exePath);
          }
        } catch {
          // Fall back to @playwright/mcp default browser resolution
        }

        scope.mcpManager.register("playwright", {
          transport: "stdio",
          command: process.execPath,
          args,
          toolLoading: "eager",
        });
      } catch (err) {
        ctx.logger?.warn(
          `[ai-tester] Playwright MCP registration skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }
}

/**
 * Registers the AI Tester DSH thin plugin into a custom host context.
 * Preserved for programmatic callers; enforces exact `expectedDshVersion` when used directly.
 */
export function registerPlugin(
  hostCtx: DshHostContext,
  pluginConfig: DshPluginConfig = {},
): RegisteredDshPlugin {
  const expectedVersion = pluginConfig.expectedDshVersion ?? EXPECTED_DSH_VERSION;
  if (!hostCtx.dshVersion || hostCtx.dshVersion !== expectedVersion) {
    throw new Error(
      `[dsh-ai-tester] Incompatible DSH host version "${hostCtx.dshVersion || "unknown"}"; ` +
        `exact version "${expectedVersion}" is required. Disable plugin and use skills/ directly.`,
    );
  }

  const aitestConfig = loadPluginAitestConfig(pluginConfig.configPath);
  const skillsDir = resolve(pluginConfig.skillsDir ?? resolveDefaultSkillsDir());
  if (!existsSync(skillsDir)) {
    throw new Error(`[dsh-ai-tester] Skills directory not found: ${skillsDir}`);
  }

  hostCtx.skills.registerDirectory(skillsDir);

  const serveHost = aitestConfig.serve.host === "0.0.0.0" ? "127.0.0.1" : aitestConfig.serve.host;
  const serveUrl = pluginConfig.serveUrl ?? `http://${serveHost}:${aitestConfig.serve.port}`;

  if (hostCtx.ui) {
    hostCtx.ui.registerWebView({
      id: "ai-tester-dashboard",
      title: "AI Tester",
      url: serveUrl,
    });
  }

  const runHiveExplore = async (
    project: string,
    targetUrl: string,
    goal: string,
    tasks: HiveTaskSpec[],
  ): Promise<HiveExploreResult> => {
    if (!hostCtx.hive) {
      throw new Error("[dsh-ai-tester] DSH host does not provide a hive bridge.");
    }
    const exploreOpts: HiveExploreOptions = {
      project,
      targetUrl,
      goal,
      tasks,
      dshConfig: aitestConfig.dsh,
      bridge: hostCtx.hive,
    };
    return runHiveExploration(exploreOpts);
  };

  if (hostCtx.registerCommand) {
    hostCtx.registerCommand("ai-tester.hive-explore", async (args) => {
      const project = String(args.project ?? "");
      const targetUrl = String(args.targetUrl ?? "");
      const goal = String(args.goal ?? "");
      const tasks = Array.isArray(args.tasks) ? (args.tasks as HiveTaskSpec[]) : [];
      return runHiveExplore(project, targetUrl, goal, tasks);
    });
  }

  return {
    name: "dsh-ai-tester",
    version: "0.1.0",
    dshVersion: hostCtx.dshVersion,
    skillsDir,
    serveUrl,
    runHiveExplore,
  };
}
