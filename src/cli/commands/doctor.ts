import { execFile, execFileSync } from "node:child_process";
import {
  cpSync,
  closeSync,
  openSync,
  readSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createDefaultConfig, loadConfig, type AitestConfig } from "../../core/config.ts";
import { buildSnippetsHookEnv } from "../../core/snippets-hook.ts";

const execFileAsync = promisify(execFile);

interface DoctorCheckItem {
  name: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

function parseSemver(ver: string): [number, number, number] {
  const parts = ver.replace(/^v/, "").split(".");
  return [
    Number.parseInt(parts[0] ?? "0", 10) || 0,
    Number.parseInt(parts[1] ?? "0", 10) || 0,
    Number.parseInt(parts[2] ?? "0", 10) || 0,
  ];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) {
      return a[i] - b[i];
    }
  }
  return 0;
}

function checkNodeVersion(): DoctorCheckItem {
  const ver = process.versions.node;
  const parsed = parseSemver(ver);
  const ok =
    (parsed[0] === 24 && compareSemver(parsed, [24, 15, 0]) >= 0) ||
    (parsed[0] >= 26 && compareSemver(parsed, [26, 13, 1]) >= 0) ||
    parsed[0] === 25;

  if (!ok) {
    return {
      name: "node",
      status: "fail",
      detail: `Node ${ver} does not satisfy ^24.15.0 || >=26.13.1 (release target 26.15.0 LTS).`,
    };
  }
  return {
    name: "node",
    status: "pass",
    detail: `Node v${ver} (${process.platform}-${process.arch})`,
  };
}

function resolvePackageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "..", "..", ".."),
    resolve(here, "..", ".."),
    process.cwd(),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "package.json"))) {
      return dir;
    }
  }
  return process.cwd();
}

function resolveSnippetsHookFile(pkgRoot: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "..", "..", "core", "snippets-hook.ts"),
    resolve(here, "..", "..", "core", "snippets-hook.js"),
    join(pkgRoot, "dist", "core", "snippets-hook.js"),
    join(pkgRoot, "src", "core", "snippets-hook.ts"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error("Unable to locate snippets-hook module for Playwright worker registration.");
}

function resolvePlaywrightCli(pkgRoot: string): string {
  const req = createRequire(join(pkgRoot, "package.json"));
  const pkgJsonPath = req.resolve("@playwright/test/package.json");
  return join(dirname(pkgJsonPath), "cli.js");
}

function resolveDoctorFixtureDir(pkgRoot: string): string {
  const candidates = [
    join(process.cwd(), "scripts", "doctor-fixture"),
    join(pkgRoot, "scripts", "doctor-fixture"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "sample.html"))) {
      return dir;
    }
  }
  throw new Error("scripts/doctor-fixture/sample.html not found.");
}

async function startFixtureServer(sampleHtmlPath: string): Promise<{ server: Server; url: string }> {
  const html = readFileSync(sampleHtmlPath, "utf8");
  const server = createServer((req, res) => {
    const reqUrl = (req.url ?? "/").split("?")[0];
    if (reqUrl === "/" || reqUrl === "/sample.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => resolvePromise());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind local doctor fixture HTTP server.");
  }
  return { server, url: `http://127.0.0.1:${addr.port}` };
}

function checkLinuxLdd(executablePath: string): string[] {
  if (process.platform !== "linux") {
    return [];
  }
  // Distributions often expose Chromium as a launcher script. Launch it below.
  const fd = openSync(executablePath, "r");
  try {
    const header = Buffer.alloc(2);
    readSync(fd, header, 0, header.length, 0);
    if (header.toString() === "#!") return [];
  } finally {
    closeSync(fd);
  }
  const output = execFileSync("ldd", [executablePath], { encoding: "utf8" });
  const missing: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (line.includes("not found")) {
      missing.push(line.trim());
    }
  }
  return missing;
}

