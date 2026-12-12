import { caseFiles } from "./catalog.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import MiniSearch from "minisearch";
import { parse as parseYaml } from "yaml";

import { readCaseIndexEntry, type CaseIndexEntry } from "./kb-sync.ts";
import { readJson } from "./yaml-io.ts";

export interface KbSearchOptions {
  includeCases?: boolean;
  casesDir?: string;
  nodeFilter?: string;
}

type CaseFields = Partial<Pick<CaseIndexEntry, "case_id" | "node" | "owner" | "co_owners" | "snippets_used">>;

export type KbEntryKind = "glossary" | "component" | "snippet" | "case";

export interface KbDocEntry extends CaseFields {
  id: string;
  kind: KbEntryKind;
  project: string;
  path: string;
  relative_path: string;
  title: string;
  terms: string[];
  tags: string[];
  frontmatter: Record<string, unknown>;
  content: string;
  summary: string;
}

export interface KbSearchHit extends CaseFields {
  id: string;
  kind: KbEntryKind;
  project: string;
  path: string;
  relative_path: string;
  title: string;
  summary: string;
  score: number;
  terms: string[];
  tags: string[];
  matchedTerms: string[];
}

interface ParsedMarkdown {
  frontmatter: Record<string, unknown>;
  body: string;
}

const zhSegmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });

