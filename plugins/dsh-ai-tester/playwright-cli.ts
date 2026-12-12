import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { loadConfig, type AitestConfig } from "../../src/core/config.ts";
import { resolvePinnedPlaywright, type PinnedPlaywright } from "./pinned-playwright.ts";

const IDLE_TIMEOUT_MS = 300_000;
const TOKEN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const USAGE = "usage: --run <run-id> --role <role> <command> [arguments], e.g. --run <run-id> --role <role> open <url>";
const BLOCKED_COMMANDS: Record<string, string> = {
  attach: "attaches to a browser outside this task",
  "state-load": "imports browser state",
  "state-save": "exports browser state",
  install: "installs skills or a browser",
  "install-browser": "downloads a browser",
  show: "starts a dashboard daemon",
  tray: "starts a tray daemon",
  "close-all": "closes sessions of other tasks",
  "kill-all": "kills daemons of other tasks",
  "delete-data": "deletes session data",
};
const STORAGE_COMMAND = /^(?:cookie|localstorage|sessionstorage)-/;
const OPEN_FLAGS = new Set(["--config", "--browser", "--profile", "--persistent", "--headed", "--headless", "--device", "--mobile"]);

class LauncherError extends Error {}

export interface LaunchPlan {
  command: string;
  session: string;
  taskDir: string;
  outputDir: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface LaunchInput {
  argv: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  pinned: PinnedPlaywright;
  browserPath: string;
  headless: boolean;
  tmpRoot?: string;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Short stable key of the canonical workspace, so equal run labels in two projects never share a session. */
export function workspaceKey(cwd: string): string {
  const canonical = realpathSync.native(cwd);
  return createHash("sha256").update(process.platform === "win32" ? canonical.toLowerCase() : canonical)
    .digest("hex").slice(0, 8);
}

/** Uses the configured Chromium, or the Chromium installed for the pinned Playwright. Never downloads. */
export function resolveBrowserExecutable(config: AitestConfig, cwd: string, version: string): string {
  const configured = config.browser_executable_path.trim();
  if (configured) {
    const path = resolve(cwd, configured);
    if (!isFile(path)) {
      throw new LauncherError(`browser_executable_path does not point to an existing file: ${path}`);
    }
    return path;
  }
  const pinned = chromium.executablePath();
  if (!isFile(pinned)) {
    throw new LauncherError(
      `Playwright ${version} Chromium is not installed at "${pinned}". Set browser_executable_path in ` +
      "aitest.config.yaml to an installed Chromium or Chrome, or install Chromium for that Playwright version. " +
      "AI Tester does not download browsers.",
    );
  }
  return pinned;
}

export function loadWorkspaceConfig(cwd: string): AitestConfig {
  const path = join(cwd, "aitest.config.yaml");
  if (!existsSync(path)) {
    throw new LauncherError(`aitest.config.yaml was not found in "${cwd}". Run exploration from the AI Tester project.`);
  }
  try {
    return loadConfig(path);
  } catch (cause) {
    throw new LauncherError(`aitest.config.yaml is invalid: ${describe(cause)}`);
  }
}

export function splitArguments(argv: readonly string[]) {
  const options: Record<string, string> = {};
  let index = 0;
  for (; index < argv.length; index++) {
    const match = /^--(run|role)(?:=([\s\S]*))?$/.exec(argv[index]);
    if (!match) break;
    const value = match[2] ?? argv[index + 1];
    if (!value || !TOKEN.test(value)) {
      throw new LauncherError(`--${match[1]} needs lowercase letters, digits or dashes (at most 32); got "${value ?? ""}"`);
    }
    if (options[match[1]]) throw new LauncherError(`--${match[1]} was given twice`);
    options[match[1]] = value;
    if (match[2] === undefined) index++;
  }
  for (const name of ["run", "role"]) {
    if (!options[name]) throw new LauncherError(`--${name} is required on every call. ${USAGE}`);
  }
  return { run: options.run, role: options.role, command: argv[index] ?? "", rest: argv.slice(index + 1) };
}

/** Rejects commands and flags that would leave the task's isolated, temporary browser session. */
export function validateCommand(command: string, rest: readonly string[], outputDir: string): void {
  if (!command) throw new LauncherError(USAGE);
  const reason = BLOCKED_COMMANDS[command]
    ?? (STORAGE_COMMAND.test(command) ? "reads or writes raw browser storage" : undefined);
  if (reason) throw new LauncherError(`"${command}" is not available in AI Tester exploration because it ${reason}.`);
  for (const [index, arg] of rest.entries()) {
    const flag = /^--([a-z-]+)(?:=|$)/.exec(arg)?.[1];
    if (command === "open" && flag && OPEN_FLAGS.has(`--${flag}`)) {
      throw new LauncherError(`"${arg}" is not available; the launcher fixes the browser, profile and config of the session.`);
    }
    if (flag !== "filename") continue;
    const file = arg === "--filename" ? rest[index + 1] : arg.slice("--filename=".length);
    if (!file || !isAbsolute(file) || !isInside(outputDir, file)) {
      throw new LauncherError(`--filename accepts only absolute paths inside "${outputDir}". Omit it to use the automatic output file.`);
    }
  }
}

/** Builds the isolated invocation of the pinned CLI and writes the private launch config of the task. */
export function planLaunch(input: LaunchInput): LaunchPlan {
  const { run, role, command, rest } = splitArguments(input.argv);
  const key = workspaceKey(input.cwd);
  const session = `aitest-${key}-${run}-${role}`;
  const taskDir = join(input.tmpRoot ?? tmpdir(), "aitest-explore", `${key}-${run}`);
  const outputDir = join(taskDir, "output");
  const globalConfig = join(taskDir, "global-config");
  const daemonDir = join(taskDir, "daemon");
  validateCommand(command, rest, outputDir);

  // The pinned CLI merges global config, --config, PLAYWRIGHT_MCP_* and flags in that order.
  // Only the task config may reach the daemon, and its session registry is private to the task.
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(input.env)) {
    if (!/^(?:PLAYWRIGHT_MCP_|PLAYWRIGHT_CLI_|PWTEST_)/.test(name)) env[name] = value;
  }
  env.PWTEST_CLI_GLOBAL_CONFIG = globalConfig;
  env.PWTEST_DAEMON_SESSION_DIR = daemonDir;

  const cliArgs = [`-s=${session}`];
  if (command !== "close") {
    for (const dir of [globalConfig, daemonDir, outputDir]) mkdirSync(dir, { recursive: true });
    const configPath = join(taskDir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      browser: {
        browserName: "chromium",
        isolated: true,
        launchOptions: { headless: input.headless, executablePath: input.browserPath },
      },
      outputDir,
      filePaths: "absolute",
    }, null, 2));
    cliArgs.push(command, ...(command === "open" ? [`--config=${configPath}`, `--idle-timeout=${IDLE_TIMEOUT_MS}`] : []), ...rest);
  } else {
    cliArgs.push("close");
  }
  return { command, session, taskDir, outputDir, args: [input.pinned.cliEntry, "cli", ...cliArgs], env };
}