async function checkOnnxRuntime(
  config: AitestConfig,
  requireModel: boolean,
): Promise<DoctorCheckItem> {
  try {
    const ort = (await import("onnxruntime-node")) as {
      InferenceSession?: { create(modelPath: string): Promise<unknown> };
      Tensor?: unknown;
    };
    if (!ort.InferenceSession || !ort.Tensor) {
      return {
        name: "onnxruntime-node",
        status: "fail",
        detail: "onnxruntime-node loaded without InferenceSession or Tensor exports.",
      };
    }

    const modelPath = config.captcha_model_path ? resolve(config.captcha_model_path) : "";
    if (modelPath && existsSync(modelPath)) {
      await ort.InferenceSession.create(modelPath);
      return {
        name: "onnxruntime-node",
        status: "pass",
        detail: `onnxruntime-node loaded and model verified (${modelPath})`,
      };
    }

    if (requireModel) {
      return {
        name: "onnxruntime-node",
        status: "fail",
        detail: `onnxruntime-node loaded, but required captcha model missing: ${modelPath || "(unset)"}`,
      };
    }

    return {
      name: "onnxruntime-node",
      status: "warn",
      detail: `onnxruntime-node loaded cleanly; optional model not found at ${modelPath || "(unset)"}`,
    };
  } catch (err) {
    return {
      name: "onnxruntime-node",
      status: "fail",
      detail: `Failed to load onnxruntime-node or model: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function runDoctorFixtureIsolation(
  pkgRoot: string,
  executablePath: string,
  headless: boolean,
): Promise<DoctorCheckItem> {
  const fixtureDir = resolveDoctorFixtureDir(pkgRoot);
  const sampleHtmlPath = join(fixtureDir, "sample.html");
  const tmpRoot = mkdtempSync(join(tmpdir(), "aitest-doctor-"));
  let server: Server | null = null;

  try {
    const started = await startFixtureServer(sampleHtmlPath);
    server = started.server;

    const repoNodeModules = join(pkgRoot, "node_modules");
    if (existsSync(repoNodeModules)) {
      const linkType = process.platform === "win32" ? "junction" : "dir";
      symlinkSync(repoNodeModules, join(tmpRoot, "node_modules"), linkType);
    }

    writeFileSync(
      join(tmpRoot, "package.json"),
      JSON.stringify({ name: "doctor-fixture-run", private: true, type: "module" }),
      "utf8",
    );

    const casesRoot = join(tmpRoot, "cases");
    const caseADir = join(casesRoot, "case-a");
    const caseBDir = join(casesRoot, "case-b");
    cpSync(join(fixtureDir, "case-a.spec.ts"), join(caseADir, "case-a.spec.ts"));
    cpSync(join(fixtureDir, "helper-a.ts"), join(caseADir, "snippets", "helper.ts"));
    cpSync(join(fixtureDir, "case-b.spec.ts"), join(caseBDir, "case-b.spec.ts"));
    cpSync(join(fixtureDir, "helper-b.ts"), join(caseBDir, "snippets", "helper.ts"));

    const reportJsonPath = join(tmpRoot, "report.json");
    const pwConfigPath = join(tmpRoot, "playwright.config.mjs");
    writeFileSync(
      pwConfigPath,
      [
        "export default {",
        `  testDir: ${JSON.stringify(casesRoot)},`,
        "  fullyParallel: true,",
        "  workers: 2,",
        `  reporter: [["json", { outputFile: ${JSON.stringify(reportJsonPath)} }]],`,
        "  use: {",
        `    baseURL: ${JSON.stringify(started.url)},`,
        `    headless: ${headless},`,
        `    launchOptions: { executablePath: ${JSON.stringify(executablePath)} },`,
        "  },",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );

    const hookFile = resolveSnippetsHookFile(pkgRoot);
    const hookImportFlag = `--import ${pathToFileURL(hookFile).href}`;
    const existingNodeOpts = process.env.NODE_OPTIONS?.trim();
    const mergedNodeOpts = existingNodeOpts ? `${existingNodeOpts} ${hookImportFlag}` : hookImportFlag;
    const snippetsEnv = buildSnippetsHookEnv({
      mode: "library",
      libraryDir: casesRoot,
    });

    const pwCli = resolvePlaywrightCli(pkgRoot);
    await execFileAsync(process.execPath, [pwCli, "test", "--config", pwConfigPath], {
      cwd: tmpRoot,
      env: {
        ...process.env,
        ...snippetsEnv,
        NODE_OPTIONS: mergedNodeOpts,
      },
      timeout: 60_000,
    });

    const parsed = JSON.parse(readFileSync(reportJsonPath, "utf8")) as {
      stats?: { expected?: number; unexpected?: number };
    };
    const expectedCount = parsed.stats?.expected ?? 0;
    const unexpectedCount = parsed.stats?.unexpected ?? 0;
    if (expectedCount < 2 || unexpectedCount > 0) {
      return {
        name: "doctor-fixture",
        status: "fail",
        detail: `Doctor fixture produced expected=${expectedCount}, unexpected=${unexpectedCount}.`,
      };
    }

    return {
      name: "doctor-fixture",
      status: "pass",
      detail: `Ran 2 concurrent #snippets/helper isolation cases against ${started.url} (passed=${expectedCount}).`,
    };
  } catch (err) {
    return {
      name: "doctor-fixture",
      status: "fail",
      detail: `Doctor fixture failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (server) {
      await new Promise<void>((resolveClose) => server?.close(() => resolveClose()));
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

/**
 * Executes `aitest doctor`: offline self-check for Node, Chromium (+ Linux ldd),
 * onnxruntime-node (+ optional model), and `scripts/doctor-fixture/` `#snippets/` isolation.
 */
export async function runDoctorCommand(args: string[], configPath: string): Promise<number> {
  let requireModel = false;
  for (const arg of args) {
    if (arg === "--require-model") {
      requireModel = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: aitest doctor [--require-model]");
      return 0;
    } else {
      console.error(`[aitest doctor] Unknown option: ${arg}`);
      return 1;
    }
  }

  const pkgRoot = resolvePackageRoot();
  const bundledBrowsers = join(pkgRoot, "browsers");
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(bundledBrowsers)) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = bundledBrowsers;
  }

  const config = existsSync(configPath) ? loadConfig(configPath) : createDefaultConfig();
  const checks: DoctorCheckItem[] = [];

  checks.push(checkNodeVersion());

  let executablePath = "";
  try {
    const pw = await import("@playwright/test");
    executablePath = config.browser_executable_path
      ? resolve(config.browser_executable_path)
      : pw.chromium.executablePath();

    if (!executablePath || !existsSync(executablePath)) {
      checks.push({
        name: "chromium",
        status: "fail",
        detail: `Chromium executable not found at "${executablePath || "(empty)"}".`,
      });
    } else {
      const missingLibs = checkLinuxLdd(executablePath);
      if (missingLibs.length > 0) {
        checks.push({
          name: "chromium-ldd",
          status: "fail",
          detail: `Missing Linux shared libraries:\n  ${missingLibs.join("\n  ")}`,
        });
      } else {
        const browser = await pw.chromium.launch({ executablePath, headless: config.headless });
        await browser.close();
        checks.push({
          name: "chromium",
          status: "pass",
          detail: `Chromium launched cleanly (${executablePath})`,
        });
      }
    }
  } catch (err) {
    checks.push({
      name: "chromium",
      status: "fail",
      detail: `Chromium check failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  checks.push(await checkOnnxRuntime(config, requireModel));

  if (executablePath && existsSync(executablePath)) {
    checks.push(await runDoctorFixtureIsolation(pkgRoot, executablePath, config.headless));
  } else {
    checks.push({
      name: "doctor-fixture",
      status: "fail",
      detail: "Skipped because Chromium executable is missing.",
    });
  }

  for (const item of checks) {
    const tag = item.status === "pass" ? "PASS" : item.status === "warn" ? "WARN" : "FAIL";
    console.log(`[${tag}] ${item.name}: ${item.detail}`);
  }

  return checks.some((c) => c.status === "fail") ? 1 : 0;
}
