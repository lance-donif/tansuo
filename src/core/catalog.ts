import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

export function caseFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name))
    .sort();
}

export function findCase(root: string, project: string, id: string): string {
  const dir = join(root, "cases", project);
  const matches = caseFiles(dir).filter(file => basename(file).replace(/\.ya?ml$/i, "") === id);
  if (matches.length > 1) throw new Error("Duplicate case: " + project + "/" + id);
  return matches[0] ?? join(dir, id + ".yaml");
}
