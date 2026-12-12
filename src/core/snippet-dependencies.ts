import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extractSnippetImports, normalizeSnippetFileName } from "./snippets-hook.ts";

export interface CollectedSnippet {
  name: string;
  fileName: string;
  filePath: string;
  content: string;
}

export function collectTransitiveSnippetsFromNames(names: readonly string[], snippetsDir: string): CollectedSnippet[] {
  const found = new Map<string, CollectedSnippet>();
  const queue = [...names];
  for (const specifier of queue) {
    const name = specifier.replace(/^#snippets\//, "");
    const fileName = normalizeSnippetFileName(name);
    if (found.has(fileName)) continue;
    const filePath = join(snippetsDir, fileName);
    if (!existsSync(filePath)) throw new Error(`Missing referenced snippet "#snippets/${name}" at "${filePath}"`);
    const content = readFileSync(filePath, "utf8");
    found.set(fileName, { name, fileName, filePath, content });
    queue.push(...extractSnippetImports(content));
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function collectTransitiveSnippets(entrySpecPath: string, snippetsDir: string): CollectedSnippet[] {
  return collectTransitiveSnippetsFromNames(extractSnippetImports(readFileSync(entrySpecPath, "utf8")), snippetsDir);
}
