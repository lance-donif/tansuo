import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { createDefaultConfig, loadConfig, type AitestConfig } from "../../src/core/config.ts";
import { resolvePinnedPlaywright, type PinnedPlaywright } from "./pinned-playwright.ts";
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

export interface CordisContext {
  ui?: DshUiHost;
  on?(event: "dispose", fn: () => Promise<void>): unknown;
  skills: CordisSkillsService;
  logger?: {
    warn(message: string): void;
  };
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
 * Registers all flat `<kebab-case>/SKILL.md` directories under `skills/` and the official
 * `playwright-cli` skill of the pinned Playwright into `ctx.skills`.
 */
export async function apply(ctx: CordisContext): Promise<void> {
  const skillsDir = resolveDefaultSkillsDir();
  if (!existsSync(skillsDir)) {
    ctx.logger?.warn(`[ai-tester] Skills directory not found: ${skillsDir}`);
    return;
  }

  let pinned: PinnedPlaywright | undefined;
  try {
    pinned = resolvePinnedPlaywright();
  } catch (err) {
    ctx.logger?.warn(
      `[ai-tester] Playwright CLI discovery failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const pkgRoot = resolvePackageRoot();
  const cliPrefix = pinned
    ? `"${process.execPath}" "${join(pkgRoot, "dist", "plugins", "dsh-ai-tester", "playwright-cli.js")}"`
    : "";
  const runtimeBlock = [
    "",
    "## 本机 Runtime 与约定",
    `- aitest CLI: \`node "${join(pkgRoot, "dist", "cli", "index.js")}"\``,
    `- 夹具导入: \`import { test, expect, EnvError } from "ai-tester/fixtures";\``,
    ...(pinned
      ? [
          `- Playwright CLI（仅浏览器探索）: \`${cliPrefix} --run <run-id> --role <role> <command>\`，每次调用带相同的 \`--run\` 与 \`--role\`，规则见 \`playwright-cli\` 技能开头的「AI Tester 调用规则」`,
        ]
      : []),
    `- 技能资源根目录: \`${skillsDir}\``,
    `- 速查表已覆盖的 CLI / YAML / 夹具规范直接套用，启动阶段不要泛读插件源码目录；CLI 输出的 \`[Snapshot](...)\` 和截图都是绝对路径，可直接读取；存在遮罩弹窗时先关闭实际可点击按钮或按 Escape 确认消失。`,
  ].join("\n");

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

      let officialLoaded = false;
      if (pinned) {
        const skillMdPath = pinned.skillFile;
        try {
          const parsed = parseSkillFrontmatter(readFileSync(skillMdPath, "utf8"));
          if (!parsed) throw new Error("missing or invalid frontmatter");
          candidates.push({
            path: skillMdPath,
            name: parsed.name,
            description: parsed.description,
            ...(parsed.whenToUse ? { whenToUse: parsed.whenToUse } : {}),
            invocation: {
              modelInvocable: parsed.modelInvocable,
              userInvocable: parsed.userInvocable,
            },
            source: "dependency",
            provider: "ai-tester",
            resourceBase: { kind: "directory", path: pinned.skillDir.split(sep).join("/") },
            rank: BUNDLED_SKILL_RANK,
            locator: skillMdPath,
          });
          officialLoaded = true;
        } catch (err) {
          ctx.logger?.warn(
            `[ai-tester] Failed to read skill "${skillMdPath}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      return { candidates, complete: officialLoaded === (pinned !== undefined) };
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
      const official = pinned?.skillFile === candidate.locator;
      const content = official && cliPrefix
        ? invocationRules(cliPrefix) + parsed.body.replace(/\n## Installation\n[\s\S]*?(?=\n## |$)/, "")
        : `${parsed.body}${runtimeBlock}`;
      return { ...summary, content };
    },
  }));

  if (ctx.ui?.registerWebView) {
    const { startServeServer } = await import("../../src/web/server.ts");
    const config = loadPluginAitestConfig();
    const handle = await startServeServer({ ...config, serve: { host: "127.0.0.1", port: 0 } });
    handle.server.unref();
    try {
      ctx.on?.("dispose", () => handle.close());
      ctx.ui.registerWebView({ id: "ai-tester-dashboard", title: "AI 测试工作台", url: handle.url });
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
}

/** Rules that override the upstream examples wherever they conflict with AI Tester exploration. */
function invocationRules(prefix: string): string {
  return [
    "## AI Tester 调用规则（优先于下文所有示例）",
    "",
    `- 命令前缀：下文示例里的 \`playwright-cli\` 一律写成 \`${prefix} --run <run-id> --role <role>\`；不要使用全局命令、\`npx\` 或任何安装命令。`,
    "- 会话：每个探索任务开始时生成新的 run id（小写字母、数字、连字符，不超过 32 位），之后每条命令都带相同的 `--run` 和 `--role`；A/B 验权用两个不同的 `--role`，并分别在各自会话里确认登录身份。",
    "- 收尾：成功或失败都调用 `close`，只关闭自己 `--run` 与 `--role` 的会话；闲置 5 分钟的会话会被自动关闭。",
    "- 浏览器：只用项目 `aitest.config.yaml` 的 `browser_executable_path` 或已为插件所用 Playwright 版本安装的 Chromium，默认显示窗口，遵循工作台的无头模式设置，使用非持久会话；`attach`、`--browser`、`--profile`、`--persistent`、`--headed`、`--headless`、`--device`、`--mobile`、`--config` 会被启动器拒绝。",
    "- 禁用命令：`state-load`、`state-save`、`cookie-*`、`localstorage-*`、`sessionstorage-*` 会读取或导出登录态；`install`、`install-browser`、`show`、`tray`、`close-all`、`kill-all`、`delete-data` 不属于探索流程。",
    "- 输出：快照与截图落在任务临时目录，`--filename` 只接受该目录内的绝对路径，通常直接省略；不要把原始探索产物写进项目、用例包、报告或知识库。",
    "- 请求证据：`request-body` 与 `response-body` 只用于明确的合成测试数据；真实登录只保留路由、方法、状态码和非敏感测试标识，字段形状以授权的接口契约为准。",
    "- 不要参考 `references/test-generation.md` 与 `references/storage-state.md`：用例由 `ai-tester` 与 `case-design` 技能编写，并经 `aitest approve` 签认。",
    "",
  ].join("\n");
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
