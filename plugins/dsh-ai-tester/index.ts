import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { registerContext, SKILL_MARKER, type ContextScope } from "./context.ts";
import { registerWorkbench, type WorkbenchScope } from "./workbench.ts";
import { resolvePinnedPlaywright, type PinnedPlaywright } from "./pinned-playwright.ts";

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
  skills: CordisSkillsService;
  inject(keys: ["tokenMeter"], setup: (scope: ContextScope) => void): void;
  inject(keys: ["commands", "workingDirectory"], setup: (scope: WorkbenchScope) => void): void;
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
export function apply(ctx: CordisContext): void {
  const skillsDir = resolveDefaultSkillsDir();
  if (!existsSync(skillsDir)) {
    console.warn(`[ai-tester] Skills directory not found: ${skillsDir}`);
    return;
  }

  let pinned: PinnedPlaywright | undefined;
  try {
    pinned = resolvePinnedPlaywright();
  } catch (err) {
    console.warn(
      `[ai-tester] Playwright CLI discovery failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const pkgRoot = resolvePackageRoot();
  const cliPrefix = pinned
    ? `"${process.execPath}" "${join(pkgRoot, "dist", "plugins", "dsh-ai-tester", "playwright-cli.js")}"`
    : "";
  const cli = `\n\n本机 aitest 命令前缀为 \`node "${join(pkgRoot, "dist", "cli", "index.js")}"\`。`;
  const browser = cliPrefix
    ? `\n浏览器探索只用 \`${cliPrefix} --run <run-id> --role <role> <command>\`，先查 playwright-cli 的调用规则。`
    : "";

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
        console.warn(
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
            console.warn(`[ai-tester] Ignoring skill with invalid frontmatter: ${skillMdPath}`);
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
          console.warn(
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
          console.warn(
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
        ? invocationRules(cliPrefix) + parsed.body.split("\n## Commands", 1)[0]
        : parsed.body + cli + (["ai-tester","agentic-browser-testing"].includes(candidate.name) ? browser : "");
      return { ...summary, content: SKILL_MARKER + "\n" + content };
    },
  }));

  ctx.inject(["tokenMeter"], registerContext);
  ctx.inject(["commands", "workingDirectory"], registerWorkbench);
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
    "- 常用命令有 `snapshot`、`click <ref>`、`fill <ref> <text>`、`press Enter`、`close`。只按需查看本目录 SKILL.md 的 Commands、Snapshots 或 Targeting elements 章节。",
    "- 不要参考 `references/test-generation.md` 与 `references/storage-state.md`：用例由 `ai-tester` 与 `case-design` 技能编写，并经 `aitest approve` 签认。",
    "",
  ].join("\n");
}
