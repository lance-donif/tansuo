import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { assertValid, validateNodesYaml } from "./schemas.ts";
import { readYamlWithFallback, writeAtomicWithBak, writeYamlAtomicWithBak } from "./yaml-io.ts";

export interface SyncKbResult {
  projectsSynced: string[];
  filesCopied: number;
  nodesSynced: boolean;
}

export interface MergeKbDeltaResult {
  mergedFiles: string[];
}

const KB_SUBDIRS = [
  { name: "glossary", ext: ".md" },
  { name: "components", ext: ".md" },
  { name: "snippets", ext: ".ts" },
] as const;

function validateMarkdownFrontmatterText(raw: string, label: string): void {
  const normalized = raw.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n[\s\S]*)?$/);
  if (!match) return;
  const parsed = match[1].trim() ? parseYaml(match[1]) : {};
  if (parsed !== null && parsed !== undefined && (typeof parsed !== "object" || Array.isArray(parsed))) {
    throw new Error(`Invalid KB markdown frontmatter in "${label}": expected YAML mapping`);
  }
}

function readKbFileWithFallback(srcPath: string, expectedExt: string): string {
  const bakPath = `${srcPath}.bak`;
  const readAndCheck = (filePath: string): string => {
    const content = readFileSync(filePath, "utf8");
    if (expectedExt === ".md") {
      validateMarkdownFrontmatterText(content, filePath);
    }
    return content;
  };

  try {
    return readAndCheck(srcPath);
  } catch (primaryErr) {
    if (!existsSync(bakPath)) {
      throw primaryErr;
    }
    const reason = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    console.warn(
      `[aitest] Failed to read shared KB file "${srcPath}" (${reason}); falling back to "${bakPath}".`,
    );
    return readAndCheck(bakPath);
  }
}

/**
 * Read-only pull from `<sharedDir>/meta/kb/` and `<sharedDir>/meta/nodes.yaml`
 * into the local cache (`localKbDir` and `localNodesPath`) using atomic `.tmp`/`.bak` writes.
 */
export function syncSharedKbToLocal(
  sharedDir: string,
  localKbDir: string,
  localNodesPath: string,
): SyncKbResult {
  const sharedKbRoot = join(sharedDir, "meta", "kb");
  const projectsSynced: string[] = [];
  let filesCopied = 0;

  if (existsSync(sharedKbRoot)) {
    const projectEntries = readdirSync(sharedKbRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const project of projectEntries) {
      const srcProjectDir = join(sharedKbRoot, project);
      const dstProjectDir = join(localKbDir, project);
      let projectHadFiles = false;

      for (const { name: subDirName, ext } of KB_SUBDIRS) {
        const srcSubDir = join(srcProjectDir, subDirName);
        if (!existsSync(srcSubDir)) continue;

        const dstSubDir = join(dstProjectDir, subDirName);
        mkdirSync(dstSubDir, { recursive: true });

        const files = readdirSync(srcSubDir, { withFileTypes: true })
          .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === ext)
          .map((entry) => entry.name)
          .sort((a, b) => a.localeCompare(b));

        for (const fileName of files) {
          const srcFile = join(srcSubDir, fileName);
          const dstFile = join(dstSubDir, fileName);
          const content = readKbFileWithFallback(srcFile, ext);
          writeAtomicWithBak(dstFile, content);
          filesCopied += 1;
          projectHadFiles = true;
        }
      }

      if (projectHadFiles) {
        projectsSynced.push(project);
      }
    }
  }

  let nodesSynced = false;
  const sharedNodesPath = join(sharedDir, "meta", "nodes.yaml");
  if (existsSync(sharedNodesPath) || existsSync(`${sharedNodesPath}.bak`)) {
    const rawNodes = readYamlWithFallback<unknown>(sharedNodesPath);
    const validatedNodes = assertValid(validateNodesYaml, rawNodes, "meta/nodes.yaml");
    writeYamlAtomicWithBak(localNodesPath, validatedNodes);
    nodesSynced = true;
  }

  return {
    projectsSynced,
    filesCopied,
    nodesSynced,
  };
}

/**
 * Single-writer atomic merge of a package's `kb_delta/` into `<sharedDir>/meta/kb/<project>/`.
 * Should only be called by `aitest poll` under `poll.lock` after at least one automated
 * case in the package passed validation and the trial-run gate.
 */
export function mergeKbDelta(
  sharedDir: string,
  project: string,
  deltaDir: string,
): MergeKbDeltaResult {
  if (!existsSync(deltaDir)) {
    return { mergedFiles: [] };
  }

  const targetProjectDir = join(sharedDir, "meta", "kb", project);
  const mergedFiles: string[] = [];

  for (const { name: subDirName, ext } of KB_SUBDIRS) {
    const srcSubDir = join(deltaDir, subDirName);
    if (!existsSync(srcSubDir)) continue;

    const files = readdirSync(srcSubDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === ext)
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of files) {
      const srcFile = join(srcSubDir, fileName);
      const dstFile = join(targetProjectDir, subDirName, fileName);
      const content = readFileSync(srcFile, "utf8");
      if (ext === ".md") {
        validateMarkdownFrontmatterText(content, srcFile);
      }
      writeAtomicWithBak(dstFile, content);
      mergedFiles.push(`${subDirName}/${fileName}`);
    }
  }

  return { mergedFiles };
}