function toStringArray(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function parseMarkdownWithFrontmatter(raw: string): ParsedMarkdown {
  const normalized = raw.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
  if (!match) {
    return { frontmatter: {}, body: normalized.trim() };
  }
  const yamlBlock = match[1] ?? "";
  const body = (match[2] ?? "").trim();
  const parsed = yamlBlock.trim() ? parseYaml(yamlBlock) : {};
  if (parsed === null || parsed === undefined) {
    return { frontmatter: {}, body };
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Markdown frontmatter must be a YAML mapping");
  }
  return {
    frontmatter: parsed as Record<string, unknown>,
    body,
  };
}

function readMarkdownWithFallback(filePath: string): ParsedMarkdown {
  const bakPath = `${filePath}.bak`;
  try {
    return parseMarkdownWithFrontmatter(readFileSync(filePath, "utf8"));
  } catch (primaryErr) {
    if (!existsSync(bakPath)) {
      throw primaryErr;
    }
    const reason = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    console.warn(
      `[aitest] Failed to parse KB frontmatter "${filePath}" (${reason}); falling back to "${bakPath}".`,
    );
    return parseMarkdownWithFrontmatter(readFileSync(bakPath, "utf8"));
  }
}

function summarizeText(text: string, maxLen = 160): string {
  const cleaned = text
    .replace(/^#+\s+/gm, "")
    .replaceAll(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen - 3)}...`;
}

function extractSnippetTitleAndSummary(code: string, stem: string): { title: string; summary: string } {
  const jsdocMatch = code.match(/\/\*\*([\s\S]*?)\*\//);
  if (jsdocMatch) {
    const docLines = jsdocMatch[1]
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*\*\s?/, "").trim())
      .filter(Boolean);
    if (docLines.length > 0) {
      return {
        title: stem,
        summary: summarizeText(docLines.join(" ")),
      };
    }
  }
  const lineComment = code.match(/^\s*\/\/\s*(.+)$/m);
  if (lineComment && lineComment[1]) {
    return {
      title: stem,
      summary: summarizeText(lineComment[1]),
    };
  }
  return {
    title: stem,
    summary: summarizeText(code),
  };
}

function listFiles(dirPath: string, expectedExt: string): string[] {
  if (!existsSync(dirPath)) {
    return [];
  }
  return readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === expectedExt)
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function loadMarkdownKind(
  projectDir: string,
  project: string,
  kind: "glossary" | "components",
): KbDocEntry[] {
  const subDir = join(projectDir, kind);
  const entryKind: KbEntryKind = kind === "glossary" ? "glossary" : "component";
  const entries: KbDocEntry[] = [];

  for (const fileName of listFiles(subDir, ".md")) {
    const fullPath = join(subDir, fileName);
    const stem = basename(fileName, ".md");
    let parsed: ParsedMarkdown;
    try {
      parsed = readMarkdownWithFallback(fullPath);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn(`[aitest] Skipping unreadable KB entry "${fullPath}": ${reason}`);
      continue;
    }

    const fm = parsed.frontmatter;
    const titleCandidate =
      typeof fm.title === "string" && fm.title.trim()
        ? fm.title.trim()
        : typeof fm.term === "string" && fm.term.trim()
          ? fm.term.trim()
          : typeof fm.name === "string" && fm.name.trim()
            ? fm.name.trim()
            : stem;

    const terms = Array.from(
      new Set([
        ...toStringArray(fm.term),
        ...toStringArray(fm.title),
        ...toStringArray(fm.name),
        ...toStringArray(fm.aliases),
        ...toStringArray(fm.synonyms),
        ...toStringArray(fm.terms),
        ...(entryKind === "glossary" ? [titleCandidate] : []),
      ]),
    );
    const tags = Array.from(new Set(toStringArray(fm.tags)));
    const summaryCandidate =
      typeof fm.summary === "string" && fm.summary.trim()
        ? fm.summary.trim()
        : typeof fm.description === "string" && fm.description.trim()
          ? fm.description.trim()
          : summarizeText(parsed.body || titleCandidate);

    entries.push({
      id: `${kind}/${stem}`,
      kind: entryKind,
      project,
      path: fullPath,
      relative_path: `${kind}/${fileName}`,
      title: titleCandidate,
      terms,
      tags,
      frontmatter: fm,
      content: parsed.body,
      summary: summaryCandidate,
    });
  }

  return entries;
}

function loadSnippets(projectDir: string, project: string): KbDocEntry[] {
  const subDir = join(projectDir, "snippets");
  const entries: KbDocEntry[] = [];

  for (const fileName of listFiles(subDir, ".ts")) {
    const fullPath = join(subDir, fileName);
    const stem = basename(fileName, ".ts");
    const code = readFileSync(fullPath, "utf8");
    const { title, summary } = extractSnippetTitleAndSummary(code, stem);

    entries.push({
      id: `snippets/${stem}`,
      kind: "snippet",
      project,
      path: fullPath,
      relative_path: `snippets/${fileName}`,
      title,
      terms: [stem],
      tags: ["snippet"],
      frontmatter: {},
      content: code,
      summary,
    });
  }

  return entries;
}

function loadCases(kbDir: string, project: string, options: KbSearchOptions): KbDocEntry[] {
  const index = join(kbDir, project, "cases_index.json");
  const items = new Map<string, { entry: CaseIndexEntry; path: string; relative_path: string }>();
  if (existsSync(index)) {
    const data = readJson<{ schema_version: number; project: string; cases: CaseIndexEntry[] }>(index);
    if (data.schema_version === 1 && data.project === project) {
      for (const entry of data.cases) items.set(entry.case_id, { entry, path: index, relative_path: "cases_index.json" });
    }
  }
  const dir = join(options.casesDir ?? join(dirname(resolve(kbDir)), "cases"), project);
  for (const path of caseFiles(dir)) {
    const file = relative(dir, path);
    const entry = readCaseIndexEntry(path);
    if (entry) {
      const shared = items.get(entry.case_id)?.entry;
      if (shared) entry.co_owners = shared.co_owners;
      items.set(entry.case_id, { entry, path, relative_path: `cases/${project}/${file}` });
    }
  }
  return [...items.values()].map(({ entry, path, relative_path }) => ({
    ...entry, kind: "case", id: "cases/" + entry.case_id, project, path, relative_path,
    summary: entry.requirement, content: entry.requirement, frontmatter: {}, tags: ["case"],
    terms: [entry.case_id, entry.node, entry.owner, ...entry.co_owners, ...entry.snippets_used],
  }));
}

/**
 * Loads all KB entries (`glossary/*.md`, `components/*.md`, `snippets/*.ts`) for `project`
 * into memory. Never touches SQLite.
 */
export function loadKbEntries(kbDir: string, project: string, options: KbSearchOptions = {}): KbDocEntry[] {
  const projectDir = join(kbDir, project);
  if (!options.includeCases && !existsSync(projectDir)) {
    return [];
  }
  return [
    ...loadMarkdownKind(projectDir, project, "glossary"),
    ...loadMarkdownKind(projectDir, project, "components"),
    ...loadSnippets(projectDir, project),
    ...(options.includeCases ? loadCases(kbDir, project, options) : []),
  ];
}

function segmentGap(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  for (const seg of zhSegmenter.segment(text)) {
    if (seg.isWordLike) {
      const cleaned = seg.segment.trim().toLowerCase();
      if (cleaned) {
        tokens.push(cleaned);
      }
    }
  }
  return tokens;
}

/**
 * Builds a tokenizer that matches glossary proper nouns using longest-prefix-first
 * before falling back to `Intl.Segmenter('zh-CN', { granularity: 'word' })` on gaps.
 */
function createKbTokenizer(glossaryTerms: string[]): (text: string) => string[] {
  const sortedTerms = Array.from(
    new Set(
      glossaryTerms
        .map((t) => t.trim())
        .filter((t) => t.length >= 2),
    ),
  ).sort((a, b) => b.length - a.length);

  const termsLower = sortedTerms.map((t) => ({
    raw: t,
    lower: t.toLowerCase(),
  }));

  return (text: string): string[] => {
    if (!text) return [];
    if (termsLower.length === 0) {
      return segmentGap(text);
    }

    const lowerText = text.toLowerCase();
    const tokens: string[] = [];
    let gapStart = 0;
    let i = 0;

    while (i < text.length) {
      let matchedLen = 0;
      let matchedToken = "";

      for (const term of termsLower) {
        if (
          i + term.lower.length <= lowerText.length &&
          lowerText.startsWith(term.lower, i)
        ) {
          matchedLen = term.lower.length;
          matchedToken = term.lower;
          break;
        }
      }

      if (matchedLen > 0) {
        if (i > gapStart) {
          tokens.push(...segmentGap(text.slice(gapStart, i)));
        }
        tokens.push(matchedToken);
        i += matchedLen;
        gapStart = i;
      } else {
        i += 1;
      }
    }

    if (gapStart < text.length) {
      tokens.push(...segmentGap(text.slice(gapStart)));
    }

    return tokens;
  };
}

interface IndexedDoc extends CaseFields {
  id: string;
  kind: KbEntryKind;
  project: string;
  path: string;
  relative_path: string;
  title: string;
  termsText: string;
  tagsText: string;
  content: string;
  summary: string;
  terms: string[];
  tags: string[];
}

/**
 * Searches a project's local KB in-memory using `minisearch` + `Intl.Segmenter('zh-CN')`
 * with glossary proper-noun longest-prefix-first tokenization.
 */
export function searchKb(
  kbDir: string,
  project: string,
  query: string,
  limit = 10,
  options: KbSearchOptions = {},
): KbSearchHit[] {
  const trimmedQuery = query.trim();
  if (!trimmedQuery || limit <= 0) {
    return [];
  }

  const entries = loadKbEntries(kbDir, project, options);
  if (entries.length === 0) {
    return [];
  }

  const glossaryTerms: string[] = [];
  for (const entry of entries) {
    if (entry.kind === "glossary") {
      glossaryTerms.push(...entry.terms);
    }
  }

  const tokenize = createKbTokenizer(glossaryTerms);
  const miniSearch = new MiniSearch<IndexedDoc>({
    fields: ["title", "termsText", "tagsText", "content"],
    storeFields: ["id", "kind", "project", "path", "relative_path", "title", "summary", "terms", "tags",
      "case_id", "node", "owner", "co_owners", "snippets_used"],
    tokenize,
    processTerm: (term) => {
      const normalized = term.trim().toLowerCase();
      return normalized || undefined;
    },
    searchOptions: {
      boost: { title: 3, termsText: 3, tagsText: 2 },
      prefix: true,
      fuzzy: 0.2,
      combineWith: "OR",
    },
  });

  const docs: IndexedDoc[] = entries.map((entry) => ({
    ...entry,
    termsText: entry.terms.join(" "),
    tagsText: entry.tags.join(" "),
    content: entry.content,
    summary: entry.summary,
    terms: entry.terms,
    tags: entry.tags,
  }));

  miniSearch.addAll(docs);

  const results = miniSearch.search(trimmedQuery)
    .filter(hit => hit.kind !== "case" || !options.nodeFilter || hit.node === options.nodeFilter)
    .slice(0, limit);
  return results.map((hit) => ({
    id: String(hit.id),
    kind: hit.kind as KbEntryKind,
    project: String(hit.project),
    path: String(hit.path),
    relative_path: String(hit.relative_path),
    title: String(hit.title),
    summary: String(hit.summary),
    score: hit.score,
    ...(hit.kind === "case" ? { case_id: hit.case_id, node: hit.node, owner: hit.owner,
      co_owners: hit.co_owners, snippets_used: hit.snippets_used } : {}),
    terms: Array.isArray(hit.terms) ? (hit.terms as string[]) : [],
    tags: Array.isArray(hit.tags) ? (hit.tags as string[]) : [],
    matchedTerms: hit.terms,
  }));
}
