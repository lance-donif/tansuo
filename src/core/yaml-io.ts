import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

export interface FallbackReadOptions {
  onWarning?: (message: string) => void;
}

export interface JsonWriteOptions {
  backup?: boolean;
  pretty?: boolean;
}

function defaultWarn(message: string): void {
  console.warn(message);
}

function getBackupPath(filePath: string): string {
  return `${filePath}.bak`;
}

function getTempPath(filePath: string): string {
  return `${filePath}.tmp`;
}

/**
 * Reads and parses a YAML file. If reading or parsing the primary file fails
 * (e.g., YAML syntax error), logs a warning and falls back to `<filePath>.bak`.
 */
export function readYamlWithFallback<T = unknown>(
  filePath: string,
  options?: FallbackReadOptions,
): T {
  const warn = options?.onWarning ?? defaultWarn;
  const bakPath = getBackupPath(filePath);

  try {
    const raw = readFileSync(filePath, "utf8");
    return parseYaml(raw) as T;
  } catch (primaryErr) {
    if (!existsSync(bakPath)) {
      throw primaryErr;
    }
    const reason = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    warn(`[aitest] Failed to read YAML "${filePath}" (${reason}); falling back to "${bakPath}".`);
    const bakRaw = readFileSync(bakPath, "utf8");
    return parseYaml(bakRaw) as T;
  }
}

/**
 * Atomically writes text content to `filePath` via a `.tmp` file,
 * backing up any existing file to `.bak` before renaming `.tmp` into place.
 */
export function writeAtomicWithBak(filePath: string, content: string, mode?: number): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });

  const tmpPath = getTempPath(filePath);
  const bakPath = getBackupPath(filePath);

  writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  try {
    if (existsSync(filePath)) {
      copyFileSync(filePath, bakPath);
    }
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

/**
 * Atomically serializes and writes a value as YAML with `.bak` backup.
 */
export function writeYamlAtomicWithBak(filePath: string, data: unknown): void {
  writeAtomicWithBak(filePath, stringifyYaml(data));
}

/**
 * Reads and parses a JSON file without fallback.
 */
export function readJson<T = unknown>(filePath: string): T {
  const raw = readFileSync(filePath, "utf8");
  return JSON.parse(raw) as T;
}

/**
 * Reads and parses a JSON file, falling back to `<filePath>.bak` with a warning on error.
 */
export function readJsonWithFallback<T = unknown>(
  filePath: string,
  options?: FallbackReadOptions,
): T {
  const warn = options?.onWarning ?? defaultWarn;
  const bakPath = getBackupPath(filePath);

  try {
    const raw = readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (primaryErr) {
    if (!existsSync(bakPath)) {
      throw primaryErr;
    }
    const reason = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    warn(`[aitest] Failed to read JSON "${filePath}" (${reason}); falling back to "${bakPath}".`);
    const bakRaw = readFileSync(bakPath, "utf8");
    return JSON.parse(bakRaw) as T;
  }
}

/**
 * Atomically writes JSON to `filePath` via `.tmp` -> rename (with optional `.bak` backup).
 */
export function writeJsonAtomic(
  filePath: string,
  data: unknown,
  options?: JsonWriteOptions,
): void {
  const pretty = options?.pretty ?? true;
  const content = `${JSON.stringify(data, null, pretty ? 2 : undefined)}\n`;
  if (options?.backup) {
    writeAtomicWithBak(filePath, content);
    return;
  }

  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = getTempPath(filePath);
  writeFileSync(tmpPath, content, "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}