function releaseTaskDir(taskDir: string): void {
  // The registry keeps each `<name>.session` in a workspace-keyed subdirectory.
  const daemonDir = join(taskDir, "daemon");
  if (!existsSync(daemonDir) || readdirSync(daemonDir, { recursive: true, encoding: "utf8" }).some(name => name.endsWith(".session"))) return;
  try {
    rmSync(taskDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) {
    process.stderr.write(`[aitest] could not remove ${taskDir}: ${describe(error)}\n`);
  }
}

/** Runs one exploration command in a disposable Chromium session owned by `--run` and `--role`. */
export function runLauncher(
  argv: readonly string[],
  io: { cwd: string; env: NodeJS.ProcessEnv; tmpRoot?: string },
): number {
  let pinned: PinnedPlaywright;
  try {
    pinned = resolvePinnedPlaywright();
  } catch (cause) {
    throw new LauncherError(`Playwright CLI was not found next to the ai-tester plugin: ${describe(cause)} Reinstall the plugin.`);
  }
  const config = loadWorkspaceConfig(io.cwd);
  const plan = planLaunch({
    headless: config.headless,
    argv, cwd: io.cwd, env: io.env, pinned, tmpRoot: io.tmpRoot,
    browserPath: resolveBrowserExecutable(config, io.cwd, pinned.version),
  });
  if (plan.command === "open") process.stderr.write(`[aitest] session ${plan.session}; output ${plan.outputDir}\n`);
  const result = spawnSync(process.execPath, plan.args, { cwd: io.cwd, env: plan.env, stdio: "inherit" });
  if (result.error) throw result.error;
  const status = result.status ?? 1;
  // A failed open leaves nothing worth keeping; close keeps the directory while another role is still open.
  if (plan.command === "close" || (plan.command === "open" && status !== 0)) releaseTaskDir(plan.taskDir);
  return status;
}

function main(argv: readonly string[]): number {
  try {
    return runLauncher(argv, { cwd: process.cwd(), env: process.env });
  } catch (error) {
    process.stderr.write(`[aitest] ${describe(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
