import { checkCase } from "./checker.ts";
import type { AitestConfig } from "./config.ts";
import { computeAssertHash } from "./hash.ts";
import type { CaseYaml } from "./schemas.ts";

export interface BrokenCaseDiagnoseInput {
  caseYaml: CaseYaml;
  specSource: string;
  assertHash?: string;
  failedStep?: string;
  reason?: string;
  screenshotBase64?: string;
  domSnapshot?: string;
  traceSummary?: string;
}

export interface DiagnosePatchOption {
  label: string;
  description: string;
  specSource: string;
  assertHash: string;
}

export interface CaseDiagnoseResult {
  case_id: string;
  node: string;
  status: "diagnosed" | "skipped_quota" | "no_valid_patch" | "error";
  options: DiagnosePatchOption[];
  rejectedOptionCount: number;
  error?: string;
}

export interface NodeDiagnoseResult {
  node: string;
  cases: CaseDiagnoseResult[];
  tokensUsed: number;
}

export interface DiagnoseResult {
  enabled: boolean;
  skippedReason?: string;
  casesDiagnosed: number;
  tokensUsed: number;
  nodes: NodeDiagnoseResult[];
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

interface OpenAiChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  usage?: {
    total_tokens?: number;
  };
}

interface RawAiNodeResponse {
  cases?: Array<{
    case_id?: string;
    options?: Array<{
      label?: string;
      description?: string;
      specSource?: string;
    }>;
  }>;
}

export function stripMarkdownCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

function buildNodePrompt(node: string, group: BrokenCaseDiagnoseInput[]): string {
  const casesPayload = group.map((item) => ({
    case_id: item.caseYaml.id,
    title: item.caseYaml.title,
    failedStep: item.failedStep ?? null,
    reason: item.reason ?? null,
    steps: item.caseYaml.steps,
    specSource: item.specSource,
    domSnapshot: item.domSnapshot ? item.domSnapshot.slice(0, 4000) : null,
    traceSummary: item.traceSummary ? item.traceSummary.slice(0, 2000) : null,
    hasScreenshot: Boolean(item.screenshotBase64),
  }));

  return [
    `You are diagnosing broken Playwright locator_drift test cases on page node "${node}".`,
    "Return strict JSON matching:",
    '{"cases":[{"case_id":"...","options":[{"label":"...","description":"...","specSource":"..."}]}]}',
    "Rules:",
    "- Generate 2 to 4 repair options per case_id.",
    "- ONLY modify `kind: action` locators. NEVER modify `kind: assert` steps, `assertStep()`, or expected values.",
    "- Do not add absolute URLs or LLM SDK imports.",
    `Broken cases:\n${JSON.stringify(casesPayload)}`,
  ].join("\n");
}

export function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

/**
 * Diagnoses `locator_drift` broken cases grouped by `node` when `config.ai.enabled` is true.
 * Enforces `max_cases_per_run` and `max_tokens_per_run` hard caps and pre-filters all candidate
 * patches through `checkCase` + assertion hash preservation.
 */
