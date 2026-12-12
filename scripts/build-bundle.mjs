#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SUPPORTED_PLATFORMS = new Set(["win32-x64", "linux-x64"]);

function parseArgs(argv) {
  const args = {
    platform: "",
    out: "",
    nodeDir: "",
    browsersDir: "",
    modelsDir: "",
    skipBuild: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--platform") {
      args.platform = argv[++i] ?? "";
    } else if (flag.startsWith("--platform=")) {
      args.platform = flag.slice("--platform=".length);
    } else if (flag === "--out") {
      args.out = argv[++i] ?? "";
    } else if (flag.startsWith("--out=")) {
      args.out = flag.slice("--out=".length);
    } else if (flag === "--node-dir") {
      args.nodeDir = argv[++i] ?? "";
    } else if (flag === "--browsers-dir") {
      args.browsersDir = argv[++i] ?? "";
    } else if (flag === "--models-dir") {
      args.modelsDir = argv[++i] ?? "";
    } else if (flag === "--skip-build") {
      args.skipBuild = true;
    } else if (flag === "--help" || flag === "-h") {
      console.log(
        "Usage: node scripts/build-bundle.mjs --platform <win32-x64|linux-x64> [--out <dir>] [--node-dir <dir>] [--browsers-dir <dir>] [--models-dir <dir>] [--skip-build]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }

  if (!SUPPORTED_PLATFORMS.has(args.platform)) {
    throw new Error(
      `Invalid or missing --platform "${args.platform}". Expected win32-x64 or linux-x64.`,
    );
  }

  return args;
}

function readJsonFile(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function resolveDepDir(pkgName, fromNodeModulesDir, rootNodeModules) {
  const localCandidate = join(fromNodeModulesDir, pkgName);
  if (existsSync(localCandidate)) {
    return realpathSync(localCandidate);
  }
  const rootCandidate = join(rootNodeModules, pkgName);
  if (existsSync(rootCandidate)) {
    return realpathSync(rootCandidate);
  }
  return null;
}

function copyProdDependencies(repoRoot, outNodeModules) {
  const rootPkg = readJsonFile(join(repoRoot, "package.json"));
  const rootNodeModules = join(repoRoot, "node_modules");
  const topDeps = Object.keys(rootPkg.dependencies ?? {});
  const copiedAtRoot = new Map();
  const visitedRealPaths = new Set();

  function installPackage(pkgName, realSrcDir, targetNodeModules) {
    const destDir = join(targetNodeModules, pkgName);
    const prevSrc = copiedAtRoot.get(pkgName);
    if (targetNodeModules === outNodeModules) {
      if (prevSrc === realSrcDir) {
        return;
      }
      if (!prevSrc) {
        copiedAtRoot.set(pkgName, realSrcDir);
      }
    }

    if (!existsSync(destDir)) {
      mkdirSync(dirname(destDir), { recursive: true });
      cpSync(realSrcDir, destDir, { recursive: true, dereference: true });
    }

    const visitKey = `${destDir}::${realSrcDir}`;
    if (visitedRealPaths.has(visitKey)) {
      return;
    }
    visitedRealPaths.add(visitKey);

    const pkgJsonPath = join(realSrcDir, "package.json");
    if (!existsSync(pkgJsonPath)) {
      return;
    }
    const pkgMeta = readJsonFile(pkgJsonPath);
    const childDeps = {
      ...pkgMeta.dependencies,
      ...pkgMeta.optionalDependencies,
    };
    const siblingNodeModules = pkgName.startsWith("@")
      ? resolve(realSrcDir, "..", "..")
      : resolve(realSrcDir, "..");

    for (const childName of Object.keys(childDeps)) {
      const childReal = resolveDepDir(childName, siblingNodeModules, rootNodeModules);
      if (!childReal) {
        continue;
      }
      const existingRoot = copiedAtRoot.get(childName);
      if (!existingRoot || existingRoot === childReal) {
        installPackage(childName, childReal, outNodeModules);
      } else {
        installPackage(childName, childReal, join(destDir, "node_modules"));
      }
    }
  }

  for (const depName of topDeps) {
    const realDir = resolveDepDir(depName, rootNodeModules, rootNodeModules);
    if (!realDir) {
      throw new Error(`Required runtime dependency "${depName}" not found in node_modules.`);
    }
    installPackage(depName, realDir, outNodeModules);
  }
}

function collectManifestFiles(rootDir) {
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const relPath = relative(rootDir, fullPath).replaceAll("\\", "/");
        if (relPath === "bundle-manifest.json") {
          continue;
        }
        const stat = statSync(fullPath);
        const hash = createHash("sha256").update(readFileSync(fullPath)).digest("hex");
        files.push({ path: relPath, bytes: stat.size, sha256: hash });
      }
    }
  }
  walk(rootDir);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

function writeLaunchers(outDir, platform) {
  if (platform === "win32-x64") {
    const cmdContent = [
      "@echo off",
      "setlocal",
      "set ROOT=%~dp0",
      'if exist "%ROOT%node\\node.exe" (',
      '  "%ROOT%node\\node.exe" "%ROOT%dist\\cli\\index.js" %*',
      ") else (",
      '  node "%ROOT%dist\\cli\\index.js" %*',
      ")",
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n");
    writeFileSync(join(outDir, "aitest.cmd"), cmdContent, "utf8");
  } else {
    const shContent = [
      "#!/usr/bin/env sh",
      'ROOT="$(cd "$(dirname "$0")" && pwd)"',
      'if [ -x "$ROOT/node/bin/node" ]; then',
      '  exec "$ROOT/node/bin/node" "$ROOT/dist/cli/index.js" "$@"',
      "else",
      '  exec node "$ROOT/dist/cli/index.js" "$@"',
      "fi",
      "",
    ].join("\n");
    const shPath = join(outDir, "aitest");
    writeFileSync(shPath, shContent, "utf8");
    try {
      chmodSync(shPath, 0o755);
    } catch {
      // Ignore chmod errors on non-POSIX filesystems
    }
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(scriptDir, "..");
  const outDir = resolve(
    repoRoot,
    args.out || join("dist-bundle", `ai-tester-${args.platform}`),
  );

  if (!args.skipBuild) {
    const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    execFileSync(pnpmCmd, ["run", "build"], { cwd: repoRoot, stdio: "inherit" });
  }

  const distDir = join(repoRoot, "dist");
  if (!existsSync(distDir)) {
    throw new Error(`Missing build output at ${distDir}. Run "pnpm run build" first.`);
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  cpSync(distDir, join(outDir, "dist"), { recursive: true });
  cpSync(join(repoRoot, "skills"), join(outDir, "skills"), { recursive: true });

  const webStaticSrc = join(repoRoot, "src", "web", "static");
  if (existsSync(webStaticSrc)) {
    cpSync(webStaticSrc, join(outDir, "dist", "web", "static"), { recursive: true });
    cpSync(webStaticSrc, join(outDir, "src", "web", "static"), { recursive: true });
  }

  const doctorFixtureSrc = join(repoRoot, "scripts", "doctor-fixture");
  if (existsSync(doctorFixtureSrc)) {
    cpSync(doctorFixtureSrc, join(outDir, "scripts", "doctor-fixture"), { recursive: true });
  }

  cpSync(join(repoRoot, "cordis.patch.yml"), join(outDir, "cordis.patch.yml"));

  for (const exampleFile of ["aitest.config.example.yaml", "accounts.example.yaml"]) {
    const srcFile = join(repoRoot, exampleFile);
    if (existsSync(srcFile)) {
      cpSync(srcFile, join(outDir, exampleFile));
    }
  }

  const rootPkg = readJsonFile(join(repoRoot, "package.json"));
  const runtimePkg = {
    name: rootPkg.name,
    version: rootPkg.version,
    private: true,
    type: "module",
    main: rootPkg.main,
    exports: rootPkg.exports,
    dsh: rootPkg.dsh,
    engines: rootPkg.engines,
    bin: rootPkg.bin,
    dependencies: rootPkg.dependencies,
    peerDependencies: rootPkg.peerDependencies,
  };
  writeFileSync(join(outDir, "package.json"), `${JSON.stringify(runtimePkg, null, 2)}\n`, "utf8");

  copyProdDependencies(repoRoot, join(outDir, "node_modules"));

  const modelsSrc = args.modelsDir ? resolve(repoRoot, args.modelsDir) : join(repoRoot, "models");
  const hasModels = existsSync(modelsSrc);
  if (hasModels) {
    cpSync(modelsSrc, join(outDir, "models"), { recursive: true });
  }

  const browsersSrc = args.browsersDir
    ? resolve(repoRoot, args.browsersDir)
    : join(repoRoot, "browsers");
  const hasBrowsers = existsSync(browsersSrc);
  if (hasBrowsers) {
    cpSync(browsersSrc, join(outDir, "browsers"), { recursive: true });
  }

  const hasNode = Boolean(args.nodeDir && existsSync(resolve(repoRoot, args.nodeDir)));
  if (hasNode) {
    cpSync(resolve(repoRoot, args.nodeDir), join(outDir, "node"), { recursive: true });
  }

  writeLaunchers(outDir, args.platform);

  const files = collectManifestFiles(outDir);
  const manifest = {
    schema_version: 1,
    name: rootPkg.name,
    version: rootPkg.version,
    platform: args.platform,
    build_host_platform: `${process.platform}-${process.arch}`,
    node_target: "26.15.0",
    playwright_version: rootPkg.dependencies?.["@playwright/test"] ?? "",
    created_at: new Date().toISOString(),
    included: {
      dist: true,
      node_modules: true,
      skills: true,
      doctor_fixture: existsSync(doctorFixtureSrc),
      models: hasModels,
      browsers: hasBrowsers,
      portable_node: hasNode,
    },
    file_count: files.length,
    files,
  };

  writeFileSync(
    join(outDir, "bundle-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  console.log(
    `Built offline bundle for ${args.platform} at ${outDir} (${files.length} files, models=${hasModels}, browsers=${hasBrowsers}, node=${hasNode})`,
  );
}

main();
