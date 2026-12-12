import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createDefaultConfig, loadConfig } from "../../core/config.ts";
import { readRequirements } from "../../core/coverage.ts";
import { resolveConfiguredPaths } from "./graph.ts";

type Requirement = ReturnType<typeof readRequirements>[number];

/** One bounded, versioned slice of the project's requirements. Never split a UTF-8 character. */
export function requirementPage(rows: Requirement[], limit: number, cursor?: string): string {
  if (!Number.isSafeInteger(limit) || limit < 2048 || limit > 16384) {
    throw new Error("Expected page size in bytes between 2048 and 16384");
  }
  const hash = createHash("sha256");
  for (const row of rows) hash.update(JSON.stringify(row));
  const version = hash.digest("hex").slice(0,16);
  const match = cursor?.match(/^([a-f0-9]{16})\.(\d+)\.(\d+)$/);
  const start = Number(match?.[2] ?? 0);
  const offset = Number(match?.[3] ?? 0);
  if (cursor !== undefined && (!match || match[1] !== version || start >= rows.length)) {
    throw new Error("Invalid or stale cursor. Restart this project and reconcile completed IDs.");
  }
  const next = (row:number, byte = 0) => row === rows.length ? null : [version,row,byte].join(".");
  const items: string[] = [];
  let remaining = limit - 128; // envelope, next cursor and newline
  for (let i = start; !offset && i < rows.length; i++) {
    const item = JSON.stringify(rows[i]);
    remaining -= Buffer.byteLength(item) + 1;
    if (remaining < 0) break;
    items.push(item);
  }
  if (items.length || !rows.length) {
    return `{"total":${rows.length},"next":${JSON.stringify(next(start+items.length))},"items":[${items.join(",")}]}\n`;
  }

  // A single large row is returned as consecutive fragments of its JSON representation.
  const raw = Buffer.from(JSON.stringify(rows[start]));
  if (offset >= raw.length || (raw[offset] & 0xc0) === 0x80) throw new Error("Invalid cursor offset");
  // JSON string escaping of already serialized text adds at most one byte per input byte.
  let end = Math.min(offset + Math.floor((limit-128)/2), raw.length);
  while (end < raw.length && (raw[end] & 0xc0) === 0x80) end--;
  const final = end === raw.length;
  return JSON.stringify({
    total:rows.length, next:final ? next(start+1) : next(start,end),
    fragment:raw.toString("utf8",offset,end), final,
  }) + "\n";
}

export async function runContextCommand(args:string[], configPath:string): Promise<number> {
  const [project, bytes, cursor] = args;
  if (!project || project.startsWith("-") || args.length > 3) {
    throw new Error("Usage: aitest context <project> [bytes] [cursor]");
  }
  const config = existsSync(configPath) ? loadConfig(configPath) : createDefaultConfig();
  const rows = readRequirements(resolveConfiguredPaths(config).metaDir).filter(r => r.project === project);
  process.stdout.write(requirementPage(rows, Number(bytes ?? 4096), cursor));
  return 0;
}