export async function diagnoseBrokenByNode(
  brokenCases: BrokenCaseDiagnoseInput[],
  config: AitestConfig,
  fetchFn: FetchLike = globalThis.fetch,
): Promise<DiagnoseResult> {
  if (!config.ai.enabled) {
    return {
      enabled: false,
      skippedReason: "ai.enabled is false",
      casesDiagnosed: 0,
      tokensUsed: 0,
      nodes: [],
    };
  }

  if (brokenCases.length === 0) {
    return {
      enabled: true,
      casesDiagnosed: 0,
      tokensUsed: 0,
      nodes: [],
    };
  }

  if (!config.ai.base_url) {
    return {
      enabled: true,
      skippedReason: "ai.base_url is not configured",
      casesDiagnosed: 0,
      tokensUsed: 0,
      nodes: [],
    };
  }

  // Group broken cases by page node
  const byNode = new Map<string, BrokenCaseDiagnoseInput[]>();
  for (const item of brokenCases) {
    const nodeId = item.caseYaml.node;
    const list = byNode.get(nodeId) ?? [];
    list.push(item);
    byNode.set(nodeId, list);
  }

  const maxCases = config.ai.max_cases_per_run;
  const maxTokens = config.ai.max_tokens_per_run;
  let casesDiagnosed = 0;
  let tokensUsed = 0;

  const nodeResults: NodeDiagnoseResult[] = [];
  const endpoint = buildChatCompletionsUrl(config.ai.base_url);

  for (const [node, group] of byNode.entries()) {
    const remainingCases = maxCases - casesDiagnosed;
    if (remainingCases <= 0 || tokensUsed >= maxTokens) {
      nodeResults.push({
        node,
        tokensUsed: 0,
        cases: group.map((item) => ({
          case_id: item.caseYaml.id,
          node,
          status: "skipped_quota",
          options: [],
          rejectedOptionCount: 0,
        })),
      });
      continue;
    }

    const activeBatch = group.slice(0, remainingCases);
    const overflowBatch = group.slice(remainingCases);
    const caseResults: CaseDiagnoseResult[] = [];
    let nodeTokens = 0;

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (config.ai.api_key) {
        headers.authorization = `Bearer ${config.ai.api_key}`;
      }

      const response = await fetchFn(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: config.ai.model || "gpt-4o-mini",
          messages: [
            {
              role: "user",
              content: buildNodePrompt(node, activeBatch),
            },
          ],
          temperature: 0.2,
        }),
      });

      if (!response.ok) {
        throw new Error(`AI diagnose HTTP ${response.status} ${response.statusText}`);
      }

      const payload = (await response.json()) as OpenAiChatCompletionResponse;
      nodeTokens = payload.usage?.total_tokens ?? 0;
      tokensUsed += nodeTokens;
      casesDiagnosed += activeBatch.length;

      const contentText = payload.choices?.[0]?.message?.content ?? "";
      const parsed = JSON.parse(stripMarkdownCodeFence(contentText)) as RawAiNodeResponse;
      const responseById = new Map(
        (parsed.cases ?? []).map((c) => [c.case_id ?? "", c.options ?? []]),
      );

      for (const item of activeBatch) {
        const expectedAssertHash =
          item.assertHash ?? computeAssertHash(item.caseYaml, item.specSource);
        const rawOptions = responseById.get(item.caseYaml.id) ?? [];
        const validOptions: DiagnosePatchOption[] = [];
        let rejectedCount = 0;

        for (const opt of rawOptions.slice(0, 4)) {
          if (typeof opt.specSource !== "string" || !opt.specSource.trim()) {
            rejectedCount += 1;
            continue;
          }

          const checkRes = checkCase(item.caseYaml, opt.specSource);
          if (!checkRes.ok || checkRes.assertHash !== expectedAssertHash) {
            rejectedCount += 1;
            continue;
          }

          validOptions.push({
            label: opt.label?.trim() || `Option ${validOptions.length + 1}`,
            description: opt.description?.trim() || "",
            specSource: opt.specSource,
            assertHash: checkRes.assertHash,
          });
        }

        caseResults.push({
          case_id: item.caseYaml.id,
          node,
          status: validOptions.length > 0 ? "diagnosed" : "no_valid_patch",
          options: validOptions,
          rejectedOptionCount: rejectedCount,
        });
      }
    } catch (err) {
      casesDiagnosed += activeBatch.length;
      const errMsg = err instanceof Error ? err.message : String(err);
      for (const item of activeBatch) {
        caseResults.push({
          case_id: item.caseYaml.id,
          node,
          status: "error",
          options: [],
          rejectedOptionCount: 0,
          error: errMsg,
        });
      }
    }

    for (const item of overflowBatch) {
      caseResults.push({
        case_id: item.caseYaml.id,
        node,
        status: "skipped_quota",
        options: [],
        rejectedOptionCount: 0,
      });
    }

    nodeResults.push({
      node,
      cases: caseResults,
      tokensUsed: nodeTokens,
    });
  }

  return {
    enabled: true,
    casesDiagnosed,
    tokensUsed,
    nodes: nodeResults,
  };
}
